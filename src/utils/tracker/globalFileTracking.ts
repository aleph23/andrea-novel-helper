import * as vscode from 'vscode';
import * as path from 'path';
import { FileChangeEvent, initializeFileTracker, disposeFileTracker, getFileTracker } from './fileTracker';
export { getFileTracker, FileChangeEvent } from './fileTracker';
import { FileMetadata } from './fileTrackingData';

/**
 * Global File Tracking Manager
 * Unified management of change tracking for all files in the project, providing a foundation for backup, statistics, and other features.
 */

// File tracking callback registry
const callbackRegistry = new Map<string, Set<(event: FileChangeEvent) => void>>();

/**
 * Initialize global file tracking
 */
export function initializeGlobalFileTracking(context: vscode.ExtensionContext): void {
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!ws) {
        return;
    }

    // Get configuration
    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.fileTracker');
    const respectWcignore = config.get<boolean>('respectWcignore', false);

    // Initialize file tracker
    const fileTracker = initializeFileTracker({
        workspaceRoot: ws,
        respectWcignore: respectWcignore
    });

    // Add global event dispatcher
    fileTracker.addCallback((event: FileChangeEvent) => {
        // Dispatch to all registered callbacks
        for (const [moduleName, callbacks] of callbackRegistry) {
            for (const callback of callbacks) {
                try {
                    callback(event);
                } catch (error) {
                    console.error(`File tracking callback error in module ${moduleName}:`, error);
                }
            }
        }
    });

    // Start tracking
    fileTracker.start();

    // Listen for filesystem events (used to handle deletion and renaming)
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0];
    if (workspaceRoot) {
        // Listen for file deletion
        const deleteWatcher = vscode.workspace.createFileSystemWatcher('**/*');
        deleteWatcher.onDidDelete(async (uri) => {
            const filePath = uri.fsPath;
            const dataManager = fileTracker.getDataManager();
            if (!dataManager) { return; }
            // Unified filtering: only process allowed types
            if (fileTracker.isFileIgnored(filePath)) {
                return;
            }
            if (await dataManager.handleFileDeleted(filePath)) {
                console.log(`File deletion event handled: ${filePath}`);
            }
        });

        context.subscriptions.push(deleteWatcher);

        // Listen for file renaming (detected via creation event)
        deleteWatcher.onDidCreate(async (uri) => {
            const filePath = uri.fsPath;
            const dataManager = fileTracker.getDataManager();
            if (!dataManager) { return; }
            // Unified filtering: only process allowed types
            if (fileTracker.isFileIgnored(filePath)) {
                return;
            }
            setTimeout(async () => {
                try {
                    await fileTracker.handleFileCreated(filePath);
                } catch (error) {
                    console.error(`Error processing file creation event: ${filePath}`, error);
                }
            }, 100);
        });
    }

    // Listen for configuration changes
    const configWatcher = vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('AndreaNovelHelper.fileTracker')) {
            const newConfig = vscode.workspace.getConfiguration('AndreaNovelHelper.fileTracker');
            const newRespectWcignore = newConfig.get<boolean>('respectWcignore', false);

            fileTracker.updateConfig({
                respectWcignore: newRespectWcignore
            });

            vscode.window.showInformationMessage('File tracking configuration updated');
        }
    });

    context.subscriptions.push(configWatcher);

    // Cleanup function
    context.subscriptions.push({
        dispose: () => {
            try { fileTracker.getDataManager()?.writeStartupSnapshot(); } catch { /* ignore */ }
            disposeFileTracker();
            callbackRegistry.clear();
        }
    });
}

/**
 * Register file change callback for a module
 * @param moduleName Module name (used for debugging and error handling)
 * @param callback File change callback function
 */
export function registerFileChangeCallback(moduleName: string, callback: (event: FileChangeEvent) => void): void {
    if (!callbackRegistry.has(moduleName)) {
        callbackRegistry.set(moduleName, new Set());
    }
    callbackRegistry.get(moduleName)!.add(callback);
}

/**
 * Unregister file change callback for a module
 * @param moduleName Module name
 * @param callback The callback function to unregister (optional, clears all callbacks for the module if not specified)
 */
export function unregisterFileChangeCallback(moduleName: string, callback?: (event: FileChangeEvent) => void): void {
    const callbacks = callbackRegistry.get(moduleName);
    if (!callbacks) {
        return;
    }

    if (callback) {
        callbacks.delete(callback);
        if (callbacks.size === 0) {
            callbackRegistry.delete(moduleName);
        }
    } else {
        callbackRegistry.delete(moduleName);
    }
}

/**
 * Get current tracking status
 */
export function getTrackingStatus(): {
    isActive: boolean;
    trackedFiles: number;
    workspaceRoot: string | null;
} {
    const tracker = getFileTracker();
    if (!tracker) {
        return {
            isActive: false,
            trackedFiles: 0,
            workspaceRoot: null
        };
    }

    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    return {
        isActive: tracker.isTracking(),
        trackedFiles: 0, // TODO: Add counting logic
        workspaceRoot: ws || null
    };
}

/**
 * Manually scan all files (used for initialization or re-synchronization)
 */
export async function scanAllFiles(): Promise<FileChangeEvent[]> {
    const tracker = getFileTracker();
    if (!tracker) {
        return [];
    }

    return await tracker.scanAllFiles();
}

/**
 * Convenient interface for backup: get the list of all tracked files
 */
export async function getTrackedFileList(): Promise<string[]> {
    const tracker = getFileTracker();
    if (!tracker) {
        return [];
    }

    const dataManager = tracker.getDataManager();
    const files = dataManager.getAllFiles();
    return files.map(file => file.filePath);
}

/**
 * Get the list of relative paths for all tracked files (performance optimized version, skips absolute path conversion)
 * @returns Array of relative paths (POSIX format, lowercase on Windows)
 */
export function getTrackedRelativeKeys(): string[] {
    const tracker = getFileTracker();
    if (!tracker) {
        return [];
    }

    const dataManager = tracker.getDataManager();
    return dataManager.getAllRelativeKeys();
}

/**
 * Batch get file metadata by relative keys (performance optimized version)
 * @param relKeys Array of relative keys
 * @returns Array of file metadata (filePath field is relative path)
 */
export function getFilesByRelativeKeys(relKeys: string[]): FileMetadata[] {
    const tracker = getFileTracker();
    if (!tracker) {
        return [];
    }

    const dataManager = tracker.getDataManager();
    return dataManager.getFilesByRelKeys(relKeys);
}

/**
 * Convert absolute path to relative key
 * @param absolutePath Absolute path
 * @returns Relative key (POSIX format, lowercase on Windows)
 */
export function toRelativeKey(absolutePath: string): string {
    const tracker = getFileTracker();
    if (!tracker) {
        return '';
    }

    const dataManager = tracker.getDataManager();
    return dataManager.toRelativeKey(absolutePath);
}

/**
 * Convert relative key to absolute path
 * @param relKey Relative key
 * @returns Absolute path
 */
export function toAbsolutePath(relKey: string): string {
    const tracker = getFileTracker();
    if (!tracker) {
        return '';
    }

    const dataManager = tracker.getDataManager();
    return dataManager.toAbsolutePath(relKey);
}

/**
 * Get all raw path to UUID mappings (without path conversion)
 * Used for diagnostics and cleaning up absolute path entries
 * @returns Map<raw path key, uuid>
 */
export async function getRawPathMappings(): Promise<Map<string, string>> {
    const tracker = getFileTracker();
    if (!tracker) {
        return new Map();
    }

    const dataManager = tracker.getDataManager();
    return await dataManager.getRawPathMappings();
}

/**
 * Delete mapping directly via raw path key (without path conversion)
 * @param rawPathKey Raw path key
 */
export async function removePathMappingByRawKey(rawPathKey: string): Promise<void> {
    const tracker = getFileTracker();
    if (!tracker) {
        return;
    }

    const dataManager = tracker.getDataManager();
    await dataManager.removePathMappingByRawKey(rawPathKey);
}

/**
 * Get metadata for all files
 */
export function getAllTrackedFiles(): FileMetadata[] {
    const tracker = getFileTracker();
    if (!tracker) {
        return [];
    }

    const dataManager = tracker.getDataManager();
    return dataManager.getAllFiles();
}

/**
 * Get the UUID of a file
 */
export function getFileUuid(filePath: string): string | undefined {
    const tracker = getFileTracker();
    if (!tracker) {
        return undefined;
    }

    const uuid = tracker.getFileUuid(filePath);
    return uuid;
}

/**
 * Get file metadata by UUID
 */
export function getFileByUuid(uuid: string): FileMetadata | undefined {
    const tracker = getFileTracker();
    if (!tracker) {
        return undefined;
    }

    const dataManager = tracker.getDataManager();
    return dataManager.getFileByUuid(uuid);
}

/**
 * Get file metadata by path
 */
export function getFileByPath(filePath: string): FileMetadata | undefined {
    const tracker = getFileTracker();
    if (!tracker) {
        return undefined;
    }

    const dataManager = tracker.getDataManager();
    return dataManager.getFileByPath(filePath);
}

/**
 * Update file writing statistics (for use by timeStats)
 */
export function updateFileWritingStats(filePath: string, stats: {
    totalMillis?: number;
    charsAdded?: number;
    charsDeleted?: number;
    lastActiveTime?: number;
    sessionsCount?: number;
    averageCPM?: number;
    buckets?: { start: number; end: number; charsAdded: number }[];
    sessions?: { start: number; end: number }[];
    achievedMilestones?: number[]; // Achieved milestone targets}): void {
    const tracker = getFileTracker();
    if (tracker) {
        tracker.updateFileWritingStats(filePath, stats);
    }
}

/**
 * Get tracking statistics information
 */
export function getTrackingStats(): {
    totalFiles: number;
    totalSize: number;
    filesByExtension: { [ext: string]: number };
    lastUpdated: number;
} | null {
    const tracker = getFileTracker();
    if (!tracker) {
        return null;
    }

    const dataManager = tracker.getDataManager();
    return dataManager.getStats();
}

/**
 * Check if a file is tracked (i.e., whether it will trigger events)
 */
export function isFileTracked(filePath: string): boolean {
    const tracker = getFileTracker();
    if (!tracker) {
        return false;
    }

    // Specific check logic can be added here
    // Currently simply returns whether tracker is active
    return tracker.isTracking();
}

/**
 * Get global file tracking instance (for use by other modules)
 */
export function getGlobalFileTracking(): {
    getFileUuid: (filePath: string) => string | undefined;
    getFileMetadata: (uuid: string) => FileMetadata | undefined;
    getFileByPath: (filePath: string) => FileMetadata | undefined;
    getWritingStats: (uuid: string) => any;
    getAllWritingStats: () => Array<{
        filePath: string;
        totalMillis: number;
        charsAdded: number;
        charsDeleted: number;
        lastActiveTime: number;
        sessionsCount: number;
        averageCPM: number;
        buckets?: { start: number; end: number; charsAdded: number }[];
        sessions?: { start: number; end: number }[];
    }>;
    markAsTemporary: (filePath: string) => void;
    markAsSaved: (filePath: string) => void;
} | null {
    const tracker = getFileTracker();
    if (!tracker) {
        return null;
    }

    const dataManager = tracker.getDataManager();

    return {
        getFileUuid: (filePath: string) => dataManager.getFileUuid(filePath),
        getFileMetadata: (uuid: string) => dataManager.getFileByUuid(uuid),
        getFileByPath: (filePath: string) => {
            const uuid = dataManager.getFileUuid(filePath);
            return uuid ? dataManager.getFileByUuid(uuid) : undefined;
        },
        getWritingStats: (uuid: string) => {
            const metadata = dataManager.getFileByUuid(uuid);
            return metadata?.writingStats;
        },
        getAllWritingStats: () => dataManager.getAllWritingStats(),
        markAsTemporary: (filePath: string) => dataManager.markAsTemporary(filePath),
        markAsSaved: (filePath: string) => dataManager.markAsSaved(filePath)
    };
}


// ====== Added: Unified asynchronous types ======
export type WritingStatsView = {
    filePath: string;
    totalMillis: number;
    charsAdded: number;
    charsDeleted: number;
    lastActiveTime: number;
    sessionsCount: number;
    averageCPM: number;
    buckets?: { start: number; end: number; charsAdded: number }[];
    sessions?: { start: number; end: number }[];
};

// ====== Added: Asynchronous convenience functions ======

/** Asynchronous: get the list of all tracked file paths */
export async function getTrackedFileListAsync(): Promise<string[]> {
    const tracker = getFileTracker();
    if (!tracker) {return [];}
    const dm = tracker.getDataManager();

    // Prioritize asynchronous shard enumeration
    const getAllFilesAsync = (dm as any).getAllFilesAsync as (opts?: { cacheLoaded?: boolean }) => Promise<FileMetadata[]>;
    if (typeof getAllFilesAsync === 'function') {
        const files = await getAllFilesAsync({ cacheLoaded: true });
        return files.map(f => f.filePath);
    }
    // Fallback to synchronous
    return dm.getAllFiles().map(f => f.filePath);
}

/** Asynchronous: get metadata for all files */
export async function getAllTrackedFilesAsync(): Promise<FileMetadata[]> {
    const tracker = getFileTracker();
    if (!tracker) {return [];}
    const dm = tracker.getDataManager();

    const getAllFilesAsync = (dm as any).getAllFilesAsync as (opts?: { cacheLoaded?: boolean }) => Promise<FileMetadata[]>;
    if (typeof getAllFilesAsync === 'function') {
        return await getAllFilesAsync({ cacheLoaded: true });
    }
    return dm.getAllFiles();
}

/** Asynchronous: get tracking statistics information */
export async function getTrackingStatsAsync(): Promise<{
    totalFiles: number;
    totalSize: number;
    filesByExtension: { [ext: string]: number };
    lastUpdated: number;
} | null> {
    const tracker = getFileTracker();
    if (!tracker) {return null;}
    const dm = tracker.getDataManager();

    const getStatsAsync = (dm as any).getStatsAsync as () => Promise<{
        totalFiles: number; totalSize: number; filesByExtension: { [ext: string]: number }; lastUpdated: number;
    }>;
    if (typeof getStatsAsync === 'function') {
        return await getStatsAsync();
    }
    return dm.getStats();
}

/** Asynchronous: get all writing stats at once (only takes the first batch from the fast path) */
export async function getAllWritingStatsAsync(): Promise<WritingStatsView[]> {
    const tracker = getFileTracker();
    if (!tracker) {return [];}
    const dm: any = tracker.getDataManager();

    const fn = dm?.getAllWritingStatsAsync;
    if (typeof fn === 'function') {
        // Only wait for the first onPartial (the fast batch), then resolve immediately
        return await new Promise<WritingStatsView[]>((resolve) => {
            let resolved = false;

            // Start DataManager's concurrent process, but we don't wait for final Promise
            // Only return on first onPartial
            try {
                fn.call(dm, {
                    onPartial: (chunk: WritingStatsView[]) => {
                        if (!resolved) {
                            resolved = true;
                            resolve(chunk ?? []);
                        }
                    },
                    flushIntervalMs: 0, // Make first callback more timely; will trigger flush(true) immediately in implementation
                }).catch(() => { /* Ignore slow path errors, as we don't wait for it */ });
            } catch {
                // If signature mismatch or throw, return empty directly
                if (!resolved) {resolve([]);}
            }

            // Fallback: if no fast path (fast is empty), return empty on next event loop tick
            // (i.e., if onPartial is not triggered immediately, it's considered as no fast path)
            setTimeout(() => {
                if (!resolved) {resolve([]);}
            }, 0);
        });
    }

    // Old DataManager version: fallback to synchronous fast path (memory only) when no async methods exist
    return typeof dm.getAllWritingStats === 'function' ? dm.getAllWritingStats() : [];
}


/** Asynchronous generator: streaming output of writing statistics (suitable for progressive display of large repositories) */
export async function* streamAllWritingStats(): AsyncGenerator<WritingStatsView> {
    const tracker = getFileTracker();
    if (!tracker) {return;}
    const dm = tracker.getDataManager();

    const streamDM = (dm as any).streamWritingStats as () => AsyncGenerator<WritingStatsView>;
    if (typeof streamDM === 'function') {
        for await (const item of streamDM()) {
            yield item;
        }
        return;
    }
    // Fallback: synchronous array -> yield one by one
    const all = dm.getAllWritingStats();
    for (const item of all) {yield item;}
}

/** Asynchronous: get metadata via UUID (non-blocking) */
export async function getFileByUuidAsync(uuid: string): Promise<FileMetadata | undefined> {
    const tracker = getFileTracker();
    if (!tracker) {return undefined;}
    const dm = tracker.getDataManager();

    // If DataManager doesn't expose asynchronous single-item read, use asynchronous full scan and then filter (ensures no blocking)
    const getAllFilesAsync = (dm as any).getAllFilesAsync as (opts?: { cacheLoaded?: boolean }) => Promise<FileMetadata[]>;
    if (typeof getAllFilesAsync === 'function') {
        const files = await getAllFilesAsync({ cacheLoaded: true });
        return files.find(f => f.uuid === uuid);
    }
    // Fallback: synchronous (may block)
    return dm.getFileByUuid(uuid);
}

/** Asynchronous: get metadata via path (non-blocking) */
export async function getFileByPathAsync(filePath: string): Promise<FileMetadata | undefined> {
    const tracker = getFileTracker();
    if (!tracker) {return undefined;}
    const dm = tracker.getDataManager();

    const getAllFilesAsync = (dm as any).getAllFilesAsync as (opts?: { cacheLoaded?: boolean }) => Promise<FileMetadata[]>;
    if (typeof getAllFilesAsync === 'function') {
        const files = await getAllFilesAsync({ cacheLoaded: true });
        return files.find(f => f.filePath === filePath);
    }
    // Fallback: synchronous (may internally read shards synchronously)
    return dm.getFileByPath(filePath);
}

/** Asynchronous: get writing statistics via UUID */
export async function getWritingStatsByUuidAsync(uuid: string): Promise<WritingStatsView | undefined> {
    const meta = await getFileByUuidAsync(uuid);
    if (!meta || !meta.writingStats) {return undefined;}
    const ws = meta.writingStats;
    return {
        filePath: meta.filePath,
        totalMillis: ws.totalMillis || 0,
        charsAdded: ws.charsAdded || 0,
        charsDeleted: ws.charsDeleted || 0,
        lastActiveTime: ws.lastActiveTime || 0,
        sessionsCount: ws.sessionsCount || 0,
        averageCPM: ws.averageCPM || 0,
        buckets: ws.buckets,
        sessions: ws.sessions,
    };
}

// ====== Added: Asynchronous version of "Global Handle" aggregation ======

/**
 * Asynchronously get global file tracking handle (returns a set of **asynchronous** methods)
 * Returns null if tracker is not initialized.
 */
export async function getGlobalFileTrackingAsync(): Promise<{
    getFileUuid: (filePath: string) => string | undefined; // Synchronous: pure mapping search is fine
    getFileMetadataAsync: (uuid: string) => Promise<FileMetadata | undefined>;
    getFileByPathAsync: (filePath: string) => Promise<FileMetadata | undefined>;
    getWritingStatsAsync: (uuid: string) => Promise<WritingStatsView | undefined>;
    getAllWritingStatsAsync: () => Promise<WritingStatsView[]>;
    streamWritingStats: () => AsyncGenerator<WritingStatsView>;
    markAsTemporary: (filePath: string) => void; // Synchronous marking is fine
    markAsSaved: (filePath: string) => void;     // Synchronous marking is fine
} | null> {
    const tracker = getFileTracker();
    if (!tracker) {return null;}
    const dm = tracker.getDataManager();

    return {
        getFileUuid: (filePath: string) => dm.getFileUuid(filePath),
        getFileMetadataAsync: (uuid: string) => getFileByUuidAsync(uuid),
        getFileByPathAsync: (filePath: string) => getFileByPathAsync(filePath),
        getWritingStatsAsync: (uuid: string) => getWritingStatsByUuidAsync(uuid),
        getAllWritingStatsAsync: () => getAllWritingStatsAsync(),
        streamWritingStats: () => streamAllWritingStats(),
        markAsTemporary: (filePath: string) => dm.markAsTemporary(filePath),
        markAsSaved: (filePath: string) => dm.markAsSaved(filePath),
    };
}

/**
 * Clean up absolute path entries in the tracking database
 * Used to remove absolute path records generated by old versions or errors
 * @returns Number of cleaned files
 */
export async function cleanAbsolutePathEntries(): Promise<number> {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

    if (!workspaceRoot) {
        console.warn('[FileTracking] No workspace root found');
        return 0;
    }

    // Standardize to POSIX format (consistent use of forward slashes) and convert to lowercase (Windows is case-insensitive)
    const normalizePathForComparison = (p: string): string => {
        // Convert to absolute path first
        const resolved = path.resolve(p);
        // Consistently use forward slashes (POSIX format)
        const posix = resolved.replace(/\\/g, '/');
        // Remove trailing slashes (consistent format)
        const cleaned = posix.replace(/\/+$/, '');
        // Convert to lowercase on Windows (case-insensitive), keep original on Unix/Mac
        return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
    };

    // Safe path inclusive check (avoid prefix mismatch)
    const isInWorkspace = (filePath: string, root: string): boolean => {
        const normalizedFile = normalizePathForComparison(filePath);
        const normalizedRoot = root;
        // Ensure path matches exactly or starts with "root/"
        return normalizedFile === normalizedRoot || normalizedFile.startsWith(normalizedRoot + '/');
    };

    const normalizedRoot = normalizePathForComparison(workspaceRoot);

    // Get log configuration
    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.fileTracker');
    const verboseLogging = config.get<boolean>('enableVerboseLogging', false);

    // Get all raw path mappings (without path conversion)
    const rawMappings = await getRawPathMappings();

    if (verboseLogging) {
        console.log(`[FileTracking] Scanning ${rawMappings.size} path mappings for absolute paths...`);
        console.log(`[FileTracking] Workspace root: ${workspaceRoot}`);
        console.log(`[FileTracking] Normalized root (POSIX): ${normalizedRoot}`);
    }

    // First scan: count paths that need cleanup
    const pathsToClean: { key: string; uuid: string; isInWorkspace: boolean }[] = [];
    let scannedCount = 0;
    let absolutePathCount = 0;

    for (const [pathKey, uuid] of rawMappings.entries()) {
        scannedCount++;

        // More comprehensive absolute path detection
        const isAbsolutePath = path.isAbsolute(pathKey) ||
                              /^[a-zA-Z]:[/\\]/.test(pathKey) ||  // Windows drive: C:/ or C:\
                              pathKey.startsWith('/');            // Unix absolute path

        if (isAbsolutePath) {
            absolutePathCount++;
            const inWorkspace = isInWorkspace(pathKey, normalizedRoot);
            pathsToClean.push({ key: pathKey, uuid, isInWorkspace: inWorkspace });
        }
    }

    const workspaceAbsolutePaths = pathsToClean.filter(p => p.isInWorkspace);
    const outsideAbsolutePaths = pathsToClean.filter(p => !p.isInWorkspace);

    if (verboseLogging) {
        console.log(`[FileTracking] Scan complete:`);
        console.log(`[FileTracking]   Total mappings scanned: ${scannedCount}`);
        console.log(`[FileTracking]   Absolute paths found: ${absolutePathCount}`);
        console.log(`[FileTracking]   - In workspace: ${workspaceAbsolutePaths.length}`);
        console.log(`[FileTracking]   - Outside workspace: ${outsideAbsolutePaths.length}`);
    }

    if (pathsToClean.length === 0) {
        vscode.window.showInformationMessage('没有发现需要清理的绝对路径');
        return 0;
    }

    // Ask user whether to delete files outside workspace
    let shouldCleanOutside = false;
    if (outsideAbsolutePaths.length > 0) {
        const choice = await vscode.window.showWarningMessage(
            `Found ${outsideAbsolutePaths.length} absolute path records outside workspace, delete them all?`,
            { modal: true },
            'Delete All',
            'Only Workspace',
            'Cancel'
        );

        if (choice === 'Cancel') {
            return 0;
        }
        shouldCleanOutside = choice === 'Delete All';
    }

    // Determine the list of paths to clean
    const finalPathsToClean = shouldCleanOutside
        ? pathsToClean
        : workspaceAbsolutePaths;

    if (finalPathsToClean.length === 0) {
        vscode.window.showInformationMessage('没有需要清理的路径');
        return 0;
    }

    // Execute cleanup with progress bar
    return await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: "Cleaning Absolute Paths",
        cancellable: false
    }, async (progress) => {
        let cleanedCount = 0;
        const total = finalPathsToClean.length;

        for (let i = 0; i < total; i++) {
            const { key, uuid, isInWorkspace: inWorkspace } = finalPathsToClean[i];

            progress.report({
                message: `Cleaning ${i + 1}/${total}`,
                increment: (100 / total)
            });

            try {
                if (verboseLogging) {
                    const normalizedPath = normalizePathForComparison(key);
                    const location = inWorkspace ? 'Inside Workspace' : 'Outside Workspace';

                    console.log(`[FileTracking] Removing absolute path (${location}): ${key}`);
                    console.log(`[FileTracking]   Normalized to (POSIX): ${normalizedPath}`);
                    console.log(`[FileTracking]   UUID: ${uuid}`);
                }

                // Use deletion method without path conversion
                await removePathMappingByRawKey(key);
                cleanedCount++;
            } catch (err) {
                console.warn(`[FileTracking] Error processing path: ${key}`, err);
            }
        }

        if (verboseLogging) {
            console.log(`[FileTracking] Cleanup complete: ${cleanedCount} paths removed`);
        }
        vscode.window.showInformationMessage(`Successfully cleaned ${cleanedCount} absolute path records`);

        return cleanedCount;
    });
}
