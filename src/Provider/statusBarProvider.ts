import * as vscode from 'vscode';
import * as path from 'path';
import { getFileByPath } from '../utils/tracker/globalFileTracking';
import { WordCountProvider } from './view/wordCountProvider';
import { WebDAVSyncStatusManager, WebDAVSyncStatusChangeEvent } from '../sync/webdavSyncStatusManager';

/**
 * Status Bar Provider - Displays writing statistics for the current document
 */
export class StatusBarProvider {
    private statusBarItem: vscode.StatusBarItem;
    private webdavStatusBarItem: vscode.StatusBarItem;
    private currentFilePath: string | undefined;
    private wordCountProvider: WordCountProvider;
    private webdavSyncStatusManager: WebDAVSyncStatusManager;
    private syncStatusDisposable: vscode.Disposable | undefined;

    constructor(wordCountProvider: WordCountProvider) {
        this.wordCountProvider = wordCountProvider;
        this.statusBarItem = vscode.window.createStatusBarItem(
            'andrea.writingStats', // Unique ID
            vscode.StatusBarAlignment.Left,
            100 // Priority, larger number means more to the left
        );
        this.statusBarItem.name = vscode.l10n.t('Writing Statistics');
        this.statusBarItem.command = 'AndreaNovelHelper.showCurrentFileStats';
        this.statusBarItem.tooltip = vscode.l10n.t('Click to view detailed writing statistics');

        // Create WebDAV sync status bar item
        this.webdavStatusBarItem = vscode.window.createStatusBarItem(
            'andrea.webdavSync', // Unique ID
            vscode.StatusBarAlignment.Left,
            99 // Slightly lower priority than writing stats
        );
        this.webdavStatusBarItem.name = vscode.l10n.t('WebDAV Sync');
        this.webdavStatusBarItem.command = 'andrea.webdav.syncNow';
        this.webdavStatusBarItem.tooltip = vscode.l10n.t('Click to start WebDAV sync');

        // Get WebDAV sync status manager instance
        this.webdavSyncStatusManager = WebDAVSyncStatusManager.getInstance();
    }

    /**
     * Activate status bar
     */
    activate(context: vscode.ExtensionContext): void {
        context.subscriptions.push(this.statusBarItem);
        context.subscriptions.push(this.webdavStatusBarItem);

        // Listen for editor switching
        context.subscriptions.push(
            vscode.window.onDidChangeActiveTextEditor(editor => {
                this.updateStatusBar(editor);
            })
        );

        // Periodically update status bar (for displaying real-time writing time)
        const updateInterval = setInterval(() => {
            this.updateStatusBar(vscode.window.activeTextEditor);
        }, 5000); // Update every 5 seconds

        context.subscriptions.push({
            dispose: () => clearInterval(updateInterval)
        });

        // Register commands
        context.subscriptions.push(
            vscode.commands.registerCommand('AndreaNovelHelper.showCurrentFileStats', () => {
                this.showDetailedStats();
            })
        );

        // Listen for WebDAV sync status changes
        this.syncStatusDisposable = this.webdavSyncStatusManager.onDidChangeStatus(
            (event: WebDAVSyncStatusChangeEvent) => {
                this.updateWebDAVStatusBar(event);
            }
        );
        context.subscriptions.push(this.syncStatusDisposable);

        // Initial update
        this.updateStatusBar(vscode.window.activeTextEditor);
        this.updateWebDAVStatusBar({ status: this.webdavSyncStatusManager.status });
    }

    /**
     * Update status bar
     */
    private async updateStatusBar(editor?: vscode.TextEditor): Promise<void> {
        if (!editor || editor.document.uri.scheme !== 'file') {
            this.statusBarItem.hide();
            this.currentFilePath = undefined;
            return;
        }

        const filePath = editor.document.uri.fsPath;
        this.currentFilePath = filePath;

        // Check if it's a supported file type
        const supportedLanguages = ['markdown', 'plaintext'];
        if (!supportedLanguages.includes(editor.document.languageId)) {
            this.statusBarItem.hide();
            return;
        }

        try {
            // Get file tracking data
            const fileMetadata = getFileByPath(filePath);

            if (!fileMetadata?.writingStats) {
                this.statusBarItem.text = `$(file-text) ${vscode.l10n.t('New Document')}`;
                this.statusBarItem.show();
                return;
            }

            const stats = fileMetadata.writingStats;

            // Calculate display data
            const totalMinutes = Math.round(stats.totalMillis / 60000);
            const totalHours = Math.floor(totalMinutes / 60);
            const remainingMinutes = totalMinutes % 60;

            // Format time display
            let timeText = '';
            if (totalHours > 0) {
                timeText = `${totalHours}h${remainingMinutes}m`;
            } else if (totalMinutes > 0) {
                timeText = `${totalMinutes}m`;
            } else {
                timeText = '<1m';
            }

            const textStats = await this.wordCountProvider.getFileStats(filePath);
            const wcExclude = textStats?.total ?? 0;
            const wcInclude = (textStats as any)?.nonWSChars ?? 0;
            const wcNonWSNoPunct = (textStats as any)?.nonWSNoPunct ?? wcExclude;
            const primaryUnit = vscode.workspace.getConfiguration('AndreaNovelHelper.wordCount').get<string>('primaryUnit', 'excludePunct');
            const wordCount = primaryUnit === 'includePunct' ? wcInclude : (primaryUnit === 'nonWSNoPunct' ? wcNonWSNoPunct : wcExclude);

            // Calculate "average speed" (based on characters added and total duration)
            let realCPM = 0;
            if (stats.totalMillis > 0) {
                const totalMinutesFloat = stats.totalMillis / 60000;
                const added = typeof stats.charsAdded === 'number' ? stats.charsAdded : 0;
                realCPM = Math.round(added / totalMinutesFloat);
            }
            const bucketSizeMs = vscode.workspace.getConfiguration('AndreaNovelHelper.timeStats').get<number>('bucketSizeMs', 60000) ?? 60000;
            let peakCPM = 0;
            if (Array.isArray(stats.buckets) && stats.buckets.length) {
                for (const b of stats.buckets) {
                    const cpm = Math.round((b.charsAdded * 60000) / bucketSizeMs);
                    if (cpm > peakCPM) { peakCPM = cpm; }
                }
            }
            const realCPH = realCPM * 60;
            const peakCPH = peakCPM * 60;

            // Build status bar text
            const md = new vscode.MarkdownString(undefined, true);
            md.isTrusted = true;
            md.appendMarkdown([
                `**${vscode.l10n.t('Current Word Count (excluding punctuation)')}**: ${wcExclude}`,
                `**${vscode.l10n.t('Current Word Count (including punctuation)')}**: ${wcInclude}`,
                `**${vscode.l10n.t('Writing Time')}**: ${timeText}`,
                `**${vscode.l10n.t('Average Speed')}**: ${realCPM} ${vscode.l10n.t('words/min')} | ${realCPH} ${vscode.l10n.t('words/hour')}`,
                `**${vscode.l10n.t('Peak Speed')}**: ${peakCPM} ${vscode.l10n.t('words/min')} | ${peakCPH} ${vscode.l10n.t('words/hour')}`
            ].join('\n\n'));
            this.statusBarItem.tooltip = md;
            const wcCfg = vscode.workspace.getConfiguration('AndreaNovelHelper.wordCount');
            const speedUnit = wcCfg.get<string>('statusBar.speedUnit', 'cpm');
            const modeRaw = wcCfg.get<string>('statusBar.mode', 'detailed');
            const compactFallback = wcCfg.get<boolean>('statusBar.compact', false) ?? false;
            const mode = modeRaw || (compactFallback ? 'compact' : 'detailed');
            const speedText = speedUnit === 'cph' ? `${realCPH}/h` : `${realCPM}/m`;
            if (mode === 'compact') {
                this.statusBarItem.text = `$(file-text) ${wordCount}字`;
            } else if (mode === 'semi') {
                this.statusBarItem.text = `$(file-text) ${wordCount}${vscode.l10n.t('words')} | ${vscode.l10n.t('Speed')}:${speedText}`;
            } else {
                this.statusBarItem.text = `$(file-text) ${timeText} | ${wordCount}${vscode.l10n.t('words')} | ${vscode.l10n.t('Speed')}:${speedText}`;
            }
            this.statusBarItem.show();

        } catch (error) {
            console.error('Failed to update status bar:', error);
            this.statusBarItem.text = `$(warning) ${vscode.l10n.t('Stats Error')}`;
            this.statusBarItem.show();
        }
    }

    /**
     * Get file word count (using WordCountProvider's logic)
     */
    private async getFileWordCount(filePath: string): Promise<number> {
        try {
            return await this.wordCountProvider.getFileWordCount(filePath);
        } catch (error) {
            console.error('Failed to get word count:', error);
            return 0;
        }
    }

    /**
     * Show detailed statistics
     */
    private async showDetailedStats(): Promise<void> {
        if (!this.currentFilePath) {
            vscode.window.showInformationMessage(vscode.l10n.t('No active document'));
            return;
        }

        const fileMetadata = getFileByPath(this.currentFilePath);

        if (!fileMetadata?.writingStats) {
            vscode.window.showInformationMessage(vscode.l10n.t('No writing statistics data for this document yet'));
            return;
        }

        const stats = fileMetadata.writingStats;
        const wordCount = await this.getFileWordCount(this.currentFilePath);

        // Calculate detailed statistics
        const totalMinutes = Math.round(stats.totalMillis / 60000);
        const totalHours = Math.floor(totalMinutes / 60);
        const remainingMinutes = totalMinutes % 60;

        let timeText = '';
        if (totalHours > 0) {
            timeText = vscode.l10n.t('{0} hours {1} minutes', totalHours, remainingMinutes);
        } else {
            timeText = vscode.l10n.t('{0} minutes', totalMinutes);
        }

        let realCPM = 0;
        if (stats.totalMillis > 0) {
            const totalMinutesFloat = stats.totalMillis / 60000;
            const added = typeof stats.charsAdded === 'number' ? stats.charsAdded : 0;
            realCPM = Math.round(added / totalMinutesFloat);
        }
        const bucketSizeMs = vscode.workspace.getConfiguration('AndreaNovelHelper.timeStats').get<number>('bucketSizeMs', 60000) ?? 60000;
        let peakCPM = 0;
        if (Array.isArray(stats.buckets) && stats.buckets.length) {
            for (const b of stats.buckets) {
                const cpm = Math.round((b.charsAdded * 60000) / bucketSizeMs);
                if (cpm > peakCPM) { peakCPM = cpm; }
            }
        }
        const realCPH = realCPM * 60;
        const peakCPH = peakCPM * 60;

    const fileName = path.basename(this.currentFilePath);

        const message = [
            `${vscode.l10n.t('Document')}: ${fileName}`,
            ``,
            `📝 ${vscode.l10n.t('Current Word Count')}: ${wordCount} ${vscode.l10n.t('words')}`,
            `⏱️ ${vscode.l10n.t('Writing Time')}: ${timeText}`,
            `🏃 ${vscode.l10n.t('Average Speed')}: ${realCPM} ${vscode.l10n.t('words/min')} | ${realCPH} ${vscode.l10n.t('words/hour')}`,
            `🚀 ${vscode.l10n.t('Peak Speed')}: ${peakCPM} ${vscode.l10n.t('words/min')} | ${peakCPH} ${vscode.l10n.t('words/hour')}`,
            `📊 ${vscode.l10n.t('Writing Sessions')}: ${stats.sessionsCount} ${vscode.l10n.t('times')}`,
            ``,
            `📈 ${vscode.l10n.t('Edit Statistics')}:`,
            `  ${vscode.l10n.t('Characters Added')}: ${stats.charsAdded}`,
            `  ${vscode.l10n.t('Characters Deleted')}: ${stats.charsDeleted}`,
            `  ${vscode.l10n.t('Net Characters Added')}: ${stats.charsAdded - stats.charsDeleted}`
        ].join('\n');

        vscode.window.showInformationMessage(message, { modal: true });
    }

    /**
     * Update WebDAV sync status bar
     */
    private updateWebDAVStatusBar(event: WebDAVSyncStatusChangeEvent): void {
        if (event.status === 'syncing') {
            // Show spinning animation and sync status
            this.webdavStatusBarItem.text = `$(sync~spin) ${vscode.l10n.t('WebDAV Syncing')}`;
            this.webdavStatusBarItem.tooltip = event.message || vscode.l10n.t('Syncing WebDAV files...');

            // If there is progress info, show progress
            if (event.progress) {
                const percentage = Math.round((event.progress.current / event.progress.total) * 100);
                this.webdavStatusBarItem.text = `$(sync~spin) ${vscode.l10n.t('WebDAV Syncing')} ${percentage}%`;
                this.webdavStatusBarItem.tooltip = `${event.message || vscode.l10n.t('Syncing WebDAV files...')} (${event.progress.current}/${event.progress.total})`;
            }
        } else {
            // Idle state, show static icon
            this.webdavStatusBarItem.text = '$(cloud) WebDAV';
            this.webdavStatusBarItem.tooltip = vscode.l10n.t('Click to start WebDAV sync');
        }

        this.webdavStatusBarItem.show();
    }

    /**
     * Manually refresh status bar
     */
    public refresh(): void {
        this.updateStatusBar(vscode.window.activeTextEditor);
        this.updateWebDAVStatusBar({ status: this.webdavSyncStatusManager.status });
    }

    /**
     * Dispose resources
     */
    dispose(): void {
        this.statusBarItem.dispose();
        this.webdavStatusBarItem.dispose();
        this.syncStatusDisposable?.dispose();
    }
}
