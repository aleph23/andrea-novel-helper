import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

/** Detect if the current workspace is completely missing any description files; if so, prompt to run the initialization wizard */
// Flag whether a project initialization wizard prompt has already been scheduled (used to avoid conflicts with other initialization hints)
export let projectInitPromptScheduled = false;

export function maybePromptProjectInit() {
  try {
    const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
    const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!wsRoot) { return; }
    const nhDir = path.join(wsRoot, 'novel-helper');
    const configuredFiles = [
      cfg.get<string>('rolesFile'),
      cfg.get<string>('sensitiveWordsFile'),
      cfg.get<string>('vocabularyFile'),
      cfg.get<string>('regexPatternsFile')
    ].filter(Boolean).map(p => path.join(wsRoot, p!));
    const anyConfiguredExists = configuredFiles.some(p => fs.existsSync(p));
    const roleFileNameKeywords = [
      'character-gallery','character','role','roles',
      'sensitive-words','sensitive','vocabulary','vocab',
      'regex-patterns','regex'
    ];
    const validExts = ['.json5','.txt','.md'];
    function hasAnyRoleFilesUnder(root: string): boolean {
  if (!fs.existsSync(root)) { return false; }
      const stack: string[] = [root];
      while (stack.length) {
        const dir = stack.pop()!;
        let entries: fs.Dirent[] = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
          if (e.isDirectory()) {
            if (e.name === 'outline' || e.name === '.anh-fsdb') { continue; }
            stack.push(path.join(dir, e.name));
          } else if (e.isFile()) {
            const ln = e.name.toLowerCase();
            if (validExts.some(ext => ln.endsWith(ext)) && roleFileNameKeywords.some(k => ln.includes(k))) {
              return true;
            }
          }
        }
      }
      return false;
    }
    const anyPkgFiles = hasAnyRoleFilesUnder(nhDir);
    if (!anyConfiguredExists && !anyPkgFiles) {
      projectInitPromptScheduled = true;
      setTimeout(() => {
        vscode.window.showInformationMessage('No character/vocabulary/sensitive words description files detected. Would you like to run the Project Initialization Wizard?', 'Run Wizard', 'Ignore').then(sel => {
          projectInitPromptScheduled = false; // User has processed (regardless of selection)
          if (sel === 'Run Wizard') {
            vscode.commands.executeCommand('AndreaNovelHelper.projectInitWizard');
          }
        }, () => { projectInitPromptScheduled = false; });
      }, 600);
    }
  } catch { /* ignore */ }
}
