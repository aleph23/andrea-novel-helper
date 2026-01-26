import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { buildHtml } from '../utils/html-builder';
import { log } from 'console';
import { getTranslation } from '../../utils/i18n';

export class EditorSettingsWebviewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'andrea.editorSettingsView';

    private _view?: vscode.WebviewView;
    private _context: vscode.ExtensionContext;
    private _scope: 'workspace' | 'global' = 'workspace';
    private _externalWebview?: vscode.Webview;

    private _logChannel = vscode.window.createOutputChannel('Andrea Novel Helper:EditorSettings');

    constructor(context: vscode.ExtensionContext) {
        this._context = context;
    }

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken,
    ) {
        this._view = webviewView;

        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(this._context.extensionUri, 'packages', 'webview', 'dist', 'spa'),
                vscode.Uri.joinPath(this._context.extensionUri, 'packages', 'webview', 'dist', 'spa', 'assets'),
                vscode.Uri.joinPath(this._context.extensionUri, 'media')
            ]
        };

        // Set resourceMapperScriptUri
        let resourceMapperScriptUri: string | undefined;
        try {
            const mapperFile = vscode.Uri.joinPath(this._context.extensionUri, 'media', 'resource-mapper.js');
            resourceMapperScriptUri = webviewView.webview.asWebviewUri(mapperFile).toString();
        } catch (_) { }

        // Use buildHtml function to build HTML, specifying routing to the editor settings page
        webviewView.webview.html = buildHtml(webviewView.webview, {
            spaRoot: vscode.Uri.joinPath(this._context.extensionUri, 'packages', 'webview', 'dist', 'spa'),
            connectSrc: ['https:', 'http:', 'ws:', 'wss:'],
            resourceMapperScriptUri,
            route: '/editor-settings-enhanced',
            editorTitle: 'Editor Settings'
        });

        // Handle messages from webview
        webviewView.webview.onDidReceiveMessage(async (message) => {
            switch (message.command) {
                case 'getSettings':
                    this._handleGetSettings();
                    break;
                case 'updateSetting':
                    this._handleUpdateSetting(message.key, message.value);
                    break;
                case 'saveSettings':
                    this._handleSaveSettings(message.settings);
                    break;
                case 'jumpToSettings':
                    this._handleJumpToSettings(message.key);
                    break;
                case 'setScope':
                    this._handleSetScope(message.scope);
                    break;
                case 'searchSettings':
                    this._handleSearchSettings(message.query);
                    break;
            }
        });
    }

    private _handleGetSettings() {
        // Build settings dynamically using the new buildSettings method
        const settingsData = this.buildSettings();

        this._postMessage({
            command: 'settingsData',
            data: settingsData
        });
    }

    private async _handleUpdateSetting(key: string, value: any) {
        try {
            const config = vscode.workspace.getConfiguration();
            const target = this._scope === 'workspace' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
            await config.update(key, value, target);

            // Send message to webview for compatibility
            this._postMessage({
                command: 'settingUpdated',
                key: key,
                value: value
            });
        } catch (error) {
            console.error('Failed to update setting:', error);

            // Use VS Code native notifications to show update failure
            vscode.window.showErrorMessage(`Failed to update setting: ${key} - ${error}`, 'Retry', 'Ignore').then(selection => {
                if (selection === 'Retry') {
                    // User chose to retry, call update method again
                    this._handleUpdateSetting(key, value);
                }
            });

            // 仍然发送错误消息以保持兼容性
            this._postMessage({
                command: 'error',
                message: `Failed to update setting: ${error}`
            });
        }
    }

    private async _handleSaveSettings(settings: any) {
        try {
            const config = vscode.workspace.getConfiguration();
            const target = this._scope === 'workspace' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;

            // Validate and save each setting item
            for (const [key, value] of Object.entries(settings)) {
                // Validate if key name is valid (starts with AndreaNovelHelper or andrea)
                if (!key.startsWith('AndreaNovelHelper') && !key.startsWith('andrea')) {
                    console.warn(`Skipping invalid configuration key: ${key}`);
                    continue;
                }

                // Get config inspection info to validate value type
                const inspection = config.inspect(key);
                if (inspection) {
                    // Type validation logic can be added here
                    await config.update(key, value, target);
                } else {
                    console.warn(`Configuration key does not exist, skipping: ${key}`);
                }
            }

            // Use VS Code native notifications to show save success
            vscode.window.showInformationMessage('Settings saved', 'OK').then(selection => {
                // Handle user clicking OK button (optional)
                if (selection === 'OK') {
                    console.log('User confirmed save success');
                }
            });

            // Still send message for compatibility
            this._postMessage({
                command: 'settingsSaved',
                message: 'Settings saved'
            });
        } catch (error) {
            console.error('Failed to save settings:', error);

            // Use VS Code native notifications to show save failure
            vscode.window.showErrorMessage(`Failed to save settings: ${error}`, 'Retry', 'Ignore').then(selection => {
                if (selection === 'Retry') {
                    // User chose to retry, call save method again
                    this._handleSaveSettings(settings);
                }
                // Ignore option does nothing
            });

            // 仍然发送错误消息以保持兼容性
            this._postMessage({
                command: 'error',
                message: `Failed to save settings: ${error}`
            });
        }
    }

    private async _handleJumpToSettings(key: string) {
        try {
            // Use VS Code command to open settings UI and search for specific configuration
            await vscode.commands.executeCommand('workbench.action.openSettings', key);

            // Show success message
            vscode.window.showInformationMessage(`Jumped to settings: ${key}`, 'OK').then(selection => {
                if (selection === 'OK') {
                    console.log(`User confirmed jump success: ${key}`);
                }
            });
        } catch (error) {
            console.error('Failed to jump to settings:', error);

            // Show error message
            vscode.window.showErrorMessage(`Failed to jump to settings: ${key} - ${error}`, 'Retry', 'Ignore').then(selection => {
                if (selection === 'Retry') {
                    // User chose to retry, call jump method again
                    this._handleJumpToSettings(key);
                }
            });

            // 仍然发送错误消息以保持兼容性
            this._postMessage({
                command: 'error',
                message: `Failed to jump to settings: ${error}`
            });
        }
    }

    private _handleSetScope(scope: 'workspace' | 'global') {
        this._scope = scope;
        // Re-fetch settings to apply new scope
        this._handleGetSettings();
    }

    private _handleSearchSettings(query: string) {
        // In the current implementation, search is handled in the frontend
        // If backend search support is needed, it can be implemented here
        console.log('Search query:', query);
    }

    private buildSettings() {
        // Get all configuration properties and their schema
        const allConfigs = this.getAllContributionConfigurations();
        const config = vscode.workspace.getConfiguration();
        // Configuration items grouped by section
        const sectionMap = new Map<string, any[]>();
        const configItems: any[] = [];

        // Get configuration value based on current scope
        const getConfigValue = (key: string) => {
            const inspection = config.inspect(key);
            if (this._scope === 'workspace') {
                return inspection?.workspaceValue !== undefined ? inspection.workspaceValue : inspection?.defaultValue;
            } else {
                return inspection?.globalValue !== undefined ? inspection.globalValue : inspection?.defaultValue;
            }
        };

        // Process each configuration item
        allConfigs.forEach(configData => {
            const { key, schema } = configData;

            // Calculate number of dots
            const dotCount = (key.match(/\./g) || []).length;
            let section: string;
            let name: string;

            if (dotCount >= 2) {
                // Two or more dots: keep xxx.xxxx as section name
                const firstDotIndex = key.indexOf('.');
                const secondDotIndex = key.indexOf('.', firstDotIndex + 1);
                section = key.substring(0, secondDotIndex);
                name = key.substring(secondDotIndex + 1);
            } else if (dotCount === 1) {
                // Only one dot: categorize as other section
                const dotIndex = key.indexOf('.');
                section = 'other';
                name = key.substring(dotIndex + 1);
            } else {
                // No dots: categorize as other section
                section = 'other';
                name = key;
            }

            // Get configuration value and metadata
            const value = getConfigValue(key);

            // Get constraint information from schema
            const type = schema.type ;
            const description = this.getConfigl10n(schema.markdownDescription?schema.markdownDescription: schema.description);
            const minimum = schema.minimum ;
            const maximum = schema.maximum ;
            const enumValues = schema.enum ;
            const enumDescriptions = schema.enumDescriptions ;

            // Build configuration item
            const configItem = {
                id: key,
                type: type,
                section: section,
                quickSetting: this.isQuickSetting(key),
                name: this.getConfigl10n(schema.anhName || name) , // If name is empty, use the whole key as name
                description: description,
                value: value,
                defaultValue: schema.default,
                minimum: minimum,
                maximum: maximum,
                enum: enumValues,
                enumDescriptions: enumDescriptions
            };

            configItems.push(configItem);

            // Group by section
            if (!sectionMap.has(section)) {
                sectionMap.set(section, []);
            }
            sectionMap.get(section)!.push(configItem);
        });

        // Build sections
        const sections = Array.from(sectionMap.keys()).map(sectionId => ({
            id: sectionId,
            name: this.formatSectionName(sectionId)
        }));
        return {
            configItems,
            sections,
            currentScope: this._scope
        };
    }

    private isQuickSetting(key: string): boolean {
        // Define key list for quick setting items
        const quickSettingKeys = [
            // 1. Typesetting related configuration
            'andrea.typeset.blankLinesBetweenParas',
            'andrea.typeset.indentFirstTwoSpaces',
            'andrea.typeset.trimTrailingSpaces',
            'andrea.typeset.enableAutoPairs',
            'andrea.typeset.enableSmartEnter',
            'andrea.typeset.enableSmartExit',
            'andrea.typeset.statusBar.compact',

            // 2. VS Code Editor Configuration
            'editor.wordWrap',
            'editor.minimap.enabled',
            'editor.mouseWheelZoom',
            'editor.insertSpaces',
            'editor.tabSize',
            'editor.detectIndentation',
            'editor.fontSize',
            'editor.fontFamily',

            // 3. Word Count Configuration
            'AndreaNovelHelper.wordCount.primaryUnit',
            'AndreaNovelHelper.wordCount.statusBar.speedUnit',
            'AndreaNovelHelper.wordCount.statusBar.mode',
            'AndreaNovelHelper.wordCount.statusBar.compact',

            // 4. Time Statistics Configuration
            'AndreaNovelHelper.timeStats.includePaste',
            'AndreaNovelHelper.timeStats.milestone.enabled',
            'AndreaNovelHelper.timeStats.milestone.targets',
            'AndreaNovelHelper.timeStats.milestone.notificationType',

            // 5. Role Display Configuration - Current document roles (docRoles)
            'AndreaNovelHelper.docRoles.groupBy',
            'AndreaNovelHelper.docRoles.respectAffiliation',
            'AndreaNovelHelper.docRoles.respectType',
            'AndreaNovelHelper.docRoles.primaryGroup',
            'AndreaNovelHelper.docRoles.useCustomGroups',
            'AndreaNovelHelper.docRoles.display.useRoleSvgIfPresent',
            'AndreaNovelHelper.docRoles.display.colorizeRoleName',
            'AndreaNovelHelper.docRoles.customGroups',

            // 5. Role Display Configuration - All roles (allRoles)
            'AndreaNovelHelper.allRoles.syncWithDocRoles',
            'AndreaNovelHelper.allRoles.groupBy',
            'AndreaNovelHelper.allRoles.respectAffiliation',
            'AndreaNovelHelper.allRoles.respectType',
            'AndreaNovelHelper.allRoles.primaryGroup',
            'AndreaNovelHelper.allRoles.useCustomGroups',
            'AndreaNovelHelper.allRoles.display.colorizeRoleName',
            'AndreaNovelHelper.allRoles.customGroups',

            // 5. Role Display Configuration - Role detail display
            'roles.details.wrapColumn',
            'roles.details.enableRoleExpansion',

            // 6. Other Feature Configuration
            'AndreaNovelHelper.smartTabGroupLock.enabled',
            'AndreaNovelHelper.autoGit.compactStatus',

            // 7. Keybinding Related - Smart Enter keybinding configuration
            'markdown.extension.onEnterKey',
            'andrea.smartEnter'
        ];

        return quickSettingKeys.includes(key);
    }

    private getAllContributionConfigurations(): Array<{key: string, schema: any}> {
        const extension = vscode.extensions.getExtension('andreafrederica.andrea-novel-helper');
        if (!extension) {
            this._logChannel.appendLine('Cannot find extension andreafrederica.andrea-novel-helper');
            return [];
        }

        try {
            const packageJsonPath = path.join(extension.extensionPath, 'package.json');
            const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

            const configurations = packageJson?.contributes?.configuration;
            if (!configurations) {
                this._logChannel.appendLine('Configuration definition not found in package.json');
                return [];
            }

            // Handle single configuration object or array of configuration objects
            const configList = Array.isArray(configurations) ? configurations : [configurations];
            const properties: Array<{key: string, schema: any}> = [];

            for (const config of configList) {
                if (config.properties) {
                    for (const [key, schema] of Object.entries(config.properties)) {
                        properties.push({
                            key,
                            schema: schema as any
                        });
                    }
                }
            }

            return properties;
        } catch (error) {
            this._logChannel.appendLine('Error reading configuration definitions: '+error);
            return [];
        }
    }

    private getConfigl10n(key: string): string {
        // Use custom i18n implementation to get internationalized descriptions
        try {
            // Parameter validation
            if (!key || typeof key !== 'string') {
                return '';
            }

            // Handle incoming key format, remove percent signs and use directly
            // Incoming format is: %config.typeset.trimTrailingSpaces.description%
            // Key in l10n file is: config.typeset.trimTrailingSpaces.description
            let l10nKey = key;
            if (key.startsWith('%') && key.endsWith('%')) {
                l10nKey = key.slice(1, -1); // Remove leading and trailing percent signs
            } else {
                // If no % at start/end, return as is
                return key;
            }

            // Use custom getTranslation function instead of vscode.l10n.t
            const localizedDescription = getTranslation(l10nKey, l10nKey);

            return localizedDescription;
        } catch (error) {
            // If i18n system is unavailable, use the last part of the configuration item as description
            return key;
        }
    }

    private formatSectionName(sectionId: string): string {
        // Convert sectionId to English name
        const sectionNames: { [key: string]: string } = {
            'AndreaNovelHelper': 'Basic Settings',
            'AndreaNovelHelper.docRoles': 'Document Roles',
            'AndreaNovelHelper.typo': 'Spell Check',
            'AndreaNovelHelper.translate': 'Translation Settings',
            'AndreaNovelHelper.comments': 'Annotation Settings',
            'AndreaNovelHelper.allRoles': 'All Roles',
            'AndreaNovelHelper.wordCount': 'Word Count',
            'AndreaNovelHelper.roles': 'Role Settings',
            'andrea.typeset': 'Typesetting Settings',
            'AndreaNovelHelper.wordSegment': 'Word Segmentation',
            'andrea.roleJson5': 'Role JSON5',
            'AndreaNovelHelper.outline': 'Outline Settings',
            'AndreaNovelHelper.timeStats': 'Time Statistics',
            'AndreaNovelHelper.hugeFile': 'Huge File Handling',
            'AndreaNovelHelper.fileTracker': 'File Tracking',
            'AndreaNovelHelper.debug': 'Debug Settings',
            'AndreaNovelHelper.completion': 'Auto-completion',
            'AndreaNovelHelper.decorations': 'Decoration Settings',
            'AndreaNovelHelper.externalFolder': 'External Folder',
            'AndreaNovelHelper.sensitiveWords': 'Sensitive Words',
            'AndreaNovelHelper.webdav': 'WebDAV',
            'AndreaNovelHelper.autoGit': 'Auto Git',
            'AndreaNovelHelper.smartTabGroupLock': 'Smart Tab Group Lock',
            'AndreaNovelHelper.database': 'Database Settings',
            'AndreaNovelHelper.startupSnapshot': 'Startup Snapshot',
            'andrea.typst': 'Typst Settings',
            'AndreaNovelHelper.scripts': 'Script Settings',
            'other': 'Other Settings'
        };

        return sectionNames[sectionId] || sectionId;
    }

    public setExternalWebview(webview: vscode.Webview) {
        this._externalWebview = webview;
    }

    public async processMessage(message: any) {
        switch (message.command) {
            case 'getSettings':
                this._handleGetSettings();
                break;
            case 'updateSetting':
                await this._handleUpdateSetting(message.key, message.value);
                break;
            case 'saveSettings':
                await this._handleSaveSettings(message.settings);
                break;
            case 'jumpToSettings':
                await this._handleJumpToSettings(message.key);
                break;
            case 'setScope':
                this._handleSetScope(message.scope);
                break;
            case 'searchSettings':
                this._handleSearchSettings(message.query);
                break;
        }
    }

    private _postMessage(message: any) {
        if (this._view) {
            this._view.webview.postMessage(message);
        } else if (this._externalWebview) {
            this._externalWebview.postMessage(message);
        }
    }

    public refresh() {
        this._handleGetSettings();
    }
}

export function registerEditorSettingsView(context: vscode.ExtensionContext): vscode.Disposable {
    const provider = new EditorSettingsWebviewProvider(context);

    return vscode.window.registerWebviewViewProvider(
        EditorSettingsWebviewProvider.viewType,
        provider,
        {
            webviewOptions: {
                // Critical configuration: retain Webview context when hidden (does not destroy iframe)
                retainContextWhenHidden: true,
            },
        },
    );
}
