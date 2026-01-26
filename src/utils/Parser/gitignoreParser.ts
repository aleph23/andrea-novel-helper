import * as fs from 'fs';
import * as path from 'path';
import ignore, { Ignore } from 'ignore';

/**
 * GitIgnore parser, used to check if files or directories should be ignored
 */
export class GitIgnoreParser {
    protected workspaceRoot: string;
    protected ig: Ignore;

    constructor(workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
    this.ig = ignore();
    this.loadGitIgnore();
    }

    /**
     * Load .gitignore file
     */
    private loadGitIgnore() {
        const gitignorePath = path.join(this.workspaceRoot, '.gitignore');
        this.loadIgnoreFile(gitignorePath);
    }

    /**
     * Common ignore file loading method
     */
    protected loadIgnoreFile(filePath: string) {
        try {
            if (fs.existsSync(filePath)) {
                const content = fs.readFileSync(filePath, 'utf8');
                // For .gitignore: let the "ignore" library handle the full content (does not support inline comments, following Git standards)
                // For .wcignore: parse each line first to support inline comments, then pass cleaned content
                if (filePath.endsWith('.wcignore')) {
                    const lines = content.split(/\r?\n/);
                    const cleanedLines: string[] = [];
                    for (const line of lines) {
                        const parsed = this.parseLineToPattern(line);
                        if (parsed !== null) {
                            cleanedLines.push(parsed);
                        } else if (line.trim() === '' || line.trim().startsWith('#')) {
                            // Keep empty lines and full-line comments
                            cleanedLines.push(line);
                        }
                    }
                    this.ig.add(cleanedLines.join('\n'));
                } else {
                    // .gitignore and other files: use original content directly
                    this.ig.add(content);
                }
            }
        } catch (error) {
            console.warn(`Failed to load ignore file ${filePath}:`, error);
        }
    }

    /**
     * Parse a single ignore rule line (used specifically for .wcignore; supports inline comments, escaping, and quotes):
     * - Supports full-line comments starting with # (allows leading whitespace)
     * - Supports inline comments: treats unescaped # as the start of a comment and ignores subsequent content
     * - Supports double-quoted and single-quoted paths
     * - Allows using \# to represent a literal # and \ space to represent a literal space
     * - Returns the pattern after removing comments and trimming; returns null for empty lines
     */
    private parseLineToPattern(rawLine: string): string | null {
        if (rawLine === null || rawLine === undefined) { return null; }
        // Remove trailing \r
        let line = rawLine.replace(/\r$/, '');
        // Ignore full-line comments after leading whitespace
        if (line.replace(/^\s+/, '').startsWith('#')) { return null; }

        let out = '';
        let escaping = false;
        let inQuotes: '"' | "'" | null = null;

        for (let i = 0; i < line.length; i++) {
            const ch = line[i];

            if (escaping) {
                out += ch;
                escaping = false;
                continue;
            }

            if (ch === '\\') {
                escaping = true;
                continue;
            }

            // Handle quotes
            if (!inQuotes && (ch === '"' || ch === "'")) {
                inQuotes = ch;
                continue; // Quote character itself is not included
            }

            if (inQuotes && ch === inQuotes) {
                inQuotes = null;
                continue; // Quote character itself is not included
            }

            // Handle comments only when not inside quotes
            if (!inQuotes && ch === '#') {
                break; // Inline comment starts
            }

            out += ch;
        }

        const pattern = out.trim();
        if (!pattern) { return null; }
        return pattern;
    }

    /**
     * Normalize gitignore pattern
     */
    private normalizePattern(pattern: string): string { return pattern; }

    /**
     * Check if a file or directory should be ignored
     */
    public shouldIgnore(filePath: string): boolean {
        const relativePath = path.relative(this.workspaceRoot, filePath).split(path.sep).join('/');

        // First check the original path
        let ignored = this.ig.ignores(relativePath);

        // If original path is not ignored and doesn't end with /, try adding / and checking again.
        // This is because directory rules (e.g., .vscode/) may require a trailing / to match.
        if (!ignored && !relativePath.endsWith('/')) {
            ignored = this.ig.ignores(relativePath + '/');
        }

        if (ignored && process.env.ANH_WC_DEBUG === '1') {
            console.log('[Ignore][match]', relativePath);
        }
        return ignored;
    }

    /**
     * Check if path matches a gitignore pattern
     */
    private matchPattern(_filePath: string, _pattern: string): boolean { return false; }

    /**
     * Simple glob pattern matching implementation
     */
    private matchGlob(_text: string, _pattern: string): boolean { return false; }
}

/**
 * Word count ignore parser, inherits from GitIgnoreParser but uses the .wcignore file
 */
export class WordCountIgnoreParser extends GitIgnoreParser {
    constructor(workspaceRoot: string) {
    super(workspaceRoot);
    // Use only .wcignore: reset and load
    this.ig = ignore();
    this.loadWordCountIgnore();
    }

    /**
     * Load .wcignore file
     */
    private loadWordCountIgnore() {
        const wcignorePath = path.join(this.workspaceRoot, '.wcignore');
        this.loadIgnoreFile(wcignorePath);
    }
}

/**
 * Combined ignore parser, checks both .gitignore and .wcignore
 */
export class CombinedIgnoreParser {
    private gitIgnoreParser: GitIgnoreParser;
    private wcIgnoreParser: WordCountIgnoreParser;

    constructor(workspaceRoot: string) {
        this.gitIgnoreParser = new GitIgnoreParser(workspaceRoot);
        this.wcIgnoreParser = new WordCountIgnoreParser(workspaceRoot);
    }

    /**
     * Check if a file should be ignored (either git or word count)
     */
    public shouldIgnore(filePath: string): boolean {
        return this.gitIgnoreParser.shouldIgnore(filePath) ||
               this.wcIgnoreParser.shouldIgnore(filePath);
    }

    /**
     * Only check gitignore rules
     */
    public shouldIgnoreByGit(filePath: string): boolean {
        return this.gitIgnoreParser.shouldIgnore(filePath);
    }

    /**
     * Only check wcignore rules
     */
    public shouldIgnoreByWordCount(filePath: string): boolean {
        return this.wcIgnoreParser.shouldIgnore(filePath);
    }
}
