import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import JSON5 from 'json5';
import { generateExampleRoleList, generateMarkdownRoleTemplate } from '../templates/templateGenerators';
import { projectInitPromptScheduled } from '../wizard/workspaceInitCheck';

/**
 * Registered during activation: Detect if the default rolesFile exists;
 * If it doesn't exist and the project initialization wizard won't pop up, prompt the user to create an example role library.
 * Change in logic: No longer skipped just because "other arbitrary description files" exist—because functions like creating roles from selection depend on a default role library.
 */
export function registerMissingRolesBootstrap(context: vscode.ExtensionContext) {
    try {
        const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
        const rolesFile = cfg.get<string>('rolesFile');
        const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!rolesFile || !wsRoot) { return; }
        const absPath = path.isAbsolute(rolesFile) ? rolesFile : path.join(wsRoot, rolesFile);

        if (fs.existsSync(absPath)) { return; } // Already exists, no prompt needed

        // If project initialization wizard is scheduled to pop up, leave it to the wizard to handle instead of repeat prompting
        if (projectInitPromptScheduled) {
            return;
        }

        const showPrompt = async () => {
            const choice = await vscode.window.showInformationMessage(
                `Role library file "${rolesFile}" does not exist, would you like to create an example role library?`,
                { modal: true },
                'Create',
                'Skip'
            );
            if (choice === 'Create') {
                const example = generateExampleRoleList();
                fs.mkdirSync(path.dirname(absPath), { recursive: true });
                fs.writeFileSync(absPath, JSON5.stringify(example, null, 2), 'utf8');
                // Also create a markdown example role file (if it doesn't exist)
                try {
                    const dir = path.dirname(absPath);
                    const mdExample = path.join(dir, 'example-role.md');
                    if (!fs.existsSync(mdExample)) {
                        fs.writeFileSync(mdExample, generateMarkdownRoleTemplate(), 'utf8');
                    }
                } catch { /* ignore */ }
                vscode.window.showInformationMessage(`Created example role library: ${rolesFile} (including example-role.md)`);
                // Trigger reloading roles (delay slightly to avoid competing with activation phase)
                setTimeout(() => {
                    vscode.commands.executeCommand('AndreaNovelHelper.refreshRoles');
                }, 200);
            }
        };

        // Delay a bit to avoid fighting focal point with other initialization prompts
        setTimeout(showPrompt, 800);
    } catch { /* ignore */ }
}
