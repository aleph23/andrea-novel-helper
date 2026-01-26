/* eslint-disable curly */
import * as vscode from 'vscode';
import { loadRoles } from '../activate';
import * as path from 'path';
import { updateDecorations } from '../events/updateDecorations';
import { selectOrCreateFile } from './addRoleFileSelector';
import { addRoleToFile } from '../utils/roleFileHandler';
import { generateRoleNameHash } from '../utils/uuidUtils';



export const addSensitiveCmd_obj = async () => {
    // Get default filename from configuration and handle path prefix
    const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
    let defaultFileName = cfg.get<string>('sensitiveWordsFile') || 'sensitive-words.json5';

    // If configuration path contains novel-helper/ prefix, remove it
    if (defaultFileName.startsWith('novel-helper/')) {
        defaultFileName = defaultFileName.substring('novel-helper/'.length);
    }

    // Select or create sensitive word file (supports multiple formats)
    const fullPath = await selectOrCreateFile(
        'Sensitive Word',
        defaultFileName,
        {
            includeMd: true,      // Support Markdown format
            includeOjson5: true,   // Support OJSON5 format
            // Add sensitive word specific filtering: exclude character and vocabulary related files
            customFilter: (fileName: string) => {
                const lowerFileName = fileName.toLowerCase();
                // Exclude character related files
                const roleKeywords = ['character', 'role', 'gallery', '角色', '人物'];
                // Exclude vocabulary related files
                const vocabKeywords = ['vocabulary', 'vocab', 'term', '词汇', '术语'];
                return !roleKeywords.some(keyword => lowerFileName.includes(keyword)) &&
                       !vocabKeywords.some(keyword => lowerFileName.includes(keyword));
            }
        }
    );

    if (!fullPath) {
        return; // User cancelled or error
    }

    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const sel = editor.selection;
    const name = editor.document.getText(sel).trim();
    if (!name) {
        vscode.window.showWarningMessage('Please select text as sensitive word');
        return;
    }

    // Do not ask for type, directly fixed to "Sensitive Word"
    const description = await vscode.window.showInputBox({
        placeHolder: 'Enter sensitive word description (optional)'
    });
    const color = await vscode.window.showInputBox({
        placeHolder: 'Enter hex color, e.g. #FF0000 (optional, default is red)',
        validateInput: v => {
            return v && !/^#([0-9A-Fa-f]{6})$/.test(v) ? 'Please enter a valid #RRGGBB format' : null;
        }
    });

    // Create new sensitive word object
    const newSensitive: any = {
        name,
        type: "Sensitive Word",
        uuid: generateRoleNameHash(name),
        color: color || "#FF0000"
    };
    if (description) newSensitive.description = description;

    // Use unified file processing function to add sensitive word
    const success = addRoleToFile(fullPath, newSensitive);

    if (success) {
        const fileName = path.basename(fullPath);
        vscode.window.showInformationMessage(`Added sensitive word "${name}" to ${fileName}`, { modal: true }, 'Close');
    } else {
        vscode.window.showErrorMessage(`Failed to add sensitive word`);
        return;
    }

    // Refresh global character list (including special characters)
    loadRoles();
    updateDecorations();
};
