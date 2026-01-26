import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { createCharacterGalleryFile, createSensitiveWordsFile, createVocabularyFile, createRegexPatternsFile, ensureDir } from './packageFileCreators';
import { generateMarkdownRoleTemplate } from '../templates/templateGenerators';
import { ProjectConfigManager } from '../projectConfig/projectConfigManager';
import { exec } from 'child_process';

// Flag: Whether the project initialization wizard is running (used to suppress other Git configuration popups, etc.)
export let projectInitWizardRunning = false;

function runGit(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string; cmd: string }> {
  const quoted = args.map(a => /^[A-Za-z0-9._:\/@=-]+$/.test(a) ? a : '"' + a.replace(/"/g, '\"') + '"');
  const cmd = `git ${quoted.join(' ')}`;
  return new Promise(resolve => {
    exec(cmd, { cwd }, (err, stdout, stderr) => {
      resolve({ code: err ? (err as any).code || 1 : 0, stdout: stdout.trim(), stderr: stderr.trim(), cmd });
    });
  });
}

async function isGitInstalled(cwd: string): Promise<boolean> {
  const r = await runGit(['--version'], cwd);
  return r.code === 0;
}

async function getGitUserConfigState(cwd: string): Promise<{ hasAny: boolean; globalName: string; globalEmail: string; localName: string; localEmail: string; }> {
  const globalName = (await runGit(['config','--global','user.name'], cwd)).stdout;
  const globalEmail = (await runGit(['config','--global','user.email'], cwd)).stdout;
  const localName = (await runGit(['config','--local','user.name'], cwd)).stdout;
  const localEmail = (await runGit(['config','--local','user.email'], cwd)).stdout;
  const hasAny = !!((localName && localEmail) || (globalName && globalEmail));
  return { hasAny, globalName, globalEmail, localName, localEmail };
}

export function registerProjectInitWizard(context: vscode.ExtensionContext) {
  context.subscriptions.push(
    vscode.commands.registerCommand('AndreaNovelHelper.projectInitWizard', async () => {
      projectInitWizardRunning = true;
      const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
      if (!ws) { vscode.window.showErrorMessage('Workspace is not open'); return; }
      try {
      // -------- New Wizard: Collect all decisions first, then execute once --------
      let aborted = false;
      const abort = () => { aborted = true; };

      const gitInstalled = await isGitInstalled(ws);
      let needInitRepo = false;
      let hasRepo = fs.existsSync(path.join(ws, '.git'));
      let wantInitialCommit = false;
      let createStructure = false;
      let configureGitUser = false;
      let gitUserName = '';
      let gitUserEmail = '';
      let gitUserScope: 'global' | 'local' = 'global';
  let versionControlWritingStats: boolean | undefined = undefined; // undefined before asking
  // Added: Common ignore item selection
  let ignoreHistory = true; // .gitignore: .history/
  let wcIgnoreVscode = true; // .wcignore: .vscode/
  let wcIgnoreOutOfInsights = true; // .wcignore: .out-of-code-insights/

  // Project information collection variables
  let projectName = '';
  let projectDescription = '';
  let projectAuthor = '';
  let projectSummary = '';
  let projectTags: string[] = [];

      // Git user configuration priority (if Git is installed)
  if (gitInstalled) {
        const configState = await getGitUserConfigState(ws);
        if (!configState.hasAny) {
          const pickCfg = await vscode.window.showQuickPick(['Configure Git User Info', 'Skip'], { placeHolder: 'No Git username/email detected. Configure now? (Executed later)' });
          if (!pickCfg) { abort(); }
          else if (pickCfg === 'Configure Git User Info') {
            configureGitUser = true;
            const name = await vscode.window.showInputBox({ prompt: 'Enter Git Username (user.name)', ignoreFocusOut: true, validateInput: v => v.trim() ? undefined : 'Cannot be empty' });
            if (!name) { abort(); }
            else { gitUserName = name.trim(); }
            if (!aborted) {
              const email = await vscode.window.showInputBox({ prompt: 'Enter Git Email (user.email)', ignoreFocusOut: true, validateInput: v => /.+@.+/.test(v) ? undefined : 'Please enter a valid email' });
              if (!email) { abort(); } else { gitUserEmail = email.trim(); }
            }
            if (!aborted) {
              // Only provide 'local' option if repository already exists, otherwise let user select to init later
              const scopePickItems = hasRepo ? ['Global (global)','Current Repository Only (local)'] : ['Global (global)','Write to local after wizard creates repository'];
              const scopePick = await vscode.window.showQuickPick(scopePickItems, { placeHolder: 'Select configuration scope (to be executed later)' });
              if (!scopePick) { abort(); }
              else if (scopePick.startsWith('Global')) { gitUserScope = 'global'; }
              else { gitUserScope = 'local'; }
            }
          }
        }
      } else {
        const act = await vscode.window.showWarningMessage('Git not detected. Please install Git first then rerun the wizard.', { modal: true }, 'Open Download Page', 'Exit Wizard');
        if (act === 'Open Download Page') {
          void vscode.env.openExternal(vscode.Uri.parse('https://git-scm.com/downloads'));
        }
        // Regarded as wizard failure, force abort (will prompt to rerun later)
        abort();
      }

      if (!aborted && gitInstalled && !hasRepo) {
        const repoPick = await vscode.window.showQuickPick(['Initialize Git Repository','Skip'], { placeHolder: 'Git is not initialized in the current directory. Create one? (Executed later)' });
        if (!repoPick) { abort(); } else if (repoPick === 'Initialize Git Repository') { needInitRepo = true; }
      }

      // Collect project information
      if (!aborted) {
        const workspaceName = path.basename(ws);
        const nameInput = await vscode.window.showInputBox({
          prompt: 'Please enter project name (Book Name)',
          value: workspaceName,
          ignoreFocusOut: true,
          validateInput: v => v.trim() ? undefined : 'Project name cannot be empty'
        });
        if (!nameInput) { abort(); } else { projectName = nameInput.trim(); }
      }

      if (!aborted) {
        const descInput = await vscode.window.showInputBox({
          prompt: 'Please enter project description',
          value: 'This is a novel project',
          ignoreFocusOut: true,
          validateInput: v => v.trim() ? undefined : 'Project description cannot be empty'
        });
        if (!descInput) { abort(); } else { projectDescription = descInput.trim(); }
      }

      if (!aborted) {
        const authorInput = await vscode.window.showInputBox({
          prompt: 'Please enter author name',
          value: gitUserName || 'Author',
          ignoreFocusOut: true,
          validateInput: v => v.trim() ? undefined : 'Author name cannot be empty'
        });
        if (!authorInput) { abort(); } else { projectAuthor = authorInput.trim(); }
      }

      if (!aborted) {
        const summaryInput = await vscode.window.showInputBox({
          prompt: 'Please enter project summary (optional)',
          value: 'Project Summary',
          ignoreFocusOut: true
        });
        if (summaryInput !== undefined) { projectSummary = summaryInput.trim(); }
      }

      if (!aborted) {
        const tagsInput = await vscode.window.showInputBox({
          prompt: 'Please enter project tags (comma separated, e.g.: Novel, Fantasy, Adventure)',
          value: 'Novel, Creation',
          ignoreFocusOut: true,
          validateInput: v => {
            if (!v.trim()) return 'At least one tag is required';
            const tags = v.split(',').map(t => t.trim()).filter(t => t.length > 0);
            return tags.length > 0 ? undefined : 'Please enter valid tags';
          }
        });
        if (!tagsInput) { abort(); }
        else {
          projectTags = tagsInput.split(',').map(t => t.trim()).filter(t => t.length > 0);
        }
      }

      if (!aborted) {
        const structPick = await vscode.window.showQuickPick(['Create Example Structure and Files','Skip'], { placeHolder: 'Create example roles/vocabulary structure for novel-helper? (Executed later)' });
        if (!structPick) { abort(); } else if (structPick === 'Create Example Structure and Files') { createStructure = true; }
      }

      // Ask whether the writing statistics database should be included in version control
      if (!aborted) {
        const wcPick = await vscode.window.showQuickPick([
          'Exclude (Recommended, avoid committing personal writing behavior data)',
          'Include in version control (Sync writing progress across devices)'
        ], { placeHolder: 'Include writing statistics database (novel-helper/.anh-fsdb) in version control?' });
        if (!wcPick) { abort(); } else { versionControlWritingStats = wcPick.startsWith('Include') ? true : false; }
      }

      // Check helper directories to ignore (unrelated to writing stats, check three items by default)
      if (!aborted) {
        const picks = await vscode.window.showQuickPick([
          { label: 'Ignore .history (Recommended)', picked: true, description: '.gitignore: .history/' },
          { label: 'Ignore .vscode (Excluded from writing stats scanning - Recommended)', picked: true, description: '.wcignore: .vscode/' },
          { label: 'Ignore .out-of-code-insights (Extended data directory for word annotation - Recommended)', picked: true, description: '.wcignore: .out-of-code-insights/' }
        ], { canPickMany: true, placeHolder: 'Select helper directories to ignore (Recommended to select all)' });
        if (!picks) { abort(); }
        else {
          ignoreHistory = picks.some(p => p.label.startsWith('Ignore .history'));
          wcIgnoreVscode = picks.some(p => p.label.startsWith('Ignore .vscode'));
          wcIgnoreOutOfInsights = picks.some(p => p.label.includes('.out-of-code-insights'));
        }
      }

      if (!aborted && gitInstalled && (hasRepo || needInitRepo)) {
        const commitPick = await vscode.window.showQuickPick(['Create Initial Commit','Skip'], { placeHolder: 'Create initial commit? (Executed later)' });
        if (!commitPick) { abort(); } else if (commitPick === 'Create Initial Commit') { wantInitialCommit = true; }
      }

      if (aborted) {
  const retry = await vscode.window.showInformationMessage('Project initialization wizard not completed. Rerun?', { modal: true }, 'Rerun','Close');
        if (retry === 'Rerun') { vscode.commands.executeCommand('AndreaNovelHelper.projectInitWizard'); }
        return;
      }

      // Final confirmation summary
      const summary: string[] = [];

      // Project info summary
      summary.push(`Create Project: ${projectName}`);
      summary.push(`Author: ${projectAuthor}`);
      summary.push(`Tags: ${projectTags.join(', ')}`);

      if (gitInstalled) {
        if (configureGitUser) { summary.push(`Configure Git User (${gitUserScope})`); }
        if (needInitRepo) { summary.push('Initialize Repository'); }
        else if (hasRepo) { summary.push('Existing Repository'); }
      } else { summary.push('Git Not Installed'); }
      if (createStructure) { summary.push('Create Example Structure'); }
  if (versionControlWritingStats === false) { summary.push('Ignore Writing Stats DB'); }
  else if (versionControlWritingStats === true) { summary.push('Track Writing Stats DB'); }
  if (ignoreHistory) { summary.push('Ignore .history'); }
  if (wcIgnoreVscode) { summary.push('.wcignore Ignore .vscode'); }
  if (wcIgnoreOutOfInsights) { summary.push('.wcignore Ignore .out-of-code-insights'); }
      if (wantInitialCommit) { summary.push('Initial Commit'); }
  const confirm = await vscode.window.showInformationMessage(`Confirm execution: ${summary.join(', ')} ?`, { modal: true }, 'Execute','Cancel');
  if (confirm !== 'Execute') { vscode.window.showInformationMessage('Execution cancelled', { modal: true }, 'Close'); return; }

      // -------- Execution Phase --------
      try {
        if (gitInstalled) {
          if (needInitRepo) {
            const initRes = await runGit(['init'], ws);
            if (initRes.code !== 0) { vscode.window.showErrorMessage('Git repository initialization failed: '+initRes.stderr); }
            else { hasRepo = true; }
          }
          if (configureGitUser) {
            const scopeFlag = gitUserScope === 'global' ? '--global' : '--local';
            if (scopeFlag === '--local' && !hasRepo) {
              // Fallback: If still no repo (user didn't pick init but picked local), rewrite to global
              vscode.window.showWarningMessage('No repository created, Git user local config changed to global.');
            }
            const finalScope = (scopeFlag === '--local' && hasRepo) ? '--local' : '--global';
            const setName = await runGit(['config', finalScope, 'user.name', gitUserName], ws);
            if (setName.code !== 0) { vscode.window.showErrorMessage('Failed to set user.name: '+setName.stderr); }
            const setEmail = await runGit(['config', finalScope, 'user.email', gitUserEmail], ws);
            if (setEmail.code !== 0) { vscode.window.showErrorMessage('Failed to set user.email: '+setEmail.stderr); }
          }
        }
        // Create project config file (create regardless of example structure)
        try {
          const configManager = new ProjectConfigManager(ws);
          if (!configManager.exists()) {
            // Create config using user input information
            const customConfig = {
              name: projectName,
              description: projectDescription,
              author: projectAuthor,
              summary: projectSummary || 'Project Summary',
              tags: projectTags
            };
            await configManager.createDefaultConfig(projectName);
            // Immediately update with full info entered by user
            await configManager.updateConfig(customConfig);
            vscode.window.showInformationMessage('Project configuration file anhproject.md created');
          }
        } catch (e) {
          vscode.window.showWarningMessage('Failed to create project configuration file: ' + (e as any)?.message);
        }

        if (createStructure) {
          const root = path.join(ws, 'novel-helper');
          ensureDir(root);
          createCharacterGalleryFile(root);
          createSensitiveWordsFile(root);
          createVocabularyFile(root);
          createRegexPatternsFile(root);
          try {
            // Simultaneously create a Markdown example role gallery (template dependent)
            const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
            const rolesFileCfg = cfg.get<string>('rolesFile') || 'novel-helper/roles.json5';
            const mdPath = (() => {
              const absFromCfg = path.isAbsolute(rolesFileCfg) ? rolesFileCfg : path.join(ws, rolesFileCfg);
              const dir = path.dirname(absFromCfg);
              const stem = path.basename(absFromCfg).replace(/\.[^.]+$/, '');
              return path.join(dir, `${stem}.md`);
            })();
            if (!fs.existsSync(mdPath)) {
              fs.mkdirSync(path.dirname(mdPath), { recursive: true });
              fs.writeFileSync(mdPath, generateMarkdownRoleTemplate(), 'utf8');
            }
          } catch { /* ignore markdown creation errors */ }
        }
        // Apply writing statistics database gitignore rule
        if (!aborted && versionControlWritingStats !== undefined) {
          try {
            const gitignorePath = path.join(ws, '.gitignore');
            const ignoreLine = 'novel-helper/.anh-fsdb/';
            let content = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
            const lines = content.split(/\r?\n/);
            const hasLine = lines.some(l => l.trim() === ignoreLine);
            if (versionControlWritingStats === false && !hasLine) {
              if (content && !content.endsWith('\n')) { content += '\n'; }
              content += ignoreLine + '\n';
              fs.writeFileSync(gitignorePath, content);
              vscode.window.showInformationMessage('Added writing stats DB ignore entry to .gitignore');
            } else if (versionControlWritingStats === true && hasLine) {
              const newContent = lines.filter(l => l.trim() !== ignoreLine).join('\n');
              fs.writeFileSync(gitignorePath, newContent);
              vscode.window.showInformationMessage('Removed writing stats DB ignore entry from .gitignore');
            }
          } catch (e) {
            vscode.window.showWarningMessage('Failed to process .gitignore rule for writing stats DB: ' + (e as any)?.message);
          }
        }
        // Handle common ignore: .gitignore -> .history
        if (!aborted) {
          try {
            if (ignoreHistory) {
              const gitignorePath = path.join(ws, '.gitignore');
              let content = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
              const line = '.history/';
              if (!content.split(/\r?\n/).some(l => l.trim() === line)) {
                if (content && !content.endsWith('\n')) { content += '\n'; }
                content += line + '\n';
                fs.writeFileSync(gitignorePath, content);
                vscode.window.showInformationMessage('Added .history/ ignore to .gitignore');
              }
            }
          } catch (e) {
            vscode.window.showWarningMessage('Failed to process .history ignore: ' + (e as any)?.message);
          }
        }
        // Handle .wcignore -> .vscode / .out-of-code-insights
        if (!aborted && (wcIgnoreVscode || wcIgnoreOutOfInsights)) {
          try {
            const wcignorePath = path.join(ws, '.wcignore');
            let content = fs.existsSync(wcignorePath) ? fs.readFileSync(wcignorePath, 'utf8') : '';
            const ensureLine = (line: string) => {
              const exists = content.split(/\r?\n/).some(l => l.trim() === line);
              if (!exists) {
                if (content && !content.endsWith('\n')) { content += '\n'; }
                content += line + '\n';
              }
            };
            if (wcIgnoreVscode) { ensureLine('.vscode/'); }
            if (wcIgnoreOutOfInsights) { ensureLine('.out-of-code-insights/'); }
            fs.writeFileSync(wcignorePath, content);
            vscode.window.showInformationMessage('Updated ignore directories in .wcignore');
          } catch (e) {
            vscode.window.showWarningMessage('Failed to process .wcignore ignore: ' + (e as any)?.message);
          }
        }
        if (gitInstalled && (hasRepo || needInitRepo) && wantInitialCommit) {
          const addRes = await runGit(['add','.'], ws);
          if (addRes.code !== 0) { vscode.window.showErrorMessage('git add failed: '+addRes.stderr); }
          const commitMsg = 'chore: initial novel-helper structure';
          const commitRes = await runGit(['commit','-m', commitMsg], ws);
          if (commitRes.code !== 0) {
            vscode.window.showErrorMessage('Initial commit failed: '+commitRes.stderr);
          } else {
            vscode.window.showInformationMessage('Initial commit created', { modal: true }, 'Close');
          }
        }
  // Wizard complete: Ensure extension is not disabled in workspace configuration (set workspaceDisabled to false)
  try {
    const cfg = vscode.workspace.getConfiguration();
    // Write workspaceDisabled to workspace level (false means enabled)
    await cfg.update('AndreaNovelHelper.workspaceDisabled', false, vscode.ConfigurationTarget.Workspace);
  } catch (e) {
    console.warn('Unable to write workspace configuration AndreaNovelHelper.workspaceDisabled:', (e as any)?.message);
  }
  vscode.window.showInformationMessage('Project initialization wizard completed', { modal: true }, 'Close');
      } catch (e) {
        vscode.window.showErrorMessage('Error during execution phase: '+(e as any)?.message);
      } finally {
        projectInitWizardRunning = false;
      }
      } catch (e) {
        vscode.window.showErrorMessage('Project initialization wizard exception: '+(e as any)?.message);
        projectInitWizardRunning = false;
      }
    })
  );
}
