import * as vscode from 'vscode';
import * as path from 'path';

/** Execute specific open action */
export async function executeOpenAction(action: string, uri: vscode.Uri): Promise<void> {
    switch (action) {
        case 'vscode':
            await vscode.window.showTextDocument(uri);
            break;
        case 'vscode-new':
            try {
                await vscode.commands.executeCommand('vscode.openWith', uri, 'default', vscode.ViewColumn.Beside);
            } catch {
                await vscode.window.showTextDocument(uri, { viewColumn: vscode.ViewColumn.Beside });
            }
            break;
        case 'system-default':
            await vscode.env.openExternal(uri);
            break;
        case 'explorer':
            await vscode.commands.executeCommand('revealFileInOS', uri);
            break;
        default:
            await vscode.window.showTextDocument(uri);
            break;
    }
}

/** Call VS Code's built-in openWith, fallback to custom QuickPick if it fails */
export async function showOpenWith(uri: vscode.Uri) : Promise<void> {
    try {
        await vscode.commands.executeCommand('explorer.openWith', uri);
    } catch (error) {
        const fileName = path.basename(uri.fsPath);
        const options = [
            { label: 'VS Code Editor', description: 'Open in the current editor', action: 'vscode' },
            { label: 'VS Code Side-by-side', description: 'Open in a new VS Code group beside the current one', action: 'vscode-new' },
            { label: 'System Default Program', description: 'Open with the system default associated program', action: 'system-default' },
            { label: 'File Explorer', description: 'Show in file explorer', action: 'explorer' }
        ];
        const selected = await vscode.window.showQuickPick(options, {
            placeHolder: `Choose how to open ${fileName}`,
            title: 'Open With'
        });
        if (selected) {
            await executeOpenAction(selected.action, uri);
        }
    }
}

/** Register openWith command only once (skip if already registered) */
export async function ensureRegisterOpenWith(context: vscode.ExtensionContext) {
    const cmds = await vscode.commands.getCommands(true);
    if (cmds.includes('AndreaNovelHelper.openWith')) { return; }
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.openWith', async (node: any) => {
            const uri: vscode.Uri = node?.resourceUri || node?.uri || node;
            if (!(uri instanceof vscode.Uri)) { return; }
            await showOpenWith(uri);
        })
    );
}
