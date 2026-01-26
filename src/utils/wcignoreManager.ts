import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

// Predefined common ignore rules
export interface WcignoreRule {
    pattern: string;
    description: string;
    category: 'project' | 'system' | 'editor' | 'custom';
    enabled?: boolean;
}

export const COMMON_WCIGNORE_RULES: WcignoreRule[] = [
    // Project resource files
    { pattern: 'novel-helper/', description: 'Andrea Novel Helper data directory', category: 'project' },
    { pattern: '*.vsix', description: 'VS Code extension package files', category: 'project' },
    { pattern: 'node_modules/', description: 'Node.js dependency directory', category: 'project' },

    // Editor configurations
    { pattern: '.vscode/', description: 'VS Code workspace configuration', category: 'editor' },
    { pattern: '.idea/', description: 'IntelliJ IDEA configuration', category: 'editor' },
    { pattern: '*.sublime-*', description: 'Sublime Text configuration files', category: 'editor' },

    // System files
    { pattern: '.DS_Store', description: 'macOS system file', category: 'system' },
    { pattern: 'Thumbs.db', description: 'Windows thumbnail cache', category: 'system' },
    { pattern: 'desktop.ini', description: 'Windows desktop configuration', category: 'system' },

    // Version control
    { pattern: '.git/', description: 'Git version control directory', category: 'system' },
    { pattern: '.svn/', description: 'SVN version control directory', category: 'system' },
    { pattern: '.hg/', description: 'Mercurial version control directory', category: 'system' },

    // Other common
    { pattern: '*.tmp', description: 'Temporary files', category: 'system' },
    { pattern: '*.log', description: 'Log files', category: 'system' },
    { pattern: '.out-of-code-insights/', description: 'Out-of-code Insights extension data', category: 'editor' },
];

export class WcignoreManager {
    private workspaceRoot: string;
    private wcignorePath: string;
    // Recommended items to always show in primary view
    public static readonly ALWAYS_PRIMARY = new Set<string>(['novel-helper/', '.vscode/', '.out-of-code-insights/']);

    constructor(workspaceRoot: string) {
        this.workspaceRoot = workspaceRoot;
        this.wcignorePath = path.join(workspaceRoot, '.wcignore');
    }

    /**
     * Read current .wcignore file content
     */
    public readWcignore(): string {
        try {
            return fs.existsSync(this.wcignorePath) ? fs.readFileSync(this.wcignorePath, 'utf8') : '';
        } catch (error) {
            console.error('Failed to read .wcignore:', error);
            return '';
        }
    }

    /**
     * Write .wcignore file
     */
    public writeWcignore(content: string): void {
        try {
            fs.writeFileSync(this.wcignorePath, content, 'utf8');
        } catch (error) {
            throw new Error(`Failed to write .wcignore: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Parse .wcignore content and return rule status
     */
    public parseCurrentRules(): WcignoreRule[] {
        const content = this.readWcignore();
        const lines = content.split(/\r?\n/);
        const activePatterns = new Set<string>();

        // Extract all valid patterns (supporting inline comments and \# literals)
        for (const raw of lines) {
            const pat = this.parseLineToPattern(raw);
            if (pat) { activePatterns.add(pat); }
        }

        // Normalization table: used to merge built-in and custom items with "consistent language"
        const builtinByNorm = new Map<string, WcignoreRule>();
        for (const br of COMMON_WCIGNORE_RULES) {
            builtinByNorm.set(this.normalizeForCompare(br.pattern), { ...br, enabled: false });
        }

        // Initialize result list with all built-in rules set to disabled
        const result: WcignoreRule[] = Array.from(builtinByNorm.values());

        // Apply currently enabled patterns: mark matching built-in (normalized) as enabled; otherwise treat as custom
        for (const pattern of activePatterns) {
            const norm = this.normalizeForCompare(pattern);
            const hit = builtinByNorm.get(norm);
            if (hit) {
                hit.enabled = true;
            } else {
                result.push({
                    pattern,
                    description: 'Custom rule',
                    category: 'custom',
                    enabled: true
                });
            }
        }

        return result;
    }

    /**
     * Parse a line: supports inline comments, escape characters, and quoted paths
     * - Unescaped # starts a comment, \# is preserved
     * - Supports double and single quoted paths
     * - Strips leading/trailing whitespace, returns null for empty lines
     */
    private parseLineToPattern(rawLine: string | undefined | null): string | null {
        if (rawLine === null || rawLine === undefined) { return null; }
        let line = rawLine.replace(/\r$/, '');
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
                continue; // Skip the quote itself
            }

            if (inQuotes && ch === inQuotes) {
                inQuotes = null;
                continue; // Skip the quote itself
            }

            // Handle comments only when not inside quotes
            if (!inQuotes && ch === '#') {
                break;
            }

            out += ch;
        }

        const pattern = out.trim();
        return pattern ? pattern : null;
    }

    /**
     * Classify built-in rules into primary and secondary categories based on enabled/detected/recommended status
     */
    public classifyBuiltins(currentRules?: WcignoreRule[]): { primary: WcignoreRule[]; secondary: WcignoreRule[] } {
        const rules = currentRules ?? this.parseCurrentRules();
        const builtins = COMMON_WCIGNORE_RULES.map(rule => {
            const found = rules.find(r => r.pattern === rule.pattern);
            return { ...rule, enabled: !!found?.enabled } as WcignoreRule;
        });
        const primary: WcignoreRule[] = [];
        const secondary: WcignoreRule[] = [];
        for (const r of builtins) {
            if (r.enabled || WcignoreManager.ALWAYS_PRIMARY.has(r.pattern) || this.existsForPattern(r.pattern)) {
                primary.push(r);
            } else {
                secondary.push(r);
            }
        }
        return { primary, secondary };
    }

    /**
     * Determine if a path corresponding to a pattern exists (only for simple file/directory names without wildcards)
     */
    public existsForPattern(pattern: string): boolean {
        const hasWildcard = /[\*\?\[\]]/.test(pattern);
        if (hasWildcard) { return false; }
        const isDir = pattern.endsWith('/');
        const rel = isDir ? pattern.slice(0, -1) : pattern;
        const full = path.join(this.workspaceRoot, rel);
        try { return fs.existsSync(full); } catch { return false; }
    }

    /**
     * Ensure a line exists in the .wcignore file
     */
    public ensureLine(line: string): boolean {
        const content = this.readWcignore();
        const lines = content.split(/\r?\n/);
        const trimmedLine = line.trim();

        // Check if already exists
        const exists = lines.some(l => l.trim() === trimmedLine);
        if (exists) {
            return false; // No change
        }

        // Add new line
        let newContent = content;
        if (newContent && !newContent.endsWith('\n')) {
            newContent += '\n';
        }
        newContent += trimmedLine + '\n';

        this.writeWcignore(newContent);
        return true; // Changes made
    }

    /**
     * Remove a line from the .wcignore file
     */
    public removeLine(line: string): boolean {
        const content = this.readWcignore();
        const lines = content.split(/\r?\n/);
        const trimmedLine = line.trim();

        const newLines = lines.filter(l => l.trim() !== trimmedLine);

        if (newLines.length === lines.length) {
            return false; // No change
        }

        this.writeWcignore(newLines.join('\n'));
        return true; // Changes made
    }

    /**
     * Add category comments and rules
     */
    public updateRulesByCategory(category: string, rules: WcignoreRule[], enabled: boolean): void {
        let content = this.readWcignore();

        const categoryComment = `# ${this.getCategoryDisplayName(category)}`;
        const patterns = rules.map(r => r.pattern);

        if (enabled) {
            // Add rules
            if (!content.includes(categoryComment)) {
                if (content && !content.endsWith('\n')) {
                    content += '\n';
                }
                content += '\n' + categoryComment + '\n';
            }

            for (const pattern of patterns) {
                this.ensureLine(pattern);
            }
        } else {
            // Remove rules
            for (const pattern of patterns) {
                this.removeLine(pattern);
            }
        }
    }

    /**
     * Batch update rules
     */
    public batchUpdateRules(rules: WcignoreRule[]): void {
        // Organize rules by category
        const rulesByCategory = new Map<string, WcignoreRule[]>();

        for (const rule of rules) {
            if (!rulesByCategory.has(rule.category)) {
                rulesByCategory.set(rule.category, []);
            }
            rulesByCategory.get(rule.category)!.push(rule);
        }

        // Regenerate entire file
        let newContent = '';

        // Add file header comments
        newContent += '# Andrea Novel Helper - WordCount Ignore Rules\n';
        newContent += '# Controls which files and folders are shown in the writing resource explorer\n';
        newContent += '# Syntax is identical to .gitignore\n\n';

        // Add rules by category
        const categoryOrder = ['project', 'editor', 'system', 'custom'];

        for (const category of categoryOrder) {
            const categoryRules = rulesByCategory.get(category);
            if (!categoryRules || categoryRules.filter(r => r.enabled).length === 0) {
                continue;
            }

            newContent += `# ${this.getCategoryDisplayName(category)}\n`;

            for (const rule of categoryRules) {
                if (rule.enabled) {
                    newContent += `${rule.pattern}  # ${rule.description}\n`;
                }
            }

            newContent += '\n';
        }

        this.writeWcignore(newContent.trim() + '\n');
    }

    private getCategoryDisplayName(category: string): string {
        const names: Record<string, string> = {
            'project': 'Project resource files',
            'editor': 'Editor configurations',
            'system': 'System files',
            'custom': 'Custom rules'
        };
        return names[category] || category;
    }

    /**
     * Get .wcignore file path
     */
    public getWcignorePath(): string {
        return this.wcignorePath;
    }

    /**
     * Check if .wcignore file exists
     */
    public exists(): boolean {
        return fs.existsSync(this.wcignorePath);
    }

    /**
     * Generate a normalized key for merging (strips leading ./ and /, unifies separators)
     */
    public normalizeForCompare(pattern: string): string {
        let p = (pattern || '').trim();
        if (p.startsWith('./')) { p = p.slice(2); }
        if (p.startsWith('/')) { p = p.slice(1); }
        // Unify backslashes to forward slashes
        p = p.replace(/\\/g, '/');
        // Note: Preserve trailing / and /* as they have different semantics
        return p;
    }

    /**
     * Determine if an equivalent rule already exists in the provided rule set (or current file)
     */
    public isDuplicate(pattern: string, rules?: WcignoreRule[]): boolean {
        const norm = this.normalizeForCompare(pattern);
        const list = rules ?? this.parseCurrentRules();
        for (const r of list) {
            if (!r.enabled) { continue; }
            if (this.normalizeForCompare(r.pattern) === norm) {
                return true;
            }
        }
        return false;
    }

    /** Ensure .wcignore exists (create with default template if missing) */
    public ensureExists(): void {
        if (!this.exists()) {
            this.createDefault();
        }
    }

    /**
     * Create default .wcignore file
     */
    public createDefault(): void {
        const defaultRules = COMMON_WCIGNORE_RULES.filter(rule =>
            rule.category === 'project' || rule.pattern === '.vscode/'
        ).map(rule => ({ ...rule, enabled: true }));

        this.batchUpdateRules(defaultRules);
    }

    /**
     * Convenience methods for adding/removing custom rules
     */
    public addCustomRule(pattern: string): void {
        const p = (pattern || '').trim();
        if (!p) { return; }
        this.ensureLine(p);
    }
    public removeCustomRule(pattern: string): void {
        const p = (pattern || '').trim();
        if (!p) { return; }
        this.removeLine(p);
    }
}
