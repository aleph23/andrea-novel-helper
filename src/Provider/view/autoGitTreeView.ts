import * as vscode from 'vscode';
import * as path from 'path';

export interface AutoGitStatus {
    enabled: boolean;
    repositoryPath?: string;
    currentBranch?: string;
    hasChanges: boolean;
    lastCommit?: string;
    lastCheck?: Date;
    remoteStatus?: 'ahead' | 'behind' | 'up-to-date' | 'diverged' | 'unknown';
    pendingFiles?: string[];
}

export interface AutoGitItem {
    id: string;
    label: string;
    type: 'status' | 'action' | 'config' | 'file';
    description?: string;
    tooltip?: string;
    icon?: vscode.ThemeIcon;
    command?: vscode.Command;
    contextValue?: string;
}

export class AutoGitTreeItem extends vscode.TreeItem {
    constructor(
        public readonly item: AutoGitItem,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState = vscode.TreeItemCollapsibleState.None
    ) {
        super(item.label, collapsibleState);

        this.description = item.description;
        this.tooltip = item.tooltip || item.label;
        this.contextValue = item.contextValue || item.type;
        this.iconPath = item.icon;
        this.command = item.command;
    }
}

export class AutoGitTreeDataProvider implements vscode.TreeDataProvider<AutoGitTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<AutoGitTreeItem | undefined | null | void> = new vscode.EventEmitter<AutoGitTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<AutoGitTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private _context: vscode.ExtensionContext;
    private _status: AutoGitStatus = {
        enabled: false,
        hasChanges: false
    };

    constructor(context: vscode.ExtensionContext) {
        this._context = context;
        this._loadStatus();
    }

    refresh(): void {
        this._loadStatus();
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: AutoGitTreeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: AutoGitTreeItem): Promise<AutoGitTreeItem[]> {
        if (!element) {
            return this._getRootItems();
        }
        return [];
    }

    private _getRootItems(): AutoGitTreeItem[] {
        const items: AutoGitItem[] = [];

        // Status Display
        items.push({
            id: 'status',
            label: this._status.enabled ? 'AutoGit Enabled' : 'AutoGit Disabled',
            type: 'status',
            description: this._getStatusDescription(),
            icon: new vscode.ThemeIcon(this._status.enabled ? 'check' : 'x'),
            tooltip: this._getStatusTooltip()
        });

        // Repository Info
        if (this._status.repositoryPath) {
            items.push({
                id: 'repo',
                label: 'Repository',
                type: 'status',
                description: path.basename(this._status.repositoryPath),
                icon: new vscode.ThemeIcon('repo'),
                tooltip: this._status.repositoryPath
            });

            if (this._status.currentBranch) {
                items.push({
                    id: 'branch',
                    label: 'Branch',
                    type: 'status',
                    description: this._status.currentBranch,
                    icon: new vscode.ThemeIcon('git-branch'),
                    tooltip: `Current Branch: ${this._status.currentBranch}`
                });
            }

            // Remote Status
            if (this._status.remoteStatus) {
                const remoteIcon = this._getRemoteStatusIcon(this._status.remoteStatus);
                items.push({
                    id: 'remote',
                    label: 'Remote Status',
                    type: 'status',
                    description: this._getRemoteStatusText(this._status.remoteStatus),
                    icon: new vscode.ThemeIcon(remoteIcon),
                    tooltip: `Remote Status: ${this._getRemoteStatusText(this._status.remoteStatus)}`
                });
            }
        }

        // Action Buttons
        items.push({
            id: 'toggle',
            label: this._status.enabled ? 'Disable AutoGit' : 'Enable AutoGit',
            type: 'action',
            icon: new vscode.ThemeIcon(this._status.enabled ? 'stop' : 'play'),
            command: {
                command: 'andrea.autoGit.toggleEnabled',
                title: this._status.enabled ? 'Disable AutoGit' : 'Enable AutoGit'
            },
            contextValue: 'toggleAction'
        });

        if (this._status.enabled && this._status.repositoryPath) {
            items.push({
                id: 'manualCommit',
                label: 'Commit Now',
                type: 'action',
                icon: new vscode.ThemeIcon('git-commit'),
                command: {
                    command: 'andrea.autoGit.manualCommit',
                    title: 'Commit Now'
                },
                contextValue: 'commitAction'
            });

            items.push({
                id: 'manualSync',
                label: 'Sync Now',
                type: 'action',
                icon: new vscode.ThemeIcon('sync'),
                command: {
                    command: 'andrea.autoGit.manualSync',
                    title: 'Sync Now'
                },
                contextValue: 'syncAction'
            });
        }

        // Remote Setup
        items.push({
            id: 'setupRemote',
            label: 'Set Remote Repository',
            type: 'action',
            icon: new vscode.ThemeIcon('cloud-upload'),
            command: {
                command: 'andrea.autoGit.setupRemote',
                title: 'Set Remote Repository'
            },
            contextValue: 'remoteAction',
            tooltip: 'Quickly set Git remote repository URL'
        });

        // Settings Button
        items.push({
            id: 'settings',
            label: 'AutoGit Settings',
            type: 'config',
            icon: new vscode.ThemeIcon('settings-gear'),
            command: {
                command: 'workbench.action.openSettings',
                title: 'Open Settings',
                arguments: ['@ext:andreafrederica.andrea-novel-helper AutoGit']
            },
            contextValue: 'configAction'
        });

        // Pending Files
        if (this._status.pendingFiles && this._status.pendingFiles.length > 0) {
            items.push({
                id: 'pendingFiles',
                label: `Pending Files (${this._status.pendingFiles.length})`,
                type: 'status',
                icon: new vscode.ThemeIcon('file-code'),
                tooltip: `${this._status.pendingFiles.length} files pending commit`
            });
        }

        return items.map(item => new AutoGitTreeItem(item));
    }

    private _loadStatus(): void {
        const config = vscode.workspace.getConfiguration('AndreaNovelHelper.autoGit');
        this._status.enabled = config.get('enabled', false);

        // This should fetch actual status from Git service
        // Using mock data for now
        if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
            this._status.repositoryPath = vscode.workspace.workspaceFolders[0].uri.fsPath;
        }
    }

    private _getStatusDescription(): string {
        if (!this._status.enabled) {
            return 'Click to enable';
        }

        if (this._status.lastCheck) {
            const now = new Date();
            const diff = Math.floor((now.getTime() - this._status.lastCheck.getTime()) / 1000);
            if (diff < 60) {
                return `${diff}s ago`;
            } else if (diff < 3600) {
                return `${Math.floor(diff / 60)}m ago`;
            } else {
                return `${Math.floor(diff / 3600)}h ago`;
            }
        }

        return 'Running';
    }

    private _getStatusTooltip(): string {
        if (!this._status.enabled) {
            return 'AutoGit is disabled, click to enable automatic Git management';
        }

        let tooltip = 'AutoGit is enabled\n';
        if (this._status.lastCheck) {
            tooltip += `Last checked: ${this._status.lastCheck.toLocaleString()}\n`;
        }
        if (this._status.hasChanges) {
            tooltip += 'Changes detected';
        } else {
            tooltip += 'No pending changes';
        }

        return tooltip;
    }

    private _getRemoteStatusIcon(status: string): string {
        switch (status) {
            case 'ahead': return 'arrow-up';
            case 'behind': return 'arrow-down';
            case 'up-to-date': return 'check';
            case 'diverged': return 'git-merge';
            default: return 'question';
        }
    }

    private _getRemoteStatusText(status: string): string {
        switch (status) {
            case 'ahead': return 'Ahead';
            case 'behind': return 'Behind';
            case 'up-to-date': return 'Up to date';
            case 'diverged': return 'Diverged';
            default: return 'Unknown';
        }
    }

    public updateStatus(status: Partial<AutoGitStatus>): void {
        this._status = { ...this._status, ...status };
        this.refresh();
    }
}

export function registerAutoGitTreeView(context: vscode.ExtensionContext): AutoGitTreeDataProvider {
    const provider = new AutoGitTreeDataProvider(context);

    const treeView = vscode.window.createTreeView('andrea.autoGitPanel', {
        treeDataProvider: provider,
        showCollapseAll: false
    });

    // 注册命令 Register command
    context.subscriptions.push(
        vscode.commands.registerCommand('andrea.autoGit.refresh', () => {
            provider.refresh();
        })
    );

    context.subscriptions.push(treeView);

    return provider;
}
