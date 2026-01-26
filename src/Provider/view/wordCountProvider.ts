/* eslint-disable curly */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import fg from 'fast-glob';
import { getSupportedExtensions, mergeStats, TextStats } from '../../utils/utils';
import { countAndAnalyzeOffThread } from '../../utils/WordCount/asyncWordCounter';
import { CombinedIgnoreParser } from '../../utils/Parser/gitignoreParser';
import { isFileIgnored, IgnoreConfig } from '../../utils/ignoreUtils';
import { sortItems } from '../../utils/Order/sorter';
import { GitGuard } from '../../utils/Git/gitGuard';
import { getFileTracker } from '../../utils/tracker/fileTracker';
import * as timeStatsModule from '../../timeStats';
import { mdToPlainText } from '../../utils/md_plain';
import { getFileByPath, updateFileWritingStats, getFileUuid, registerFileChangeCallback, unregisterFileChangeCallback, FileChangeEvent } from '../../utils/tracker/globalFileTracking';
import { getCutClipboard } from '../../utils/WordCount/wordCountCutHelper';
import { WordCountOrderManager } from '../../utils/Order/wordCountOrder';

// Special files (no extension but need to be displayed)
function isSpecialVisibleFile(name: string): boolean {
    return name === '.gitignore' || name === '.wcignore';
}

// Get complete list of allowed file extensions (supported files + reference files)
function getAllowedExtensions(): string[] {
    const supportedExts = getSupportedExtensions();
    const refExts = (vscode.workspace.getConfiguration('AndreaNovelHelper')
        .get<string[]>('wordCount.referenceVisibleExtensions', []) || [])
        .map(s => (s || '').toLowerCase());
    return [...supportedExts, ...refExts];
}

// Unified ignore determination tool
function shouldIgnoreWordCountFile(fullPath: string, ignoreParser: CombinedIgnoreParser | null, config: { workspaceRoot: string, respectWcignore: boolean, respectGitignore?: boolean, includePatterns?: string[], excludePatterns?: string[], allowedLanguages?: string[] }) {
    return isFileIgnored(fullPath, {
        workspaceRoot: config.workspaceRoot,
        respectWcignore: config.respectWcignore,
        respectGitignore: config.respectGitignore,
        includePatterns: config.includePatterns,
        excludePatterns: config.excludePatterns,
        allowedLanguages: config.allowedLanguages,
        ignoreParser
    });
}

// —— Debugging Tools ——
function wcDebugEnabled(): boolean {
    try {
        return vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.debug', false) ?? false;
    } catch { return false; }
}
function wcDebug(...args: any[]) {
    if (wcDebugEnabled()) {
        try { console.warn('[WordCount][debug]', ...args); } catch { /* ignore */ }
    }
}

// Special nodes for creating new articles/folders
class NewItemNode extends vscode.TreeItem {
    constructor(public readonly baseDir: string, public readonly nodeType: 'newFile' | 'newFolder') {
        super(`+ New ${nodeType === 'newFile' ? 'Article' : 'Folder'}`, vscode.TreeItemCollapsibleState.None);

        this.resourceUri = vscode.Uri.file(baseDir);
        this.contextValue = nodeType === 'newFile' ? 'wordCountNewFile' : 'wordCountNewFolder';
        this.iconPath = new vscode.ThemeIcon(nodeType === 'newFile' ? 'file-add' : 'folder-add');
        this.description = nodeType === 'newFile' ? 'Create a new Markdown or text file' : 'Create a new folder';

        // Click to directly trigger the creation command
        this.command = {
            command: nodeType === 'newFile' ? 'AndreaNovelHelper.wordCount.createNewFile' : 'AndreaNovelHelper.wordCount.createNewFolder',
            title: nodeType === 'newFile' ? 'New Article' : 'New Folder',
            arguments: [this]
        };

        this.id = `${baseDir}/__${nodeType}__`;
    }
}

export class WordCountProvider implements vscode.TreeDataProvider<WordCountItem | NewItemNode> {
    private _onDidChange = new vscode.EventEmitter<WordCountItem | NewItemNode | undefined>();
    readonly onDidChangeTreeData = this._onDidChange.event;
    private itemsById = new Map<string, WordCountItem | NewItemNode>();

    // TreeView reference, used to update title bar description
    private treeView: vscode.TreeView<WordCountItem | NewItemNode> | undefined;

    // Caching mechanism
    private statsCache = new Map<string, { stats: TextStats; mtime: number; size?: number }>();
    // Old file value cache: when a file is modified, store the old value for UI display (only show rotating icon, keep old word count) until the new value calculation is complete
    private previousStatsCache = new Map<string, { stats: TextStats; mtime: number; size?: number }>();
    // Directory temporary aggregation cache (memory only, including timestamp; invalidated on file/directory changes, manual recalculation, or TTL expiration)
    private dirAggCache = new Map<string, { stats: TextStats; ts: number }>();
    // Directory old value cache: when an aggregation is invalidated/deleted, store the old value for UI display until the new value calculation is complete
    private previousDirAggCache = new Map<string, { stats: TextStats; ts: number }>();
    // Format cache age
    private formatCacheAge(ms: number): string {
        if (ms < 1000) return '<1s';
        if (ms < 60_000) return (ms / 1000).toFixed(ms < 5000 ? 1 : 0) + 's';
        const m = Math.floor(ms / 60000); const s = Math.floor((ms % 60000) / 1000);
        return `${m}m${s > 0 ? s + 's' : ''}`;
    }
    // Promises for in-progress directory aggregation, used for concurrent deduplication
    private inFlightDirAgg = new Map<string, Promise<TextStats>>();
    // Event-driven directory recalculation: chain signals to parent directory when subdirectories complete
    private dirRecalcQueue: string[] = [];
    private dirRecalcQueued = new Set<string>();
    private dirRecalcProcessing = false;
    private isInitializing = false;
    private pendingRefresh = false;
    private refreshThrottleTimer: NodeJS.Timeout | null = null;

    // Decoupling: calculation thread only marks dirty nodes, UI thread coordinates refreshes
    private dirtyRoots = new Set<string>();
    private pendingRefreshScheduled = false;
    private ignoreParser: CombinedIgnoreParser | null = null;

    // Support for asynchronous accurate statistics of large files
    private largeApproxPending = new Set<string>(); // Waiting for accurate statistics while still using estimated results
    private largeProcessingQueue: string[] = []; // Queue waiting for background processing
    private largeProcessingRunning = false; // Whether the processing queue is running

    // Git Guard used for cache optimization
    public gitGuard: GitGuard;
    private orderManager: WordCountOrderManager | null = null;
    // Forced recalculation list: paths that will skip persistent cache and be recalculated on access
    private forcedPaths = new Set<string>();
    // List of full file paths additionally registered for recalculation, for comparison and debugging
    public recountRegisteredFiles: string[] = [];

    // State persistence
    private expandedNodes = new Set<string>();
    private memento: vscode.Memento;
    private hasGitRepo = false;            // Whether a Git repository (.git) exists
    private cacheTrusted = false;          // Trust cache only when Git exists
    private verifying = new Set<string>(); // Files currently being verified, avoid concurrent duplication

    // Added: A set used for deduplication within the class
    private inFlightFileStats = new Set<string>();

    // Added: Show initial loading progress only once
    private initialProgressStarted = false;
    private initialProgressCompleted = false;
    // Added: Whether the calculation progress loop is running (avoid duplicate popups)
    private computeProgressLoopRunning = false;


    constructor(memento: vscode.Memento, orderManager?: WordCountOrderManager) {
        this.memento = memento;
        this.gitGuard = new GitGuard();
        this.orderManager = orderManager ?? null;

        // Restore expanded state from workspace state
        const savedState = this.memento.get<string[]>('wordCountExpandedNodes', []);
        this.expandedNodes = new Set(savedState);

        // Initialize GitGuard
        this.initializeGitGuard();

        // Register global file tracking callback
        registerFileChangeCallback('wordCount', (event: FileChangeEvent) => {
            this.handleFileChange(event);
        });

        vscode.workspace.onDidSaveTextDocument((doc) => {
            const fsPath = doc.uri.fsPath;
            const fileName = path.basename(fsPath);

            // 1) Ignore file changes: light operation + immediate refresh
            if (fileName === '.gitignore' || fileName === '.wcignore') {
                this.refreshIgnoreParser(); // Internal: initIgnoreParser + clearCache + refresh
                return;
            }

            // 2) Directly ignore untracked types
            const ext = path.extname(fileName).slice(1).toLowerCase();
            if (!isSpecialVisibleFile(fileName) && !getSupportedExtensions().includes(ext)) return;

            // 3) Move current cache to old value cache, clear current cache
            const oldCache = this.statsCache.get(fsPath);
            if (oldCache) {
                // Move old value to previousStatsCache, used to maintain word count while displaying rotating icon
                this.previousStatsCache.set(fsPath, oldCache);
            }
            this.invalidateCache(fsPath);

            const parent = path.dirname(fsPath);

            // Parent directory aggregation cache also marked as old value (triggers rotating icon)
            const parentAgg = this.dirAggCache.get(parent);
            if (parentAgg) {
                this.previousDirAggCache.set(parent, parentAgg);
                this.dirAggCache.delete(parent);
            }

            // CRITICAL: Synchronously refresh UI to display rotating icon immediately (no debounce, ensure user sees rotation)
            // Refresh the file itself
            const fileItem = this.itemsById.get(fsPath);
            if (fileItem && fileItem instanceof WordCountItem) {
                this._onDidChange.fire(fileItem);
            }
            // Refresh parent directory
            const parentItem = this.itemsById.get(parent);
            if (parentItem && parentItem instanceof WordCountItem) {
                this._onDidChange.fire(parentItem);
            }

            this.markDirDirty(parent);
            this.enqueueDirRecompute(parent);

            // 4) Background calculation: accurately calculated in worker thread by scheduleFileStat
            this.scheduleFileStat(fsPath);
        });

        vscode.workspace.onDidChangeWorkspaceFolders(() => {
            this.refreshIgnoreParser(); // Simplified: unified into this method
        });

        // Initialize ignore parser
        this.initIgnoreParser();

        // Detect Git repo and handle cache trust accordingly
        this.detectGitRepoAndMaybeRescan();

        // Delay file sort key migration (ensure globalFileTracking has time to generate UUIDs)
        setTimeout(() => {
            try { this.orderManager?.migrateAllFileKeys?.(); } catch { /* ignore */ }
        }, 1500);

        // Added: show real-time progress bar on first load (only once per session)
        setTimeout(() => { void this.maybeShowInitialProgress(); }, 300);
    }

    /**
     * Handle global file tracking events
     */
    private handleFileChange(event: FileChangeEvent): void {
        const filePath = event.filePath;
        const fileName = path.basename(filePath);

        wcDebug(`WordCount: File change detected - ${event.type}: ${filePath}`);

        // Check if it's a supported file type or reference file type
        const ext = path.extname(fileName).slice(1).toLowerCase();
        const supportedExts = getSupportedExtensions();
        const refExts = (vscode.workspace.getConfiguration('AndreaNovelHelper')
            .get<string[]>('wordCount.referenceVisibleExtensions', []) || [])
            .map(s => (s || '').toLowerCase());

        const isSupported = supportedExts.includes(ext);
        const isReference = refExts.includes(ext);
        const isSpecial = isSpecialVisibleFile(fileName);

        if (!isSpecial && !isSupported && !isReference) {
            wcDebug(`WordCount: Ignoring unsupported file type: ${ext} for ${filePath}`);
            return;
        }

        wcDebug(`WordCount: Processing ${event.type} for supported file: ${filePath}`);

        switch (event.type) {
            case 'create':
            case 'change':
                this.invalidateCache(filePath);
                const parent = path.dirname(filePath);
                this.markDirDirty(parent);
                this.enqueueDirRecompute(parent);
                this.refreshDebounced();
                // For newly created files, only schedule background stats for supported file types; not needed for reference files
                if (event.type === 'create' && isSupported) {
                    wcDebug(`WordCount: Scheduling file stats for new supported file: ${filePath}`);
                    this.scheduleFileStat(filePath);
                } else if (event.type === 'create' && isReference) {
                    wcDebug(`WordCount: Reference file created, UI refresh only: ${filePath}`);
                }
                break;
            case 'rename':
                wcDebug(`WordCount: Processing file rename: ${event.oldPath} -> ${filePath}`);
                if (event.oldPath) {
                    // Delete cache for old path
                    this.statsCache.delete(event.oldPath);
                    // Delete child file caches for old path (if it's a directory)
                    for (const key of Array.from(this.statsCache.keys())) {
                        if (key.startsWith(event.oldPath + path.sep)) {
                            this.statsCache.delete(key);
                        }
                    }
                    // Delete directory aggregation cache for old path
                    for (const key of Array.from(this.dirAggCache.keys())) {
                        if (key === event.oldPath || key.startsWith(event.oldPath + path.sep)) {
                            this.dirAggCache.delete(key);
                        }
                    }
                    // Mark old path's parent directory as dirty
                    const oldParent = path.dirname(event.oldPath);
                    this.markDirDirty(oldParent);
                    this.enqueueDirRecompute(oldParent);
                }
                // Handle new path
                this.invalidateCache(filePath);
                const newParent = path.dirname(filePath);
                this.markDirDirty(newParent);
                this.enqueueDirRecompute(newParent);
                this.refreshDebounced();
                // Schedule background stats for supported file types
                if (isSupported) {
                    wcDebug(`WordCount: Scheduling file stats for renamed supported file: ${filePath}`);
                    this.scheduleFileStat(filePath);
                } else if (isReference) {
                    wcDebug(`WordCount: Reference file renamed, UI refresh only: ${filePath}`);
                }
                break;
            case 'delete':
                wcDebug(`WordCount: Processing file deletion: ${filePath}`);
                // Delete file cache
                if (this.statsCache.delete(filePath)) {
                    const parentDir = path.dirname(filePath);
                    this.markDirDirty(parentDir);
                    this.enqueueDirRecompute(parentDir);
                    // Delete child file caches (if it's a directory)
                    for (const key of Array.from(this.statsCache.keys())) {
                        if (key.startsWith(filePath + path.sep)) {
                            this.statsCache.delete(key);
                        }
                    }
                    // Delete directory aggregation cache
                    for (const key of Array.from(this.dirAggCache.keys())) {
                        if (key === filePath || key.startsWith(filePath + path.sep)) {
                            this.dirAggCache.delete(key);
                        }
                    }
                    this.refreshDebounced();
                }
                break;
        }
    }

    private isPathForced(p: string): boolean {
        const abs = path.resolve(p);
        // Added: if in recountRegisteredFiles list, return true immediately
        if (this.recountRegisteredFiles.includes(abs)) return true;
        for (const base of this.forcedPaths) {
            if (abs === base) return true;
            if (abs.startsWith(base.endsWith(path.sep) ? base : (base + path.sep))) return true;
        }
        return false;
    }

    // Added: Non-blockingly schedule single file statistics
    private scheduleFileStat(full: string, skipMarkDirty = false) {
        if (this.inFlightFileStats.has(full)) return;
        this.inFlightFileStats.add(full);
        // Added: Try to show general calculation progress bar when there are new tasks
        this.ensureComputeProgressLoop();
        setTimeout(async () => {
            try {
                await this.getOrCalculateFileStats(full);   // Truly calculate in background
            } finally {
                this.inFlightFileStats.delete(full);

                // Calculation complete, clear old value cache
                this.previousStatsCache.delete(full);

                const parent = path.dirname(full);
                this.markDirDirty(parent);                  // Mark parent directory as dirty
                this.enqueueDirRecompute(parent);           // Trigger aggregation again (should hit cache this time)

                // Batch optimization: in batch mode, the caller handles marking dirty nodes
                if (!skipMarkDirty) {
                    this.markDirty(parent);
                }
            }
        }, 0);
    }

    /** Add large file to the accurate background statistics queue */
    private scheduleLargeAccurate(filePath: string) {
        if (this.largeProcessingQueue.includes(filePath)) return;
        this.largeProcessingQueue.push(filePath);
        // Added: try to show general calculation progress bar when there are new accurate calculation tasks for large files
        this.ensureComputeProgressLoop();
        this.runLargeProcessing();
    }

    private detectGitRepoAndMaybeRescan() {
        try {
            const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!root) return;
            this.hasGitRepo = fs.existsSync(path.join(root, '.git'));
            this.cacheTrusted = this.hasGitRepo; // Trust cache only when Git repo exists
            if (!this.hasGitRepo) {
                // No git: force full rescan immediately (even if current cache might be empty, for consistency)
                setTimeout(() => {
                    wcDebug('noGit:forceFullRescan');
                    this.forceRecountAll();
                    vscode.window.showInformationMessage(vscode.l10n.t('No Git repository detected, word count cache forcibly refreshed. Suggest running git init in the root directory for more accurate incremental statistics.'));
                }, 300);
            }
        } catch { /* ignore */ }
    }

    private async initializeGitGuard() {
        try {
            // Configure GitGuard, only handle supported file types
            await this.gitGuard.init({} as vscode.ExtensionContext, {
                baseline: 'HEAD',
                contentHashDedupe: true,
                allowedLanguageIds: ['markdown', 'plaintext'],
                ignore: (uri) => {
                    // Use existing ignore logic
                    return this.ignoreParser ? this.ignoreParser.shouldIgnore(uri.fsPath) : false;
                }
            });
        } catch (error) {
            console.warn('GitGuard initialization failed, falling back to traditional cache:', error);
        }
    }

    private initIgnoreParser() {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (workspaceRoot) {
            this.ignoreParser = new CombinedIgnoreParser(workspaceRoot);
        }
    }

    /**
     * Public method for external refresh of the ignore parser
     */
    public refreshIgnoreParser() {
        this.initIgnoreParser();
        this.clearCache();
        this.refresh();
    }

    private refreshDebounced() {
        if (this.refreshThrottleTimer) return;
        this.refreshThrottleTimer = setTimeout(() => {
            this.refreshThrottleTimer = null;
            this.refresh();
        }, 800); // Increased to 800ms debounce to avoid frequent refreshes
    }

    /**
     * Mark node as dirty (needs refresh), but do not trigger UI update immediately
     * @param rootPath Path of the root node to refresh, undefined means refresh the entire tree
     */
    private markDirty(rootPath?: string) {
        if (rootPath === undefined) {
            this.dirtyRoots.add('__ROOT__'); // Special marker representing the entire tree
        } else {
            this.dirtyRoots.add(rootPath);
        }
        this.scheduleRefresh();
    }

    /**
     * Mark a node and all its ancestor directories as dirty (used to propagate refresh upward after deep directory calculation completes)
     * @param nodePath Node path
     */
    private markDirtyWithAncestors(nodePath: string) {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) return;

        let current = path.resolve(nodePath);
        const root = path.resolve(workspaceRoot);

        // Start from the current node and mark all ancestor directories as dirty
        while (current.startsWith(root)) {
            this.dirtyRoots.add(current);
            if (current === root) break;
            const parent = path.dirname(current);
            if (parent === current) break; // Avoid infinite loops
            current = parent;
        }

        this.scheduleRefresh();
    }

    /**
     * Schedule UI refresh (debounced)
     */
    private scheduleRefresh() {
        if (this.pendingRefreshScheduled) return;
        this.pendingRefreshScheduled = true;
        setTimeout(() => {
            this.processPendingRefreshes();
        }, 50); // 50ms batch processing
    }

    /**
     * Process all nodes pending refresh
     */
    private processPendingRefreshes() {
        this.pendingRefreshScheduled = false;
        if (this.dirtyRoots.size === 0) return;

        // If entire tree refresh marker is present, refresh the entire tree directly
        if (this.dirtyRoots.has('__ROOT__')) {
            this.dirtyRoots.clear();
            this.refresh();
            return;
        }

        // Otherwise, refresh all marked nodes
        const roots = Array.from(this.dirtyRoots);
        this.dirtyRoots.clear();

        // Check if workspace root is included (workspace root does not exist in itemsById, needs special handling)
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        const hasWorkspaceRoot = workspaceRoot && roots.some(r => path.resolve(r) === path.resolve(workspaceRoot));

        if (hasWorkspaceRoot) {
            // If workspace root is marked, refresh the entire tree directly (as the root directory doesn't have a corresponding TreeItem)
            wcDebug('processPendingRefreshes:workspace-root-detected', 'refreshing-entire-tree');
            this.refresh();
            return;
        }

        for (const rootPath of roots) {
            const item = this.itemsById.get(rootPath);
            if (item && item instanceof WordCountItem) {
                this.refresh(item);
            }
        }
    }

    /**
     * Refresh tree view
     * @param element Optional, specifies the node to refresh. If not passed, refreshes the entire tree
     */
    refresh(element?: WordCountItem) {
        // If initializing large numbers of files, delay refresh
        if (this.isInitializing) {
            this.refreshDebounced();
            return;
        }
        // Incremental update: if element is passed, only refresh that node, otherwise refresh the entire tree
        this._onDidChange.fire(element);

        // Update the title bar display simultaneously when refreshing
        this.updateTreeViewTitle();
    }

    // Save expanded state to workspace
    private saveExpandedState(): void {
        this.memento.update('wordCountExpandedNodes', Array.from(this.expandedNodes));
    }

    // Handle node expansion
    onDidExpandElement(node: WordCountItem): void {
        if (node instanceof WordCountItem) {
            this.expandedNodes.add(node.id!);
            this.saveExpandedState();
        }
    }

    // Handle node folding
    onDidCollapseElement(node: WordCountItem): void {
        if (node instanceof WordCountItem) {
            this.expandedNodes.delete(node.id!);
            this.saveExpandedState();
        }
    }

    private clearCache() {
        this.statsCache.clear();
        this.itemsById.clear();
        this.dirAggCache.clear();
    }

    private invalidateCache(filePath: string) {
        // Only delete the file's own cache (directories are not cached)
        this.statsCache.delete(filePath);
    }

    /**
     * Forced recalculation: clear all caches + GitGuard hashes and refresh.
     */
    public forceRecountAll() {
        wcDebug('forceRecount:all');
        const roots = vscode.workspace.workspaceFolders?.map(f => f.uri.fsPath) || [];
        // Clear cache but keep previousDirAgg for UI placeholder
        for (const [k, v] of this.dirAggCache.entries()) this.previousDirAggCache.set(k, v);
        this.statsCache.clear();
        this.dirAggCache.clear();
        try { (this.gitGuard as any)?.reset?.(); } catch { /* ignore */ }
        roots.forEach(r => {
            const absPath = path.resolve(r);
            this.forcedPaths.add(absPath);
            // Only register file paths, exclude directories
            try {
                const dirents = fs.readdirSync(absPath, { withFileTypes: true });
                dirents.forEach(d => {
                    if (d.isFile()) {
                        const filePath = path.join(absPath, d.name);
                        this.recountRegisteredFiles.push(filePath);
                    }
                });
            } catch { }
        });
        this.refresh();
        // Reuse initial scan: trigger getChildren -> calculateStatsAsync for each root directory
        setTimeout(() => { this.refresh(); }, 0);
    }

    /**
     * Forced recalculation of specified file (or all files in directory).
     */
    public forceRecountPath(targetPath: string) {
        if (!targetPath) return;

        const abs = path.resolve(targetPath);
        wcDebug('forceRecount:path', abs);

        let st: fs.Stats | null = null;
        try { st = fs.statSync(abs); } catch { return; }

        // Register recalculation path (only add file paths, not directory paths)
        if (st && st.isFile()) {
            if (!this.recountRegisteredFiles.includes(abs)) {
                this.recountRegisteredFiles.push(abs);
            }
        }

        if (st.isDirectory()) {
            // 1) Migrate existing aggregation to previous: UI transition
            const copy = this.dirAggCache.get(abs);
            if (copy) this.previousDirAggCache.set(abs, copy);

            // 2) Delete current directory's own aggregation and in-progress aggregations (no recursive deletion of subdirectory aggregations)
            this.dirAggCache.delete(abs);
            this.inFlightDirAgg.delete(abs);

            // 3) Clear all "file-level" memory caches in the directory, so subsequent aggregations won't reuse old values
            const prefix = abs.endsWith(path.sep) ? abs : (abs + path.sep);
            for (const key of Array.from(this.statsCache.keys())) {
                if (key === abs || key.startsWith(prefix)) {
                    // Only process file paths
                    try {
                        const stat = fs.statSync(key);
                        if (stat.isFile()) {
                            if (!this.recountRegisteredFiles.includes(key)) {
                                this.recountRegisteredFiles.push(key);
                            }
                        }
                    } catch { }
                    this.statsCache.delete(key);
                }
            }
        } else {
            // Single file: clear file memory cache, and register recalculation path
            this.statsCache.delete(abs);
            if (!this.recountRegisteredFiles.includes(abs)) {
                this.recountRegisteredFiles.push(abs);
            }
        }

        // 4) Mark forced: ancestor directory forced logic will trigger background recalculation even if cache hits
        this.forcedPaths.add(abs);

        // 5) Enqueue chain aggregation; for files, also trigger one immediate forced accurate stat
        if (st.isDirectory()) {
            this.enqueueDirRecompute(abs);
        } else {
            const parent = path.dirname(abs);
            this.markDirDirty(parent);
            this.enqueueDirRecompute(parent);
            // CRITICAL: bypass all caches, immediately accurately calculate the file in background
            void this.getOrCalculateFileStats(abs, /*forceOverride*/ true).catch(() => { });
        }

        // 6) Refresh view (once immediately + once after event loop yield)
        this.refresh();
        setTimeout(() => { this.refresh(); }, 0);
        // Use debounce: combine multiple directory recalculations into single UI refresh
        // this.refreshDebounced();

    }


    /**
     * In the presence of a Git repository, perform cache verification for a newly activated file:
     *  - Read cache (memory or persistent)
     *  - Perform a fresh calculation
     *  - If total is inconsistent, consider cache of the file's directory untrustworthy -> invalidate cache for the file and its parent directories
     *  - If consistent, do not write to persistent storage (avoid pointless I/O)
     */
    public async verifyFileCache(filePath: string) {
        if (!this.cacheTrusted) return; // No Git repo, no verification; rely on forced recalculation strategy
        if (this.verifying.has(filePath)) return;
        this.verifying.add(filePath);
        try {
            const stat = await fs.promises.stat(filePath).catch(() => null);
            if (!stat || !stat.isFile()) return;
            const mtime = stat.mtimeMs;

            // Get baseline (memory cache or persistent cache)
            let baseline: TextStats | undefined;
            const mem = this.statsCache.get(filePath);
            if (mem && mem.mtime === mtime) baseline = mem.stats;
            if (!baseline) {
                const ft = getFileTracker();
                if (ft) {
                    const dm = ft.getDataManager();
                    const meta = dm.getFileByPath(filePath);
                    if (meta?.wordCountStats && meta.mtime === mtime) baseline = meta.wordCountStats;
                }
            }
            if (!baseline) return; // No comparable cache, no verification needed

            // Fresh calculation (does not trigger persistent writing)
            const fresh = await countAndAnalyzeOffThread(filePath);
            if (fresh.stats.total !== baseline.total) {
                wcDebug('verification:mismatch', filePath, 'cached', baseline.total, 'fresh', fresh.stats.total);
                this.statsCache.set(filePath, { stats: fresh.stats, mtime });

                // Only invalidate "parent directory aggregation", do not delete the file's own cache
                const parent = path.dirname(filePath);
                this.markDirDirty(parent);
                this.enqueueDirRecompute(parent);

                // Refresh parent directory (refresh entire tree if not found)
                const parentNode = this.itemsById.get(parent);
                this._onDidChange.fire((parentNode as any) || undefined);

                // Update persistence (ensure subsequent starts are correct)
                const ft = getFileTracker();
                if (ft) {
                    try {
                        const dm = ft.getDataManager();
                        await dm.addOrUpdateFile(filePath);
                        dm.updateWordCountStats(filePath, fresh.stats);
                        wcDebug('verification:persistent-fix', filePath);
                    } catch { /* ignore */ }
                }
            } else {
                wcDebug('verification:match', filePath, baseline.total);
                // If not in memory but in persistent cache, fill memory; do not write persistence
                if (!mem) this.statsCache.set(filePath, { stats: baseline, mtime });
            }
        } catch { /* ignore */ }
        finally {
            this.verifying.delete(filePath);
        }
    }

    getTreeItem(item: WordCountItem | NewItemNode): vscode.TreeItem {
        return item;
    }

    async getChildren(element?: WordCountItem | NewItemNode): Promise<(WordCountItem | NewItemNode)[]> {
        // If it's a NewItemNode, it shouldn't have children
        if (element instanceof NewItemNode) {
            return [];
        }

        const root = element
            ? element.resourceUri.fsPath
            : vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!root) return [];

        wcDebug('getChildren:enter', { root, element: element?.resourceUri.fsPath });

        const exts = getSupportedExtensions();
        // Reference file extensions: displayed but not counted
        const refExts = new Set<string>(
            (vscode.workspace.getConfiguration('AndreaNovelHelper')
                .get<string[]>('wordCount.referenceVisibleExtensions', []) || [])
                .map(s => (s || '').toLowerCase())
        );

    let dirents: fs.Dirent[] = [];
    // Collect child files in current directory for batch prefetching (files only)
    const prefetchFiles: string[] = [];
        try {
            dirents = await fs.promises.readdir(root, { withFileTypes: true });
            wcDebug('getChildren:readDir', root, 'entries', dirents.length);
        } catch (e) {
            console.error('WordCountProvider: failed to read dir', root, e);
            return [];
        }

        const items: (WordCountItem | NewItemNode)[] = [];
        let needsAsync = false;

        for (const d of dirents) {
            const full = path.join(root, d.name);
            const uri = vscode.Uri.file(full);

            // Ignore rules (unified tool) - allowed file types include reference files
            if (shouldIgnoreWordCountFile(full, this.ignoreParser, {
                workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '',
                respectWcignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectWcignore', true),
                respectGitignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectGitignore', true),
                allowedLanguages: getAllowedExtensions()
            })) { wcDebug('skip:ignored', full); continue; }

            if (d.isDirectory()) {
                const isExpanded = this.expandedNodes.has(full);
                const forced = this.forcedPaths.has(path.resolve(full));
                const cacheEntry = this.dirAggCache.get(full);
                const cacheValid = cacheEntry && !forced; // Remove TTL constraint, only recalculate when forced/invalidated
                if (cacheValid) {
                    const item = new WordCountItem(
                        uri,
                        d.name,
                        cacheEntry!.stats,
                        isExpanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
                        false
                    );
                    item.id = full;
                    this.itemsById.set(item.id, item);
                    try {
                        const ageMs = Date.now() - (cacheEntry!.ts);
                        if (item.tooltip instanceof vscode.MarkdownString) {
                            item.tooltip.appendMarkdown(`\n\nCache Age: **${this.formatCacheAge(ageMs)}**`);
                        }
                    } catch { /* ignore */ }
                    items.push(item);
                } else if (cacheEntry && !cacheValid) {
                    // Forced: switch back to placeholder displaying "Calculating..."
                    const zero: TextStats = { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 };
                    const item = new WordCountItem(
                        uri,
                        d.name,
                        zero,
                        isExpanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
                        true
                    );
                    item.id = full;
                    this.itemsById.set(item.id, item);
                    items.push(item);
                    needsAsync = true;
                } else if (this.previousDirAggCache.has(full)) {
                    // No current cache but has old value: display old value + rotating icon, do not display "Calculating..." text
                    const prev = this.previousDirAggCache.get(full)!;
                    const staleItem = new WordCountItem(
                        uri,
                        d.name,
                        prev.stats,
                        isExpanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
                        false
                    );
                    staleItem.id = full;
                    staleItem.iconPath = new vscode.ThemeIcon('loading~spin');
                    try {
                        const ageMs = Date.now() - prev.ts;
                        if (staleItem.tooltip instanceof vscode.MarkdownString) {
                            staleItem.tooltip.appendMarkdown(`\n\nOld Value Age: **${this.formatCacheAge(ageMs)}** (Recalculating...)`);
                        }
                    } catch { /* ignore */ }
                    this.itemsById.set(staleItem.id, staleItem);
                    items.push(staleItem);
                    needsAsync = true;
                } else {
                    const zero: TextStats = { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 };
                    const item = new WordCountItem(
                        uri,
                        d.name,
                        zero,
                        isExpanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
                        true
                    );
                    item.id = full;
                    this.itemsById.set(item.id, item);
                    items.push(item);
                    needsAsync = true;
                }
            } else {
                const ext = path.extname(d.name).slice(1).toLowerCase();
                const special = isSpecialVisibleFile(d.name);
                const isRef = refExts.has(ext);
                if (!special && !exts.includes(ext) && !isRef) continue;

                if (isRef && !exts.includes(ext) && !special) {
                    // Reference file: display only, not counted, do not queue in background stats
                    const zero: TextStats = { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 };
                    const item = new WordCountItem(uri, d.name, zero, vscode.TreeItemCollapsibleState.None, false);
                    item.id = full;
                    // Explicit annotation: "Reference Material (Not Counted)" can be noted in tooltip
                    try {
                        const tip = new vscode.MarkdownString(String(item.tooltip || ''));
                        tip.appendMarkdown(`\n\nReference Material: Not counted in word list`);
                        tip.isTrusted = true;
                        item.tooltip = tip;
                    } catch { /* ignore */ }
                    this.itemsById.set(item.id, item);
                    items.push(item);
                } else {
                    const cached = this.statsCache.get(full);
                    if (cached) {
                        wcDebug('use-cache:file', full, 'total', cached.stats.total);
                        const item = new WordCountItem(uri, d.name, cached.stats, vscode.TreeItemCollapsibleState.None, false);
                        item.id = full;
                        this.itemsById.set(item.id, item);
                        items.push(item);
                    } else if (this.previousStatsCache.has(full)) {
                        // File has old value: display old value + rotating icon (do not display "Calculating...", keep original word count)
                        const prev = this.previousStatsCache.get(full)!;
                        wcDebug('use-previous-cache:file', full, 'total', prev.stats.total);
                        const staleItem = new WordCountItem(uri, d.name, prev.stats, vscode.TreeItemCollapsibleState.None, false);
                        staleItem.id = full;
                        staleItem.iconPath = new vscode.ThemeIcon('loading~spin');
                        try {
                            if (staleItem.tooltip instanceof vscode.MarkdownString) {
                                staleItem.tooltip.appendMarkdown(`\n\n🔄 Recalculating...`);
                            }
                        } catch { /* ignore */ }
                        this.itemsById.set(staleItem.id, staleItem);
                        items.push(staleItem);
                        needsAsync = true;
                        prefetchFiles.push(full);
                    } else {
                        // First load, no old value: display "Calculating..."
                        wcDebug('placeholder:file', full);
                        const zero: TextStats = { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 };
                        const item = new WordCountItem(uri, d.name, zero, vscode.TreeItemCollapsibleState.None, true);
                        item.id = full;
                        this.itemsById.set(item.id, item);
                        items.push(item);
                        needsAsync = true;
                        // Collect file paths for backend batch prefetching
                        prefetchFiles.push(full);
                    }
                }
            }
        }

        // Directories first, sorted by name
        // items.sort((a, b) => {
        //     const aDir = a.collapsibleState !== vscode.TreeItemCollapsibleState.None;
        //     const bDir = b.collapsibleState !== vscode.TreeItemCollapsibleState.None;
        //     if (aDir !== bDir) return aDir ? -1 : 1;
        //     return a.label.localeCompare(b.label, 'en'); // en locale for sorting
        // });
        const wordCountItems = items.filter(item => item instanceof WordCountItem) as WordCountItem[];
        if (this.orderManager) {
            const parentFolder = element ? element.resourceUri.fsPath : (vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '');
            if (parentFolder && this.orderManager.isManual(parentFolder)) {
                wordCountItems.sort((a, b) => {
                    const aIsDir = a.collapsibleState !== vscode.TreeItemCollapsibleState.None;
                    const bIsDir = b.collapsibleState !== vscode.TreeItemCollapsibleState.None;
                    if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
                    const ia = this.orderManager!.getIndex(a.resourceUri.fsPath);
                    const ib = this.orderManager!.getIndex(b.resourceUri.fsPath);
                    if (ia !== undefined && ib !== undefined) {
                        if (ia !== ib) return ia - ib;
                    } else if (ia !== undefined) {
                        return -1; // Items with an index come first
                    } else if (ib !== undefined) {
                        return 1;
                    }
                    return a.label.localeCompare(b.label, 'en'); // en locale for sorting
                });
            } else {
                sortItems(wordCountItems);
            }
        } else {
            sortItems(wordCountItems);
        }

        // After sorting, recombine items and add "New Item" buttons at the end
        // In manual mode: prefix each item with index tag (do not change actual filename, only label display)
        if (this.orderManager) {
            const parentFolder = element ? element.resourceUri.fsPath : (vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '');
            if (parentFolder && this.orderManager.isManual(parentFolder)) {
                const showInLabel = vscode.workspace.getConfiguration().get<boolean>('AndreaNovelHelper.wordCount.order.showIndexInLabel', true);
                // Only the first item shows the index, others only in tooltip
                // Display [Index] or tooltip index for all sorted items in manual mode
                // First derive the user-visible sequence number according to the current display order (ignore items without index)
                let visibleSeq = 1;
                for (let i = 0; i < wordCountItems.length; i++) {
                    const it = wordCountItems[i];
                    const idxVal = this.orderManager.getIndex(it.resourceUri.fsPath);
                    if (idxVal === undefined) continue;
                    const tag = this.orderManager.formatIndex(idxVal);
                    if (!tag) continue;
                    const orderDisplay = visibleSeq++; // Consecutive sequence numbers
                    // tooltip: display original index (tag) and sequence number (orderDisplay)
                    const line = `Sort order: **${orderDisplay}** (Index: ${tag})`;
                    if (it.tooltip instanceof vscode.MarkdownString) {
                        it.tooltip.appendMarkdown(`\n\n${line}`);
                    } else {
                        const tip = new vscode.MarkdownString(String(it.tooltip || ''));
                        tip.appendMarkdown(`\n\n${line}`);
                        tip.isTrusted = true;
                        it.tooltip = tip;
                    }
                    if (showInLabel) {
                        if (!(it.label as string).startsWith('[')) {
                            (it as any).label = `[${orderDisplay}] ${it.label}`;
                        }
                    } else {
                        if (typeof it.description === 'string') {
                            if (!it.description.startsWith('[')) {
                                it.description = `[${orderDisplay}] ${it.description}`;
                            }
                        } else if (!it.description) {
                            it.description = `[${orderDisplay}]`;
                        }
                    }
                }
            }
        }

        const sortedItems: (WordCountItem | NewItemNode)[] = [...wordCountItems];

        // Add "New Article" and "New Folder" buttons at the end of the folder
        const newFileNode = new NewItemNode(root, 'newFile');
        const newFolderNode = new NewItemNode(root, 'newFolder');

        this.itemsById.set(newFileNode.id!, newFileNode);
        this.itemsById.set(newFolderNode.id!, newFolderNode);

        sortedItems.push(newFileNode, newFolderNode);

        // Separation of front-end and back-end: getChildren is only responsible for rendering, not triggering calculation
        // If nodes requiring calculation are found, schedule backend calculation tasks
        if (needsAsync) {
            wcDebug('getChildren:schedule-backend-compute', root, 'prefetchFiles', prefetchFiles.length);

            // Schedule backend calculation (non-blocking)
            void this.scheduleBackendCompute(root, dirents, prefetchFiles);
        }

        return sortedItems;
    }


    /**
     * Backend Calculation Scheduler: Unified management of all calculation tasks
     * Front-end triggers backend calculation via this method, which automatically refreshes UI upon completion
     */
    private async scheduleBackendCompute(root: string, dirents: fs.Dirent[], prefetchFiles: string[]): Promise<void> {
        // If initial load is still in progress, skip duplicate calculation (initial load handles all files)
        if (!this.initialProgressCompleted) {
            wcDebug('scheduleBackendCompute:skip-during-initial-load', root);
            return;
        }

        const exts = getSupportedExtensions();

        // 1. Batch prefetching (if backend supported), non-blocking
        if (prefetchFiles.length > 0) {
            try {
                await this.prefetchDirStatsBatchIfPossible(prefetchFiles);
            } catch (e) {
                wcDebug('scheduleBackendCompute:prefetch-error', e);
            }
        }

        // 2. Start backend batch calculation task
        const batchId = `${root}_${Date.now()}`;
        wcDebug('scheduleBackendCompute:start', root, 'batchId', batchId);

        try {
            await this.calculateStatsAsyncBatch(root, exts, dirents, batchId);
            wcDebug('scheduleBackendCompute:complete', root, 'batchId', batchId);

            // 3. Trigger UI refresh after calculation completes
            // Strategy: Directly refresh the current root node, VS Code will automatically call getChildren again
            // This ensures all subdirectories render latest data read from dirAggCache
            this.markDirtyWithAncestors(root);

            wcDebug('scheduleBackendCompute:refreshed', root);
        } catch (e) {
            wcDebug('scheduleBackendCompute:error', root, e);
        }
    }

    // Dynamically aggregate directory: do not write to cache; called by parent directory (supports ancestor directory force refresh)
    private async analyzeFolderDynamic(folder: string, exts: string[]): Promise<TextStats> {
        const forced = this.isPathForced(folder); // ⬅ Ancestor directory force refresh determination
        if (!forced) {
            const hit = this.dirAggCache.get(folder);
            if (hit) {
                wcDebug('dirAggCache:hit', folder);
                return hit.stats;
            }
            const inflight = this.inFlightDirAgg.get(folder);
            if (inflight) {
                wcDebug('dirAgg:reuse-inflight', folder);
                return inflight;
            }
        } else {
            wcDebug('dirAgg:forced-recompute', folder);
        }

        const work = (async () => {
            let agg: TextStats = { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 };
            try {
                const dirents = await fs.promises.readdir(folder, { withFileTypes: true });
                // Separate files and subdirectories to avoid serial blocking of deep recursion
                const subDirs: fs.Dirent[] = [];
                const files: fs.Dirent[] = [];
                for (const d of dirents) {
                    const full = path.join(folder, d.name);
                    if (shouldIgnoreWordCountFile(full, this.ignoreParser, {
                        workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '',
                        respectWcignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectWcignore', true),
                        respectGitignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectGitignore', true),
                        allowedLanguages: getAllowedExtensions()
                    })) continue;
                    if (d.isDirectory()) subDirs.push(d); else files.push(d);
                }

                // —— Process files first (concurrently in batches) ——
                const fileBatchSize = 6;
                for (let i = 0; i < files.length; i += fileBatchSize) {
                    const batch = files.slice(i, i + fileBatchSize);

                    const subResults = await Promise.all(batch.map(async d => {
                        const full = path.join(folder, d.name);
                        const ext = path.extname(d.name).slice(1).toLowerCase();
                        const special = isSpecialVisibleFile(d.name);
                        if (!special && !exts.includes(ext)) return null;

                        // 1) Memory cache: even when forced, placeholder old values are used first, but background recalculation is still dispatched
                        const mem = this.statsCache.get(full);
                        if (mem) {
                            if (forced) this.scheduleFileStat(full); // ⬅ Forced: recalculate even if cached
                            return mem.stats;
                        }

                        // 2) Persistent cache (only used when not forced; bypass if forced)
                        if (!forced) {
                            try {
                                const ft = getFileTracker();
                                const dm = ft?.getDataManager();
                                const meta = dm?.getFileByPath(full);
                                if (meta?.wordCountStats) {
                                    const st = await fs.promises.stat(full);
                                    if (st && meta.mtime === st.mtimeMs && (meta.size === undefined || meta.size === st.size)) {
                                        this.statsCache.set(full, { stats: meta.wordCountStats, mtime: meta.mtime, size: st.size });
                                        return meta.wordCountStats;
                                    }
                                }
                            } catch { /* ignore */ }
                        }

                        // 3) Forced or no cache available → Non-blocking: queue for background accurate statistics, skip in aggregation for now
                        this.scheduleFileStat(full);
                        return null;
                    }));

                    for (const st of subResults) if (st) agg = mergeStats(agg, st);
                    await new Promise(r => setTimeout(r, 0));
                }

                // —— Process subdirectories next (concurrently in batches) ——
                const dirBatchSize = 2; // Control recursion concurrency
                for (let i = 0; i < subDirs.length; i += dirBatchSize) {
                    const batch = subDirs.slice(i, i + dirBatchSize);
                    const subStats = await Promise.all(batch.map(async d => {
                        const full = path.join(folder, d.name);
                        try { return await this.analyzeFolderDynamic(full, exts); } catch { return null; }
                    }));
                    for (const st of subStats) if (st) agg = mergeStats(agg, st);
                    await new Promise(r => setTimeout(r, 0));
                }
            } catch { /* ignore */ }

            const now = Date.now();
            const hadStaleCache = this.previousDirAggCache.has(folder);
            this.dirAggCache.set(folder, { stats: agg, ts: now });
            this.previousDirAggCache.delete(folder);
            wcDebug('dirAggCache:update', folder, 'total', agg.total, 'forced', forced, 'hadStale', hadStaleCache);

            if (forced) {
                this.forcedPaths.delete(path.resolve(folder));
                wcDebug('dir:forced-clear', folder);
            }

            // FE/BE separation: backend only updates data cache (dirAggCache), does not update itemsById
            // itemsById is unified filled by getChildren() during rendering to ensure front-end is stateless
            //
            // Note: markDirty is not called actively here, but by the caller (scheduleBackendCompute)
            // overall marking all updated directories after batch calculation completion, avoiding
            // immediate UI refresh for individual directory completion, achieving true batch updates and reducing refresh frequency

            return agg;
        })();

        if (!forced) this.inFlightDirAgg.set(folder, work);
        try {
            return await work;
        } finally {
            if (!forced) this.inFlightDirAgg.delete(folder);
        }
    }

    /**
     * Batch asynchronous calculation (optimized version): wait for all files and directories calculations to finish before returning
     */
    private async calculateStatsAsyncBatch(root: string, exts: string[], dirents: fs.Dirent[], batchId: string) {
        const fileTasks: Promise<void>[] = [];
        const dirTasks: Promise<void>[] = [];

        for (const d of dirents) {
            const full = path.join(root, d.name);

            if (shouldIgnoreWordCountFile(full, this.ignoreParser, {
                workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '',
                respectWcignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectWcignore', true),
                respectGitignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectGitignore', true),
                allowedLanguages: getAllowedExtensions()
            })) { continue; }

            if (d.isDirectory()) {
                dirTasks.push(this.analyzeFolderDynamic(full, exts).then(() => {}));
            } else {
                const ext = path.extname(d.name).slice(1).toLowerCase();
                const special = isSpecialVisibleFile(d.name);
                if (special || exts.includes(ext)) {
                    // Add file calculation to wait queue
                    fileTasks.push(this.getOrCalculateFileStats(full).then(() => {}));
                }
            }
        }

        // Batch process directory tasks
        const dirBatchSize = 5;
        for (let i = 0; i < dirTasks.length; i += dirBatchSize) {
            const batch = dirTasks.slice(i, i + dirBatchSize);
            await Promise.all(batch);
            await new Promise(resolve => setImmediate(resolve));
        }

        // Batch process file tasks
        const fileBatchSize = 10;
        for (let i = 0; i < fileTasks.length; i += fileBatchSize) {
            const batch = fileTasks.slice(i, i + fileBatchSize);
            await Promise.all(batch);
            await new Promise(resolve => setImmediate(resolve));
        }

        wcDebug('calculateStatsAsyncBatch:complete', root, 'dirs', dirTasks.length, 'files', fileTasks.length);
    }

    /**
     * Asynchronously calculate all statistics (legacy version, kept for backward compatibility)
     */
    private async calculateStatsAsync(root: string, exts: string[], dirents: fs.Dirent[]) {
        const tasks: Promise<void>[] = [];

        for (const d of dirents) {
            const full = path.join(root, d.name);

            // Check if it should be ignored (unified tool)
            if (shouldIgnoreWordCountFile(full, this.ignoreParser, {
                workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '',
                respectWcignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectWcignore', true),
                respectGitignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectGitignore', true),
                allowedLanguages: getAllowedExtensions()
            })) { continue; }

            if (d.isDirectory()) {
                // analyzeFolderDynamic will automatically update cache and refresh UI internally
                tasks.push(this.analyzeFolderDynamic(full, exts).then(() => {
                    // No additional processing needed, analyzeFolderDynamic has handled updates
                }));
            } else {
                const ext = path.extname(d.name).slice(1).toLowerCase();
                const special = isSpecialVisibleFile(d.name);
                if (special || exts.includes(ext)) {
                    // tasks.push(this.getOrCalculateFileStats(full).then(() => { }));
                    if (!this.inFlightFileStats.has(full)) {
                        this.scheduleFileStat(full); // Unified deduplication channel
                    }
                }
            }
        }

        // Batch processing to avoid creating too many tasks at once
        const batchSize = 5;
        for (let i = 0; i < tasks.length; i += batchSize) {
            const batch = tasks.slice(i, i + batchSize);
            await Promise.all(batch);
            // Yield thread to avoid blocking UI
            await new Promise(resolve => setImmediate(resolve));
        }

        // Batch optimization: only mark the current directory as dirty after all tasks are completed, triggering only one UI refresh
        // Note: markDirty is not called here, handled by getChildren's then callback
    }

    /**
     * Get or calculate file statistics (with caching and Git optimization)
     */
    private async getOrCalculateFileStats(filePath: string, forceOverride = false, knownStats?: { mtime: number; size: number }): Promise<TextStats> {
        try {
            let mtime: number;
            let size: number;

            if (knownStats) {
                mtime = knownStats.mtime;
                size = knownStats.size;
            } else {
                const stat = await fs.promises.stat(filePath);
                mtime = stat.mtimeMs;
                size = stat.size;
            }

            const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
            const largeThreshold = cfg.get<number>('wordCount.largeFileThreshold', 50 * 1024) ?? 50 * 1024;
            const avgBytesPerChar = cfg.get<number>('wordCount.largeFileAvgBytesPerChar', 1.6) ?? 1.6;

            // 1. Check memory cache —— with size check
            const cached = this.statsCache.get(filePath);
            // const isForced = forceOverride || this.forcedPaths.has(path.resolve(filePath));
            const isForced = forceOverride || this.isPathForced(filePath);

            if (!isForced && cached && cached.mtime === mtime && cached.size === size && !this.largeApproxPending.has(filePath)) {
                wcDebug('cache-hit:memory:file', filePath, 'mtime', mtime, 'size', size);
                // When hitting memory cache, also mark parent directory aggregation as dirty to avoid directory/workspace totals being stuck at old values for a long time
                const parent = path.dirname(filePath);
                this.markDirDirty(parent);
                this.enqueueDirRecompute(parent);
                return cached.stats;
            }


            // 1.5 Quick estimation path for large files (if no accurate cache or cache expired)
            // If any memory cache exists (even if size/mtime mismatch), prioritize using old cache and recalculate in background, to avoid estimation overwriting existing accurate values
            if (!isForced && cached && !this.largeApproxPending.has(filePath)) {
                try { wcDebug('cache-preserve:using-existing-cache-and-schedule-background-precise', filePath, 'cachedM', cached.mtime, 'cachedS', cached.size, 'curS', size); } catch { /* ignore */ }
                // Background asynchronous accurate calculation and update cache/aggregation
                this.scheduleFileStat(filePath);
                return cached.stats;
            }

            if (!isForced && size > largeThreshold && !this.largeApproxPending.has(filePath)) {
                // Generate estimation result (total only, others 0)
                const estimatedTotal = Math.max(1, Math.floor(size / Math.max(0.1, avgBytesPerChar)));
                const est: TextStats = { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: estimatedTotal };
                // 1.5 Large file estimation
                this.statsCache.set(filePath, { stats: est, mtime, size });

                this.largeApproxPending.add(filePath);
                wcDebug('largeFile:estimated', filePath, 'size', size, 'estTotal', estimatedTotal);
                // Add to background accurate statistics queue
                this.scheduleLargeAccurate(filePath);
                return est;
            }

            // 2. Check persistent cache (from file tracking database)
            const fileTracker = getFileTracker();
            if (!isForced && fileTracker) {
                const dataManager = fileTracker.getDataManager();
                const fileMetadata = dataManager.getFileByPath(filePath);

                if (fileMetadata && fileMetadata.wordCountStats) {
                    // Optimization: reuse existing mtime/size, avoid repeated stat
                    if (fileMetadata.mtime === mtime && (fileMetadata.size === undefined || fileMetadata.size === size)) {
                        // Added: verify GitGuard after cache hit
                        let gitOk = true;
                        if (this.gitGuard) {
                            try {
                                gitOk = await this.gitGuard.shouldCountByGitOnly(vscode.Uri.file(filePath));
                            } catch (e) {
                                wcDebug('gitGuard:check:error', filePath, e);
                                gitOk = true; // Default allowed on verification exception
                            }
                        }
                        if (gitOk) {
                            wcDebug('cache-hit:persistent:file', filePath, 'mtime', mtime, 'size', size, 'gitOk', gitOk);
                            const stats = fileMetadata.wordCountStats;
                            this.statsCache.set(filePath, { stats, mtime: mtime, size: size });
                            this.markDirDirty(path.dirname(filePath));
                            this.enqueueDirRecompute(path.dirname(filePath));
                            return stats;
                        } else {
                            wcDebug('cache-gitguard:fail', filePath);
                        }
                    } else {
                        wcDebug('cache-stale:persistent:file', filePath, 'cachedM', fileMetadata.mtime, 'curM', mtime, 'cachedS', fileMetadata.size, 'curS', size);
                    }
                }
            }

            // 3. Hand over to asyncWordCounter
            // Aggressive optimization: only when knownStats is explicitly passed (e.g., startup phase), mtime/size are passed to worker to skip redundant stat
            // Conventional calls (e.g., file change) maintain double verification for safety
            const workerHint = knownStats ? { mtime, size } : undefined;
            const result: any = await countAndAnalyzeOffThread(filePath, workerHint);
            const stats: TextStats = (result && 'stats' in result) ? result.stats : result;
            const mtimeFromWorker = (typeof result?.mtime === 'number') ? result.mtime : undefined;
            const sizeFromWorker = (typeof result?.size === 'number') ? result.size : undefined;

            // 5. Update memory cache (prioritize worker's mtime/size)
            const finalMtime = mtimeFromWorker ?? mtime;
            const finalSize = sizeFromWorker ?? size;
            const prev = this.statsCache.get(filePath);
            const changed =
                !prev ||
                prev.mtime !== finalMtime ||
                prev.size !== finalSize ||
                prev.stats.total !== stats.total;

            this.statsCache.set(filePath, { stats, mtime: finalMtime, size: finalSize });

            // Only invalidate parent directory and recalculate if it actually changed
            if (changed) {
                this.markDirDirty(path.dirname(filePath));
                this.enqueueDirRecompute(path.dirname(filePath));
            }


            // 6. Persist to file tracking database (word statistics only; mtime handled by DataManager)
            if (fileTracker) {
                const dataManager = fileTracker.getDataManager();
                await dataManager.addOrUpdateFile(filePath);
                dataManager.updateWordCountStats(filePath, stats);
                wcDebug('persistent-update:file', filePath);
            }

            if (isForced) {
                this.forcedPaths.delete(path.resolve(filePath));
                // Added: remove file path from recountRegisteredFiles list after forced recalculation
                const abs = path.resolve(filePath);
                const idx = this.recountRegisteredFiles.indexOf(abs);
                if (idx !== -1) this.recountRegisteredFiles.splice(idx, 1);
            }
            return stats;

        } catch (error) {
            console.error(`Error calculating stats for ${filePath}:`, error);
            return { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 };
        }
    }

    /** Background serial processing of accurate large file statistics, avoiding blocking the main thread */
    private async runLargeProcessing() {
        if (this.largeProcessingRunning) return;
        this.largeProcessingRunning = true;
        while (this.largeProcessingQueue.length) {
            const fp = this.largeProcessingQueue.shift()!;
            if (!this.largeApproxPending.has(fp)) continue; // Already accurately calculated by another path
            try {
                wcDebug('largeFile:processing:start', fp);
                const stOnDisk = await fs.promises.stat(fp).catch(() => null);
                if (!stOnDisk || !stOnDisk.isFile()) { this.largeApproxPending.delete(fp); continue; }
                // Call asynchronous counting (may return {stats, mtime, size, hash}, or directly TextStats)
                const res: any = await countAndAnalyzeOffThread(fp);
                const textStats = (res && typeof res === 'object' && 'stats' in res) ? res.stats : res;
                const mtimeFromWorker = (typeof res?.mtime === 'number') ? res.mtime : stOnDisk.mtimeMs;
                const sizeFromWorker = (typeof res?.size === 'number') ? res.size : stOnDisk.size;
                // Write back to memory cache: include mtime + size to avoid false hits caused by mtime resolution
                this.statsCache.set(fp, { stats: textStats, mtime: mtimeFromWorker, size: sizeFromWorker });
                this.largeApproxPending.delete(fp);
                // Invalidate directory aggregation cache to trigger refresh
                this.markDirDirty(path.dirname(fp));
                this.enqueueDirRecompute(path.dirname(fp));
                wcDebug('largeFile:processing:done', fp, 'total', textStats.total);
                // Decouple: only mark node as dirty
                this.markDirty(path.dirname(fp));
            } catch (e) {
                wcDebug('largeFile:processing:error', fp, e);
                // Remove on error too, to avoid infinite loops
                this.largeApproxPending.delete(fp);
            }
            // Small delay to yield event loop, avoid long-term occupancy
            await new Promise(res => setTimeout(res, 5));
        }
        // Perform a final aggregation for root directories after queue is cleared, to ensure total consistency
        try {
            const roots = vscode.workspace.workspaceFolders?.map(f => f.uri.fsPath) || [];
            for (const r of roots) {
                this.markDirDirty(r);
                this.enqueueDirRecompute(r);
                // Decouple: only mark root directory as dirty
                this.markDirty(r);
            }
        } catch { /* ignore */ }
        this.largeProcessingRunning = false;
    }

    // Directory aggregation via dirAggCache temporary cache, no persistence
    /** Mark directory as dirty: save old aggregation value, remove current value (non-recursive) */
    private markDirDirty(dir: string) {
        if (!dir) return;
        const cur = this.dirAggCache.get(dir);
        if (cur) this.previousDirAggCache.set(dir, cur);
        this.dirAggCache.delete(dir);
    }

    /** Enqueue directory recalculation (event chain) */
    private enqueueDirRecompute(dir: string) {
        if (!dir) return;
        const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!root || !dir.startsWith(root)) return;
        if (this.dirRecalcQueued.has(dir)) return;
        this.dirRecalcQueued.add(dir);
        this.dirRecalcQueue.push(dir);
        if (!this.dirRecalcProcessing) this.processDirRecalcQueue();
    }

    /** Process directory recalculation queue: single-layer aggregation + upward diffusion */
    private async processDirRecalcQueue() {
        this.dirRecalcProcessing = true;
        const affectedDirs = new Set<string>();

        while (this.dirRecalcQueue.length) {
            const dir = this.dirRecalcQueue.shift()!;
            this.dirRecalcQueued.delete(dir);
            try {
                await this.recomputeDirAggregate(dir);
                affectedDirs.add(dir);
            } catch (e) { wcDebug('dirRecalc:error', dir, e); }
            const parent = path.dirname(dir);
            const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
            if (parent && parent !== dir && parent.startsWith(root)) this.enqueueDirRecompute(parent);
            await new Promise(r => setImmediate(r));
        }

        // Decouple: uniformly mark all affected directories as dirty after batch processing completion
        for (const dir of affectedDirs) {
            this.markDirty(dir);
        }

        this.dirRecalcProcessing = false;
    }

    /** Non-recursive directory aggregation: depends on updated aggregation values of subdirectories + latest file values (supports ancestor directory force refresh) */
    private async recomputeDirAggregate(dir: string) {
        let agg: TextStats = { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 };
        const processedFiles = new Set<string>();
        try {
            const dirents = await fs.promises.readdir(dir, { withFileTypes: true });
            const exts = getSupportedExtensions();
            const forcedDir = this.isPathForced(dir); // ⬅ Whether current directory is in forced state

            for (const d of dirents) {
                const full = path.join(dir, d.name);

                if (shouldIgnoreWordCountFile(full, this.ignoreParser, {
                    workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '',
                    respectWcignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectWcignore', true),
                    respectGitignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectGitignore', true),
                    allowedLanguages: getAllowedExtensions()
                })) continue;

                if (d.isDirectory()) {
                    const childAgg = this.dirAggCache.get(full)?.stats;
                    if (childAgg) agg = mergeStats(agg, childAgg);

                    // Directory items do not recurse here; could be triggered elsewhere via analyzeFolderDynamic if needed
                    // (Maintains "non-recursive aggregation" semantics)
                } else {
                    const ext = path.extname(d.name).slice(1).toLowerCase();
                    const special = isSpecialVisibleFile(d.name);
                    if (!special && !exts.includes(ext)) continue;

                    const forcedHere = forcedDir || this.isPathForced(full); // ⬅ Whether file is forced by ancestor directory
                    const cached = this.statsCache.get(full)?.stats;

                    if (cached) {
                        // Use old value as placeholder (avoid UI jitter), but still dispatch accurate calculation if force refresh
                        agg = mergeStats(agg, cached);
                        processedFiles.add(path.resolve(full));
                        if (forcedHere) {
                            this.scheduleFileStat(full); // ⬅ Even if cached, dispatch background recalculation
                        }
                    } else {
                        // No cache: do not block chain aggregation; schedule background calculation, which will trigger aggregation refresh again after write-back
                        this.scheduleFileStat(full);
                    }
                }
            }
        } catch (e) { wcDebug('recomputeDirAggregate:error', dir, e); }

        this.dirAggCache.set(dir, { stats: agg, ts: Date.now() });
        this.previousDirAggCache.delete(dir);

        // Clear directory forced marker after recalculation complete (avoid being considered forced state repeatedly)
        const rdir = path.resolve(dir);
        if (this.forcedPaths.has(rdir)) {
            this.forcedPaths.delete(rdir);
            wcDebug('dirAgg:forced-cleared', dir);
        }

        if (wcDebugEnabled()) {
            this.reportAggregateDiff(dir, agg, processedFiles);
        }

        wcDebug('dirAgg:update:eventChain', dir, 'total', agg.total);
    }

    private reportAggregateDiff(dir: string, agg: TextStats, processedFiles: Set<string>) {
        try {
            const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
            if (!root) return;
            const normalizedDir = path.resolve(dir);
            let realSum: TextStats = { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 };
            const missing: string[] = [];
            for (const [fp, entry] of this.statsCache.entries()) {
                const abs = path.resolve(fp);
                if (abs === normalizedDir || abs.startsWith(normalizedDir + path.sep)) {
                    realSum = mergeStats(realSum, entry.stats);
                    if (!processedFiles.has(abs) && missing.length < 10) missing.push(abs);
                }
            }
            const diff = realSum.total - agg.total;
            if (Math.abs(diff) > 1000) {
                wcDebug('dirAgg:diff-detected', {
                    dir: normalizedDir,
                    aggregateTotal: agg.total,
                    realTotal: realSum.total,
                    diff,
                    missingSamples: missing
                });
            }
        } catch { /* ignore */ }
    }


    /** Directory aggregation cache TTL (ms), configurable via AndreaNovelHelper.wordCount.dirAggTTL, default 2000, minimum 500 */
    private getDirAggTTL(): number {
        try {
            const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
            const v = cfg.get<number>('wordCount.dirAggTTL', 2000) ?? 2000;
            return Math.max(500, v);
        } catch { return 2000; }
    }

    /** Set TreeView reference (used for title bar updates) */
    public setTreeView(treeView: vscode.TreeView<WordCountItem | NewItemNode>): void {
        this.treeView = treeView;
        // Update title once on initialization
        this.updateTreeViewTitle();
    }

    /** Get the real TreeItem by path */
    public getItemById(id: string): WordCountItem | undefined {
        const item = this.itemsById.get(id);
        return item instanceof WordCountItem ? item : undefined;
    }

    public getParent(element: WordCountItem): WordCountItem | undefined {
        const parentPath = path.dirname(element.resourceUri.fsPath);
        const item = this.itemsById.get(parentPath);
        return item instanceof WordCountItem ? item : undefined;
    }

    /** Get word count statistics for a file */
    public async getFileStats(filePath: string): Promise<TextStats | null> {
        try {
            return await this.getOrCalculateFileStats(filePath);
        } catch (error) {
            console.error(`Error getting file stats for ${filePath}:`, error);
            return null;
        }
    }

    /** Get the total word count of a file */
    public async getFileWordCount(filePath: string): Promise<number> {
        const stats = await this.getFileStats(filePath);
        return stats ? stats.total : 0;
    }

    /** Get total word count statistics for the workspace root directory */
    public getWorkspaceTotalStats(): TextStats | null {
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) return null;

        // Try to read workspace root aggregation from cache
        const rootAgg = this.dirAggCache.get(workspaceRoot);
        if (rootAgg) return rootAgg.stats;

        // If workspace root doesn't have aggregation cache, manually aggregate all top-level subdirectories and files
        // This ensures the correct total can be displayed even if root aggregation is not complete
        try {
            const dirents = fs.readdirSync(workspaceRoot, { withFileTypes: true });
            let total: TextStats = { cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0, total: 0 };

            for (const d of dirents) {
                const full = path.join(workspaceRoot, d.name);

                // Check if it should be ignored
                if (shouldIgnoreWordCountFile(full, this.ignoreParser, {
                    workspaceRoot,
                    respectWcignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectWcignore', true),
                    respectGitignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectGitignore', true),
                    allowedLanguages: getAllowedExtensions()
                })) continue;

                if (d.isDirectory()) {
                    // Read aggregation cache for subdirectories
                    const dirAgg = this.dirAggCache.get(full);
                    if (dirAgg) {
                        total = mergeStats(total, dirAgg.stats);
                    }
                } else {
                    // Read statistical cache for files
                    const fileStats = this.statsCache.get(full);
                    if (fileStats) {
                        total = mergeStats(total, fileStats.stats);
                    }
                }
            }

            return total.total > 0 ? total : null;
        } catch {
            return null;
        }
    }

    /** Update TreeView title bar display */
    private updateTreeViewTitle(): void {
        if (!this.treeView) return;

        const stats = this.getWorkspaceTotalStats();
        if (stats) {
            // Format word count based on configuration (consistent with node display)
            const cfg = vscode.workspace.getConfiguration();
            const mode = cfg.get<string>('AndreaNovelHelper.wordCount.displayFormat', 'raw');
            const total = stats.total;
            let formatted: string;

            switch (mode) {
                case 'wan':
                    if (total >= 10000) {
                        formatted = (total / 10000).toFixed(3).replace(/\.0+$/, '') + vscode.l10n.t('W');
                    } else {
                        formatted = String(total);
                    }
                    break;
                case 'k':
                    if (total >= 1000) {
                        formatted = (total / 1000).toFixed(3).replace(/\.0+$/, '') + 'k';
                    } else {
                        formatted = String(total);
                    }
                    break;
                case 'qian':
                    if (total >= 1000) {
                        formatted = (total / 1000).toFixed(3).replace(/\.0+$/, '') + vscode.l10n.t('Q');
                    } else {
                        formatted = String(total);
                    }
                    break;
                case 'raw':
                default:
                    formatted = String(total);
            }

            this.treeView.description = `(${formatted})`;
        } else {
            this.treeView.description = '(Calculating...)';
        }
    }

    /** Clean up resources */
    public dispose(): void {
        // Unregister global file tracking callback
        unregisterFileChangeCallback('wordCount');

        if (this.gitGuard) {
            this.gitGuard.dispose();
        }
        // Write out startup snapshot: only save relative paths and their statistics results (relative to workspace)
        try {
            const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper.startupSnapshot');
            if (cfg.get<boolean>('enabled', true)) {
                const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                if (ws) {
                    const snapDir = path.join(ws, 'novel-helper', '.anh-fsdb', 'snapshots');
                    if (!fs.existsSync(snapDir)) fs.mkdirSync(snapDir, { recursive: true });
                    const snapPath = path.join(snapDir, 'wordcount-files.json');

                    const files: any[] = [];
                    for (const [, item] of this.itemsById) {
                        try {
                            const p = (item as any)?.resourceUri?.fsPath as string | undefined;
                            if (!p) continue;
                            if (!fs.existsSync(p)) continue;
                            const st = fs.statSync(p);
                            if (!st.isFile()) continue;

                            const rel = path.relative(ws, p).split(path.sep).join('/'); // Only relative paths can be stored
                            const cached = this.statsCache.get(p);
                            if (!cached) continue;

                            files.push({
                                rel,
                                mtime: cached.mtime,
                                size: typeof cached.size === 'number' ? cached.size : undefined,
                                stats: cached.stats
                            });
                        } catch { /* ignore */ }
                    }

                    const payload = { version: 1, files };
                    fs.writeFileSync(snapPath, JSON.stringify(payload));
                }
            } else if (cfg.get<boolean>('deleteOnDisable', true)) {
                const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
                if (ws) {
                    const snapPath = path.join(ws, 'novel-helper', '.anh-fsdb', 'snapshots', 'wordcount-files.json');
                    if (fs.existsSync(snapPath)) fs.unlinkSync(snapPath);
                }
            }
        } catch { /* ignore */ }
    }

    // Added: Collect supported files needing word count statistics (ignoring reference files and ignore rules)
    private async collectSupportedFiles(root: string): Promise<string[]> {
        const results: string[] = [];
        const stack: string[] = [root];
        const supportedExts = new Set<string>(getSupportedExtensions());
        const refExts = new Set<string>(
            (vscode.workspace.getConfiguration('AndreaNovelHelper')
                .get<string[]>('wordCount.referenceVisibleExtensions', []) || [])
                .map(s => (s || '').toLowerCase())
        );

        while (stack.length) {
            const dir = stack.pop()!;
            let dirents: fs.Dirent[] = [];
            try {
                dirents = await fs.promises.readdir(dir, { withFileTypes: true });
            } catch { continue; }

            for (const d of dirents) {
                const full = path.join(dir, d.name);

                // Unified ignore rule determination (allowed languages include support + reference extensions, but only supported extensions are kept when adding to results)
                try {
                    if (shouldIgnoreWordCountFile(full, this.ignoreParser, {
                        workspaceRoot: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '',
                        respectWcignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectWcignore', true),
                        respectGitignore: vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectGitignore', true),
                        includePatterns: undefined,
                        excludePatterns: undefined,
                        allowedLanguages: [...Array.from(supportedExts), ...Array.from(refExts)]
                    })) { continue; }
                } catch { /* ignore */ }

                if (d.isDirectory()) { stack.push(full); continue; }
                if (!d.isFile()) { continue; }

                const name = d.name;
                const special = (name === '.gitignore' || name === '.wcignore');
                if (special) { continue; }
                const ext = path.extname(name).slice(1).toLowerCase();
                // Only count "supported writing files", excluding reference files
                if (!supportedExts.has(ext)) { continue; }

                results.push(full);
            }
        }
        return results;
    }

    // Added: Progress bar for first load (real-time updates)
    private async maybeShowInitialProgress(): Promise<void> {
        if (this.initialProgressStarted) return;
        this.initialProgressStarted = true;

        const folders = vscode.workspace.workspaceFolders || [];
        if (folders.length === 0) { return; }

        try {
            await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'Loading Word Count...',
                cancellable: false
            }, async (progress) => {
                const startTime = Date.now();
                const formatElapsed = () => ((Date.now() - startTime) / 1000).toFixed(1) + 's';

                progress.report({ message: 'Scanning files... 0.0s' });

                const phaseStartScan = Date.now();

                // Use fast-glob for efficient file scanning
                const supportedExts = getSupportedExtensions();
                const refExts = (vscode.workspace.getConfiguration('AndreaNovelHelper')
                    .get<string[]>('wordCount.referenceVisibleExtensions', []) || [])
                    .map(s => (s || '').toLowerCase());
                const allAllowedExts = [...supportedExts, ...refExts];

                const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
                const respectWcignore = vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectWcignore', true);
                const respectGitignore = vscode.workspace.getConfiguration('AndreaNovelHelper').get<boolean>('wordCount.respectGitignore', true);

                // Build glob patterns: scan supported file types + reference file types
                const patterns = allAllowedExts.map(ext => `**/*.${ext}`);

                // Build ignore patterns: directories and files to ignore consistently
                const ignorePatterns = [
                    '**/node_modules/**',
                    '**/.git/**',
                    '**/.svn/**',
                    '**/.hg/**',
                    '**/.DS_Store/**',
                    '**/.idea/**',
                    '**/.vscode-test/**',
                    '**/novel-helper/.anh-fsdb/**',
                    '**/novel-helper/file-tracking.json',
                    '**/novel-helper/wordcount-order.json',
                    '**/.gitignore',
                    '**/.wcignore'
                ];

                // Read .gitignore content and convert to glob patterns
                if (respectGitignore) {
                    try {
                        const gitignorePath = path.join(workspaceRoot, '.gitignore');
                        if (fs.existsSync(gitignorePath)) {
                            const content = fs.readFileSync(gitignorePath, 'utf-8');
                            const lines = content.split('\n')
                                .map(line => line.trim())
                                .filter(line => line && !line.startsWith('#') && !line.startsWith('!'));
                            for (const line of lines) {
                                // Convert gitignore format to glob format
                                let pattern = line;
                                // Handle trailing slash (representing directory)
                                if (pattern.endsWith('/')) {
                                    pattern = pattern.slice(0, -1) + '/**';
                                }
                                // Handle leading slash (relative to root)
                                if (pattern.startsWith('/')) {
                                    ignorePatterns.push(pattern.slice(1));
                                } else if (!pattern.includes('/')) {
                                    // No slash: match at any level
                                    ignorePatterns.push(`**/${pattern}`);
                                    ignorePatterns.push(`**/${pattern}/**`);
                                } else {
                                    // Has slash: relative path
                                    ignorePatterns.push(pattern);
                                    // If not a wildcard, also add directory match
                                    if (!pattern.includes('*') && !pattern.endsWith('/**')) {
                                        ignorePatterns.push(`${pattern}/**`);
                                    }
                                }
                            }
                        }
                    } catch { /* ignore */ }
                }

                // Read .wcignore content and convert to glob patterns
                if (respectWcignore) {
                    try {
                        const wcignorePath = path.join(workspaceRoot, '.wcignore');
                        if (fs.existsSync(wcignorePath)) {
                            const content = fs.readFileSync(wcignorePath, 'utf-8');
                            const lines = content.split('\n')
                                .map(line => line.trim())
                                .filter(line => line && !line.startsWith('#') && !line.startsWith('!'));
                            for (const line of lines) {
                                let pattern = line;
                                if (pattern.endsWith('/')) {
                                    pattern = pattern.slice(0, -1) + '/**';
                                }
                                if (pattern.startsWith('/')) {
                                    ignorePatterns.push(pattern.slice(1));
                                } else if (!pattern.includes('/')) {
                                    ignorePatterns.push(`**/${pattern}`);
                                    ignorePatterns.push(`**/${pattern}/**`);
                                } else {
                                    ignorePatterns.push(pattern);
                                    if (!pattern.includes('*') && !pattern.endsWith('/**')) {
                                        ignorePatterns.push(`${pattern}/**`);
                                    }
                                }
                            }
                        }
                    } catch { /* ignore */ }
                }

                // Use fast-glob for rapid scanning (single IO, underlying C++ optimization)
                let allFiles = await fg(patterns, {
                    cwd: workspaceRoot,
                    absolute: true,
                    ignore: ignorePatterns,
                    onlyFiles: true,
                    followSymbolicLinks: false,
                    suppressErrors: true
                });

                // Harmonize path format: Convert all to resolved absolute paths to avoid inconsistency from different sources
                allFiles = allFiles.map(f => path.resolve(f));

                const scanElapsed = Date.now() - phaseStartScan;
                console.log('[WordCount][startup] phase:scan', { files: allFiles.length, elapsedMs: scanElapsed });

                // Filter: Only keep supported file types (exclude reference files)
                const supportedExtsSet = new Set(supportedExts);
                allFiles = allFiles.filter(file => {
                    const ext = path.extname(file).slice(1).toLowerCase();
                    return supportedExtsSet.has(ext);
                });

                progress.report({ message: `Scan complete, found ${allFiles.length} files ${formatElapsed()}` });

                const total = allFiles.length;
                if (total === 0) {
                    progress.report({ message: `No files to count ${formatElapsed()}` });
                    return;
                }
 Riverside:

                // Prioritize loading file list from snapshot (avoid full database scan)
                const snapshotCfg = vscode.workspace.getConfiguration('AndreaNovelHelper.startupSnapshot');
                let snapshotFiles: string[] = [];
                let snapshotRestoredCount = 0; // count items restored directly from snapshot to statsCache
                if (snapshotCfg.get<boolean>('enabled', true)) {
                    const phaseStartSnapshot = Date.now();
                    try {
                        const snapPath = path.join(workspaceRoot, 'novel-helper', '.anh-fsdb', 'snapshots', 'wordcount-files.json');
                        if (fs.existsSync(snapPath)) {
                            const content = fs.readFileSync(snapPath, 'utf-8');
                            const data = JSON.parse(content);

                            // Compatibility with old format: files is a string array
                            if (Array.isArray(data?.files) && (data.files.length === 0 || typeof data.files[0] === 'string')) {
                                snapshotFiles = (data.files || []).map((rel: string) =>
                                    path.join(workspaceRoot, rel.split('/').join(path.sep))
                                );
                                wcDebug('snapshot:loaded:legacy', snapshotFiles.length, 'files');
                            } else if (Array.isArray(data?.files)) {
                                // New format: includes relative paths and statistics info
                                const records = data.files as Array<{ rel?: string; mtime?: number; size?: number; stats?: TextStats }>;
                                for (const rec of records) {
                                    const rel = (rec.rel ?? '').toString();
                                    if (!rel) continue;
                                    const abs = path.resolve(path.join(workspaceRoot, rel.split('/').join(path.sep)));
                                    if (!allFiles.includes(abs)) continue; // Only restore files that still exist
                                    if (!rec.stats) continue;

                                    this.statsCache.set(abs, {
                                        stats: rec.stats,
                                        mtime: typeof rec.mtime === 'number' ? rec.mtime : 0,
                                        size: typeof rec.size === 'number' ? rec.size : undefined
                                    });
                                    snapshotFiles.push(abs);
                                    snapshotRestoredCount++;

                                    // Mark directory aggregation as dirty when restoring from snapshot too, ensuring parent directories/totals refresh correctly later
                                    const parent = path.dirname(abs);
                                    this.markDirDirty(parent);
                                    this.enqueueDirRecompute(parent);
                                }
                                console.log('[WordCount][startup] snapshot rich loaded:', {
                                    files: snapshotFiles.length,
                                    restored: snapshotRestoredCount
                                });
                            }
                        }
                    } catch (e) {
                        wcDebug('snapshot:load:error', e);
                    }

                    console.log('[WordCount][startup] phase:snapshot', {
                        elapsedMs: Date.now() - phaseStartSnapshot,
                        snapshotEnabled: snapshotCfg.get<boolean>('enabled', true),
                        snapshotRestored: snapshotRestoredCount
                    });
                }

                // Batch prefetch cache: Prioritize using snapshot file list, fallback to full scan
                const filesToPrefetch = snapshotFiles.length > 0
                    ? snapshotFiles.filter(f => allFiles.includes(path.resolve(f)))  // Only prefetch snapshot files that still exist
                    : allFiles;

                progress.report({ message: `Prefetching cache (${filesToPrefetch.length}/${allFiles.length})... ${formatElapsed()}` });
                const phaseStartPrefetch = Date.now();
                const prefetchLoaded = await this.prefetchDirStatsBatchIfPossible(filesToPrefetch);
                console.log('[WordCount][startup] phase:prefetch', {
                    loaded: prefetchLoaded,
                    candidateFiles: filesToPrefetch.length,
                    elapsedMs: Date.now() - phaseStartPrefetch
                });

                // Option 3: Intelligently skip cached files, only perform foreground calculation for files with "complete cache miss"
                // Case where cache exists but mtime/size mismatched: Use old value in foreground directly, and queue for background accurate statistics
                const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
                const skipStatCheck = cfg.get<boolean>('wordCount.skipStartupStatCheck', false) ?? false;
                const parallelStatCheck = cfg.get<boolean>('wordCount.parallelStatCheck', false) ?? false;

                progress.report({ message: `Checking cache... ${formatElapsed()}${skipStatCheck ? ' (stat check skipped)' : parallelStatCheck ? ' (parallel check)' : ''}` });
                const phaseStartCacheCheck = Date.now();
                const filesToCalculate: string[] = [];
                let staleCached = 0;
                let pureMissCount = 0;
                let statOkCount = 0;
                let statFailCount = 0;
                let statStaleCount = 0;
                const statStart = Date.now();

                if (skipStatCheck) {
                    // Danger mode: Trust cache completely, only distinguish between "cached" and "no cache"
                    for (const file of allFiles) {
                        const cached = this.statsCache.get(file);
                        if (!cached) {
                            pureMissCount++;
                            filesToCalculate.push(file);
                        }
                    }
                } else if (parallelStatCheck) {
                    // Parallel batch stat mode: process all files needing stat in one parallel pass
                    const cachedFiles: Array<{ file: string; cached: { stats: TextStats; mtime: number; size?: number } }> = [];
                    for (const file of allFiles) {
                        const cached = this.statsCache.get(file);
                        if (!cached) {
                            pureMissCount++;
                            filesToCalculate.push(file);
                        } else {
                            cachedFiles.push({ file, cached });
                        }
                    }

                    // Execute all fs.stat in parallel
                    const statResults = await Promise.allSettled(
                        cachedFiles.map(({ file }) => fs.promises.stat(file))
                    );

                    for (let i = 0; i < cachedFiles.length; i++) {
                        const { file, cached } = cachedFiles[i];
                        const result = statResults[i];

                        if (result.status === 'fulfilled') {
                            statOkCount++;
                            const stat = result.value;
                            if (cached.mtime !== stat.mtimeMs || cached.size !== stat.size) {
                                staleCached++;
                                statStaleCount++;
                                // Recalculate accurately in background, do not block this cold start
                                this.scheduleFileStat(file, true);
                            }
                        } else {
                            // Keep existing cache on stat failure, recalculate normally later
                            statFailCount++;
                            filesToCalculate.push(file);
                        }
                    }
                } else {
                    // Serial individual stat mode (original logic)
                    for (const file of allFiles) {
                        const cached = this.statsCache.get(file);
                        if (!cached) {
                            pureMissCount++;
                            filesToCalculate.push(file);
                            continue;
                        }

                        // Relax verification: if cache exists, consider it a hit; let background handle expiration
                        try {
                            const stat = await fs.promises.stat(file);
                            statOkCount++;
                            if (cached.mtime !== stat.mtimeMs || cached.size !== stat.size) {
                                staleCached++;
                                statStaleCount++;
                                // Recalculate accurately in background, do not block this cold start
                                this.scheduleFileStat(file, true);
                            }
                        } catch {
                            // Keep existing cache on stat failure, recalculate normally later
                            statFailCount++;
                            filesToCalculate.push(file);
                        }
                    }
                }

                const needCalculate = filesToCalculate.length;
                const cachedCount = total - needCalculate;
                const cacheCheckElapsed = Date.now() - phaseStartCacheCheck;
                const statElapsed = Date.now() - statStart;
                console.log('[WordCount][startup] phase:cache-check', {
                    total,
                    pureMissCount,
                    cachedCount,
                    staleCached,
                    statOkCount,
                    statFailCount,
                    statStaleCount,
                    cacheCheckElapsedMs: cacheCheckElapsed,
                    statElapsedMs: statElapsed,
                    skipStatCheck,
                    parallelStatCheck
                });
                console.log('[WordCount][startup] summary:', {
                    total,
                    snapshotRestored: snapshotRestoredCount,
                    cachedAfterPrefetch: cachedCount,
                    needRecalculate: needCalculate,
                    staleCached,
                    cacheCheckElapsedMs: cacheCheckElapsed,
                    skipStatCheck,
                    parallelStatCheck
                });

                if (needCalculate === 0) {
                    progress.report({ message: `Loaded ${cachedCount} files from cache ${formatElapsed()}` });
                    // Trigger UI refresh to display cached data in TreeView
                    this.refresh();
                    return;
                }

                progress.report({ message: `Cache hits ${cachedCount}/${total}, processing remaining ${needCalculate}... ${formatElapsed()}` });
                const phaseStartCompute = Date.now();

                // Uniformly process all files needing recalculation in small batches:
                //  - For files with existing persistent cache, getOrCalculateFileStats will try memory/persistent cache first
                //  - For files with no cache at all, it will background to true asynchronous counting
                let done = 0;
                const step = Math.max(0.05, 100 / Math.max(needCalculate, 1));

                const computeBatchSize = 20; // Control batch size to avoid blocking
                for (let i = 0; i < filesToCalculate.length; i += computeBatchSize) {
                    const batch = filesToCalculate.slice(i, i + computeBatchSize);
                    await Promise.all(batch.map(async file => {
                        try {
                            // Aggressive optimization at startup phase: stat here and pass to getOrCalculateFileStats to enable workerHint
                            const st = await fs.promises.stat(file);
                            return this.getOrCalculateFileStats(file, false, { mtime: st.mtimeMs, size: st.size })
                                .catch(() => ({ total: 0, cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0 } as TextStats));
                        } catch {
                            return this.getOrCalculateFileStats(file)
                                .catch(() => ({ total: 0, cjkChars: 0, asciiChars: 0, words: 0, nonWSChars: 0, nonWSNoPunct: 0 } as TextStats));
                        }
                    }));

                    done += batch.length;
                    progress.report({
                        increment: step * batch.length,
                        message: `Calculating ${done}/${needCalculate} ${formatElapsed()}`
                    });

                    // Yield thread between batches
                    await new Promise(r => setImmediate(r));
                }

                progress.report({ message: `Word count ready (${total} files) ${formatElapsed()}` });
                const computeElapsed = Date.now() - phaseStartCompute;
                console.log('[WordCount][startup] phase:compute', {
                    needCalculate,
                    elapsedMs: computeElapsed
                });
                console.log('[WordCount][startup] done:', {
                    elapsedMs: Date.now() - startTime,
                    elapsedHuman: formatElapsed(),
                    totalFiles: total,
                    snapshotEnabled: snapshotCfg.get<boolean>('enabled', true),
                    snapshotRestored: snapshotRestoredCount,
                    coldStart: !snapshotCfg.get<boolean>('enabled', true) || snapshotRestoredCount === 0,
                    computeElapsedMs: computeElapsed
                });

                // Mark initial load complete, allowing subsequent getChildren to trigger calculation
                this.initialProgressCompleted = true;
                wcDebug('maybeShowInitialProgress:completed', total, 'files');

                // Backend calculation: Trigger aggregation calculation for all root directories (asynchronous, non-blocking)
                const phaseStartDirAgg = Date.now();
                progress.report({ message: `Calculating directory stats... ${formatElapsed()}` });
                const exts = getSupportedExtensions();
                for (const folder of folders) {
                    const root = folder.uri.fsPath;
                    try {
                        const dirents = await fs.promises.readdir(root, { withFileTypes: true });
                        void this.scheduleBackendCompute(root, dirents, []);
                    } catch (e) {
                        wcDebug('maybeShowInitialProgress:compute-dir-error', root, e);
                    }
                }
                console.log('[WordCount][startup] phase:dir-aggregate-started', {
                    roots: folders.length,
                    elapsedMs: Date.now() - phaseStartDirAgg
                });

                // Trigger global refresh to make TreeView display loaded data
                this.refresh();
            });
        } catch (error) {
            // Ignore progress errors, avoid affecting usability
            wcDebug('maybeShowInitialProgress:error', error);
            // Mark as complete even if an error occurs, avoid permanent blocking
            this.initialProgressCompleted = true;
        }
    }

    // Added: Ensure a real-time progress bar is displayed when there are calculation tasks (general, not limited to first load)
    private ensureComputeProgressLoop() {
        if (this.computeProgressLoopRunning) return;
        // If there are currently no tasks, no need to pop up
        if (this.inFlightFileStats.size === 0 && this.largeProcessingQueue.length === 0 && !this.largeProcessingRunning) {
            return;
        }
        this.computeProgressLoopRunning = true;
        void vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Calculating word count...',
            cancellable: false
        }, async (progress) => {
            try {
                let tick = 0;
                while (this.inFlightFileStats.size > 0 || this.largeProcessingQueue.length > 0 || this.largeProcessingRunning) {
                    const remain = this.inFlightFileStats.size + this.largeProcessingQueue.length + (this.largeProcessingRunning ? 0 : 0);
                    // Slight increment to move progress bar (no fixed total, visual feedback only)
                    progress.report({ increment: (tick % 5 === 0) ? 1 : 0, message: `Remaining ${remain} files...` });
                    tick++;
                    await new Promise(r => setTimeout(r, 250));
                }
            } finally {
                this.computeProgressLoopRunning = false;
            }
        });
    }

    // Added: Batch prefetch cache of files needing statistics in current directory (if backend supports batching), returns number of entries successfully written to cache
    private async prefetchDirStatsBatchIfPossible(files: string[]): Promise<number> {
        if (!files || files.length === 0) { return 0; }
        const ft = getFileTracker();
        if (!ft) { return 0; }
        try {
            const dm: any = ft.getDataManager();
            if (typeof dm.getWordCountStatsBatchByPaths === 'function') {
                const map: Map<string, { stats: TextStats; mtime?: number; size?: number }> = await dm.getWordCountStatsBatchByPaths(files);

                // Batch get file statistics (avoid individual calls)
                const statsPromises = files.map(f =>
                    fs.promises.stat(f).catch(() => null)
                );
                const fileStats = await Promise.all(statsPromises);
                const fileStatsMap = new Map<string, fs.Stats>();
                for (let i = 0; i < files.length; i++) {
                    if (fileStats[i]) {
                        fileStatsMap.set(files[i], fileStats[i]!);
                    }
                }

                // Write to memory cache, reducing subsequent individual reads/calculations
                let changedCount = 0;
                for (const [abs, rec] of map.entries()) {
                    if (rec?.stats) {
                        const st = fileStatsMap.get(abs);
                        const mtime = rec.mtime ?? st?.mtimeMs;
                        const size = rec.size ?? st?.size;
                        if (mtime !== undefined && size !== undefined) {
                            this.statsCache.set(abs, { stats: rec.stats, mtime, size });
                        } else {
                            this.statsCache.set(abs, { stats: rec.stats, mtime: mtime ?? Date.now(), size });
                        }
                        changedCount++;
                    }
                }

                wcDebug('prefetch:cache-loaded', map.size, 'entries', 'written', changedCount);
                return changedCount;
            }
        } catch (e) {
            wcDebug('prefetch:error', e);
        }
        return 0;
    }
}

export class WordCountItem extends vscode.TreeItem {
    constructor(
        public readonly resourceUri: vscode.Uri,
        public readonly label: string,
        private readonly stats: TextStats,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState,
        private readonly isPlaceholder: boolean = false
    ) {
        super(label, collapsibleState);

        this.resourceUri = resourceUri;

        // Set contextValue for context menu
        const isDirectory = collapsibleState !== vscode.TreeItemCollapsibleState.None;
        this.contextValue = isDirectory ? 'wordCountFolder' : 'wordCountFile';
        const isFile = collapsibleState === vscode.TreeItemCollapsibleState.None;

        if (isPlaceholder) {
            // Placeholder phase: display filename in description as well to ensure the name is visible
            // this.description = `${label} (Calculating...)`;
            this.description = `(Calculating...)`;
            this.iconPath = new vscode.ThemeIcon('loading~spin');
            const tip = new vscode.MarkdownString();
            tip.appendMarkdown(`**Path**: \`${resourceUri.fsPath}\``);
            tip.appendMarkdown(`\n\nCalculating word count...`);
            tip.isTrusted = true;
            this.tooltip = tip;
        } else {
            // Format word count based on configuration
            const cfg = vscode.workspace.getConfiguration();
            const mode = cfg.get<string>('AndreaNovelHelper.wordCount.displayFormat', 'raw');
            const total = stats.total;
            let formatted: string;
            switch (mode) {
                case 'wan':
                    if (total >= 10000) {
                        formatted = (total / 10000).toFixed(3).replace(/\.0+$/, '') + '万';
                    } else formatted = String(total);
                    break;
                case 'k':
                    if (total >= 1000) {
                        formatted = (total / 1000).toFixed(3).replace(/\.0+$/, '') + 'k';
                    } else formatted = String(total);
                    break;
                case 'qian':
                    if (total >= 1000) {
                        formatted = (total / 1000).toFixed(3).replace(/\.0+$/, '') + '千';
                    } else formatted = String(total);
                    break;
                case 'raw':
                default:
                    formatted = String(total);
            }
            this.description = `(${formatted})`;
        }

        this.id = this.resourceUri.fsPath;

        if (!isPlaceholder) {
            // Construct hover tooltip
            const tip = new vscode.MarkdownString();
            tip.appendMarkdown(`**Path**: \`${resourceUri.fsPath}\``);
            tip.appendMarkdown(`\n\nCJK Characters: **${stats.cjkChars}**`);
            tip.appendMarkdown(`\n\nEnglish Words: **${stats.words}**`);
            tip.appendMarkdown(`\n\nASCII Characters: **${stats.asciiChars}**`);
            tip.appendMarkdown(`\n\nNon-whitespace Characters: **${stats.nonWSChars}**`);
            tip.appendMarkdown(`\n\n**Total Word Count**: **${stats.total}**`);
            // Append UUID (file or directory)
            try {
                const fUuid = getFileUuid(resourceUri.fsPath);
                if (fUuid) {
                    tip.appendMarkdown(`\n\nUUID: \`${fUuid}\``);
                }
            } catch { /* ignore */ }
            // Cut status flag (get cut set from helper module)
            try {
                const cutSet: Set<string> | null | undefined = getCutClipboard?.();
                if (cutSet && cutSet.has(resourceUri.fsPath)) {
                    tip.appendMarkdown(`\n\n$(scissors) **Cut (Waiting to paste)**`);
                    if (typeof this.description === 'string') {
                        if (!this.description.startsWith('✂')) {
                            this.description = `✂ ${this.description}`;
                        }
                    } else if (!this.description) {
                        this.description = '✂';
                    }
                }
            } catch { /* ignore */ }
            tip.isTrusted = true;
            this.tooltip = tip;
        }

        // Keep file click-to-open function
        if (collapsibleState === vscode.TreeItemCollapsibleState.None) {
            this.command = {
                command: 'vscode.open',
                title: 'Open File',
                arguments: [resourceUri]
            };
        }

        if (isFile) {
            this.command = {
                command: 'AndreaNovelHelper.openFileWithDefault',
                title: 'Open File with Default',
                arguments: [this.resourceUri]
            };
        }
    }
}

// —— Order Manager Access Interface ——
export interface HasOrderManager {
    setOrderManager(mgr: WordCountOrderManager): void;
    getOrderManager(): WordCountOrderManager | null;
}

// Add access methods to provider
export interface WordCountProvider extends HasOrderManager { }
(WordCountProvider.prototype as any).setOrderManager = function (mgr: WordCountOrderManager) { this.orderManager = mgr; };
(WordCountProvider.prototype as any).getOrderManager = function () { return this.orderManager; };


// Register copy/export plain text commands on WordCount view, reusing preview's rendering logic
export function registerWordCountPlainTextCommands(context: vscode.ExtensionContext, provider: WordCountProvider) {
    // mdToPlainText helper imported statically above

    context.subscriptions.push(
        vscode.commands.registerCommand('WordCount.copyPlainText', async (node?: any) => {
            try {
                // Resolve URI from node if provided (TreeView invocation). Support several shapes.
                const resolveUri = (n: any): vscode.Uri | undefined => {
                    if (!n) return undefined;
                    if (n instanceof vscode.Uri) return n as vscode.Uri;
                    if (n.resourceUri && n.resourceUri instanceof vscode.Uri) return n.resourceUri as vscode.Uri;
                    if (typeof n === 'string') return vscode.Uri.file(n);
                    if (n.fsPath) return vscode.Uri.file(n.fsPath);
                    return undefined;
                };

                let uri = resolveUri(node);
                const invokedFromTree = !!uri;

                if (!uri) {
                    // fallback to active editor
                    const ed = vscode.window.activeTextEditor;
                    if (ed && ed.document) uri = ed.document.uri;
                }
                if (!uri) return;

                const doc = await vscode.workspace.openTextDocument(uri);

                // If invoked from tree, always render full document; if invoked without node, prefer selection.
                if (!invokedFromTree) {
                    const active = vscode.window.activeTextEditor;
                    if (active && active.document.uri.toString() === doc.uri.toString() && !active.selection.isEmpty) {
                        const sel = active.document.getText(active.selection);
                        const text = (doc.languageId === 'markdown') ? mdToPlainText(sel).text : sel;
                        await vscode.env.clipboard.writeText(text);
                        vscode.window.setStatusBarMessage('Plain text copied (selection)', 1200);
                        return;
                    }
                }

                // Render whole document
                let text: string;
                try {
                    const maybe = (provider as any).renderToPlainText ? (provider as any).renderToPlainText(doc) : null;
                    if (maybe && typeof maybe.text === 'string') text = maybe.text;
                    else text = mdToPlainText(doc.getText()).text;
                } catch {
                    text = mdToPlainText(doc.getText()).text;
                }

                await vscode.env.clipboard.writeText(text);
                vscode.window.setStatusBarMessage('Plain text copied (full)', 1200);
            } catch (e) { /* ignore */ }
        }),
        vscode.commands.registerCommand('WordCount.exportTxt', async (node?: any) => {
            try {
                // console.log('[exportTxt] argIsItem=', !!node, 'type=', node?.constructor?.name, 'uri=', node?.resourceUri?.fsPath);
                const resolveUri = (n: any): vscode.Uri | undefined => {
                    if (!n) return undefined;
                    if (n instanceof vscode.Uri) return n as vscode.Uri;
                    if (n.resourceUri && n.resourceUri instanceof vscode.Uri) return n.resourceUri as vscode.Uri;
                    if (typeof n === 'string') return vscode.Uri.file(n);
                    if (n.fsPath) return vscode.Uri.file(n.fsPath);
                    return undefined;
                };

                let uri = resolveUri(node);
                if (!uri) {
                    const ed = vscode.window.activeTextEditor;
                    if (ed && ed.document) uri = ed.document.uri;
                }
                if (!uri) return;

                const doc = await vscode.workspace.openTextDocument(uri);

                // Always render the file from disk (not relying on active editor content)
                let text: string;
                try {
                    const maybe = (provider as any).renderToPlainText ? (provider as any).renderToPlainText(doc) : null;
                    if (maybe && typeof maybe.text === 'string') text = maybe.text;
                    else text = mdToPlainText(doc.getText()).text;
                } catch {
                    text = mdToPlainText(doc.getText()).text;
                }

                const saveUri = await vscode.window.showSaveDialog({
                    defaultUri: uri.with({ path: uri.path.replace(/\.[^/\\.]+$/, '') + '.txt' }),
                    filters: { Text: ['txt'] }
                });
                if (!saveUri) return;
                await vscode.workspace.fs.writeFile(saveUri, new TextEncoder().encode(text));
                vscode.window.showInformationMessage(`Export complete: ${saveUri.fsPath}`);
            } catch (e) { /* ignore */ }
        })
    );
}

// —— Call registerWordCountOpenWith(context) in activate.ts ——
