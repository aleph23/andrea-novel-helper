/* eslint-disable curly */
// src/packageManagerView.ts
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { generateCharacterGalleryJson5, generateSensitiveWordsJson5, generateVocabularyJson5, generateRegexPatternsTemplate, generateMarkdownRoleTemplate, generateMarkdownSensitiveTemplate, generateMarkdownVocabularyTemplate } from '../../templates/templateGenerators';
import { statSync } from 'fs';
import { loadRoles } from '../../utils/utils';
import { generateUUIDv7 } from '../../utils/uuidUtils';
import { updateDecorations } from '../../events/updateDecorations';
import { registerFileChangeCallback, unregisterFileChangeCallback, FileChangeEvent } from '../../utils/tracker/globalFileTracking';
import { generateCustomFileName, generateDefaultFileName } from '../../utils/Parser/markdownParser';
import { globalRelationshipManager } from '../../utils/globalRelationshipManager';

// Resolve filename conflict: if same name exists, append _YYYYMMDD_HHmmss or increment index
function resolveFileConflict(dir: string, baseName: string, ext: string): { path: string; conflicted: boolean; } {
    let target = path.join(dir, baseName + ext);
    if (!fs.existsSync(target)) return { path: target, conflicted: false };
    const timestamp = new Date();
    const pad = (n:number)=> n.toString().padStart(2,'0');
    const ts = `${timestamp.getFullYear()}${pad(timestamp.getMonth()+1)}${pad(timestamp.getDate())}_${pad(timestamp.getHours())}${pad(timestamp.getMinutes())}${pad(timestamp.getSeconds())}`;
    let withTs = path.join(dir, `${baseName}_${ts}${ext}`);
    if (!fs.existsSync(withTs)) return { path: withTs, conflicted: true };
    // If timestamp also conflicts (extremely rare), add a sequence number
    let idx = 1;
    while (true) {
        const candidate = path.join(dir, `${baseName}_${ts}_${idx}${ext}`);
        if (!fs.existsSync(candidate)) return { path: candidate, conflicted: true };
        idx++;
    }
}

// Reference maintenance node
class ReferenceMaintenanceNode extends vscode.TreeItem {
    constructor(public readonly workspaceRoot: string) {
        super('Reference Maintenance and Heatmap', vscode.TreeItemCollapsibleState.None);
        this.contextValue = 'referenceMaintenance';
        this.iconPath = new vscode.ThemeIcon('tools');
        this.command = {
            command: 'AndreaNovelHelper.showReferenceMaintenance',
            title: 'Open reference maintenance and heatmap panel',
            arguments: []
        };
    }
}

class NewFileNode extends vscode.TreeItem {
    public readonly resourceUri: vscode.Uri;

    /**
     * @param baseDir Full novel-helper root directory path
     */
    constructor(public readonly baseDir: string) {
        // Give TreeItem resourceUri as well, pointing to the root directory
        super(vscode.Uri.file(baseDir), vscode.TreeItemCollapsibleState.None);

        this.resourceUri = vscode.Uri.file(baseDir);
        this.contextValue = 'newFile';
        // Pass resourceUri to command, used to obtain node.resourceUri.fsPath
        this.command = {
            command: 'AndreaNovelHelper.createNewFile',
            title: 'Create New File',
            arguments: [this],
        };
        // Override label
        this.label = 'Book Root Directory';
    }
}
/**
 * Represents a package (folder) or resource file under novel-helper
 */
export class PackageNode extends vscode.TreeItem {
    constructor(
        public readonly resourceUri: vscode.Uri,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState
    ) {
        super(resourceUri, collapsibleState);
        this.id = resourceUri.fsPath;
        const isDir = fs.statSync(resourceUri.fsPath).isDirectory();
        this.contextValue = isDir ? 'package' : 'resourceFile';
        this.label = path.basename(resourceUri.fsPath);

        // click to open files if not a directory
        if (!isDir) {
            // File node uses decision command when clicked (determines whether to use role card manager or text editor based on global or per-file preferences)
            this.command = {
                command: 'AndreaNovelHelper.openFile',
                title: 'Open File',
                arguments: [this.resourceUri]
            };
        }
    }
}

/**
 * TreeDataProvider for novel-helper packages
 */
export class PackageManagerProvider implements vscode.TreeDataProvider<PackageNode> {
    private _onDidChange = new vscode.EventEmitter<PackageNode | void>();
    readonly onDidChangeTreeData = this._onDidChange.event;

    // Key-value pairs of expansion states
    private expandedNodes = new Set<string>();
    private memento: vscode.Memento;

    // Clipboard (copied/cut temporary paths)
    private copyClipboard: string[] | null = null; // Copy
    private cutClipboard: string[] | null = null;  // Cut

    constructor(private workspaceRoot: string, memento: vscode.Memento) {
        this.memento = memento;
        // Restore expansion state from workspace state
        const savedState = this.memento.get<string[]>('packageManagerExpandedNodes', []);
        this.expandedNodes = new Set(savedState);
    }

    refresh(): void {
        this._onDidChange.fire();
    }

    /**
     * Scan external folders for folders containing __init__.ojson5
     */
    private scanExternalRoleFolders(basePath: string, externalFolders: string[], workspaceRoot: string): void {
        try {
            if (!fs.existsSync(basePath)) return;

            // Exclude novel-helper directory (as it's handled separately)
            if (path.relative(workspaceRoot, basePath).startsWith('novel-helper')) {
                return;
            }

            // Get ignore directory configuration
            const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
            const ignoredDirectories = cfg.get<string[]>('externalFolder.ignoredDirectories', [
                '.git', '.vscode', '.idea', 'node_modules', 'dist', 'build', 'out', '.DS_Store', 'Thumbs.db'
            ]);

            // Check if current directory is in ignore list
            const dirName = path.basename(basePath);
            if (ignoredDirectories.includes(dirName)) {
                console.log(`[PackageManager][scan] Skipping ignored directory: ${basePath}`);
                return;
            }

            // Check if current directory contains __init__.ojson5
            const initFilePath = path.join(basePath, '__init__.ojson5');
            if (fs.existsSync(initFilePath)) {
                externalFolders.push(basePath);
                return; // If found init file, no longer scan subdirectories
            }

            // Recursively scan subdirectories
            const entries = fs.readdirSync(basePath, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.isDirectory()) {
                    const fullPath = path.join(basePath, entry.name);

                    // Skip ignored directories
                    if (ignoredDirectories.includes(entry.name)) {
                        console.log(`[PackageManager][scan] Skipping ignored subdirectory: ${fullPath}`);
                        continue;
                    }

                    this.scanExternalRoleFolders(fullPath, externalFolders, workspaceRoot);
                }
            }
        } catch (error) {
            console.warn(`[PackageManager] Error scanning external folder: ${basePath}`, error);
        }
    }

    // —— Clipboard operations ——
    public setCopy(paths: string[] | null) { this.copyClipboard = paths && paths.length? [...paths]: null; }
    public setCut(paths: string[] | null) { this.cutClipboard = paths && paths.length? [...paths]: null; }
    public hasClipboard() { return (this.copyClipboard && this.copyClipboard.length) || (this.cutClipboard && this.cutClipboard.length); }
    public async pasteInto(targetDir: string) {
        if (!this.hasClipboard()) return;
        const entries: {source: string; base: string; isDir: boolean;}[] = [];
        const pushEntry = (p:string) => {
            if (!fs.existsSync(p)) return; const st = fs.statSync(p);
            entries.push({source: p, base: path.basename(p), isDir: st.isDirectory()});
        };
        if (this.copyClipboard) this.copyClipboard.forEach(pushEntry);
        if (this.cutClipboard) this.cutClipboard.forEach(pushEntry);

        for (const e of entries) {
            let dest = path.join(targetDir, e.base);
            if (fs.existsSync(dest)) {
                // Conflict prevention: append (copy) increment
                let idx=1; const baseName = path.basename(e.base, path.extname(e.base)); const ext = path.extname(e.base);
                while (fs.existsSync(dest)) {
                    dest = path.join(targetDir, `${baseName} (${idx++})${ext}`);
                }
            }
            if (this.copyClipboard && (!this.cutClipboard || !this.cutClipboard.includes(e.source))) {
                // Copy
                await this.copyRecursive(e.source, dest);
            } else {
                // Cut or cut priority
                fs.renameSync(e.source, dest);
            }
        }
        // Empty after cutting
        if (this.cutClipboard) this.cutClipboard = null;
        this.refresh();
    }
    private async copyRecursive(src: string, dest: string) {
        const st = fs.statSync(src);
        if (st.isDirectory()) {
            fs.mkdirSync(dest, {recursive: true});
            for (const name of fs.readdirSync(src)) {
                await this.copyRecursive(path.join(src,name), path.join(dest,name));
            }
        } else {
            fs.copyFileSync(src, dest);
        }
    }

    // Save expansion state to workspace
    private saveExpandedState(): void {
        this.memento.update('packageManagerExpandedNodes', Array.from(this.expandedNodes));
    }

    // Handle node expansion
    onDidExpandElement(node: PackageNode): void {
        this.expandedNodes.add(node.id!);
        this.saveExpandedState();
    }

    // Handle node collapse
    onDidCollapseElement(node: PackageNode): void {
        this.expandedNodes.delete(node.id!);
        this.saveExpandedState();
    }

    getTreeItem(node: PackageNode): vscode.TreeItem {
        return node;
    }

    async getChildren(node?: PackageNode): Promise<PackageNode[]> {
        // Root node: show reference maintenance first, then external folders, finally novel-helper
        if (!node) {
            // 1) Calculate novel-helper root directory
            const base = path.join(this.workspaceRoot, 'novel-helper');
            // 2) Create reference maintenance node
            const refMaintenanceNode = new ReferenceMaintenanceNode(this.workspaceRoot);
            // 3) Create placeholder node
            const newNode = new NewFileNode(base);

            // 4) Find external folders containing __init__.ojson5
            const externalRoleFolders: string[] = [];
            const folders = vscode.workspace.workspaceFolders;
            if (folders && folders.length) {
                for (const folder of folders) {
                    const folderPath = folder.uri.fsPath;
                    this.scanExternalRoleFolders(folderPath, externalRoleFolders, folderPath);
                }
            }
            console.log(`[PackageManager] Found ${externalRoleFolders.length} external role folders:`, externalRoleFolders);

            const result: PackageNode[] = [refMaintenanceNode as any];

            // Add external folder nodes
            for (const externalFolder of externalRoleFolders) {
                const isExpanded = this.expandedNodes.has(externalFolder);
                const externalNode = new PackageNode(
                    vscode.Uri.file(externalFolder),
                    isExpanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
                );
                // Mark as external folder for subsequent drag-and-drop processing
                externalNode.contextValue = 'externalRoleFolder';
                externalNode.tooltip = `External Role Folder: ${externalFolder}`;
                result.push(externalNode as any);
            }

            if (!fs.existsSync(base)) {
                result.push(newNode as any);
                return result;
            }

            // Scan real children
            const children = fs.readdirSync(base).reduce<PackageNode[]>((nodes, name) => {
                if (name === 'outline' || name === '.anh-fsdb' || name === 'typo' || name === 'comments') {
                    return nodes;
                }
                const full = path.join(base, name);
                const stat = fs.statSync(full);

                if (stat.isDirectory()) {
                    // Decide expansion state based on saved state
                    const isExpanded = this.expandedNodes.has(full);
                    nodes.push(
                        new PackageNode(
                            vscode.Uri.file(full),
                            isExpanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
                        )
                    );
                } else {
                    const ext = path.extname(name).toLowerCase();
                    const isRoleOrRelationshipFile = ext === '.ojson5' || ext === '.rjson5' || ext === '.ojson' || ext === '.rjson';
                    const isTimelineFile = ext === '.tjson5';

                    if (isRoleOrRelationshipFile || isTimelineFile || /character-gallery|character|role|roles|sensitive-words|sensitive|vocabulary|vocab|regex-patterns|regex|-relationship/.test(name)) {
                        const allowed = ['.json5', '.txt', '.md', '.ojson', '.rjson', '.rjson5', '.ojson5', '.tjson5'];
                        const fileNode = new PackageNode(
                            vscode.Uri.file(full),
                            vscode.TreeItemCollapsibleState.None
                        );
                        if (!allowed.includes(ext)) {
                            fileNode.label += ' (Invalid Format)';
                            fileNode.iconPath = new vscode.ThemeIcon('error');
                            fileNode.contextValue = 'resourceFileError';
                         }
                         nodes.push(fileNode);
                    }
                }
                return nodes;
            }, []);

            // Add novel-helper placeholder node and child nodes
            result.push(newNode as any);
            return result.concat(children);
        }

        // Child nodes: scan directory content
        const dir = node.resourceUri.fsPath;
        if (!fs.existsSync(dir)) {
            return [];
        }
        return fs.readdirSync(dir).reduce<PackageNode[]>((nodes, name) => {
            const full = path.join(dir, name);
            const stat = fs.statSync(full);

            if (stat.isDirectory()) {
                if (name === '.anh-fsdb') { return nodes; }
                // Decide subdirectory expansion state based on saved state
                const isExpanded = this.expandedNodes.has(full);
                nodes.push(
                    new PackageNode(
                        vscode.Uri.file(full),
                        isExpanded ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed
                    )
                );
            } else {
                // For files, process in two categories
                const ext = path.extname(name).toLowerCase();
                const isRoleOrRelationshipFile = ext === '.ojson5' || ext === '.rjson5' || ext === '.ojson' || ext === '.rjson';
                const isTimelineFile = ext === '.tjson5';

                if (isRoleOrRelationshipFile || isTimelineFile || /character-gallery|character|role|roles|sensitive-words|sensitive|vocabulary|vocab|regex-patterns|regex|-relationship|timeline/.test(name)) {
                    // Role related files: check format and mark errors
                    const allowed = ['.json5', '.txt', '.md', '.ojson', '.rjson', '.rjson5', '.ojson5', '.tjson5'];
                    const fileNode = new PackageNode(
                        vscode.Uri.file(full),
                        vscode.TreeItemCollapsibleState.None
                    );
                    if (!allowed.includes(ext)) {
                        fileNode.label += ' (Invalid Format)';
                        fileNode.iconPath = new vscode.ThemeIcon('error');
                        fileNode.contextValue = 'resourceFileError';
                    }
                    nodes.push(fileNode);
                } else {
                    // Other resource files: display all, set as general resource files
                    const fileNode = new PackageNode(
                        vscode.Uri.file(full),
                        vscode.TreeItemCollapsibleState.None
                    );
                    fileNode.contextValue = 'generalResourceFile'; // General resource file, not watched

                    // Set icon based on file type
                    const ext = path.extname(name).toLowerCase();
                    if (['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.svg', '.webp'].includes(ext)) {
                        fileNode.iconPath = new vscode.ThemeIcon('file-media');
                    } else if (['.doc', '.docx', '.pdf', '.txt', '.rtf'].includes(ext)) {
                        fileNode.iconPath = new vscode.ThemeIcon('file-text');
                    } else if (['.html', '.htm', '.xml'].includes(ext)) {
                        fileNode.iconPath = new vscode.ThemeIcon('file-code');
                    } else if (['.zip', '.rar', '.7z', '.tar', '.gz'].includes(ext)) {
                        fileNode.iconPath = new vscode.ThemeIcon('file-zip');
                    } else {
                        fileNode.iconPath = new vscode.ThemeIcon('file');
                    }

                    nodes.push(fileNode);
                }
            }
            return nodes;
        }, []);
    }
}

/**
 * Register view and commands in extension.ts
 */
export function registerPackageManagerView(context: vscode.ExtensionContext) {
    const ws = vscode.workspace.workspaceFolders;
    if (!ws) return;

    const rootFsPath = ws[0].uri.fsPath;
    const provider = new PackageManagerProvider(rootFsPath, context.workspaceState);

    // Register TreeDataProvider
    const treeView = vscode.window.createTreeView('packageManagerView', {
        treeDataProvider: provider,
        showCollapseAll: true,
        canSelectMany: true,
        dragAndDropController: new class implements vscode.TreeDragAndDropController<PackageNode> {
            dropMimeTypes = ['application/vnd.code.tree.packageManagerView','text/uri-list'];
            dragMimeTypes = ['text/uri-list'];
            async handleDrag(source: readonly PackageNode[], data: vscode.DataTransfer) {
                data.set('text/uri-list', new vscode.DataTransferItem(source.map(s=>s.resourceUri.toString()).join('\n')));
            }
            async handleDrop(target: PackageNode | undefined, data: vscode.DataTransfer, _token: vscode.CancellationToken) {
                try {
                    const urisRaw = data.get('text/uri-list')?.value as string | undefined;
                    if (!urisRaw) return;
                    const uris = urisRaw.split(/\r?\n/).filter(Boolean).map(u=>vscode.Uri.parse(u));

                    // Check if target is external folder
                    if (target && target.contextValue === 'externalRoleFolder') {
                        const result = await vscode.window.showWarningMessage(
                            `You are about to drag files/folders into the external role folder "${path.basename(target.resourceUri.fsPath)}".`,
                            { modal: true },
                            'Continue',
                            'Cancel'
                        );

                        if (result !== 'Continue') {
                            return;
                        }

                        // External folders allow dragging, but use special logic
                        const toDir = target.resourceUri.fsPath;
                        const paths = uris.map(u=>u.fsPath);
                        provider.setCut(paths);
                        await provider.pasteInto(toDir);
                        return;
                    }

                    // Default logic: drag to novel-helper or other directory
                    const toDir = target && fs.existsSync(target.resourceUri.fsPath) && fs.statSync(target.resourceUri.fsPath).isDirectory()? target.resourceUri.fsPath : path.join(rootFsPath,'novel-helper');
                    const paths = uris.map(u=>u.fsPath);
                    provider.setCut(paths);
                    await provider.pasteInto(toDir);
                } catch (err) {
                    vscode.window.showErrorMessage('Drag movement failed: '+err);
                }
            }
        }
    });

    // Listen for tree view expand/collapse events to save state
    context.subscriptions.push(
        treeView.onDidExpandElement(e => {
            provider.onDidExpandElement(e.element);
        }),
        treeView.onDidCollapseElement(e => {
            provider.onDidCollapseElement(e.element);
        }),
        treeView
    );

    // Command: open file with default application
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.openFileWithDefault', async (uri: vscode.Uri) => {
            try {
                // Use VS Code's default opening method
                await vscode.commands.executeCommand('vscode.open', uri);
            } catch (error) {
                vscode.window.showErrorMessage(`Unable to open file: ${error}`);
            }
        })
    );

    // Helper: per-file preference store key
    const PER_FILE_KEY = 'andrea.roleJson5.perFileOpen';

    function getPerFilePrefs(): Record<string, boolean> {
        return context.workspaceState.get<Record<string, boolean>>(PER_FILE_KEY, {});
    }


    // —— 引用维护命令 ——
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.showReferenceMaintenance', async () => {
            showReferenceMaintenancePanel(rootFsPath);
        })
    );

    // —— Copy / Cut / Paste commands ——
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.package.copy', (node: PackageNode | PackageNode[]) => {
            const nodes = Array.isArray(node)? node: treeView.selection.length? treeView.selection: [node];
            provider.setCopy(nodes.map(n=>n.resourceUri.fsPath));
            provider.setCut(null);
            vscode.window.setStatusBarMessage(`Copied ${nodes.length} items`, 2000);
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.package.cut', (node: PackageNode | PackageNode[]) => {
            const nodes = Array.isArray(node)? node: treeView.selection.length? treeView.selection: [node];
            provider.setCut(nodes.map(n=>n.resourceUri.fsPath));
            provider.setCopy(null);
            vscode.window.setStatusBarMessage(`Cut ${nodes.length} items`, 2000);
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.package.paste', async (target?: PackageNode) => {
            const dir = target && fs.existsSync(target.resourceUri.fsPath) && fs.statSync(target.resourceUri.fsPath).isDirectory()? target.resourceUri.fsPath: path.join(rootFsPath,'novel-helper');
            await provider.pasteInto(dir);
            vscode.window.setStatusBarMessage('Paste complete', 2000);
        })
    );

    // Command: open file
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.openFile', async (uri: vscode.Uri | PackageNode) => {
            try {
                // If passed a PackageNode, extract resourceUri
                const fileUri = uri instanceof vscode.Uri ? uri : (uri as PackageNode).resourceUri;

                // consult per-file preference and global config
                const prefs = getPerFilePrefs();
                const pref = prefs[fileUri.fsPath];
                const globalDefault = vscode.workspace.getConfiguration().get<boolean>('andrea.roleJson5.openWithRoleManager', true);

                const shouldOpenWithManager = typeof pref === 'boolean' ? pref : !!globalDefault;

                // Decide by extension: .json5 and .ojson are eligible for role manager.
                const ext = path.extname(fileUri.fsPath).toLowerCase();
                if (ext === '.json5' || ext === '.ojson') {
                    if (shouldOpenWithManager) {
                        try {
                            // ensure it's recognized as role-related before opening with manager
                            if (shouldUpdateRoles(fileUri.fsPath)) {
                                await vscode.commands.executeCommand('vscode.openWith', fileUri, 'andrea.roleJson5Editor');
                                return;
                            }
                        } catch (err) {
                            console.warn('openWith andrea.roleJson5Editor failed, fallback to vscode.open', err);
                        }
                    }
                    // fallback to VS Code default open for .json5
                    await vscode.commands.executeCommand('vscode.open', fileUri);
                    return;
                }

                // For markdown and all other types use VS Code default opening behavior
                await vscode.commands.executeCommand('vscode.open', fileUri);
                return;
            } catch (error) {
                vscode.window.showErrorMessage(`Unable to open file: ${error}`);
            }
        })
    );

        // Right-click quick toggle: whether to use role card manager to open JSON5 files (global boolean toggle)
        context.subscriptions.push(
            vscode.commands.registerCommand('AndreaNovelHelper.toggleRoleManagerOpenForFile', async (resource?: vscode.Uri) => {
                try {
                    const config = vscode.workspace.getConfiguration();
                    const key = 'andrea.roleJson5.openWithRoleManager';
                    const current = config.get<boolean>(key, true);
                    const target = !current;
                    // Prioritize updating workspace settings (if in a workspace), otherwise user settings
                    const targetScope = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
                    await config.update(key, target, targetScope);
                    vscode.window.showInformationMessage(`Successfully ${target ? 'enabled' : 'disabled'}: open JSON5 files with role card manager (global setting)`);
                } catch (e) {
                    console.error('[ANH] toggleRoleManagerOpenForFile error', e);
                    vscode.window.showErrorMessage('Failed to toggle role card manager opening method, please modify manually in settings.');
                }
            })
        );

    // Command: open with specific application
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.openWith', async (node: PackageNode) => {
            const filePath = node.resourceUri.fsPath;
            const fileName = path.basename(filePath);

            // Call VS Code's built-in "Open With" command directly
            try {
                await vscode.commands.executeCommand('explorer.openWith', node.resourceUri);
            } catch (error) {
                // If the above command is unavailable, provide a simplified selection menu
                const options = [
                    {
                        label: 'VS Code Editor',
                        description: 'Open in the current editor',
                        action: 'vscode'
                    },
                    {
                        label: 'VS Code New Window',
                        description: 'Open in a new VS Code window',
                        action: 'vscode-new'
                    },
                    {
                        label: 'System Default Program',
                        description: 'Open with the system default associated program',
                        action: 'system-default'
                    },
                    {
                        label: 'File Explorer',
                        description: 'Show in file explorer',
                        action: 'explorer'
                    }
                ];

                const selected = await vscode.window.showQuickPick(options, {
                    placeHolder: `Select how to open ${fileName}`,
                    title: 'Open With'
                });

                if (selected) {
                    await executeOpenAction(selected.action, node.resourceUri);
                }
            }
        })
    );

    // Command: reveal in file explorer
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.revealInExplorer', async (node: PackageNode) => {
            try {
                await vscode.commands.executeCommand('revealFileInOS', node.resourceUri);
            } catch (error) {
                vscode.window.showErrorMessage(`Unable to show file in file explorer: ${error}`);
            }
        })
    );

    // Command: delete package or file
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.deleteNode', async (node: PackageNode) => {
            const confirm = await vscode.window.showWarningMessage(
                `Delete ${node.label}?`, { modal: true }, 'Yes'
            );
            if (confirm === 'Yes') {
                const p = node.resourceUri.fsPath;
                statSync(p).isDirectory() ? fs.rmdirSync(p, { recursive: true }) : fs.unlinkSync(p);
                provider.refresh();
            }
        })
    );

    // Unified creation commands: role library / sensitive word library / vocabulary library (internal selection of json5 / txt / md)
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.createCharacterGallery', async (node: PackageNode | NewFileNode) => {
            const file = await promptForExtensionCustom(node.resourceUri.fsPath, { defaultBase: 'character-gallery', kind: 'character' });
            if (file) provider.refresh();
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.createSensitiveWords', async (node: PackageNode | NewFileNode) => {
            const file = await promptForExtensionCustom(node.resourceUri.fsPath, { defaultBase: 'sensitive-words', kind: 'sensitive' });
            if (file) provider.refresh();
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.createVocabulary', async (node: PackageNode | NewFileNode) => {
            const file = await promptForExtensionCustom(node.resourceUri.fsPath, { defaultBase: 'vocabulary', kind: 'vocabulary' });
            if (file) provider.refresh();
        })
    );

    // Added: commands to create ojson5 and rjson5 files
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.createRoleFile', async (node: PackageNode | NewFileNode) => {
            const file = await createRoleFile(node.resourceUri.fsPath);
            if (file) provider.refresh();
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.createRelationshipFile', async (node: PackageNode | NewFileNode) => {
            const file = await createRelationshipFile(node.resourceUri.fsPath);
            if (file) provider.refresh();
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.createTimelineFile', async (node: PackageNode | NewFileNode) => {
            const file = await createTimelineFile(node.resourceUri.fsPath);
            if (file) provider.refresh();
        })
    );

    // Command: create sub-package
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.createSubPackage', async (node: PackageNode | NewFileNode) => {
            const name = await vscode.window.showInputBox({ prompt: 'Sub-package name' });
            if (!name) return;
            const newDir = path.join(node.resourceUri.fsPath, name);
            if (fs.existsSync(newDir)) {
                vscode.window.showWarningMessage('Sub-package already exists');
            } else {
                fs.mkdirSync(newDir);
                provider.refresh();
            }
        })
    );

    // Command: rename package or file
    context.subscriptions.push(
        vscode.commands.registerCommand(
            'AndreaNovelHelper.renamePackage',
            async (node: PackageNode) => {
                const stat = fs.statSync(node.resourceUri.fsPath);
                if (stat.isDirectory()) {
                    // Original package rename logic
                    const oldName = node.label as string;
                    const newName = await vscode.window.showInputBox({
                        prompt: `Rename package ${oldName}`,
                        value: oldName
                    });
                    if (!newName || newName === oldName) {
                        return;
                    }

                    // Calculate old and new paths
                    const oldPath = node.resourceUri.fsPath;
                    const newPath = path.join(path.dirname(oldPath), newName);
                    if (fs.existsSync(newPath)) {
                        vscode.window.showErrorMessage(`Target name "${newName}" already exists`);
                        return;
                    }

                    // Rename folder
                    fs.renameSync(oldPath, newPath);
                    provider.refresh();
                } else {
                    // New file rename logic
                    const newFileName = await promptForFileRename(node);
                    if (newFileName) {
                        provider.refresh();
                    }
                }
            }
        )
    );

    // Old separate md / txt creation commands have been removed to avoid menu redundancy

    // Command: create regex patterns file
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.createRegexPatterns', async (node: PackageNode | NewFileNode) => {
            const file = await createRegexPatternsFile(node.resourceUri.fsPath);
            if (file) provider.refresh();
        })
    );

    // —— Use global file tracking system ——
    const helperRoot = path.join(rootFsPath, 'novel-helper');

    // Improved filtering logic: only focus on related files and directories
    const shouldRefresh = (filePath: string) => {
        const relativePath = path.relative(helperRoot, filePath);

        // Exclude outline directory
        if (relativePath.startsWith('outline' + path.sep) || relativePath === 'outline') {
            return false;
        }
        // Exclude internal database directory
        if (relativePath === '.anh-fsdb' || relativePath.startsWith('.anh-fsdb' + path.sep)) {
            return false;
        }
        // Exclude typo and comments directories
        if (relativePath.startsWith('typo' + path.sep) || relativePath === 'typo' ||
            relativePath.startsWith('comments' + path.sep) || relativePath === 'comments') {
            return false;
        }

        // If it's a directory change, always refresh (used to display structural changes)
        try {
            if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
                return true;
            }
        } catch (error) {
            // File might have been deleted, still need to refresh
        }

        // If it's a file, prioritize judging by extension: any .ojson5/.rjson5/.ojson/.rjson is regarded as a role/relationship file,
        // otherwise use keyword + extension combination judgment (old logic, compatible with other resource types)
        const fileName = path.basename(filePath);
        const ext = path.extname(fileName).toLowerCase();
        // Only allow .ojson5 and .rjson5 to be identified as role/relationship files even without keywords
        const autoExts = new Set(['.ojson5', '.rjson5' ,'tjson5']);

        if (autoExts.has(ext)) {
            return true;
        }

        const hasKeywords = /character-gallery|character|role|roles|sensitive-words|sensitive|vocabulary|vocab|regex-patterns|regex|-relationship|timeline/.test(fileName);
        const hasValidExtension = /\.(json5|txt|md|ojson|rjson|rjson5|ojson5|tjson5)$/i.test(fileName);

        return hasKeywords && hasValidExtension;
    };

    // Improved role data update judgment: any role/relationship extension triggers role data update (even if filename has no keywords)
    const shouldUpdateRoles = (filePath: string) => {
    const fileName = path.basename(filePath);
    const ext = path.extname(fileName).toLowerCase();
    const autoExts = new Set(['.ojson5', '.rjson5']);

    if (autoExts.has(ext)) return true;

    const hasKeywords = /character-gallery|character|role|roles|sensitive-words|sensitive|vocabulary|vocab|regex-patterns|timeline|regex/.test(fileName);
    const hasValidExtension = /\.(json5|txt|md|ojson|rjson|rjson5|ojson5|tjson5)$/i.test(fileName);

    return hasKeywords && hasValidExtension;
    };

    // Unified refresh handler function
    const handleFileChange = (event: FileChangeEvent) => {
        const filePath = event.filePath;

        // Only process files under the novel-helper directory
        if (!filePath.startsWith(helperRoot)) {
            return;
        }

        if (!shouldRefresh(filePath)) {
            return;
        }

        console.log(`Package Manager: detected file ${event.type} ${filePath}`);
        provider.refresh();

        // Only role-related files trigger role data update
        if (shouldUpdateRoles(filePath)) {
            try {
                if (event.type === 'delete') {
                    // File deletion: force full refresh
                    loadRoles(true);
                } else {
                    // File creation or modification: incremental update
                    loadRoles(false, [filePath]);
                }

                // Trigger decoration update
                try {
                    updateDecorations();
                } catch (error) {
                    console.error(`Decoration update failed: ${error}`);
                }

                // Show user notification
                const fileName = path.basename(filePath);
                const changeTypeMap: { [key: string]: string } = {
                    'create': 'created',
                    'delete': 'deleted',
                    'change': 'modified',
                    'rename': 'renamed'
                };
                vscode.window.showInformationMessage(`Detected role file ${changeTypeMap[event.type]}: ${fileName}`);
            } catch (error) {
                console.error(`Role data update failed: ${error}`);
            }
        }
    };

    // Register global file tracking callback
    registerFileChangeCallback('packageManager', handleFileChange);

    // Additionally listen for text document save events (more precise file content change detection)
    const saveWatcher = vscode.workspace.onDidSaveTextDocument((document) => {
        const filePath = document.uri.fsPath;

        // Check if under the novel-helper directory
        if (!filePath.startsWith(helperRoot)) {
            return;
        }

        if (shouldRefresh(filePath)) {
            console.log(`Package Manager: detected related file save ${filePath}`);
            provider.refresh();

            // Only role-related files trigger role data update
            if (shouldUpdateRoles(filePath)) {
                try {
                    loadRoles(false, [filePath]);

                    // Trigger decoration update
                    try {
                        updateDecorations();
                    } catch (error) {
                        console.error(`Decoration update failed: ${error}`);
                    }
                } catch (error) {
                    console.error(`Role data update failed: ${error}`);
                }
            }
        }
    });

    context.subscriptions.push(saveWatcher);

    // Cleanup function: unregister file tracking callback
    context.subscriptions.push({
        dispose: () => {
            unregisterFileChangeCallback('packageManager');
        }
    });
}

interface ExtensionCustomOptions { defaultBase: string; kind: 'character' | 'sensitive' | 'vocabulary'; }
async function promptForExtensionCustom(dir: string, opts: ExtensionCustomOptions): Promise<string | undefined> {
    const baseInput = await vscode.window.showInputBox({ prompt: 'Enter base filename (without extension, leave empty for default)', value: opts.defaultBase });
    if (baseInput === undefined) return; // Cancel
    const baseNameRaw = (baseInput.trim() || opts.defaultBase).replace(/\s+/g,'-');
    const extPick = await vscode.window.showQuickPick(['json5','txt','md'], { placeHolder: 'Select file format (json5 / txt / md)' });
    if (!extPick) return;
    const fileInfo = resolveFileConflict(dir, baseNameRaw, '.'+extPick);
    let initialContent = '';
    if (extPick === 'json5') {
        if (opts.kind === 'sensitive') initialContent = generateSensitiveWordsJson5();
        else if (opts.kind === 'vocabulary') initialContent = generateVocabularyJson5();
        else if (opts.kind === 'character') initialContent = generateCharacterGalleryJson5();
        else initialContent = '[\n  // New file\n]';
    } else if (extPick === 'txt') {
        if (opts.kind === 'character') initialContent = '# One role name per line (supports # / // comments)';
        else if (opts.kind === 'sensitive') initialContent = '# One sensitive word per line (supports # / // comments)';
        else if (opts.kind === 'vocabulary') initialContent = '# One vocabulary/term per line (supports # / // comments)';
    } else if (extPick === 'md') {
        if (opts.kind === 'character') initialContent = generateMarkdownRoleTemplate();
        else if (opts.kind === 'sensitive') initialContent = generateMarkdownSensitiveTemplate();
        else if (opts.kind === 'vocabulary') initialContent = generateMarkdownVocabularyTemplate();
        else initialContent = '# New File\n';
    }
    fs.writeFileSync(fileInfo.path, initialContent + (initialContent.endsWith('\n')? '':'\n'), 'utf8');
    // Auto-open new file
    try {
        const doc = await vscode.workspace.openTextDocument(fileInfo.path);
        await vscode.window.showTextDocument(doc, { preview: false });
    } catch (err) {
        console.warn('Failed to auto-open new file: ', err);
    }
    if (fileInfo.conflicted) vscode.window.showInformationMessage(`File already exists, automatically using name: ${path.basename(fileInfo.path)}`);
    return fileInfo.path;
}

async function createRegexPatternsFile(dir: string): Promise<string | undefined> {
    // Ask for custom filename
    const customName = await vscode.window.showInputBox({
        prompt: 'Enter custom name for regex patterns file (leave empty for default)',
        placeHolder: 'e.g.: dialogue highlighting, special formats, etc.'
    });

    // Generate filename
    let fileNameBase: string;
    if (customName && customName.trim()) {
        fileNameBase = `${customName.trim()}_regex-patterns`;
    } else {
        fileNameBase = 'regex-patterns';
    }
    const fileInfo = resolveFileConflict(dir, fileNameBase, '.json5');

    // Generate template content (imported from template generators)
    const template = generateRegexPatternsTemplate();
    fs.writeFileSync(fileInfo.path, template, 'utf8');
    const document = await vscode.workspace.openTextDocument(fileInfo.path);
    await vscode.window.showTextDocument(document);
    if (fileInfo.conflicted) vscode.window.showInformationMessage(`File already exists, automatically using name: ${path.basename(fileInfo.path)}`);
    return fileInfo.path;
}

// generateRegexPatternsTemplate 已迁移到 templates/templateGenerators


async function promptForFileRename(node: PackageNode): Promise<string | undefined> {
    const oldPath = node.resourceUri.fsPath;
    const oldName = path.basename(oldPath);
    const ext = path.extname(oldName).toLowerCase();
    const baseName = path.basename(oldName, ext);
    const dir = path.dirname(oldPath);

    // Detect current file type

    if (ext === '.md') {
        // Markdown parser functions already statically imported

        // Select file type
        const roleType = await vscode.window.showQuickPick(
            ['Role', 'Sensitive Words', 'Vocabulary'],
            {
                placeHolder: 'Select file type',
                title: `Rename file: ${oldName}`
            }
        );
        if (!roleType) return;

        // Ask for custom filename
        const customName = await vscode.window.showInputBox({
            prompt: `Enter custom name for ${roleType} file (leave empty for default)`,
            placeHolder: 'e.g.: major characters, forbidden words, etc.'
        });

        // Generate new filename
        let newFileName: string;
        if (customName && customName.trim()) {
            newFileName = generateCustomFileName(customName.trim(), roleType === 'Role' ? 'Role' : roleType === 'Sensitive Words' ? 'Sensitive' : 'Vocabulary');
        } else {
            newFileName = generateDefaultFileName(roleType === 'Role' ? 'Role' : roleType === 'Sensitive Words' ? 'Sensitive' : 'Vocabulary');
        }

        const newPath = path.join(dir, `${newFileName}.md`);

        if (newPath === oldPath) {
            return; // No change
        }

        if (fs.existsSync(newPath)) {
            vscode.window.showErrorMessage(`File ${newFileName}.md already exists`);
            return;
        }

        // Rename file
        fs.renameSync(oldPath, newPath);
        return newPath;
    }
    // Simplified rename flow for .json5 and .txt files
    else if (ext === '.json5' || ext === '.txt') {
        // Select file type
        const roleType = await vscode.window.showQuickPick(
            ['Role', 'Sensitive Words', 'Vocabulary'],
            {
                placeHolder: 'Select file type',
                title: `Rename file: ${oldName}`
            }
        );
        if (!roleType) return;

        // Ask for custom filename prefix
        const customName = await vscode.window.showInputBox({
            prompt: `Enter custom name for ${roleType} file (leave empty for default)`,
            placeHolder: 'e.g.: major characters, forbidden words, etc.'
        });

        // Generate new filename
        let newFileName: string;
        if (customName && customName.trim()) {
            // Format: customName_keyword
            const keyword = roleType === 'Role' ? 'character-gallery' :
                           roleType === 'Sensitive Words' ? 'sensitive-words' : 'vocabulary';
            newFileName = `${customName.trim()}_${keyword}`;
        } else {
            // Use default name
            newFileName = roleType === 'Role' ? 'character-gallery' :
                         roleType === 'Sensitive Words' ? 'sensitive-words' : 'vocabulary';
        }

        const newPath = path.join(dir, `${newFileName}${ext}`);

        if (newPath === oldPath) {
            return; // No changes
        }

        if (fs.existsSync(newPath)) {
            vscode.window.showErrorMessage(`File ${newFileName}${ext} already exists`);
            return;
        }

        // Rename file
        fs.renameSync(oldPath, newPath);
        return newPath;
    } else {
        // Simple rename for other file types
        const newName = await vscode.window.showInputBox({
            prompt: `Rename file ${oldName}`,
            value: baseName
        });

        if (!newName || newName === baseName) {
            return;
        }

        const newPath = path.join(dir, `${newName}${ext}`);

        if (fs.existsSync(newPath)) {
            vscode.window.showErrorMessage(`File ${newName}${ext} already exists`);
            return;
        }

        // Rename file
        fs.renameSync(oldPath, newPath);
        return newPath;
    }
}

/**
 * Execute different open actions
 */
async function executeOpenAction(action: string, uri: vscode.Uri): Promise<void> {
    try {
        switch (action) {
            case 'role-manager':
                await vscode.commands.executeCommand('AndreaNovelHelper.openWithRoleManager', uri);
                break;
            case 'text-editor':
                const doc = await vscode.workspace.openTextDocument(uri);
                await vscode.window.showTextDocument(doc, { preview: false });
                break;
            case 'system-default':
                await vscode.env.openExternal(uri);
                break;
            case 'explorer':
                await vscode.commands.executeCommand('revealFileInOS', uri);
                break;
            default:
                vscode.window.showErrorMessage(`Unknown open method: ${action}`);
        }
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to open file: ${error}`);
    }
}

/** Create role file (.ojson5) */
async function createRoleFile(dir: string): Promise<string | undefined> {
    const name = await vscode.window.showInputBox({
        prompt: 'Enter role filename',
        placeHolder: 'e.g.: main-characters'
    });
    if (!name) return;

    const fileName = name.endsWith('.ojson5') ? name : `${name}.ojson5`;
    const filePath = path.join(dir, fileName);

    if (fs.existsSync(filePath)) {
        vscode.window.showErrorMessage(`File ${fileName} already exists`);
        return;
    }

    // Generate initial content for role file
    const initialContent = generateRoleFileTemplate();

    fs.writeFileSync(filePath, initialContent, 'utf8');

    // Auto-open new file
    try {
        const doc = await vscode.workspace.openTextDocument(filePath);
        await vscode.window.showTextDocument(doc, { preview: false });
    } catch (err) {
        console.warn('Failed to auto-open new file: ', err);
    }

    vscode.window.showInformationMessage(`Role file ${fileName} created successfully`);
    return filePath;
}
/** Create relationship file (.rjson5) */
async function createRelationshipFile(dir: string): Promise<string | undefined> {
    const name = await vscode.window.showInputBox({
        prompt: 'Enter relationship filename',
        placeHolder: 'e.g.: character-relationships'
    });
    if (!name) return;

    const fileName = name.endsWith('.rjson5') ? name : `${name}.rjson5`;
    const filePath = path.join(dir, fileName);

    if (fs.existsSync(filePath)) {
        vscode.window.showErrorMessage(`File ${fileName} already exists`);
        return;
    }

    // Generate initial content for relationship file
    const initialContent = generateRelationshipFileTemplate();

    fs.writeFileSync(filePath, initialContent, 'utf8');

    // Auto-open new file
    try {
        const doc = await vscode.workspace.openTextDocument(filePath);
        await vscode.window.showTextDocument(doc, { preview: false });
    } catch (err) {
        console.warn('Failed to auto-open new file: ', err);
    }

    vscode.window.showInformationMessage(`Relationship file ${fileName} created successfully`);
    return filePath;
}
/** Generate role file template */
function generateRoleFileTemplate(): string {
    const id = generateUUIDv7();
    return `[
    // === Example Role (can be deleted or modified) ===
    {
        uuid: "${id}",
        name: "Example Role",
        type: "Protagonist",
        affiliation: "Example Affiliation",
        aliases: ["Example"],
        color: "#FFA500",
        description: "This is an example role to illustrate the role file format.",
        age: 25,
        gender: "Unknown",
        occupation: "Example Occupation"
    }
]`;
}

/** Generate relationship file template */
function generateRelationshipFileTemplate(): string {
    const src = generateUUIDv7();
    const tgt = generateUUIDv7();
    return `{
    // === Character Relationship Configuration File ===
    "relationships": [
        // Example relationship (can be deleted or modified)
        {
            "sourceRoleUuid": "${src}",
            "targetRoleUuid": "${tgt}",
            "relationshipType": "Friend",
            "description": "Good friends who grew up together",
            "strength": 8,
            "isPublic": true,
            "tags": ["Friendship", "Childhood"],
            "metadata": {
                "startChapter": 1,
                "developmentStage": "Stable"
            }
        }
    ]
}`;
}

/** Create timeline file (.tjson5) */
async function createTimelineFile(dir: string): Promise<string | undefined> {
    const name = await vscode.window.showInputBox({
        prompt: 'Enter timeline filename',
        placeHolder: 'e.g.: story-timeline'
    });
    if (!name) return;

    const fileName = name.endsWith('.tjson5') ? name : `${name}.tjson5`;
    const filePath = path.join(dir, fileName);

    if (fs.existsSync(filePath)) {
        vscode.window.showErrorMessage(`File ${fileName} already exists`);
        return;
    }

    // Generate initial content for timeline file
    const initialContent = generateTimelineFileTemplate();

    fs.writeFileSync(filePath, initialContent, 'utf8');

    // Auto-open new file
    try {
        const doc = await vscode.workspace.openTextDocument(filePath);
        await vscode.window.showTextDocument(doc, { preview: false });
    } catch (err) {
        console.warn('Failed to auto-open new file: ', err);
    }

    vscode.window.showInformationMessage(`Timeline file ${fileName} created successfully`);
    return filePath;
}
/** Generate timeline file template */
function generateTimelineFileTemplate(): string {
    return `{
    // === Timeline Configuration File ===
    "events": [],
    "connections": []
}`;
}

// Show reference maintenance panel
async function showReferenceMaintenancePanel(workspaceRoot: string) {
    try {
        // Get role and reference statistics
        const stats = await getReferenceStats(workspaceRoot);

        // Create quick pick panel
        const options: vscode.QuickPickItem[] = [
            {
                label: '$(database) Clean absolute paths in database',
                description: 'Clean absolute paths in role files to avoid path dependency issues',
                detail: 'Scan all role files and convert absolute paths to relative paths'
            },
            {
                label: '$(refresh) Rebuild role reference index',
                description: 'Re-analyze and establish reference relationships between roles',
                detail: 'Scan role files and update the reference relationship database'
            },
            {
                label: '$(graph) Open role reference heatmap',
                description: 'Visually view the strength of reference relationships between roles',
                detail: 'Display the heat distribution of role references in a chart'
            }
        ];

        const selected = await vscode.window.showQuickPick(options, {
            placeHolder: `Current Stats: ${stats.roleCount} roles, ${stats.referenceCount} references`,
            title: 'Reference Maintenance Operations'
        });

        if (selected) {
            await executeReferenceMaintenanceAction(selected.label, workspaceRoot);
        }
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to show reference maintenance panel: ${error}`);
    }
}

// Get role and reference status information
async function getReferenceStats(workspaceRoot: string): Promise<{ roleCount: number; referenceCount: number }> {
    try {
        // Get role count from global relationship manager
        const roleCount = globalRelationshipManager.getAllRoles().size;

        // Execute command to get role reference data statistics
        const roleReferenceData = await vscode.commands.executeCommand<any>('AndreaNovelHelper.circlePacking.getRoleReferenceData');
        let referenceCount = 0;

        if (roleReferenceData && roleReferenceData.items) {
            referenceCount = roleReferenceData.items.reduce((total: number, item: any) => total + (item.count || 0), 0);
        }

        return { roleCount, referenceCount };
    } catch (error) {
        console.error('Failed to get reference stats:', error);
        // If getting reference stats fails, at least return role count
        try {
            const roleCount = globalRelationshipManager.getAllRoles().size;
            return { roleCount, referenceCount: 0 };
        } catch (roleError) {
            console.error('Failed to get role count as well:', roleError);
            return { roleCount: 0, referenceCount: 0 };
        }
    }
}

// Execute reference maintenance action
async function executeReferenceMaintenanceAction(actionLabel: string, workspaceRoot: string): Promise<void> {
    try {
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: 'Executing reference maintenance operation',
            cancellable: true
        }, async (progress, token) => {
            progress.report({ increment: 0, message: `Executing: ${actionLabel}` });

            if (actionLabel.includes('Clean absolute paths in database')) {
                progress.report({ increment: 20, message: 'Cleaning absolute paths...' });
                await vscode.commands.executeCommand('AndreaNovelHelper.cleanAbsolutePaths');
                progress.report({ increment: 80, message: 'Absolute path cleaning complete' });
            } else if (actionLabel.includes('Rebuild role reference index')) {
                progress.report({ increment: 20, message: 'Rebuilding reference index...' });
                await vscode.commands.executeCommand('AndreaNovelHelper.rebuildRoleIndex');
                progress.report({ increment: 80, message: 'Reference index rebuild complete' });
            } else if (actionLabel.includes('Open role reference heatmap')) {
                progress.report({ increment: 20, message: 'Preparing heatmap data...' });
                await vscode.commands.executeCommand('AndreaNovelHelper.openRoleHeatmap');
                progress.report({ increment: 80, message: 'Heatmap opened' });
            }

            progress.report({ increment: 100, message: 'Operation complete' });
        });

        vscode.window.showInformationMessage(`Reference maintenance operation complete: ${actionLabel}`);
    } catch (error) {
        vscode.window.showErrorMessage(`Failed to execute reference maintenance operation: ${error}`);
    }
}
