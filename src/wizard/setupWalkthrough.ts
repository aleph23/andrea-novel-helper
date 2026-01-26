import * as vscode from 'vscode';
import { spawn } from 'child_process';
import { checkGitConfigAndGuide } from '../utils/Git/gitConfigWizard';

interface RunGitResult { code: number; stdout: string; stderr: string; enoent?: boolean }

function runGit(args: string[], cwd: string, log?: (msg: string)=>void): Promise<RunGitResult> {
  return new Promise(resolve => {
    try {
      const proc = spawn('git', args, { cwd, shell: false });
      let stdout = '';
      let stderr = '';
      proc.stdout.on('data', d => { stdout += d.toString(); });
      proc.stderr.on('data', d => { stderr += d.toString(); });
      proc.on('error', err => {
        // ENOENT => Not installed or not in PATH
        resolve({ code: 127, stdout: stdout.trim(), stderr: (stderr + '\n' + (err.message||'')).trim(), enoent: (err as any).code === 'ENOENT' });
      });
      proc.on('close', code => {
        resolve({ code: code ?? 0, stdout: stdout.trim(), stderr: stderr.trim() });
      });
    } catch (e:any) {
      log?.('[runGit] Caught synchronous exception: ' + (e?.message||e));
      resolve({ code: 127, stdout: '', stderr: String(e), enoent: true });
    }
  });
}

async function detectGitInstalled(ws: string | undefined, log?: (m:string)=>void): Promise<{ installed: boolean; enoent: boolean; raw: RunGitResult }> {
  const root = ws || process.cwd();
  const res = await runGit(['--version'], root, log);
  const installed = res.code === 0 && !res.enoent;
  return { installed, enoent: !!res.enoent, raw: res };
}

async function detectGitUser(ws: string | undefined, log?: (m:string)=>void): Promise<{ name?: string; email?: string; scope: 'global' | 'local' | 'none' }> {
  const root = ws || process.cwd();
  const gName = (await runGit(['config', '--global', 'user.name'], root, log)).stdout;
  const gEmail = (await runGit(['config', '--global', 'user.email'], root, log)).stdout;
  const lName = (await runGit(['config', '--local', 'user.name'], root, log)).stdout;
  const lEmail = (await runGit(['config', '--local', 'user.email'], root, log)).stdout;
  if (lName && lEmail) { return { name: lName, email: lEmail, scope: 'local' }; }
  if (gName && gEmail) { return { name: gName, email: gEmail, scope: 'global' }; }
  return { scope: 'none' };
}

export function registerSetupWizardCommands(context: vscode.ExtensionContext) {
  const ws = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const out = vscode.window.createOutputChannel('Andrea Novel Helper - Git');
  context.subscriptions.push(out);
  const log = (m:string) => { const t=new Date().toISOString(); out.appendLine(`[${t}] ${m}`); };

  const safeExec = (fn: ()=>Promise<void>|void) => {
    try { const r = fn(); if (r && typeof (r as any).catch === 'function') { (r as Promise<void>).catch(err => { log('Command execution exception: '+ (err?.message||err)); vscode.window.showErrorMessage('Command execution exception: '+ (err?.message||err)); }); } } catch (e:any) { log('Command synchronous exception: '+ (e?.message||e)); vscode.window.showErrorMessage('Command synchronous exception: '+ (e?.message||e)); }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('AndreaNovelHelper.openSetupWizard', () => {
      log('Opening setup walkthrough');
      vscode.commands.executeCommand('workbench.action.openWalkthrough', 'andreafrederica.andrea-novel-helper.andreaNovelHelper.setup', false);
    }),
    vscode.commands.registerCommand('AndreaNovelHelper.wizard.checkGit', () => safeExec(async () => {
      vscode.window.setStatusBarMessage('$(sync~spin) Detecting Git installation...', 2000);
      log('Starting Git installation detection');
      const { installed, enoent, raw } = await detectGitInstalled(ws, log);
      log(`Detection results: installed=${installed} enoent=${enoent} code=${raw.code} stderr=${raw.stderr}`);
      if (installed) {
        vscode.window.showInformationMessage('Git is installed');
      } else if (enoent) {
        vscode.window.showWarningMessage('Git command not found (may not be installed or not in PATH)');
      } else {
        vscode.window.showWarningMessage('Git detection failed (return code '+ raw.code +'), please confirm it is correctly installed');
      }
    })),
    vscode.commands.registerCommand('AndreaNovelHelper.wizard.openGitDownload', () => safeExec(() => {
      log('Opening Git download page');
      vscode.env.openExternal(vscode.Uri.parse('https://git-scm.com/downloads'));
      vscode.window.showInformationMessage('Git download page opened in browser');
    })),
    vscode.commands.registerCommand('AndreaNovelHelper.wizard.checkGitUser', () => safeExec( async () => {
      vscode.window.setStatusBarMessage('$(sync~spin) Reading Git user info...', 2000);
      log('Starting Git user info detection');
      const inst = await detectGitInstalled(ws, log);
      if (!inst.installed) { vscode.window.showWarningMessage('Git is not installed yet, please complete the prerequisite steps first.'); return; }
      const info = await detectGitUser(ws, log);
      log(`User info scope=${info.scope} name=${info.name||''} email=${info.email||''}`);
      if (info.scope === 'none') {
        vscode.window.showWarningMessage('Git username/email has not been configured yet');
      } else {
        vscode.window.showInformationMessage(`Git user info detected: ${info.name} <${info.email}> (${info.scope === 'local' ? 'Local Repository' : 'Global'})`);
      }
    })),
    vscode.commands.registerCommand('AndreaNovelHelper.wizard.configureGitUser', () => safeExec( async () => {
      log('Entering Git user configuration flow');
      const inst = await detectGitInstalled(ws, log);
      if (!inst.installed) { vscode.window.showWarningMessage('Git is not installed, cannot configure'); return; }
      if (ws) { await checkGitConfigAndGuide(ws); } else { vscode.window.showErrorMessage('No workspace found, cannot configure Git'); }
    }))
  );
}
