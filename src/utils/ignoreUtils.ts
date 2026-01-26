import * as path from 'path';
import { CombinedIgnoreParser } from './Parser/gitignoreParser';

export interface IgnoreConfig {
    workspaceRoot: string;
    respectWcignore: boolean;
    respectGitignore?: boolean; // (Follow .Default: true）
    includePatterns?: string[];
    excludePatterns?: string[];
    ignoreParser?: CombinedIgnoreParser | null;
    allowedLanguages?: string[]; // Allowed language types (file extensions, without dot)
    ignoreReferenceFiles?: boolean; // Whether to ignore reference files (prevents generating database records)
    referenceExtensions?: string[]; // Reference file extension list
}

/**
 * Determine if a file should be ignored under the current tracking configuration (including .git / optional .wcignore / internal database and exclusion rules)
 * @param filePath File path
 * @param config Ignore configuration
 * @param config.allowedLanguages Allowed file extensions (without dot); defaults to ['md', 'txt', 'json', 'json5'] if not provided
 * @param config.ignoreReferenceFiles Whether to ignore reference files (prevents generating database records); default: false
 */
export function isFileIgnored(filePath: string, config: IgnoreConfig): boolean {
    // Check if it is a reference file (if the ignore reference files option is enabled)
    if (config.ignoreReferenceFiles) {
        const ext = path.extname(filePath).slice(1).toLowerCase();
        const refExts = config.referenceExtensions || [];
        if (refExts.includes(ext)) {
            return true; // Reference files ignored, no database records generated
        }
    }

    // Language type filtering (default: only md, txt, json, json5 allowed)
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const allowed = getAllowedFileTypes(config.allowedLanguages);
    if (ext && !allowed.includes(ext)) {
        return true;
    }
    // —— Always ignore directories/files/path patterns ——
    const ALWAYS_IGNORE_DIR_NAMES = new Set([
        '.git', '.svn', '.hg', '.DS_Store', 'node_modules', '.idea', '.vscode-test'
    ]);
    const baseName = path.basename(filePath);
    const resolvedFilePath = path.resolve(filePath);
    const workspaceRoot = config.workspaceRoot;
    // Database, order, and fragment directories
    const alwaysIgnorePaths = [
        path.join(workspaceRoot, 'novel-helper', 'file-tracking.json'),
        path.join(workspaceRoot, 'novel-helper', 'wordcount-order.json'),
        path.join(workspaceRoot, 'novel-helper', '.anh-fsdb'),
        path.join(workspaceRoot, '.git'),
    ];
    for (const ignorePath of alwaysIgnorePaths) {
        const resolvedIgnore = path.resolve(ignorePath);
        if (resolvedFilePath === resolvedIgnore || resolvedFilePath.startsWith(resolvedIgnore + path.sep)) {
            return true;
        }
    }
    // Directory name direct match
    if (ALWAYS_IGNORE_DIR_NAMES.has(baseName)) {
        return true;
    }
    // Path patterns (nested node_modules/.git)
    if (filePath.includes(`${path.sep}node_modules${path.sep}`) || filePath.includes(`${path.sep}.git${path.sep}`)) {
        return true;
    }
    // Check ignore rules
    if (config.ignoreParser) {
        const respectGit = config.respectGitignore !== false; // default: true
        const respectWc = !!config.respectWcignore;
        if (respectGit && respectWc) {
            if (config.ignoreParser.shouldIgnore(filePath)) { return true; } // Apply both
        } else if (respectGit && !respectWc) {
            if (config.ignoreParser.shouldIgnoreByGit(filePath)) { return true; } // git only
        } else if (!respectGit && respectWc) {
            if (config.ignoreParser.shouldIgnoreByWordCount(filePath)) { return true; } // wcignore only
        }
        // Respect neither: skip ignore parsing
    }
    // Check include patterns
    if (config.includePatterns && config.includePatterns.length > 0) {
        const relativePath = path.relative(config.workspaceRoot, filePath);
        const isIncluded = config.includePatterns.some(pattern =>
            matchGlob(relativePath, pattern)
        );
        if (!isIncluded) {
            return true;
        }
    }
    // Check exclude patterns
    if (config.excludePatterns && config.excludePatterns.length > 0) {
        const relativePath = path.relative(config.workspaceRoot, filePath);
        const isExcluded = config.excludePatterns.some(pattern =>
            matchGlob(relativePath, pattern)
        );
        if (isExcluded) {
            return true;
        }
    }
    return false;
}

const DEFAULT_ALLOWED_LANGUAGES = ['md', 'txt', 'json', 'json5'];

function getAllowedFileTypes(configAllowed?: string[]): string[] {
    return configAllowed ?? DEFAULT_ALLOWED_LANGUAGES;
}
/**
 * Simple glob pattern matching
 */
export function matchGlob(filePath: string, pattern: string): boolean {
    const regexPattern = pattern
        .replace(/\./g, '\\.')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.');
    const regex = new RegExp(`^${regexPattern}$`, 'i');
    return regex.test(filePath);
}
