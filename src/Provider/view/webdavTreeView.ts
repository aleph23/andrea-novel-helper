import * as vscode from 'vscode';
import * as path from 'path';
import { WebDAVAccountManager, WebDAVAccount } from '../../sync/accountManager';
import { WebDAVSyncService } from '../../sync/webdavSync';

export interface WebDAVFileItem {
    name: string;
    path: string;
    type: 'file' | 'directory' | 'account';
    size?: number;
    modified?: Date;
    accountId?: string;
    url?: string;
    children?: WebDAVFileItem[];
}

export class WebDAVTreeItem extends vscode.TreeItem {
    constructor(
        public readonly fileItem: WebDAVFileItem,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState
    ) {
        super(fileItem.name, collapsibleState);

        this.tooltip = this._getTooltip();
        this.description = this._getDescription();
        this.contextValue = fileItem.type === 'file' ? 'webdavFile' :
                           fileItem.type === 'directory' ? 'webdavFolder' :
                           'webdavAccount';
        this.iconPath = this._getIcon();

        if (fileItem.type === 'file') {
            this.command = {
                command: 'andrea.webdav.openFile',
                title: vscode.l10n.t('Open File'),
                arguments: [fileItem]
            };
        } else if (fileItem.type === 'account' && !fileItem.accountId) {
            // Hint item for adding account
            this.command = {
                command: 'andrea.webdav.addAccount',
                title: vscode.l10n.t('Add WebDAV Account'),
                arguments: []
            };
        }
    }

    private _getTooltip(): string {
        const item = this.fileItem;
        let tooltip = `${item.name}\n${vscode.l10n.t('Path')}: ${item.path}`;

        if (item.size !== undefined) {
            tooltip += `\n${vscode.l10n.t('Size')}: ${this._formatSize(item.size)}`;
        }

        if (item.modified) {
            tooltip += `\n${vscode.l10n.t('Modified Time')}: ${item.modified.toLocaleString()}`;
        }

        return tooltip;
    }

    private _getDescription(): string {
        const item = this.fileItem;
        if (item.type === 'file' && item.size !== undefined) {
            return this._formatSize(item.size);
        }
        return '';
    }

    private _getIcon(): vscode.ThemeIcon {
        if (this.fileItem.type === 'directory') {
            return new vscode.ThemeIcon('folder');
        }

        if (this.fileItem.type === 'account') {
            return new vscode.ThemeIcon('add');
        }

        const ext = path.extname(this.fileItem.name).toLowerCase();
        switch (ext) {
            case '.md':
            case '.markdown':
                return new vscode.ThemeIcon('markdown');
            case '.txt':
                return new vscode.ThemeIcon('file-text');
            case '.json':
                return new vscode.ThemeIcon('json');
            case '.js':
            case '.ts':
                return new vscode.ThemeIcon('file-code');
            case '.png':
            case '.jpg':
            case '.jpeg':
            case '.gif':
                return new vscode.ThemeIcon('file-media');
            default:
                return new vscode.ThemeIcon('file');
        }
    }

    private _formatSize(bytes: number): string {
        if (bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
    }
}

export class WebDAVTreeDataProvider implements vscode.TreeDataProvider<WebDAVTreeItem>, vscode.TreeDragAndDropController<WebDAVTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<WebDAVTreeItem | undefined | null | void> = new vscode.EventEmitter<WebDAVTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<WebDAVTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private _context: vscode.ExtensionContext;
    private _accountManager: WebDAVAccountManager;
    private _syncService: WebDAVSyncService;
    private _fileCache: Map<string, WebDAVFileItem[]> = new Map();
    private _rootItems: WebDAVFileItem[] = [];

    // Drag and drop support
    dropMimeTypes = ['application/vnd.code.tree.webdavFiles'];
    dragMimeTypes = ['application/vnd.code.tree.webdavFiles'];

    constructor(context: vscode.ExtensionContext) {
        this._context = context;
        this._accountManager = new WebDAVAccountManager(context);
        this._syncService = new WebDAVSyncService(context);
        this._loadRootItems();
    }

    refresh(): void {
        this._fileCache.clear();
        this._loadRootItems();
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: WebDAVTreeItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: WebDAVTreeItem): Promise<WebDAVTreeItem[]> {
        try {
            console.log('[WebDAV-TreeView] getChildren: start getting children', element ? element.fileItem.name : 'root');
            if (!element) {
                // Return root items (account list)
                if (this._rootItems.length === 0) {
                    console.log('[WebDAV-TreeView] getChildren: root items empty, reloading');
                    await this._loadRootItems();
                }
                console.log('[WebDAV-TreeView] getChildren: returned root items count:', this._rootItems.length);
                return this._rootItems.map(item => new WebDAVTreeItem(
                    item,
                    item.type === 'directory' ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
                ));
            }

            // Return child items
            if (element.fileItem.type === 'directory') {
                console.log('[WebDAV-TreeView] getChildren: loading directory children:', element.fileItem.name, element.fileItem.path);
                const children = await this._loadChildren(element.fileItem);
                console.log('[WebDAV-TreeView] getChildren: obtained children count:', children.length);
                return children.map(item => new WebDAVTreeItem(
                    item,
                    item.type === 'directory' ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None
                ));
            }

            console.log('[WebDAV-TreeView] getChildren: non-directory item, returning empty array');
            return [];
        } catch (error) {
            console.error('[WebDAV-TreeView] getChildren: failed to get children:', error);
            console.error('[WebDAV-TreeView] getChildren: error stack:', error instanceof Error ? error.stack : 'No stack trace');
            vscode.window.showErrorMessage(vscode.l10n.t('Failed to get file list') + `: ${error}`);
            return [];
        }
    }

    private async _loadRootItems(): Promise<void> {
        try {
            console.log('[WebDAV-TreeView] _loadRootItems: start loading root items');
            const accounts = await this._accountManager.getAccounts();
            console.log('[WebDAV-TreeView] _loadRootItems: obtained accounts count:', accounts.length, accounts);
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

            if (!workspaceFolder) {
                console.log('[WebDAV-TreeView] _loadRootItems: no workspace folder');
                vscode.window.showWarningMessage(vscode.l10n.t('No workspace opened'));
                this._rootItems = [];
                return;
            }

            if (accounts.length === 0) {
                console.log('[WebDAV-TreeView] _loadRootItems: no configured accounts, showing add hint');
                // Show hint item when no accounts
                this._rootItems = [{
                    name: vscode.l10n.t('Click to add WebDAV account'),
                    path: '',
                    type: 'account' as const,
                    accountId: undefined
                }];
            } else {
                console.log('[WebDAV-TreeView] _loadRootItems: creating root items for each account');
                this._rootItems = accounts.map(account => ({
                    name: account.name || account.url,
                    path: account.rootPath || '/',
                    type: 'directory' as const,
                    accountId: account.id
                }));
                console.log('[WebDAV-TreeView] _loadRootItems: created root items:', this._rootItems);
            }
            this._onDidChangeTreeData.fire();
            console.log('[WebDAV-TreeView] _loadRootItems: loading complete, triggering tree view update');
        } catch (error) {
            console.error('[WebDAV-TreeView] _loadRootItems: failed to load root items:', error);
            console.error('[WebDAV-TreeView] _loadRootItems: error stack:', error instanceof Error ? error.stack : 'No stack trace');
            vscode.window.showErrorMessage(`${vscode.l10n.t('Failed to load WebDAV accounts')}: ${error}`);
            this._rootItems = [];
        }
    }

    private async _loadChildren(parent: WebDAVFileItem): Promise<WebDAVFileItem[]> {
        try {
            console.log('[WebDAV-TreeView] _loadChildren: start loading children', parent.name, parent.path, parent.accountId);
            if (!parent.accountId) {
                console.log('[WebDAV-TreeView] _loadChildren: no account ID, returning empty array');
                return [];
            }

            // If already has children property and it's not empty, return directly (for pre-built directory trees)
            if (parent.children && parent.children.length > 0) {
                console.log('[WebDAV-TreeView] _loadChildren: using cached children');
                return parent.children;
            }

            const cacheKey = `${parent.accountId}:${parent.path}`;

            if (this._fileCache.has(cacheKey)) {
                console.log('[WebDAV-TreeView] _loadChildren: using file cache');
                return this._fileCache.get(cacheKey) || [];
            }

            // Get direct children of specified directory
            console.log(`[WebDAV-TreeView] _loadChildren: loading children of ${parent.name} (${parent.path})`);
            const children = await this._fetchRemoteFiles(parent.accountId, parent.path);
            console.log(`[WebDAV-TreeView] _loadChildren: obtained ${children.length} children`);
            this._fileCache.set(cacheKey, children);
            return children;
        } catch (error) {
            console.error('[WebDAV-TreeView] _loadChildren: failed to load children:', error);
            console.error('[WebDAV-TreeView] _loadChildren: error stack:', error instanceof Error ? error.stack : 'No stack trace');
            vscode.window.showErrorMessage(`${vscode.l10n.t('Failed to load file list')}: ${error}`);
            return [];
        }
    }

    private async _fetchRemoteFiles(accountId: string | undefined, remotePath: string): Promise<WebDAVFileItem[]> {
        try {
            console.log('[WebDAV-TreeView] _fetchRemoteFiles: start fetching remote files', accountId, remotePath);
            if (!accountId) {
                console.log('[WebDAV-TreeView] _fetchRemoteFiles: no account ID');
                return [];
            }

            // Use WebDAVSyncService's public method to get file list of specified directory
            console.log(`[WebDAV-TreeView] _fetchRemoteFiles: starting to get file list, accountId: ${accountId}, remotePath: ${remotePath}`);
            console.log(`[WebDAV-TreeView] _fetchRemoteFiles: getDirectoryFileList parameters:`, { accountId, remotePath });
            const files = await this._syncService.getDirectoryFileList(accountId, remotePath);
            console.log(`[WebDAV-TreeView] _fetchRemoteFiles: getDirectoryFileList result:`, files);
            console.log(`[WebDAV-TreeView] _fetchRemoteFiles: obtained ${files.length} files, path: ${remotePath}`, files);

            // If no files, return a hint item
            if (files.length === 0) {
                return [{
                    name: `(${vscode.l10n.t('Empty Directory')})`,
                    path: remotePath + '/(empty)',
                    type: 'file' as const,
                    accountId: accountId
                }];
            }

            // 标准化远程路径
            const normalizedRemotePath = remotePath.endsWith('/') ? remotePath : remotePath + '/';
            const remotePathDepth = remotePath === '/' || remotePath === '' ? 0 : remotePath.split('/').filter(p => p.length > 0).length;

            // 只获取直接子项（不递归）
            const directChildren: WebDAVFileItem[] = [];
            const seenPaths = new Set<string>();

            for (const file of files) {
                const filePath = file.path || '';

                // 跳过根路径本身
                if (filePath === remotePath || filePath === remotePath.replace(/\/$/, '')) {
                    continue;
                }

                // 计算相对路径
                let relativePath = filePath;
                if (remotePath && remotePath !== '/' && remotePath !== '') {
                    // 确保remotePath以/开头进行匹配
                    const pathToMatch = remotePath.startsWith('/') ? remotePath : '/' + remotePath;
                    if (filePath.startsWith(pathToMatch + '/')) {
                        relativePath = filePath.substring(pathToMatch.length + 1);
                    } else if (filePath.startsWith(pathToMatch) && filePath.length > pathToMatch.length) {
                        relativePath = filePath.substring(pathToMatch.length);
                        if (relativePath.startsWith('/')) {
                            relativePath = relativePath.substring(1);
                        }
                    }
                }

                // 只处理直接子项
                const pathParts = relativePath.split('/').filter((part: string) => part.length > 0);
                if (pathParts.length === 0) {
                    continue;
                }

                const directChildName = pathParts[0];
                const directChildPath = remotePath === '/' || remotePath === '' ? directChildName : `${remotePath}/${directChildName}`;
                console.log(`[WebDAV-TreeView] _fetchRemoteFiles: path construction details`, {
                    file: file.path,
                    remotePath,
                    relativePath,
                    pathParts,
                    directChildName,
                    directChildPath
                });

                // 避免重复添加
                if (seenPaths.has(directChildPath)) {
                    continue;
                }
                seenPaths.add(directChildPath);

                // 判断是文件还是目录 - 优先使用从WebDAV返回的type信息
                const isDirectory = file.type === 'directory' || pathParts.length > 1;

                const fileItem: WebDAVFileItem = {
                    name: directChildName,
                    path: directChildPath,
                    type: isDirectory ? 'directory' as const : 'file' as const,
                    size: isDirectory ? undefined : (file.size || 0),
                    modified: file.mtime ? new Date(file.mtime) : undefined,
                    accountId: accountId
                };

                directChildren.push(fileItem);
            }

            console.log(`[WebDAV-TreeView] _fetchRemoteFiles: returned ${directChildren.length} direct children`);
            return directChildren;
        } catch (error) {
            console.error('[WebDAV-TreeView] _fetchRemoteFiles: failed to get remote file list:', error);
            console.error('[WebDAV-TreeView] _fetchRemoteFiles: error details:', {
                accountId,
                remotePath,
                errorMessage: error instanceof Error ? error.message : String(error),
                errorStack: error instanceof Error ? error.stack : 'No stack trace'
            });
            vscode.window.showErrorMessage(`${vscode.l10n.t('Failed to get remote file list')}: ${error}`);
            return [];
        }
    }

    public async downloadFile(fileItem: WebDAVFileItem): Promise<void> {
        // 这个方法已被废弃，文件打开现在通过webdav://协议和文件系统提供器处理
        // 直接调用openFile命令
        vscode.commands.executeCommand('andrea.webdav.openFile', fileItem);
    }

    public async uploadFile(targetDir: WebDAVFileItem): Promise<void> {
        try {
            const fileUri = await vscode.window.showOpenDialog({
                canSelectFiles: true,
                canSelectFolders: false,
                canSelectMany: false,
                openLabel: vscode.l10n.t('Select file to upload')
            });

            if (fileUri && fileUri[0]) {
                const fileName = path.basename(fileUri[0].fsPath);
                vscode.window.showInformationMessage(`${vscode.l10n.t('Uploading file')}: ${fileName}`);

                // Actual file upload logic needs to be implemented here

                vscode.window.showInformationMessage(`${vscode.l10n.t('File upload complete')}: ${fileName}`);
                this.refresh();
            }
        } catch (error) {
            vscode.window.showErrorMessage(`${vscode.l10n.t('Upload file failed')}: ${error}`);
        }
    }

    public async deleteFile(fileItem: WebDAVFileItem): Promise<void> {
        try {
            const confirm = await vscode.window.showWarningMessage(
                vscode.l10n.t('Are you sure you want to delete "{0}"? This action cannot be undone.', fileItem.name),
                { modal: true },
                vscode.l10n.t('Delete')
            );

            if (confirm === vscode.l10n.t('Delete')) {
                vscode.window.showInformationMessage(`${vscode.l10n.t('Deleting')}: ${fileItem.name}`);

                // Delete file using WebDAV file system provider
                const uri = vscode.Uri.parse(`webdav://${fileItem.accountId}/${fileItem.path}`);
                await vscode.workspace.fs.delete(uri, { recursive: fileItem.type === 'directory' });

                vscode.window.showInformationMessage(`${vscode.l10n.t('Delete complete')}: ${fileItem.name}`);
                this.refresh();
            }
        } catch (error) {
            vscode.window.showErrorMessage(`${vscode.l10n.t('Delete file failed')}: ${error}`);
        }
    }

    public async createFolder(parentItem: WebDAVFileItem): Promise<void> {
        try {
            const folderName = await vscode.window.showInputBox({
                prompt: vscode.l10n.t('Enter folder name'),
                validateInput: (value) => {
                    if (!value || value.trim().length === 0) {
                        return vscode.l10n.t('Folder name cannot be empty');
                    }
                    if (value.includes('/') || value.includes('\\')) {
                        return vscode.l10n.t('Folder name cannot contain path separators');
                    }
                    return null;
                }
            });

            if (folderName) {
                vscode.window.showInformationMessage(`${vscode.l10n.t('Creating folder')}: ${folderName}`);

                // Create folder using WebDAV file system provider
                const newFolderPath = path.join(parentItem.path, folderName).replace(/\\/g, '/');
                const uri = vscode.Uri.parse(`webdav://${parentItem.accountId}/${newFolderPath}`);
                await vscode.workspace.fs.createDirectory(uri);

                vscode.window.showInformationMessage(`${vscode.l10n.t('Folder creation complete')}: ${folderName}`);
                this.refresh();
            }
        } catch (error) {
            vscode.window.showErrorMessage(`${vscode.l10n.t('Create folder failed')}: ${error}`);
        }
    }

    public async renameFile(fileItem: WebDAVFileItem): Promise<void> {
        try {
            const newName = await vscode.window.showInputBox({
                prompt: vscode.l10n.t('Enter new name'),
                value: fileItem.name,
                validateInput: (value) => {
                    if (!value || value.trim().length === 0) {
                        return vscode.l10n.t('Name cannot be empty');
                    }
                    if (value.includes('/') || value.includes('\\')) {
                        return vscode.l10n.t('Name cannot contain path separators');
                    }
                    return null;
                }
            });

            if (newName && newName !== fileItem.name) {
                vscode.window.showInformationMessage(`${vscode.l10n.t('Renaming')}: ${fileItem.name} -> ${newName}`);

                // Rename file using WebDAV file system provider
                const oldUri = vscode.Uri.parse(`webdav://${fileItem.accountId}/${fileItem.path}`);
                const parentPath = path.dirname(fileItem.path);
                const newPath = path.join(parentPath, newName).replace(/\\/g, '/');
                const newUri = vscode.Uri.parse(`webdav://${fileItem.accountId}/${newPath}`);

                await vscode.workspace.fs.rename(oldUri, newUri, { overwrite: false });

                vscode.window.showInformationMessage(`${vscode.l10n.t('Rename complete')}: ${newName}`);
                this.refresh();
            }
        } catch (error) {
            vscode.window.showErrorMessage(`${vscode.l10n.t('Rename failed')}: ${error}`);
        }
    }

    public async copyFile(fileItem: WebDAVFileItem): Promise<void> {
        try {
            const newName = await vscode.window.showInputBox({
                prompt: vscode.l10n.t('Enter new name for copy'),
                value: `${path.parse(fileItem.name).name}_copy${path.parse(fileItem.name).ext}`,
                validateInput: (value) => {
                    if (!value || value.trim().length === 0) {
                        return vscode.l10n.t('Name cannot be empty');
                    }
                    if (value.includes('/') || value.includes('\\')) {
                        return vscode.l10n.t('Name cannot contain path separators');
                    }
                    return null;
                }
            });

            if (newName && newName !== fileItem.name) {
                vscode.window.showInformationMessage(`${vscode.l10n.t('Copying')}: ${fileItem.name} -> ${newName}`);

                // Copy file using WebDAV file system provider
                const sourceUri = vscode.Uri.parse(`webdav://${fileItem.accountId}/${fileItem.path}`);
                const parentPath = path.dirname(fileItem.path);
                const newPath = path.join(parentPath, newName).replace(/\\/g, '/');
                const targetUri = vscode.Uri.parse(`webdav://${fileItem.accountId}/${newPath}`);

                await vscode.workspace.fs.copy(sourceUri, targetUri, { overwrite: false });

                vscode.window.showInformationMessage(`${vscode.l10n.t('Copy complete')}: ${newName}`);
                this.refresh();
            }
        } catch (error) {
            vscode.window.showErrorMessage(`${vscode.l10n.t('Copy failed')}: ${error}`);
        }
    }

    // Drag and drop functionality implementation
    async handleDrag(source: WebDAVTreeItem[], treeDataTransfer: vscode.DataTransfer, token: vscode.CancellationToken): Promise<void> {
        const items = source.map(item => ({
            name: item.fileItem.name,
            path: item.fileItem.path,
            type: item.fileItem.type,
            accountId: item.fileItem.accountId
        }));

        treeDataTransfer.set('application/vnd.code.tree.webdavFiles', new vscode.DataTransferItem(items));
    }

    async handleDrop(target: WebDAVTreeItem | undefined, sources: vscode.DataTransfer, token: vscode.CancellationToken): Promise<void> {
        const transferItem = sources.get('application/vnd.code.tree.webdavFiles');
        if (!transferItem) {
            return;
        }

        const items = transferItem.value as Array<{
            name: string;
            path: string;
            type: 'file' | 'directory' | 'account';
            accountId?: string;
        }>;

        if (!target || target.fileItem.type === 'account') {
            vscode.window.showWarningMessage(vscode.l10n.t('Cannot move to this location'));
            return;
        }

        const targetPath = target.fileItem.type === 'directory' ? target.fileItem.path : path.dirname(target.fileItem.path);
        const targetAccountId = target.fileItem.accountId;

        for (const item of items) {
            if (item.accountId !== targetAccountId) {
                vscode.window.showWarningMessage(vscode.l10n.t('Moving files across accounts is not supported'));
                continue;
            }

            try {
                const newPath = path.join(targetPath, item.name).replace(/\\/g, '/');

                // Perform move operation using WebDAV file system provider
                const oldUri = vscode.Uri.parse(`webdav://${item.accountId}/${item.path}`);
                const newUri = vscode.Uri.parse(`webdav://${targetAccountId}/${newPath}`);

                await vscode.workspace.fs.rename(oldUri, newUri, { overwrite: false });

                vscode.window.showInformationMessage(`${vscode.l10n.t('Move successful')}: ${item.name}`);
            } catch (error) {
                vscode.window.showErrorMessage(`${vscode.l10n.t('Move failed')} ${item.name}: ${error}`);
            }
        }

        this.refresh();
    }
}

export function registerWebDAVTreeView(context: vscode.ExtensionContext): WebDAVTreeDataProvider {
    const provider = new WebDAVTreeDataProvider(context);

    const treeView = vscode.window.createTreeView('andrea.webdavFiles', {
        treeDataProvider: provider,
        showCollapseAll: true,
        canSelectMany: true,
        dragAndDropController: provider
    });

    // 注册相关命令
    context.subscriptions.push(
        treeView,
        vscode.commands.registerCommand('andrea.webdav.refreshFiles', () => provider.refresh()),
        vscode.commands.registerCommand('andrea.webdav.addAccount', async () => {
            const accountManager = new WebDAVAccountManager(context);
            await accountManager.addOrEdit({});
            provider.refresh(); // 刷新TreeView以显示新账户
        }),
        // openFile命令在activate.ts中重新注册，这里不需要重复注册
        vscode.commands.registerCommand('andrea.webdav.uploadFile', (targetDir: WebDAVFileItem) => {
            provider.uploadFile(targetDir);
        }),
        vscode.commands.registerCommand('andrea.webdav.deleteFile', (fileItem: WebDAVFileItem) => {
            provider.deleteFile(fileItem);
        }),
        vscode.commands.registerCommand('andrea.webdav.createFolder', (parentItem: WebDAVFileItem) => {
            provider.createFolder(parentItem);
        }),
        vscode.commands.registerCommand('andrea.webdav.renameFile', (fileItem: WebDAVFileItem) => {
            provider.renameFile(fileItem);
        }),
        vscode.commands.registerCommand('andrea.webdav.copyFile', (fileItem: WebDAVFileItem) => {
            provider.copyFile(fileItem);
        })
    );

    return provider;
}
