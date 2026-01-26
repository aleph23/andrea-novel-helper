/* src/commands/openRoleSource.ts */
import * as vscode from 'vscode';
import { findDefinitionInFile } from '../Provider/defProv';   // ← The path is adjusted according to your project structure
import { Role } from '../extension';                          // ← only used name / sourcePath

export const OpenRoleSourceCommandId = 'andrea.openRoleSource';

type ArgsTuple = [string, string]; // [roleName, fsPath]

/** Parse command input parameters, compatible with multiple forms */
function parseArgs(args: any[]): { name?: string; fsPath?: string } {
    let name: string | undefined;
    let fsPath: string | undefined;

    const a0 = args[0];

    // 1) Common: Array as the first input parameter [name, fsPath]
    if (Array.isArray(a0) && typeof a0[0] === 'string') {
        [name, fsPath] = a0 as ArgsTuple;
    }
    // 2) Might also be restored as two independent parameters
    else if (typeof args[0] === 'string' && typeof args[1] === 'string') {
        [name, fsPath] = args as unknown as ArgsTuple;
    }
    // 3) JSON string
    else if (typeof a0 === 'string') {
        try {
            const parsed = JSON.parse(a0);
            if (Array.isArray(parsed)) {[name, fsPath] = parsed as ArgsTuple;}
            else if (parsed && typeof parsed === 'object') {
                name = parsed.name ?? parsed.roleName;
                fsPath = parsed.fsPath ?? parsed.path;
            }
        } catch { /* ignore */ }
    }
    // 4) Single object
    else if (a0 && typeof a0 === 'object') {
        name = a0.name ?? a0.roleName;
        fsPath = a0.fsPath ?? a0.path;
    }

    return { name, fsPath };
}

/** Register andrea.openRoleSource command */
export function registerOpenRoleSource(context: vscode.ExtensionContext) {
    const disp = vscode.commands.registerCommand(OpenRoleSourceCommandId, async (...args: any[]) => {
        // Debug logs (can be closed as needed)
        try { console.log('[andrea.openRoleSource] raw args:', JSON.stringify(args)); }
        catch { console.log('[andrea.openRoleSource] raw args (non-serializable):', args); }

        try {
            let { name, fsPath } = parseArgs(args);

            if (!name || !fsPath) {
                vscode.window.showErrorMessage('[andrea.openRoleSource] Missing parameters: [name, fsPath] required');
                return;
            }

            // Unify local file path (Windows separator is more stable)
            fsPath = vscode.Uri.file(fsPath).fsPath;

            // Use minimal Role info to calculate definition position
            const roleStub = { name, sourcePath: fsPath } as unknown as Role;
            const loc =
                findDefinitionInFile(roleStub, fsPath) ??
                new vscode.Location(vscode.Uri.file(fsPath), new vscode.Position(0, 0));

            // Open and locate
            const doc = await vscode.workspace.openTextDocument(loc.uri);
            const editor = await vscode.window.showTextDocument(doc, { preview: false });
            const p = loc.range?.start ?? new vscode.Position(0, 0);
            editor.selection = new vscode.Selection(p, p);
            editor.revealRange(new vscode.Range(p, p), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        } catch (err) {
            console.error('[andrea.openRoleSource] failed:', err);
            vscode.window.showErrorMessage('[andrea.openRoleSource] Open/locate failed, see console log for details.');
        }
    });

    context.subscriptions.push(disp);
}
