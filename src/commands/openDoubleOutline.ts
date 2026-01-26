import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { dir_outline_url, file_outline_url, outlineFS } from '../activate';
import { ensureOutlineFileExists } from '../utils/outline';

export async function openDoubleOutline() {
    const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
    const outlineRootRel = cfg.get<string>('outlinePath', 'novel-helper/outline');
    const wsFolders = vscode.workspace.workspaceFolders;
    if (!wsFolders?.length) {
        return vscode.window.showErrorMessage('Please open a workspace first');
    }
    const wsRoot = wsFolders[0].uri.fsPath;
    const outlineRoot = path.join(wsRoot, outlineRootRel);

    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        return vscode.window.showInformationMessage('Please open a file first');
    }

    // 1. Calculate relative path & directory level
    const fileUri = editor.document.uri;
    const rel = path.relative(wsRoot, fileUri.fsPath);
    const parts = rel.split(path.sep);
    const dirParts = parts.slice(0, -1);
    const fileBase = path.basename(parts.pop()!, '.md');
    const folderKey = dirParts.length
        ? dirParts[dirParts.length - 1]
        : 'root';

    // 2. Construct relative paths for two outlines
    const outlineDirRel = dirParts.join('/');
    const folderOutlineRel = outlineDirRel
        ? `${outlineDirRel}/${folderKey}_dir_outline.md`
        : `root_dir_outline.md`;
    const fileOutlineRel = outlineDirRel
        ? `${outlineDirRel}/${fileBase}_outline.md`
        : `${fileBase}_outline.md`;
    const fullFileName = path.basename(fileUri.fsPath);


    // 3. Ensure physical file exists
    const physFolderPath = path.join(outlineRoot, folderOutlineRel);
    const physFilePath = path.join(outlineRoot, fileOutlineRel);
    fs.mkdirSync(path.dirname(physFolderPath), { recursive: true });
    ensureOutlineFileExists(
        physFolderPath,
        '📁Directory Outline',
        `Directory: ${folderKey}`
    );

    ensureOutlineFileExists(
        physFilePath,
        '📄File Outline',
        `File: ${fullFileName}`
    );


    if (!outlineFS) { return; }
    outlineFS.refreshByTraditionalRel(folderOutlineRel);
    outlineFS.refreshByTraditionalRel(fileOutlineRel);

    // 1) Open "Directory Outline" in the second column
    if (!dir_outline_url || !file_outline_url) {
        return vscode.window.showErrorMessage('Outline URL not properly set, please check configuration or restart VS Code');
    }
    await vscode.commands.executeCommand(
        'vscode.open',
        vscode.Uri.parse(dir_outline_url),
        { viewColumn: vscode.ViewColumn.Two, preview: false }
    );

    // 2) Focus on the second column
    await vscode.commands.executeCommand('workbench.action.focusSecondEditorGroup');

    // 3) Split screen in the second column (top and bottom)
    await vscode.commands.executeCommand('workbench.action.splitEditorDown');

    // 4) Move focus to the bottom split
    await vscode.commands.executeCommand('workbench.action.focusBelowGroup');

    // 5) Open "File Outline" in the bottom split (currently focused group)
    await vscode.commands.executeCommand(
        'vscode.open',
        vscode.Uri.parse(file_outline_url),
        { preview: false }
    );
    // 6) Close the copy of Directory Outline in the bottom split
    const tabs = vscode.window.tabGroups.activeTabGroup.tabs;
    const folderTab = tabs.find(tab =>
        tab.input instanceof vscode.TabInputText &&
        tab.input.uri.path === vscode.Uri.parse(<string>dir_outline_url).path
    );

    if (folderTab) {
        await vscode.window.tabGroups.close(folderTab);
    }
}
