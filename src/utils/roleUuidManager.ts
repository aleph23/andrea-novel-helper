/**
 * Role UUID Manager
 * Responsible for automatically adding UUIDs to existing roles and updating corresponding files
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import JSON5 from 'json5';
import { Role } from '../extension';
import { generateUUIDv7, generateRoleNameHash, isValidUUID } from './uuidUtils';
import { readTextFileDetectEncoding } from './utils';
import { globalFileCache } from '../context/fileCache';
import { parseMarkdownRoles, FIELD_ALIASES } from './Parser/markdownParser';

/**
 * Ensure all roles have UUIDs
 * @param roles Roles array
 * @param updateFiles Whether to update source files on disk
 */
export async function ensureRoleUUIDs(roles: Role[], updateFiles: boolean = true): Promise<void> {
    const fileUpdates = new Map<string, Role[]>();
    let updatedCount = 0;

    // Group roles by source file
    for (const role of roles) {
        if (!role.uuid && role.sourcePath) {
            // Generate UUID for the role
            if (role.sourcePath.endsWith('.txt')) {
                // Use hash of role name for .txt files
                role.uuid = generateRoleNameHash(role.name);
            } else {
                // Use UUID v7 for other file types
                role.uuid = generateUUIDv7();
            }

            updatedCount++;

            if (updateFiles && role.sourcePath) {
                if (!fileUpdates.has(role.sourcePath)) {
                    fileUpdates.set(role.sourcePath, []);
                }
                fileUpdates.get(role.sourcePath)!.push(role);
            }
        }
    }

    if (updatedCount > 0) {
        console.log(`[RoleUuidManager] Generated UUIDs for ${updatedCount} roles`);

        if (updateFiles) {
            // Update files on disk
            for (const [filePath, rolesInFile] of fileUpdates) {
                try {
                    await updateRoleFile(filePath, rolesInFile);
                } catch (error) {
                    console.error(`[RoleUuidManager] Failed to update file: ${filePath}`, error);
                    vscode.window.showErrorMessage(`Failed to update role file: ${path.basename(filePath)} - ${error}`);
                }
            }

            if (fileUpdates.size > 0) {
                vscode.window.showInformationMessage(`Added UUIDs to ${updatedCount} roles across ${fileUpdates.size} files`);
            }
        }
    }
}

/**
 * Update role file with UUID fields
 * @param filePath File path
 * @param rolesWithUuid List of roles containing UUIDs
 */
async function updateRoleFile(filePath: string, rolesWithUuid: Role[]): Promise<void> {
    if (!fs.existsSync(filePath)) {
        console.warn(`[RoleUuidManager] File does not exist: ${filePath}`);
        return;
    }

    const fileName = path.basename(filePath).toLowerCase();

    if (fileName.endsWith('.json5') || fileName.endsWith('.ojson5') || fileName.endsWith('.rjson5')) {
        // Treat .ojson5 / .rjson5 as JSON5-like files
        await updateJSON5File(filePath, rolesWithUuid);
    } else if (fileName.endsWith('.md')) {
        await updateMarkdownFile(filePath, rolesWithUuid);
    } else if (fileName.endsWith('.txt')) {
        // .txt files cannot be modified, maintain UUID in memory only
        console.log(`[RoleUuidManager] .txt files cannot be modified, UUID held in memory only for: ${filePath}`);
    }
}

/**
 * Update JSON5 file with UUIDs
 * @param filePath File path
 * @param rolesWithUuid List of roles containing UUIDs
 */
async function updateJSON5File(filePath: string, rolesWithUuid: Role[]): Promise<void> {
    try {
        const content = await readTextFileDetectEncoding(filePath);
        if (!content || content.trim() === '') {
            console.warn(`[RoleUuidManager] Skipping empty file (cannot parse): ${filePath}`);
            return;
        }
        let data: any;
        try {
            data = JSON5.parse(content);
        } catch (parseErr) {
            console.error(`[RoleUuidManager] Failed to parse JSON5, skipping update for: ${filePath}`, parseErr);
            return;
        }

        let rolesArray: Role[] = [];
        let isArrayFormat = false;

        // Determine data format
        if (Array.isArray(data)) {
            rolesArray = data;
            isArrayFormat = true;
        } else if (typeof data === 'object' && data !== null) {
            if (data.roles && Array.isArray(data.roles)) {
                rolesArray = data.roles;
            } else if (data.characters && Array.isArray(data.characters)) {
                rolesArray = data.characters;
            } else {
                // Object format, each property is a role
                rolesArray = Object.entries(data).map(([name, roleData]) => ({
                    name,
                    ...(typeof roleData === 'object' ? roleData : {}),
                })) as Role[];
            }
        }

        // Build name -> uuid mapping
        const roleMap = new Map<string | undefined, string | undefined>(rolesWithUuid.map(r => [r.name, r.uuid]));

        // Track if actual changes are made
        let changed = false;
        for (const role of rolesArray) {
            if (!role || typeof role !== 'object') { continue; }
            if (!role.name) { continue; }
            if (roleMap.has(role.name)) {
                const newUuid = roleMap.get(role.name);
                // Only modify if disk value differs from target value
                if (newUuid && role.uuid !== newUuid) {
                    role.uuid = newUuid;
                    changed = true;
                }
            }
        }

        // Reconstruct data structure preserving the original shape
        let updatedData: any;
        if (isArrayFormat) {
            updatedData = rolesArray;
        } else if (data.roles) {
            updatedData = { ...data, roles: rolesArray };
        } else if (data.characters) {
            updatedData = { ...data, characters: rolesArray };
        } else {
            updatedData = {};
            for (const role of rolesArray) {
                const { name, ...roleData } = role as any;
                updatedData[name] = roleData;
            }
        }

        // Skip writing if no changes were made to avoid feedback loops
        const originalNormalized = JSON5.stringify(data, null, 2);
        const updatedNormalized = JSON5.stringify(updatedData, null, 2);
        if (!changed && originalNormalized === updatedNormalized) {
            console.log(`[RoleUuidManager] No changes to JSON5 content, skipping write for: ${filePath}`);
            return;
        }

        // Write back to file and refresh global cache
        const updatedContent = updatedNormalized + '\n';
        await fs.promises.writeFile(filePath, updatedContent, 'utf8');
        try { globalFileCache.refreshFile(filePath); } catch { /* ignore cache refresh errors */ }
        console.log(`[RoleUuidManager] Updated JSON5 file: ${filePath}`);
    } catch (error) {
        throw new Error(`Failed to update JSON5 file: ${error}`);
    }
}

/**
 * Update Markdown file with UUID fields
 * @param filePath File path
 * @param rolesWithUuid List of roles containing UUIDs
 */
async function updateMarkdownFile(filePath: string, rolesWithUuid: Role[]): Promise<void> {
    try {
        const content = await readTextFileDetectEncoding(filePath);
        const lines = content.split(/\r?\n/);

        // Map role names to UUIDs
        const roleUuidMap = new Map(rolesWithUuid.map(r => [r.name, r.uuid]));

        let updatedLines: string[] = [];
        let currentRoleName: string | null = null;
        let currentRoleLevel = 0;
        let hasUuidField = false;
        let insertUuidAfterLine = -1;

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const trimmedLine = line.trim();

            // Detect role headers
            const headerMatch = trimmedLine.match(/^(#+)\s+(.+)$/);
            if (headerMatch) {
                const headerLevel = headerMatch[1].length;
                const headerText = headerMatch[2].trim();

                // If it's a new role header
                if (roleUuidMap.has(headerText)) {
                    // Insert UUID for the previous role if missing
                    if (currentRoleName && roleUuidMap.has(currentRoleName) && !hasUuidField && insertUuidAfterLine >= 0) {
                        insertUuidAtLine(updatedLines, insertUuidAfterLine, currentRoleLevel + 1, roleUuidMap.get(currentRoleName)!);
                    }

                    currentRoleName = headerText;
                    currentRoleLevel = headerLevel;
                    hasUuidField = false;
                    insertUuidAfterLine = updatedLines.length; // Record position of header line
                }
                // Detect field headers
                else if (currentRoleName && headerLevel === currentRoleLevel + 1) {
                    const fieldName = getStandardFieldName(headerText);
                    if (fieldName === 'uuid') {
                        hasUuidField = true;
                    }
                    // Insert UUID before the first field if not already present
                    if (!hasUuidField && insertUuidAfterLine >= 0) {
                        insertUuidAtLine(updatedLines, insertUuidAfterLine, headerLevel, roleUuidMap.get(currentRoleName)!);
                        hasUuidField = true;
                        insertUuidAfterLine = -1;
                    }
                }
            }

            updatedLines.push(line);
        }

        // Handle the last role
        if (currentRoleName && roleUuidMap.has(currentRoleName) && !hasUuidField && insertUuidAfterLine >= 0) {
            insertUuidAtLine(updatedLines, insertUuidAfterLine, currentRoleLevel + 1, roleUuidMap.get(currentRoleName)!);
        }

        // Write back to file and refresh global cache
        const updatedContent = updatedLines.join('\n');
        await fs.promises.writeFile(filePath, updatedContent, 'utf8');
        try { globalFileCache.refreshFile(filePath); } catch { /* ignore cache refresh errors */ }
        console.log(`[RoleUuidManager] Updated Markdown file: ${filePath}`);
    } catch (error) {
        throw new Error(`Failed to update Markdown file: ${error}`);
    }
}

/**
 * Insert UUID field at specified position
 * @param lines Lines array
 * @param afterLineIndex Position to insert after
 * @param headerLevel Header level
 * @param uuid UUID value
 */
function insertUuidAtLine(lines: string[], afterLineIndex: number, headerLevel: number, uuid: string): void {
    const headerPrefix = '#'.repeat(headerLevel);
    const uuidLines = [
        '',
        `${headerPrefix} UUID`,
        '',
        uuid
    ];

    lines.splice(afterLineIndex + 1, 0, ...uuidLines);
}

/**
 * Get standard field name from localized aliases or English names
 */
function getStandardFieldName(fieldName: string): string {
    const normalizedField = fieldName.toLowerCase().trim();

    // Return immediately if it's an English original name
    if (Object.keys(FIELD_ALIASES).includes(normalizedField)) {
        return normalizedField;
    }

    // Look up corresponding English name for Chinese aliases
    for (const [english, chinese] of Object.entries(FIELD_ALIASES)) {
        if (chinese === fieldName.trim()) {
            return english;
        }
    }

    // Fallback to lowercase original name
    return normalizedField;
}

/**
 * Validate if a role's UUID is valid
 * @param role Role object
 * @returns Whether the UUID is valid
 */
export function validateRoleUUID(role: Role): boolean {
    if (!role.uuid) {
        return false;
    }

    // For .txt files, validate against expected name hash
    if (role.sourcePath?.endsWith('.txt')) {
        const expectedHash = generateRoleNameHash(role.name);
        return role.uuid === expectedHash;
    }

    // Validate UUID format for other files
    return isValidUUID(role.uuid);
}

/**
 * Fix invalid role UUIDs
 * @param roles Roles array
 * @param updateFiles Whether to update source files
 */
export async function fixInvalidRoleUUIDs(roles: Role[], updateFiles: boolean = true): Promise<void> {
    const rolesToFix: Role[] = [];

    for (const role of roles) {
        if (role.uuid && !validateRoleUUID(role)) {
            // Regenerate UUID
            if (role.sourcePath?.endsWith('.txt')) {
                role.uuid = generateRoleNameHash(role.name);
            } else {
                role.uuid = generateUUIDv7();
            }
            rolesToFix.push(role);
        }
    }

    if (rolesToFix.length > 0) {
        console.log(`[RoleUuidManager] Fixed ${rolesToFix.length} invalid UUIDs`);

        if (updateFiles) {
            // Group by file and update
            const fileUpdates = new Map<string, Role[]>();
            for (const role of rolesToFix) {
                if (role.sourcePath) {
                    if (!fileUpdates.has(role.sourcePath)) {
                        fileUpdates.set(role.sourcePath, []);
                    }
                    fileUpdates.get(role.sourcePath)!.push(role);
                }
            }

            for (const [filePath, rolesInFile] of fileUpdates) {
                try {
                    await updateRoleFile(filePath, rolesInFile);
                } catch (error) {
                    console.error(`[RoleUuidManager] Failed to fix file: ${filePath}`, error);
                }
            }
        }
    }
}
