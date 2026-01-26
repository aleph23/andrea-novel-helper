/* eslint-disable curly */
// src/completionProvider.ts
import * as vscode from 'vscode';
import { Role } from '../extension';
import { getPrefix, typeColorMap } from '../utils/utils';
// Use global roles exported from activate.ts (reference kept up-to-date via in-place clearing + pushing)
import { roles } from '../activate';
import { FIELD_ALIASES, getExtensionFields } from '../utils/Parser/markdownParser';
import { containsPrefix, getSegmenterType } from '../utils/segmenter';

const DEFAULT_SYMBOL_PREFIXES = ['@'];
type TriggerMode = 'loose' | 'startsWith' | 'symbolLoose' | 'symbolStartsWith';
type TriggerModeRaw = TriggerMode | 'symbolPrefix'; // symbolPrefix for backward compatibility, internally equivalent to symbolLoose

/**
 * Check if content contains Markdown formatting
 */
function containsMarkdownFormatting(content: string): boolean {
    if (!content) return false;

    // Check if content already contains Markdown formatting or list symbols
    const hasMarkdownFormatting = /(\*\*|__|\*|_|`|#{1,6}\s|^\s*[-*+]\s|^\s*\d+\.\s|^>\s)/m.test(content);
    const hasUnicodeList = /^[\s]*[•◦▪▫‣⁃∙▸▹▻►⋆★☆♦♧♠♣♡♢]\s/m.test(content);
    const hasChineseList = /^[\s]*([一二三四五六七八九十]+[、．]|\d+[、．]|[（(]\d+[）)]|[（(][一二三四五六七八九十]+[）)])\s/m.test(content);

    return hasMarkdownFormatting || hasUnicodeList || hasChineseList;
}

/**
 * Format content for correct display in Markdown
 */
function formatContentForDisplay(content: string): string {
    if (!content) return '';

    // Check if content already contains Markdown formatting or list symbols
    const hasMarkdownFormatting = /(\*\*|__|\*|_|`|#{1,6}\s|^\s*[-*+]\s|^\s*\d+\.\s|^>\s)/m.test(content);
    const hasUnicodeList = /^[\s]*[•◦▪▫‣⁃∙▸▹▻►⋆★☆♦♧♠♣♡♢]\s/m.test(content);
    const hasChineseList = /^[\s]*([一二三四五六七八九十]+[、．]|\d+[、．]|[（(]\d+[）)]|[（(][一二三四五六七八九十]+[）)])\s/m.test(content);

    if (hasMarkdownFormatting || hasUnicodeList || hasChineseList) {
        // Content already contains formatting, convert to Markdown-compatible format
        return convertToMarkdownList(content);
    } else {
        // Plain text content, handle line breaks intelligently
        return handlePlainTextContent(content);
    }
}

/**
 * Handle line breaks for plain text content
 */
function handlePlainTextContent(content: string): string {
    const lines = content.split('\n');

    // Use hard line breaks if there are only one or two lines
    if (lines.length <= 2) {
        return content.replace(/\n/g, '  \n');
    }

    // For multiline content, check if it's in paragraph format
    const processedLines = lines.map((line, index) => {
        const trimmedLine = line.trim();

        // Preserve empty lines
        if (trimmedLine === '') {
            return '';
        }

        // Check if current line might be the start of a paragraph (longer lines)
        const isLongLine = trimmedLine.length > 20;
        const nextLine = index < lines.length - 1 ? lines[index + 1].trim() : '';
        const prevLine = index > 0 ? lines[index - 1].trim() : '';

        // If current line is long and next line is also long (likely a continuous paragraph), do not add a hard line break
        if (isLongLine && nextLine.length > 20 && nextLine !== '') {
            return line;
        }

        // Add hard line break if line is short, is the last line, or the next line is empty
        if (!isLongLine || index === lines.length - 1 || nextLine === '') {
            return line + '  ';
        }

        return line;
    });

    return processedLines.join('\n');
}

/**
 * Convert various list formats to Markdown-compatible format
 */
function convertToMarkdownList(content: string): string {
    let result = content
        // Convert Unicode list symbols to Markdown format
        .replace(/^([\s]*)[•◦▪▫‣⁃∙▸▹▻►⋆★☆♦♧♠♣♡♢]\s*/gm, '$1- ')
        // Convert Chinese numbering to Markdown format
        .replace(/^([\s]*)([一二三四五六七八九十]+[、．]|\d+[、．])\s*/gm, '$1- ')
        .replace(/^([\s]*)[（(](\d+|[一二三四五六七八九十]+)[）)]\s*/gm, '$1- ');

    // Intelligent line break handling: only add hard line breaks between non-list lines
    const lines = result.split('\n');
    const processedLines = lines.map((line, index) => {
        const isCurrentLineList = /^[\s]*[-*+]\s/.test(line);
        const isNextLineList = index < lines.length - 1 && /^[\s]*[-*+]\s/.test(lines[index + 1]);
        const isPreviousLineList = index > 0 && /^[\s]*[-*+]\s/.test(lines[index - 1]);

        // Do not add hard line break if current/next line is a list item or it's an empty line between list items
        if (isCurrentLineList || isNextLineList || (line.trim() === '' && (isPreviousLineList || isNextLineList))) {
            return line;
        }

        // Add hard line break marker in other cases
        return line + '  ';
    });

    return processedLines.join('\n');
}

/**
 * Matching in startsWith mode: prioritizes whole string start matches, then sub-word start matches after segmentation/symbol splitting
 */
function matchesStartsWith(name: string, prefix: string): boolean {
    if (name.startsWith(prefix)) return true;
    const tokens = name.split(/[\s·•\-\._（）()\[\]【】<>、，,;；{}]+/).filter(Boolean);
    return tokens.some(tok => tok.startsWith(prefix));
}

function buildSymbolMatch(uptoCursor: string, symbols: string[]): { matchedSymbol: string; prefix: string } | undefined {
    if (!symbols.length) return undefined;
    // Construct regex like (@|#)(\S*)$ to capture the last symbol and following non-whitespace string
    const escaped = symbols
        .filter(s => s.length)
        .map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!escaped.length) return undefined;
    const re = new RegExp(`(?:${escaped.join('|')})(\\S*)$`);
    const m = uptoCursor.match(re);
    if (!m) return undefined;
    const suffix = m[1] ?? '';
    // m[0] is symbol+suffix, symbol length = m[0].length - suffix.length
    const matchedSymbol = m[0].slice(0, m[0].length - suffix.length);
    return { matchedSymbol, prefix: suffix };
}

// Export a clean CompletionItemProvider
export function createRoleCompletionProvider(): vscode.CompletionItemProvider {
    return {
        provideCompletionItems(document, position) {
                const fullLine = document.lineAt(position).text;
                const uptoCursor = fullLine.slice(0, position.character);

                const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
                const min = cfg.get<number>('minChars')!;
                const triggerModeRaw = cfg.get<TriggerModeRaw>('completion.triggerMode', 'loose');
                const triggerMode: TriggerMode = triggerModeRaw === 'symbolPrefix' ? 'symbolLoose' : triggerModeRaw;
                const isSymbolMode = triggerMode === 'symbolLoose' || triggerMode === 'symbolStartsWith';
                const useStartsWith = triggerMode === 'startsWith' || triggerMode === 'symbolStartsWith';
                const symbolPrefixes = cfg.get<string[]>('completion.symbolPrefixes', DEFAULT_SYMBOL_PREFIXES) || DEFAULT_SYMBOL_PREFIXES;
                const debug = cfg.get<boolean>('debug.completionLog', false);
                const defaultColor = cfg.get<string>('defaultColor')!;

                // Parse symbol and actual prefix
                let matchedSymbol: string | undefined;
                let prefix = '';
                if (isSymbolMode) {
                    const symMatch = buildSymbolMatch(uptoCursor, symbolPrefixes);
                    if (!symMatch) {
                        if (debug) {
                            try {
                                console.log(`[ANH][Completion] skip: symbol mode but no symbol matched. upto='${uptoCursor}' symbols=${symbolPrefixes.join(',')}`);
                            } catch {}
                        }
                        return;
                    }
                    matchedSymbol = symMatch.matchedSymbol;
                    prefix = symMatch.prefix;
                } else {
                    prefix = getPrefix(uptoCursor);
                }

                const allowEmptyPrefix = isSymbolMode && prefix.length === 0;
                if (!allowEmptyPrefix && prefix.length === 0) return;
                if (prefix.length < min && !allowEmptyPrefix) return;

                if (debug) {
                    try {
                        const totalRoles = roles.length;
                        console.log(`[ANH][Completion] invoke prefix='${prefix}' len=${prefix.length} min=${min} mode=${triggerMode} symbol='${matchedSymbol ?? ''}' rolesTotal=${totalRoles}`);
                    } catch {}
                }

                // 1. Filter roles, skipping those with type "Sensitive Word" (multiple safeguards: will re-check later)
                const skippedSensitive: string[] = [];
                // Pre-build set of sensitive names and aliases (for additional safeguard filtering)
                const sensitiveNameSet = new Set<string>();
                for (const r of roles) if (r.type === 'Sensitive Word') {
                    sensitiveNameSet.add(r.name);
                    for (const al of r.aliases || []) sensitiveNameSet.add(al);
                }
                const segmenterType = getSegmenterType();
                const matchedRoles = roles.filter(role => {
                    if (role.type === 'Sensitive Word') { skippedSensitive.push(role.name); return false; }
                    const names = [role.name, ...(role.aliases || [])];
                    // If all names are in the sensitive set (theoretically shouldn't happen as they were filtered above), return false
                    if (names.every(n => sensitiveNameSet.has(n))) return false;
                    return names.some(n => {
                        if (useStartsWith) return prefix ? matchesStartsWith(n, prefix) : true;
                        return prefix ? containsPrefix(n, prefix, segmenterType) : true;
                    });
                });
                if (!matchedRoles.length) {
                    if (debug) console.log(`[ANH][Completion] no matched roles for prefix='${prefix}'`);
                    return;
                }

                // 2. Generate CompletionItems for all names
                const items: vscode.CompletionItem[] = [];
                let roleIdx = 0;
                for (const role of matchedRoles) {
                    const allNames = [role.name, ...(role.aliases || [])];
                    // Internal sorting: startsWith matches -> includes matches
                    allNames.sort((a, b) => {
                        const ak = a.startsWith(prefix) ? 0 : a.includes(prefix) ? 1 : 2;
                        const bk = b.startsWith(prefix) ? 0 : b.includes(prefix) ? 1 : 2;
                        if (ak !== bk) return ak - bk;
                        return a.localeCompare(b, 'zh');
                    });

                    let nameIdx = 0;
                    for (const nameItem of allNames) {
                        const item = new vscode.CompletionItem(nameItem, vscode.CompletionItemKind.Text);
                        item.insertText = nameItem;
                        const removeLen = prefix.length + (matchedSymbol ? matchedSymbol.length : 0);
                        const startCol = Math.max(0, position.character - removeLen);
                        item.range = new vscode.Range(position.line, startCol, position.line, position.character);
                        // filterText needs to include the trigger symbol to prevent VSCode filtering it out when using @
                        const typedInput = (matchedSymbol ?? '') + prefix;
                        item.filterText = typedInput + nameItem;

                        // detail - show brief info only to avoid clutter
                        const details: string[] = [];
                        if (role.description) {
                            // Show only the first line of the description in details
                            const firstLine = role.description.split('\n')[0].trim();
                            if (firstLine) {
                                details.push(firstLine.substring(0, 50) + (firstLine.length > 50 ? '...' : ''));
                            }
                        }
                        details.push(`Type: ${role.type}`);
                        if (role.affiliation) details.push(`Affiliation: ${role.affiliation}`);
                        item.detail = details.join(' | ');

                        // documentation - show full information
                        const md = new vscode.MarkdownString();

                        // Color display consistent with Hover: use inline SVG squares for visibility across themes
                        const color = role.color || typeColorMap[role.type] || defaultColor;
                        try {
                            const svg = `<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"16\" height=\"16\"><rect width=\"16\" height=\"16\" fill=\"${color}\"/></svg>`;
                            const b64 = Buffer.from(svg).toString('base64');
                            const uri = `data:image/svg+xml;base64,${b64}`;
                            md.appendMarkdown(`**Color**: ![](${uri}) \`${color}\``);
                        } catch {
                            md.appendMarkdown(`**Color**: \`${color}\``);
                        }
                        md.appendMarkdown(`\n\n**Type**: ${role.type}`);
                        if (role.affiliation) md.appendMarkdown(`\n\n**Affiliation**: ${role.affiliation}`);

                        // Show description
                        if (role.description) {
                            const formattedDescription = formatContentForDisplay(role.description);
                            // Check for Markdown formatting; if present, show on a new line
                            if (containsMarkdownFormatting(role.description)) {
                                md.appendMarkdown(`\n\n**Description**:\n\n${formattedDescription}`);
                            } else {
                                md.appendMarkdown(`\n\n**Description**: ${formattedDescription}`);
                            }
                        }

                        // Show path information
                        if (role.packagePath || role.sourcePath) {
                            if (role.packagePath) {
                                md.appendMarkdown(`\n\n**Package Path**: ${role.packagePath}`);
                            }
                            if (role.sourcePath) {
                                const fileName = role.sourcePath.split(/[/\\]/).pop() || role.sourcePath;
                                md.appendMarkdown(`\n\n**Source File**: ${fileName}`);
                            }
                        }

                        // Show extension fields
                        const extensionFields = getExtensionFields(role);
                        for (const [fieldName, value] of extensionFields) {
                            const displayName = FIELD_ALIASES[fieldName] || fieldName;
                            const formattedValue = formatContentForDisplay(String(value));
                            // Check for Markdown formatting; if present, show on a new line
                            if (containsMarkdownFormatting(String(value))) {
                                md.appendMarkdown(`\n\n**${displayName}**:\n\n${formattedValue}`);
                            } else {
                                md.appendMarkdown(`\n\n**${displayName}**: ${formattedValue}`);
                            }
                        }

                        md.isTrusted = true;
                        item.documentation = md;

                        // sortText ensures overall ordering
                        const nameKind = nameItem.startsWith(prefix) ? 0 : 1;
                        item.sortText =
                            `${roleIdx.toString().padStart(3, '0')}_` +
                            `${nameKind}_` +
                            `${nameIdx.toString().padStart(3, '0')}`;

                        items.push(item);
                        nameIdx++;
                    }
                    roleIdx++;
                }

                // 3. Ultimate safeguard: re-filter sensitive words (in case of a race condition during async type updates)
                // 4. Add replacement suggestions for sensitive word fixes (compatible with legacy 'fixs' field)
                for (const r of roles) {
                    const fixesArr: string[] | undefined = (r as any).fixes || (r as any).fixs;
                    if (r.type !== 'Sensitive Word' || !Array.isArray(fixesArr)) continue;
                    for (const fix of fixesArr) {
                        if (!fix || typeof fix !== 'string') continue;
                        const fixMatched = prefix ? (useStartsWith ? fix.startsWith(prefix) : fix.includes(prefix)) : true;
                        if (!fixMatched) continue; // Same trigger logic as regular items
                        if (fix.length < min) continue;
                        // Avoid duplicates with existing items
                        if (items.some(it => typeof it.label === 'string' ? it.label === fix : it.label.label === fix)) continue;
                        const item = new vscode.CompletionItem(fix, vscode.CompletionItemKind.Snippet);
                        item.insertText = fix;
                        const removeLen = prefix.length + (matchedSymbol ? matchedSymbol.length : 0);
                        const startCol = Math.max(0, position.character - removeLen);
                        item.range = new vscode.Range(position.line, startCol, position.line, position.character);
                        const typedInput = (matchedSymbol ?? '') + prefix;
                        item.filterText = typedInput + fix;
                        item.detail = `Fix: From Sensitive Word "${r.name}"`;
                        const md = new vscode.MarkdownString();
                        md.appendMarkdown(`Replace sensitive word \`${r.name}\` with: **${fix}**`);
                        if (r.description) md.appendMarkdown(`\n\nOriginal description: ${r.description.split('\n')[0]}`);
                        if (r.sourcePath) {
                            const fn = r.sourcePath.split(/[/\\]/).pop() || r.sourcePath;
                            md.appendMarkdown(`\n\nSource: ${fn}`);
                        }
                        md.isTrusted = true;
                        item.documentation = md;
                        // Sort after regular roles using high index 999
                        item.sortText = `999_fix_${fix}`;
                        items.push(item);
                    }
                }

                const finalItems = items.filter(it => {
                    if (/Type: .*Sensitive Word/.test(it.detail || '')) return false; // Detail safeguard
                    // Also filter out if the label or insertText hits the sensitive set (covers aliases)
                    const labelStr = typeof it.label === 'string' ? it.label : it.label.label;
                    if (labelStr && sensitiveNameSet.has(labelStr)) return false;
                    if (typeof it.insertText === 'string' && sensitiveNameSet.has(it.insertText)) return false;
                    return true;
                });
                if (debug) {
                    const removed = items.length - finalItems.length;
                    console.log(`[ANH][Completion] emit items count=${finalItems.length} distinctRoles=${matchedRoles.length} removedSensitive=${removed} initiallySkippedSensitive=${skippedSensitive.length}`);
                    if (removed || skippedSensitive.length) {
                        console.log('[ANH][Completion] sensitiveSkippedList=', skippedSensitive.slice(0,20));
                    }
                }
                return new vscode.CompletionList(finalItems, /* isIncomplete */ true);
        }
    };
}
