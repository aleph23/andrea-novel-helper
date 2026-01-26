/* eslint-disable curly */
/* eslint-disable @typescript-eslint/no-var-requires */
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import { Role } from './extension';
import { getSupportedLanguages, getSupportedExtensions, loadRoles, isHugeFile } from './utils/utils';
import { initAutomaton, updateDecorations } from './events/updateDecorations';
import { registerWordCountPlainTextCommands, WordCountProvider } from './Provider/view/wordCountProvider';
import { WordCountOrderManager } from './utils/Order/wordCountOrder';
import { ensureRegisterOpenWith } from './commands/openWith';
import ensureRegisterOpenFileAt from './commands/openFileAt';
import { initAhoCorasickManager } from './utils/AhoCorasick/ahoCorasickManager';

import { addRoleFromSelection } from './commands/addRuleFormSelection';
import { addSensitiveCmd_obj } from './commands/addSensitiveWord';
import { addVocabulary } from './commands/addVocabulary';
import { refreshRoles } from './commands/refreshRoles';
import { OutlineFSProvider } from './Provider/fileSystem/outlineFSProvider';
import { openDoubleOutline } from './commands/openDoubleOutline';
import { openOutlinePicker } from './commands/openOutlinePicker';
import { redirectOutlineHere } from './commands/redirectOutlineHere';
import { refreshOpenOutlines } from './events/refreshOpenOutlines';
import { MemoryOutlineFSProvider } from './Provider/fileSystem/MemoryOutlineFSProvider';
import { registerLanguageFeatures } from './languageServices/gateway';
import { registerPackageManagerView } from './Provider/view/packageManagerView';
import { registerRoleTreeView } from './Provider/view/roleTreeView';
import { registerDocRolesTreeView } from './Provider/view/docRolesTreeView';
import { registerDocRolesExplorerView } from './Provider/view/docRolesExplorerView';
import { StatusBarProvider } from './Provider/statusBarProvider';
import { AutoScrollProvider } from './Provider/autoScrollProvider';
import { activateMarkdownToolbar, deactivateMarkdownToolbar } from './Provider/markdownToolbar';
import { activateTimeStats, deactivateTimeStats } from './timeStats';
import { activateHeatmap, deactivateHeatmap } from './heatmap/heatmapProvider';
import { initializeGlobalFileTracking, registerFileChangeCallback, unregisterFileChangeCallback, FileChangeEvent, getTrackedFileList, cleanAbsolutePathEntries } from './utils/tracker/globalFileTracking';
import { setCutClipboard } from './utils/WordCount/wordCountCutHelper';
import { getFileTracker } from './utils/tracker/fileTracker';
import { showFileTrackingStats, cleanupMissingFiles, exportTrackingData, gcFileTracking, openShardForFile } from './commands/fileTrackingCommands';
import { checkGitConfigAndGuide, registerGitConfigCommand, registerGitDownloadTestCommand, registerGitSimulateNoGitCommand } from './utils/Git/gitConfigWizard';
import { projectInitWizardRunning, registerProjectInitWizard } from './wizard/projectInitWizard';
import { clearAllRoleMatchCache } from './context/roleAsyncShared';
import { initializeRoleUsageStore, disposeRoleUsageStore, renameRoleUsageDirectory, deleteRoleUsageDirectory, clearRoleUsageIndex, updateRoleUsageFromDocument } from './context/roleUsageStore';
import { collectRoleUsageRanges } from './utils/roleUsageCollector';
import { createRoleUsageIndexer } from './roleUsage/roleUsageIndexer';
import { registerSetupWizardCommands } from './wizard/setupWalkthrough';
import { maybePromptProjectInit } from './wizard/workspaceInitCheck';
import { registerMissingRolesBootstrap } from './commands/missingRolesBootstrap';
import { PreviewManager, registerPreviewPane, stopAllPreviewTTS } from './Provider/view/previewPane';
import { registerCommentsFeature } from './comments/controller';
import { CommentsPanelSidebarProvider } from './Provider/view/commentsPanelSidebar';
import { TypstMemoryProvider } from './Provider/fileSystem/TypstMemoryProvider';
import { registerAutoPairs } from './typeset/autoPairs';
import { registerSmartEnter } from './typeset/smartEnter';
import { forwardEnterToMaioOrNative, refreshMaioAvailability, hasMaioAvailability } from './typeset/core/maioRoute';
import { registerFormat, registerFormatWithBlanks } from './typeset/format';
import { registerLayoutStatusBar } from './typeset/layoutStatusBar';
import { registerQuickSettings } from './typeset/quickSettings';
import { registerFontManager } from './typeset/fontManager';
import { registerContextKeys } from './typeset/contextKeys';
import { registerEnsureEnterOverridesCommand } from './keybindings/ensureEnterOverride';
import { registerTypoFeature } from './typo/typoService';
import { registerTypoQuickSettings } from './typo/typoQuickSettings';
import { registerTypstExport } from './commands/typstExport'
import { registerExplorerTypstExport } from './commands/explorerTypstExport'
import { registerTypstPreviewCommands, setTypstPreviewStatusBar } from './commands/typstPreview'
import { TypstPreviewStatusBar } from './Provider/typstPreviewStatusBar'
import { templateRegistry } from './typst/templateRegistry'
import { setTypstFS } from './typst/exportService'
import * as os from 'os'
import { registerWordCountTypstExport } from './commands/wordCountTypstExport'
import { registerWordCountClipboard } from './commands/wordCountClipboard'
import { registerDefCompletions } from './language/defCompletion'
import { registerNativeModuleCheckup } from './utils/nativeModuleLoader';

import {registerRoleCardManager as roleCardManagerActivate} from './Provider/view/roleCradManager/roleCardManager';
import {activate as registerRoleCardEditor} from './Provider/editor/RoleJson5EditorProvider';
import {activate as registerRelationshipEditor} from './Provider/editor/RelationshipJson5EditorProvider';
import {activate as registerTimelineEditor} from './Provider/editor/TimelineJson5EditorProvider';
import { registerRelationshipCommands } from './commands/relationshipCommands';
import { registerOpenRoleSource } from './commands/openRoleSource';
import { setWordCounterContext, setWordCounterGitGuard } from './utils/WordCount/asyncWordCounter';
import { setAsyncRoleMatcherContext } from './utils/asyncRoleMatcher';
import { registerDatabaseCommands } from './commands/databaseCommands';
import { WebDAVAccountManager } from './sync/accountManager';
import { WebDAVSyncService } from './sync/webdavSync';
import { registerWebDAVPanel } from './Provider/view/webdavPanel';
import { registerWebDAVTreeView } from './Provider/view/webdavTreeView';
import { registerScriptRunnerView } from './Provider/view/scriptRunnerView';
import { registerCommentsTreeView } from './Provider/view/commentsTreeView';
import { WebDAVFileSystemProvider } from './Provider/fileSystem/webdavFileSystemProvider';
import { AutoGitService } from './sync/autoGitService';
import { registerAutoGitTreeView } from './Provider/view/autoGitTreeView';
import { initI18n } from './utils/i18n';
import { ProjectConfigManager } from './projectConfig/projectConfigManager';
import { ProjectConfigLinter } from './projectConfig/projectConfigLinter';
import { registerNameGeneratorCommands } from './commands/nameGeneratorCommands';
import { ProjectConfigDecorator } from './projectConfig/projectConfigDecorator';
import { ProjectConfigCompletionProvider } from './projectConfig/projectConfigCompletionProvider';
import { SmartTabGroupLockManager } from './utils/smartTabGroupLock';
import { SmartTabGroupLockStatusBar } from './utils/smartTabGroupLockStatusBar';
import { createCirclePackingDataProvider } from './data/circlePackingDataProvider';
import { registerRoleUsageIndexCommands } from './commands/roleUsageIndex'
import { registerFileTrackingMaintenance } from './commands/fileTrackingMaintenance'
import { registerSettingsView } from './Provider/view/settingView'
import { registerEditorSettingsPage } from './Provider/editor/editorSettingsPageProvider'

// Avoid duplicate registration of the same command
let gitCommandRegistered = false;

// Global variable to store lint system instance
let projectConfigLinter: ProjectConfigLinter | undefined;
let projectConfigDecorator: ProjectConfigDecorator | undefined;

// Smart tab group lock manager
let smartTabGroupLockManager: SmartTabGroupLockManager | undefined;
let smartTabGroupLockStatusBar: SmartTabGroupLockStatusBar | undefined;

// Auto-scroll provider
let autoScrollProvider: AutoScrollProvider | undefined;

export let dir_outline_url = 'andrea-outline://outline/outline_dir.md';
export let file_outline_url = 'andrea-outline://outline/outline_file.md';

// Global role list
export let roles: Role[] = [];
// Collection of sensitive word library source files (contains json5 / md / txt custom names)
export const sensitiveSourceFiles = new Set<string>();

// Stores the appearance range and corresponding role for each role in the current document
export let hoverRanges: { range: vscode.Range; role: Role }[] = [];

export function setHoverRanges(ranges: { range: vscode.Range; role: Role }[]) {
    hoverRanges = ranges;
}

// editor decoration type storage
export let decorationTypes: Map<string, vscode.TextEditorDecorationType> =
    new Map();

export function cleanRoles() {
    // Changed to clear in-place to ensure references are maintained during asynchronous incremental loading
    roles.length = 0;
}

export let outlineFS: undefined | OutlineFSProvider | MemoryOutlineFSProvider = undefined;
export let typstFS: undefined | TypstMemoryProvider = undefined;

// Define a variable at the outermost level of activate, initialized to the scheme of the current active editor
export let lastEditorScheme = vscode.window.activeTextEditor?.document.uri.scheme;

// For publishing "role list changed" events
export const _onDidChangeRoles = new vscode.EventEmitter<void>();
export const onDidChangeRoles = _onDidChangeRoles.event;
// Role full load completion event (triggered when a full scan ends)
export const _onDidFinishRoles = new vscode.EventEmitter<void>();
export const onDidFinishRoles = _onDidFinishRoles.event;

// Extension main activation status tracking
export async function activate(context: vscode.ExtensionContext) {
    // Initialize i18n, prioritize using vscode.l10n, fallback to manual loading
    initI18n(context.extensionPath);

    const cfg1 = vscode.workspace.getConfiguration('AndreaNovelHelper');
    const useVsCodeManagedDisabling = cfg1.get<boolean>('useVsCodeManagedDisabling', false);

    registerContextKeys(context);

    let maioAvailable = hasMaioAvailability();
    context.subscriptions.push(
        vscode.commands.registerCommand('andrea.refreshMaioStatus', async () => {
            const available = refreshMaioAvailability();
            const msg = available
                ? 'Markdown All in One (MAIO) detected, smart enter will prioritize forwarding to MAIO.'
                : 'Markdown All in One (MAIO) not detected, falling back to VS Code native enter.';
            vscode.window.showInformationMessage(msg);
        })
    );
    const maioExtWatcher = vscode.extensions.onDidChange(() => {
        const next = refreshMaioAvailability();
        if (next !== maioAvailable) {
            maioAvailable = next;
            console.log(`[ANH] Markdown All in One status changed: ${next ? 'Installed/Enabled' : 'Not installed or disabled'}.`);
        }
    });
    context.subscriptions.push(maioExtWatcher);

    // Skip internal disable check when using VSCode-managed disabling system
    if (!useVsCodeManagedDisabling) {
        const wsDisabledInspect = cfg1.inspect<boolean>('workspaceDisabled');
        let wsDisabled = wsDisabledInspect?.workspaceFolderValue;
        if (wsDisabled === undefined) {
            wsDisabled = wsDisabledInspect?.workspaceValue;
        }
        if (wsDisabled === undefined) {
            wsDisabled = wsDisabledInspect?.globalValue;
        }

        // Ensure enable/disable commands are always available (even if returning early later)
        context.subscriptions.push(
            vscode.commands.registerCommand('AndreaNovelHelper.disableWorkspace', async () => {
                await vscode.workspace.getConfiguration('AndreaNovelHelper').update('workspaceDisabled', true, vscode.ConfigurationTarget.Workspace);
                await vscode.commands.executeCommand('setContext', 'andrea.anh.enabled', false);
                vscode.window.showInformationMessage('Novel Helper disabled (current workspace), effective after reloading the window.');
            }),
            vscode.commands.registerCommand('AndreaNovelHelper.enableWorkspace', async () => {
                await vscode.workspace.getConfiguration('AndreaNovelHelper').update('workspaceDisabled', false, vscode.ConfigurationTarget.Workspace);
                await vscode.commands.executeCommand('setContext', 'andrea.anh.enabled', true);
                vscode.window.showInformationMessage('Novel Helper enabled (current workspace), effective after reloading the window.');
            })
        );

        if (wsDisabled === undefined) {
        // Only show popup when workspace is not set
        const pick = await vscode.window.showInformationMessage(
            'Enable Andrea Novel Helper in the current workspace? (Can be toggled at any time in settings or command palette)',
            { modal: false, },
            'Enable this workspace', 'Disable this workspace'
        );
        if (pick === 'Disable this workspace') {
            await cfg1.update('workspaceDisabled', true, vscode.ConfigurationTarget.Workspace);
            await vscode.commands.executeCommand('setContext', 'andrea.anh.enabled', false);
            vscode.window.showInformationMessage('Novel Helper disabled (current workspace), effective after reloading the window.');
            return;
        } else {
            // Default or selecting "Enable" are both considered enabled
            await cfg1.update('workspaceDisabled', false, vscode.ConfigurationTarget.Workspace);
            await vscode.commands.executeCommand('setContext', 'andrea.anh.enabled', true);
        }
    } else if (wsDisabled) {
        console.log('[ANH] workspaceDisabled=true skipping active body');
        await vscode.commands.executeCommand('setContext', 'andrea.anh.enabled', false);

        // Register weakened smart enter when workspace is disabled (forward to Maio or native enter)
        context.subscriptions.push(
            vscode.commands.registerCommand('andrea.smartEnter', forwardEnterToMaioOrNative)
        );

        // Register quick settings command in disabled state
        context.subscriptions.push(
            vscode.commands.registerCommand('andrea.quickSettings', async () => {
                const choice = await vscode.window.showInformationMessage(
                    'Novel Helper is disabled in this workspace. To enable settings features, please enable the extension first.',
                    'Enable Extension'
                );
                if (choice === 'Enable Extension') {
                    await vscode.commands.executeCommand('AndreaNovelHelper.enableWorkspace');
                }
            })
        );

        // Commands are now registered in registerEditorSettingsPage

        return;
    }
    }

    await vscode.commands.executeCommand('setContext', 'andrea.anh.enabled', true);
    // Output channel used for debugging activation phase errors/stacks
    const logChannel = vscode.window.createOutputChannel('Andrea Novel Helper');
    setWordCounterContext(context);
    setAsyncRoleMatcherContext(context);
    initializeRoleUsageStore(context);

    const renameWatcher = vscode.workspace.onDidRenameFiles(event => {
        for (const file of event.files) {
            try {
                renameRoleUsageDirectory(file.oldUri.fsPath, file.newUri.fsPath);
            } catch (err) {
                console.warn('[RoleUsage] rename watcher failed', err);
            }
        }
    });
    context.subscriptions.push(renameWatcher);

    const deleteWatcher = vscode.workspace.onDidDeleteFiles(event => {
        for (const uri of event.files) {
            try {
                deleteRoleUsageDirectory(uri.fsPath);
            } catch (err) {
                console.warn('[RoleUsage] delete watcher failed', err);
            }
        }
    });
    context.subscriptions.push(deleteWatcher);

    const roleUsageFileTrackerHandler = (event: FileChangeEvent) => {
        try {
            if (event.type === 'rename' && event.oldPath) {
                renameRoleUsageDirectory(event.oldPath, event.filePath);
            } else if (event.type === 'delete') {
                deleteRoleUsageDirectory(event.filePath);
            }
        } catch (err) {
            console.warn('[RoleUsage] file tracker handler failed', err);
        }
    };
    registerFileChangeCallback('roleUsage', roleUsageFileTrackerHandler);
    context.subscriptions.push({ dispose: () => unregisterFileChangeCallback('roleUsage', roleUsageFileTrackerHandler) });

    registerRoleUsageIndexCommands(context, roles)
    registerFileTrackingMaintenance(context)
    // registerTypeInterceptor(context);
    context.subscriptions.push(logChannel);
    const log = (msg: string, err?: any) => {
        const time = new Date().toISOString();
        logChannel.appendLine(`[${time}] ${msg}`);
        if (err) {
            if (err instanceof Error) {
                logChannel.appendLine(err.message);
                if (err.stack) { logChannel.appendLine(err.stack); }
            } else {
                try { logChannel.appendLine(JSON.stringify(err)); } catch { logChannel.appendLine(String(err)); }
            }
        }
    };
    const rolesFile1 = cfg1.get<string>('rolesFile')!;

    const outlineRel = cfg1.get<string>('outlinePath', 'novel-helper/outline');
    const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;

    const uiLang = vscode.env.language;  // Current UI language code

    if (uiLang.startsWith('zh')) {
        dir_outline_url = 'andrea-outline://outline/目录大纲.md';
        file_outline_url = 'andrea-outline://outline/文件大纲.md';
        // } else if (uiLang.startsWith('ja')) {
        //   runJapaneseLogic();
    } else {
        dir_outline_url = 'andrea-outline://outline/outline_dir.md';
        file_outline_url = 'andrea-outline://outline/outline_file.md';
    }
    //TODO: Compatibility for multiple folders in workspace not implemented (critical)
    if (!ws) {
        // When there's no workspace, ask whether to restore project from WebDAV
        const choice = await vscode.window.showInformationMessage(
            'No workspace detected. Do you want to restore the project from WebDAV?',
            'Yes',
            'No'
        );
        if (choice === 'Yes') {
            await vscode.commands.executeCommand('andrea-novel-helper.webdav.restore');
        }
        return;
    }
    const wsFolders = vscode.workspace.workspaceFolders;
    // Compatibility for subsequent legacy code references
    const folders1 = wsFolders;
    if (!wsFolders?.length) {
        vscode.window.showErrorMessage('Please open a workspace first');
        return;
    }
    const wsRoot = wsFolders[0].uri.fsPath;
    // Register Git wizard commands in advance (available even if subsequent activation fails)
    if (!gitCommandRegistered) {
        try { registerGitConfigCommand(context); gitCommandRegistered = true; log('Git configuration commands registered'); } catch (e) { log('Failed to register Git configuration commands', e); }
    } else { log('Git configuration commands already exist, skipping registration'); }
    // Register test download link command
    try { registerGitDownloadTestCommand(context); log('Git download test command registered'); } catch (e) { log('Failed to register Git download test command', e); }
    try { registerGitSimulateNoGitCommand(context); log('Git not installed simulation command registered'); } catch (e) { log('Failed to register Git not installed simulation command', e); }
    try { registerSetupWizardCommands(context); log('Setup wizard command registered'); } catch (e) { log('Failed to register Setup wizard command', e); }
    try { registerProjectInitWizard(context); log('Project initialization wizard command registered'); } catch (e) { log('Failed to register Project initialization wizard command', e); }
    // Enclose subsequent complex initialization in try/catch to avoid single point of failure from causing the entire extension to not activate (missing commands)
    try {
        log('Starting main initialization');
        // Detection and prompt for initialization by independent module
        maybePromptProjectInit();

        // Check and create project configuration file
        const projectConfigManager = new ProjectConfigManager(ws);
        if (!projectConfigManager.exists()) {
            // If configuration file doesn't exist, can choose to create default configuration
            // Currently not creating automatically, let users create manually through command
        }

        // Initialize lint system
        projectConfigLinter = new ProjectConfigLinter(context);
        projectConfigDecorator = new ProjectConfigDecorator(context, projectConfigLinter);

        // Register completion provider
        const completionProvider = new ProjectConfigCompletionProvider();
        context.subscriptions.push(
            vscode.languages.registerCompletionItemProvider(
                { scheme: 'file', pattern: '**/project-config.json5' },
                completionProvider
            )
        );
        // outlineFS = new OutlineFSProvider(path.join(wsRoot, outlineRel));
        outlineFS = new MemoryOutlineFSProvider(path.join(wsRoot, outlineRel));
        if (!outlineFS) {
            vscode.window.showErrorMessage('Unable to initialize outline file system provider');
            log('outlineFS initialization failed: outlineFS is null');
            return;
        }

        // Register andrea-outline:// file system provider
        context.subscriptions.push(
            vscode.workspace.registerFileSystemProvider('andrea-outline', outlineFS, { isReadonly: false })
        );

        // Register refresh commands
        context.subscriptions.push(
            vscode.commands.registerCommand('AndreaNovelHelper.refreshOutlineDir', () => {
                if (!outlineFS) { return; }
                outlineFS.refreshDir();
            }),
            vscode.commands.registerCommand('AndreaNovelHelper.refreshOutlineFile', () => {
                if (!outlineFS) { return; }
                outlineFS.refreshFile();
            })
        );

        // Initialize Typst memory file system provider
        typstFS = new TypstMemoryProvider();
        if (!typstFS) {
            vscode.window.showErrorMessage('Unable to initialize Typst file system provider');
            log('typstFS initialization failed: typstFS is null');
            return;
        }

        // Set typstFS reference to exportService for mapTypstToMemory
        setTypstFS(typstFS);

        // Register andrea-typst:// file system provider
        context.subscriptions.push(
            vscode.workspace.registerFileSystemProvider('andrea-typst', typstFS, { isReadonly: false })
        );

        // Initialize Typst preview status bar
        const typstPreviewStatusBar = new TypstPreviewStatusBar();
        typstPreviewStatusBar.activate(context);
        setTypstPreviewStatusBar(typstPreviewStatusBar);

        // Register Typst preview related commands
        registerTypstPreviewCommands(context, typstFS, log);

        // Register inject key configuration command
        registerEnsureEnterOverridesCommand(context);

        // Register "Open Double Outline" command
        context.subscriptions.push(
            vscode.commands.registerCommand(
                'AndreaNovelHelper.openDoubleOutline',
                openDoubleOutline
            )
        );

        context.subscriptions.push(
            vscode.commands.registerCommand(
                'AndreaNovelHelper.openOutlinePicker',
                openOutlinePicker
            )
        );

        context.subscriptions.push(
            vscode.commands.registerCommand(
                'AndreaNovelHelper.redirectOutlineHere',
                redirectOutlineHere
            )
        );

        roleCardManagerActivate(context);
        registerRoleCardEditor(context);
        registerRelationshipEditor(context);
        registerTimelineEditor(context);
        registerRelationshipCommands(context);

        // Register native module loading check (macOS security policy handling)
        registerNativeModuleCheckup(context);

        registerAutoPairs(context);
        registerSmartEnter(context);
        registerFormat(context);
        registerFormatWithBlanks(context);

        const { refresh } = registerLayoutStatusBar(context);

        // Register quick settings (main extension is now active)
        registerQuickSettings(context, refresh);

        // Register typo quick settings
        registerTypoQuickSettings(context);

        registerFontManager(context, refresh);
        const previewManager: PreviewManager = registerPreviewPane(context);
        (globalThis as any).__anhPreviewManager = previewManager; // Debug/Backup
        _previewManager = previewManager; // Module level save
        registerTypstExport(context)
        registerExplorerTypstExport(context)
        try { templateRegistry.init(context) } catch {}
        context.subscriptions.push(vscode.commands.registerCommand('andrea.typst.refreshTemplates', () => { try { (templateRegistry as any).scan?.() } catch {} }))
        // Annotation specialized panel and decorations
        let commentsController: any;
        try { commentsController = registerCommentsFeature(context); } catch (e) { console.warn('[ANH] registerCommentsFeature failed', e); }
        if (commentsController) {
            try {
                context.subscriptions.push(vscode.window.registerWebviewViewProvider('andrea.commentsPanelView', new CommentsPanelSidebarProvider(commentsController)));
            } catch (e) {
                console.warn('[ANH] register comments sidebar view failed', e);
            }
        }

        // After startup, if not in lazy mode or an outline editor is already visible, perform an initial refresh
        setTimeout(() => {
            const cfgLazyBoot = vscode.workspace.getConfiguration('AndreaNovelHelper');
            const lazyMode = cfgLazyBoot.get<boolean>('outline.lazyMode', true);
            const anyOutlineVisible = vscode.window.visibleTextEditors.some(ed => ed.document.uri.scheme === 'andrea-outline');
            if (lazyMode && !anyOutlineVisible) return;
            for (const editor of vscode.window.visibleTextEditors) {
                const doc = editor.document;
                if (
                    doc.uri.scheme === 'file' &&
                    (doc.languageId === 'markdown' || doc.languageId === 'plaintext') &&
                    !doc.uri.fsPath.endsWith('_outline.md')
                ) {
                    refreshOpenOutlines();
                    break; // Found one, exit loop
                }
            }
        }, 200);

        let lastWasContentFile = isContentEditor(vscode.window.activeTextEditor);

        context.subscriptions.push(
            vscode.window.onDidChangeActiveTextEditor(editor => {
                // editor === undefined means it's definitely not a content file we care about, skip directly
                if (!editor) {
                    return;
                }

                const isContentFile = isContentEditor(editor);

                // Only refresh if "previous was a content file" → "this is also a content file"
                if (lastWasContentFile && isContentFile) {
                    const cfgLazyEvt = vscode.workspace.getConfiguration('AndreaNovelHelper');
                    const lazyMode = cfgLazyEvt.get<boolean>('outline.lazyMode', true);
                    const anyOutlineVisible = vscode.window.visibleTextEditors.some(ed => ed.document.uri.scheme === 'andrea-outline');
                    if (!lazyMode || anyOutlineVisible) {
                        refreshOpenOutlines();
                    }
                }

                // Regardless of whether it was triggered, update status for next use
                lastWasContentFile = isContentFile;
            }),

            vscode.workspace.onDidSaveTextDocument(doc => {
                // When saving, refresh as long as it's a normal file
                if (doc.uri.scheme === 'file'
                    && ['markdown', 'plaintext'].includes(doc.languageId)
                    && !doc.uri.fsPath.endsWith('_outline.md')) {
                    const cfgLazySave = vscode.workspace.getConfiguration('AndreaNovelHelper');
                    const lazyMode = cfgLazySave.get<boolean>('outline.lazyMode', true);
                    const anyOutlineVisible = vscode.window.visibleTextEditors.some(ed => ed.document.uri.scheme === 'andrea-outline');
                    if (!lazyMode || anyOutlineVisible) {
                        refreshOpenOutlines();
                    }
                }
            })
        );


        /** Determine if this editor is a "real content file" */
        function isContentEditor(editor?: vscode.TextEditor): boolean {
            if (!editor) return false;
            const doc = editor.document;
            return (
                doc.uri.scheme === 'file' &&
                (doc.languageId === 'markdown' || doc.languageId === 'plaintext') &&
                !doc.uri.fsPath.endsWith('_outline.md')
            );
        }

        // Polling related status
        const pollingInterval = 1000; // ms

        const handle = setInterval(() => {

            const editor = vscode.window.activeTextEditor;
            if (!editor) return;
            if (outlineFS === undefined) { return; }
            const outline_2raw_file_dir = outlineFS.getSourceFileFsPath();
            if (outline_2raw_file_dir === undefined && isContentEditor()) {
                const cfgLazyPoll = vscode.workspace.getConfiguration('AndreaNovelHelper');
                const lazyMode = cfgLazyPoll.get<boolean>('outline.lazyMode', true);
                const anyOutlineVisible = vscode.window.visibleTextEditors.some(ed => ed.document.uri.scheme === 'andrea-outline');
                if (!lazyMode || anyOutlineVisible) {
                    refreshOpenOutlines();
                }
            }

            const uriStr = editor?.document.uri.toString();
            const now_fsPath = editor?.document.uri.fsPath;
            // console.log('lastActiveUri:', outline_2raw_file_dir, ' current:', now_fsPath);
            if (now_fsPath !== outline_2raw_file_dir) {

                // If newly activated is a "content file", refresh
                if (
                    editor.document.uri.scheme === 'file' &&
                    (editor.document.languageId === 'markdown' ||
                        editor.document.languageId === 'plaintext') &&
                    !editor.document.uri.fsPath.endsWith('_outline.md')
                ) {
                    const cfgLazyPoll2 = vscode.workspace.getConfiguration('AndreaNovelHelper');
                    const lazyMode = cfgLazyPoll2.get<boolean>('outline.lazyMode', true);
                    const anyOutlineVisible = vscode.window.visibleTextEditors.some(ed => ed.document.uri.scheme === 'andrea-outline');
                    if (!lazyMode || anyOutlineVisible) {
                        refreshOpenOutlines();
                    }
                }
            }
        }, pollingInterval);

        context.subscriptions.push({
            dispose: () => clearInterval(handle)
        });

        registerPackageManagerView(context);
        registerRoleTreeView(context);
        registerDocRolesTreeView(context);
        registerDocRolesExplorerView(context);
        registerCommentsTreeView(context);
        registerScriptRunnerView(context);
        registerSettingsView(context);
        registerEditorSettingsPage(context);

        // Initialize AhoCorasick manager
        initAhoCorasickManager(context);

        // Register default role library missing prompt (avoid duplication with project initialization wizard)
        registerMissingRolesBootstrap(context);

        // Register name generation feature
        registerNameGeneratorCommands(context);

        // Role file monitoring: a more comprehensive watcher has been implemented in packageManagerView (including directory/file/save logic and UI refresh),
        // remove the original simplified watcher here to avoid duplicate triggers of loadRoles / _onDidChangeRoles causing double scans and event jitter.
        // If a streamlined mode independent of package manager is needed in the future, it can be restored with a setting toggle.

        // First activation: force full refresh (clear cache) then do asynchronous batch scan, avoid potential initial missing data caused by legacy cache/filtering
        loadRoles(true); // Don't block activation; internal batches still trigger _onDidChangeRoles / completion event asynchronously
        initAutomaton();

        // Debounced update
        let timer: ReturnType<typeof setTimeout> | undefined;
        const scheduleUpdate = () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => updateDecorations(), 200);
        };

        // After role library changes: debounced automaton rebuild + refresh decorations (Hover already watches onDidChangeRoles, no extra handling needed; Def indirectly updates through hoverRangesMap)
        let acRebuildTimer: ReturnType<typeof setTimeout> | undefined;
        const onRolesChanged = onDidChangeRoles(() => {
            if (acRebuildTimer) clearTimeout(acRebuildTimer);
            acRebuildTimer = setTimeout(() => {
                try {
                    initAutomaton(); // Rebuild AC automaton (includes aliases)
                } catch (e) { console.warn('[ANH] initAutomaton after roles change failed', e); }
                try { clearAllRoleMatchCache(); } catch {/* ignore */ }

                // Reload jieba custom dictionary
                try {
                    // Use eval to bypass ESLint require check
                    // eslint-disable-next-line no-eval
                    const segmenter = eval('require')('./utils/segmenter');
                    if (segmenter.reloadCustomDict) {
                        segmenter.reloadCustomDict();
                    }
                } catch (e) { console.warn('[ANH] reload jieba dict after roles change failed', e); }

                scheduleUpdate(); // Trigger decoration refresh
            }, 150);
        });
        context.subscriptions.push(onRolesChanged);

        // After final full load completion: rebuild immediately & refresh immediately (no more debouncing), ensuring complete roles state is run at least once
        const onRolesFinishedDisp = onDidFinishRoles(() => {
            try { initAutomaton(); } catch (e) { console.warn('[ANH] initAutomaton after roles FINISH failed', e); }
            try { clearAllRoleMatchCache(); } catch {/* ignore */ }

            // Reload jieba custom dictionary
            try {
                // Use eval to bypass ESLint require check
                // eslint-disable-next-line no-eval
                const segmenter = eval('require')('./utils/segmenter');
                if (segmenter.reloadCustomDict) {
                    segmenter.reloadCustomDict();
                }
            } catch (e) { console.warn('[ANH] reload jieba dict after roles FINISH failed', e); }

            // Direct call instead of schedule to avoid waiting another 200ms
            updateDecorations();
//todo: commented out for now, wait until test is stable before re-enabling automatic role usage index loading
            // // Automatic building of role reference index after role loading is complete
            // setTimeout(async () => {
            //     try {
            //         console.log('[ANH] Role loading complete, starting automatic building of role reference index');
            //         await rebuildRoleUsageIndex();
            //     } catch (e) {
            //         console.warn('[ANH] Automatic building of role reference index failed', e);
            //     }
            // }, 500); // 500ms delay to avoid blocking startup process
        });
        context.subscriptions.push(onRolesFinishedDisp);

        context.subscriptions.push(
            // Editor switch / Document change / Save file triggers
            vscode.window.onDidChangeActiveTextEditor(scheduleUpdate),
            vscode.workspace.onDidChangeTextDocument(scheduleUpdate),
            vscode.workspace.onDidSaveTextDocument(scheduleUpdate)
        );

        // First execution
        scheduleUpdate();

        // Configuration change monitoring
        context.subscriptions.push(
            vscode.workspace.onDidChangeConfiguration((e) => {
                if (
                    e.affectsConfiguration('AndreaNovelHelper.rolesFile') ||
                    e.affectsConfiguration('AndreaNovelHelper.minChars') ||
                    e.affectsConfiguration('AndreaNovelHelper.defaultColor')
                ) {
                    loadRoles(true);
                    updateDecorations();
                }
            })
        );

        // Register commands
        context.subscriptions.push(
            vscode.commands.registerCommand(
                'AndreaNovelHelper.addRoleFromSelection',
                addRoleFromSelection
            ),
            vscode.commands.registerCommand(
                'AndreaNovelHelper.addSensitiveWord',
                addSensitiveCmd_obj
            ),
            vscode.commands.registerCommand(
                'AndreaNovelHelper.addVocabulary',
                addVocabulary
            ),
            vscode.commands.registerCommand(
                'AndreaNovelHelper.refreshRoles',
                refreshRoles
            )
        );



        registerLanguageFeatures(context);

        // Markdown toolbar
        activateMarkdownToolbar(context);


    // Ensure openWith command is registered once
    ensureRegisterOpenWith(context);
    // Ensure andrea.openFileAt command is registered once, used for stable file opening and positioning
    ensureRegisterOpenFileAt(context);
    registerOpenRoleSource(context);
        // Typo feature (stateful, per-paragraph scanning + quick fixes)
        registerTypoFeature(context);

        // Early initialize global file tracking (for WordCount/Comments etc. to read/write database)
        // Note: timeStats also depends on this initialization, keep it before that
        try { initializeGlobalFileTracking(context); } catch (e) { console.warn('[ANH] initializeGlobalFileTracking early failed', e); }

        // Word Count tree view
        // Manual sorting manager
        let orderManager: WordCountOrderManager | null = null;
        if (folders1 && folders1.length) {
            orderManager = new WordCountOrderManager(folders1[0].uri.fsPath);
            // Apply user configuration
            const cfg = vscode.workspace.getConfiguration();
            orderManager.setOptions({
                step: cfg.get<number>('AndreaNovelHelper.wordCount.order.step', 10),
                padWidth: cfg.get<number>('AndreaNovelHelper.wordCount.order.padWidth', 3),
                autoResequence: cfg.get<boolean>('AndreaNovelHelper.wordCount.order.autoResequence', true)
            });
        }
        const wordCountProvider = new WordCountProvider(context.workspaceState, orderManager || undefined);
        setWordCounterGitGuard(wordCountProvider.gitGuard);

        // Create Circle Packing data provider
        const circlePackingDataProvider = createCirclePackingDataProvider(roles, wordCountProvider);

        // Register Circle Packing data retrieval command (for webview calls)
        context.subscriptions.push(
            vscode.commands.registerCommand('AndreaNovelHelper.circlePacking.getRoleReferenceData', async () => {
                try {
                    const dataset = await circlePackingDataProvider.getRoleReferenceDataset();
                    return dataset;
                } catch (error) {
                    vscode.window.showErrorMessage(`Failed to get role reference data: ${error}`);
                    console.error('[CirclePacking] Failed to get role reference data:', error);
                    throw error;
                }
            }),
            vscode.commands.registerCommand('AndreaNovelHelper.circlePacking.getFileTimelineData', async () => {
                try {
                    const timeline = await circlePackingDataProvider.getFileTimelineData();
                    return timeline;
                } catch (error) {
                    vscode.window.showErrorMessage(`Failed to get file timeline data: ${error}`);
                    console.error('[CirclePacking] Failed to get file timeline data:', error);
                    throw error;
                }
            }),
            vscode.commands.registerCommand('AndreaNovelHelper.circlePacking.getCompleteDataset', async () => {
                try {
                    const completeData = await circlePackingDataProvider.getCompleteDataset();
                    return completeData;
                } catch (error) {
                    vscode.window.showErrorMessage(`Failed to get complete dataset: ${error}`);
                    console.error('[CirclePacking] Failed to get complete dataset:', error);
                    throw error;
                }
            }),
            vscode.commands.registerCommand('AndreaNovelHelper.circlePacking.exportToJson', async () => {
                try {
                    const json = await circlePackingDataProvider.exportToJson();
                    // Create a new untitled document to display JSON
                    const doc = await vscode.workspace.openTextDocument({
                        content: json,
                        language: 'json'
                    });
                    await vscode.window.showTextDocument(doc);
                    vscode.window.showInformationMessage('Data exported to new document');
                } catch (error) {
                    vscode.window.showErrorMessage(`Failed to export data: ${error}`);
                    console.error('[CirclePacking] Failed to export data:', error);
                }
            }),
            // Debug command: output data statistics to console
            vscode.commands.registerCommand('AndreaNovelHelper.circlePacking.debugPrintStats', async () => {
                try {
                    const completeData = await circlePackingDataProvider.getCompleteDataset();
                    console.log('=== Circle Packing Data Stats ===');
                    console.log('Role count:', completeData.roleReferences.items.length);
                    console.log('File count:', completeData.fileTimeline.totalFiles);

                    // Output details of the top 5 roles
                    console.log('\nTop 5 role reference data:');
                    completeData.roleReferences.items.slice(0, 5).forEach((item, idx) => {
                        console.log(`${idx + 1}. ${item.label} (${item.group}): ${item.count} references`);
                        if (item.timeSeriesData && item.timeSeriesData.length > 0) {
                            const hasData = item.timeSeriesData.filter(d => d.value > 0).length;
                            console.log(`   Appears in ${hasData} files`);
                        }
                    });

                    // Output information for the top 5 files
                    console.log('\nTop 5 file info:');
                    completeData.fileTimeline.files.slice(0, 5).forEach((file, idx) => {
                        console.log(`${idx + 1}. [${file.order}] ${file.label} (${file.wordCount} words)`);
                    });

                    vscode.window.showInformationMessage('Data statistics output to console (Developer Tools)');
                } catch (error) {
                    vscode.window.showErrorMessage(`Failed to export data statistics: ${error}`);
                    console.error('[CirclePacking] Failed to print stats:', error);
                }
            })
        );

        // Drag and drop sorting controller (must be declared in createTreeView options to be truly enabled)
        const dndController: vscode.TreeDragAndDropController<any> = {
            dragMimeTypes: ['application/vnd.andrea.wordcount.item'],
            dropMimeTypes: ['application/vnd.andrea.wordcount.item'],
            async handleDrag(source, data) {
                const paths = source.filter((s: any) => s?.resourceUri?.fsPath).map((s: any) => s.resourceUri.fsPath);
                data.set('application/vnd.andrea.wordcount.item', new vscode.DataTransferItem(JSON.stringify(paths)));
            },
            async handleDrop(target, data) {
                try {
                    const item = data.get('application/vnd.andrea.wordcount.item');
                    if (!item) return;
                    const json = await item.asString();
                    const moved: string[] = JSON.parse(json);
                    if (moved.length === 0) return;
                    const om = (wordCountProvider as any).getOrderManager?.();
                    const targetPath = target?.resourceUri?.fsPath;
                    const parentDir = (targetPath && fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) ? targetPath : path.dirname(targetPath || moved[0]);
                    if (!om) return;
                    const manual = om.isManual(parentDir);

                    // Determine if it is a "reorder within the same parent directory"
                    const originalParents = new Set(moved.map(p => path.dirname(p)));
                    const isPureReorder = originalParents.size === 1 && originalParents.has(parentDir);

                    // If it is moving across directories, execute physical move; if it is in the same directory and in automatic mode, prompt whether to enable manual; otherwise reorder directly
                    if (isPureReorder) {
                        if (!manual) {
                            const choice = await vscode.window.showInformationMessage('Currently in automatic sorting. Enable manual sorting to adjust order?', 'Enable', 'Cancel');
                            if (choice !== 'Enable') return; // Cancel
                            om.toggleManual(parentDir);
                        }
                    }

                    // Calculate target insertion reference (if target is a file, indicates insertion after it; if target is a directory, indicates placement at the end of that directory).
                    const targetIsDir = targetPath && fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory();

                    // Cross-directory move: physically move file/folder
                    if (!isPureReorder) {
                        for (const p of moved) {
                            const baseName = path.basename(p);
                            let dest = targetIsDir ? path.join(parentDir, baseName) : path.join(parentDir, baseName);
                            if (dest === p) continue; // Same path no need to move
                            // Prevent moving to subdirectory to avoid recursion
                            if (p.startsWith(dest + path.sep)) {
                                vscode.window.showWarningMessage(`Cannot move ${baseName} to its own subdirectory`);
                                continue;
                            }
                            if (fs.existsSync(dest)) {
                                vscode.window.showWarningMessage(`Target already exists: ${baseName}, skipped`);
                                continue;
                            }
                            try { fs.renameSync(p, dest); } catch (e) { vscode.window.showErrorMessage(`Move failed: ${e}`); continue; }
                            // Update path in moved set for subsequent sorting
                            const idx = moved.indexOf(p);
                            if (idx >= 0) moved[idx] = dest;
                        }
                    }

                    // Sorting/Index processing: only write index when parentDir is in manual mode
                    if (om.isManual(parentDir)) {
                        // Get current children (state after move)
                        const parentItem = wordCountProvider.getItemById?.(parentDir) || { resourceUri: vscode.Uri.file(parentDir) };
                        const children = await wordCountProvider.getChildren(parentItem as any) as any[];
                        let order = children.filter(c => c.resourceUri && fs.existsSync(c.resourceUri.fsPath) && !c.id?.includes('__new')).map(c => c.resourceUri.fsPath);
                        // Remove moved items (they might be in old locations)
                        order = order.filter(p => !moved.includes(p));
                        let insertIndex = -1;
                        if (targetPath && !targetIsDir) {
                            insertIndex = order.indexOf(targetPath);
                        } else {
                            insertIndex = order.length - 1; // End
                        }
                        order.splice(insertIndex + 1, 0, ...moved);
                        om.rewriteSequential(parentDir, order);
                    }

                    // For original parent directory, if it was manual and cross-directory move occurred, original parent directory index needs refreshing
                    if (!isPureReorder) {
                        for (const op of originalParents) {
                            if (op !== parentDir && om.isManual(op) && fs.existsSync(op)) {
                                const parentItemOld = wordCountProvider.getItemById?.(op) || { resourceUri: vscode.Uri.file(op) };
                                const oldChildren = await wordCountProvider.getChildren(parentItemOld as any) as any[];
                                const oldOrder = oldChildren.filter(c => c.resourceUri && fs.existsSync(c.resourceUri.fsPath) && !c.id?.includes('__new')).map(c => c.resourceUri.fsPath);
                                om.rewriteSequential(op, oldOrder);
                            }
                        }
                    }

                    wordCountProvider.refresh();
                } catch (e) {
                    vscode.window.showErrorMessage('Drag and drop sorting failed: ' + e);
                }
            }
        };

        const treeView = vscode.window.createTreeView('wordCountExplorer', {
            treeDataProvider: wordCountProvider,
            showCollapseAll: true,
            dragAndDropController: dndController
        });
        context.subscriptions.push(treeView);

        // Set TreeView reference, used to update title bar display
        wordCountProvider.setTreeView(treeView);

        registerWordCountPlainTextCommands(context, wordCountProvider);
        registerWordCountTypstExport(context, wordCountProvider, treeView)
        registerWordCountClipboard(context, wordCountProvider, treeView)
        registerDefCompletions(context)

        // —— File/directory copy cut paste —— Migrated to src/commands/wordCountClipboard.ts

        // Listen for configuration changes to dynamically update sorting parameters
        context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
            if (!orderManager) return;
            let changed = false;
            const cfg = vscode.workspace.getConfiguration();
            const affects = (k: string) => e.affectsConfiguration(k);
            if (affects('AndreaNovelHelper.wordCount.order.step') || affects('AndreaNovelHelper.wordCount.order.padWidth') || affects('AndreaNovelHelper.wordCount.order.autoResequence')) {
                orderManager.setOptions({
                    step: cfg.get<number>('AndreaNovelHelper.wordCount.order.step', 10),
                    padWidth: cfg.get<number>('AndreaNovelHelper.wordCount.order.padWidth', 3),
                    autoResequence: cfg.get<boolean>('AndreaNovelHelper.wordCount.order.autoResequence', true)
                });
                changed = true;
            }
            if (affects('AndreaNovelHelper.wordCount.order.showIndexInLabel')) {
                changed = true; // Only refresh view
            }
            if (changed) {
                wordCountProvider.refresh();
            }
        }));

        // Listen for tree view expand/collapse events to save state
        context.subscriptions.push(
            treeView.onDidExpandElement(e => {
                const el: any = e.element;
                if (el && el.collapsibleState !== vscode.TreeItemCollapsibleState.None) {
                    wordCountProvider.onDidExpandElement(el as any);
                }
            }),
            treeView.onDidCollapseElement(e => {
                const el: any = e.element;
                if (el && el.collapsibleState !== vscode.TreeItemCollapsibleState.None) {
                    wordCountProvider.onDidCollapseElement(el as any);
                }
            }),
            treeView,
            // Ensure WordCountProvider can be properly cleaned up
            { dispose: () => wordCountProvider.dispose() }
        );

        // Status bar provider - disabled, uses status bar in timeStats
        // const statusBarProvider = new StatusBarProvider(wordCountProvider);
        // statusBarProvider.activate(context);

        // Listen for .gitignore and .wcignore file changes, refresh word count statistics
        if (folders1 && folders1.length) {
            const rootUri = folders1[0].uri;

            // Watch .gitignore file
            const gitignoreWatcher = vscode.workspace.createFileSystemWatcher(
                new vscode.RelativePattern(rootUri, '.gitignore')
            );
            gitignoreWatcher.onDidChange(() => {
                wordCountProvider.refreshIgnoreParser();
                vscode.window.showInformationMessage('Detected .gitignore change, word count statistics refreshed');
            });
            gitignoreWatcher.onDidCreate(() => {
                wordCountProvider.refreshIgnoreParser();
                vscode.window.showInformationMessage('Detected .gitignore creation, word count statistics refreshed');
            });
            gitignoreWatcher.onDidDelete(() => {
                wordCountProvider.refreshIgnoreParser();
                vscode.window.showInformationMessage('Detected .gitignore deletion, word count statistics refreshed');
            });
            context.subscriptions.push(gitignoreWatcher);

            // Watch .wcignore file
            const wcignoreWatcher = vscode.workspace.createFileSystemWatcher(
                new vscode.RelativePattern(rootUri, '.wcignore')
            );
            wcignoreWatcher.onDidChange(() => {
                wordCountProvider.refreshIgnoreParser();
                vscode.window.showInformationMessage('Detected .wcignore change, word count statistics refreshed');
            });
            wcignoreWatcher.onDidCreate(() => {
                wordCountProvider.refreshIgnoreParser();
                vscode.window.showInformationMessage('Detected .wcignore creation, word count statistics refreshed');
            });
            wcignoreWatcher.onDidDelete(() => {
                wordCountProvider.refreshIgnoreParser();
                vscode.window.showInformationMessage('Detected .wcignore deletion, word count statistics refreshed');
            });
            context.subscriptions.push(wcignoreWatcher);
        }

        context.subscriptions.push(
            vscode.commands.registerCommand('AndreaNovelHelper.refreshWordCount', () => {
                wordCountProvider.refresh();
            }),
            vscode.commands.registerCommand('AndreaNovelHelper.wordCount.forceRecountAll', () => {
                wordCountProvider.forceRecountAll();
                vscode.window.showInformationMessage('Forced recalculation of all word count caches');
            }),
            vscode.commands.registerCommand('AndreaNovelHelper.wordCount.forceRecountHere', (node: any) => {
                const p = node?.resourceUri?.fsPath || vscode.window.activeTextEditor?.document.uri.fsPath;
                if (!p) { vscode.window.showWarningMessage('Target path not found'); return; }
                wordCountProvider.forceRecountPath(p);
                vscode.window.showInformationMessage('Forced recalculation: ' + p);
            }),
            vscode.window.onDidChangeActiveTextEditor(async (editor) => {
                if (!editor || !treeView.visible) return;
                const stub = { id: editor.document.uri.fsPath, resourceUri: editor.document.uri } as any;
                try {
                    await treeView.reveal(stub, { expand: true, select: true, focus: false });
                } catch {
                    // Ignore
                }
                // In case of a Git repository, perform a cache validation for the newly switched file (asynchronous)
                if (editor?.document?.uri?.scheme === 'file') {
                    wordCountProvider.verifyFileCache(editor.document.uri.fsPath).catch(() => { });
                }
            })
        );

        // Register context menu commands for word count statistics view
        registerWordCountContextCommands(context, wordCountProvider);

        // Initialize global file tracking (already early initialized; kept here but not re-executed)
        // Note: Must be initialized before timeStats, as timeStats depends on global file tracking
        // initializeGlobalFileTracking(context);

        activateTimeStats(context);
        activateHeatmap(context, circlePackingDataProvider);


        // Register file tracking related commands
        context.subscriptions.push(
            vscode.commands.registerCommand('AndreaNovelHelper.showFileTrackingStats', showFileTrackingStats),
            vscode.commands.registerCommand('AndreaNovelHelper.cleanupMissingFiles', cleanupMissingFiles),
            vscode.commands.registerCommand('AndreaNovelHelper.exportTrackingData', exportTrackingData),
            vscode.commands.registerCommand('AndreaNovelHelper.gcFileTracking', gcFileTracking),
            vscode.commands.registerCommand('AndreaNovelHelper.fileTracker.openShardForFile', openShardForFile)
        );

        // Register database management commands
        registerDatabaseCommands(context);

        // WebDAV: account management and synchronization commands
        context.subscriptions.push(
            vscode.commands.registerCommand('andrea.webdav.manageAccounts', async () => {
                const mgr = new WebDAVAccountManager(context);
                const action = await vscode.window.showQuickPick([
                    { label: '➕ Add Account', action: 'add' },
                    { label: '✏️ Edit Account', action: 'edit' },
                    { label: '🗑️ Delete Account', action: 'delete' },
                    { label: '📃 View Account List', action: 'list' }
                ], { placeHolder: 'WebDAV Account Management' });
                if (!action) return;
                if ((action as any).action === 'add') {
                    await mgr.addOrEdit({});
                } else if ((action as any).action === 'edit') {
                    const acc = await mgr.pickAccount();
                    if (acc) await mgr.addOrEdit(acc);
                } else if ((action as any).action === 'delete') {
                    await mgr.remove();
                } else if ((action as any).action === 'list') {
                    const list = await mgr.listAccounts();
                    if (!list.length) { vscode.window.showInformationMessage('No accounts yet'); return; }
                    const lines = list.map(a => `${a.name}  (${a.username}@${a.url}${a.rootPath ? a.rootPath : ''})`);
                    vscode.window.showInformationMessage(lines.join('\n'), { modal: true });
                }
            }),
            vscode.commands.registerCommand('andrea.webdav.syncNow', async () => {
                const svc = new WebDAVSyncService(context);
                const pick = await vscode.window.showQuickPick([
                    { label: 'Two-way sync (newer overwrites older)', v: 'two-way' },
                    { label: 'Push only (local overwrites remote)', v: 'push' },
                    { label: 'Pull only (remote overwrites local)', v: 'pull' }
                ], { placeHolder: 'Select sync direction' });
                if (!pick) return;
                await svc.syncNow((pick as any).v);
            })
        );

        // Register WebDAV panel and TreeView
        registerWebDAVPanel(context);
        const webdavTreeProvider = registerWebDAVTreeView(context);

        // Register AutoGit panel and TreeView
        const autoGitTreeProvider = registerAutoGitTreeView(context);

        // Initialize AutoGit service
        let autoGitService: AutoGitService | undefined;
        if (wsRoot) {
            autoGitService = new AutoGitService(context, wsRoot);
            // Pass web dav sync service to auto git service
            const webdavSyncService = new WebDAVSyncService(context);
            autoGitService.setWebDAVSyncService(webdavSyncService);

            // Start the auto git service
            autoGitService.start().catch(error => {
                log('AutoGit Failed to start:', error);
            });

            // Register auto git related commands
            context.subscriptions.push(
                vscode.commands.registerCommand('andrea.autoGit.showStatus', async () => {
                    if (autoGitService) {
                        const status = await autoGitService.getStatus();
                        const statusText = [
                            `AutoGit status: ${status.enabled ? 'Enabled' : 'Disabled'}`,
                            `Monitor running: ${status.monitorRunning ? 'Yes' : 'No'}`,
                            `Last check: ${status.lastCheck ? status.lastCheck.toLocaleString() : 'Not checked'}`,
                            status.gitStatus ? `Git status: ${status.gitStatus.hasChanges ? 'Has changes' : 'No changes'}` : '',
                            status.lastCommit ? `Last commit: ${status.lastCommit.message} (${status.lastCommit.date.toLocaleString()})` : ''
                        ].filter(Boolean).join('\n');

                        vscode.window.showInformationMessage(statusText, { modal: true });
                    }
                }),
                vscode.commands.registerCommand('andrea.autoGit.manualCommit', async () => {
                    if (autoGitService) {
                        await autoGitService.manualCommit();
                    }
                }),
                vscode.commands.registerCommand('andrea.autoGit.manualSync', async () => {
                    if (autoGitService) {
                        await autoGitService.manualSync();
                    }
                }),
                vscode.commands.registerCommand('andrea.autoGit.toggleEnabled', async () => {
                    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.autoGit');
                    const currentEnabled = config.get('enabled', false);
                    await config.update('enabled', !currentEnabled, vscode.ConfigurationTarget.Workspace);
                    vscode.window.showInformationMessage(`AutoGit has been ${!currentEnabled ? 'enabled' : 'disabled'}`);
                }),
                vscode.commands.registerCommand('andrea.toggleAutoGitCompact', async () => {
                    const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper.autoGit');
                    const cur = cfg.get<boolean>('compactStatus', false);
                    await cfg.update('compactStatus', !cur, vscode.ConfigurationTarget.Workspace);
                    vscode.window.showInformationMessage(`ANH:Sync compact mode has been ${!cur ? 'enabled' : 'disabled'}`);
                }),
                vscode.commands.registerCommand('andrea.autoGit.setupRemote', async () => {
                    const remoteUrl = await vscode.window.showInputBox({
                        prompt: 'Please enter Git remote repository address',
                        placeHolder: 'https://github.com/username/repository.git',
                        validateInput: (value) => {
                            if (!value) {
                                return 'Please enter remote repository address';
                            }
                            // Simple URL validation
                            if (!value.match(/^https?:\/\/.+\.git$/) && !value.match(/^git@.+:.+\.git$/)) {
                                return 'Please enter a valid Git repository address (e.g.: https://github.com/user/repo.git)';
                            }
                            return null;
                        }
                    });

                    if (remoteUrl && autoGitService) {
                        try {
                            await autoGitService.setupRemoteRepository(remoteUrl);
                            vscode.window.showInformationMessage('Remote repository set successfully!');
                            // Refresh TreeView
                            autoGitTreeProvider.refresh();
                        } catch (error) {
                            vscode.window.showErrorMessage(`Failed to set remote repository: ${error}`);
                        }
                    }
                })
            );
        }

        // Register WebDAV file system provider
        const webdavFileSystemProvider = new WebDAVFileSystemProvider(context);
        context.subscriptions.push(
            vscode.workspace.registerFileSystemProvider('anh-webdav', webdavFileSystemProvider, {
                isCaseSensitive: true,
                isReadonly: false
            })
        );

        // Re-register openFile command to use file system provider
        context.subscriptions.push(
            vscode.commands.registerCommand('andrea.webdav.openFile', async (fileItem: any) => {
                if (fileItem.type === 'file' && fileItem.accountId) {
                    // Ensure path starts with /
                    const normalizedPath = fileItem.path.startsWith('/') ? fileItem.path : '/' + fileItem.path;
                    const uri = vscode.Uri.parse(`anh-webdav://${fileItem.accountId}${normalizedPath}`);
                    try {
                        const document = await vscode.workspace.openTextDocument(uri);
                        await vscode.window.showTextDocument(document);
                    } catch (error) {
                        vscode.window.showErrorMessage(`Failed to open file: ${error}`);
                        console.error('WebDAV file open error:', error);
                    }
                }
            })
        );

        context.subscriptions.push(
        );

        // Initialize smart tab group lock manager
        smartTabGroupLockManager = new SmartTabGroupLockManager(context);

        // Initialize smart group lock status bar
        smartTabGroupLockStatusBar = new SmartTabGroupLockStatusBar();
        smartTabGroupLockStatusBar.activate(context, smartTabGroupLockManager);

        // Initialize auto-scroll provider
        autoScrollProvider = new AutoScrollProvider();
        autoScrollProvider.activate(context);

        // Asynchronous check after startup (avoid blocking activation)
        setTimeout(() => {
            if (projectInitWizardRunning) { return; }
            const wsRoot2 = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (wsRoot2) { log('Starting asynchronous check of Git configuration'); checkGitConfigAndGuide(wsRoot2, { silentIfConfigured: true }).catch(e => log('Git configuration wizard execution exception', e)); }
        }, 800);
        log('Activation flow ended');
    } catch (e) {
        const msg = 'An error occurred during Andrea Novel Helper activation, some features may be unavailable: ' + (e instanceof Error ? e.message : String(e));
        vscode.window.showErrorMessage(msg, 'View Logs').then(sel => { if (sel === 'View Logs') { logChannel.show(true); } });
        log('Activation fatal error', e);
        console.error('[AndreaNovelHelper][activate] Fatal init error:', e);
        // Fallback to try registering Git commands again (if failed previously)
        if (!gitCommandRegistered) {
            try { registerGitConfigCommand(context); gitCommandRegistered = true; log('Fallback re-registration of Git commands complete'); } catch (e2) { log('Fallback registration of Git commands still failed', e2); }
        }
    }
}

export function deactivate() {
    decorationTypes.forEach((d) => d.dispose());
    deactivateMarkdownToolbar();
    deactivateTimeStats();
    deactivateHeatmap();
    try { stopAllPreviewTTS(_previewManager); } catch { }
    try { disposeRoleUsageStore(); } catch { }

    // Clean up smart tag group lock manager
    if (smartTabGroupLockManager) {
        smartTabGroupLockManager.dispose();
        smartTabGroupLockManager = undefined;
    }

    // Clean up the smart group lock status bar
    if (smartTabGroupLockStatusBar) {
        smartTabGroupLockStatusBar.dispose();
        smartTabGroupLockStatusBar = undefined;
    }

    // Clean up autoscroll provider
    if (autoScrollProvider) {
        autoScrollProvider.dispose();
        autoScrollProvider = undefined;
    }

    // Clean up lint system resources
    if (projectConfigLinter) {
        projectConfigLinter.dispose();
        projectConfigLinter = undefined;
    }
    if (projectConfigDecorator) {
        projectConfigDecorator.dispose();
        projectConfigDecorator = undefined;
    }
}

let _previewManager: PreviewManager | undefined;

export { loadRoles };

// —— Added: register WordCount view context commands ——
function registerWordCountContextCommands(context: vscode.ExtensionContext, provider: WordCountProvider) {
    const ensureDir = (dir: string) => {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    };

    const createFile = async (baseDir: string, hintPathForIndex?: { before?: string; after?: string }) => {
        ensureDir(baseDir);
        const type = await vscode.window.showQuickPick([
            { label: 'Markdown (.md)', ext: '.md' },
            { label: 'Text (.txt)', ext: '.txt' }
        ], { placeHolder: 'Select new article format' });
        if (!type) return;
        const name = await vscode.window.showInputBox({ prompt: 'Enter filename (without extension)', value: 'Untitled' });
        if (!name) return;
        const full = path.join(baseDir, `${name}${type.ext}`);
        if (fs.existsSync(full)) {
            vscode.window.showErrorMessage('File already exists');
            return;
        }
        fs.writeFileSync(full, '');
        // Ensure the file is immediately tracked by the file tracking system to generate a stable UUID (avoid using p: path key)
        try {
            const tracker = getFileTracker?.();
            if (tracker?.handleFileCreated) {
                await tracker.handleFileCreated(full);
            }
        } catch (e) { /* silent, fallback will happen later if it fails */ }
        // Fallback: try one more single file key migration later (if it's still p:)
        try {
            const om2 = (provider as any).getOrderManager?.();
            if (om2?.upgradeFileKey) {
                setTimeout(() => { try { om2.upgradeFileKey(full); } catch { } }, 500);
                setTimeout(() => { try { om2.migrateAllFileKeys?.(); } catch { } }, 1500);
            }
        } catch { /* ignore */ }
        // Allocate index
        const om = (provider as any).getOrderManager?.();
        if (om) {
            const parent = baseDir;
            if (om.isManual(parent)) {
                let idx: number;
                if (hintPathForIndex) {
                    const beforeIdx = hintPathForIndex.before ? om.getIndex(hintPathForIndex.before) : undefined;
                    const afterIdx = hintPathForIndex.after ? om.getIndex(hintPathForIndex.after) : undefined;
                    idx = om.allocateBetween(parent, beforeIdx, afterIdx);
                } else {
                    // Normal addition placed at the end
                    const siblings = fs.readdirSync(parent).map(n => path.join(parent, n));
                    idx = om.nextIndex(parent, siblings);
                }
                om.setIndex(full, idx);
            }
        }
        provider.refresh();
        const doc = await vscode.workspace.openTextDocument(full);
        await vscode.window.showTextDocument(doc);
    };

    const createFolder = async (baseDir: string, hintPathForIndex?: { before?: string; after?: string }) => {
        ensureDir(baseDir);
        const name = await vscode.window.showInputBox({ prompt: 'Enter folder name', value: 'New Folder' });
        if (!name) return;
        const full = path.join(baseDir, name);
        if (fs.existsSync(full)) {
            vscode.window.showErrorMessage('Folder already exists');
            return;
        }
        fs.mkdirSync(full);
        // Allocate index
        const om = (provider as any).getOrderManager?.();
        if (om) {
            const parent = baseDir;
            if (om.isManual(parent)) {
                let idx: number;
                if (hintPathForIndex) {
                    const beforeIdx = hintPathForIndex.before ? om.getIndex(hintPathForIndex.before) : undefined;
                    const afterIdx = hintPathForIndex.after ? om.getIndex(hintPathForIndex.after) : undefined;
                    idx = om.allocateBetween(parent, beforeIdx, afterIdx);
                } else {
                    const siblings = fs.readdirSync(parent).map(n => path.join(parent, n));
                    idx = om.nextIndex(parent, siblings);
                }
                om.setIndex(full, idx);
            }
        }
        provider.refresh();
    };

    context.subscriptions.push(
        // List end button click
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.createNewFile', (node: any) => {
            const base = node?.baseDir ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!base) return;
            createFile(base);
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.createNewFolder', (node: any) => {
            const base = node?.baseDir ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!base) return;
            createFolder(base);
        }),

        // Context menu: create new above/below here
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.insertFileAbove', async (node: any) => {
            const dir = path.dirname(node.resourceUri.fsPath);
            const om = (provider as any).getOrderManager?.();
            let before: string | undefined = undefined;
            if (om && om.isManual(dir)) {
                // Sort based on current provider
                const parentItem = provider.getItemById?.(dir) || { resourceUri: vscode.Uri.file(dir) };
                const children = await provider.getChildren(parentItem as any) as any[];
                const linear = children.filter(c => !(c instanceof vscode.TreeItem && c.contextValue?.startsWith('wordCountNew')))
                    .filter(c => c.resourceUri && fs.existsSync(c.resourceUri.fsPath));
                const orderedPaths = linear.map(c => c.resourceUri.fsPath);
                const idx = orderedPaths.indexOf(node.resourceUri.fsPath);
                if (idx > 0) before = orderedPaths[idx - 1];
            }
            await createFile(dir, { before, after: node.resourceUri.fsPath });
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.insertFileBelow', async (node: any) => {
            const dir = path.dirname(node.resourceUri.fsPath);
            const om = (provider as any).getOrderManager?.();
            let after: string | undefined = undefined;
            if (om && om.isManual(dir)) {
                const parentItem = provider.getItemById?.(dir) || { resourceUri: vscode.Uri.file(dir) };
                const children = await provider.getChildren(parentItem as any) as any[];
                const linear = children.filter(c => !(c instanceof vscode.TreeItem && c.contextValue?.startsWith('wordCountNew')))
                    .filter(c => c.resourceUri && fs.existsSync(c.resourceUri.fsPath));
                const orderedPaths = linear.map(c => c.resourceUri.fsPath);
                const idx = orderedPaths.indexOf(node.resourceUri.fsPath);
                if (idx >= 0 && idx < orderedPaths.length - 1) after = orderedPaths[idx + 1];
            }
            await createFile(dir, { before: node.resourceUri.fsPath, after });
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.insertFolderAbove', async (node: any) => {
            const dir = path.dirname(node.resourceUri.fsPath);
            const om = (provider as any).getOrderManager?.();
            let before: string | undefined = undefined;
            if (om && om.isManual(dir)) {
                const parentItem = provider.getItemById?.(dir) || { resourceUri: vscode.Uri.file(dir) };
                const children = await provider.getChildren(parentItem as any) as any[];
                const linear = children.filter(c => !(c instanceof vscode.TreeItem && c.contextValue?.startsWith('wordCountNew')))
                    .filter(c => c.resourceUri && fs.existsSync(c.resourceUri.fsPath));
                const orderedPaths = linear.map(c => c.resourceUri.fsPath);
                const idx = orderedPaths.indexOf(node.resourceUri.fsPath);
                if (idx > 0) before = orderedPaths[idx - 1];
            }
            await createFolder(dir, { before, after: node.resourceUri.fsPath });
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.insertFolderBelow', async (node: any) => {
            const dir = path.dirname(node.resourceUri.fsPath);
            const om = (provider as any).getOrderManager?.();
            let after: string | undefined = undefined;
            if (om && om.isManual(dir)) {
                const parentItem = provider.getItemById?.(dir) || { resourceUri: vscode.Uri.file(dir) };
                const children = await provider.getChildren(parentItem as any) as any[];
                const linear = children.filter(c => !(c instanceof vscode.TreeItem && c.contextValue?.startsWith('wordCountNew')))
                    .filter(c => c.resourceUri && fs.existsSync(c.resourceUri.fsPath));
                const orderedPaths = linear.map(c => c.resourceUri.fsPath);
                const idx = orderedPaths.indexOf(node.resourceUri.fsPath);
                if (idx >= 0 && idx < orderedPaths.length - 1) after = orderedPaths[idx + 1];
            }
            await createFolder(dir, { before: node.resourceUri.fsPath, after });
        }),

        // Basic: open/reveal in explorer/rename/delete
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.open', async (node: any) => {
            const uri = node.resourceUri as vscode.Uri;
            if (!uri) return;
            if (fs.existsSync(uri.fsPath) && fs.statSync(uri.fsPath).isDirectory()) return; // Directory no need to open
            await vscode.commands.executeCommand('vscode.open', uri);
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.revealInOS', async (node: any) => {
            const uri = node.resourceUri as vscode.Uri;
            if (!uri) return;
            await vscode.commands.executeCommand('revealFileInOS', uri);
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.rename', async (node: any) => {
            const p = node.resourceUri.fsPath as string;
            const isDir = fs.statSync(p).isDirectory();
            const oldName = path.basename(p);
            const input = await vscode.window.showInputBox({ prompt: `Rename ${isDir ? 'folder' : 'file'}`, value: oldName });
            if (!input || input === oldName) return;
            const newPath = path.join(path.dirname(p), input);
            if (fs.existsSync(newPath)) {
                vscode.window.showErrorMessage('Target name already exists');
                return;
            }
            fs.renameSync(p, newPath);
            // Migrate index
            const om = (provider as any).getOrderManager?.();
            if (om) om.renamePath(p, newPath);
            provider.refresh();
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.delete', async (node: any) => {
            const p = node.resourceUri.fsPath as string;
            const isDir = fs.existsSync(p) && fs.statSync(p).isDirectory();
            const confirm = await vscode.window.showWarningMessage(`Are you sure you want to delete ${isDir ? 'folder' : 'file'} ${path.basename(p)}?`, { modal: true }, 'Confirm');
            if (confirm !== 'Confirm') return;
            try {
                if (isDir) fs.rmSync(p, { recursive: true, force: true });
                else fs.unlinkSync(p);
                const om = (provider as any).getOrderManager?.();
                if (om) om.removePath(p);
                provider.refresh();
            } catch (e) {
                vscode.window.showErrorMessage(`Delete failed: ${e}`);
            }
        }),
        // Toggle manual ordering
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.toggleManualOrdering', async (node: any) => {
            const om = (provider as any).getOrderManager?.();
            if (!om) return;
            const folder = node.resourceUri.fsPath as string;
            const wasManual = om.isManual(folder);
            if (!wasManual) {
                // Prepare to enable: first capture current "automatic mode" visible order snapshot
                let snapshot: string[] = [];
                try {
                    const children = await provider.getChildren(node) as any[];
                    snapshot = children
                        .filter(c => c?.resourceUri && fs.existsSync(c.resourceUri.fsPath) && !c.contextValue?.startsWith('wordCountNew'))
                        .map(c => c.resourceUri.fsPath);
                } catch { /* ignore */ }
                const enabled = om.toggleManual(folder); // Now switch to manual
                if (enabled) {
                    // Rewrite full index based on order seen in automatic sorting (overwrite old values to ensure consistency)
                    const step = om['options']?.step || 10;
                    let seq = step;
                    for (const p of snapshot) {
                        om.setIndex(p, seq);
                        seq += step;
                    }
                    // Debounce refresh for batch presentation
                    setTimeout(() => provider.refresh(), 150);
                    vscode.window.showInformationMessage(`Manual sorting enabled and index generated based on current automatic sequence: ${path.basename(folder)}`);
                    return;
                }
            } else {
                // Already manual -> switch back to automatic
                const enabled = om.toggleManual(folder); // Off
                vscode.window.showInformationMessage(`Manual sorting ${enabled ? 'enabled' : 'disabled'}: ${path.basename(folder)}`);
                provider.refresh();
            }
        }),
        // Generate index from filename (extract numbers)
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.generateIndexFromName', async (node: any) => {
            const om = (provider as any).getOrderManager?.();
            if (!om) return;
            const p = node.resourceUri.fsPath as string;
            const idx = om.generateIndexFromName(p);
            if (idx !== undefined) {
                vscode.window.showInformationMessage(`Index ${idx} generated for ${path.basename(p)}`);
            } else {
                vscode.window.showWarningMessage('Number not found in name, index not generated');
            }
            provider.refresh();
        }),
        // Clear index
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.clearIndex', async (node: any) => {
            const om = (provider as any).getOrderManager?.();
            if (!om) return;
            const p = node.resourceUri.fsPath as string;
            om.clearIndex(p);
            vscode.window.showInformationMessage(`Index cleared: ${path.basename(p)}`);
            provider.refresh();
        }),
        // Manual input of index
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.setIndexManual', async (node: any) => {
            const om = (provider as any).getOrderManager?.();
            if (!om) return;
            const p = node.resourceUri.fsPath as string;
            const old = om.getIndex(p);
            const input = await vscode.window.showInputBox({ prompt: 'Enter new index number', value: old !== undefined ? String(old) : '' });
            if (!input) return;
            const num = Number(input);
            if (!Number.isFinite(num)) {
                vscode.window.showErrorMessage('Please enter a valid number');
                return;
            }
            om.setIndex(p, num);
            provider.refresh();
        }),
        // Batch generate indices for all items in the folder according to the current name order (rebuild)
        vscode.commands.registerCommand('AndreaNovelHelper.wordCount.bulkGenerateIndices', async (node: any) => {
            const om = (provider as any).getOrderManager?.();
            if (!om) return;
            const folder = node.resourceUri.fsPath as string;
            const manualEnabled = om.isManual(folder) || om.toggleManual(folder); // Ensure it's enabled
            const entries = fs.readdirSync(folder).map(n => path.join(folder, n));
            let idx = 10;
            for (const p of entries) {
                om.setIndex(p, idx);
                idx += 10;
            }
            vscode.window.showInformationMessage(`Indices regenerated for ${path.basename(folder)}`);
            provider.refresh();
        })
    );
}
