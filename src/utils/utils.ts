import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as chardet from 'jschardet';
import * as iconv from 'iconv-lite';
import JSON5 from 'json5';
import * as fastGlob from 'fast-glob';

/* eslint-disable curly */
import { Role, segmenter } from "../extension";
import { getLastWord } from './segmenter';
import { _onDidChangeRoles, _onDidFinishRoles, cleanRoles, roles, sensitiveSourceFiles } from '../activate';
import { globalFileCache } from '../context/fileCache';
import { parseMarkdownRoles } from './Parser/markdownParser';
import { generateCSpellDictionary } from './generateCSpellDictionary';
import { generateUUIDv7, generateRoleNameHash } from './uuidUtils';
import { ensureRoleUUIDs, fixInvalidRoleUUIDs } from './roleUuidManager';
import { loadRelationships, updateRelationships } from './relationshipLoader';
import { enhanceAllRolesWithRelationships, clearRelationshipProperties } from './roleRelationshipEnhancer';
import { SmartRoleAdder } from './roleMerger';

// Create global role manager
export let roleManager: SmartRoleAdder | null = null;

/**
 * Intelligently add role to roles array
 * If roleManager exists, use it to handle merging
 */
function addRole(role: Role) {
	if (roleManager) {
		roleManager.addRole(role);
	} else {
		// If roleManager is not initialized (e.g. legacy loading), add directly
		roles.push(role);
	}
}

/**
 * Scan external folders for folders containing __init__.ojson5
 * @param basePath Base path to scan
 * @param externalFolders Array to store found external folders
 * @param workspaceRoot Workspace root path, used to exclude novel-helper directory
 */
function scanExternalRoleFolders(basePath: string, externalFolders: string[], workspaceRoot: string): void {
    try {
        if (!fs.existsSync(basePath)) return;

        // Exclude novel-helper directory (as it is processed separately)
        if (path.relative(workspaceRoot, basePath).startsWith('novel-helper')) {
            return;
        }

        // Get ignored directory configuration
        const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
        const ignoredDirectories = cfg.get<string[]>('externalFolder.ignoredDirectories', [
            '.git', '.vscode', '.idea', 'node_modules', 'dist', 'build', 'out', '.DS_Store', 'Thumbs.db'
        ]);

        // Check if current directory is in the ignore list
        const dirName = path.basename(basePath);
        if (ignoredDirectories.includes(dirName)) {
            console.log(`[loadRoles][scan] Skipping ignored directory: ${basePath}`);
            return;
        }

        // Check if current directory contains __init__.ojson5
        const initFilePath = path.join(basePath, '__init__.ojson5');
        if (fs.existsSync(initFilePath)) {
            externalFolders.push(basePath);
            return; // If init file is found, do not scan subdirectories
        }

        // Recursively scan subdirectories
        const entries = fs.readdirSync(basePath, { withFileTypes: true });
        for (const entry of entries) {
            if (entry.isDirectory()) {
                const fullPath = path.join(basePath, entry.name);

                // Skip ignored directories
                if (ignoredDirectories.includes(entry.name)) {
                    console.log(`[loadRoles][scan] Skipping ignored subdirectory: ${fullPath}`);
                    continue;
                }

                scanExternalRoleFolders(fullPath, externalFolders, workspaceRoot);
            }
        }
    } catch (error) {
        console.warn(`Error scanning external folder: ${basePath}`, error);
    }
}

export interface TextStats {
    cjkChars: number;
    asciiChars: number;
    words: number;
    nonWSChars: number;
    nonWSNoPunct: number;
    total: number;
}

/**
 * Split into words using segmenter and take the last word as the completion prefix
 */
export function getPrefix(line: string): string {
	// Use enhanced segmenter to get the last word
	const last = getLastWord(line);

	// Optional debug output
	try {
		const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
		if (cfg.get<boolean>('debugCompletion', false)) {
			console.log('[ANH][getPrefix] line=', line, ' -> prefix=', last);
		}
	} catch { /* ignore */ }
	return last;
}

// Role type to default color mapping
export const typeColorMap: Record<string, string> = {
	Protagonist: '#FFD700', // Gold
	Supporting: '#ADD8E6',  // Light Blue
	'Crossover': '#90EE90', // Light Green
	'Regex': '#FFA500'      // Orange
};

/**
 * Get the list of supported language IDs from user settings
 * @returns Array of supported VS Code language IDs
 */
export const getSupportedLanguages = (): string[] => {
	const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
	// Defaults include markdown / plaintext / json5 / ojson / rjson
	const fileTypes = cfg.get<string[]>('supportedFileTypes', ['markdown', 'plaintext', 'json5', 'ojson', 'rjson', 'tjson5'])!;
	return fileTypes.map((t: string): string =>
		t === 'txt' ? 'plaintext' : t
	);
};

/**
 * Language ID -> File Extension mapping table
 */
const langToExt: Record<string, string> = {
	markdown: 'md',
	plaintext: 'txt',
	javascript: 'js',
	typescript: 'ts',
	ojson: 'ojson',
	rjson: 'rjson',
	// Add other languages where extension differs from ID here
};

/**
 * Get the list of supported file extensions from user settings
 * @returns Array of lowercase extensions without '.', e.g., ['md','txt']
 */
export const getSupportedExtensions = (): string[] => {
	const langs = getSupportedLanguages();
	// If not in the mapping table, return the original lang ID
	return langs
		.map(lang => langToExt[lang] ?? lang)
		.filter((ext): ext is string => !!ext);
};

// Determine if it's a huge file
export function isHugeFile(doc: vscode.TextDocument | { getText(): string }, threshold?: number): boolean {
	try {
		const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
		const th = threshold ?? cfg.get<number>('hugeFile.thresholdBytes', 50 * 1024)!;
		// Use UTF-16 length approximation; Buffer.byteLength is more accurate but requires another allocation
		const len = doc.getText().length; // doc.getText can still be expensive for large files, though VSCode should have it in memory
		// Estimate bytes: most CJK chars are 3 bytes in UTF-8, English is 1 byte; use 1.8 average for a quick estimate
		const approxBytes = Math.round(len * 1.8);
		return approxBytes > th;
	} catch {
		return false;
	}
}

// Tokenization function: handles mixed formats like Romaji, English, Pinyin, etc.
export function tokenizeComplexNames(name: string): string[] {
	const tokens: string[] = [];

	// 1. Handle common compound word separators (hyphen, underscore, space)
	const separatorRegex = /[-_\s]+/;
	if (separatorRegex.test(name)) {
		tokens.push(...name.split(separatorRegex));
	}

	// 2. Handle camelCase or PascalCase
	const camelCaseParts = name.split(/(?=[A-Z][a-z]|[\d])/);
	if (camelCaseParts.length > 1) {
		tokens.push(...camelCaseParts);
	}

	// 3. Handle Pinyin (with and without tones)
	const pinyinRegex = /[a-z]+[1-5]?/g;
	const pinyinMatches = name.match(pinyinRegex);
	if (pinyinMatches && pinyinMatches.join('') === name.toLowerCase()) {
		tokens.push(...pinyinMatches);
	}

	// 4. Handle Romaji (Japanese)
	const romajiRegex = /[a-z]+/g;
	const romajiMatches = name.match(romajiRegex);
	if (romajiMatches && romajiMatches.join('') === name.toLowerCase()) {
		tokens.push(...romajiMatches);
	}

	// 5. Handle alphanumeric combinations (e.g., R2D2, GPT4)
	const alphanumericRegex = /([a-z]+|\d+)/gi;
	const alphanumericMatches = name.match(alphanumericRegex);
	if (alphanumericMatches && alphanumericMatches.length > 1) {
		tokens.push(...alphanumericMatches);
	}

	// Return deduplicated valid tokens (length at least 2)
	return [...new Set(tokens.filter(token => token.length > 1))];
}

// Tool: check if two ranges [s1,e1) and [s2,e2) overlap
export function rangesOverlap(
	s1: number, e1: number,
	s2: number, e2: number
): boolean {
	return s1 < e2 && s2 < e1;
}

// Tool: escape special characters for regex
export function escapeRegExp(str: string): string {
	return str.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
}

/**
 * Read a text file, automatically detect encoding, and decode accordingly
 * @param filePath Full file path
 * @returns File content as string
 */
export async function readTextFileDetectEncoding(filePath: string): Promise<string> {
	// 1. Read into Buffer (without enforcing utf8)
	const buffer = await fs.promises.readFile(filePath);
	const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
	const debug = cfg.get<boolean>('wordCount.debug', false);

	// 2. Detect the most likely encoding (short Chinese text can sometimes be misidentified as ASCII / windows-1252)
	const detect = chardet.detect(buffer);
	const rawEncoding = (detect && detect.encoding) ? detect.encoding : 'utf-8';
	let encoding = rawEncoding;
	let text = iconv.decode(buffer, encoding);

	// 3. 质量评估：若出现大量替换符 � 或 明显丢失 CJK，则尝试 UTF-8 / GB18030 回退
	const replacementCount = (text.match(/�/g) || []).length;
	const cjkCount = (text.match(/[\p{Script=Han}]/gu) || []).length;
	// Recognition criteria:
	//  - Common Chinese extensions (.md/.txt) & file size > 0
	//  - (Replacement character ratio > 2%) OR (Detected encoding is not UTF-family and cjkCount = 0 and buffer contains >=2 bytes >= 0x80)
	const looksBinary = buffer.every(b => b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126));
	if (buffer.length > 0) {
		const highBytes = buffer.filter(b => b >= 0x80).length;
		const replRatio = replacementCount / Math.max(1, text.length);
		const needFallback = (
			replRatio > 0.02 ||
			((/^(GB2312|GBK|windows-1252|ISO-8859-1)$/i.test(encoding)) && cjkCount === 0 && highBytes >= 2)
		);
		if (needFallback) {
			// Try UTF-8 first
			try {
				const utf8 = iconv.decode(buffer, 'utf-8');
				const utf8Cjk = (utf8.match(/[\p{Script=Han}]/gu) || []).length;
				const utf8Repl = (utf8.match(/�/g) || []).length;
				if (utf8Cjk > cjkCount && utf8Repl / Math.max(1, utf8.length) < replRatio) {
					text = utf8; encoding = 'utf-8';
				} else if (/^(GB2312|GBK|windows-1252|ISO-8859-1)$/i.test(rawEncoding)) {
					// Then try GB18030 (superset encoding)
					const gb18030 = iconv.decode(buffer, 'GB18030');
					const gbCjk = (gb18030.match(/[\p{Script=Han}]/gu) || []).length;
					if (gbCjk > cjkCount) { text = gb18030; encoding = 'GB18030'; }
				}
			} catch {/* ignore fallback errors */}
		}
	}

	if (debug) {
		console.log('[WordCount][decode]', path.basename(filePath), {
			len: buffer.length,
			encoding: rawEncoding,
			finalEncoding: encoding,
			replacementCount,
			cjkCount: (text.match(/[\p{Script=Han}]/gu) || []).length,
			looksBinary
		});
	}

	return text;
}

/**
 * Count the total of "CJK characters" + "English words" in the text
 * @param text Any mixed Chinese-English text
 * @returns Total count of CJK characters + English words
 */
export function countWordsMixed(text: string): number {
	// 1) CJK characters: use Unicode script property to match all Han characters
	const cjkMatches = text.match(/[\p{Script=Han}]/gu) || [];

	// 2) English words: sequences of alphanumeric/underscores, split by word boundaries
	const enMatches = text.match(/\b[A-Za-z0-9_]+\b/g) || [];

	return cjkMatches.length + enMatches.length;
}

export function analyzeText(text: string): TextStats {
    const cjkMatch = text.match(/[\p{Script=Han}]/gu) || [];
    const wordMatch = text.match(/\b[A-Za-z0-9_]+\b/g) || [];
    const nonWS = text.match(/\S/gu) || [];
    const ascii = text.match(/[\x00-\x7F]/g) || [];
    const nonPunctNonWS = text.match(/[^\s\p{P}]/gu) || [];

    const cjkChars = cjkMatch.length;
    const words = wordMatch.length;
    const nonWSChars = nonWS.length;
    const nonWSNoPunct = nonPunctNonWS.length;
    const asciiChars = ascii.filter(ch => !/[\p{Script=Han}]/u.test(ch)).length;
    const total = cjkChars + words;

    return { cjkChars, asciiChars, words, nonWSChars, nonWSNoPunct, total };
}

export async function countAndAnalyze(fullPath: string): Promise<TextStats> {
    const text = await readTextFileDetectEncoding(fullPath);
    return analyzeText(text);
}


/**
 * Accumulate two TextStats
 */
export function mergeStats(a: TextStats, b: TextStats): TextStats {
    return {
        cjkChars: a.cjkChars + b.cjkChars,
        asciiChars: a.asciiChars + b.asciiChars,
        words: a.words + b.words,
        nonWSChars: a.nonWSChars + b.nonWSChars,
        nonWSNoPunct: a.nonWSNoPunct + b.nonWSNoPunct,
        total: a.total + b.total
    };
}



/**
 * Load role library via package manager: recursively scan all packages under novel-helper directory
 * @param forceRefresh Whether to force refresh all files (ignoring cache)
 * @param changedFiles List of specific files to update (for incremental updates)
 */
export function loadRoles(forceRefresh: boolean = false, changedFiles?: string[]) {

	// If changedFiles is provided, follow the original synchronous incremental path for compatibility;
	// otherwise, start asynchronous batch scanning.

	const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
	const folders = vscode.workspace.workspaceFolders;
	if (!folders || !folders.length) {
		console.error('loadRoles: No workspace folders found');
		return;
	}
	const root = folders[0].uri.fsPath;
	const novelHelperRoot = path.join(root, 'novel-helper');

	console.log(`loadRoles: workspace root = ${root}`);
	console.log(`loadRoles: novel-helper root = ${novelHelperRoot}`);

	// Search for external folders containing __init__.ojson5
	const externalRoleFolders: string[] = [];
	for (const folder of folders) {
		const folderPath = folder.uri.fsPath;
		scanExternalRoleFolders(folderPath, externalRoleFolders, folderPath);
	}
	console.log(`loadRoles: Found ${externalRoleFolders.length} external role folders:`, externalRoleFolders);

	// Clear cache if forceRefresh is requested
	if (forceRefresh) {
		globalFileCache.clear();
		cleanRoles();
		sensitiveSourceFiles.clear();
		// Re-initialize role manager
		roleManager = new SmartRoleAdder(roles);
	} else if (!roleManager) {
		// Initialize role manager on first load
		roleManager = new SmartRoleAdder(roles);
	}

	// Check if novel-helper directory exists
	if (!fs.existsSync(novelHelperRoot)) {
		console.warn(`loadRoles: novel-helper directory does not exist: ${novelHelperRoot}`);
		// Attempt to load files the traditional way (backward compatibility)
		loadTraditionalRoles(forceRefresh, changedFiles);
		return;
	}

	// Incremental file updates remain synchronous
	if (changedFiles && changedFiles.length > 0) {
		console.log(`loadRoles: Incrementally updating ${changedFiles.length} files`);
		performIncrementalUpdate(changedFiles, novelHelperRoot);

		// Incrementally update relationship table
		updateRelationships(changedFiles, novelHelperRoot).then(() => {
			// Clear old relationship properties from all roles once update completes
			clearRelationshipProperties(roles);
			// Add new relationship properties to all roles
			const enhanceResult = enhanceAllRolesWithRelationships(roles);
			console.log(`[loadRoles] Incremental relationship property enhancement complete: ${enhanceResult.totalRoles} total roles, ${enhanceResult.enhancedRoles} enhanced, ${enhanceResult.totalRelationshipProperties} total properties`);

			// Show notification for relationship changes (not on initial full load)
			try {
				const relFiles = (changedFiles || []).filter(f => {
					const n = f.toLowerCase();
					return n.endsWith('.rjson5') || n.endsWith('.json5') && /relationship|relation|connections|links|关系|关联|连接|联系/.test(path.basename(n));
				});
				if (relFiles.length > 0) {
					const MAX_SHOW = 5;
					const names = relFiles.map(f => path.basename(f));
					const shown = names.slice(0, MAX_SHOW).join(', ');
					const more = names.length > MAX_SHOW ? ` and ${names.length - MAX_SHOW} others` : '';
					vscode.window.showInformationMessage(`Relationship file changes detected: ${shown}${more}`);
				}
			} catch (e) {
				console.error('[loadRoles] Failed to show relationship change notification', e);
			}
		}).catch(error => {
			console.error('[loadRoles] Failed to incrementally update relationship table:', error);
		});

		_onDidChangeRoles.fire();
		generateCSpellDictionary();
		return;
	}

	// Full asynchronous scan: read directories in batches to avoid blocking main thread
	if (!forceRefresh) { cleanRoles(); }

	// Support subdirectory breakpoint scanning: if a directory is truncated at batch end, record its index and cached entries
	let pendingDirs: { abs: string; rel: string; entries?: fs.Dirent[]; index?: number }[] = [];
	let processedFiles = 0; // Number of processed role files
	let statusBar: vscode.StatusBarItem | undefined;
	let statusBarTimer: NodeJS.Timeout | undefined;
	function ensureStatusBar() {
		if (!statusBar) {
			statusBar = vscode.window.createStatusBarItem('andrea.characterLoading', vscode.StatusBarAlignment.Left, 0);
			statusBar.name = 'Role Loading';
			statusBar.text = '$(sync~spin) Loading roles...';
			statusBar.tooltip = 'Asynchronously scanning novel-helper role library';
			statusBar.show();
		}
	}
	function updateStatusBar(final = false) {
		if (!statusBar) return;
		if (final) {
			statusBar.text = `$(check) Role loading complete (${roles.length})`;
			statusBar.tooltip = `Loaded ${roles.length} role file items`;
			// Remove after 1.5 seconds
			setTimeout(() => { statusBar?.dispose(); statusBar = undefined; }, 1500);
		} else {
			statusBar.text = `$(sync~spin) Loading roles... ${roles.length} loaded`;
			statusBar.tooltip = `Processed files: ${processedFiles}, Current total roles: ${roles.length}, Remaining directory queue: ${pendingDirs.length}`;
		}
	}
	if (fs.existsSync(novelHelperRoot)) {
		pendingDirs.push({ abs: novelHelperRoot, rel: '', index: 0 });
	} else {
		console.warn(`loadRoles: novel-helper directory does not exist: ${novelHelperRoot} (asynchronous scan paused)`);
	}

	// Add external folders to scanning queue
	for (const externalFolder of externalRoleFolders) {
		const relPath = path.relative(root, externalFolder);
		pendingDirs.push({ abs: externalFolder, rel: relPath, index: 0 });
		console.log(`loadRoles: Added external folder to scanning queue: ${externalFolder} (rel: ${relPath})`);
	}

	if (!fs.existsSync(novelHelperRoot) && externalRoleFolders.length === 0) {
		loadTraditionalRoles(forceRefresh, changedFiles); // Still attempt traditional loading (synchronous)
		_onDidChangeRoles.fire();
		generateCSpellDictionary();
		return;
	}

	const BATCH_SIZE = 25; // Max file/directory items per batch
	function processNextBatch() {
		const start = Date.now();
		let processed = 0;
		while (pendingDirs.length && processed < BATCH_SIZE) {
			const dirTask = pendingDirs.shift()!;
			const { abs, rel } = dirTask;
			if (!fs.existsSync(abs)) continue;
			let entries: fs.Dirent[];
			let startIndex = dirTask.index || 0;
			if (dirTask.entries) {
				entries = dirTask.entries;
			} else {
				try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { continue; }
			}
			for (let i = startIndex; i < entries.length; i++) {
				const entry = entries[i];
				const entryPath = path.join(abs, entry.name);
				console.log(`[loadRoles][scan] dir="${abs}" entry="${entry.name}" rel="${rel}" type=${entry.isDirectory()? 'dir':'file'}`);
				if (entry.isDirectory()) {
					if (entry.name === 'outline' || entry.name === '.anh-fsdb' || entry.name === 'typo' || entry.name === 'comments') continue;
					pendingDirs.push({ abs: entryPath, rel: rel ? path.join(rel, entry.name) : entry.name, index: 0 });
				} else if (entry.isFile()) {
					// Pass full path to isRoleFile for content sniffing (specifically for Markdown without keywords)
					const roleCandidate = isRoleFile(entry.name, entryPath);
					console.log(`[loadRoles][scan] file="${entryPath}" roleCandidate=${roleCandidate}`);
					if (roleCandidate) {
						try { loadRoleFile(entryPath, rel, entry.name); processedFiles++; } catch (e) { console.warn('loadRoleFile error', e); }
					} else if (/\.md$/i.test(entry.name)) {
						// Debug: log .md files that missed both keywords and head sniffing to help identify missing formats
						console.log('[loadRoles] Skipping Markdown file (not recognized as a role library)', entryPath);
					}
				}
				processed++;
				if (processed >= BATCH_SIZE) {
					// Directory not finished; save remaining items for next batch
					if (i < entries.length - 1) {
						pendingDirs.unshift({ abs, rel, entries, index: i + 1 });
						console.log(`[loadRoles][scan] pause dir="${abs}" resumeIndex=${i+1}/${entries.length}`);
					}
					break;
				}
			}
		}
		// Broadcast incremental progress after batch completion
		if (!statusBar && roles.length === 0) {
			// Delay display by 120ms to avoid flickering on very small projects
			if (!statusBarTimer) {
				statusBarTimer = setTimeout(() => { ensureStatusBar(); updateStatusBar(false); }, 120);
			}
		} else if (statusBar) {
			updateStatusBar(false);
		}
		_onDidChangeRoles.fire();
		// If directories remain, queue next batch using setImmediate/setTimeout(0)
		if (pendingDirs.length) {
			setTimeout(processNextBatch, 0);
		} else {
			// Scans complete
			console.log(`loadRoles: Asynchronous scan complete. Total ${roles.length} roles. Batch duration: ${Date.now() - start}ms (last batch)`);
			// Ensure status bar exists and shows complete status
			if (statusBarTimer) {
				clearTimeout(statusBarTimer);
				statusBarTimer = undefined;
			}
			if (!statusBar) {
				ensureStatusBar();
			}
			updateStatusBar(true);

			// Add UUIDs to roles (asynchronous, non-blocking)
			ensureRoleUUIDs(roles, true).catch(error => {
				console.error('[loadRoles] Failed to add UUIDs to roles:', error);
			});

			// Load relationship tables once roles are loaded
		loadRelationships(novelHelperRoot).then(() => {
			// Enhance all roles with relationship properties after loading completed
			const enhanceResult = enhanceAllRolesWithRelationships(roles);
			console.log(`[loadRoles] Relationship property enhancement complete: ${enhanceResult.totalRoles} total roles, ${enhanceResult.enhancedRoles} enhanced, ${enhanceResult.totalRelationshipProperties} total properties`);

			// Fire change event to notify UI update
			_onDidChangeRoles.fire();
		}).catch(error => {
			console.error('[loadRoles] Failed to load relationship tables:', error);
		});

			generateCSpellDictionary();
			// Fire final "Full Finish" event for last decorations/automata reconstruction
			_onDidFinishRoles.fire();
		}
	}
	processNextBatch();
}

/**
 * Recursively scan package directory to load all role files
 * @param currentDir Absolute path of the current directory to scan
 * @param relativePath Path relative to novel-helper
 */
function scanPackageDirectory(currentDir: string, relativePath: string) {
	if (!fs.existsSync(currentDir)) {
		return;
	}

	const entries = fs.readdirSync(currentDir, { withFileTypes: true });

	for (const entry of entries) {
		const entryPath = path.join(currentDir, entry.name);
		const entryRelativePath = relativePath ? path.join(relativePath, entry.name) : entry.name;

		if (entry.isDirectory()) {
			// Skip outline directory
			if (entry.name === 'outline') {
				continue;
			}
			// Skip internal file tracking database directory
			if (entry.name === '.anh-fsdb') {
				continue;
			}
			// Recursively scan subdirectories
			scanPackageDirectory(entryPath, entryRelativePath);
		} else if (entry.isFile()) {
			// Check if it's a role file (with path for content sniffing)
			if (isRoleFile(entry.name, entryPath)) {
				loadRoleFile(entryPath, relativePath, entry.name);
			}
		}
	}
}

/**
 * Recursively scan package directory and return all role files (optimized with fast-glob)
 * @param currentDir Absolute path of the current directory to scan
 * @param relativePath Path relative to novel-helper
 * @returns Array of relative paths for role files
 */
export function getPackageDirectory(currentDir: string, relativePath: string): string[] {
	if (!fs.existsSync(currentDir)) {
		return [];
	}

	try {
		// Build glob pattern: recursively find all files, excluding specific directories
		const globPattern = path.join(currentDir, '**/*').replace(/\\/g, '/');

		// Use fast-glob for parallel scanning
		const allFiles = fastGlob.sync(globPattern, {
			ignore: [
				'**/outline/**',     // Skip outline directory
				'**/.anh-fsdb/**',   // Skip internal file tracking database
				'**/typo/**',        // Skip typo directory
				'**/comments/**'     // Skip comments directory
			],
			dot: false,             // Do not include hidden files
			onlyFiles: true,        // Files only
			absolute: true          // Return absolute paths
		});

		const roleFiles: string[] = [];

		// Check each file to determine if it's a role file
		for (const filePath of allFiles) {
			const fileName = path.basename(filePath);
			// Pass path for content sniffing
			if (isRoleFile(fileName, filePath)) {
				// Calculate path relative to the provided relativePath
				const relativeFilePath = path.relative(path.join(currentDir, relativePath), filePath);
				roleFiles.push(relativeFilePath);
			}
		}

		return roleFiles;
	} catch (error) {
		console.error(`getPackageDirectory: fast-glob scan failed for ${currentDir}:`, error);
		// Fallback to original recursive implementation
		return getPackageDirectoryRecursive(currentDir, relativePath);
	}
}

/**
 * Fallback implementation for recursive package directory scanning (original logic)
 * @param currentDir Absolute path of the current directory to scan
 * @param relativePath Path relative to novel-helper
 * @returns Array of relative paths for role files
 */
function getPackageDirectoryRecursive(currentDir: string, relativePath: string): string[] {
	const roleFiles: string[] = [];

	if (!fs.existsSync(currentDir)) {
		return roleFiles;
	}

	const entries = fs.readdirSync(currentDir, { withFileTypes: true });

	for (const entry of entries) {
		const entryPath = path.join(currentDir, entry.name);
		const entryRelativePath = relativePath ? path.join(relativePath, entry.name) : entry.name;

		if (entry.isDirectory()) {
			// Skip outline directory
			if (entry.name === 'outline') {
				continue;
			}
			// Skip internal file tracking database directory
			if (entry.name === '.anh-fsdb') {
				continue;
			}
			// Recursively scan subdirectories
			const subFiles = getPackageDirectoryRecursive(entryPath, entryRelativePath);
			roleFiles.push(...subFiles);
		} else if (entry.isFile()) {
			// Check if it's a role file (with path for content sniffing)
			if (isRoleFile(entry.name, entryPath)) {
				roleFiles.push(entryRelativePath);
			}
		}
	}

	return roleFiles;
}

/**
 * Determine if a file is a role file
 */
export function isRoleFile(fileName: string, fileFullPath?: string): boolean {
	const lowerName = fileName.toLowerCase();
	const debugPrefix = `[isRoleFile] name="${fileName}" path="${fileFullPath || ''}"`;

	// .ojson5 is always a role file
	if (lowerName.endsWith('.ojson5')) {
		console.log(`${debugPrefix} ojson5Extension -> true`);
		return true;
	}

	// .rjson5 is always a relationship file, not a role file
	if (lowerName.endsWith('.rjson5')) {
		console.log(`${debugPrefix} rjson5Extension -> false`);
		return false;
	}

	// Regex pattern files only support JSON5
	if (lowerName.includes('regex-patterns') || lowerName.includes('regex')) {
		const ok = lowerName.endsWith('.json5');
		console.log(`${debugPrefix} keyword=regex -> ${ok}`);
		return ok;
	}

	const validExtensions = ['.json5', '.txt', '.md'];
	const hasValidExtension = validExtensions.some(ext => lowerName.endsWith(ext));

	if (!hasValidExtension) {
		console.log(`${debugPrefix} invalidExt`);
		return false;
	}

	// Check if filename contains role-related keywords
	const roleKeywords = [
		'character-gallery', 'character', 'role', 'roles',
		'sensitive-words', 'sensitive', 'vocabulary', 'vocab',
		'regex-patterns', 'regex'
	];
	// Common Chinese keywords
	const zhKeywords = [
		'角色', '人物', '敏感词', '词汇', '词庫', '词库', '正则', '正則', '正则表达式', '正則表達式'
	];

	// Match any keyword
	if (roleKeywords.some(k => lowerName.includes(k))) { console.log(`${debugPrefix} matchedEnglishKeyword`); return true; }
	if (zhKeywords.some(k => fileName.includes(k))) { console.log(`${debugPrefix} matchedChineseKeyword`); return true; }

	// Fallback: for .md, also accept names containing "gallery", "list", or "library"
	if (lowerName.endsWith('.md') && /(gallery|list|library)/.test(lowerName)) { console.log(`${debugPrefix} mdFallbackNamePattern`); return true; }

	// Further content sniffing: for .md without keywords, check structure in first few lines (reads top 4KB synchronously)
	if (fileFullPath && lowerName.endsWith('.md')) {
		try {
			const stat = fs.statSync(fileFullPath);
			if (stat.size <= 256 * 1024) { // Fast sniff only for files <= 256KB
				const fd = fs.openSync(fileFullPath, 'r');
				try {
					const buf = Buffer.alloc(4096);
					const bytes = fs.readSync(fd, buf, 0, buf.length, 0);
					const head = buf.slice(0, bytes).toString('utf8');
					// Criteria: contains h1/h2 title plus sections like "Description", "Alias", "Type", etc.
					const hasTopHeader = /^#\s+.+/m.test(head) || /^##\s+.+/m.test(head);
					const sniffFieldWords = [
						'描述','别名','类型','颜色','备注','简介','背景','性格','外貌','关系','标签','地理特征','地理分区','历史沿革','重要国家与地区','自然资源','文化特色',
						'affiliation','alias','aliases','type','color','description','background','personality','appearance','relationships','tags','notes'
					];
					const fieldHeaderRegex = new RegExp('^(#{2,4})\\s+(' + sniffFieldWords.map(w=>w.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|') + ')\\b','m');
					const hasFieldHeader = fieldHeaderRegex.test(head);
					if (hasTopHeader && hasFieldHeader) { console.log(`${debugPrefix} mdSniffMatched hasTopHeader=${hasTopHeader} hasFieldHeader=${hasFieldHeader}`); return true; }
					else { console.log(`${debugPrefix} mdSniffNoMatch hasTopHeader=${hasTopHeader} hasFieldHeader=${hasFieldHeader}`); }
				} finally { fs.closeSync(fd); }
			}
		} catch { /* ignore sniff errors */ }
	}
	console.log(`${debugPrefix} noMatch`);
	return false;
}

/**
 * Load single role file (optimized with caching)
 * @param filePath Absolute file path
 * @param packagePath Package path (relative to novel-helper)
 * @param fileName Filename
 */
function loadRoleFile(filePath: string, packagePath: string, fileName: string) {
	console.log(`loadRoleFile: Loading file ${filePath}`);

	try {
		// Get content from cache
		const content = globalFileCache.getFileContent(filePath);
		if (content === null) {
			console.warn(`loadRoleFile: Unable to read file ${filePath}`);
			return;
		}

		const fileType = getFileType(fileName);

		// JSON5-like role/relationship files: .json5, .ojson5, .rjson5
		const lower = fileName.toLowerCase();
		if (lower.endsWith('.json5') || lower.endsWith('.ojson5') || lower.endsWith('.rjson5')) {
			// .rjson5 files should only be handled by relationship file loader
			if (lower.endsWith('.rjson5')) {
				console.warn(`loadRoleFile: .rjson5 file ${fileName} should be handled by relationship loader, skipping role loading`);
				return;
			}
			loadJSON5RoleFile(content, filePath, packagePath, fileType);
		} else if (lower.endsWith('.txt')) {
			loadTXTRoleFile(content, filePath, packagePath, fileType);
		} else if (lower.endsWith('.md')) {
			loadMarkdownRoleFile(content, filePath, packagePath, fileType);
		}
		// Track sensitive source files based on parsed role type
		try {
			if (fileType === 'Sensitive Word') { sensitiveSourceFiles.add(path.resolve(filePath).toLowerCase()); }
		} catch { /* ignore */ }
	} catch (error) {
		console.error(`loadRoleFile: Failed to load file ${filePath}: ${error}`);
		vscode.window.showErrorMessage(`Failed to load role file: ${fileName} - ${error}`);
	}
}

/**
 * Determine file type based on filename
 */
function getFileType(fileName: string): string {
	const lowerName = fileName.toLowerCase();

	if (lowerName.includes('sensitive')) {
		return 'Sensitive Word';
	} else if (lowerName.includes('vocabulary') || lowerName.includes('vocab')) {
		return 'Vocabulary';
	} else if (lowerName.includes('regex-patterns') || lowerName.includes('regex')) {
		return 'Regex';
	} else {
		return 'Role';
	}
}

/**
 * Load role file in JSON5 format
 */
function loadJSON5RoleFile(content: string, filePath: string, packagePath: string, defaultType: string) {
	try {
		// Handle empty or whitespace-only files
		const trimmedContent = content.trim();
		if (trimmedContent === '') {
			console.log(`loadJSON5RoleFile: ${filePath} is empty, skipping parse`);
			return;
		}

		const data = JSON5.parse(trimmedContent);
		let rolesArray: Role[] = [];

		// Support both array and object formats
		if (Array.isArray(data)) {
			rolesArray = data;
		} else if (typeof data === 'object' && data !== null) {
			// If it's an object, check for metadata and nested role arrays
			if (data.roles && Array.isArray(data.roles)) {
				rolesArray = data.roles;
			} else if (data.characters && Array.isArray(data.characters)) {
				rolesArray = data.characters;
			} else {
				// Convert object properties into roles
				rolesArray = Object.entries(data).map(([name, roleData]) => ({
					name,
					...(typeof roleData === 'object' ? roleData : { type: defaultType }),
				})) as Role[];
			}
		} else {
			console.warn(`loadJSON5RoleFile: ${filePath} contains invalid data type: ${typeof data}`);
			return;
		}

		// Attach path metadata to each role
		for (const role of rolesArray) {
			role.packagePath = packagePath;
			role.sourcePath = filePath;

			// Assign default type if missing
			if (!role.type) {
				role.type = defaultType;
			}
			if (role.type === 'Sensitive Word') {
				try { sensitiveSourceFiles.add(path.resolve(filePath).toLowerCase()); } catch { /* ignore */ }
			}
			addRole(role);
		}

		console.log(`loadJSON5RoleFile: Loaded ${rolesArray.length} roles from ${filePath}`);

		// Asynchronously validate and fix (replace invalid UUIDs with UUID v7 and write back to file)
		void fixInvalidRoleUUIDs(rolesArray, true).catch(err => {
			console.error('[loadJSON5RoleFile] fixInvalidRoleUUIDs failed:', err);
		});
	} catch (error) {
		// Provide more detailed error information
		if (error instanceof SyntaxError) {
			console.error(`loadJSON5RoleFile: JSON5 syntax error in ${filePath}: ${error.message}`);
			throw new Error(`JSON5 syntax error: ${error.message}. Please check file format.`);
		} else {
			console.error(`loadJSON5RoleFile: Parse error in ${filePath}: ${error}`);
			throw new Error(`Failed to parse JSON5 file: ${error}`);
		}
	}
}

/**
 * Load role file in Markdown format
 */
function loadMarkdownRoleFile(content: string, filePath: string, packagePath: string, defaultType: string) {
	// Log empty file but do not throw error
	if (content.trim() === '') {
		console.log(`loadMarkdownRoleFile: ${filePath} is empty, skipping load`);
		return;
	}

	try {
		const markdownRoles = parseMarkdownRoles(content, filePath, packagePath, defaultType);
		for (const role of markdownRoles) {
			addRole(role);
			if (role.type === 'Sensitive Word' && role.sourcePath) {
				try { sensitiveSourceFiles.add(path.resolve(role.sourcePath).toLowerCase()); } catch { /* ignore */ }
			}
		}
		console.log(`loadMarkdownRoleFile: Loaded ${markdownRoles.length} roles from ${filePath}`);

		// Asynchronously validate and fix UUIDs
		void fixInvalidRoleUUIDs(markdownRoles, true).catch(err => {
			console.error('[loadMarkdownRoleFile] fixInvalidRoleUUIDs failed:', err);
		});
	} catch (error) {
		console.error(`loadMarkdownRoleFile: Failed to parse Markdown file ${filePath}: ${error}`);
		throw new Error(`Failed to parse Markdown file: ${error}`);
	}
}
function loadTXTRoleFile(content: string, filePath: string, packagePath: string, defaultType: string) {
	const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
	const rawLines = content.split(/\r?\n/);
	let added = 0;

	for (const raw of rawLines) {
		let line = raw.trim();
		if (!line) continue; // Skip empty lines
		// Comments supported: # ... or // ...
		if (line.startsWith('#') || line.startsWith('//')) continue;
		// Inline comments: allow 'name # comment' or 'name // comment'
		const hashIdx = line.indexOf('#');
		const slashesIdx = line.indexOf('//');
		let cutIdx = -1;
		if (hashIdx >= 0 && slashesIdx >= 0) cutIdx = Math.min(hashIdx, slashesIdx);
		else if (hashIdx >= 0) cutIdx = hashIdx; else if (slashesIdx >= 0) cutIdx = slashesIdx;
		if (cutIdx >= 0) {
			line = line.slice(0, cutIdx).trim();
			if (!line) continue;
		}
		const role: Role = {
			name: line,
			type: defaultType,
			uuid: generateRoleNameHash(line), // Generate name-based UUID hash for txt roles
			packagePath: packagePath,
			sourcePath: filePath
		};
		if (defaultType === 'Sensitive Word') {
			role.color = '#FF0000';
			try { sensitiveSourceFiles.add(path.resolve(filePath).toLowerCase()); } catch { /* ignore */ }
		} else if (defaultType === 'Regex') {
			console.warn(`loadTXTRoleFile: Regex type does not support TXT format, skipping file ${filePath}`);
			return;
		} else if (defaultType === 'Role') {
			role.type = 'txt Role';
			role.color = cfg.get<string>('defaultColor')!;
		}
		addRole(role);
		added++;
	}
	if (added === 0) {
		console.log(`loadTXTRoleFile: ${filePath} contains no valid entries (may be all comments or empty lines)`);
	} else {
		console.log(`loadTXTRoleFile: Loaded ${added} roles/entries from ${filePath}`);
	}
}

/**
 * Legacy role loading method (backward compatibility)
 * @param forceRefresh Whether to force refresh
 * @param changedFiles List of changed files
 */
function loadTraditionalRoles(forceRefresh: boolean = false, changedFiles?: string[]) {
	const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
	const folders = vscode.workspace.workspaceFolders;
	if (!folders || !folders.length) {
		return;
	}
	const root = folders[0].uri.fsPath;

	// Initialize role manager if not yet present
	if (!roleManager) {
		roleManager = new SmartRoleAdder(roles);
	}

	// General loading: fileKey is configuration item key, defaultType is type used for TXT fallback
	function loadLibrary(fileKey: string, defaultType: string) {
		const fileName = cfg.get<string>(fileKey);
		if (!fileName) {
			console.warn(`loadTraditionalRoles: ${fileKey} not configured`);
			return;
		}
		const libPath = path.join(root, fileName);
		const txtPath = libPath.replace(/\.[^/.]+$/, ".txt");

		// If specific files are changed, only handle relevant ones
		if (changedFiles) {
			const shouldProcessJson = changedFiles.includes(libPath);
			const shouldProcessTxt = changedFiles.includes(txtPath);

			if (!shouldProcessJson && !shouldProcessTxt) {
				return;
			}

			// Remove roles from specified files
			const filePathsToRemove = [libPath, txtPath];
			for (let i = roles.length - 1; i >= 0; i--) {
				if (roles[i].sourcePath && filePathsToRemove.includes(roles[i].sourcePath!)) {
					roles.splice(i, 1);
				}
			}
		}

		// Load JSON5 version if exists
		if (fs.existsSync(libPath) && (!changedFiles || changedFiles.includes(libPath))) {
			try {
				const content = forceRefresh ?
					fs.readFileSync(libPath, 'utf8') :
					globalFileCache.getFileContent(libPath);

				if (content) {
					const arr = JSON5.parse(content) as Role[];
					// Attach path metadata for legacy roles
					for (const role of arr) {
						role.packagePath = '';  // Root directory
						role.sourcePath = libPath;
						addRole(role);
					}
					console.log(`loadTraditionalRoles: Successfully loaded JSON5 library: ${fileName}`);
				}
			} catch (e) {
				vscode.window.showErrorMessage(`Failed to parse ${fileName}: ${e}`);
			}
		}

		// Load TXT version
		if (fs.existsSync(txtPath) && (!changedFiles || changedFiles.includes(txtPath))) {
			try {
				const content = forceRefresh ?
					fs.readFileSync(txtPath, 'utf8') :
					globalFileCache.getFileContent(txtPath);

				if (content) {
					const lines = content.split(/\r?\n/).filter(line => line.trim() !== '');
					for (const line of lines) {
						const trimmed = line.trim();
						let role: Role = {
							name: trimmed,
							type: defaultType,
							packagePath: '',
							sourcePath: txtPath
						};
						if (fileKey === 'rolesFile') {
							role.type = "txt Role";
							role.color = cfg.get<string>('defaultColor')!;
						} else if (fileKey === 'sensitiveWordsFile') {
							role.type = "Sensitive Word";
							role.color = "#FF0000";
						} else if (fileKey === 'vocabularyFile') {
							role.type = "Vocabulary";
						} else if (fileKey === 'regexPatternsFile') {
							// Regex type does not support TXT format, skip
							console.warn(`loadTraditionalRoles: Regex type does not support TXT format, skipping ${txtPath}`);
							return;
						}
						addRole(role);
					}
					console.log(`loadTraditionalRoles: Successfully loaded TXT library: ${fileName}`);
				}
			} catch (e) {
				vscode.window.showErrorMessage(`Failed to parse TXT ${fileName}: ${e}`);
			}
		}
	}

	loadLibrary('rolesFile', "Role");
	loadLibrary('sensitiveWordsFile', "Sensitive Word");
	loadLibrary('vocabularyFile', "Vocabulary");
	loadLibrary('regexPatternsFile', "Regex");
}

/**
 * Perform incremental update
 * @param changedFiles List of changed file paths
 * @param novelHelperRoot novel-helper root directory
 */
function performIncrementalUpdate(changedFiles: string[], novelHelperRoot: string) {
	console.log(`performIncrementalUpdate: Processing ${changedFiles.length} changed files`);

	// Remove roles corresponding to changed files
	if (roleManager) {
		for (const filePath of changedFiles) {
			roleManager.removeRolesByFile(filePath);
			// Refresh file cache
			globalFileCache.refreshFile(filePath);
		}
	} else {
		// If roleManager not initialized, use legacy removal
		for (const filePath of changedFiles) {
			// Remove all roles from this file
			for (let i = roles.length - 1; i >= 0; i--) {
				if (roles[i].sourcePath === filePath) {
					roles.splice(i, 1);
				}
			}
			// Refresh file cache
			globalFileCache.refreshFile(filePath);
		}
	}

	// Reload changed files
	for (const filePath of changedFiles) {
		if (!fs.existsSync(filePath)) {
			// File deleted; remove from cache
			globalFileCache.removeFile(filePath);
			continue;
		}

		const fileName = path.basename(filePath);
		// Only handle role files; relationship files are handled by updateRelationships
		if (!isRoleFile(fileName, filePath)) {
			console.log(`performIncrementalUpdate: Skipping non-role file ${fileName}`);
			continue;
		}

		const packagePath = path.relative(novelHelperRoot, path.dirname(filePath));
		loadRoleFile(filePath, packagePath, fileName);
	}

	// Add UUIDs to newly loaded roles (asynchronous, non-blocking)
	ensureRoleUUIDs(roles, true).catch(error => {
		console.error('[performIncrementalUpdate] Failed to add UUIDs to roles:', error);
	});

	// Fix potential invalid UUIDs (asynchronous)
	void fixInvalidRoleUUIDs(roles, true).catch(error => {
		console.error('[performIncrementalUpdate] Failed to fix invalid UUIDs:', error);
	});
}


/**
 * Given a "file outline" URI from andrea-outline://outline,
 * return the Uri of the corresponding original Markdown file in the workspace.
 * Returns undefined if it is not a file outline (doesn't end in `_outline.md`) or no workspace exists.
 */
export function getOriginalFileUriFromOutlineUri(outlineUri: vscode.Uri): vscode.Uri | undefined {
	// Only handle our custom scheme
	if (outlineUri.scheme !== 'andrea-outline') {
		return undefined;
	}

	// Get relative path, e.g., "chapter1/foo_outline.md"
	const relOutlinePath = outlineUri.path.replace(/^\/+/, '');
	const suffix = '_outline.md';
	if (!relOutlinePath.endsWith(suffix)) {
		return undefined;
	}

	// Strip suffix to get "chapter1/foo"
	const withoutSuffix = relOutlinePath.slice(0, -suffix.length);
	// Construct source relative path "chapter1/foo.md"
	const sourceRel = `${withoutSuffix}.md`;

	// Find workspace root
	const ws = vscode.workspace.workspaceFolders?.[0];
	if (!ws) {
		return undefined;
	}
	const wsRoot = ws.uri.fsPath;

	// Return file:// Uri
	return vscode.Uri.file(path.join(wsRoot, sourceRel));
}
