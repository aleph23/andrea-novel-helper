import * as vscode from 'vscode';
import { getTrackingStats, getAllTrackedFiles, getTrackingStatus } from '../utils/tracker/globalFileTracking';
import { getFileTracker } from '../utils/tracker/fileTracker';
import * as fs from 'fs';
import * as path from 'path';
import { DatabaseFactory } from '../database/DatabaseFactory';

/** ===== Path tools: maintain the same "relative key" specification as data manager ===== */
function normCase(p: string) { return process.platform === 'win32' ? p.toLowerCase() : p; }
function toPosix(p: string) { return p.replace(/\\/g, '/'); }

/** Calculate "relative key": relative to workspaceRoot, separator POSIX, lowercase under Win; return absolute (POSIX) if not in workspace */
function relKey(absPath: string, workspaceRoot: string): string {
    const root = path.resolve(workspaceRoot);
    const abs = path.resolve(absPath);
    let rel = path.relative(root, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
        const canon = toPosix(abs);
        return process.platform === 'win32' ? canon.toLowerCase() : canon;
    }
    rel = toPosix(rel);
    return process.platform === 'win32' ? rel.toLowerCase() : rel;
}

/** Restore absolute path using relative key (if the key itself is absolute/contains drive letter/UNC, then convert back as-is with local separator) */
function absFromKey(key: string, workspaceRoot: string): string {
    const localish = key.replace(/\//g, path.sep);
    if (path.isAbsolute(localish) || /^[a-z]:[\\/]/i.test(localish) || localish.startsWith('\\\\')) {
        return path.resolve(localish);
    }
    return path.resolve(path.join(workspaceRoot, localish));
}

/** Is located in .git/ */
function isInGit(absPath: string, workspaceRoot: string): boolean {
    const gitDir = path.resolve(path.join(workspaceRoot, '.git'));
    const p = path.resolve(absPath);
    return p === gitDir || p.startsWith(gitDir + path.sep);
}

/** Is located in the extension's shard directory novel-helper/.anh-fsdb/ */
function isInFsdb(absPath: string, workspaceRoot: string): boolean {
    const fsdb = path.resolve(path.join(workspaceRoot, 'novel-helper', '.anh-fsdb'));
    const p = path.resolve(absPath);
    return p === fsdb || p.startsWith(fsdb + path.sep);
}

/** Display relative path in statistical reports (tolerate case differences) */
function displayRel(absOrRel: string, workspaceRoot: string): string {
    try {
        const abs = path.isAbsolute(absOrRel) || /^[a-z]:[\\/]/i.test(absOrRel) ? absOrRel : absFromKey(absOrRel, workspaceRoot);
        return toPosix(path.relative(path.resolve(workspaceRoot), path.resolve(abs)));
    } catch { return absOrRel; }
}

/** ===== Existing command: show statistics ===== */
export async function showFileTrackingStats(): Promise<void> {
    const status = getTrackingStatus();
    const stats = getTrackingStats();

    if (!status.isActive || !stats) {
        vscode.window.showInformationMessage('File tracking not active or no data');
        return;
    }

    const files = getAllTrackedFiles();
    const wsRoot = status.workspaceRoot || '';

    const report = [
        '# File Tracking Statistics Report',
        '',
        `**Workspace Root**: ${wsRoot}`,
        `**Tracking Status**: ${status.isActive ? '✅ Active' : '❌ Inactive'}`,
        `**Last Updated**: ${new Date(stats.lastUpdated).toLocaleString()}`,
        '',
        '## File Statistics',
        `- **Total Files**: ${stats.totalFiles}`,
        `- **Total Size**: ${formatFileSize(stats.totalSize)}`,
        '',
        '## Distribution by File Type',
        ...Object.entries(stats.filesByExtension).map(([ext, count]) =>
            `- **${ext || 'No extension'}**: ${count} files`
        ),
        '',
        '## Recently Modified Files (Top 10)',
        ...files
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, 10)
            .map(file => {
                const rel = displayRel(file.filePath, wsRoot);
                const lastModified = new Date(file.updatedAt).toLocaleString();
                const sizeStr = formatFileSize(file.size);
                const heading = file.maxHeading ? ` - "${file.maxHeading}"` : '';
                return `- \`${rel}\` (${sizeStr}, ${lastModified})${heading}`;
            }),
        '',
        '## Writing Statistics (Files with data)',
        ...files
            .filter(f => f.writingStats && f.writingStats.totalMillis > 0)
            .sort((a, b) => (b.writingStats?.totalMillis || 0) - (a.writingStats?.totalMillis || 0))
            .slice(0, 10)
            .map(file => {
                const rel = displayRel(file.filePath, wsRoot);
                const s = file.writingStats!;
                const minutes = Math.floor(s.totalMillis / 60000);
                return `- \`${rel}\`: ${minutes} minutes, ${s.averageCPM} CPM, ${s.sessionsCount} sessions`;
            })
    ].join('\n');

    const doc = await vscode.workspace.openTextDocument({ content: report, language: 'markdown' });
    await vscode.window.showTextDocument(doc, { preview: false });
}

/** ===== Existing command: Clean up missing files (Retained) ===== */
export async function cleanupMissingFiles(): Promise<void> {
    const tracker = getFileTracker();
    if (!tracker) {
        vscode.window.showWarningMessage('File tracker not initialized');
        return;
    }

    try {
        const dataManager = tracker.getDataManager();
        const removedFiles = await dataManager.cleanupMissingFiles();
        if (removedFiles.length > 0) {
            vscode.window.showInformationMessage(`Cleaned up ${removedFiles.length} non-existent file records`);
        } else {
            vscode.window.showInformationMessage('No files found that need cleaning');
        }
    } catch (error) {
        vscode.window.showErrorMessage(`Error cleaning files: ${error}`);
    }
}

/** ===== Existing command: Export data (Show path more stably) ===== */
export async function exportTrackingData(): Promise<void> {
    const files = getAllTrackedFiles();
    const stats = getTrackingStats();
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

    if (!stats || !ws) {
        vscode.window.showWarningMessage('No tracking data to export or no workspace open');
        return;
    }

    const exportData = {
        exportTime: new Date().toISOString(),
        stats,
        files: files.map(file => ({
            uuid: file.uuid,
            fileName: file.fileName,
            fileExtension: file.fileExtension,
            size: file.size,
            maxHeading: file.maxHeading,
            writingStats: file.writingStats,
            createdAt: new Date(file.createdAt).toISOString(),
            updatedAt: new Date(file.updatedAt).toISOString(),
            relPath: displayRel(file.filePath, ws)   // Added: Export relative path, convenient for cross-machine alignment
        }))
    };

    const exportPath = path.join(ws, 'novel-helper', `file-tracking-export-${Date.now()}.json`);
    try {
        await fs.promises.writeFile(exportPath, JSON.stringify(exportData, null, 2), 'utf8');
        vscode.window.showInformationMessage(`Data exported to: ${exportPath}`);
        try { await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(exportPath)); } catch { /* ignore */ }
    } catch (error) {
        vscode.window.showErrorMessage(`Export failed: ${error}`);
    }
}

/** ===== New command: Open JSON shard for the current file ===== */
export async function openShardForFile(target?: vscode.Uri | { resourceUri?: vscode.Uri } | string): Promise<void> {
    const configBackend = DatabaseFactory.getCurrentBackendType();
    if (configBackend !== 'json') {
        vscode.window.showInformationMessage('The current database backend is not JSON, no shard found.');
        return;
    }

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
        vscode.window.showWarningMessage('Workspace not found, cannot locate shard.');
        return;
    }

    const candidate =
        (target as any)?.fsPath ||
        (target as any)?.resourceUri?.fsPath ||
        (typeof target === 'string' ? target : undefined) ||
        vscode.window.activeTextEditor?.document.uri.fsPath;

    if (!candidate) {
        vscode.window.showWarningMessage('Please select a file first or activate a file in the editor.');
        return;
    }

    const filePath = path.resolve(candidate);
    const tracker = getFileTracker();
    if (!tracker) {
        vscode.window.showWarningMessage('File tracker not initialized, cannot locate shard.');
        return;
    }

    const uuid = tracker.getFileUuid(filePath);
    if (!uuid) {
        vscode.window.showWarningMessage('Current file is not being tracked, corresponding shard not found.');
        return;
    }

    const shardPath = path.join(workspaceRoot, 'novel-helper', '.anh-fsdb', uuid.slice(0, 2), `${uuid}.json`);
    if (!fs.existsSync(shardPath)) {
        vscode.window.showWarningMessage('Corresponding shard file not found (it might be that cache hasn\'t flushed to disk or it has been cleaned).');
        return;
    }

    try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(shardPath));
        await vscode.window.showTextDocument(doc, { preview: false });
    } catch (e: any) {
        vscode.window.showErrorMessage(`Failed to open shard: ${e?.message || e}`);
    }
}

/** ===== New command: Path migration (Index normalization + auto remove .git / .anh-fsdb + memory map refresh) ===== */
export async function migrateTrackingPaths(): Promise<void> {
    const tracker = getFileTracker();
    const status = getTrackingStatus();
    if (!tracker || !status.workspaceRoot) {
        vscode.window.showWarningMessage('File tracker not initialized or no workspace');
        return;
    }
    const wsRoot = status.workspaceRoot;
    const dm: any = tracker.getDataManager(); // Use any here to access internal fields, keeping consistency with existing GC writing method

    const indexPath = path.join(wsRoot, 'novel-helper', '.anh-fsdb', 'index.json');
    let idxChanged = false;
    let removedByIndex = 0;

    // 1) Migrate p in index.json to relative key; and remove .git / .anh-fsdb
    try {
        if (fs.existsSync(indexPath)) {
            const raw = await fs.promises.readFile(indexPath, 'utf8');
            const json = JSON.parse(raw);
            const entries = Array.isArray(json?.entries) ? json.entries : (Array.isArray(json?.files) ? json.files : []);
            const out: any[] = [];

            for (const ent of entries) {
                if (!ent || typeof ent !== 'object') { continue; }
                const u = ent.u; const p = ent.p; const d = ent.d;
                if (!u || !p) { continue; }

                // Compatibility: p might be absolute or historical relative; both are converted to absolute first before calculating relative key
                const abs = absFromKey(String(p), wsRoot);
                if (isInGit(abs, wsRoot) || isInFsdb(abs, wsRoot)) {
                    idxChanged = true;
                    removedByIndex++;
                    continue; // Directly remove from index
                }
                const rel = relKey(abs, wsRoot);
                if (p !== rel) { idxChanged = true; }
                out.push({ u, p: rel, d: d ? 1 : 0 });
            }

            if (idxChanged) {
                const next = { version: String(json?.version || '') || (dm?.DB_VERSION ? dm.DB_VERSION + '+idx1' : '1.0.0+idx1'), lastUpdated: Date.now(), entries: out };
                await fs.promises.writeFile(indexPath, JSON.stringify(next), 'utf8');
            }
        }
    } catch (e) {
        vscode.window.showWarningMessage(`Migration of index.json failed: ${e}`);
    }

    // 2) Refresh memory pathToUuid (unify relative keys; simultaneously exclude .git / .anh-fsdb)
    try {
        const orig: Record<string, string> = (dm?.database?.pathToUuid || {}) as Record<string, string>;
        const next: Record<string, string> = {};
        let removedByMap = 0, migratedKeys = 0;

        for (const [key, uuid] of Object.entries(orig)) {
            const abs = absFromKey(key, wsRoot);
            if (isInGit(abs, wsRoot) || isInFsdb(abs, wsRoot)) {
                // Internal directory: remove and attempt to clean shard files
                removedByMap++;
                try {
                    const shardDir = path.join(wsRoot, 'novel-helper', '.anh-fsdb', String(uuid).slice(0, 2));
                    const shard = path.join(shardDir, `${uuid}.json`);
                    if (fs.existsSync(shard)) { await fs.promises.unlink(shard).catch(() => {}); }
                } catch { /* ignore */ }
                continue;
            }
            const rel = relKey(abs, wsRoot);
            if (rel !== key) { migratedKeys++; }
            next[rel] = uuid;
        }

        if (removedByMap || migratedKeys) {
            dm.database.pathToUuid = next;
            dm.markChanged();
            dm.scheduleSave();
        }

        vscode.window.showInformationMessage(
            `Path migration complete: Index changed=${idxChanged ? 'Yes' : 'No'}, Removed (Index)=${removedByIndex}, Removed (Map)=${removedByMap}, Migrated Keys=${migratedKeys}`
        );
    } catch (e) {
        vscode.window.showErrorMessage(`Refreshing memory mapping failed: ${e}`);
    }
}

/** ===== Existing command: GC (Enhanced: auto remove .git and .anh-fsdb; corrected absolute path judgment) ===== */
export async function gcFileTracking(): Promise<void> {
    const tracker = getFileTracker();
    const status = getTrackingStatus();
    if (!tracker || !status.workspaceRoot) {
        vscode.window.showWarningMessage('File tracker not initialized or no workspace');
        return;
    }
    const wsRoot = status.workspaceRoot;
    const dm: any = tracker.getDataManager();
    const allKeys: string[] = Object.keys(dm?.database?.pathToUuid || {});

    if (allKeys.length === 0) {
        vscode.window.showInformationMessage('Tracking database is empty');
        return;
    }

    let removed: string[] = [];
    let checked = 0;

    const start = Date.now();
    await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: 'File Tracking GC',
        cancellable: true
    }, async (progress, token) => {
        for (let i = 0; i < allKeys.length; i++) {
            if (token.isCancellationRequested) { break; }
            const key = allKeys[i];
            const abs = absFromKey(key, wsRoot);

            // Exclude internal directories and .git first
            if (isInGit(abs, wsRoot) || isInFsdb(abs, wsRoot)) {
                const uuid = dm.database.pathToUuid[key];
                if (uuid) { delete dm.database.files[uuid]; }
                delete dm.database.pathToUuid[key];
                removed.push(key);

                // Clear shard (optional)
                try {
                    const shardDir = path.join(wsRoot, 'novel-helper', '.anh-fsdb', String(uuid).slice(0, 2));
                    const shard = path.join(shardDir, `${uuid}.json`);
                    if (fs.existsSync(shard)) { await fs.promises.unlink(shard).catch(() => {}); }
                } catch { /* ignore */ }

                if (i % 50 === 0) {
                    progress.report({ message: `Cleaning internal/version control directories ${removed.length}`, increment: (50 / allKeys.length) * 100 });
                }
                continue;
            }

            // Normal file existence check
            try {
                await fs.promises.access(abs);
            } catch {
                const uuid = dm.database.pathToUuid[key];
                if (uuid) { delete dm.database.files[uuid]; }
                delete dm.database.pathToUuid[key];
                removed.push(key);
            }

            checked++;
            if (i % 50 === 0) {
                progress.report({ message: `Checking ${i}/${allKeys.length}`, increment: (50 / allKeys.length) * 100 });
            }
        }

        if (removed.length) {
            dm.markChanged();
            dm.scheduleSave();
        }
    });

    const dur = Date.now() - start;
    if (removed.length) {
        vscode.window.showInformationMessage(`GC complete: Removed ${removed.length} items, took ${dur}ms`);
    } else {
        vscode.window.showInformationMessage(`GC complete: No expired entries, took ${dur}ms`);
    }
}

/** ===== Helper: file size formatting ===== */
function formatFileSize(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB'];
    let size = bytes;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
        size /= 1024;
        unitIndex++;
    }
    return `${size.toFixed(1)} ${units[unitIndex]}`;
}
