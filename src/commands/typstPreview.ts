/* eslint-disable semi */
import * as vscode from 'vscode'
import * as path from 'path'
import * as fs from 'fs'
import { templateRegistry } from '../typst/templateRegistry'
import { parseMarkdownDoc, firstH1, firstHeading } from '../typst/mdParser'
import { renderFromTemplate, getTypstFS } from '../typst/exportService'
import { TypstMemoryProvider } from '../Provider/fileSystem/TypstMemoryProvider'
import { TypstPreviewStatusBar } from '../Provider/typstPreviewStatusBar'
import { ensureBuildTempBase } from '../typst/tempPaths'

/**
 * Global status bar manager
 */
let typstPreviewStatusBar: TypstPreviewStatusBar | undefined

export function setTypstPreviewStatusBar(statusBar: TypstPreviewStatusBar): void {
    typstPreviewStatusBar = statusBar
}

export function getTypstPreviewStatusBar(): TypstPreviewStatusBar | undefined {
    return typstPreviewStatusBar
}
/**
 * Open Typst real-time preview
 * Directly generate Typst content from the currently edited Markdown document and display the preview
 */
export async function openTypstPreview(typstFS: TypstMemoryProvider | undefined, log: (msg: string, err?: any) => void) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showErrorMessage('No editor open');
        return;
    }

    const doc = editor.document;
    // Only handle markdown and plaintext documents
    if (doc.languageId !== 'markdown' && doc.languageId !== 'plaintext') {
        vscode.window.showErrorMessage('Only Markdown or plain text documents are supported');
        return;
    }

    // Generate Typst content
    try {
        const cfg = vscode.workspace.getConfiguration('andrea.typst');
        const templatesDir = cfg.get<string>('templatesDir') ||
            path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '', 'templates', 'typst');
        const defaultTemplate = cfg.get<string>('defaultTemplate') || 'sample';
        const storage = cfg.get<'memory' | 'file'>('preview.storage') || 'memory';

        // Let user choose template
        let selectedTemplate = defaultTemplate;
        const templates = templateRegistry.list();
        if (templates.length > 1) {
            const picks = templates.map(t => ({
                label: t.name,
                description: t.root,
                value: t.name
            }));
            const selected = await vscode.window.showQuickPick(picks, {
                placeHolder: 'Select Typst Template',
                canPickMany: false
            });
            if (!selected) { return; } // User cancelled the selection
            selectedTemplate = selected.value;
        } else if (templates.length === 1) {
            selectedTemplate = templates[0].name;
        }

        const md = doc.getText();
        const docParsed = parseMarkdownDoc(md);
        const blocks = docParsed.blocks as any[];

        const h1 = firstH1(blocks);
        const anyHeading = firstHeading(blocks);
        const filename = path.basename(doc.uri.fsPath).replace(/\.[^\.]+$/, '');

        let title = docParsed.meta.defTitle || '';
        if (!title) {
            title = h1?.text || anyHeading?.text || filename;
        }

        const ctx = {
            meta: {
                title,
                subtitle: docParsed.meta.subtitle,
                category: docParsed.meta.category,
                filename,
                doc_dir: path.dirname(doc.uri.fsPath),
                auto_time: new Date().toLocaleString(),
                main_title_text: h1?.text,
                main_title_level: h1 ? 1 : undefined
            },
            blocks
        };

        let previewUri: vscode.Uri;
        let tempAssetsDir: string | undefined;

        if (storage === 'file') {
            // Use file storage mode
            const tempDirConfig = cfg.get<string>('preview.tempDir') || '${workspaceFolder}/build/typst/preview';
            const tempDir = tempDirConfig.replace('${workspaceFolder}', vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '');

            try {
                fs.mkdirSync(tempDir, { recursive: true });
            } catch (err) {
                vscode.window.showErrorMessage(`Failed to create temporary directory: ${tempDir}`);
                throw err;
            }

            // Create assets subdirectory in the preview file directory
            tempAssetsDir = path.join(tempDir, 'assets');
            try {
                fs.mkdirSync(tempAssetsDir, { recursive: true });
            } catch (err) {
                log(`Failed to create assets directory: ${err}`, err);
            }

            const filePath = path.join(tempDir, `${filename}.typ`);

            // Set assets directory to context
            (ctx.meta as any).assets_dir = tempAssetsDir;

            const typ = await renderFromTemplate(selectedTemplate, templatesDir, ctx);
            if (!typ || typ.trim().length === 0) {
                vscode.window.showErrorMessage('Typst rendering failed: content is empty');
                return;
            }

            fs.writeFileSync(filePath, typ, 'utf8');
            previewUri = vscode.Uri.file(filePath);
            log(`Wrote Typst preview file: ${filePath}`);
        } else {
            // Use memory disk storage mode
            if (!typstFS) {
                vscode.window.showErrorMessage('Typst memory disk not initialized');
                return;
            }

            // Create assets directory in default temporary directory
            try {
                const tmpBase = ensureBuildTempBase();
                const tmpDir = fs.mkdtempSync(path.join(tmpBase, 'preview-tmp-'));
                tempAssetsDir = path.join(tmpDir, 'assets');
                fs.mkdirSync(tempAssetsDir, { recursive: true });
                (ctx.meta as any).assets_dir = tempAssetsDir;
            } catch (err) {
                log(`Failed to create temporary assets directory: ${err}`, err);
            }

            const typ = await renderFromTemplate(selectedTemplate, templatesDir, ctx);
            if (!typ || typ.trim().length === 0) {
                vscode.window.showErrorMessage('Typst rendering failed: content is empty');
                return;
            }

            previewUri = typstFS.mapDocumentToMemory(doc.uri, typ);
            log(`Mapped Typst to memory disk: ${previewUri.toString()}`);
        }

        // Record mapping from document to preview URI (including used template)
        documentPreviewMap.set(doc.uri.fsPath, { uri: previewUri, storage, assetsDir: tempAssetsDir, template: selectedTemplate });

        // Update status bar
        const statusBar = getTypstPreviewStatusBar();
        if (statusBar) {
            statusBar.markPreviewEnabled(doc.uri.fsPath, selectedTemplate);
        }

        // Open preview file in a new column
        await vscode.window.showTextDocument(previewUri, { viewColumn: vscode.ViewColumn.Beside, preview: false });
        log(`Opened Typst preview: ${previewUri.toString()}`);
    } catch (err) {
        vscode.window.showErrorMessage(`Failed to open Typst preview: ${err instanceof Error ? err.message : String(err)}`);
        log(`Failed to open Typst preview`, err);
    }
}

/**
 * Track mapping from document to preview URI
 */
const documentPreviewMap = new Map<string, { uri: vscode.Uri; storage: 'memory' | 'file'; assetsDir?: string; template: string }>();

/**
 * Create document change listener, auto-update Typst preview
 */
export function createOnChangeTypstPreview(typstFS: TypstMemoryProvider | undefined, log: (msg: string, err?: any) => void) {
    return async (event: vscode.TextDocumentChangeEvent) => {
        const doc = event.document;
        // Only handle markdown and plaintext documents
        if (doc.languageId !== 'markdown' && doc.languageId !== 'plaintext') { return; }

        // Check if the document has a preview file
        const previewInfo = documentPreviewMap.get(doc.uri.fsPath);
        if (!previewInfo) { return; }

        // Delay update to avoid frequent re-rendering (throttling)
        const updateKey = `typst-update-${doc.uri.fsPath}`;
        const existingTimeout = (globalThis as any)[updateKey];
        if (existingTimeout) { clearTimeout(existingTimeout); }

        (globalThis as any)[updateKey] = setTimeout(async () => {
            try {
                const cfg = vscode.workspace.getConfiguration('andrea.typst');
                const templatesDir = cfg.get<string>('templatesDir') ||
                    path.join(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '', 'templates', 'typst');
                const defaultTemplate = cfg.get<string>('defaultTemplate') || 'sample';

                const md = doc.getText();
                const docParsed = parseMarkdownDoc(md);
                const blocks = docParsed.blocks as any[];

                const h1 = firstH1(blocks);
                const anyHeading = firstHeading(blocks);
                const filename = path.basename(doc.uri.fsPath).replace(/\.[^\.]+$/, '');

                let title = docParsed.meta.defTitle || '';
                if (!title) {
                    title = h1?.text || anyHeading?.text || filename;
                }

                const ctx = {
                    meta: {
                        title,
                        subtitle: docParsed.meta.subtitle,
                        category: docParsed.meta.category,
                        filename,
                        doc_dir: path.dirname(doc.uri.fsPath),
                        auto_time: new Date().toLocaleString(),
                        main_title_text: h1?.text,
                        main_title_level: h1 ? 1 : undefined
                    },
                    blocks
                };

                // Use the assets directory saved during preview
                if (previewInfo.assetsDir) {
                    (ctx.meta as any).assets_dir = previewInfo.assetsDir;
                }

                // Use the template saved during preview (instead of default template)
                const typ = await renderFromTemplate(previewInfo.template, templatesDir, ctx);
                if (!typ) { return; }

                if (previewInfo.storage === 'file') {
                    // Update file storage
                    const filePath = previewInfo.uri.fsPath;
                    fs.writeFileSync(filePath, typ, 'utf8');
                    log(`Auto-updated Typst preview file: ${doc.uri.fsPath}`);
                } else {
                    // Update memory disk storage
                    const typstFSLocal = getTypstFS();
                    if (typstFSLocal) {
                        const memPath = `/typst/current/${filename}.typ`;
                        typstFSLocal.updateMemoryContent(memPath, typ);
                        log(`Auto-updated Typst memory preview: ${doc.uri.fsPath}`);
                    }
                }
            } catch (err) {
                // Silently handle auto-update errors, don't interrupt editing
                console.warn('[Typst] Auto-update preview failed', err);
            }
            delete (globalThis as any)[updateKey];
        }, 1000); // 1s throttle
    };
}

/**
 * Switch Typst template
 */
export async function changeTypstTemplate(typstFS: TypstMemoryProvider | undefined, log: (msg: string, err?: any) => void) {
    if (!typstFS) {
        vscode.window.showErrorMessage('Typst memory disk not initialized');
        return;
    }

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showErrorMessage('没有打开的编辑器');
        return;
    }

    const doc = editor.document;
    if (doc.languageId !== 'markdown' && doc.languageId !== 'plaintext') {
        vscode.window.showErrorMessage('Only Markdown or plain text documents are supported');
        return;
    }

    // Check if the document has a preview file
    const previewInfo = documentPreviewMap.get(doc.uri.fsPath);
    if (!previewInfo) {
        vscode.window.showErrorMessage('Please open Typst preview first');
        return;
    }

    try {
        const templates = templateRegistry.list();
        if (templates.length === 0) {
            vscode.window.showErrorMessage('No available templates');
            return;
        }

        const picks = templates.map(t => ({
            label: t.name,
            description: t.root,
            value: t.name
        }));

        const selected = await vscode.window.showQuickPick(picks, {
            placeHolder: 'Select Typst Template',
            canPickMany: false
        });

        if (!selected) { return; }

        // Save selected template to configuration
        const cfg = vscode.workspace.getConfiguration('andrea.typst');
        await cfg.update('defaultTemplate', selected.value, vscode.ConfigurationTarget.Global);
        vscode.window.showInformationMessage(`Template switched: ${selected.value}`);

        // Re-generate preview
        await openTypstPreview(typstFS, log);
        log(`Switched Typst template: ${selected.value}`);
    } catch (err) {
        vscode.window.showErrorMessage(`Failed to switch template: ${err instanceof Error ? err.message : String(err)}`);
        log(`Failed to switch template`, err);
    }
}

/**
 * Close Typst preview
 */
export async function closeTypstPreview(log: (msg: string, err?: any) => void) {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showErrorMessage('No editor open');
        return;
    }

    const doc = editor.document;
    if (doc.languageId !== 'markdown' && doc.languageId !== 'plaintext') {
        vscode.window.showErrorMessage('Only Markdown or plain text documents are supported');
        return;
    }

    const previewInfo = documentPreviewMap.get(doc.uri.fsPath);
    if (!previewInfo) {
        vscode.window.showInformationMessage('No preview for this document');
        return;
    }

    try {
        // Remove mapping
        documentPreviewMap.delete(doc.uri.fsPath);

        // Update status bar
        const statusBar = getTypstPreviewStatusBar();
        if (statusBar) {
            statusBar.markPreviewDisabled(doc.uri.fsPath);
        }

        vscode.window.showInformationMessage('Typst preview closed');
        log(`Closed Typst preview: ${doc.uri.fsPath}`);
    } catch (err) {
        vscode.window.showErrorMessage(`Failed to close preview: ${err instanceof Error ? err.message : String(err)}`);
        log(`Failed to close preview`, err);
    }
}

/**
 * Register Typst preview related commands
 */
export function registerTypstPreviewCommands(context: vscode.ExtensionContext, typstFS: TypstMemoryProvider | undefined, log: (msg: string, err?: any) => void) {
    // Register open Typst real-time preview command
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.openTypstPreview', async () => {
            await openTypstPreview(typstFS, log);
        })
    );

    // Register close Typst preview command
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.closeTypstPreview', async () => {
            await closeTypstPreview(log);
        })
    );

    // Register switch Typst template command
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.changeTypstTemplate', async () => {
            await changeTypstTemplate(typstFS, log);
        })
    );

    // Register Typst content refresh command
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.refreshTypstContent', () => {
            if (!typstFS) { return; }
            typstFS.clearAll();
        })
    );

    // Listen for document changes, auto-update Typst preview in memory disk
    const onChangeTypstPreview = createOnChangeTypstPreview(typstFS, log);
    context.subscriptions.push(vscode.workspace.onDidChangeTextDocument(onChangeTypstPreview));
}
