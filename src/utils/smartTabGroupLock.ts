import * as vscode from 'vscode';

function normalizeViewType(vt?: string): string {
    if (!vt) { return ''; }
    return vt.replace(/^mainThread(WebviewView|Webview|CustomEditor)-/, '');
}


/**
 * Smart Tab Group Lock Manager
 * Automatically locks a tab group if it contains only various panes provided by the ANH extension
 */
export class SmartTabGroupLockManager {
    private _isEnabled: boolean = false;
    private _disposables: vscode.Disposable[] = [];
    private _context: vscode.ExtensionContext;
    private _managedGroups: Set<number> = new Set(); // Track groups managed by smart lock

    /**
     * Check if smart lock is currently active (global state)
     */
    public get hasActiveLocks(): boolean {
        return this._isEnabled && this._managedGroups.size > 0;
    }

    constructor(context: vscode.ExtensionContext) {
        this._context = context;
        this._isEnabled = this.getConfiguration();
        this.activate();
    }

    /**
     * Clean up resources
     */
    dispose(): void {
        this._disposables.forEach(d => d.dispose());
        this._disposables = [];
        // Clear lock status for all groups managed by smart lock
        this.cleanupAllManagedLocks();
        this._managedGroups.clear();
    }

    /**
     * Clear lock status for all groups managed by smart lock
     */
    private cleanupAllManagedLocks(): void {
        // Unlock all groups managed by smart lock when the extension is unloaded
        for (const groupId of this._managedGroups) {
            const group = vscode.window.tabGroups.all[groupId];
            if (group) {
                // Focus the group and unlock it
                vscode.commands.executeCommand('workbench.action.focusGroup', groupId + 1)
                    .then(() => {
                        vscode.commands.executeCommand('workbench.action.unlockEditorGroup');
                    });
            }
        }
    }

    /**
     * Activate smart lock functionality
     */
    public activate(): void {
        if (this._disposables.length > 0) {
            this.deactivate();
        }

        // Listen for configuration changes
        this._disposables.push(
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration('AndreaNovelHelper.smartTabGroupLock.enabled')) {
                    this._isEnabled = this.getConfiguration();
                    if (this._isEnabled) {
                        this.ensureSmartLock();
                    }
                }
            })
        );

        if (this._isEnabled) {
            // Initial check
            this.ensureSmartLock();

            // Listen for tab group change events
            this._disposables.push(
                vscode.window.tabGroups.onDidChangeTabs(() => this.ensureSmartLock()),
                vscode.window.tabGroups.onDidChangeTabGroups(() => {
                    // Clean up tracking for groups that no longer exist
                    this.cleanupManagedGroups();
                    this.ensureSmartLock();
                }),
                vscode.window.onDidChangeActiveTextEditor(() => this.ensureSmartLock())
            );
        }
    }

    /**
     * Deactivate smart lock functionality
     */
    public deactivate(): void {
        this._disposables.forEach(d => d.dispose());
        this._disposables = [];
    }

    /**
     * Get configuration value
     */
    private getConfiguration(): boolean {
        return vscode.workspace.getConfiguration('AndreaNovelHelper.smartTabGroupLock').get('enabled', false);
    }

    /**
     * Determine if a tab is a special pane subject to smart locking
     */
    private isAnhSpecialTab(tab: vscode.Tab): boolean {
        const input = tab.input;

        // Get custom configured view types
        const customViewTypes = this.getCustomViewTypes();

        // Webview types (supports built-in and custom types)
        if (input instanceof vscode.TabInputWebview) {
            // ---- Webview / CustomEditor: match by viewType (prefix-removed) ----
            const rawVt = typeof input?.viewType === 'string' ? input.viewType : '';
            const viewType = normalizeViewType(rawVt);

            // Check if built-in types are enabled
            const enableBuiltinTypes = vscode.workspace.getConfiguration('AndreaNovelHelper.smartTabGroupLock').get('enableBuiltinTypes', true);

            // ANH Webview types
            const anhWebviewTypes = [
                'andreaComments',
                'andrea.webdavPanel',
                'myPreview',  // Preview panel
                'andrea.commentsPanel',  // Comments panel
                'timeStatsDashboard',
                'Writing Statistics Dashboard',
                // Markdown related plugins
                'markdown.preview',
                'markdown.preview.side',
                'markdown-preview-enhanced.preview',
                'markdown.preview.enhanced',  // shd101wyy.markdown-preview-enhanced
                'markmap.preview',
                'marp-vscode.preview',
                // Other common preview plugins
                'vscode.markdown.preview.editor',
                'vscode-markdown-preview-enhanced.preview'
            ];

            // Check if it belongs to ANH types or custom types
            const isBuiltinType = enableBuiltinTypes && anhWebviewTypes.includes(viewType);
            const isCustomType = customViewTypes.webview.includes(viewType);
            return isBuiltinType || isCustomType;
        }

        // Custom Editors (supports exclusions)
        if (input instanceof vscode.TabInputCustom) {
            const viewType = (input as any).viewType;
            const config = vscode.workspace.getConfiguration('AndreaNovelHelper.smartTabGroupLock');

            // Check configuration for exclusions
            const excludeRoleEditor = config.get('excludeRoleEditor', true);
            const excludeDiffEditor = config.get('excludeDiffEditor', true);
            const excludeNotesDiff = config.get('excludeNotesDiff', true);

            // Exclude based on configuration
            if (viewType === 'andrea.roleEditor' && excludeRoleEditor) {
                return false;
            }
            if (viewType === 'vscode.diff-editor' && excludeDiffEditor) {
                return false;
            }
            if (viewType === 'notes.diff' && excludeNotesDiff) {
                return false;
            }

            // Check if it exists in custom configuration
            return customViewTypes.custom.includes(viewType);
        }

        // TreeView and other special views
        if (input instanceof vscode.TabInputText) {
            const uri = input.uri;

            // Check if built-in types are enabled
            const enableBuiltinTypes = vscode.workspace.getConfiguration('AndreaNovelHelper.smartTabGroupLock').get('enableBuiltinTypes', true);

            // ANH related special URI schemes
            const anhSchemes = [
                'andrea-outline',
            ];

            // Check if it belongs to ANH schemes or custom schemes
            const isBuiltinScheme = enableBuiltinTypes && anhSchemes.includes(uri.scheme);
            const isCustomScheme = customViewTypes.schemes.includes(uri.scheme);
            return isBuiltinScheme || isCustomScheme;
        }

        // Notebook types
        if (input instanceof vscode.TabInputNotebook) {
            const notebookType = (input as any).notebookType;
            return customViewTypes.notebook.includes(notebookType);
        }

        // Diff view (explicitly excluded, treated as normal pane)
        if (input instanceof vscode.TabInputTextDiff) {
            return false;
        }

        return false;
    }

    /**
     * Get custom configured view types
     */
    private getCustomViewTypes(): {
        webview: string[];
        custom: string[];
        schemes: string[];
        notebook: string[];
    } {
        const config = vscode.workspace.getConfiguration('AndreaNovelHelper.smartTabGroupLock');
        return {
            webview: config.get('customWebviewTypes', []),
            custom: config.get('customEditorTypes', []),
            schemes: config.get('customUriSchemes', []),
            notebook: config.get('customNotebookTypes', [])
        };
    }

    /**
     * Enforce smart lock logic
     */
    private ensureSmartLock(): void {
        if (!this._isEnabled) {
            return;
        }

        const group = vscode.window.tabGroups.activeTabGroup;
        if (!group) {
            return;
        }

        const groupId = this.getGroupId(group);
        const onlyAnhSpecial = group.tabs.length > 0 && group.tabs.every(tab => this.isAnhSpecialTab(tab));

        if (onlyAnhSpecial) {
            // Lock the editor group and mark it as managed by smart lock if only special ANH tabs exist
            if (!this._managedGroups.has(groupId)) {
                vscode.commands.executeCommand('workbench.action.lockEditorGroup');
                this._managedGroups.add(groupId);
            }
        } else {
            // Unlock only groups that are managed by smart lock when other tabs exist
            if (this._managedGroups.has(groupId)) {
                vscode.commands.executeCommand('workbench.action.unlockEditorGroup');
                this._managedGroups.delete(groupId);
            }
            // If the group is not managed by smart lock, perform no action (retain manual user locking)
        }
    }

    /**
     * Get unique identifier for a tab group
     * Since VS Code API lacks direct group IDs, we use the group index
     */
    private getGroupId(group: vscode.TabGroup): number {
        return vscode.window.tabGroups.all.indexOf(group);
    }

    /**
     * Clean up tracking for groups that no longer exist
     */
    private cleanupManagedGroups(): void {
        const currentGroupIds = new Set(
            vscode.window.tabGroups.all.map((group, index) => index)
        );

        // Remove IDs for groups that are no longer present
        for (const groupId of this._managedGroups) {
            if (!currentGroupIds.has(groupId)) {
                this._managedGroups.delete(groupId);
            }
        }
    }

    /**
     * Manually trigger smart lock check
     */
    public triggerSmartLock(): void {
        this.ensureSmartLock();
    }

    /**
     * Toggle smart lock functionality
     */
    public async toggleSmartLock(): Promise<void> {
        const config = vscode.workspace.getConfiguration('AndreaNovelHelper.smartTabGroupLock');
        const currentValue = config.get('enabled', false);
        await config.update('enabled', !currentValue, vscode.ConfigurationTarget.Global);

        // Immediately update internal state
        this._isEnabled = !currentValue;

        // If smart lock is disabled, clear all managed locks
        if (!this._isEnabled) {
            this.cleanupAllManagedLocks();
            this._managedGroups.clear();
        } else {
            // If enabled, perform immediate status check
            this.ensureSmartLock();
        }

        vscode.window.showInformationMessage(
            `Smart tab group lock is now ${!currentValue ? 'enabled' : 'disabled'}`
        );
    }

    /**
     * Get current enabled state
     */
    public get isEnabled(): boolean {
        return this._isEnabled;
    }
}
