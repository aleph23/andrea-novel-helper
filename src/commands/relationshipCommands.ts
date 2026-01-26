/**
 * VS Code commands related to relationship management
 */

import * as vscode from 'vscode';
import { globalRelationshipManager } from '../utils/globalRelationshipManager';
import { nodeRoleParser } from '../utils/nodeRoleParser';
import { RelationshipType } from '../types/relationshipTypes';

/**
 * Register all relationship management related commands
 * @param context VSCode extension context
 */
export function registerRelationshipCommands(context: vscode.ExtensionContext) {
    // Show global relationship table
    const showRelationshipTableCommand = vscode.commands.registerCommand(
        'andrea.showRelationshipTable',
        showRelationshipTable
    );

    // Parse relationships for the current file
    const parseCurrentFileCommand = vscode.commands.registerCommand(
        'andrea.parseCurrentFileRelationships',
        parseCurrentFileRelationships
    );

    // Clear the global relationship table
    const clearRelationshipTableCommand = vscode.commands.registerCommand(
        'andrea.clearRelationshipTable',
        clearRelationshipTable
    );

    // Export relationship data
    const exportRelationshipsCommand = vscode.commands.registerCommand(
        'andrea.exportRelationships',
        exportRelationships
    );

    // Import relationship data
    const importRelationshipsCommand = vscode.commands.registerCommand(
        'andrea.importRelationships',
        importRelationships
    );

    // Query relationships by role
    const queryRelationshipsByRoleCommand = vscode.commands.registerCommand(
        'andrea.queryRelationshipsByRole',
        queryRelationshipsByRole
    );

    context.subscriptions.push(
        showRelationshipTableCommand,
        parseCurrentFileCommand,
        clearRelationshipTableCommand,
        exportRelationshipsCommand,
        importRelationshipsCommand,
        queryRelationshipsByRoleCommand
    );
}

/**
 * Show global relationship table
 */
async function showRelationshipTable() {
    const relationships = globalRelationshipManager.getAllRelationships();
    const stats = globalRelationshipManager.getStatistics();

    if (relationships.length === 0) {
        vscode.window.showInformationMessage('Global relationship table is empty, please parse some relationship data first.');
        return;
    }

    // Create relationship table formatted content
    let content = `# Global Relationship Table\n\n`;
    content += `**Statistics:**\n`;
    content += `- Total Relationships: ${stats.totalRelationships}\n`;
    content += `- Total Roles Involved: ${stats.totalRoles}\n\n`;

    content += `**Distribution by Type:**\n`;
    stats.relationshipsByType.forEach((count, type) => {
        content += `- ${type}: ${count}\n`;
    });

    content += `\n## Detailed Relationship List\n\n`;
    content += `| No. | Source Role | Target Role | Literal Value | Type |\n`;
    content += `|-----|-------------|-------------|---------------|------|\n`;

    relationships.forEach((rel, index) => {
        content += `| ${index + 1} | ${rel.sourceRole} | ${rel.targetRole} | ${rel.literalValue} | ${rel.type} |\n`;
    });

    // Create and display documents
    const doc = await vscode.workspace.openTextDocument({
        content,
        language: 'markdown'
    });
    await vscode.window.showTextDocument(doc);
}

/**
 * Parse current file's relationships
 */
async function parseCurrentFileRelationships() {
    const activeEditor = vscode.window.activeTextEditor;
    if (!activeEditor) {
        vscode.window.showErrorMessage('Please open a file first.');
        return;
    }

    const filePath = activeEditor.document.uri.fsPath;

    // Check file extension
    if (!filePath.endsWith('.json5') && !filePath.endsWith('.rjson5') && !filePath.endsWith('.json')) {
        vscode.window.showErrorMessage('Current file is not a supported relationship data format (.json5, .rjson5, .json).');
        return;
    }

    try {
        vscode.window.showInformationMessage('Parsing relationship data...');

        const relationships = await nodeRoleParser.parseFromFile(filePath);

        if (relationships.length > 0) {
            vscode.window.showInformationMessage(
                `Successfully parsed ${relationships.length} relationships, added to the global relationship table.`
            );
        } else {
            vscode.window.showWarningMessage('No valid relationship data found in the current file.');
        }
    } catch (error) {
        vscode.window.showErrorMessage(`Parsing failed: ${error}`);
    }
}

/**
 * Clear global relationship table
 */
async function clearRelationshipTable() {
    const result = await vscode.window.showWarningMessage(
        'Are you sure you want to clear the global relationship table? This action cannot be undone.',
        'Sure',
        'Cancel'
    );

    if (result === 'Sure') {
        globalRelationshipManager.clear();
        vscode.window.showInformationMessage('Global relationship table cleared.');
    }
}

/**
 * Export relationship data
 */
async function exportRelationships() {
    const relationships = globalRelationshipManager.getAllRelationships();

    if (relationships.length === 0) {
        vscode.window.showInformationMessage('Global relationship table is empty, no data to export.');
        return;
    }

    try {
        const saveUri = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file('relationships.json'),
            filters: {
                'JSON File': ['json']
            }
        });

        if (saveUri) {
            const jsonData = globalRelationshipManager.exportToJSON();
            await vscode.workspace.fs.writeFile(saveUri, Buffer.from(jsonData, 'utf8'));
            vscode.window.showInformationMessage(`Relationship data exported to: ${saveUri.fsPath}`);
        }
    } catch (error) {
        vscode.window.showErrorMessage(`Export failed: ${error}`);
    }
}

/**
 * Import relationship data
 */
async function importRelationships() {
    try {
        const openUri = await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: false,
            filters: {
                'JSON File': ['json']
            }
        });

        if (openUri && openUri[0]) {
            const fileContent = await vscode.workspace.fs.readFile(openUri[0]);
            const jsonData = Buffer.from(fileContent).toString('utf8');

            const success = globalRelationshipManager.importFromJSON(jsonData);

            if (success) {
                const stats = globalRelationshipManager.getStatistics();
                vscode.window.showInformationMessage(
                    `Relationship data imported successfully, currently there are ${stats.totalRelationships} relationships in total.`
                );
            } else {
                vscode.window.showErrorMessage('Import failed: Incorrect data format.');
            }
        }
    } catch (error) {
        vscode.window.showErrorMessage(`Import failed: ${error}`);
    }
}

/**
 * Query relationships by role
 */
async function queryRelationshipsByRole() {
    const roleName = await vscode.window.showInputBox({
        prompt: 'Please enter the character name to query',
        placeHolder: 'Character Name'
    });

    if (!roleName) {
        return;
    }

    const relationships = globalRelationshipManager.getRelationshipsByRole(roleName);

    if (relationships.length === 0) {
        vscode.window.showInformationMessage(`No related relationships found for character "${roleName}".`);
        return;
    }

    // Create query result content
    let content = `# Relationship Query Results for character "${roleName}"\n\n`;
    content += `**Found ${relationships.length} related relationships:**\n\n`;
    content += `| No. | Source Role | Target Role | Literal Value | Type |\n`;
    content += `|-----|-------------|-------------|---------------|------|\n`;

    relationships.forEach((rel, index) => {
        content += `| ${index + 1} | ${rel.sourceRole} | ${rel.targetRole} | ${rel.literalValue} | ${rel.type} |\n`;
    });

    // Create and display documents
    const doc = await vscode.workspace.openTextDocument({
        content,
        language: 'markdown'
    });
    await vscode.window.showTextDocument(doc);
}
