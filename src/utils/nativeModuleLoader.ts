/**
 * Native Module Loader - Handles loading failures caused by macOS security policies
 * Users can execute repair commands in the VS Code terminal and then restart Code
 */

import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';

export interface NativeModuleLoadOptions {
    moduleName: string;
    displayName: string;
    context: vscode.ExtensionContext;
}

/**
 * Determine if it is a macOS system policy/quarantine-related loading error
 */
export function isMacPolicyBlock(err: unknown): boolean {
    const msg = String(err ?? '');
    return (
        process.platform === 'darwin' &&
        (msg.includes('library load disallowed by system policy') ||
            msg.includes('not valid for use in process') ||
            msg.includes('code signature') ||
            msg.includes('dlopen(') ||
            msg.includes('EACCES') ||
            msg.includes('permission denied'))
    );
}

/**
 * Try to load a native module, and if fails on macOS, prompt the user with a guide to fix it
 */
export async function tryLoadNativeModuleWithFallback(
    loadFn: () => any,
    options: NativeModuleLoadOptions
): Promise<any> {
    try {
        return loadFn();
    } catch (e) {
        if (isMacPolicyBlock(e)) {
            // macOS system policy block detected, prompt the user
            await promptMacUnblockAndFix(options, e);
            return null; // Return null, caller should check
        }

        // Other platforms or different types of errors
        console.error(
            `[ANH] Failed to load native module "${options.moduleName}":`,
            e
        );

        // Also prompt for other non-macOS errors
        if (process.platform !== 'darwin') {
            await vscode.window.showErrorMessage(
                `Andrea Novel Helper: Failed to load native module "${options.displayName}". Please check console for details.`,
                { modal: false }
            );
        }

        return null;
    }
}

/**
 * macOS-specific popup guide and fix flow
 */
async function promptMacUnblockAndFix(
    options: NativeModuleLoadOptions,
    err: unknown
): Promise<void> {
    const { context, moduleName, displayName } = options;
    const extDir = context.extensionPath;

    // Generate fix commands
    // 1. Remove quarantine attributes
    const xattrCmd = `xattr -dr com.apple.quarantine "${extDir}"`;

    // 2. (Optional) Ad-hoc sign .node files (for testing/development)
    // Note: This is a dev-only workaround; production should be signed with a Developer ID
    const nodeFileInNodeModules = path.join(
        extDir,
        'node_modules',
        '@anh',
        'enigo-keyboard',
        'enigo_keyboard.node'
    );
    const codesignAdHocCmd = `codesign --force --sign - "${nodeFileInNodeModules}" 2>/dev/null || true`;

    // Combined command: first clear quarantine, then ad-hoc sign
    const fixCmd = `${xattrCmd} && ${codesignAdHocCmd}`;

    const items = [
        { label: 'Run Fix Command in Terminal', action: 'runInTerminal' as const },
        { label: 'Copy Fix Command', action: 'copyCommand' as const },
        { label: 'View Help Docs', action: 'openHelp' as const },
        { label: 'Open Extension Folder', action: 'revealFolder' as const },
    ];

    const choice = await vscode.window.showErrorMessage(
        [
            `Andrea Novel Helper: macOS system policy blocked the loading of ${displayName}.`,
            '',
            'Common reasons include:',
            '• The extension directory is quarantined',
            '• Native binaries lack valid code signatures',
            '',
            'Recommended Solutions:',
            '1. Select "Run Fix Command in Terminal" below',
            '2. Wait for the command to finish (may require system password)',
            '3. Restart VS Code',
        ].join('\n'),
        { modal: true },
        ...items.map((item) => item.label)
    );

    if (!choice) {
        return; // User cancelled
    }

    const selectedItem = items.find((item) => item.label === choice);
    if (!selectedItem) {
        return;
    }

    switch (selectedItem.action) {
        case 'runInTerminal': {
            await runFixCommandInTerminal(fixCmd);
            // After execution, prompt to restart
            await vscode.window.showInformationMessage(
                '✓ The fix command has been run in the terminal. Please wait for it to finish and then restart VS Code.',
                { modal: true },
                'Restart VS Code'
            ).then((result) => {
                if (result === 'Restart VS Code') {
                    void vscode.commands.executeCommand('workbench.action.reloadWindow');
                }
            });
            break;
        }

        case 'copyCommand': {
            await vscode.env.clipboard.writeText(fixCmd);
            const result = await vscode.window.showInformationMessage(
                '✓ Fix command copied to clipboard.\n\nPlease open the VS Code Integrated Terminal (Ctrl+`), paste, and run the command.\nRestart VS Code once finished.',
                { modal: true },
                'Open Terminal',
                'Restart VS Code'
            );

            if (result === 'Open Terminal') {
                await vscode.commands.executeCommand('workbench.action.terminal.toggleTerminal');
            } else if (result === 'Restart VS Code') {
                void vscode.commands.executeCommand('workbench.action.reloadWindow');
            }
            break;
        }

        case 'revealFolder': {
            await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(extDir));
            const result = await vscode.window.showInformationMessage(
                'Extension folder opened.\n\nFix Steps:\n1. Run the fix command in the VS Code terminal\n2. Restart VS Code',
                { modal: false },
                'Copy Command'
            );
            if (result === 'Copy Command') {
                await vscode.env.clipboard.writeText(fixCmd);
                void vscode.window.showInformationMessage('Command copied');
            }
            break;
        }

        case 'openHelp': {
            // Open documentation or GitHub discussions
            const docUrl = vscode.Uri.parse(
                'https://github.com/AndreaFrederica/andrea-novel-helper/issues'
            );
            await vscode.env.openExternal(docUrl);
            break;
        }
    }
}

/**
 * Run fix command in the VS Code Integrated Terminal
 */
async function runFixCommandInTerminal(fixCmd: string): Promise<void> {
    // Find existing terminal or create a new one
    let terminal = vscode.window.terminals.find((t) => t.name.includes('ANH'));
    if (!terminal) {
        terminal = vscode.window.createTerminal({
            name: 'ANH Fix (macOS)',
            shellPath: process.platform === 'darwin' ? '/bin/zsh' : undefined,
        });
    }

    terminal.show(true);

    // Send command to terminal
    // Note: sendText will not execute automatically without the "true" parameter or user hitting Enter
    terminal.sendText(fixCmd, false); // false: Don't press Enter automatically; let user confirm first

    // Optional: Press Enter automatically (currently disabled to prevent accidental execution)
    // terminal.sendText('', true);
}

/**
 * Register global native module loading check (called during activation)
 */
export function registerNativeModuleCheckup(context: vscode.ExtensionContext): void {
    // This function attempts to verify native module loading status during activation
    // and guide the user if failure occurs.
    console.log('[ANH] Registering native module checkup...');

    // We call tryLoadNativeModuleWithFallback when specifically loading native modules (e.g., autoPairs.ts).
    // This is just a placeholder for now.
}
