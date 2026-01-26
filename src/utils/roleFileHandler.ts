import * as fs from 'fs';
import * as path from 'path';
import JSON5 from 'json5';
import { Role } from '../extension';
import { parseMarkdownRoles } from './Parser/markdownParser';

export interface RoleFileData {
    roles: Role[];
    fileType: 'json5' | 'ojson5' | 'markdown';
}

/**
 * Read role file, automatically detecting format
 * @param filePath File path
 * @returns Parsed role data
 */
export function readRoleFile(filePath: string): RoleFileData {
    const content = fs.readFileSync(filePath, 'utf8');
    const ext = path.extname(filePath).toLowerCase();

    try {
        if (ext === '.md') {
            // Markdown format
            const packagePath = path.relative(
                path.join(path.dirname(filePath), '..', '..'),
                path.dirname(filePath)
            );
            const roles = parseMarkdownRoles(content, filePath, packagePath, 'Role');
            return { roles, fileType: 'markdown' };
        } else if (ext === '.ojson5' || ext === '.json5') {
            // Check for empty file
            if (!content || content.trim() === '') {
                // Empty file, return an empty array
                return {
                    roles: [],
                    fileType: ext === '.ojson5' ? 'ojson5' : 'json5'
                };
            }

            // JSON5/OJSON5 format
            const data = JSON5.parse(content);
            let roles: Role[] = [];

            if (Array.isArray(data)) {
                roles = data;
            } else if (typeof data === 'object' && data !== null) {
                if (data.roles && Array.isArray(data.roles)) {
                    roles = data.roles;
                } else if (data.characters && Array.isArray(data.characters)) {
                    roles = data.characters;
                } else {
                    // Treat each object property as a role
                    roles = Object.entries(data).map(([name, roleData]) => ({
                        name,
                        ...(typeof roleData === 'object' ? roleData : { type: 'Role' }),
                    })) as Role[];
                }
            }

            return {
                roles,
                fileType: ext === '.ojson5' ? 'ojson5' : 'json5'
            };
        } else {
            throw new Error(`Unsupported file format: ${ext}`);
        }
    } catch (error) {
        throw new Error(`Failed to parse file ${path.basename(filePath)}: ${error}`);
    }
}

/**
 * Write to role file, maintaining original format
 * @param filePath File path
 * @param roles Roles array
 * @param fileType File type
 */
export function writeRoleFile(filePath: string, roles: Role[], fileType: 'json5' | 'ojson5' | 'markdown'): void {
    let content: string;

    switch (fileType) {
        case 'markdown':
            // For Markdown format, intelligently merge with existing content
            content = smartMergeMarkdownContent(filePath, roles);
            break;
        case 'ojson5':
        case 'json5':
            // JSON5/OJSON5 format
            content = JSON5.stringify(roles, null, 2);
            break;
        default:
            throw new Error(`Unsupported file type: ${fileType}`);
    }

    fs.writeFileSync(filePath, content, 'utf8');
}

/**
 * Add a new role to the role file
 * @param filePath File path
 * @param newRole New role
 * @returns Whether the operation was successful
 */
export function addRoleToFile(filePath: string, newRole: Role): boolean {
    try {
        const fileData = readRoleFile(filePath);

        // Check if a role with the same name already exists
        const existingIndex = fileData.roles.findIndex(role => role.name === newRole.name);
        if (existingIndex >= 0) {
            // Update existing role
            fileData.roles[existingIndex] = { ...fileData.roles[existingIndex], ...newRole };
        } else {
            // Add new role
            fileData.roles.push(newRole);
        }

        writeRoleFile(filePath, fileData.roles, fileData.fileType);
        return true;
    } catch (error) {
        console.error(`Failed to add role to file ${filePath}:`, error);

        // If it's a parsing error, try to recreate the file
        if ((error as Error).message.includes('Failed to parse file')) {
            try {
                console.log(`Attempting to recreate corrupted file: ${filePath}`);
                writeRoleFile(filePath, [newRole], 'json5');
                return true;
            } catch (recreateError) {
                console.error(`Failed to recreate file:`, recreateError);
            }
        }

        return false;
    }
}

/**
 * Generate Markdown formatted content for roles
 * @param roles Roles array
 * @returns Markdown content
 */
function generateMarkdownContent(roles: Role[]): string {
    if (roles.length === 0) {
        return '# Role Gallery\n\nNo roles available\n';
    }

    let content = '# Role Gallery\n\n';

    for (const role of roles) {
        content += `## ${role.name}\n\n`;

        if (role.type) {
            content += `### Type\n${role.type}\n\n`;
        }

        if (role.description) {
            content += `### Description\n${role.description}\n\n`;
        }

        if (role.color) {
            content += `### Color\n${role.color}\n\n`;
        }

        if (role.affiliation) {
            content += `### Affiliation\n${role.affiliation}\n\n`;
        }

        if (role.aliases && Array.isArray(role.aliases)) {
            content += `### Aliases\n${role.aliases.join(', ')}\n\n`;
        }

        // Handle sensitive word fix candidates
        if (role.fixes && Array.isArray(role.fixes)) {
            content += `### Fixes\n${role.fixes.join(', ')}\n\n`;
        }

        // Add other properties
        const excludedFields = new Set(['name', 'type', 'description', 'color', 'affiliation', 'aliases', 'fixes', 'packagePath', 'sourcePath', 'uuid']);
        for (const [key, value] of Object.entries(role)) {
            if (!excludedFields.has(key) && value !== undefined && value !== null && value !== '') {
                content += `### ${key}\n${value}\n\n`;
            }
        }

        content += '---\n\n';
    }

    return content;
}

/**
 * Intelligently merge Markdown content, preserving existing structure
 * @param filePath File path
 * @param roles Roles array
 * @returns Merged Markdown content
 */
function smartMergeMarkdownContent(filePath: string, roles: Role[]): string {
    const originalContent = fs.readFileSync(filePath, 'utf8');
    const lines = originalContent.split(/\r?\n/);

    if (roles.length === 0) {
        return originalContent;
    }

    // Parse existing roles to avoid duplicate additions
    const existingFileData = readRoleFile(filePath);
    const existingRoleNames = new Set(existingFileData.roles.map(r => r.name));

    // Filter out existing roles
    const newRoles = roles.filter(role => !existingRoleNames.has(role.name));

    if (newRoles.length === 0) {
        return originalContent; // No new roles to add
    }

    // Find suitable insertion point

    // Find the last role position (supports any level of role header)
    let lastRoleIndex = -1;
    let lastRoleLevel = 0;

    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i].trim();

        // Detect header level
        const headerMatch = line.match(/^(#+)\s+(.+)$/);
        if (headerMatch) {
            const headerLevel = headerMatch[1].length;

            // Check for subheaders
            const hasSubHeaders = lines.slice(i + 1).some(nextLine => {
                const nextHeaderMatch = nextLine.trim().match(/^(#+)\s+(.+)$/);
                return nextHeaderMatch && nextHeaderMatch[1].length > headerLevel;
            });

            if (hasSubHeaders) {
                // Check for field headers
                const hasFieldHeaders = lines.slice(i + 1).some(nextLine => {
                    const nextHeaderMatch = nextLine.trim().match(/^(#+)\s+(.+)$/);
                    if (nextHeaderMatch && nextHeaderMatch[1].length === headerLevel + 1) {
                        const nextHeaderText = nextHeaderMatch[2].trim();
                        // Check if it's a known field (simplified field detection)
                        const fieldKeywords = ['描述', '类型', '颜色', '别名', '修复', '从属', 'affiliation', 'type', 'description', 'color', 'aliases', 'fixes', 'Description', 'Type', 'Color', 'Aliases', 'Fixes', 'Affiliation'];
                        return fieldKeywords.some(keyword =>
                            nextHeaderText.toLowerCase().includes(keyword.toLowerCase()) ||
                            nextHeaderText.includes(keyword)
                        );
                    }
                    return false;
                });

                // If both subheaders and field headers are present, assume it's a role header
                if (hasFieldHeaders) {
                    lastRoleIndex = i;
                    lastRoleLevel = headerLevel;
                    break;
                }
            }
        }
    }

    // Prepare new roles content
    let newRolesContent = '';
    for (const role of newRoles) {
        newRolesContent += generateSingleRoleMarkdown(role, lastRoleLevel > 0 ? lastRoleLevel : 2) + '\n\n---\n\n';
    }

    if (lastRoleIndex >= 0) {
        // Found an existing role, add after it

        // Find the full content of the last role (using the same role header detection logic)
        let lastRoleEndIndex = lines.length;

        for (let i = lastRoleIndex + 1; i < lines.length; i++) {
            const line = lines[i].trim();

            // Detect header level
            const headerMatch = line.match(/^(#+)\s+(.+)$/);
            if (headerMatch) {
                const currentLevel = headerMatch[1].length;

                // Check for new role header
                const hasSubHeaders = lines.slice(i + 1).some(nextLine => {
                    const nextHeaderMatch = nextLine.trim().match(/^(#+)\s+(.+)$/);
                    return nextHeaderMatch && nextHeaderMatch[1].length > currentLevel;
                });

                let hasFieldHeaders = false;
                if (hasSubHeaders) {
                    // Check for field headers
                    hasFieldHeaders = lines.slice(i + 1).some(nextLine => {
                        const nextHeaderMatch = nextLine.trim().match(/^(#+)\s+(.+)$/);
                        if (nextHeaderMatch && nextHeaderMatch[1].length === currentLevel + 1) {
                            const nextHeaderText = nextHeaderMatch[2].trim();
                            const fieldKeywords = ['描述', '类型', '颜色', '别名', '修复', '从属', 'affiliation', 'type', 'description', 'color', 'aliases', 'fixes', 'Description', 'Type', 'Color', 'Aliases', 'Fixes', 'Affiliation'];
                            return fieldKeywords.some(keyword =>
                                nextHeaderText.toLowerCase().includes(keyword.toLowerCase()) ||
                                nextHeaderText.includes(keyword)
                            );
                        }
                        return false;
                    });
                }

                // If a new role header is detected, the previous role has ended
                if (hasSubHeaders && hasFieldHeaders && currentLevel <= lastRoleLevel) {
                    lastRoleEndIndex = i;
                    break;
                }
            }
        }

        // Insert new roles after the last role
        const insertLines = newRolesContent.trim().split(/\r?\n/);

        // Ensure proper spacing
        if (lastRoleEndIndex < lines.length) {
            const beforeInsert = lines[lastRoleEndIndex - 1]?.trim() || '';
            if (!beforeInsert.endsWith('---')) {
                lines.splice(lastRoleEndIndex, 0, '---', '');
                lastRoleEndIndex += 2;
            }
        }

        lines.splice(lastRoleEndIndex, 0, ...insertLines);
    } else {
        // No existing role found, add to end of file

        // Ensure proper formatting at the end of the file
        if (lines.length > 0) {
            const lastLine = lines[lines.length - 1].trim();
            if (lastLine !== '' && !lastLine.startsWith('#')) {
                lines.push('');
            }
        }

        const insertLines = newRolesContent.trim().split(/\r?\n/);
        lines.push(...insertLines);
    }

    return lines.join('\n');
}

/**
 * Generate Markdown content for a single role
 * @param role Role object
 * @param headerLevel Header level, defaults to 2 (##)
 * @returns Markdown content
 */
function generateSingleRoleMarkdown(role: Role, headerLevel: number = 2): string {
    const headerPrefix = '#'.repeat(Math.max(1, Math.min(6, headerLevel)));
    let content = `${headerPrefix} ${role.name}\n\n`;

    const fieldHeaderPrefix = '#'.repeat(Math.max(1, Math.min(6, headerLevel + 1)));

    if (role.type) {
        content += `${fieldHeaderPrefix} Type\n${role.type}\n\n`;
    }

    if (role.description) {
        content += `${fieldHeaderPrefix} Description\n${role.description}\n\n`;
    }

    if (role.color) {
        content += `${fieldHeaderPrefix} Color\n${role.color}\n\n`;
    }

    if (role.affiliation) {
        content += `${fieldHeaderPrefix} Affiliation\n${role.affiliation}\n\n`;
    }

    if (role.aliases && Array.isArray(role.aliases)) {
        content += `${fieldHeaderPrefix} Aliases\n${role.aliases.join(', ')}\n\n`;
    }

    // Handle sensitive word fix candidates
    if (role.fixes && Array.isArray(role.fixes)) {
        content += `${fieldHeaderPrefix} Fixes\n${role.fixes.join(', ')}\n\n`;
    }

    // Add other properties
    const excludedFields = new Set(['name', 'type', 'description', 'color', 'affiliation', 'aliases', 'fixes', 'packagePath', 'sourcePath', 'uuid']);
    for (const [key, value] of Object.entries(role)) {
        if (!excludedFields.has(key) && value !== undefined && value !== null && value !== '') {
            content += `${fieldHeaderPrefix} ${key}\n${value}\n\n`;
        }
    }

    return content.trim();
}

/**
 * Detect file format
 * @param filePath File path
 * @returns File type
 */
export function detectFileType(filePath: string): 'json5' | 'ojson5' | 'markdown' {
    const ext = path.extname(filePath).toLowerCase();

    switch (ext) {
        case '.md': return 'markdown';
        case '.ojson5': return 'ojson5';
        case '.json5': return 'json5';
        default: return 'json5'; // Default to JSON5
    }
}
