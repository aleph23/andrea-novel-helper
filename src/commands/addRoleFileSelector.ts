/* eslint-disable curly */
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import JSON5 from 'json5';
import { isRoleFile, getPackageDirectory } from '../utils/utils';
import { generateMarkdownTemplate } from '../templates/templateGenerators';

// Memory function: storage per fileType of the last selected file
const lastSelectedFiles = new Map<string, string>();

/**
 * Scan for role files in the workspace (using the isRoleFile function)
 * @param options Configuration options
 * @returns Array of relative paths
 */
export async function scanJson5Files(options?: {
    /** Whether to exclude sensitive word files, default is true */
    excludeSensitive?: boolean;
    /** Whether to include md files, default is false */
    includeMd?: boolean;
    /** Whether to include ojson5 files, default is true */
    includeOjson5?: boolean;
}, customFilter?: (fileName: string) => boolean): Promise<string[]> {
    const {
        excludeSensitive = true,
        includeMd = false,
        includeOjson5 = true
    } = options || {};

    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return [];

    // Scan novel-helper directory
    const novelHelperPath = path.join(root, 'novel-helper');
    if (fs.existsSync(novelHelperPath)) {
        // Use getPackageDirectory function to scan role files
        const roleFiles = getPackageDirectory(novelHelperPath, '');

        // Filter file types
        const filteredFiles = roleFiles.filter(file => {
            const lowerFile = file.toLowerCase();

            // Check file extension
            const validExtension =
                lowerFile.endsWith('.json5') ||
                (includeOjson5 && lowerFile.endsWith('.ojson5')) ||
                (includeMd && lowerFile.endsWith('.md'));

            if (!validExtension) return false;

            // Exclude sensitive word files
            if (excludeSensitive) {
                const fileName = path.basename(file, path.extname(file)).toLowerCase();
                if (fileName.includes('sensitive') || fileName.includes('敏感词')) {
                    return false;
                }
            }

            // Apply custom filter
            if (customFilter && !customFilter(file)) {
                return false;
            }

            return true;
        });

        return filteredFiles;
    }

    return [];
}

/**
 * Common file selection or creation function
 * @param fileType File type description (e.g., "vocabulary", "sensitive words", "role")
 * @param defaultFileName Default file name, defaults to "Vocabulary library"
 * @returns Full file path or undefined
 */
export async function selectOrCreateFile(
    fileType: string,
    defaultFileName: string = 'Vocabulary library',
    scanOptions?: {
        /** Whether to exclude sensitive word files, default is true */
        excludeSensitive?: boolean;
        /** Whether to include md files, default is false */
        includeMd?: boolean;
        /** Whether to include ojson5 files, default is true */
        includeOjson5?: boolean;
        /** Custom file name filter */
        customFilter?: (fileName: string) => boolean;
    }
): Promise<string | undefined> {
    const {
        excludeSensitive = true,
        includeMd = false,
        includeOjson5 = true,
        customFilter
    } = scanOptions || {};

    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) {
        vscode.window.showErrorMessage('No workspace open');
        return undefined;
    }

    // Adjust options based on file type
    let finalScanOptions = { excludeSensitive, includeMd, includeOjson5 };

    // If it's a sensitive word type, do not filter sensitive word files
    if (fileType.includes('sensitive') || fileType.includes('敏感词')) {
        finalScanOptions.excludeSensitive = false;
    }

    // Scan existing role files
    const existingFiles = await scanJson5Files(finalScanOptions, customFilter);

    // Get remembered last selected file
    const lastSelected = lastSelectedFiles.get(fileType);

    // Build options
    const options: vscode.QuickPickItem[] = [];

    // 1. If there is a remembered last selected file, put it first
    if (lastSelected && existingFiles.includes(lastSelected)) {
        options.push({
            label: `$(file) ${lastSelected}`,
            description: `Last selected ${fileType} file`,
            detail: lastSelected
        });
    }

    // 2. put defaultFileName second (or first if no remembered file)
    if (defaultFileName) {
        options.push({
            label: `$(file) ${defaultFileName}`,
            description: `Default ${fileType} file`,
            detail: defaultFileName
        });
    }

    // 3. Other existing files
    const remainingFiles = existingFiles.filter(file =>
        file !== lastSelected && file !== defaultFileName
    );
    options.push(...remainingFiles.map(file => ({
        label: `$(file) ${file}`,
        description: `Existing file`,
        detail: file
    })));

    // 4. Create new file option
    options.push({
        label: `$(new-file) Create new file...`,
        description: 'Manually enter file path',
        detail: 'new'
    });

    // If there are no existing files, add tip
    if (existingFiles.length === 0 && !defaultFileName) {
        options.unshift({
            label: `$(info) No existing ${fileType} file found`,
            description: 'Please choose to create a new file or check configuration',
            detail: 'info'
        });
    }

    const selected = await vscode.window.showQuickPick(options, {
        placeHolder: `Select ${fileType} file or create new file`,
        title: `${fileType} File Selection`
    });

    if (!selected) {
        return undefined; // User cancelled
    }

    // Remember the user's choice (excluding special options)
    if (selected.detail && selected.detail !== 'new' && selected.detail !== 'info') {
        lastSelectedFiles.set(fileType, selected.detail);
    }

    if (selected.detail === 'new') {
        // Create new file
        const filePath = await vscode.window.showInputBox({
            prompt: `Enter file path (relative to novel-helper directory)`,
            placeHolder: defaultFileName,
            value: defaultFileName,
            validateInput: (value) => {
                if (!value.trim()) {
                    return 'File path cannot be empty';
                }

                const validExtensions = [];
                if (includeOjson5) validExtensions.push('.ojson5');
                validExtensions.push('.json5');
                if (includeMd) validExtensions.push('.md');

                const hasValidExtension = validExtensions.some(ext => value.endsWith(ext));
                if (!hasValidExtension) {
                    return `File must end with one of the following extensions: ${validExtensions.join(', ')}`;
                }
                return null;
            }
        });

        if (!filePath) {
            return undefined; // User cancelled
        }

        // Build full path (relative to novel-helper directory)
        const novelHelperPath = path.join(root, 'novel-helper');
        const fullPath = path.join(novelHelperPath, filePath);

        // Ensure directory exists
        const dir = path.dirname(fullPath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        // Create file
        if (!fs.existsSync(fullPath)) {
            let content = '';

            // Create default content based on file extension
            if (filePath.endsWith('.md')) {
                content = generateMarkdownTemplate(fileType);
            } else if (filePath.endsWith('.ojson5') || filePath.endsWith('.json5')) {
                content = JSON5.stringify([], null, 2);
            } else {
                content = '';
            }

            fs.writeFileSync(fullPath, content, 'utf8');
            vscode.window.showInformationMessage(`Created new ${fileType} file: ${filePath}`);
        }

        return fullPath;
    } else if (selected.detail === 'info') {
        return undefined; // Just information tip
    } else {
        // Use existing file
        const novelHelperPath = path.join(root, 'novel-helper');
        return path.join(novelHelperPath, selected.detail!);
    }
}
