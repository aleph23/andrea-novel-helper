import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { Worker } from 'worker_threads';
import { loadComments, getDocUuidForDocument, rebindAllThreadsToDocument } from '../../comments/storage';
import { getFileTracker, registerFileChangeCallback, unregisterFileChangeCallback, FileChangeEvent, getFileByUuidAsync } from '../../utils/tracker/globalFileTracking';
import { fileTrackingDatabase } from '../../utils/tracker/fileTrackingData';

interface CommentFileInfo {
    docUuid: string;
    filePath: string;
    relativePath: string;
    commentCount: number;
    resolvedCount: number;
    lastModified: number;
}

interface CommentMessage {
    id: string;
    type: 'scan-comments' | 'watch-comments' | 'load-comment-file' | 'update-path-mapping' | 'resolve-path-request' | 'resolve-path-response' | 'response' | 'file-changed';
    data: any;
}

interface CommentResponse {
    id: string;
    success: boolean;
    data?: any;
    error?: string;
}

/**
 * Comment Tree Item Data Structure
 */
export class CommentTreeItem extends vscode.TreeItem {
    public docUuid?: string;

    constructor(
        public readonly label: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly fileUri?: vscode.Uri,
        public readonly lineNumber?: number,
        public readonly commentId?: string,
        public readonly isResolved?: boolean,
        public readonly commentText?: string
    ) {
        super(label, collapsibleState);

        // Set icon
        if (fileUri && lineNumber !== undefined) {
            // Comment item
            this.iconPath = new vscode.ThemeIcon(
                isResolved ? 'check' : 'comment',
            );
            this.tooltip = `${commentText || vscode.l10n.t('Comment')} (${isResolved ? vscode.l10n.t('Resolved') : vscode.l10n.t('Active')})`;
            this.command = {
                command: 'andrea.commentsExplorer.openComment',
                title: vscode.l10n.t('Jump to Comment'),
                arguments: [fileUri, lineNumber, commentId]
            };
        } else {
            // Folder item
            this.iconPath = new vscode.ThemeIcon('file');
            this.tooltip = `${vscode.l10n.t('File')}: ${label}`;
        }

        this.contextValue = fileUri && lineNumber !== undefined ? 'comment' : 'file';
    }
}

/**
 * Comments TreeView Data Provider
 */
export class CommentsTreeDataProvider implements vscode.TreeDataProvider<CommentTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<CommentTreeItem | undefined | null | void> = new vscode.EventEmitter<CommentTreeItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<CommentTreeItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private worker?: Worker;
    private pendingMessages = new Map<string, { resolve: (data: any) => void; reject: (error: Error) => void }>();
    private messageId = 0;
    private commentFiles: CommentFileInfo[] = [];
    private isLoading = false;
    private refreshTimer: NodeJS.Timeout | null = null;
    private registeredGlobalCb = false;
    private mapRetryAttempts = 0;

    // Search and filter status
    private searchQuery: string = '';
    private statusFilter: 'all' | 'active' | 'resolved' = 'all';
    private isFiltered: boolean = false;
    // Cache for discovered v2 comment directories (used to construct correct index paths)
    private commentsDirs: string[] = [];

    constructor() {
        this.initWorker();
        this.watchCommentChanges();
        this.registerGlobalTrackerListener();
        // Automatically scan comments on initialization
        this.refresh();
    }

    /**
     * Register global file tracking callback: refresh tree when files in novel-helper/comments directory change
     */
    private registerGlobalTrackerListener() {
        if (this.registeredGlobalCb) {return;}
        try {
            registerFileChangeCallback('commentsExplorer', (event: FileChangeEvent) => {
                const p = event.filePath;
                if (!p) {return;}
                // Only focus on changes in JSON/MD (index/thread/content)
                const lower = p.toLowerCase();
                const isCommentFile = lower.endsWith('.json') || lower.endsWith('.md');
                if (!isCommentFile) {return;}

                // Determine if it is in the comments directory (prioritize using discovered directory, then heuristic check)
                const inKnownDir = (this.commentsDirs || []).some(dir => {
                    try { return lower.startsWith(path.resolve(dir).toLowerCase() + path.sep); } catch { return false; }
                });
                const inHeuristicDir = lower.includes(`${path.sep}novel-helper${path.sep}comments${path.sep}`) || lower.endsWith(`${path.sep}novel-helper${path.sep}comments`);
                if (!inKnownDir && !inHeuristicDir) {return;}

                // Debounce refresh, merge consecutive events
                if (this.refreshTimer) {clearTimeout(this.refreshTimer);}
                this.refreshTimer = setTimeout(() => {
                    this.refreshTimer = null;
                    this.refresh();
                }, 150);
            });
            this.registeredGlobalCb = true;
        } catch (e) {
            console.warn('[comments] Failed to register global file tracking listener:', e);
        }
    }

    public dispose(): void {
        try {
            if (this.worker) {
                try { this.worker.terminate?.(); } catch { /* ignore */ }
                this.worker = undefined;
            }
        } catch { /* ignore */ }

        // Cleanup pending messages to prevent memory leaks
        try { this.pendingMessages.clear(); } catch { /* ignore */ }

        if (this.registeredGlobalCb) {
            try { unregisterFileChangeCallback('commentsExplorer'); } catch { /* ignore */ }
            this.registeredGlobalCb = false;
        }
        if (this.refreshTimer) { clearTimeout(this.refreshTimer); this.refreshTimer = null; }
    }

    // Calculate index file path for specified document (using v2 comments directory)
    public getIndexPathForDoc(docUuid: string, fileInfo: CommentFileInfo): string {
        // Normalize case (Windows is case-insensitive), prioritizes comments directory in the same workspace as the file
        const filePathLower = path.resolve(fileInfo.filePath).toLowerCase();
        let pickedDir: string | undefined;

        for (const dir of this.commentsDirs || []) {
            const dirResolved = path.resolve(dir);
            const workspaceRoot = path.dirname(dirResolved);
            const workspaceRootLower = workspaceRoot.toLowerCase();
            if (filePathLower.startsWith(workspaceRootLower + path.sep) || filePathLower === workspaceRootLower) {
                pickedDir = dirResolved;
                break;
            }
        }

        // If no matching workspace directory, but a scanned directory exists, pick the first one
        if (!pickedDir && this.commentsDirs && this.commentsDirs.length > 0) {
            pickedDir = path.resolve(this.commentsDirs[0]);
        }

        if (pickedDir) {
            return path.join(pickedDir, `${docUuid}.json`);
        }

        // If no comments directory found, throw error
        throw new Error(vscode.l10n.t('No comments directory found, please ensure a comments directory exists in the project'));
    }

    /**
     * Initialize worker
     */
    private initWorker() {
        try {
            const workerPath = path.join(__dirname, '../../workers/commentsWorker.js');
            this.worker = new Worker(workerPath);

            // Send path mapping immediately after initialization
            this.updateWorkerPathMapping();

            this.worker.on('message', (message: CommentMessage) => {
                if (message.type === 'response') {
                    const pending = this.pendingMessages.get(message.id);
                    if (pending) {
                        if ((message as any).success === false) {
                            pending.reject(new Error((message as any).error || 'Worker error'));
                        } else {
                            pending.resolve((message as any).data);
                        }
                        this.pendingMessages.delete(message.id);
                    }
                } else if (message.type === 'file-changed') {
                    // Handle file changed event
                    this.handleFileChanged(message.data);
                } else if (message.type === 'resolve-path-request') {
                    // Worker requests single uuid -> path resolution (via tracker/backend)
                    (async () => {
                        const reqId = (message as any).id;
                        const docUuid = (message as any).data?.docUuid as string | undefined;
                        const wsRoot = (message as any).data?.workspaceRoot as string | undefined;
                        let filePath = '';
                        let relativePath = '';
                        try {
                            if (docUuid) {
                                const meta = await getFileByUuidAsync(docUuid).catch(() => undefined);
                                if (meta?.filePath && fs.existsSync(meta.filePath)) {
                                    filePath = meta.filePath;
                                    relativePath = this.toRelKeyForWs(wsRoot, meta.filePath);
                                } else {
                                    const tracker = getFileTracker();
                                    const dm: any = tracker?.getDataManager();
                                    const meta2 = dm?.getFileByUuid?.(docUuid);
                                    if (meta2?.filePath && fs.existsSync(meta2.filePath)) {
                                        filePath = meta2.filePath;
                                        relativePath = this.toRelKeyForWs(wsRoot, meta2.filePath);
                                    }
                                }
                            }
                        } catch { /* ignore */ }
                        try {
                            this.worker?.postMessage({ id: reqId, type: 'resolve-path-response', data: { filePath, relativePath } });
                        } catch { /* ignore */ }
                    })();
                }
            });

            this.worker.on('error', (error) => {
                console.error('[comments] Comments worker error:', error);
                vscode.window.showErrorMessage(`${vscode.l10n.t('Comments loader error')}: ${error.message}`);
            });

            this.worker.on('exit', (code) => {
                if (code !== 0) {
                    console.error(`[comments] Comments worker exited with code ${code}`);
                }
            });
        } catch (error) {
            console.error('[comments] Failed to initialize comments worker:', error);
            vscode.window.showErrorMessage(vscode.l10n.t('Failed to initialize comments loader'));
        }
    }

    /**
     * Update Worker's path mapping table (from file tracking database)
     */
    private async updateWorkerPathMapping(): Promise<void> {
        try {
            // Use statically imported fileTrackingDatabase (dynamic import prohibited in the project)
            if (!fileTrackingDatabase) {
                console.warn('[comments] File tracking database not initialized, retrying later');
                // Delayed retry
                if (this.mapRetryAttempts < 15) {
                    this.mapRetryAttempts++;
                    setTimeout(() => this.updateWorkerPathMapping(), 1000);
                }
                return;
            }
            this.mapRetryAttempts = 0;

            // Do not send complete mapping at once (could be large and block or timeout)
            // Instead, let worker request individual uuid->path mapping on demand from main thread (resolve-path-request)
            console.log('[comments] File tracking database ready, worker will request uuid->path mapping on demand to reduce one-time data transfer');
            // After path mapping update, re-scan once to replace placeholder docUuid labels with real/relative paths
            // Avoid UI jitter due to concurrency: if currently loading, trigger later
            if (this.isLoading) {
                setTimeout(() => this.refresh(), 300);
            } else {
                this.refresh();
            }
        } catch (error) {
            console.error('[comments] Failed to update Worker path mapping:', error);
            if (this.mapRetryAttempts < 10) {
                this.mapRetryAttempts++;
                setTimeout(() => this.updateWorkerPathMapping(), 1000);
            }
        }
    }

    /**
     * Send message to worker
     */
    private sendWorkerMessage(type: string, data: any): Promise<any> {
        return new Promise((resolve, reject) => {
            if (!this.worker) {
                reject(new Error('Worker not initialized'));
                return;
            }

            const id = (++this.messageId).toString();
            this.pendingMessages.set(id, { resolve, reject });

            this.worker.postMessage({
                id,
                type,
                data
            });

            // Set different timeouts based on operation type
            const timeoutMs = type === 'scan-comments' ? 30000 : 15000; // 30s for scanning, 15s for others

            setTimeout(() => {
                if (this.pendingMessages.has(id)) {
                    this.pendingMessages.delete(id);
                    const errorMsg = `Worker message timeout after ${timeoutMs/1000}s for operation: ${type}`;
                    console.error(errorMsg, { type, data });
                    reject(new Error(errorMsg));
                }
            }, timeoutMs);
        });
    }

    /**
     * Asynchronously scan comment files
     */
    private async scanComments() {
        if (this.isLoading) {
            return;
        }

        this.isLoading = true;

        try {
            const commentsDirs = await this.findCommentDirectories();

            console.log(`[comments] Found ${commentsDirs.length} comment directories:`, commentsDirs);

            // Cache directories for subsequent index path construction
            this.commentsDirs = commentsDirs;

            if (commentsDirs.length === 0) {
                this.commentFiles = [];
                this._onDidChangeTreeData.fire();
                return;
            }

            // Check file count in each directory
            for (const dir of commentsDirs) {
                try {
                    const files = await vscode.workspace.fs.readDirectory(vscode.Uri.file(dir));
                    const jsonFiles = files.filter(([name]) => name.endsWith('.json'));
                    console.log(`[comments] Directory ${dir} contains ${jsonFiles.length} JSON files`);
                } catch (error) {
                    console.warn(`[comments] Cannot read directory ${dir}:`, error);
                }
            }

            console.log('[comments] Sending scan request to worker...');
            // Wait for tracker to be ready before worker scan (avoid early resolution blocking).
            await this.ensureTrackerReady(3000);

            // Scan comment files
            const result = await this.sendWorkerMessage('scan-comments', { commentsDirs });
            this.commentFiles = result.commentFiles || [];

            console.log(`[comments] Worker scan completed, found ${this.commentFiles.length} files`);

            // Start watching for file changes
            await this.sendWorkerMessage('watch-comments', { commentsDirs });

            // Refresh tree view
            this._onDidChangeTreeData.fire();
        } catch (error) {
            console.error('[comments] Error scanning comments:', error);
            vscode.window.showErrorMessage(`${vscode.l10n.t('Scan comments failed')}: ${error instanceof Error ? error.message : String(error)}`);
        } finally {
            this.isLoading = false;
        }
    }

    /**
     * Handle file changed event
     */
    private async handleFileChanged(data: { eventType: string; filePath: string; docUuid: string }) {
        console.log('[comments] Comment file changed:', data);

        try {
            if (data.eventType === 'rename' || data.eventType === 'change') {
                // Find corresponding file info
                const fileInfo = this.commentFiles.find(f => f.docUuid === data.docUuid);
                if (!fileInfo) {
                    console.warn('[comments] File info not found for docUuid:', data.docUuid);
                    return;
                }

                // Use correct path calculation method
                const correctFilePath = this.getIndexPathForDoc(data.docUuid, fileInfo);

                // File modified or renamed, reload the file
                const result = await this.sendWorkerMessage('load-comment-file', { filePath: correctFilePath });
                if (result && result.commentData) {
                    // Update or add file info
                    const existingIndex = this.commentFiles.findIndex(f => f.docUuid === data.docUuid);
                    if (existingIndex >= 0) {
                        // Update existing file info
                        const commentData = result.commentData;
                        const commentThreads = commentData.commentThreads || [];
                        const commentCount = commentThreads.reduce((count: number, thread: any) => {
                            return count + (thread.messages ? thread.messages.length : 0);
                        }, 0);
                        const resolvedCount = commentThreads.filter((thread: any) => thread.status === 'resolved').length;

                        this.commentFiles[existingIndex] = {
                            docUuid: data.docUuid,
                            filePath: commentData.docPath || correctFilePath,
                            relativePath: this.commentFiles[existingIndex].relativePath,
                            commentCount,
                            resolvedCount,
                            lastModified: Date.now()
                        };
                    } else {
                        // Add new file
                        const commentData = result.commentData;
                        const commentThreads = commentData.commentThreads || [];
                        const commentCount = commentThreads.reduce((count: number, thread: any) => {
                            return count + (thread.messages ? thread.messages.length : 0);
                        }, 0);
                        const resolvedCount = commentThreads.filter((thread: any) => thread.status === 'resolved').length;

                        this.commentFiles.push({
                            docUuid: data.docUuid,
                            filePath: commentData.docPath || correctFilePath,
                            relativePath: path.basename(commentData.docPath || correctFilePath),
                            commentCount,
                            resolvedCount,
                            lastModified: Date.now()
                        });
                    }
                } else {
                    // Load failed, file may have been deleted
                    this.commentFiles = this.commentFiles.filter(f => f.docUuid !== data.docUuid);
                }
            } else if (data.eventType === 'unlink') {
                // File deleted, remove from list
                this.commentFiles = this.commentFiles.filter(f => f.docUuid !== data.docUuid);
            }

            // Refresh tree view
            this._onDidChangeTreeData.fire();
        } catch (error) {
            console.error('[comments] Error handling file change:', error);
        }
    }

    /**
     * Watch for comment file changes
     */
    private watchCommentChanges() {
        // Worker will automatically watch for file changes and notify
        // This method is kept for compatibility
    }

    /** Wait for global file tracker to be ready (getFileTracker returns non-null), return immediately on timeout */
    private async ensureTrackerReady(maxWaitMs = 5000): Promise<void> {
        const start = Date.now();
        while (Date.now() - start < maxWaitMs) {
            try { if (getFileTracker()) { return; } } catch { /* ignore */ }
            await new Promise(res => setTimeout(res, 100));
        }
    }

    // Relative key specification consistent with tracker:
    // - Inside workspace: return relative path with POSIX separators;
    // - Outside workspace: return absolute path (POSIX);
    // - Unified lowercase under Windows, matching the normalized keys of internal mapping.
    private toRelKeyForWs(workspaceRoot: string | undefined, absPath: string): string {
        try {
            const root = workspaceRoot ? path.resolve(workspaceRoot) : (vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '');
            const abs = path.resolve(absPath);
            if (!root) {
                const canon = abs.replace(/\\/g, '/');
                return process.platform === 'win32' ? canon.toLowerCase() : canon;
            }
            let rel = path.relative(root, abs);
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
                const canon = abs.replace(/\\/g, '/');
                return process.platform === 'win32' ? canon.toLowerCase() : canon;
            }
            rel = rel.split(path.sep).join('/');
            return process.platform === 'win32' ? rel.toLowerCase() : rel;
        } catch {
            const canon = String(absPath || '').replace(/\\/g, '/');
            return process.platform === 'win32' ? canon.toLowerCase() : canon;
        }
    }

    /**
     * Resolve real document URI based on docUuid
     */
    public async resolveDocUri(docUuid: string): Promise<vscode.Uri | undefined> {
        if (!docUuid) {return undefined;}
        try {
            const meta = await getFileByUuidAsync(docUuid);
            if (meta?.filePath && fs.existsSync(meta.filePath) && fs.statSync(meta.filePath).isFile()) {
                return vscode.Uri.file(meta.filePath);
            }
            // Fallback: synchronous (if asynchronous interface is unavailable)
            const tracker = getFileTracker();
            const dm: any = tracker?.getDataManager();
            const meta2 = dm?.getFileByUuid?.(docUuid);
            if (meta2?.filePath && fs.existsSync(meta2.filePath) && fs.statSync(meta2.filePath).isFile()) {
                return vscode.Uri.file(meta2.filePath);
            }
        } catch {/* ignore */}
        return undefined;
    }

    /**
     * Refresh tree view
     */
    refresh(): void {
        this.scanComments();
    }

    /**
     * Set search query
     */
    setSearchQuery(query: string): void {
        this.searchQuery = query.toLowerCase();
        this.isFiltered = this.searchQuery !== '' || this.statusFilter !== 'all';
        this._onDidChangeTreeData.fire();
    }

    /**
     * Set status filter
     */
    setStatusFilter(filter: 'all' | 'active' | 'resolved'): void {
        this.statusFilter = filter;
        this.isFiltered = this.searchQuery !== '' || this.statusFilter !== 'all';
        this._onDidChangeTreeData.fire();
    }

    /**
     * Clear all filters
     */
    clearFilters(): void {
        this.searchQuery = '';
        this.statusFilter = 'all';
        this.isFiltered = false;
        this._onDidChangeTreeData.fire();
    }

    /**
     * Get current filter status
     */
    getFilterStatus(): { searchQuery: string; statusFilter: string; isFiltered: boolean } {
        return {
            searchQuery: this.searchQuery,
            statusFilter: this.statusFilter,
            isFiltered: this.isFiltered
        };
    }

    /**
     * Toggle comment status
     */
    async toggleCommentStatus(docUuid: string, threadId: string): Promise<void> {
        try {
            // Find corresponding file info
            const fileInfo = this.commentFiles.find(f => f.docUuid === docUuid);
            if (!fileInfo) {
                vscode.window.showErrorMessage(vscode.l10n.t('Corresponding comment file not found'));
                return;
            }

            const commentFilePath = this.getIndexPathForDoc(docUuid, fileInfo);

            // Load comment file
            const result = await this.sendWorkerMessage('load-comment-file', { filePath: commentFilePath });

            if (result && result.commentData) {
                const commentData = result.commentData;
                const commentThreads = commentData.commentThreads || [];
                const thread = commentThreads.find((t: any) => t.id === threadId);

                if (thread) {
                    // Toggle status
                    thread.status = thread.status === 'resolved' ? 'active' : 'resolved';

                    // Save file
                    const commentFileUri = vscode.Uri.file(commentFilePath);
                    const updatedContent = JSON.stringify(commentData, null, 2);
                    await vscode.workspace.fs.writeFile(commentFileUri, Buffer.from(updatedContent, 'utf8'));

                    // Update local cache
                    const resolvedCount = commentThreads.filter((t: any) => t.status === 'resolved').length;
                    const fileIndex = this.commentFiles.findIndex(f => f.docUuid === docUuid);
                    if (fileIndex >= 0) {
                        this.commentFiles[fileIndex].resolvedCount = resolvedCount;
                        this.commentFiles[fileIndex].lastModified = Date.now();
                    }

                    // Refresh tree view
                    this._onDidChangeTreeData.fire();

                    vscode.window.showInformationMessage(vscode.l10n.t('Comment status updated to: {0}', thread.status === 'resolved' ? vscode.l10n.t('Resolved') : vscode.l10n.t('Active')));
                } else {
                    vscode.window.showErrorMessage(vscode.l10n.t('Specified comment thread not found'));
                }
            } else {
                vscode.window.showErrorMessage(vscode.l10n.t('Unable to load comment file'));
            }
        } catch (error) {
            console.error('[comments] Error toggling comment status:', error);
            vscode.window.showErrorMessage(`${vscode.l10n.t('Failed to toggle comment status')}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    /**
     * Get relative time display
     */
    private getTimeAgo(timestamp: number): string {
        if (!timestamp) {return vscode.l10n.t('Unknown time');}

        const now = Date.now();
        const diff = now - timestamp;
        const seconds = Math.floor(diff / 1000);
        const minutes = Math.floor(seconds / 60);
        const hours = Math.floor(minutes / 60);
        const days = Math.floor(hours / 24);

        if (days > 0) {
            return vscode.l10n.t('{0} days ago', days);
        } else if (hours > 0) {
            return vscode.l10n.t('{0} hours ago', hours);
        } else if (minutes > 0) {
            return vscode.l10n.t('{0} minutes ago', minutes);
        } else {
            return vscode.l10n.t('Just now');
        }
    }

    /**
     * Cleanup resources
     */
    /**
     * Export comment data
     */
    async exportComments(format: 'markdown' | 'json' | 'txt'): Promise<void> {
        try {
            // Get all comment data
            const allComments = await this.getAllCommentsData();

            if (allComments.length === 0) {
                vscode.window.showWarningMessage(vscode.l10n.t('No comment data found'));
                return;
            }

            // 生成导出内容
            let content: string;
            let fileExtension: string;
            let defaultFileName: string;

            switch (format) {
                case 'markdown':
                    content = this.generateMarkdownContent(allComments);
                    fileExtension = 'md';
                    defaultFileName = `${vscode.l10n.t('Comment Export')}_${new Date().toISOString().split('T')[0]}.md`;
                    break;
                case 'json':
                    content = this.generateJsonContent(allComments);
                    fileExtension = 'json';
                    defaultFileName = `${vscode.l10n.t('Comment Export')}_${new Date().toISOString().split('T')[0]}.json`;
                    break;
                case 'txt':
                    content = this.generateTextContent(allComments);
                    fileExtension = 'txt';
                    defaultFileName = `${vscode.l10n.t('Comment Export')}_${new Date().toISOString().split('T')[0]}.txt`;
                    break;
                default:
                    throw new Error(vscode.l10n.t('Unsupported export format'));
            }

            // 选择保存位置
            const saveUri = await vscode.window.showSaveDialog({
                defaultUri: vscode.Uri.file(defaultFileName),
                filters: {
                    [format.toUpperCase()]: [fileExtension]
                }
            });

            if (saveUri) {
                await vscode.workspace.fs.writeFile(saveUri, Buffer.from(content, 'utf8'));
                const action = await vscode.window.showInformationMessage(
                    vscode.l10n.t('Comments successfully exported to {0}', saveUri.fsPath),
                    vscode.l10n.t('Open File'),
                    vscode.l10n.t('Reveal in Folder')
                );

                if (action === vscode.l10n.t('Open File')) {
                    await vscode.window.showTextDocument(saveUri);
                } else if (action === vscode.l10n.t('Reveal in Folder')) {
                    await vscode.commands.executeCommand('revealFileInOS', saveUri);
                }
            }
        } catch (error) {
            vscode.window.showErrorMessage(`${vscode.l10n.t('Export failed')}: ${error}`);
        }
    }

    /**
     * Get all comment data
     */
    private async getAllCommentsData(): Promise<any[]> {
        const allComments: any[] = [];

        for (const fileInfo of this.commentFiles) {
            try {
                const comments = await loadComments(fileInfo.docUuid);
                if (comments && Array.isArray(comments)) {
                    for (const thread of comments) {
                        allComments.push({
                            fileInfo,
                            threadId: thread.id,
                            thread,
                            filePath: fileInfo.relativePath,
                            absolutePath: fileInfo.filePath
                        });
                    }
                }
            } catch (error) {
                console.warn(`[comments] Unable to load comments for file ${fileInfo.relativePath}:`, error);
            }
        }

        return allComments;
    }

    /**
     * Generate content in Markdown format
     */
    private generateMarkdownContent(comments: any[]): string {
        const now = new Date().toLocaleString();
        let content = `# ${vscode.l10n.t('Comment Export Report')}\n\n**${vscode.l10n.t('Export Time')}:** ${now}\n**${vscode.l10n.t('Total Comments')}:** ${comments.length}\n\n---\n\n`;

        // 按文件分组
        const fileGroups = new Map<string, any[]>();
        comments.forEach(comment => {
            const filePath = comment.filePath;
            if (!fileGroups.has(filePath)) {
                fileGroups.set(filePath, []);
            }
            fileGroups.get(filePath)!.push(comment);
        });

        fileGroups.forEach((fileComments, filePath) => {
            content += `## 📁 ${filePath}\n\n`;

            fileComments.forEach((comment, index) => {
                const thread = comment.thread;
                const isResolved = thread.isResolved || false;
                const statusIcon = isResolved ? '✅' : '🔴';
                const statusText = isResolved ? vscode.l10n.t('Resolved') : vscode.l10n.t('Active');

                content += `### ${statusIcon} ${vscode.l10n.t('Comment')} #${index + 1} - ${statusText}\n\n`;
                content += `**${vscode.l10n.t('Position')}:** ${vscode.l10n.t('Line')} ${thread.range?.start?.line + 1 || vscode.l10n.t('Unknown')}\n`;
                content += `**${vscode.l10n.t('Created Time')}:** ${new Date(thread.createdAt).toLocaleString()}\n`;

                if (thread.messages && thread.messages.length > 0) {
                    content += `\n**${vscode.l10n.t('Comment Content')}:**\n\n`;
                    thread.messages.forEach((message: any, msgIndex: number) => {
                        const messageTime = new Date(message.createdAt).toLocaleString();
                        content += `${msgIndex + 1}. **${messageTime}**\n`;
                        content += `   ${message.body}\n\n`;
                    });
                }

                content += `---\n\n`;
            });
        });

        return content;
    }

    /**
     * Generate content in JSON format
     */
    private generateJsonContent(comments: any[]): string {
        const exportData = {
            exportInfo: {
                timestamp: new Date().toISOString(),
                totalComments: comments.length,
                exportedBy: 'Andrea Novel Helper'
            },
            comments: comments.map(comment => ({
                file: {
                    relativePath: comment.filePath,
                    absolutePath: comment.absolutePath,
                    docUuid: comment.fileInfo.docUuid
                },
                thread: {
                    id: comment.threadId,
                    isResolved: comment.thread.isResolved || false,
                    createdAt: comment.thread.createdAt,
                    range: comment.thread.range,
                    messages: comment.thread.messages || []
                }
            }))
        };

        return JSON.stringify(exportData, null, 2);
    }

    /**
     * Generate content in plain text format
     */
    private generateTextContent(comments: any[]): string {
        const now = new Date().toLocaleString();
        let content = `${vscode.l10n.t('Comment Export Report')}\n${'='.repeat(50)}\n\n`;
        content += `${vscode.l10n.t('Export Time')}: ${now}\n`;
        content += `${vscode.l10n.t('Total Comments')}: ${comments.length}\n\n`;

        // 按文件分组
        const fileGroups = new Map<string, any[]>();
        comments.forEach(comment => {
            const filePath = comment.filePath;
            if (!fileGroups.has(filePath)) {
                fileGroups.set(filePath, []);
            }
            fileGroups.get(filePath)!.push(comment);
        });

        fileGroups.forEach((fileComments, filePath) => {
            content += `\n${vscode.l10n.t('File')}: ${filePath}\n${'-'.repeat(filePath.length + 4)}\n\n`;

            fileComments.forEach((comment, index) => {
                const thread = comment.thread;
                const isResolved = thread.isResolved || false;
                const statusText = isResolved ? `[${vscode.l10n.t('Resolved')}]` : `[${vscode.l10n.t('Active')}]`;

                content += `${vscode.l10n.t('Comment')} #${index + 1} ${statusText}\n`;
                content += `${vscode.l10n.t('Position')}: ${vscode.l10n.t('Line')} ${thread.range?.start?.line + 1 || vscode.l10n.t('Unknown')}\n`;
                content += `${vscode.l10n.t('Created Time')}: ${new Date(thread.createdAt).toLocaleString()}\n`;

                if (thread.messages && thread.messages.length > 0) {
                    content += `${vscode.l10n.t('Content')}:\n`;
                    thread.messages.forEach((message: any, msgIndex: number) => {
                        const messageTime = new Date(message.createdAt).toLocaleString();
                        content += `  ${msgIndex + 1}. [${messageTime}] ${message.body}\n`;
                    });
                }

                content += `\n`;
            });
        });

        return content;
    }



    /**
     * Get tree item
     */
    getTreeItem(element: CommentTreeItem): vscode.TreeItem {
        return element;
    }

    /**
     * Create progress bar
     */
    private createProgressBar(percentage: number): string {
        const barLength = 20;
        const filledLength = Math.round((percentage / 100) * barLength);
        const filled = '█'.repeat(filledLength);
        const empty = '░'.repeat(barLength - filledLength);
        return `[${filled}${empty}]`;
    }

    /**
     * Create mini progress bar
     */
    private createMiniProgressBar(percentage: number): string {
        const barLength = 8;
        const filledLength = Math.round((percentage / 100) * barLength);
        const filled = '█'.repeat(filledLength);
        const empty = '░'.repeat(barLength - filledLength);
        return `[${filled}${empty}]`;
    }

    /**
     * Get appropriate icon based on file name
     */
    private getFileIcon(fileName: string): string {
        const ext = path.extname(fileName).toLowerCase();
        switch (ext) {
            case '.md':
            case '.markdown':
                return 'markdown';
            case '.txt':
                return 'file-text';
            case '.json':
                return 'json';
            case '.js':
            case '.ts':
                return 'file-code';
            case '.html':
            case '.htm':
                return 'file-code';
            case '.css':
                return 'file-code';
            case '.py':
                return 'file-code';
            case '.java':
                return 'file-code';
            case '.cpp':
            case '.c':
                return 'file-code';
            case '.xml':
                return 'file-code';
            case '.yml':
            case '.yaml':
                return 'file-code';
            default:
                return 'file-text';
        }
    }

    /**
     * Get children
     */
    getChildren(element?: CommentTreeItem): Thenable<CommentTreeItem[]> {
        if (!element) {
            // Return root-level items (file list)
            return this.getFilesWithComments();
        } else if (element.contextValue === 'statistics') {
            // Return statistics details sub-items
            return this.getStatisticsDetails();
        } else if (element.contextValue === 'commentFile') {
            // Return comment threads for file (hierarchical display)
            return this.getCommentThreadsForFile(element.docUuid!);
        } else if (element.contextValue === 'commentThread') {
            // Return messages for thread
            return this.getMessagesForThread(element.docUuid!, element.commentId!);
        } else {
            // Comment messages do not have sub-items
            return Promise.resolve([]);
        }
    }

    /**
     * Get statistics details sub-items
     */
    private async getStatisticsDetails(): Promise<CommentTreeItem[]> {
        const items: CommentTreeItem[] = [];

        if (this.commentFiles.length > 0) {
            const totalComments = this.commentFiles.reduce((sum, file) => sum + file.commentCount, 0);
            const totalResolved = this.commentFiles.reduce((sum, file) => sum + file.resolvedCount, 0);
            const totalUnresolved = totalComments - totalResolved;
            const totalFiles = this.commentFiles.length;

            const detailItems = [
                {
                    label: `${vscode.l10n.t('✅ Resolved')}: ${totalResolved} ${vscode.l10n.t('items')}`,
                    icon: 'check',
                    color: 'charts.green',
                    tooltip: vscode.l10n.t('Number of resolved comments: {0}', totalResolved)
                },
                {
                    label: `🟡 ${vscode.l10n.t('Pending')}: ${totalUnresolved} ${vscode.l10n.t('items')}`,
                    icon: 'clock',
                    color: 'charts.orange',
                    tooltip: vscode.l10n.t('Number of pending comments: {0}', totalUnresolved)
                },
                {
                    label: `${vscode.l10n.t('📁 Files involved')}: ${totalFiles} ${vscode.l10n.t('files')}`,
                    icon: 'file',
                    color: 'charts.blue',
                    tooltip: vscode.l10n.t('Number of files with comments: {0}', totalFiles)
                },
                {
                    label: `📊 ${vscode.l10n.t('Total')}: ${totalComments} ${vscode.l10n.t('comments')}`,
                    icon: 'list-unordered',
                    color: 'charts.purple',
                    tooltip: vscode.l10n.t('Total number of comments: {0}', totalComments)
                }
            ];

            for (const detail of detailItems) {
                const item = new CommentTreeItem(
                    detail.label,
                    vscode.TreeItemCollapsibleState.None
                );
                item.contextValue = 'statisticsDetail';
                item.iconPath = new vscode.ThemeIcon(detail.icon, new vscode.ThemeColor(detail.color));
                item.tooltip = detail.tooltip;
                items.push(item);
            }
        }

        return items;
    }

    /**
     * Get all files with comments
     */
    private async getFilesWithComments(): Promise<CommentTreeItem[]> {
        if (this.isLoading) {
            return [new CommentTreeItem(vscode.l10n.t('Loading comments...'), vscode.TreeItemCollapsibleState.None)];
        }

        // Add statistics item
        const items: CommentTreeItem[] = [];

        if (this.commentFiles.length > 0) {
            const totalComments = this.commentFiles.reduce((sum, file) => sum + file.commentCount, 0);
            const totalResolved = this.commentFiles.reduce((sum, file) => sum + file.resolvedCount, 0);
            const totalUnresolved = totalComments - totalResolved;
            const totalFiles = this.commentFiles.length;

            // Calculate completion rate
            const completionRate = totalComments > 0 ? Math.round((totalResolved / totalComments) * 100) : 0;
            const progressBar = this.createProgressBar(completionRate);

            // Main statistics item
            const statsItem = new CommentTreeItem(
                `📊 ${vscode.l10n.t('Comment Overview')} (${completionRate}% ${vscode.l10n.t('Completed')})`,
                vscode.TreeItemCollapsibleState.Collapsed
            );
            statsItem.contextValue = 'statistics';
            statsItem.iconPath = new vscode.ThemeIcon('graph',
                completionRate >= 80 ? new vscode.ThemeColor('charts.green') :
                completionRate >= 50 ? new vscode.ThemeColor('charts.yellow') :
                new vscode.ThemeColor('charts.red')
            );

            const filterStatus = this.getFilterStatus();
            const filterInfo = filterStatus.isFiltered ?
                `\n🔍 ${vscode.l10n.t('Current Filter')}: ${filterStatus.searchQuery ? `${vscode.l10n.t('searching')} "${filterStatus.searchQuery}"` : ''}${filterStatus.statusFilter !== 'all' ? ` | ${vscode.l10n.t('Status')}: ${filterStatus.statusFilter}` : ''}` : '';

            statsItem.tooltip = `📈 ${vscode.l10n.t('Comment Statistics Overview')}\n${progressBar} ${completionRate}%\n\n📋 ${vscode.l10n.t('Details')}:\n• ${vscode.l10n.t('Total Comments')}: ${totalComments}\n• ${vscode.l10n.t('Resolved')}: ${totalResolved}\n• ${vscode.l10n.t('Pending')}: ${totalUnresolved}\n• ${vscode.l10n.t('Files Involved')}: ${totalFiles}${filterInfo}`;
            items.push(statsItem);

            // Add separator
            const separatorItem = new CommentTreeItem(
                '─'.repeat(50),
                vscode.TreeItemCollapsibleState.None
            );
            separatorItem.contextValue = 'separator';
            separatorItem.iconPath = new vscode.ThemeIcon('dash', new vscode.ThemeColor('widget.border'));
            items.push(separatorItem);
        }

        if (this.commentFiles.length === 0) {
            return [new CommentTreeItem(vscode.l10n.t('No comment files found'), vscode.TreeItemCollapsibleState.None)];
        }

        // Add file items (apply filters)
        const filteredFiles = this.applyFilters(this.commentFiles);

        for (const fileInfo of filteredFiles) {
            // Attempt lazy loading to complete path mapping (avoid empty labels)
            let resolvedPath = fileInfo.filePath;
            let resolvedRel = fileInfo.relativePath;
            const relLooksUnresolved = !resolvedRel || resolvedRel === fileInfo.docUuid || resolvedRel.trim() === '';
            const needResolve = !resolvedPath || relLooksUnresolved || (resolvedPath && !fs.existsSync(resolvedPath));
            if (needResolve) {
                try {
                    const meta = await getFileByUuidAsync(fileInfo.docUuid);
                    if (meta?.filePath && fs.existsSync(meta.filePath)) {
                        resolvedPath = meta.filePath;
                        resolvedRel = this.toRelKeyForWs(undefined, meta.filePath);
                        // Update cache to avoid re-parsing next time
                        fileInfo.filePath = resolvedPath;
                        fileInfo.relativePath = resolvedRel;
                    }
                } catch { /* ignore */ }
            }
            const unresolvedCount = fileInfo.commentCount - fileInfo.resolvedCount;
            const resolvedCount = fileInfo.resolvedCount;
            const completionRate = fileInfo.commentCount > 0 ? Math.round((resolvedCount / fileInfo.commentCount) * 100) : 0;

            // Status icon and text
            let statusIcon: string;
            let statusColor: string;
            let priorityLevel: string;

            if (completionRate === 100) {
                statusIcon = '✅';
                statusColor = 'charts.green';
                priorityLevel = vscode.l10n.t('Completed');
            } else if (completionRate >= 50) {
                statusIcon = '🟡';
                statusColor = 'charts.yellow';
                priorityLevel = vscode.l10n.t('In Progress');
            } else if (unresolvedCount > 5) {
                statusIcon = '🔴';
                statusColor = 'list.errorForeground';
                priorityLevel = vscode.l10n.t('High Priority');
            } else {
                statusIcon = '🟠';
                statusColor = 'charts.orange';
                priorityLevel = vscode.l10n.t('Active');
            }

            // File name and extension (fallback: if relative path unavailable, fall back to absolute path or docUuid)
            let fileName = resolvedRel ? path.basename(resolvedRel) : (resolvedPath ? path.basename(resolvedPath) : fileInfo.docUuid);
            let fileDir = resolvedRel ? path.dirname(resolvedRel) : '';
            const displayPath = fileDir && fileDir !== '.' ? `${fileDir}/${fileName}` : fileName;

            // Create progress bar
            const miniProgressBar = this.createMiniProgressBar(completionRate);

            const item = new CommentTreeItem(
                `${statusIcon} ${displayPath} ${miniProgressBar} ${completionRate}%`,
                vscode.TreeItemCollapsibleState.Collapsed
            );
            item.docUuid = fileInfo.docUuid;
            item.contextValue = 'commentFile';

            // Rich tooltip info
            const lastModified = new Date(fileInfo.lastModified).toLocaleString();

            const tooltipPath = resolvedRel || (resolvedPath ? this.toRelKeyForWs(undefined, resolvedPath) : vscode.l10n.t('(unresolved)'));
            item.tooltip = `📁 ${fileName}\n📂 ${tooltipPath}\n\n📊 ${vscode.l10n.t('Comment Statistics')}:\n• ${vscode.l10n.t('Total')}: ${fileInfo.commentCount} ${vscode.l10n.t('items')}\n• ${vscode.l10n.t('Resolved')}: ${resolvedCount} ${vscode.l10n.t('items')} (${completionRate}%)\n• ${vscode.l10n.t('Pending')}: ${unresolvedCount} ${vscode.l10n.t('items')}\n• ${vscode.l10n.t('Status')}: ${priorityLevel}\n\n🕒 ${vscode.l10n.t('Last Modified')}: ${lastModified}`;

            // Set icon based on status
            const iconName = this.getFileIcon(fileName);
            item.iconPath = new vscode.ThemeIcon(iconName, new vscode.ThemeColor(statusColor));

            // Add command to open file (only if resolvable to real file)
            try {
                if (resolvedPath && fs.existsSync(resolvedPath) && fs.statSync(resolvedPath).isFile()) {
                    item.command = {
                        command: 'vscode.open',
                        title: vscode.l10n.t('Open File'),
                        arguments: [vscode.Uri.file(resolvedPath)]
                    } as any;
                }
            } catch { /* ignore */ }

            items.push(item);
        }

        // If filter applied but no results, show hint
        if (this.isFiltered && filteredFiles.length === 0 && this.commentFiles.length > 0) {
            const noResultsItem = new CommentTreeItem(
                vscode.l10n.t('No matching comments found'),
                vscode.TreeItemCollapsibleState.None
            );
            noResultsItem.contextValue = 'noResults';
            noResultsItem.iconPath = new vscode.ThemeIcon('search-stop');
            noResultsItem.tooltip = vscode.l10n.t('No results match the current search criteria');
            items.push(noResultsItem);
        }

        return items.sort((a, b) => {
            // Statistics and separator items come first
            if (a.contextValue === 'statistics' || a.contextValue === 'separator') {return -1;}
            if (b.contextValue === 'statistics' || b.contextValue === 'separator') {return 1;}
            // No results hint comes last
            if (a.contextValue === 'noResults') {return 1;}
            if (b.contextValue === 'noResults') {return -1;}
            // Files sorted by name
            return a.label!.localeCompare(b.label!);
        });
    }

    /**
     * Dynamically search for all directories in workspace containing comments/data
     */
    private async findCommentDirectories(): Promise<string[]> {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders) {
            return [];
        }

        const allCommentDirs: string[] = [];

        for (const folder of workspaceFolders) {
            try {
                // Only check novel-helper/comments directory
                const novelHelperCommentsPath = path.join(folder.uri.fsPath, 'novel-helper', 'comments');
                console.log(`[comments] Checking: ${novelHelperCommentsPath}`);

                try {
                    const stat = await vscode.workspace.fs.stat(vscode.Uri.file(novelHelperCommentsPath));
                    if (stat.type === vscode.FileType.Directory) {
                        allCommentDirs.push(novelHelperCommentsPath);
                        console.log(`[comments] Found valid comments directory: ${novelHelperCommentsPath}`);
                    }
                } catch {
                    console.log(`[comments] Directory not found: ${novelHelperCommentsPath}`);
                }
            } catch (error) {
                console.error(`[comments] Error searching for comment directories:`, error);
            }
        }

        return allCommentDirs;
    }

    /**
     * Only check novel-helper/comments directory
     */
    private async searchForCommentDirs(rootUri: vscode.Uri): Promise<string[]> {
        const commentDirs: string[] = [];

        try {
            // Only check novel-helper/comments directory
            const novelHelperCommentsPath = path.join(rootUri.fsPath, 'novel-helper', 'comments');
            console.log(`[comments] Checking: ${novelHelperCommentsPath}`);

            try {
                const stat = await vscode.workspace.fs.stat(vscode.Uri.file(novelHelperCommentsPath));
                if (stat.type === vscode.FileType.Directory) {
                    commentDirs.push(novelHelperCommentsPath);
                    console.log(`[comments] Found valid comments directory: ${novelHelperCommentsPath}`);
                }
            } catch {
                console.log(`[comments] Directory not found: ${novelHelperCommentsPath}`);
            }
        } catch (error) {
            console.error(`[comments] Error searching for comment directories:`, error);
        }

        return commentDirs;
    }

    /**
     * Apply search and status filters
     */
    private applyFilters(files: CommentFileInfo[]): CommentFileInfo[] {
        if (!this.isFiltered) {
            return files;
        }

        return files.filter(file => {
            // Status filtering
            if (this.statusFilter !== 'all') {
                const hasUnresolved = file.commentCount > file.resolvedCount;
                if (this.statusFilter === 'active' && !hasUnresolved) {
                    return false;
                }
                if (this.statusFilter === 'resolved' && hasUnresolved) {
                    return false;
                }
            }

            // Text search
            if (this.searchQuery) {
                const fileName = file.relativePath.toLowerCase();
                const filePath = file.filePath.toLowerCase();
                return fileName.includes(this.searchQuery) || filePath.includes(this.searchQuery);
            }

            return true;
        });
    }

    /**
     * Check if comment thread matches search criteria
     */
    private async threadMatchesSearch(docUuid: string, threadId: string): Promise<boolean> {
        if (!this.searchQuery) {
            return true;
        }

        try {
            const fileInfo = this.commentFiles.find(f => f.docUuid === docUuid);
            if (!fileInfo) {
                return false;
            }

            const result = await this.sendWorkerMessage('load-comment-file', {
                filePath: this.getIndexPathForDoc(docUuid, fileInfo)
            });

            if (result && result.commentData) {
                const commentData = result.commentData;
                const commentThreads = commentData.commentThreads || [];
                const thread = commentThreads.find((t: any) => t.id === threadId);

                if (thread && thread.messages) {
                    // Search comment content
                    for (const message of thread.messages) {
                        const text = (message.text || '').toLowerCase();
                        const author = (message.author || '').toLowerCase();
                        if (text.includes(this.searchQuery) || author.includes(this.searchQuery)) {
                            return true;
                        }
                    }
                }
            }
        } catch (error) {
            console.error('[comments] Error checking thread search match:', error);
        }

        return false;
    }


    /**
     * Get comment threads for file (top-level display)
     */
    private async getCommentThreadsForFile(docUuid: string): Promise<CommentTreeItem[]> {
        const threads: CommentTreeItem[] = [];

        try {
            // Find corresponding file info
            const fileInfo = this.commentFiles.find(f => f.docUuid === docUuid);
            if (!fileInfo) {
                return threads;
            }

            let fileUri: vscode.Uri | undefined = undefined;
            try {
                if (fileInfo.filePath && fs.existsSync(fileInfo.filePath)) {
                    const st = fs.statSync(fileInfo.filePath);
                    if (st.isFile()) {
                        fileUri = vscode.Uri.file(fileInfo.filePath);
                    }
                }
            } catch { /* ignore */ }

            // Use worker to load comment file details
            const commentFilePath = this.getIndexPathForDoc(docUuid, fileInfo);
            const result = await this.sendWorkerMessage('load-comment-file', {
                filePath: commentFilePath
            });

            if (result && result.commentData) {
                const commentData = result.commentData;
                const commentThreads = commentData.commentThreads || [];

                for (const thread of commentThreads) {
                    if (thread.messages && Array.isArray(thread.messages)) {
                        const lineNumber = thread.range?.start?.line || 0;
                        const isResolved = thread.status === 'resolved';

                        // Apply status filter
                        if (this.statusFilter !== 'all') {
                            if (this.statusFilter === 'active' && isResolved) {
                                continue;
                            }
                            if (this.statusFilter === 'resolved' && !isResolved) {
                                continue;
                            }
                        }

                        // Apply search filter
                        if (this.searchQuery) {
                            let matchesSearch = false;
                            for (const message of thread.messages) {
                                const text = (message.text || '').toLowerCase();
                                const author = (message.author || '').toLowerCase();
                                if (text.includes(this.searchQuery) || author.includes(this.searchQuery)) {
                                    matchesSearch = true;
                                    break;
                                }
                            }
                            if (!matchesSearch) {
                                continue;
                            }
                        }

                        // Create a main entry for each comment thread
                        const statusIcon = isResolved ? '✅' : '🔄';
                        const statusText = isResolved ? vscode.l10n.t('Resolved') : vscode.l10n.t('Active');
                        const threadLabel = `${statusIcon} ${vscode.l10n.t('Line')} ${lineNumber + 1} (${thread.messages.length}${vscode.l10n.t('messages')})`;
                        const threadItem = new CommentTreeItem(
                            threadLabel,
                            vscode.TreeItemCollapsibleState.Collapsed,
                            fileUri,
                            lineNumber,
                            thread.id,
                            isResolved
                        );
                        threadItem.contextValue = 'commentThread';
                        threadItem.docUuid = docUuid;

                        // Set jump command
                        threadItem.command = {
                            command: 'andrea.commentsExplorer.openComment',
                            title: vscode.l10n.t('Jump to Comment'),
                            arguments: [threadItem]
                        };
                        // Set icon
                        threadItem.iconPath = new vscode.ThemeIcon(
                            isResolved ? 'check' : 'comment-discussion',
                            isResolved ? new vscode.ThemeColor('charts.green') : new vscode.ThemeColor('charts.blue')
                        );

                        // Set tooltip
                        const firstMessage = thread.messages[0];
                        const previewText = firstMessage?.text || vscode.l10n.t('no content');
                        threadItem.tooltip = `${vscode.l10n.t('Status')}: ${statusText}\n${previewText.substring(0, 100)}${previewText.length > 100 ? '...' : ''}`;

                        threads.push(threadItem);
                    }
                }
            }
        } catch (error) {
            console.error('[comments] Error loading comment threads for docUuid:', docUuid, error);
        }

        return threads.sort((a, b) => (a.lineNumber || 0) - (b.lineNumber || 0));
    }

    /**
     * Get message list for comment thread
     */
    private async getMessagesForThread(docUuid: string, threadId: string): Promise<CommentTreeItem[]> {
        const messages: CommentTreeItem[] = [];

        try {
            // Find corresponding file info
            const fileInfo = this.commentFiles.find(f => f.docUuid === docUuid);
            if (!fileInfo) {
                return messages;
            }

            let fileUri: vscode.Uri | undefined = undefined;
            try {
                if (fileInfo.filePath && fs.existsSync(fileInfo.filePath)) {
                    const st = fs.statSync(fileInfo.filePath);
                    if (st.isFile()) {
                        fileUri = vscode.Uri.file(fileInfo.filePath);
                    }
                }
            } catch { /* ignore */ }

            // Use worker to load comment file details
            const result = await this.sendWorkerMessage('load-comment-file', {
                filePath: this.getIndexPathForDoc(docUuid, fileInfo)
            });

            if (result && result.commentData) {
                const commentData = result.commentData;
                const commentThreads = commentData.commentThreads || [];

                // Locate specified thread
                const targetThread = commentThreads.find((t: any) => t.id === threadId);
                if (targetThread && Array.isArray(targetThread.messages)) {
                    const lineNumber = targetThread.range?.start?.line || 0;
                    const isResolved = targetThread.status === 'resolved';

                    for (let i = 0; i < targetThread.messages.length; i++) {
                        const message = targetThread.messages[i];
                        const messageText = message.text || vscode.l10n.t('no content');
                        const messageDate = new Date(message.timestamp);
                        const timeAgo = this.getTimeAgo(message.timestamp);

                        // Truncate excessively long comment text
                        const maxLength = 60;
                        const displayText = messageText.length > maxLength
                            ? messageText.substring(0, maxLength) + '...'
                            : messageText;

                        const messageLabel = `💬 ${message.author || vscode.l10n.t('Unknown user')} (${timeAgo}): ${displayText}`;

                        const messageItem = new CommentTreeItem(
                            messageLabel,
                            vscode.TreeItemCollapsibleState.None,
                            fileUri,
                            lineNumber,
                            `${threadId}-${i}`,
                            isResolved,
                            messageText
                        );
                        messageItem.contextValue = 'commentMessage';
                        messageItem.docUuid = docUuid;

                        // Set jump command
                        messageItem.command = {
                            command: 'andrea.commentsExplorer.openComment',
                            title: vscode.l10n.t('Jump to Comment'),
                            arguments: [messageItem]
                        };
                        // Set different icons based on message position
                        if (i === 0) {
                            messageItem.iconPath = new vscode.ThemeIcon('comment', new vscode.ThemeColor('charts.blue'));
                        } else {
                            messageItem.iconPath = new vscode.ThemeIcon('reply', new vscode.ThemeColor('charts.gray'));
                        }

                        // Rich tooltip info
                        const fullDate = messageDate.toLocaleString();
                        messageItem.tooltip = `👤 ${vscode.l10n.t('Author')}: ${message.author || vscode.l10n.t('Unknown user')}\n🕒 ${vscode.l10n.t('Time')}: ${fullDate} (${timeAgo})\n📝 ${vscode.l10n.t('Content')}:\n${messageText}`;

                        messages.push(messageItem);
                    }
                }
            }
        } catch (error) {
            console.error('[comments] Error loading messages for thread:', threadId, error);
        }

        return messages;
    }

    /**
     * Get all comments for file (flat display, keep compatibility)
     */
    private async getCommentsForFile(docUuid: string): Promise<CommentTreeItem[]> {
        const comments: CommentTreeItem[] = [];

        try {
            // Find corresponding file info
            const fileInfo = this.commentFiles.find(f => f.docUuid === docUuid);
            if (!fileInfo) {
                return comments;
            }

            const fileUri = vscode.Uri.file(fileInfo.filePath);

            });

            if (result && result.commentData) {
                const commentData = result.commentData;
                const commentThreads = commentData.commentThreads || [];

                for (const thread of commentThreads) {
                    if (thread.messages && Array.isArray(thread.messages)) {
                        const lineNumber = thread.range?.start?.line || 0;
                        const isResolved = thread.status === 'resolved';

                        // Apply status filtering
                        if (this.statusFilter !== 'all') {
                            if (this.statusFilter === 'active' && isResolved) {
                                continue;
                            }
                            if (this.statusFilter === 'resolved' && !isResolved) {
                                continue;
                            }
                        }

                        // Apply search filtering
                        if (this.searchQuery) {
                            let matchesSearch = false;
                            for (const message of thread.messages) {
                                const text = (message.text || '').toLowerCase();
                                const author = (message.author || '').toLowerCase();
                                if (text.includes(this.searchQuery) || author.includes(this.searchQuery)) {
                                    matchesSearch = true;
                                    break;
                                }
                            }
                            if (!matchesSearch) {
                                continue;
                            }
                        }

                        // Create a main entry for each comment thread
                        const statusIcon = isResolved ? '✅' : '🔄';
                        const statusText = isResolved ? vscode.l10n.t('Resolved') : vscode.l10n.t('Active');
                        const threadLabel = `${statusIcon} ${vscode.l10n.t('Line')} ${lineNumber + 1} (${thread.messages.length} ${vscode.l10n.t('messages')})`;
                        const threadItem = new CommentTreeItem(
                            threadLabel,
                            vscode.TreeItemCollapsibleState.Collapsed,
                            fileUri,
                            lineNumber,
                            thread.id,
                            isResolved
                        );
                        threadItem.contextValue = 'commentThread';
                        threadItem.docUuid = docUuid;

                        // Set icon
                        threadItem.iconPath = new vscode.ThemeIcon(
                            isResolved ? 'check' : 'comment',
                            isResolved ? new vscode.ThemeColor('charts.green') : new vscode.ThemeColor('charts.blue')
                        );

                        // Set tooltip
                        const firstMessage = thread.messages[0];
                        const previewText = firstMessage?.text || vscode.l10n.t('no content');
                        threadItem.tooltip = `${previewText.substring(0, 100)}${previewText.length > 100 ? '...' : ''}`;

                        comments.push(threadItem);

                        // Create child entries for each message
                        for (let i = 0; i < thread.messages.length; i++) {
                            const message = thread.messages[i];
                            const messageText = message.text || vscode.l10n.t('no content');
                            const messageDate = new Date(message.timestamp);
                            const timeAgo = this.getTimeAgo(message.timestamp);

                            // Truncate excessively long comment text
                            const maxLength = 60;
                            const displayText = messageText.length > maxLength
                                ? messageText.substring(0, maxLength) + '...'
                                : messageText;

                            const messageLabel = `💬 ${message.author || vscode.l10n.t('Unknown user')} (${timeAgo}): ${displayText}`;

                            const messageItem = new CommentTreeItem(
                                messageLabel,
                                vscode.TreeItemCollapsibleState.None,
                                fileUri,
                                lineNumber,
                                `${thread.id}-${i}`,
                                isResolved,
                                messageText
                            );
                            messageItem.contextValue = 'commentMessage';
                            messageItem.docUuid = docUuid;

                            // Set different icons based on message position
                            if (i === 0) {
                                messageItem.iconPath = new vscode.ThemeIcon('comment', new vscode.ThemeColor('charts.blue'));
                            } else {
                                messageItem.iconPath = new vscode.ThemeIcon('reply', new vscode.ThemeColor('charts.gray'));
                            }

                            // Rich tooltip info
                            const fullDate = messageDate.toLocaleString('en-US', {
                                year: 'numeric',
                                month: '2-digit',
                                day: '2-digit',
                                hour: '2-digit',
                                minute: '2-digit'
                            });
                            messageItem.tooltip = `👤 ${vscode.l10n.t('Author')}: ${message.author || vscode.l10n.t('Unknown user')}\n🕒 ${vscode.l10n.t('Time')}: ${fullDate} (${timeAgo})\n📝 ${vscode.l10n.t('Content')}:\n${messageText}`;

                            comments.push(messageItem);
                        }
                    }
                }
            }
        } catch (error) {
            console.error('[comments] Error loading comments for docUuid:', docUuid, error);
        }

        return comments.sort((a, b) => (a.lineNumber || 0) - (b.lineNumber || 0));
    }

    /**
     * Load comment file
     */
    private async loadCommentFile(commentFileUri: vscode.Uri): Promise<any> {
        try {
            const content = await vscode.workspace.fs.readFile(commentFileUri);
            const text = Buffer.from(content).toString('utf8');
            return JSON.parse(text);
        } catch (error) {
            console.warn('[comments] Failed to load comment file:', commentFileUri.fsPath, error);
            return null;
        }
    }
}

/**
 * Register comments TreeView
 */
export function registerCommentsTreeView(context: vscode.ExtensionContext) {
    const provider = new CommentsTreeDataProvider();
    const treeView = vscode.window.createTreeView('andrea.commentsExplorer', {
        treeDataProvider: provider,
        showCollapseAll: true
    });

    // Register jump command
    const openCommentCommand = vscode.commands.registerCommand(
        'andrea.commentsExplorer.openComment',
        async (item: CommentTreeItem) => {
            if (!item) {return;}
            let fileUri = item.fileUri;
            let lineNumber = item.lineNumber ?? 0;

            // If file path is missing or does not exist, try to resolve by docUuid once
            const notExists = !fileUri || !fileUri.fsPath || !fs.existsSync(fileUri.fsPath);
            let isDirectory = false;
            try { if (fileUri && fs.existsSync(fileUri.fsPath)) { isDirectory = fs.statSync(fileUri.fsPath).isDirectory(); } } catch { /* ignore */ }
            const needResolve = notExists || isDirectory;
            if (needResolve && item.docUuid) {
                try {
                    const uri = await provider.resolveDocUri(item.docUuid);
                    if (uri) {
                        fileUri = uri;
                        // Fix cache (if corresponding fileInfo can be found)
                        const fi = (provider as any).commentFiles?.find?.((f: any) => f.docUuid === item.docUuid);
                        if (fi) { fi.filePath = uri.fsPath; }
                    }
                } catch {/* ignore */}
            }

            if (fileUri && fs.existsSync(fileUri.fsPath) && (() => { try { return fs.statSync(fileUri!.fsPath).isFile(); } catch { return false; } })()) {
                try {
                    const document = await vscode.workspace.openTextDocument(fileUri);
                    const editor = await vscode.window.showTextDocument(document);
                    const position = new vscode.Position(lineNumber, 0);
                    editor.selection = new vscode.Selection(position, position);
                    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
                    vscode.commands.executeCommand('workbench.action.focusCommentsPanel');
                } catch (error) {
                    vscode.window.showErrorMessage(`${vscode.l10n.t('Unable to jump to comment')}: ${error}`);
                }
            } else {
                vscode.window.showWarningMessage(vscode.l10n.t('Failed to resolve file path for this comment (may not be tracked yet or has been moved).'));
            }
        }
    );

    // Register refresh command
    const refreshCommand = vscode.commands.registerCommand(
        'andrea.commentsExplorer.refresh',
        () => provider.refresh()
    );

    // Register toggle comment status command
    const toggleStatusCommand = vscode.commands.registerCommand('andrea.commentsExplorer.toggleStatus',
        async (item: CommentTreeItem) => {
            if (item && item.contextValue === 'commentThread' && item.docUuid && item.commentId) {
                await provider.toggleCommentStatus(item.docUuid, item.commentId);
            }
        }
    );

    // Register: Perform full document migration for "file/document items"
    const rebindFileToDocumentCommand = vscode.commands.registerCommand('andrea.commentsExplorer.rebindFileToDocument',
        async (item: CommentTreeItem) => {
            if (!item || item.contextValue !== 'commentFile' || !item.docUuid) {
                vscode.window.showWarningMessage(vscode.l10n.t('Please perform this operation on a file item with comments.'));
                return;
            }

            try {
                const picked = await vscode.window.showOpenDialog({
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    title: vscode.l10n.t('Select target document to migrate to'),
                    filters: {
                        'Text/Markdown': ['md', 'txt', 'markdown'],
                        'All Files': ['*']
                    }
                });
                if (!picked || picked.length === 0) { return; }

                const targetUri = picked[0];
                const targetDoc = await vscode.workspace.openTextDocument(targetUri);
                let newDocUuid = getDocUuidForDocument(targetDoc);

                // If not tracked, attempt to actively register to file tracking database
                if (!newDocUuid) {
                    try {
                        const tracker = getFileTracker();
                        await tracker?.handleFileCreated(targetUri.fsPath);
                        newDocUuid = getDocUuidForDocument(targetDoc);
                    } catch {/* ignore */}
                }

                if (!newDocUuid) {
                    vscode.window.showErrorMessage(vscode.l10n.t('Unable to obtain UUID for target document (has it been ignored by the file tracker?)'));
                    return;
                }

                if (newDocUuid === item.docUuid) {
                    vscode.window.showInformationMessage(vscode.l10n.t('Target is same as current document, no migration needed.'));
                    return;
                }

                const res = await rebindAllThreadsToDocument(item.docUuid, newDocUuid);
                if (res.success) {
                    vscode.window.showInformationMessage(vscode.l10n.t('Successfully migrated {0} comments from this document to the new one.', res.moved));
                    provider.refresh();
                } else {
                    vscode.window.showWarningMessage(vscode.l10n.t('Comment migration incomplete.'));
                }
            } catch (err: any) {
                vscode.window.showErrorMessage(`${vscode.l10n.t('Migration failed')}: ${err?.message || String(err)}`);
            }
        }
    );

    // Register search command
    const searchCommand = vscode.commands.registerCommand('andrea.commentsExplorer.search',
        async () => {
            const query = await vscode.window.showInputBox({
                prompt: vscode.l10n.t('Search comment content, author or file name'),
                placeHolder: vscode.l10n.t('Enter search keywords...'),
                value: provider.getFilterStatus().searchQuery
            });

            if (query !== undefined) {
                provider.setSearchQuery(query);
                if (query) {
                    vscode.window.showInformationMessage(`${vscode.l10n.t('Searching')}: "${query}"`);
                } else {
                    vscode.window.showInformationMessage(vscode.l10n.t('Search filter cleared'));
                }
            }
        }
    );

    // Register status filter command
    const filterByStatusCommand = vscode.commands.registerCommand('andrea.commentsExplorer.filterByStatus',
        async () => {
            const options = [
                { label: `$(list-unordered) ${vscode.l10n.t('Show All')}`, value: 'all' as const },
                { label: `$(circle-outline) ${vscode.l10n.t('Show Active Only')}`, value: 'active' as const },
                { label: `$(check) ${vscode.l10n.t('Show Resolved Only')}`, value: 'resolved' as const }
            ];

            const selected = await vscode.window.showQuickPick(options, {
                placeHolder: vscode.l10n.t('Select comment status to display')
            });

            if (selected) {
                provider.setStatusFilter(selected.value);
                const statusText = selected.value === 'all' ? vscode.l10n.t('All') :
                                 selected.value === 'active' ? vscode.l10n.t('Active') : vscode.l10n.t('Resolved');
                vscode.window.showInformationMessage(`${vscode.l10n.t('Filter terms')}: ${statusText} ${vscode.l10n.t('comments')}`);
            }
        }
    );

    // Register clear filter command
    const clearFilterCommand = vscode.commands.registerCommand('andrea.commentsExplorer.clearFilter',
        () => {
            provider.clearFilters();
            vscode.window.showInformationMessage(vscode.l10n.t('All filter terms cleared'));
        }
    );

    // Register export command
    const exportCommentsCommand = vscode.commands.registerCommand('andrea.commentsExplorer.exportComments',
        async () => {
            const options = [
                { label: `$(markdown) ${vscode.l10n.t('Markdown Format')}`, value: 'markdown' },
                { label: `$(json) ${vscode.l10n.t('JSON Format')}`, value: 'json' },
                { label: `$(file-text) ${vscode.l10n.t('Plain Text Format')}`, value: 'txt' }
            ];

            const selected = await vscode.window.showQuickPick(options, {
                placeHolder: vscode.l10n.t('Select export format')
            });

            if (selected) {
                await provider.exportComments(selected.value as 'markdown' | 'json' | 'txt');
            }
        }
    );

    const exportToMarkdownCommand = vscode.commands.registerCommand('andrea.commentsExplorer.exportToMarkdown',
        () => provider.exportComments('markdown')
    );

    const exportToJsonCommand = vscode.commands.registerCommand('andrea.commentsExplorer.exportToJson',
        () => provider.exportComments('json')
    );

    context.subscriptions.push(
        treeView,
        openCommentCommand,
        refreshCommand,
        toggleStatusCommand,
        rebindFileToDocumentCommand,
        searchCommand,
        filterByStatusCommand,
        clearFilterCommand,
        exportCommentsCommand,
        exportToMarkdownCommand,
        exportToJsonCommand,
        provider
    );

    return provider;
}
