/* eslint-disable curly */
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { roles } from '../activate';
import * as crypto from 'crypto';
import { tokenizeComplexNames } from './utils';

export function generateCSpellDictionary() {
    if (!roles.length) return;

    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) return;

    const root = folders[0].uri.fsPath;
    const vscodeDir = path.join(root, '.vscode');
    const dictPath = path.join(vscodeDir, 'cspell-roles.txt');

    // 1. Collect role names, aliases, and tokenization results
    const wordSet = new Set<string>();

    for (const role of roles) {
        // Add original name
        wordSet.add(role.name);

        // Add tokens from name
        const nameTokens = tokenizeComplexNames(role.name);
        for (const token of nameTokens) {
            if (token !== role.name) { // Avoid duplicates
                wordSet.add(token);
            }
        }

        // Process aliases
        if (Array.isArray(role.aliases)) {
            for (const alias of role.aliases) {
                wordSet.add(alias);

                // Add tokens from alias
                const aliasTokens = tokenizeComplexNames(alias);
                for (const token of aliasTokens) {
                    if (token !== alias) { // Avoid duplicates
                        wordSet.add(token);
                    }
                }
            }
        }
    }

    // 2. Sort and prepare content
    const sorted = Array.from(wordSet).sort((a, b) => a.localeCompare(b, 'en'));
    const newContent = sorted.join('\n');

    // 3. Skip writing if file already exists and content matches
    if (fs.existsSync(dictPath)) {
        const oldContent = fs.readFileSync(dictPath, 'utf8');
        const hashOld = crypto.createHash('sha256').update(oldContent).digest('hex');
        const hashNew = crypto.createHash('sha256').update(newContent).digest('hex');
        if (hashOld === hashNew) {
            console.log('🔁 cSpell dictionary unchanged, skipping write');
            return;
        }
    }

    // 4. Write to file
    fs.mkdirSync(vscodeDir, { recursive: true });
    fs.writeFileSync(dictPath, newContent, 'utf8');

    // 5. Update cSpell.customDictionaries in settings.json
    const config = vscode.workspace.getConfiguration();
    const current = config.get('cSpell.customDictionaries') as any ?? {};

    current['AndreaRoles'] = {
        path: './.vscode/cspell-roles.txt',
        addWords: true
    };

    config.update('cSpell.customDictionaries', current, vscode.ConfigurationTarget.Workspace).then(() => {
        vscode.window.showInformationMessage('✅ cSpell role dictionary generated and registered (including tokens)');
    });
}
