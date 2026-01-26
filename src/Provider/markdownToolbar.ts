/* eslint-disable curly */
import * as vscode from 'vscode';

let disposables: vscode.Disposable[] = [];
let statusBarItem: vscode.StatusBarItem | undefined;

const MD_KIND_ROOT = vscode.CodeActionKind.Refactor.append('markdown');

class MarkdownCodeActionProvider implements vscode.CodeActionProvider {
    provideCodeActions(
        document: vscode.TextDocument,
        range: vscode.Range | vscode.Selection,
        context: vscode.CodeActionContext,
        token: vscode.CancellationToken
    ): vscode.CodeAction[] {
        // Check if configuration is enabled
        const config = vscode.workspace.getConfiguration('AndreaNovelHelper');
        const toolbarEnabled = config.get<boolean>('markdownToolbarEnabled', true);
        if (!toolbarEnabled) return [];

        // Only provide actions when there is selected text
        if (range.isEmpty) return [];

        // Only provide actions in markdown and plaintext files
        if (!['markdown', 'plaintext'].includes(document.languageId)) return [];

        const selectedText = document.getText(range);
        if (!selectedText.trim()) return [];

        const actions: vscode.CodeAction[] = [];

        // Inline formatting actions
        actions.push(this.createFormatAction(`$(text-size) ${vscode.l10n.t('Bold')}`, 'bold', range));
        actions.push(this.createFormatAction(`$(italic) ${vscode.l10n.t('Italic')}`, 'italic', range));
        actions.push(this.createFormatAction(`$(edit) ${vscode.l10n.t('Strikethrough')}`, 'strike', range));
        actions.push(this.createFormatAction(`$(symbol-string) ${vscode.l10n.t('Inline Code')}`, 'code', range));
        actions.push(this.createLinkAction(`$(link-external) ${vscode.l10n.t('Convert to Link')}`, range));

        // Heading actions
        actions.push(this.createBlockAction(`$(symbol-text) ${vscode.l10n.t('H1 Heading')}`, 'h1', range));
        actions.push(this.createBlockAction(`$(symbol-text) ${vscode.l10n.t('H2 Heading')}`, 'h2', range));
        actions.push(this.createBlockAction(`$(symbol-text) ${vscode.l10n.t('H3 Heading')}`, 'h3', range));
        actions.push(this.createBlockAction(`$(symbol-text) ${vscode.l10n.t('H4 Heading')}`, 'h4', range));

        // List and other block-level formatting actions
        actions.push(this.createBlockAction(`$(list-flat) ${vscode.l10n.t('Unordered List')}`, 'ul', range));
        actions.push(this.createBlockAction(`$(list-ordered) ${vscode.l10n.t('Ordered List')}`, 'ol', range));
        actions.push(this.createBlockAction(`$(checklist) ${vscode.l10n.t('Task List')}`, 'task', range));
        actions.push(this.createBlockAction(`$(quote) ${vscode.l10n.t('Quote')}`, 'quote', range));

        // Clear format action
        if (this.hasMarkdownFormatting(selectedText)) {
            actions.push(this.createClearAction(`$(clear-all) ${vscode.l10n.t('Clear Format')}`, range));
        }

        // Add option to open full menu
        actions.push(this.createMenuAction(`$(tools) ${vscode.l10n.t('More Format Options...')}`, range));

        return actions;
    }

    // private createFormatAction(title: string, action: string, range: vscode.Range): vscode.CodeAction {
    //     const codeAction = new vscode.CodeAction(title, vscode.CodeActionKind.Empty.append('markdown.format'));
    //     codeAction.command = {
    //         command: 'AndreaNovelHelper.applyMarkdownFormat',
    //         title: title,
    //         arguments: [action, range]
    //     };
    //     return codeAction;
    // }
    private createFormatAction(title: string, action: string, range: vscode.Range) {
        const kind = vscode.CodeActionKind.Source.append('markdown').append('format');
        const codeAction = new vscode.CodeAction(title, kind);
        codeAction.command = {
            command: 'AndreaNovelHelper.applyMarkdownFormat',
            title,
            arguments: [action, range]
        };
        return codeAction;
    }


    private createLinkAction(title: string, range: vscode.Range): vscode.CodeAction {
        const codeAction = new vscode.CodeAction(title, vscode.CodeActionKind.Empty.append('markdown.format'));
        codeAction.command = {
            command: 'AndreaNovelHelper.applyMarkdownFormat',
            title: title,
            arguments: ['link', range]
        };
        return codeAction;
    }

    private createBlockAction(title: string, action: string, range: vscode.Range): vscode.CodeAction {
        const codeAction = new vscode.CodeAction(title, vscode.CodeActionKind.Empty.append('markdown.format'));
        codeAction.command = {
            command: 'AndreaNovelHelper.applyMarkdownFormat',
            title: title,
            arguments: [action, range]
        };
        return codeAction;
    }

    private createClearAction(title: string, range: vscode.Range): vscode.CodeAction {
        const codeAction = new vscode.CodeAction(title, vscode.CodeActionKind.Empty.append('markdown.format'));
        codeAction.command = {
            command: 'AndreaNovelHelper.applyMarkdownFormat',
            title: title,
            arguments: ['clear', range]
        };
        return codeAction;
    }

    private createMenuAction(title: string, range: vscode.Range): vscode.CodeAction {
        const codeAction = new vscode.CodeAction(title, vscode.CodeActionKind.Empty.append('markdown.format'));
        codeAction.command = {
            command: 'AndreaNovelHelper.showMarkdownFormatMenu',
            title: title,
            arguments: []
        };
        return codeAction;
    }

    private isMultilineSelection(range: vscode.Range): boolean {
        return range.start.line !== range.end.line;
    }

    private hasMarkdownFormatting(text: string): boolean {
        return /(\*\*.*?\*\*|\*.*?\*|`.*?`|~~.*?~~|\[.*?\]\(.*?\)|^#+\s|^>\s|^[-*+]\s|^\d+\.\s)/m.test(text);
    }
}

export function activateMarkdownToolbar(context: vscode.ExtensionContext) {
    // Register code action provider
    const codeActionProvider = new MarkdownCodeActionProvider();
    const codeActionDisposable = vscode.languages.registerCodeActionsProvider(
        ['markdown', 'plaintext'],
        codeActionProvider,
        {
            providedCodeActionKinds: [MD_KIND_ROOT]
        }
    );

    const showForSelection = (editor: vscode.TextEditor) => {
        // Only active for markdown and plaintext
        if (!['markdown', 'plaintext'].includes(editor.document.languageId)) {
            hideStatusBar();
            return;
        }

        // Check if toolbar is enabled from configuration
        const config = vscode.workspace.getConfiguration('AndreaNovelHelper');
        const toolbarEnabled = config.get<boolean>('markdownToolbarEnabled', true);
        if (!toolbarEnabled) {
            hideStatusBar();
            return;
        }

        const sel = editor.selection;
        if (!sel || sel.isEmpty) {
            hideStatusBar();
            return;
        }

        // Show status bar toolbar
        showStatusBarToolbar(editor, sel);
    };

    // Listeners: selection change, visible ranges change, active editor change, configuration change
    disposables.push(
        codeActionDisposable,
        vscode.window.onDidChangeTextEditorSelection(e => e.textEditor && showForSelection(e.textEditor)),
        vscode.window.onDidChangeActiveTextEditor(ed => ed && showForSelection(ed)),
        vscode.window.onDidChangeTextEditorVisibleRanges(e => e.textEditor && showForSelection(e.textEditor)),
        vscode.workspace.onDidChangeConfiguration(e => {
            if (e.affectsConfiguration('AndreaNovelHelper.markdownToolbar')) {
                const ed = vscode.window.activeTextEditor;
                if (ed) showForSelection(ed);
            }
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.applyMarkdownFormat', async (action: string, range: vscode.Range) => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;

            // Temporarily set selection, then apply formatting
            const originalSelection = editor.selection;
            const selection = new vscode.Selection(range.start, range.end);
            editor.selection = selection;

            const msg = { type: 'format', action: action };
            await handleMessage(msg, editor);

            // Restore original selection
            editor.selection = originalSelection;
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.toggleMarkdownToolbar', () => {
            const config = vscode.workspace.getConfiguration('AndreaNovelHelper');
            const currentEnabled = config.get<boolean>('markdownToolbarEnabled', true);
            const newEnabled = !currentEnabled;

            config.update('markdownToolbarEnabled', newEnabled, vscode.ConfigurationTarget.Global).then(() => {
                const ed = vscode.window.activeTextEditor;
                if (!ed) return;
                if (newEnabled) {
                    showForSelection(ed);
                    vscode.window.showInformationMessage(vscode.l10n.t('Markdown toolbar enabled'));
                } else {
                    hideStatusBar();
                    vscode.window.showInformationMessage(vscode.l10n.t('Markdown toolbar disabled'));
                }
            });
        }),
        vscode.commands.registerCommand('AndreaNovelHelper.showMarkdownFormatMenu', async () => {
            const editor = vscode.window.activeTextEditor;
            if (!editor) return;

            const selection = editor.selection;
            if (!selection || selection.isEmpty) return;

            const items = [
                { label: `$(bold) ${vscode.l10n.t('Bold')}`, action: 'bold' },
                { label: `$(italic) ${vscode.l10n.t('Italic')}`, action: 'italic' },
                { label: `$(strikethrough) ${vscode.l10n.t('Strikethrough')}`, action: 'strike' },
                { label: `$(code) ${vscode.l10n.t('Inline Code')}`, action: 'code' },
                { label: `$(link) ${vscode.l10n.t('Link')}`, action: 'link' },
                { label: `$(heading) ${vscode.l10n.t('H1 Heading')}`, action: 'h1' },
                { label: `$(heading) ${vscode.l10n.t('H2 Heading')}`, action: 'h2' },
                { label: `$(heading) ${vscode.l10n.t('H3 Heading')}`, action: 'h3' },
                { label: `$(heading) ${vscode.l10n.t('H4 Heading')}`, action: 'h4' },
                { label: `$(list-unordered) ${vscode.l10n.t('Unordered List')}`, action: 'ul' },
                { label: `$(list-ordered) ${vscode.l10n.t('Ordered List')}`, action: 'ol' },
                { label: `$(quote) ${vscode.l10n.t('Quote')}`, action: 'quote' },
                { label: `$(tasklist) ${vscode.l10n.t('Task List')}`, action: 'task' },
                { label: `$(clear-all) ${vscode.l10n.t('Clear Format')}`, action: 'clear' }
            ];

            const selected = await vscode.window.showQuickPick(items, {
                placeHolder: vscode.l10n.t('Select Markdown formatting option')
            });

            if (selected) {
                const msg = { type: 'format', action: selected.action };
                await handleMessage(msg, editor);
            }
        })
    );

    // Initial display
    if (vscode.window.activeTextEditor) {
        showForSelection(vscode.window.activeTextEditor);
    }

    // Register to context
    context.subscriptions.push(...disposables);
}

export function deactivateMarkdownToolbar() {
    hideStatusBar();
    disposables.forEach(d => d.dispose());
    disposables = [];
}

function hideStatusBar() {
    statusBarItem?.hide();
}

function showStatusBarToolbar(editor: vscode.TextEditor, selection: vscode.Selection) {
    if (!statusBarItem) {
        // Keep in bottom right to avoid interfering with other features
        statusBarItem = vscode.window.createStatusBarItem('andrea.markdownToolbar', vscode.StatusBarAlignment.Right, 100);
        statusBarItem.name = vscode.l10n.t('Markdown Toolbar');
    }

    const selectedText = editor.document.getText(selection);
    const cleanedText = selectedText.replace(/\r?\n+/g, ' ').trim();
    const truncatedText = cleanedText.length > 5 ? cleanedText.substring(0, 5) + '...' : cleanedText;

    // Use more prominent icon and text
    statusBarItem.text = `$(tools) MD Format: "${truncatedText}"`;
    statusBarItem.tooltip = vscode.l10n.t('Markdown Formatting Tool - Click to open options');
    statusBarItem.command = 'AndreaNovelHelper.showMarkdownFormatMenu';
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.prominentBackground');
    statusBarItem.show();

    // Status bar as a fallback, mainly relying on code actions
}

async function showQuickFormatOptions(editor: vscode.TextEditor, selection: vscode.Selection) {
    const commonFormats = [
        { label: `$(bold) ${vscode.l10n.t('Bold')} **${vscode.l10n.t('text')}**`, action: 'bold', description: vscode.l10n.t('Set selected text to bold') },
        { label: `$(italic) ${vscode.l10n.t('Italic')} *${vscode.l10n.t('text')}*`, action: 'italic', description: vscode.l10n.t('Set selected text to italic') },
        { label: `$(strikethrough) ${vscode.l10n.t('Strikethrough')} ~~${vscode.l10n.t('text')}~~`, action: 'strike', description: vscode.l10n.t('Set selected text to strikethrough') },
        { label: `$(code) ${vscode.l10n.t('Code')} \`${vscode.l10n.t('text')}\``, action: 'code', description: vscode.l10n.t('Set selected text to inline code') },
        { label: `$(link) ${vscode.l10n.t('Link')} [${vscode.l10n.t('text')}](url)`, action: 'link', description: vscode.l10n.t('Convert selected text to link') },
        { label: `$(heading) ${vscode.l10n.t('H1 Heading')} # ${vscode.l10n.t('text')}`, action: 'h1', description: vscode.l10n.t('Convert selected text to level 1 heading') },
        { label: `$(heading) ${vscode.l10n.t('H2 Heading')} ## ${vscode.l10n.t('text')}`, action: 'h2', description: vscode.l10n.t('Convert selected text to level 2 heading') },
        { label: `$(list-unordered) ${vscode.l10n.t('Unordered List')} - ${vscode.l10n.t('text')}`, action: 'ul', description: vscode.l10n.t('Convert selected text to unordered list') },
        { label: `$(clear-all) ${vscode.l10n.t('Clear Format')}`, action: 'clear', description: vscode.l10n.t('Remove all Markdown formatting') }
    ];

    const selected = await vscode.window.showQuickPick(commonFormats, {
        placeHolder: vscode.l10n.t('Select common Markdown format'),
        matchOnDescription: true
    });

    if (selected) {
        const msg = { type: 'format', action: selected.action };
        await handleMessage(msg, editor);

        // Show success hint after formatting complete
        const selectedText = editor.document.getText(selection);
        const truncatedText = selectedText.length > 15 ? selectedText.substring(0, 15) + '...' : selectedText;
        vscode.window.showInformationMessage(
            vscode.l10n.t('✅ Applied {0} format to: "{1}"', selected.label.split(' ')[1], truncatedText)
        );
    }
}

async function handleMessage(msg: any, editor: vscode.TextEditor) {
    if (msg?.type !== 'format') return;

    const action = msg.action as string;
    // Get latest selection (user might have adjusted selection before clicking button)
    const sel = editor.selection;
    if (!sel) return;

    if (['bold', 'italic', 'strike', 'code', 'link'].includes(action)) {
        await inlineFormat(editor, sel, action as any);
    } else if (['clear'].includes(action)) {
        await clearFormat(editor, sel);
    } else {
        await blockFormat(editor, sel, action as any);
    }
}

// —— Inline Format —— //
async function inlineFormat(
    editor: vscode.TextEditor,
    sel: vscode.Selection,
    action: 'bold' | 'italic' | 'strike' | 'code' | 'link'
) {
    const doc = editor.document;
    const text = doc.getText(sel);
    let left = '', right = '';

    if (action === 'bold') { left = right = '**'; }
    if (action === 'italic') { left = right = '*'; }
    if (action === 'strike') { left = right = '~~'; }
    if (action === 'code') { left = right = '`'; }
    if (action === 'link') {
        const url = await vscode.window.showInputBox({
            prompt: vscode.l10n.t('Enter link URL'),
            value: 'https://',
            placeHolder: vscode.l10n.t('Please enter the full link address')
        });
        if (!url) return;
        const linkText = text.trim() ? text : vscode.l10n.t('Link Text');
        const replaced = `[${linkText}](${url})`;
        await editor.edit(ed => ed.replace(sel, replaced), {
            undoStopAfter: true,
            undoStopBefore: true
        });
        return;
    }

    const replaced = `${left}${text}${right}`;
    await editor.edit(ed => ed.replace(sel, replaced), {
        undoStopAfter: true,
        undoStopBefore: true
    });
}

// —— Block-level Format (Multiline) —— //
async function blockFormat(
    editor: vscode.TextEditor,
    sel: vscode.Selection,
    action: 'h1' | 'h2' | 'h3' | 'h4' | 'ul' | 'ol' | 'quote' | 'task'
) {
    const doc = editor.document;
    const start = sel.start.line;
    const end = sel.end.line + (sel.end.character === 0 ? 0 : 1); // Selection to the middle of the line also counts to that line
    const edits: { range: vscode.Range, text: string }[] = [];

    for (let line = start; line < end; line++) {
        const r = new vscode.Range(
            new vscode.Position(line, 0),
            new vscode.Position(line, Number.MAX_SAFE_INTEGER)
        );
        const lineText = doc.getText(r).replace(/\r?\n?$/, '');

        let newText = lineText;
        if (action === 'h1') newText = prefixOnce(lineText, '# ');
        if (action === 'h2') newText = prefixOnce(lineText, '## ');
        if (action === 'h3') newText = prefixOnce(lineText, '### ');
        if (action === 'h4') newText = prefixOnce(lineText, '#### ');
        if (action === 'ul') newText = prefixOnce(lineText, lineText.match(/^\s*[-*+]\s+/) ? '' : '- ');
        if (action === 'ol') newText = numbered(lineText);
        if (action === 'quote') newText = prefixOnce(lineText, '> ');
        if (action === 'task') newText = prefixOnce(lineText, lineText.match(/^\s*[-*+]\s*\[[ x]\]\s+/) ? '' : '- [ ] ');

        if (newText !== lineText) {
            edits.push({ range: r, text: newText });
        }
    }

    if (edits.length) {
        await editor.edit(ed => edits.forEach(e => ed.replace(e.range, e.text)), {
            undoStopAfter: true,
            undoStopBefore: true
        });
    }

    // Simple ordered list: maintain user's original indentation, unify to "1. "
    function numbered(s: string): string {
        const m = s.match(/^(\s*)(?:\d+\.\s+)?(.*)$/);
        if (!m) return s;
        return `${m[1]}1. ${m[2]}`;
    }

    function prefixOnce(s: string, p: string): string {
        if (!p) return s;
        const re = new RegExp('^' + p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        return re.test(s) ? s : p + s;
    }
}

// —— Clear Format —— //
async function clearFormat(editor: vscode.TextEditor, sel: vscode.Selection) {
    const doc = editor.document;
    const text = doc.getText(sel);

    // Remove various Markdown formats
    let cleaned = text
        // Remove bold
        .replace(/\*\*(.*?)\*\*/g, '$1')
        .replace(/__(.*?)__/g, '$1')
        // Remove italic
        .replace(/\*(.*?)\*/g, '$1')
        .replace(/_(.*?)_/g, '$1')
        // Remove strikethrough
        .replace(/~~(.*?)~~/g, '$1')
        // Remove inline code
        .replace(/`(.*?)`/g, '$1')
        // Remove link (keep text)
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        // Remove image (keep alt text)
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');

    // If multiline selection, handle block-level format too
    if (sel.start.line !== sel.end.line) {
        const lines = cleaned.split('\n');
        const cleanedLines = lines.map(line => {
            return line
                // Remove headings
                .replace(/^#+\s*/, '')
                // Remove list markers
                .replace(/^(\s*)[-*+]\s*(\[[ x]\]\s*)?/, '$1')
                .replace(/^(\s*)\d+\.\s*/, '$1')
                // Remove quotes
                .replace(/^>\s*/, '');
        });
        cleaned = cleanedLines.join('\n');
    }

    await editor.edit(ed => ed.replace(sel, cleaned), {
        undoStopAfter: true,
        undoStopBefore: true
    });
}
