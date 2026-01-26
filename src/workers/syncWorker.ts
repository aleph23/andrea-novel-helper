// 🏷️ Worker: SyncWorker - WebDAV file synchronization and remote storage service
import { parentPort, workerData } from 'worker_threads';

// Set worker name identifier for debugger recognition
const WORKER_NAME = 'SyncWorker';
console.log(`🚀 [${WORKER_NAME}] Started - WebDAV file synchronization service`);
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { createClient, WebDAVClient } from 'webdav';
import { SidecarDataMap, SidecarData, isTrackedSidecarData, isUntrackedSidecarData } from '../types/sidecarTypes';

// Time tolerance constant (milliseconds)
const TIME_TOLERANCE = 15000;

interface SyncMessage {
    id: string;
    type: 'webdav-sync' | 'file-read' | 'file-write' | 'file-list' | 'account-load' | 'account-save' | 'set-encryption-key' | 'webdav-file-read';
    data: any;
}

interface SyncResponse {
    id: string;
    success: boolean;
    data?: any;
    error?: string;
}

class SyncWorker {
    private webdavClient: WebDAVClient | null = null;
    private encryptionKey: string | null = null;
    private readonly algorithm = 'aes-256-gcm';

    /**
     * Validate and correct WebDAV URL format
     */
    private validateAndCorrectWebDAVUrl(url: string): string {
        let correctedUrl = url.trim();

        // Ensure URL ends with / (important for WebDAV)
        if (!correctedUrl.endsWith('/')) {
            correctedUrl += '/';
        }

        // Check if URL contains protocol
        if (!correctedUrl.startsWith('http://') && !correctedUrl.startsWith('https://')) {
            throw new Error(`WebDAV URL format error: ${url} - URL must start with http:// or https://`);
        }

        // Validate URL format
        try {
            new URL(correctedUrl);
        } catch (error) {
            throw new Error(`WebDAV URL format invalid: ${url} - Please check if the URL format is correct`);
        }

        return correctedUrl;
    }

    async handleMessage(message: SyncMessage): Promise<SyncResponse> {
        try {
            let result: SyncResponse;
            switch (message.type) {
                case 'webdav-sync':
                    result = await this.handleWebDAVSync(message.data);
                    break;
                case 'file-read':
                    result = await this.handleFileRead(message.data);
                    break;
                case 'file-write':
                    result = await this.handleFileWrite(message.data);
                    break;
                case 'file-list':
                    result = await this.handleFileList(message.data);
                    break;
                case 'account-load':
                    result = await this.handleAccountLoad(message.data);
                    break;
                case 'account-save':
                    result = await this.handleAccountSave(message.data);
                    break;
                case 'set-encryption-key':
                    result = await this.handleSetEncryptionKey(message.data);
                    break;
                case 'webdav-file-read':
                    result = await this.handleWebDAVFileRead(message.data);
                    break;
                default:
                    throw new Error(`Unknown message type: ${message.type}`);
            }
            result.id = message.id;
            return result;
        } catch (error) {
            return {
                id: message.id,
                success: false,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    private async handleWebDAVSync(data: {
        url: string;
        username: string;
        password: string;
        direction: 'upload' | 'download' | 'two-way';
        localPath: string;
        remotePath: string;
        incremental?: boolean;
        lastSyncTime?: number;
        syncStrategy?: 'timestamp' | 'size' | 'both' | 'content';
        timeTolerance?: number;
        enableSmartComparison?: boolean;
        metadataMap?: SidecarDataMap;
        enableSidecar?: boolean;
        sidecarSuffix?: string;
        skipDatabaseAccess?: boolean;
    }): Promise<SyncResponse> {
        // Validate and correct URL format
        let correctedUrl = this.validateAndCorrectWebDAVUrl(data.url);

        // Use statically imported webdav module

        this.webdavClient = createClient(correctedUrl, {
            username: data.username,
            password: data.password
        });

        // Ensure remote project directory exists
        await this.ensureRemoteDirectory(data.remotePath);

        // Sidecar configuration
        const enableSidecar = data.enableSidecar !== undefined ? data.enableSidecar : true;
        const sidecarSuffix = data.sidecarSuffix || '.anhmeta.json';
        const metadataMap = data.metadataMap || {};
        const skipDatabaseAccess = data.skipDatabaseAccess !== undefined ? data.skipDatabaseAccess : true;

        console.log(`[SyncWorker] Sidecar configuration: enableSidecar=${enableSidecar}, skipDatabaseAccess=${skipDatabaseAccess}`);

        let localFiles = await this.walkLocal(data.localPath, data.incremental ? data.lastSyncTime : undefined);
        let remoteFiles = await this.walkRemote(data.remotePath);

        // Filter out sidecar files
        if (enableSidecar && sidecarSuffix) {
            localFiles = localFiles.filter(f => !f.path.endsWith(sidecarSuffix));
            remoteFiles = remoteFiles.filter(f => !f.path.endsWith(sidecarSuffix));
        }

        const actions = await this.calculateSyncActions(
            localFiles,
            remoteFiles,
            data.direction,
            data.syncStrategy || 'timestamp',
            data.timeTolerance || TIME_TOLERANCE,
            data.enableSmartComparison !== undefined ? data.enableSmartComparison : true,
            data.localPath,
            data.remotePath,
            metadataMap
        );

        // Check and supplement missing remote sidecar files
        if (enableSidecar && sidecarSuffix) {
            await this.ensureMissingSidecarFiles(remoteFiles, data.remotePath, sidecarSuffix, metadataMap);
        }

        const results = [];

        for (const action of actions) {
            try {
                const fullLocalPath = path.join(data.localPath, action.localPath);
                const fullRemotePath = path.posix.join(data.remotePath, action.remotePath);

                if (action.type === 'upload') {
                    await this.uploadFile(fullLocalPath, fullRemotePath);

                    // Upload sidecar metadata (if enabled)
                    if (enableSidecar) {
                        const sidecarData = metadataMap[action.localPath];
                        if (sidecarData) {
                            try {
                                const sidecarPath = `${fullRemotePath}${sidecarSuffix}`;

                                // Check if sidecar file already exists on remote to avoid duplicate uploading
                                let shouldUploadSidecar = true;
                                try {
                                    const existingSidecar = await this.webdavClient!.stat(sidecarPath);
                                    if (existingSidecar) {
                                        // Sidecar file exists, check if update is needed
                                        // If original file is updated, sidecar should also be updated
                                        shouldUploadSidecar = true; // Always update for now, can be optimized later
                                    }
                                } catch (e) {
                                    // Sidecar file doesn't exist, needs to be uploaded
                                    shouldUploadSidecar = true;
                                }

                                if (shouldUploadSidecar) {
                                    // Determine sidecar content based on data type
                                    let sidecarContent: any;
                                    if (isTrackedSidecarData(sidecarData)) {
                                        // Tracked file: contains full tracking information
                                        sidecarContent = {
                                            ...sidecarData,
                                            syncedAt: Date.now(),
                                            syncVersion: '1.0'
                                        };
                                    } else {
                                        // Untracked file: only contains basic filesystem information
                                        sidecarContent = {
                                            ...sidecarData,
                                            syncedAt: Date.now(),
                                            syncVersion: '1.0'
                                        };
                                    }

                                    const json = JSON.stringify(sidecarContent, null, 2);
                                    const buf = Buffer.from(json, 'utf8');
                                    const finalContent = this.encryptContent(buf);
                                    await this.webdavClient!.putFileContents(sidecarPath, finalContent);

                                    console.log(`[SyncWorker] ✓ Successfully uploaded sidecar file: ${sidecarPath} (${sidecarData.source})`);
                                } else {
                                    console.log(`[SyncWorker] ⊘ Skipping sidecar file upload (already exists and no update needed): ${sidecarPath}`);
                                }
                            } catch (e) {
                                console.warn('[SyncWorker] Failed to upload sidecar file, ignoring error:', e);
                            }
                        } else {
                                console.log(`[SyncWorker] ⊘ Sidecar data not found for file: ${action.localPath}`);
                            }
                    }
                } else if (action.type === 'download') {
                    await this.downloadFile(fullRemotePath, fullLocalPath);
                    // Sidecar download not implemented yet
                }
                results.push({ success: true, action });
            } catch (error) {
                results.push({
                    success: false,
                    action,
                    error: error instanceof Error ? error.message : String(error)
                });
            }
        }

        return {
            id: '',
            success: true,
            data: { results, totalActions: actions.length, syncTime: Date.now() }
        };
    }

    private _getIgnoredDirectories(): string[] {
        // Get configuration from workerData, use defaults if not provided
        return workerData?.ignoredDirectories || [
            '.git', 'node_modules', '.pixi', '.venv', '__pycache__', '.pytest_cache',
            'target', 'build', 'dist', '.gradle', '.mvn', 'bin', 'obj', '.vs', '.idea',
            '.next', '.nuxt', '.cache', '.tmp', 'tmp', '.cargo', 'vendor', 'coverage',
            '.nyc_output', '.tox', '.nox', 'out', 'Debug', 'Release', '.dart_tool', '.pub-cache'
        ];
    }

    private _getIgnoredFiles(): string[] {
        // Get configuration from workerData, use defaults if not provided
        return workerData?.ignoredFiles || [
            '.DS_Store', 'Thumbs.db', 'desktop.ini', '*.tmp', '*.temp', '*.log', '*.pid', '*.lock'
        ];
    }

    private _isFileIgnored(fileName: string): boolean {
        const ignoredFiles = this._getIgnoredFiles();
        return ignoredFiles.some(pattern => {
            if (pattern.includes('*')) {
                const regex = new RegExp('^' + pattern.replace(/\*/g, '.*') + '$');
                return regex.test(fileName);
            }
            return fileName === pattern;
        });
    }

    private _shouldIgnoreAppDataDirectories(): boolean {
        const config = workerData?.config;
        return config?.ignoreAppDataDirectories !== false; // Default to true
    }

    private async walkLocal(dirPath: string, lastSyncTime?: number): Promise<Array<{ path: string; mtime: number; size: number }>> {
        const files: Array<{ path: string; mtime: number; size: number }> = [];
        const ignoredDirectories = this._getIgnoredDirectories();

        const walk = async (currentPath: string) => {
            const entries = await fs.promises.readdir(currentPath, { withFileTypes: true });

            for (const entry of entries) {
                const fullPath = path.join(currentPath, entry.name);

                // Check if directory is ignored
                if (entry.isDirectory() && ignoredDirectories.includes(entry.name)) {
                    continue;
                }

                // Check if file is ignored
                if (entry.isFile() && this._isFileIgnored(entry.name)) {
                    continue;
                }

                // Redundant check, but keeping logic consistent with original
                if (entry.isFile() && this._isFileIgnored(entry.name)) {
                    continue;
                }

                // Check app internal data directory
                if (entry.name === '.anh-fsdb' && this._shouldIgnoreAppDataDirectories()) {
                    continue;
                }

                if (entry.isDirectory()) {
                    await walk(fullPath);
                } else if (entry.isFile()) {
                    const stats = await fs.promises.stat(fullPath);

                    // Remove filtering based on lastSyncTime, let calculateSyncActions handle file comparison.
                    // Incremental sync should be based on mtime comparison between local and remote files,
                    // not simple timestamp filtering.
                    files.push({
                        path: path.relative(dirPath, fullPath).replace(/\\/g, '/'),
                        mtime: stats.mtime.getTime(),
                        size: stats.size
                    });
                }
            }
        };

        await walk(dirPath);
        return files;
    }

    private async walkRemote(remotePath: string): Promise<Array<{ path: string; mtime: number; size: number }>> {
        console.log('[SyncWorker] walkRemote starting:', { remotePath });
        if (!this.webdavClient) {
            throw new Error('WebDAV client not initialized');
        }

        const files: Array<{ path: string; mtime: number; size: number }> = [];
        const visitedPaths = new Set<string>(); // Prevent circular references
        const maxDepth = 50; // Limit recursion depth

        // Normalize remote path, ensuring it ends with /
        const normalizedRemotePath = remotePath.endsWith('/') ? remotePath : remotePath + '/';
        console.log('[SyncWorker] walkRemote normalized path:', { normalizedRemotePath });

        const walk = async (currentPath: string, depth: number = 0) => {
            // Check recursion depth limit
            if (depth > maxDepth) {
                console.warn('[SyncWorker] walkRemote reached max recursion depth, skipping:', { currentPath, depth });
                return;
            }

            // Check if this path has already been visited (to prevent circular references)
            const normalizedCurrentPath = currentPath.replace(/\/+$/, '') || '/';
            if (visitedPaths.has(normalizedCurrentPath)) {
                console.warn('[SyncWorker] walkRemote circular reference detected, skipping:', { currentPath });
                return;
            }
            visitedPaths.add(normalizedCurrentPath);

            try {
                console.log('[SyncWorker] walkRemote getting directory contents:', { currentPath, depth });
                const response = await this.webdavClient!.getDirectoryContents(currentPath);
                // Handle potential ResponseDataDetailed type
                const entries = Array.isArray(response) ? response : response.data;
                console.log('[SyncWorker] walkRemote directory contents retrieved successfully, entry count:', entries.length);

                for (const entry of entries) {
                    console.log('[SyncWorker] walkRemote processing entry:', {
                        filename: entry.filename,
                        type: entry.type,
                        lastmod: entry.lastmod,
                        size: entry.size
                    });

                    // Calculate relative path to the base path
                    let relativePath = entry.filename;
                    if (entry.filename.startsWith(normalizedRemotePath)) {
                        relativePath = entry.filename.substring(normalizedRemotePath.length);
                    } else if (entry.filename.startsWith(remotePath)) {
                        const baseLength = remotePath.endsWith('/') ? remotePath.length : remotePath.length + 1;
                        relativePath = entry.filename.substring(baseLength);
                    }

                    // Ensure relative path does not start with a slash
                    if (relativePath.startsWith('/')) {
                        relativePath = relativePath.substring(1);
                    }

                    // Only add file type entries to the file list, not directories
                    if (entry.type === 'file') {
                        const fileInfo = {
                            path: relativePath,
                            type: entry.type,
                            mtime: new Date(entry.lastmod).getTime(),
                            size: entry.size || 0
                        };

                        console.log('[SyncWorker] walkRemote adding file:', {
                            path: fileInfo.path,
                            type: fileInfo.type,
                            mtime: fileInfo.mtime,
                            size: fileInfo.size
                        });

                        files.push(fileInfo);
                    } else if (entry.type === 'directory') {
                        console.log('[SyncWorker] walkRemote skipping directory:', relativePath);
                    }

                    if (entry.type === 'directory') {
                        // Recursively process subdirectories
                        await walk(entry.filename, depth + 1);
                    }
                }
            } catch (error) {
                // Directory does not exist or access denied
                console.error('[SyncWorker] walkRemote unable to access directory:', { currentPath, error, depth });
            } finally {
                // After access, remove from visited set to allow other paths to be accessed
                visitedPaths.delete(normalizedCurrentPath);
            }
        };

        await walk(remotePath);
        console.log('[SyncWorker] walkRemote completed, total files:', files.length);
        console.log('[SyncWorker] walkRemote file list:', files.map(f => f.path));
        return files;
    }

    /**
     * Remote file traversal method specifically for TreeView
     * Unlike walkRemote, this method returns all file and directory information
     */
    private async walkRemoteForTreeView(remotePath: string): Promise<Array<{ path: string; mtime: number; size: number; type: string }>> {
        // console.log('[SyncWorker] walkRemoteForTreeView starting:', { remotePath });
        if (!this.webdavClient) {
            throw new Error('WebDAV client not initialized');
        }

        const files: Array<{ path: string; mtime: number; size: number; type: string }> = [];
        const visitedPaths = new Set<string>(); // Prevent circular references
        const maxDepth = 50; // Limit recursion depth

        // Normalize remote path, ensuring it ends with /
        const normalizedRemotePath = remotePath.endsWith('/') ? remotePath : remotePath + '/';
        // console.log('[SyncWorker] walkRemoteForTreeView Normalized path:', { normalizedRemotePath });

        const walk = async (currentPath: string, depth: number = 0) => {
            // Check recursion depth limit
            if (depth > maxDepth) {
                // console.warn('[SyncWorker] walkRemoteForTreeView Reach max recursion depth, skipping:', { currentPath, depth });
                return;
            }

            // Check if this path has already been visited (to prevent circular references)
            const normalizedCurrentPath = currentPath.replace(/\/+$/, '') || '/';
            if (visitedPaths.has(normalizedCurrentPath)) {
                // console.warn('[SyncWorker] walkRemoteForTreeView Circular reference detected, skipping:', { currentPath });
                return;
            }
            visitedPaths.add(normalizedCurrentPath);

            try {
                // console.log('[SyncWorker] walkRemoteForTreeView Getting directory contents:', { currentPath, depth });
                const response = await this.webdavClient!.getDirectoryContents(currentPath);
                // Handle potential ResponseDataDetailed type
                const entries = Array.isArray(response) ? response : response.data;
                // console.log('[SyncWorker] walkRemoteForTreeView Directory contents retrieved successfully, count:', entries.length);

                for (const entry of entries) {
                    // console.log('[SyncWorker] walkRemoteForTreeView Processing entry:', {
                    //     filename: entry.filename,
                    //     type: entry.type,
                    //     lastmod: entry.lastmod,
                    //     size: entry.size
                    // });

                    // Calculate relative path to the base path
                    let relativePath = entry.filename;
                    if (entry.filename.startsWith(normalizedRemotePath)) {
                        relativePath = entry.filename.substring(normalizedRemotePath.length);
                    } else if (entry.filename.startsWith(remotePath)) {
                        const baseLength = remotePath.endsWith('/') ? remotePath.length : remotePath.length + 1;
                        relativePath = entry.filename.substring(baseLength);
                    }

                    // Ensure relative path does not start with a slash
                    if (relativePath.startsWith('/')) {
                        relativePath = relativePath.substring(1);
                    }

                    // Add all entries (files and directories) to the list
                    const fileInfo = {
                        path: entry.filename, // Use full path, let treeview handle it
                        type: entry.type,
                        mtime: new Date(entry.lastmod).getTime(),
                        size: entry.size || 0
                    };

                    // console.log('[SyncWorker] walkRemoteForTreeView Adding entry:', {
                    //     path: fileInfo.path,
                    //     type: fileInfo.type,
                    //     mtime: fileInfo.mtime,
                    //     size: fileInfo.size
                    // });

                    files.push(fileInfo);

                    if (entry.type === 'directory') {
                        // Recursively process subdirectories
                        await walk(entry.filename, depth + 1);
                    }
                }
            } catch (error) {
                // Directory does not exist or access denied
                console.error('[SyncWorker] walkRemoteForTreeView Unable to access directory:', { currentPath, error, depth });
            } finally {
                // Remove from visited set after access, allowing other paths to be accessed
                visitedPaths.delete(normalizedCurrentPath);
            }
        };

        await walk(remotePath);
        // console.log('[SyncWorker] walkRemoteForTreeView Complete, total entries:', files.length);
        // console.log('[SyncWorker] walkRemoteForTreeView Entry list:', files.map(f => `${f.path} (${f.type})`));
        return files;
    }

    private async calculateSyncActions(
        localFiles: Array<{ path: string; mtime: number; size: number }>,
        remoteFiles: Array<{ path: string; mtime: number; size: number }>,
        direction: 'upload' | 'download' | 'two-way',
        syncStrategy: 'timestamp' | 'size' | 'both' | 'content' = 'timestamp',
        timeTolerance: number = TIME_TOLERANCE,
        enableSmartComparison: boolean = true,
        localBasePath: string,
        remoteBasePath: string,
        metadataMap?: SidecarDataMap
    ) {
        const actions: Array<{ type: 'upload' | 'download'; localPath: string; remotePath: string }> = [];
        const localMap = new Map(localFiles.map(f => [f.path, f]));
        const remoteMap = new Map(remoteFiles.map(f => [f.path, f]));

        // Process local files
        for (const localFile of localFiles) {
            const remoteFile = remoteMap.get(localFile.path);

            if (!remoteFile) {
                // Remote doesn't exist, need to upload
                if (direction === 'upload' || direction === 'two-way') {
                    actions.push({
                        type: 'upload',
                        localPath: localFile.path,
                        remotePath: localFile.path
                    });
                }
            } else {
                // Both exist, need to compare if sync is needed
                const fullLocalPath = path.join(localBasePath, localFile.path);
                const fullRemotePath = path.posix.join(remoteBasePath, localFile.path).replace(/\\/g, '/');

                const needsSync = await this.shouldSyncFile(
                    localFile,
                    remoteFile,
                    timeTolerance,
                    syncStrategy,
                    enableSmartComparison,
                    fullLocalPath,
                    fullRemotePath,
                    metadataMap
                );

                if (needsSync === 'upload' && (direction === 'upload' || direction === 'two-way')) {
                    actions.push({
                        type: 'upload',
                        localPath: localFile.path,
                        remotePath: localFile.path
                    });
                } else if (needsSync === 'download' && (direction === 'download' || direction === 'two-way')) {
                    actions.push({
                        type: 'download',
                        localPath: localFile.path,
                        remotePath: localFile.path
                    });
                }
            }
        }

        // Process remote files (only check cases where local doesn't exist)
        for (const remoteFile of remoteFiles) {
            const localFile = localMap.get(remoteFile.path);

            if (!localFile) {
                // Local doesn't exist, need to download
                if (direction === 'download' || direction === 'two-way') {
                    actions.push({
                        type: 'download',
                        localPath: remoteFile.path,
                        remotePath: remoteFile.path
                    });
                }
            }
            // Note: If local exists, it has already been processed in the loop above
        }

        return actions;
    }

    /**
     * Calculate MD5 hash of a local file
     */
    private async calculateFileHash(filePath: string): Promise<string> {
        const content = await fs.promises.readFile(filePath);
        return crypto.createHash('md5').update(content).digest('hex');
    }

    /**
     * Calculate MD5 hash of a remote file
     */
    private async calculateRemoteFileHash(remotePath: string): Promise<string> {
        if (!this.webdavClient) {
            throw new Error('WebDAV client not initialized');
        }

        const content = await this.webdavClient.getFileContents(remotePath) as Buffer;
        // If content is encrypted, decrypt it first
        const finalContent = this.encryptionKey ? this.decryptContent(content) : content;
        return crypto.createHash('md5').update(finalContent).digest('hex');
    }

    /**
     * Determine if two files need to be synchronized
     * @param localFile Local file info
     * @param remoteFile Remote file info
     * @param timeTolerance Time tolerance (milliseconds)
     * @returns 'upload' | 'download' | null
     */
    private async shouldSyncFile(
        localFile: { path: string; mtime: number; size: number },
        remoteFile: { path: string; mtime: number; size: number },
        timeTolerance: number,
        strategy: 'timestamp' | 'size' | 'both' | 'content' = 'timestamp',
        enableSmartComparison: boolean = true,
        localPath?: string,
        remotePath?: string,
        metadataMap?: SidecarDataMap
    ): Promise<'upload' | 'download' | null> {
        // Attempt to get more accurate time info from metadataMap
        let effectiveLocalMtime = localFile.mtime;
        let effectiveRemoteMtime = remoteFile.mtime;

        if (metadataMap && localFile.path) {
            const metadata = metadataMap[localFile.path];
            if (metadata && typeof metadata.mtime === 'number') {
                effectiveLocalMtime = metadata.mtime;
                console.log(`[SyncWorker] Using sidecar time info: ${localFile.path}, FS time: ${localFile.mtime}, sidecar time: ${metadata.mtime}`);
            }
        }

        // Create file objects using effective time
        const effectiveLocalFile = { ...localFile, mtime: effectiveLocalMtime };
        const effectiveRemoteFile = { ...remoteFile, mtime: effectiveRemoteMtime };

        switch (strategy) {
            case 'size':
                // Only compare based on file size
                if (effectiveLocalFile.size === effectiveRemoteFile.size) {
                    return null; // Size is the same, no sync needed
                }
                // Size is different, pick the one with the newer modification time
                return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';

            case 'timestamp':
                // Compare based on timestamp, and also ensure file size matches
                const timeDiff = Math.abs(effectiveLocalFile.mtime - effectiveRemoteFile.mtime);
                if (timeDiff <= timeTolerance) {
                    // Time difference is within tolerance, but still check if file size matches
                    if (effectiveLocalFile.size !== effectiveRemoteFile.size) {
                        // Size mismatch, pick the newer one
                        return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';
                    }
                    return null; // Both time and size match, no sync needed
                }
                return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';

            case 'content':
                // Compare based on content hash
                if (localPath && remotePath) {
                    try {
                        const localHash = await this.calculateFileHash(localPath);
                        const remoteHash = await this.calculateRemoteFileHash(remotePath);

                        if (localHash === remoteHash) {
                            return null; // Content is the same, no sync needed
                        }

                        // Content is different, pick the newer one
                        return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';
                    } catch (error) {
                        console.warn('Failed to calculate file hash, falling back to timestamp comparison:', error);
                        // Fallback to timestamp comparison
                        const timeDiff = Math.abs(effectiveLocalFile.mtime - effectiveRemoteFile.mtime);
                        if (timeDiff <= timeTolerance) {
                            return null;
                        }
                        return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';
                    }
                } else {
                    // No file path provided, fall back to size + timestamp comparison
                    if (effectiveLocalFile.size === effectiveRemoteFile.size) {
                        const timeDiff = Math.abs(effectiveLocalFile.mtime - effectiveRemoteFile.mtime);
                        if (timeDiff <= timeTolerance) {
                            return null;
                        }
                    }
                    return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';
                }

            case 'both':
            default:
                // Smart comparison algorithm: Combine size and timestamp
                if (enableSmartComparison) {
                    // First compare file size
                    if (effectiveLocalFile.size !== effectiveRemoteFile.size) {
                        // Size different, pick the newer one
                        return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';
                    }

                    // Size is the same, compare modification time (considering tolerance)
                    const timeDiff = Math.abs(effectiveLocalFile.mtime - effectiveRemoteFile.mtime);

                    if (timeDiff <= timeTolerance) {
                        // Time difference within tolerance, consider files identical, no sync needed
                        return null;
                    }

                    // Time difference exceeds tolerance, pick the newer one
                    return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';
                } else {
                    // Simple both strategy: sync if either size or timestamp is different
                    if (effectiveLocalFile.size !== effectiveRemoteFile.size) {
                        return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';
                    }
                    const timeDiff = Math.abs(effectiveLocalFile.mtime - effectiveRemoteFile.mtime);
                    if (timeDiff > timeTolerance) {
                        return effectiveLocalFile.mtime > effectiveRemoteFile.mtime ? 'upload' : 'download';
                    }
                    return null;
                }
        }
    }

    private async uploadFile(localPath: string, remotePath: string): Promise<void> {
        if (!this.webdavClient) {
            throw new Error('WebDAV client not initialized');
        }

        try {
            // Get local file stat info, preserve original modification time
            const localStat = await fs.promises.stat(localPath);
            const originalMtime = localStat.mtime;

            // Ensure remote parent directory exists
            const remoteDir = path.posix.dirname(remotePath);
            if (remoteDir !== '.' && remoteDir !== '/') {
                await this.ensureRemoteDirectory(remoteDir);
            }

            const content = await fs.promises.readFile(localPath);
            // If encryption key is set, encrypt the content
            const finalContent = this.encryptContent(content);
            await this.webdavClient!.putFileContents(remotePath, finalContent);

            // Try to set the modification time of the remote file
            try {
                const lastModified = originalMtime.toUTCString();
                await this.webdavClient!.customRequest(remotePath, {
                    method: 'PROPPATCH',
                    headers: {
                        'Content-Type': 'application/xml; charset=utf-8'
                    },
                    data: `<?xml version="1.0" encoding="utf-8" ?>
                    <D:propertyupdate xmlns:D="DAV:">
                        <D:set>
                            <D:prop>
                                <D:getlastmodified>${lastModified}</D:getlastmodified>
                            </D:prop>
                        </D:set>
                    </D:propertyupdate>`
                });
                console.log(`File uploaded successfully and modification time set: ${remotePath}, mtime: ${lastModified}`);
            } catch (proppatchError) {
                // If setting modification time fails, log a warning but don't treat it as upload failure
                console.warn(`File uploaded successfully but setting modification time failed: ${remotePath}`, proppatchError);
                console.log(`File uploaded successfully: ${remotePath}, local mtime: ${originalMtime.toISOString()}`);
            }
        } catch (error: any) {
            // Provide more detailed error information
            if (error.status === 403) {
                throw new Error(`Upload file permission denied: ${remotePath} (403 Forbidden) - Please check WebDAV account permissions and URL configuration`);
            } else if (error.status === 401) {
                throw new Error(`WebDAV authentication failed: ${remotePath} (401 Unauthorized) - Please check username and password`);
            } else if (error.status === 404) {
                throw new Error(`Remote path not found: ${remotePath} (404 Not Found) - Please check URL and path configuration`);
            } else {
                throw new Error(`Upload file failed: ${remotePath} - ${error.message || error}`);
            }
        }
    }

    private async downloadFile(remotePath: string, localPath: string): Promise<void> {
        if (!this.webdavClient) {
            throw new Error('WebDAV client not initialized');
        }

        const content = await this.webdavClient!.getFileContents(remotePath);

        // Ensure directory exists
        const dir = path.dirname(localPath);
        await fs.promises.mkdir(dir, { recursive: true });

        // If encryption key is set, decrypt the content
        const finalContent = this.decryptContent(content as Buffer);
        await fs.promises.writeFile(localPath, finalContent);
    }

    /**
     * Ensure remote directory exists
     */
    private async ensureRemoteDirectory(remotePath: string): Promise<void> {
        if (!this.webdavClient) {
            throw new Error('WebDAV client not initialized');
        }

        try {
            // Check if directory exists
            await this.webdavClient!.stat(remotePath);
        } catch (error: any) {
            // Directory doesn't exist, create it
            try {
                await this.webdavClient!.createDirectory(remotePath, { recursive: true });
            } catch (createError: any) {
                if (createError.status === 403) {
                    throw new Error(`Permission denied creating remote directory: ${remotePath} (403 Forbidden) - Please check if WebDAV account has directory creation permissions`);
                } else if (createError.status === 401) {
                    throw new Error(`WebDAV authentication failed: ${remotePath} (401 Unauthorized) - Please check username and password`);
                } else if (createError.status === 409) {
                    // 409 Conflict - Usually means parent directory doesn't exist or path conflict
                    throw new Error(`Directory creation conflict: ${remotePath} (409 Conflict) - Please check if parent directory exists or path is correct`);
                } else {
                    console.warn(`Failed to create remote directory ${remotePath}:`, createError);
                    // For other errors, log warning but continue execution
                }
            }
        }
    }

    private async handleFileRead(data: { filePath: string }): Promise<SyncResponse> {
        const content = await fs.promises.readFile(data.filePath, 'utf8');
        return {
            id: '',
            success: true,
            data: { content }
        };
    }

    private async handleFileWrite(data: { filePath?: string; content: string; accountId?: string; remotePath?: string; url?: string; username?: string; password?: string }): Promise<SyncResponse> {
        try {
            // If accountId and remotePath are provided, write to WebDAV
            if (data.accountId && data.remotePath) {
                console.log('[WebDAV-Worker] handleFileWrite - WebDAV write:', data.remotePath);

                // If WebDAV connection info is provided, initialize client
                if (data.url && data.username && data.password) {
                    const correctedUrl = this.validateAndCorrectWebDAVUrl(data.url);
                    this.webdavClient = createClient(correctedUrl, {
                        username: data.username,
                        password: data.password
                    });
                }

                if (!this.webdavClient) {
                    throw new Error('WebDAV client not initialized - missing connection info');
                }

                // Ensure remote directory exists
                const remoteDir = path.posix.dirname(data.remotePath);
                if (remoteDir !== '.' && remoteDir !== '/') {
                    await this.ensureRemoteDirectory(remoteDir);
                }

                // Convert content to Buffer and encrypt (if needed)
                const contentBuffer = Buffer.from(data.content, 'utf8');
                const finalContent = this.encryptContent(contentBuffer);

                // Write to WebDAV server
                await this.webdavClient.putFileContents(data.remotePath, finalContent);
                console.log('[WebDAV-Worker] handleFileWrite - WebDAV write successful:', data.remotePath);

                return {
                    id: '',
                    success: true,
                    data: { remotePath: data.remotePath }
                };
            }
            // Otherwise write to local file
            else if (data.filePath) {
                console.log('[WebDAV-Worker] handleFileWrite - Local write:', data.filePath);
                const dir = path.dirname(data.filePath);
                await fs.promises.mkdir(dir, { recursive: true });
                await fs.promises.writeFile(data.filePath, data.content, 'utf8');

                return {
                    id: '',
                    success: true,
                    data: { filePath: data.filePath }
                };
            } else {
                throw new Error('Either filePath or (accountId + remotePath) must be provided');
            }
        } catch (error: any) {
            console.error('[WebDAV-Worker] handleFileWrite error:', error);
            return {
                id: '',
                success: false,
                error: error.message || String(error)
            };
        }
    }

    private async handleFileList(data: { url?: string; username?: string; password?: string; dirPath: string }): Promise<SyncResponse> {
        try {
            let files: Array<{ path: string; mtime: number; size: number; type?: string }>;

            if (data.url && data.username && data.password) {
                // Handle remote WebDAV file list - use specialized treeview method
                this.webdavClient = createClient(data.url, {
                    username: data.username,
                    password: data.password
                });
                files = await this.walkRemoteForTreeView(data.dirPath);
            } else {
                // Handle local file list
                files = await this.walkLocal(data.dirPath);
            }

            return {
                id: '',
                success: true,
                data: { files }
            };
        } catch (error) {
            return {
                id: '',
                success: false,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    private async handleAccountLoad(data: { accountsPath: string }): Promise<SyncResponse> {
        try {
            const content = await fs.promises.readFile(data.accountsPath, 'utf8');
            const accounts = JSON.parse(content);
            return {
                id: '',
                success: true,
                data: { accounts }
            };
        } catch (error) {
            // File does not exist or parsing failed
            return {
                id: '',
                success: true,
                data: { accounts: [] }
            };
        }
    }

    private async handleAccountSave(data: { accountsPath: string; accounts: any[] }): Promise<SyncResponse> {
        const dir = path.dirname(data.accountsPath);
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(data.accountsPath, JSON.stringify(data.accounts, null, 2), 'utf8');
        return {
            id: '',
            success: true
        };
    }

    private async handleSetEncryptionKey(data: { key: string }): Promise<SyncResponse> {
        try {
            this.encryptionKey = data.key;
            return {
                id: '',
                success: true,
                data: { message: 'Encryption key set successfully' }
            };
        } catch (error: any) {
            return {
                id: '',
                success: false,
                error: error.message
            };
        }
    }

    private async handleWebDAVFileRead(data: {
        url: string;
        username: string;
        password: string;
        remotePath: string
    }): Promise<SyncResponse> {
        try {
            console.log('[SyncWorker] handleWebDAVFileRead starting:', {
                url: data.url,
                username: data.username,
                remotePath: data.remotePath
            });

            // Validate and correct URL format
            const correctedUrl = this.validateAndCorrectWebDAVUrl(data.url);
            console.log('[SyncWorker] URL corrected:', correctedUrl);

            // Use statically imported webdav module
            const webdavClient = createClient(correctedUrl, {
                username: data.username,
                password: data.password
            });

            console.log('[SyncWorker] WebDAV client created successfully, preparing to read file:', data.remotePath);

            // Check if file exists
            try {
                const stat = await webdavClient.stat(data.remotePath);
                console.log('[SyncWorker] File status:', stat);
            } catch (statError) {
                console.error('[SyncWorker] File does not exist or is not accessible:', statError);
                throw new Error(`File does not exist or is not accessible: ${data.remotePath}`);
            }

            // Read remote file content
            const content = await webdavClient.getFileContents(data.remotePath);
            console.log('[SyncWorker] File content read successfully, length:', (content as Buffer).length);

            // If encryption key is set, decrypt the content
            const finalContent = this.decryptContent(content as Buffer);
            console.log('[SyncWorker] Decryption complete, final content length:', finalContent.length);

            return {
                id: '',
                success: true,
                data: { content: finalContent.toString('utf8') }
            };
        } catch (error: any) {
            console.error('[SyncWorker] handleWebDAVFileRead error:', error);
            return {
                id: '',
                success: false,
                error: error instanceof Error ? error.message : String(error)
            };
        }
    }

    /**
     * Encrypt file content
     */
    private encryptContent(content: Buffer): Buffer {
        if (!this.encryptionKey) {
            return content; // If no key set, return content as is
        }

        const iv = crypto.randomBytes(16);
        const key = crypto.scryptSync(this.encryptionKey, 'salt', 32);
        const cipher = crypto.createCipheriv(this.algorithm, key, iv);

        const encrypted = Buffer.concat([cipher.update(content), cipher.final()]);
        const authTag = cipher.getAuthTag();

        // Return format: IV(16 bytes) + encrypted content + authTag(16 bytes)
        return Buffer.concat([iv, encrypted, authTag]);
    }

    /**
     * Decrypt file content
     */
    private decryptContent(encryptedContent: Buffer): Buffer {
        if (!this.encryptionKey) {
            return encryptedContent; // If no key set, return original content
        }

        try {
            // Check if content length is sufficient (IV + authTag + at least 1 byte of data)
            if (encryptedContent.length < 33) {
                return encryptedContent; // Probably not encrypted content, return as is
            }

            const iv = encryptedContent.slice(0, 16);
            const authTag = encryptedContent.slice(-16);
            const encrypted = encryptedContent.slice(16, -16);

            const key = crypto.scryptSync(this.encryptionKey, 'salt', 32);
            const decipher = crypto.createDecipheriv(this.algorithm, key, iv);
            decipher.setAuthTag(authTag);

            const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
            return decrypted;
        } catch (error) {
            // Decryption failed, probably not encrypted content or wrong key, return original content
            return encryptedContent;
        }
    }

    /**
     * Check and supplement missing remote sidecar files
     */
    private async ensureMissingSidecarFiles(
        remoteFiles: Array<{ path: string; mtime: number; size: number }>,
        remoteBasePath: string,
        sidecarSuffix: string,
        metadataMap: SidecarDataMap
    ): Promise<void> {
        if (!this.webdavClient) {
            throw new Error('WebDAV client not initialized');
        }

        // Get all remote sidecar file paths
        const remoteSidecarPaths = new Set<string>();
        const allRemoteFiles = await this.walkRemote(remoteBasePath);

        for (const file of allRemoteFiles) {
            if (file.path.endsWith(sidecarSuffix)) {
                // Infer original file path from sidecar file path
                const originalPath = file.path.slice(0, -sidecarSuffix.length);
                remoteSidecarPaths.add(originalPath);
            }
        }

        // Check each remote file for a corresponding sidecar file
        for (const remoteFile of remoteFiles) {
            if (!remoteSidecarPaths.has(remoteFile.path)) {
                // Missing sidecar for this remote file, need to supplement
                await this.createMissingSidecarFile(remoteFile.path, remoteBasePath, sidecarSuffix, metadataMap);
            }
        }
    }

    /**
     * Create sidecar data for a remote file that is missing one
     */
    private async createMissingSidecarFile(
        remoteFilePath: string,
        remoteBasePath: string,
        sidecarSuffix: string,
        metadataMap: SidecarDataMap
    ): Promise<void> {
        if (!this.webdavClient) {
            throw new Error('WebDAV client not initialized');
        }

        try {
            // Build remote path for the sidecar file
            const fullRemotePath = `${remoteBasePath}/${remoteFilePath}`.replace(/\/+/g, '/');
            const sidecarRemotePath = fullRemotePath + sidecarSuffix;

            // Check if metadataMap contains data for this file
            const sidecarData = metadataMap[remoteFilePath];

            let sidecarContent: any;

            if (sidecarData && isTrackedSidecarData(sidecarData)) {
                // Tracked file: use full sidecar data
                sidecarContent = {
                    ...sidecarData,
                    syncedAt: new Date().toISOString(),
                    version: '1.0'
                };
            } else if (sidecarData && isUntrackedSidecarData(sidecarData)) {
                // Untracked file: use full filesystem sidecar data
                sidecarContent = {
                    ...sidecarData,
                    syncedAt: new Date().toISOString(),
                    version: '1.0'
                };
            } else {
                // No sidecar data: create basic sidecar data
                sidecarContent = {
                    filePath: remoteFilePath,
                    syncedAt: new Date().toISOString(),
                    version: '1.0',
                    isTracked: false,
                    note: 'File not tracked by file tracking system'
                };
            }

            // Upload sidecar file
            const sidecarBuffer = Buffer.from(JSON.stringify(sidecarContent, null, 2), 'utf-8');
            const encryptedContent = this.encryptContent(sidecarBuffer);

            await this.webdavClient.putFileContents(sidecarRemotePath, encryptedContent);

            console.log(`[SyncWorker] ✓ Supplemented sidecar file for remote file ${remoteFilePath}`);

        } catch (error) {
            console.warn(`[SyncWorker] ⚠ Failed to create sidecar file for remote file ${remoteFilePath}:`, error);
            // Do not throw error to avoid affecting the main sync process
        }
    }
}

const worker = new SyncWorker();

if (parentPort) {
    parentPort.on('message', async (message: SyncMessage) => {
        const response = await worker.handleMessage(message);
        parentPort!.postMessage(response);
    });

    console.log(`✅ [${WORKER_NAME}] Ready - Waiting for sync tasks`);
}

export { SyncWorker, SyncMessage, SyncResponse };
