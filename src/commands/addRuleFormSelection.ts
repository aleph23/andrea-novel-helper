/* eslint-disable curly */
import * as vscode from 'vscode';
import { loadRoles } from '../activate';
import * as path from 'path';
import { updateDecorations } from '../events/updateDecorations';
import { selectOrCreateFile } from './addRoleFileSelector';
import { addRoleToFile } from '../utils/roleFileHandler';
import { generateRoleNameHash } from '../utils/uuidUtils';

export const addRoleFromSelection = async () => {
    // Get default filename from configuration and handle path prefix
    const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
    let defaultFileName = cfg.get<string>('rolesFile') || 'character-gallery.json5';

    // If configuration path contains novel-helper/ prefix, remove it
    if (defaultFileName.startsWith('novel-helper/')) {
        defaultFileName = defaultFileName.substring('novel-helper/'.length);
    }

    // Select or create role file (supports multiple formats, only shows role files)
    const fullPath1 = await selectOrCreateFile(
        'Role',
        defaultFileName,
        {
            includeMd: true,      // Support Markdown format
            includeOjson5: true,   // Support OJSON5 format
            // Add role specific filtering: exclude vocabulary related files
            customFilter: (fileName: string) => {
                const lowerFileName = fileName.toLowerCase();
                // Exclude vocabulary related files - filter out if it contains vocabulary keywords
                const vocabKeywords = ['vocabulary', 'vocab', 'term', '词汇', '术语'];
                return !vocabKeywords.some(keyword => lowerFileName.includes(keyword));
            }
        }
    );

    if (!fullPath1) {
        return; // User cancelled or error
    }

    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const sel = editor.selection;
    const name = editor.document.getText(sel).trim();
    if (!name) {
        vscode.window.showWarningMessage('Please select text as character name');
        return;
    }

    const type = await vscode.window.showQuickPick(
        ['Protagonist', 'Supporting Character', 'Guest Character'],
        { placeHolder: 'Select character type' }
    );
    if (!type) return;

    const affiliation = await vscode.window.showInputBox({ placeHolder: 'Enter affiliation tags (optional)' });
    const description = await vscode.window.showInputBox({ placeHolder: 'Enter character description (optional)' });
    const color = await vscode.window.showInputBox({
        placeHolder: 'Enter hex color, e.g. #E60033 (optional)',
        validateInput: v => v && !/^#([0-9A-Fa-f]{6})$/.test(v) ? 'Please enter a valid #RRGGBB format' : null
    });

    // Use selected file path
    const fullPath = fullPath1;

    // Create new role object
    const newRole: any = {
        name,
        type,
        uuid: generateRoleNameHash(name)
    };
    if (affiliation) newRole.affiliation = affiliation;
    if (description) newRole.description = description;
    if (color) newRole.color = color;

    // Use unified file processing function to add role
    const success = addRoleToFile(fullPath, newRole);

    if (success) {
        const fileName = path.basename(fullPath);
        vscode.window.showInformationMessage(`Added role "${name}" to ${fileName}`);
    } else {
        vscode.window.showErrorMessage(`Failed to add role`);
        return;
    }

    // Refresh
    loadRoles();
    updateDecorations();
};
