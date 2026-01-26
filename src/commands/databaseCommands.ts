/**
 * Database management commands
 * Provides functions such as database backend switching, migration, health checks, etc.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { DatabaseMigration } from '../database/DatabaseMigration';
import { SQLiteBackend } from '../database/SQLiteBackend';
import { JSONBackend } from '../database/JSONBackend';
import { IDatabaseBackend, DatabaseConfig } from '../database/IDatabaseBackend';

/**
 * Register all database-related commands
 */
export function registerDatabaseCommands(context: vscode.ExtensionContext) {
    // Switch database backend
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.database.switchBackend', async () => {
            await switchDatabaseBackend();
        })
    );

    // Run database migration
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.database.migrate', async () => {
            await runDatabaseMigration();
        })
    );

    // View database status
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.database.showStatus', async () => {
            await showDatabaseStatus();
        })
    );

    // Database health check
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.database.healthCheck', async () => {
            await runHealthCheck();
        })
    );

    // Optimize database
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.database.optimize', async () => {
            await optimizeDatabase();
        })
    );

    // Compare backend data
    context.subscriptions.push(
        vscode.commands.registerCommand('AndreaNovelHelper.database.compare', async () => {
            await compareBackends();
        })
    );

    // Listen for configuration changes, prompt for migration
    context.subscriptions.push(
        vscode.workspace.onDidChangeConfiguration(async (e) => {
            if (e.affectsConfiguration('AndreaNovelHelper.database.backend')) {
                await onBackendConfigChanged();
            }
        })
    );
}

/**
 * Switch database backend
 */
async function switchDatabaseBackend() {
    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.database');
    const currentBackend = config.get<string>('backend', 'json');

    const items = [
        {
            label: 'JSON',
            description: 'JSON file storage (default, compatible with older versions)',
            value: 'json',
            picked: currentBackend === 'json'
        },
        {
            label: 'SQLite',
            description: 'SQLite database (recommended, better performance)',
            value: 'sqlite',
            picked: currentBackend === 'sqlite'
        }
    ];

    const selected = await vscode.window.showQuickPick(items, {
        title: 'Select Database Backend',
        placeHolder: `Currently using: ${currentBackend.toUpperCase()}`
    });

    if (!selected || selected.value === currentBackend) {
        return;
    }

    // Update configuration
    await config.update('backend', selected.value, vscode.ConfigurationTarget.Workspace);

    vscode.window.showInformationMessage(
        `Database backend switched to ${selected.label}. It is recommended to run data migration to synchronize data.`,
        'Migrate Now',
        'Later'
    ).then(choice => {
        if (choice === 'Migrate Now') {
            void runDatabaseMigration();
        }
    });
}

/**
 * Handling when configuration changes
 */
async function onBackendConfigChanged() {
    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.database');
    const autoMigrate = config.get<boolean>('autoMigrate', false);

    if (autoMigrate) {
        await runDatabaseMigration();
    } else {
        const choice = await vscode.window.showInformationMessage(
            'Database backend changed, run data migration now?',
            'Migrate Now',
            'Later',
            'Never Ask'
        );

        if (choice === 'Migrate Now') {
            await runDatabaseMigration();
        } else if (choice === 'Never Ask') {
            await config.update('autoMigrate', true, vscode.ConfigurationTarget.Workspace);
        }
    }
}

/**
 * Run database migration
 */
async function runDatabaseMigration() {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
        vscode.window.showErrorMessage('Workspace not found');
        return;
    }

    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.database');
    const targetBackend = config.get<string>('backend', 'json');

    // Determine source backend (opposite of current configuration)
    const sourceBackend = targetBackend === 'json' ? 'sqlite' : 'json';

    // Create backend instances
    const source = await createBackend(sourceBackend, workspaceRoot);
    const target = await createBackend(targetBackend, workspaceRoot);

    if (!source || !target) {
        vscode.window.showErrorMessage('Unable to create database backend instance');
        return;
    }

    try {
        // Initialize both backends
        await source.initialize();
        await target.initialize();

        // Show migration wizard
        const result = await DatabaseMigration.showMigrationWizard(source, target);

        if (result && result.success) {
            vscode.window.showInformationMessage(
                `Data migration successful! Migrated ${result.filesCount} files.`
            );
        }
    } catch (err) {
        vscode.window.showErrorMessage(
            `Data migration failed: ${err instanceof Error ? err.message : String(err)}`
        );
    } finally {
        // Close connections
        await source.close();
        await target.close();
    }
}

/**
 * Show database status
 */
async function showDatabaseStatus() {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
        vscode.window.showErrorMessage('Workspace not found');
        return;
    }

    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.database');
    const backendType = config.get<string>('backend', 'json');

    const backend = await createBackend(backendType, workspaceRoot);
    if (!backend) {
        vscode.window.showErrorMessage('Unable to create database backend instance');
        return;
    }

    try {
        await backend.initialize();
        const stats = await backend.getStats();

        const sizeStr = stats.dbSize
            ? ` (${(stats.dbSize / 1024 / 1024).toFixed(2)} MB)`
            : '';

        const message = `
Database Status
━━━━━━━━━━━━━━━━━━
Backend Type: ${backendType.toUpperCase()}
File Count: ${stats.totalFiles}
Path Mappings: ${stats.totalMappings}
Database Size: ${sizeStr}
        `.trim();

        vscode.window.showInformationMessage(message, { modal: true });
    } catch (err) {
        vscode.window.showErrorMessage(
            `Failed to get database status: ${err instanceof Error ? err.message : String(err)}`
        );
    } finally {
        await backend.close();
    }
}

/**
 * Run health check
 */
async function runHealthCheck() {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
        vscode.window.showErrorMessage('Workspace not found');
        return;
    }

    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.database');
    const backendType = config.get<string>('backend', 'json');

    const backend = await createBackend(backendType, workspaceRoot);
    if (!backend) {
        vscode.window.showErrorMessage('Unable to create database backend instance');
        return;
    }

    try {
        await backend.initialize();
        const health = await backend.checkHealth();

        if (health.healthy) {
            vscode.window.showInformationMessage('Database health check passed ✓');
        } else {
            const issues = health.issues?.join('\n') || 'Unknown issue';
            vscode.window.showWarningMessage(
                `Database health check found issues:\n\n${issues}`,
                { modal: true }
            );
        }
    } catch (err) {
        vscode.window.showErrorMessage(
            `Health check failed: ${err instanceof Error ? err.message : String(err)}`
        );
    } finally {
        await backend.close();
    }
}

/**
 * Optimize database
 */
async function optimizeDatabase() {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
        vscode.window.showErrorMessage('Workspace not found');
        return;
    }

    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.database');
    const backendType = config.get<string>('backend', 'json');

    if (backendType !== 'sqlite') {
        vscode.window.showInformationMessage('Only SQLite backend supports optimization operations');
        return;
    }

    const backend = await createBackend(backendType, workspaceRoot);
    if (!backend) {
        vscode.window.showErrorMessage('Unable to create database backend instance');
        return;
    }

    try {
        await backend.initialize();

        await vscode.window.withProgress(
            {
                location: vscode.ProgressLocation.Notification,
                title: 'Optimizing database...',
                cancellable: false
            },
            async () => {
                await backend.optimize();
            }
        );

        vscode.window.showInformationMessage('Database optimization complete');
    } catch (err) {
        vscode.window.showErrorMessage(
            `Database optimization failed: ${err instanceof Error ? err.message : String(err)}`
        );
    } finally {
        await backend.close();
    }
}

/**
 * Compare data between two backends
 */
async function compareBackends() {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
        vscode.window.showErrorMessage('Workspace not found');
        return;
    }

    const json = await createBackend('json', workspaceRoot);
    const sqlite = await createBackend('sqlite', workspaceRoot);

    if (!json || !sqlite) {
        vscode.window.showErrorMessage('Unable to create database backend instance');
        return;
    }

    try {
        await json.initialize();
        await sqlite.initialize();

        const diff = await DatabaseMigration.compareBackends(json, sqlite);

        const message = `
Database Difference Analysis
━━━━━━━━━━━━━━━━━━
Files only in JSON: ${diff.filesOnlyIn1.length}
Files only in SQLite: ${diff.filesOnlyIn2.length}
Files with different content: ${diff.differentFiles.length}
Paths only in JSON: ${diff.pathsOnlyIn1.length}
Paths only in SQLite: ${diff.pathsOnlyIn2.length}
        `.trim();

        const hasIssues = diff.filesOnlyIn1.length > 0 ||
            diff.filesOnlyIn2.length > 0 ||
            diff.differentFiles.length > 0 ||
            diff.pathsOnlyIn1.length > 0 ||
            diff.pathsOnlyIn2.length > 0;

        if (hasIssues) {
            vscode.window.showWarningMessage(message, { modal: true });
        } else {
            vscode.window.showInformationMessage('Data in both backends is completely consistent ✓');
        }
    } catch (err) {
        vscode.window.showErrorMessage(
            `Comparison failed: ${err instanceof Error ? err.message : String(err)}`
        );
    } finally {
        await json.close();
        await sqlite.close();
    }
}

/**
 * Create database backend instance
 */
async function createBackend(
    type: string,
    workspaceRoot: string
): Promise<IDatabaseBackend | null> {
    const config = vscode.workspace.getConfiguration('AndreaNovelHelper.database');

    const dbConfig: DatabaseConfig = {
        backend: type as 'json' | 'sqlite',
        workspaceRoot,
        debug: false,
        sqlite: {
            dbPath: 'novel-helper/.anh-fsdb/tracking.db',
            enableWAL: config.get('sqlite.enableWAL', true),
            cacheSize: config.get('sqlite.cacheSize', 2560),
            enableMmap: config.get('sqlite.enableMmap', true)
        },
        json: {
            dataPath: 'novel-helper/.anh-fsdb',
            lazyLoad: true
        }
    };

    if (type === 'sqlite') {
        return new SQLiteBackend(dbConfig);
    } else if (type === 'json') {
        return new JSONBackend(dbConfig);
    }

    return null;
}
