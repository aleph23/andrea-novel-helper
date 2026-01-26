/* eslint-disable curly */
import * as vscode from 'vscode';
import { loadRoles } from '../activate';
import * as path from 'path';
import { updateDecorations } from '../events/updateDecorations';
import { selectOrCreateFile } from './addRoleFileSelector';
import { addRoleToFile } from '../utils/roleFileHandler';
import { generateRoleNameHash } from '../utils/uuidUtils';

export const addVocabulary = async () => {
    // Get default filename from configuration and handle path prefix
    const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
    let defaultFileName = cfg.get<string>('vocabularyFile') || 'vocabulary.json5';

    // If configuration path contains novel-helper/ prefix, remove it
    if (defaultFileName.startsWith('novel-helper/')) {
        defaultFileName = defaultFileName.substring('novel-helper/'.length);
    }

    // Select or create vocabulary file (supports multiple formats, only shows vocabulary files)
    const fullPath = await selectOrCreateFile(
        'Vocabulary',
        defaultFileName,
        {
            includeMd: true,      // Support Markdown format
            includeOjson5: true,   // Support OJSON5 format
            // Add vocabulary specific filtering: exclude character and sensitive word related files
            customFilter: (fileName: string) => {
                const lowerFileName = fileName.toLowerCase();
                // Exclude character related files
                const roleKeywords = ['character', 'role', 'gallery', '角色', '人物'];
                // Sensitive word files are already handled in base filtering
                return !roleKeywords.some(keyword => lowerFileName.includes(keyword));
            }
        }
    );

    if (!fullPath) {
        return; // User cancelled or error
    }

    // File already exists, use directly (selection or creation function already handles file creation)

    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const sel = editor.selection;
    const name = editor.document.getText(sel).trim();
    if (!name) {
        vscode.window.showWarningMessage('Please select text as vocabulary');
        return;
    }

    const description = await vscode.window.showInputBox({
        placeHolder: 'Enter vocabulary description (optional)'
    });
    const color = await vscode.window.showInputBox({
        placeHolder: 'Enter hex color, e.g. #00AAFF (optional)',
        validateInput: v => {
            return v && !/^#([0-9A-Fa-f]{6})$/.test(v) ? 'Please enter a valid #RRGGBB format' : null;
        }
    });

    // Create new vocabulary object
    const newVocab: any = {
        name,
        type: "Vocabulary",
        uuid: generateRoleNameHash(name)
    };
    if (description) newVocab.description = description;
    if (color) newVocab.color = color;

    // Use unified file processing function to add vocabulary
    const success = addRoleToFile(fullPath, newVocab);

    if (success) {
        const fileName = path.basename(fullPath);
        vscode.window.showInformationMessage(`Added vocabulary "${name}" to ${fileName}`, { modal: true }, 'Close');
    } else {
        vscode.window.showErrorMessage(`Failed to add vocabulary`);
        return;
    }

    loadRoles();
    updateDecorations();
};
