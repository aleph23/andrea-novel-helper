import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { outlineFS } from '../activate';
import { ensureOutlineFileExists } from '../utils/outline';

export function refreshOpenOutlines() {
    const active = vscode.window.activeTextEditor;
    if (!active || active.document.uri.scheme !== 'file') {
        return;
    }

    // Lazy Mode: Only generate/refresh outline when there is an open andrea-outline editor
    const cfgLazy = vscode.workspace.getConfiguration('AndreaNovelHelper');
    const lazyMode = cfgLazy.get<boolean>('outline.lazyMode', true);
    if (lazyMode) {
        const anyOutlineVisible = vscode.window.visibleTextEditors.some(ed => ed.document.uri.scheme === 'andrea-outline');
        if (!anyOutlineVisible) {
            return; // Outline view not open, skip generation to avoid pointless disk writing/dirty fragments
        }
    }

    // —— 1) Reuse openDoubleOutline logic to calculate relative paths for the two outlines corresponding to the current file ——
    const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
    const outlineRootRel = cfg.get<string>('outlinePath', 'novel-helper/outline');
    const wsFolders = vscode.workspace.workspaceFolders;
    if (!wsFolders?.length) { return; }
    const wsRoot = wsFolders[0].uri.fsPath;
    const outlineRoot = path.join(wsRoot, outlineRootRel);

    const rel = path.relative(wsRoot, active.document.uri.fsPath);
    const parts = rel.split(path.sep);
    const dirParts = parts.slice(0, -1);
    const temp =parts.pop()!;
    const baseName = path.basename(temp, '.md');
    const folderKey = dirParts.length ? dirParts[dirParts.length - 1] : 'root';
    const outlineDirRel = dirParts.join('/');
    const folderOutlineRel = outlineDirRel
        ? `${outlineDirRel}/${folderKey}_dir_outline.md`
        : `root_dir_outline.md`;
    const fileOutlineRel = outlineDirRel
        ? `${outlineDirRel}/${baseName}_outline.md`
        : `${baseName}_outline.md`;
    const fullFileName = path.basename(temp);


    // 3. Ensure physical files exist
    const physFolderPath = path.join(outlineRoot, folderOutlineRel);
    const physFilePath = path.join(outlineRoot, fileOutlineRel);
    fs.mkdirSync(path.dirname(physFolderPath), { recursive: true });
    ensureOutlineFileExists(
        physFolderPath,
        '📁Folder Outline',
        `Folder: ${folderKey}`
    );

    ensureOutlineFileExists(
        physFilePath,
        '📄File Outline',
        `File: ${fullFileName}`
    );

    if (outlineFS !== undefined) {
        console.log(`[RefreshOutlines] Refreshing outline: ${folderOutlineRel} & ${fileOutlineRel}`);
        outlineFS.refreshByTraditionalRel(folderOutlineRel);
        outlineFS.refreshByTraditionalRel(fileOutlineRel);
    }else {
        console.warn('[RefreshOutlines] outlineFS undefined, cannot refresh outline');
    }
}
