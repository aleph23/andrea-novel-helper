/* eslint-disable curly */
import * as vscode from 'vscode';
import { hoverRanges, roles, setHoverRanges } from '../activate';
import { Role } from '../extension';
import { getSupportedLanguages, getSupportedExtensions, rangesOverlap, typeColorMap, isHugeFile } from '../utils/utils';
// No longer reading file content to determine sensitive word libraries; use the collection recorded during loading phase
import { sensitiveSourceFiles } from '../activate';
import * as path from 'path';
import { ahoCorasickManager } from '../utils/AhoCorasick/ahoCorasickManager';
import { getRoleMatches } from '../context/roleAsyncShared';
import { updateDocumentRoleOccurrences, clearDocumentRoleOccurrences } from '../context/documentRolesCache';
import { updateRoleUsageFromDocument } from '../context/roleUsageStore';
import { collectRoleUsageRanges } from '../utils/roleUsageCollector';

// // Output to extension-wide OutputChannel (alternative to console.log)
// const _anh_log_channel = vscode.window.createOutputChannel('Andrea Novel Helper:Decorations');
// function console.log(...args: any[]) {
//     try {
//         const parts = args.map(a => typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })());
//         _anh_log_channel.appendLine('[Decorations] ' + parts.join(' '));
//     } catch { /* ignore */ }
// }

// —— Per-document per-role ranges hash: docUri -> (roleName -> hash) ——
const appliedHashes = new Map<string, Map<string, string>>();

// —— Decoration cache mechanism: cache decoration data for invisible documents by frequency of use ——
type SimpleRange = [number, number, number, number]; // [sLine, sChar, eLine, eChar]
interface CacheEntry {
    lastSeen: number;
    openCount: number; // Open count, used for frequency sort
    hashes: Map<string, string>;
    rangesByRoleName?: Map<string, SimpleRange[]>; // Role name -> Range snapshots
}
const decorationCache = new Map<string, CacheEntry>();
const documentOpenCounts = new Map<string, number>(); // Document open count statistics
const currentRangesByDoc = new Map<string, Map<string, vscode.Range[]>>(); // Currently applied ranges for the document
const restoreCooldown = new Map<string, number>(); // Document restoration cooldown, used to avoid infinite loops caused by repeated restoration

function getCacheSize(): number {
    return vscode.workspace.getConfiguration('AndreaNovelHelper.decorations').get<number>('cacheSize', 5);
}

function getPerDocHashes(docUri: string): Map<string, string> {
    let m = appliedHashes.get(docUri);
    if (!m) {
        // Try to restore hashes from cache
        const cached = decorationCache.get(docUri);
        if (cached) {
            m = new Map(cached.hashes);
            appliedHashes.set(docUri, m);
            // Update open count
            cached.openCount++;
            cached.lastSeen = Date.now();
            documentOpenCounts.set(docUri, cached.openCount);
            decorationCache.delete(docUri); // Move back from cache to active status
        } else {
            m = new Map();
            appliedHashes.set(docUri, m);
            // Record new document opening
            const openCount = (documentOpenCounts.get(docUri) || 0) + 1;
            documentOpenCounts.set(docUri, openCount);
        }
    }
    return m;
}

/**
 * Fast restore from cache: Immediately apply decoration ranges from cache and restore hashes.
 * Returns whether hit and successfully restored.
 */
function tryRestoreFromCache(editor: vscode.TextEditor, docUri: string): boolean {
    const entry = decorationCache.get(docUri);
    if (!entry || !entry.rangesByRoleName) return false;

    const doc = editor.document;
    // Deserialize ranges and clamp boundaries
    const applyRanges = new Map<string, vscode.Range[]>();
    for (const [roleName, arr] of entry.rangesByRoleName) {
        const ranges: vscode.Range[] = [];
        for (const [sl, sc, el, ec] of arr) {
            const sLine = Math.max(0, Math.min(sl, Math.max(0, doc.lineCount - 1)));
            const eLine = Math.max(0, Math.min(el, Math.max(0, doc.lineCount - 1)));
            let sChar = sc, eChar = ec;
            try {
                const sText = doc.lineAt(sLine).text; const eText = doc.lineAt(eLine).text;
                sChar = Math.max(0, Math.min(sc, Math.max(0, sText.length)));
                eChar = Math.max(0, Math.min(ec, Math.max(0, eText.length)));
            } catch { /* ignore */ }
            ranges.push(new vscode.Range(new vscode.Position(sLine, sChar), new vscode.Position(eLine, eChar)));
        }
        applyRanges.set(roleName, ranges);
    }

    // Apply to editor: first set roles present in cache, then clean up other roles
    const present = new Set<string>(applyRanges.keys());
    for (const [roleName, { deco }] of decorationMeta) {
        const ranges = applyRanges.get(roleName) || [];
        editor.setDecorations(deco, ranges);
    }
    for (const [roleName] of decorationMeta) {
        if (!present.has(roleName)) {
            const meta = decorationMeta.get(roleName)!;
            editor.setDecorations(meta.deco, []);
        }
    }

    // Restore hashes
    appliedHashes.set(docUri, new Map(entry.hashes));

    // Update stats and remove from cache, set restoration cooldown to avoid immediate repeat
    entry.openCount++; entry.lastSeen = Date.now();
    documentOpenCounts.set(docUri, entry.openCount);
    decorationCache.delete(docUri);
    restoreCooldown.set(docUri, Date.now() + 200); // Do not try cache restore again within 200ms

    return true;
}


// —— Diagnostics collection ——
const diagnosticCollection = vscode.languages.createDiagnosticCollection('AndreaNovelHelper SensitiveWords');
// [ANCHOR C-1] Record editor instances that have already had decorations applied to avoid missing updates for "new instance but same hash"
const seenEditors = new WeakSet<vscode.TextEditor>();

// uri.fsPath -> Previous Diagnostic array
const prevDiagnostics = new Map<string, vscode.Diagnostic[]>();

// —— Decoration refresh completion event ——
export interface DecorationsUpdatedEvent { uri: vscode.Uri; rolesHighlighted: number; ranges: number; tookMs?: number; }
export const _onDidUpdateDecorations = new vscode.EventEmitter<DecorationsUpdatedEvent>();
export const onDidUpdateDecorations = _onDidUpdateDecorations.event;

// —— Decoration metadata: Role Name → { deco, propsHash } ——
interface DecoMeta {
    deco: vscode.TextEditorDecorationType;
    propsHash: string;
}
const decorationMeta = new Map<string, DecoMeta>();

/** Text style configuration interface */
interface TextStyleOptions {
    color?: string;
    backgroundColor?: string;
    bold?: boolean;
    italic?: boolean;
    strikethrough?: boolean;
    underline?: boolean;
}

/** Get text style configuration from role (backwards compatibility) */
function getTextStyleFromRole(role: any): TextStyleOptions {
    // If there is a new style field, use it directly
    if (role.style && typeof role.style === 'object') {
        return role.style as TextStyleOptions;
    }

    // Compatibility with old format: read from top-level fields
    const style: TextStyleOptions = {};
    if (role.color) style.color = role.color;
    if (role.backgroundColor) style.backgroundColor = role.backgroundColor;
    if (role.bold) style.bold = true;
    if (role.italic) style.italic = true;
    if (role.strikethrough) style.strikethrough = true;
    if (role.underline) style.underline = true;

    return style;
}

/** Build textDecoration string */
function buildTextDecoration(style: TextStyleOptions): string | undefined {
    const parts: string[] = [];
    if (style.underline) parts.push('underline');
    if (style.strikethrough) parts.push('line-through');
    // Italic/Bold do not use textDecoration
    return parts.length > 0 ? parts.join(' ') : undefined;
}

/** Build fontStyle string (italics only) */
function buildFontStyle(style: TextStyleOptions): string | undefined {
    if (style.italic) return 'italic';
    return undefined;
}

/** Build fontWeight string (bold only) */
function buildFontWeight(style: TextStyleOptions): string | undefined {
    if (style.bold) return 'bold';
    return undefined;
}

/** Initialize (or rebuild) automaton & patternMap */
export function initAutomaton() {
    ahoCorasickManager.initAutomaton();
}

/** Compare if two Range arrays are identical */
function rangesEqual(a: vscode.Range[], b: vscode.Range[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++)
        if (!a[i].isEqual(b[i])) return false;
    return true;
}

/** Update all DecorationTypes only when color/type changes (or when adding/deleting roles) */
function ensureDecorationTypes(): Set<string> {
    const changedRoles = new Set<string>(); // [ANCHOR A-1] New: record role names changed in this round

    const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
    const defaultColor = cfg.get<string>('defaultColor')!;
    const rangeBehavior = vscode.DecorationRangeBehavior.ClosedClosed; // Closed on both ends

    // 1) Calculate the propsHash each role should currently have
    const newHashMap = new Map<string, string>();
    for (const r of roles) {
        const textStyle = getTextStyleFromRole(r);
        // Backward compatibility: use top-level color if style.color is missing
        const color = textStyle.color ?? r.color ?? typeColorMap[r.type] ?? defaultColor;

        // Build style hash, including all style properties
        const props: any = {
            color,
            type: r.type,
            rb: 'ClosedClosed',
            backgroundColor: textStyle.backgroundColor || null,  // Use null instead of undefined
            bold: textStyle.bold || false,
            italic: textStyle.italic || false,
            strikethrough: textStyle.strikethrough || false,
            underline: textStyle.underline || false
        };
        const propsHash = JSON.stringify(props);
        newHashMap.set(r.name, propsHash);

        // Debug: output style info for each role
    }

    // 2) Update existing & add missing ones
    for (const [roleName, propsHash] of newHashMap) {
        const prev = decorationMeta.get(roleName);
        if (!prev || prev.propsHash !== propsHash) {
            prev?.deco.dispose();

            // Get role object directly from roles array
            const role = roles.find(r => r.name === roleName)!;
            const textStyle = getTextStyleFromRole(role);
            const props = JSON.parse(propsHash);

            // Build decoration options
            const decoOptions: vscode.DecorationRenderOptions = {
                rangeBehavior
            };

            // Set color
            decoOptions.color = props.color;

            // Set background color
            if (props.backgroundColor) {
                decoOptions.backgroundColor = props.backgroundColor;
            }

            // Set font style (italics)
            const fontStyle = buildFontStyle(textStyle);
            if (fontStyle) {
                decoOptions.fontStyle = fontStyle;
            }

            // Set font weight (bold)
            const fontWeight = buildFontWeight(textStyle);
            if (fontWeight) {
                decoOptions.fontWeight = fontWeight;
            }

            // Set text decoration (underline/strikethrough)
            const textDecoration = buildTextDecoration(textStyle);
            if (textDecoration) {
                decoOptions.textDecoration = textDecoration;
            }

            const deco = vscode.window.createTextEditorDecorationType(decoOptions);
            decorationMeta.set(roleName, { deco, propsHash });
            changedRoles.add(roleName); // [ANCHOR A-1] Record change
        }
    }

    // 3) Delete redundant ones
    for (const oldName of Array.from(decorationMeta.keys())) {
        if (!newHashMap.has(oldName)) {
            decorationMeta.get(oldName)!.deco.dispose();
            decorationMeta.delete(oldName);
            changedRoles.add(oldName); // [ANCHOR A-1] Deletion also counts as change
        }
    }

    return changedRoles; // [ANCHOR A-1]
}


/** Iterate through all visible editors, update decorations & diagnostics */
let hugeWarnedFiles = new Set<string>();
export async function updateDecorations() {
    // First ensure DecorationType is in sync
    const changedRoles = ensureDecorationTypes(); // [ANCHOR A-2]


    // Each visible editor is processed separately
    for (const editor of vscode.window.visibleTextEditors) {
        // [ANCHOR C-2] Whether this TextEditor instance is new (first time seen)
        const forceApplyForNewEditor = !seenEditors.has(editor);
        if (forceApplyForNewEditor) seenEditors.add(editor);

        const doc = editor.document;

        // Skip non-file documents like output panels, debug consoles, etc.
        if (doc.uri.scheme === 'output' || doc.uri.scheme === 'debug' || doc.uri.scheme === 'vscode') {
            continue;
        }
        const bigCfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
        const hugeTh = bigCfg.get<number>('hugeFile.thresholdBytes', 50 * 1024)!;
        const suppress = bigCfg.get<boolean>('hugeFile.suppressWarning', false)!;
        if (isHugeFile(doc, hugeTh)) {
            // Skip high-cost annotations
            if (!suppress && !hugeWarnedFiles.has(doc.uri.fsPath)) {
                hugeWarnedFiles.add(doc.uri.fsPath);
                vscode.window.showInformationMessage('This file is large; automated role highlighting and sensitive word regex scanning have been disabled, keeping only basic statistics (hugeFile.thresholdBytes can be modified in settings).');
            }
            continue;
        }
        // Filter language & vocabulary files (supports configured language IDs or file extensions)
        const supportedLangs = getSupportedLanguages();
        const supportedExts = new Set(getSupportedExtensions().map(e => e.toLowerCase()));
        const fileNameLower = doc.fileName.toLowerCase();
        const extMatch = fileNameLower.match(/\.([a-z0-9_\-]+)$/);
        const ext = extMatch ? extMatch[1] : '';
        if (!supportedLangs.includes(doc.languageId) && !supportedExts.has(ext)) {
            continue;
        }
        const folders = vscode.workspace.workspaceFolders;
        if (folders?.length) {
            const root = folders[0].uri.fsPath;
            const cfgAll = vscode.workspace.getConfiguration('AndreaNovelHelper');
            const fileB = path.join(root, cfgAll.get<string>('sensitiveWordsFile')!);
            const fileV = path.join(root, cfgAll.get<string>('vocabularyFile')!);
            const txtB = fileB.replace(/\.[^/.]+$/, '.txt');
            const txtV = fileV.replace(/\.[^/.]+$/, '.txt');
            const docPathLower = doc.uri.fsPath.toLowerCase();
            if ([fileB, fileV, txtB, txtV].some(p => p.toLowerCase() === docPathLower)) continue;
        }

        // Reset hoverRanges
        setHoverRanges([]);

        // If hit cache, apply decorations first, then delay a full validation
        const docKeyEarly = doc.uri.toString();
        const cooldownUntil = restoreCooldown.get(docKeyEarly) || 0;
        if (Date.now() >= cooldownUntil && tryRestoreFromCache(editor, docKeyEarly)) {
            setTimeout(() => {
                // Trigger a standard update after cooldown to ensure consistency with file content
                updateDecorations();
            }, 150);
            continue;
        }

        // Pre-fetch full text only when needed (delayed to regex or fallback use)
        let fullText: string | undefined;
        const versionAtReq = doc.version;
        const startMs = Date.now();
        let hits: Array<[number, string[]]> = [];
        try {
            const matches = await getRoleMatches(doc); // May have already called doc.getText() internally
            if (versionAtReq === doc.version) {
                hits = matches.map(m => [m.end, m.pats]);
            }
            if (hits.length === 0 && roles.length > 0) {
                // Possible build race / too few words; synchronous fallback
                fullText = doc.getText();
                const rawHits = ahoCorasickManager.search(fullText);
                hits = rawHits.map(([endIdx, pat]) => [endIdx, Array.isArray(pat) ? pat : [pat]]);
            }
        } catch (e) {
            console.warn('[Decorations] Async matching failed fallback to sync', e);
            fullText = doc.getText();
            const rawHits = ahoCorasickManager.search(fullText);
            hits = rawHits.map(([endIdx, pat]) => [endIdx, Array.isArray(pat) ? pat : [pat]]);
        }
        const acCost = Date.now() - startMs;


        // Pre-build pattern -> role mapping (including aliases and fixes) to avoid missing aliases due to timing of main thread AC patternMap rebuild
        const { roleToRanges, hoverEntries, snapshot, fullText: resolvedText, hits: resolvedHits } = await collectRoleUsageRanges(doc, { hits, fullText });
        hits = resolvedHits;
        fullText = resolvedText;

        for (const entry of hoverEntries) {
            hoverRanges.push(entry);
        }

        currentRangesByDoc.set(doc.uri.toString(), new Map(snapshot));

        // —— Perform hash comparison by "document × role", avoiding interference across editors —— //
        const docKey = doc.uri.toString();               // Also can use toString(true)
        const perDoc = getPerDocHashes(docKey);
        // [ANCHOR A-3] If there are rebuilt/deleted DecorationTypes in this round, force a redraw for these roles in this doc
        if (changedRoles.size) {
            for (const rn of changedRoles) perDoc.delete(rn);
        }


        // 1) setRanges for present roles (skip if identical to last time)
        for (const [role, ranges] of roleToRanges) {
            const meta = decorationMeta.get(role.name)!;

            const rangesHash = ranges
                .map(r => `${r.start.line},${r.start.character}-${r.end.line},${r.end.character}`)
                .join('|');

            // ✅ CRITICAL: incorporate DecorationType propsHash into comparison
            const appliedKey = `${meta.propsHash}@${rangesHash}`;
            const prevKey = perDoc.get(role.name) || '';

            // 1) setRanges for present roles (skip if identical to last time; always force for new editors)
            for (const [role, ranges] of roleToRanges) {
                const meta = decorationMeta.get(role.name)!;

                const rangesHash = ranges
                    .map(r => `${r.start.line},${r.start.character}-${r.end.line},${r.end.character}`)
                    .join('|');

                const appliedKey = `${meta.propsHash}@${rangesHash}`;
                const prevKey = perDoc.get(role.name) || '';

                // [ANCHOR C-3] New editor or different key → redraw required
                if (forceApplyForNewEditor || prevKey !== appliedKey) {
                    editor.setDecorations(meta.deco, ranges);
                    perDoc.set(role.name, appliedKey);
                }
            }

        }


        // 2) clear for roles not present (affects current document only)
        const presentNames = new Set(Array.from(roleToRanges.keys()).map(r => r.name));
        for (const [roleName, { deco, propsHash }] of decorationMeta) {
            if (!presentNames.has(roleName)) {
                editor.setDecorations(deco, []);
                // ✅ CRITICAL: tag the "empty for this document × role under current props" state with propsHash too
                perDoc.set(roleName, `${propsHash}@`);
            }
        }



        // Write to cache for reuse by the "Current Article Roles" view
        updateDocumentRoleOccurrences(doc, roleToRanges);
        try {
            updateRoleUsageFromDocument(doc, roleToRanges);
        } catch (err) {
            console.warn('[Decorations] updateRoleUsageFromDocument failed', err);
        }

        // —— Sensitive words diagnostics ——
        const diagnostics: vscode.Diagnostic[] = [];
        const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
        // Determine whether current file is any sensitive word library definition file (supports multi-package multi-file)
        let isSensitiveWordsDefFile = false;
        try {
            const docPathLower2 = doc.uri.fsPath.toLowerCase();
            if (sensitiveSourceFiles.has(docPathLower2)) {
                isSensitiveWordsDefFile = true;
            }
        } catch { /* ignore */ }
        for (const [role, ranges] of roleToRanges) {
            if (role.type !== 'Sensitive Word') continue;
            if (!folders?.length) continue;
            if (isSensitiveWordsDefFile) continue; // Skip itself
            const root = folders![0].uri.fsPath;
            const cspellTxt = path.join(root, '.vscode', 'cspell-roles.txt');
            if (doc.uri.fsPath.toLowerCase() === cspellTxt.toLowerCase()) continue; // Skip dictionary file
            for (const range of ranges) {
                // If the matched text itself is any role's fixes value, it's considered fixed; skip diagnostics
                let matchedText: string | undefined;
                try { matchedText = doc.getText(range); } catch { /* ignore */ }
                // Check if it's any role's fixes value (not just the current sensitive word role)
                let isFixesValue = false;
                if (matchedText) {
                    for (const anyRole of roles) {
                        const fixesArr: string[] | undefined = (anyRole as any).fixes || (anyRole as any).fixs;
                        if (Array.isArray(fixesArr) && fixesArr.includes(matchedText)) {
                            isFixesValue = true;
                            break;
                        }
                    }
                }
                if (isFixesValue) {
                    continue; // Is any role's fixes value, don't trigger sensitive word warning
                }
                const base = `Found sensitive word: ${role.name}` + (role.description ? ` ${role.description}` : '');
                const lineNum = range.start.line + 1;
                const lineText = doc.lineAt(range.start.line).text.trim();
                const msg = `${base}\nLine ${lineNum}: ${lineText}`;

                // Read sensitive word warning level configuration
                const config = vscode.workspace.getConfiguration('AndreaNovelHelper');
                const sensitiveWordsWarningLevel = config.get<string>('sensitiveWords.warningLevel', 'warning');

                // Map warning level
                let severity: vscode.DiagnosticSeverity;
                switch (sensitiveWordsWarningLevel.toLowerCase()) {
                    case 'error':
                        severity = vscode.DiagnosticSeverity.Error;
                        break;
                    case 'warning':
                        severity = vscode.DiagnosticSeverity.Warning;
                        break;
                    case 'information':
                        severity = vscode.DiagnosticSeverity.Information;
                        break;
                    case 'hint':
                        severity = vscode.DiagnosticSeverity.Hint;
                        break;
                    default:
                        severity = vscode.DiagnosticSeverity.Warning;
                }

                const diag = new vscode.Diagnostic(range, msg, severity);
                diag.source = 'AndreaNovelHelper';
                // Add fix metadata for CodeAction provider use
                const currentRoleFixesArr: string[] | undefined = (role as any).fixes || (role as any).fixs;
                if (Array.isArray(currentRoleFixesArr) && currentRoleFixesArr.length > 0) {
                    (diag as any).anhFixs = currentRoleFixesArr;
                    (diag as any).anhSensitiveWord = role.name;
                }
                diagnostics.push(diag);
            }
        }
        const key = doc.uri.fsPath;
        const old = prevDiagnostics.get(key) || [];
        const equal = old.length === diagnostics.length
            && old.every((d, i) =>
                d.message === diagnostics[i].message
                && d.range.isEqual(diagnostics[i].range)
                && d.severity === diagnostics[i].severity
            );
        if (!equal) {
            diagnostics.length
                ? diagnosticCollection.set(doc.uri, diagnostics)
                : diagnosticCollection.delete(doc.uri);
            prevDiagnostics.set(key, diagnostics.map(d => d));
        }

        // —— Clean up invisible document cache, smart caching instead of direct deletion ——
        const visibleKeys = new Set(vscode.window.visibleTextEditors.map(e => e.document.uri.toString()));
        const maxCache = getCacheSize();

        for (const key of Array.from(appliedHashes.keys())) {
            if (!visibleKeys.has(key)) {
                const hashes = appliedHashes.get(key);
                if (hashes && hashes.size > 0 && maxCache > 0) {
                    // Move to cache instead of delete (includes range snapshot)
                    const openCount = documentOpenCounts.get(key) || 1;
                    const rangesSnap = currentRangesByDoc.get(key);
                    let rangesByRoleName: Map<string, SimpleRange[]> | undefined;
                    if (rangesSnap) {
                        rangesByRoleName = new Map<string, SimpleRange[]>();
                        for (const [roleName, ranges] of rangesSnap) {
                            rangesByRoleName.set(roleName, ranges.map(r => [r.start.line, r.start.character, r.end.line, r.end.character]));
                        }
                    }
                    decorationCache.set(key, {
                        lastSeen: Date.now(),
                        openCount: openCount,
                        hashes: new Map(hashes),
                        rangesByRoleName
                    });
                }
                appliedHashes.delete(key);
                currentRangesByDoc.delete(key);
            }
        }

        // Clean up expired cache, sort by frequency (open count), maintain cache size limit
        if (decorationCache.size > maxCache && maxCache > 0) {
            const entries = Array.from(decorationCache.entries())
                .sort((a, b) => {
                    // Sort by open count first, then by last seen if count is same
                    if (a[1].openCount !== b[1].openCount) {
                        return a[1].openCount - b[1].openCount; // Less used deleted first
                    }
                    return a[1].lastSeen - b[1].lastSeen; // Older ones deleted first
                });

            const toDelete = entries.slice(0, decorationCache.size - maxCache);
            for (const [key] of toDelete) {
                decorationCache.delete(key);
            }
        }

        // Trigger "document decoration completion" event
        try {
            _onDidUpdateDecorations.fire({
                uri: doc.uri,
                rolesHighlighted: roleToRanges.size,
                ranges: Array.from(roleToRanges.values()).reduce((s, arr) => s + arr.length, 0),
                tookMs: Date.now() - startMs
            });
        } catch { }
    }
}


// [ANCHOR B-1] Theme and configuration change listeners (called during extension activate)
export function registerDecorationWatchers(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.window.onDidChangeActiveTextEditor(() => {
            // [ANCHOR B-3] Also refresh when switching active editors, covering cases where visible set hasn't changed
            updateDecorations();
        }),
        vscode.window.onDidChangeActiveColorTheme(() => {
            // Theme changes may affect color mapping → trigger redirection
            updateDecorations();
        }),
        vscode.workspace.onDidChangeConfiguration(e => {
            // Plugin config changes (default color, hugeFile threshold, supported languages/extensions, etc.)
            if (
                e.affectsConfiguration('AndreaNovelHelper') ||
                e.affectsConfiguration('workbench.colorTheme')
            ) {
                updateDecorations();
            }
        })
    );
}
