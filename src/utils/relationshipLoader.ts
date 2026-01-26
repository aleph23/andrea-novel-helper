/**
 * Relationship Table Loader
 * Used for loading and managing role relationship data
 */

import { globalRelationshipManager } from './globalRelationshipManager';
import { NodeRoleParser } from '../utils/nodeRoleParser';
import { roles } from '../activate';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

/**
 * Check if the file is a relationship table file
 * @param fileName Filename
 * @returns Whether it is a relationship table file
 */
function isRelationshipFile(fileName: string): boolean {
    const lowerName = fileName.toLowerCase();

    // .rjson5 files are always relationship files
    if (lowerName.endsWith('.rjson5')) {
        return true;
    }

    // .ojson5 files are always role files, not relationship files
    if (lowerName.endsWith('.ojson5')) {
        return false;
    }

    // Supported relationship table file extensions
    const validExtensions = ['.json5'];
    const hasValidExtension = validExtensions.some(ext => lowerName.endsWith(ext));

    if (!hasValidExtension) {
        return false;
    }

    // Relationship keywords (English)
    const relationshipKeywords = [
        'relationship', 'relation', 'connections', 'links'
    ];

    // Relationship keywords (Chinese)
    const zhKeywords = [
        '关系', '关联', '连接', '联系'
    ];

    // Match any English keyword
    if (relationshipKeywords.some(k => lowerName.includes(k))) {
        return true;
    }

    // Match any Chinese keyword
    if (zhKeywords.some(k => fileName.includes(k))) {
        return true;
    }

    return false;
}

/**
 * Load a single relationship table file
 * @param filePath Absolute path of the file
 * @param packagePath Package path (relative to novel-helper)
 * @param fileName Filename
 */
async function loadRelationshipFile(filePath: string, packagePath: string, fileName: string): Promise<void> {
    console.log(`loadRelationshipFile: Loading relationship file ${filePath}`);

    try {
        if (!fs.existsSync(filePath)) {
            console.warn(`loadRelationshipFile: File does not exist ${filePath}`);
            return;
        }

        const parser = new NodeRoleParser();
        const relationships = await parser.parseFromFile(filePath);

        if (relationships.length > 0) {
            console.log(`loadRelationshipFile: Parsed ${relationships.length} relationships from ${filePath}`);

            // Build mapping from role UUID to name
            const roleUuidToNameMap: Record<string, string> = {};
            for (const role of roles) {
                if (role.uuid) {
                    roleUuidToNameMap[role.uuid] = role.name;
                }
            }

            // Set role mapping in global manager
            globalRelationshipManager.setRoleMappings(roleUuidToNameMap);

            // Relationships have been automatically added to global manager by parser.parseFromFile
            console.log(`loadRelationshipFile: Relationships added to global manager`);
        } else {
            console.log(`loadRelationshipFile: No valid relationships found in ${filePath}`);
        }

    } catch (error) {
        console.error(`loadRelationshipFile: Failed to load relationship file ${filePath}: ${error}`);
        vscode.window.showErrorMessage(`Failed to load relationship file: ${fileName} - ${error}`);
    }
}

/**
 * Scan directory for relationship table files
 * @param currentDir Absolute path of the currently scanned directory
 * @param relativePath Path relative to novel-helper
 */
async function scanRelationshipFiles(currentDir: string, relativePath: string): Promise<void> {
    try {
        if (!fs.existsSync(currentDir)) {
            return;
        }

        const entries = fs.readdirSync(currentDir, { withFileTypes: true });

        for (const entry of entries) {
            const fullPath = path.join(currentDir, entry.name);
            const newRelativePath = path.join(relativePath, entry.name);

            if (entry.isDirectory()) {
                // Recursively scan subdirectories
                await scanRelationshipFiles(fullPath, newRelativePath);
            } else if (entry.isFile() && isRelationshipFile(entry.name)) {
                // Load relationship table file
                await loadRelationshipFile(fullPath, relativePath, entry.name);
            }
        }
    } catch (error) {
        console.error(`scanRelationshipFiles: Failed to scan directory ${currentDir}: ${error}`);
    }
}

/**
 * Build mapping from role UUID to name
 */
function buildRoleUuidMapping(): void {
    const roleUuidToNameMap: Record<string, string> = {};
    for (const role of roles) {
        if (role.uuid) {
            roleUuidToNameMap[role.uuid] = role.name;
        }
    }
    globalRelationshipManager.setRoleMappings(roleUuidToNameMap);
}

/**
 * Load all relationship tables
 * @param novelHelperRoot Root path of novel-helper
 */
export async function loadRelationships(novelHelperRoot: string): Promise<void> {
    console.log(`loadRelationships: Starting relationship table load, root directory: ${novelHelperRoot}`);

    // Clear existing relationship data
    globalRelationshipManager.clear();

    if (!fs.existsSync(novelHelperRoot)) {
        console.warn(`loadRelationships: novel-helper directory does not exist: ${novelHelperRoot}`);
        return;
    }

    const startTime = Date.now();

    try {
        // Build mapping from role UUID to name
        buildRoleUuidMapping();

        await scanRelationshipFiles(novelHelperRoot, '');

        const totalRelationships = globalRelationshipManager.getAllRelationships().length;
        const totalRoles = globalRelationshipManager.getAllRoles().size;
        const loadTime = Date.now() - startTime;

        console.log(`loadRelationships: Load complete. ${totalRelationships} relationships, involving ${totalRoles} roles, took ${loadTime}ms`);

        // Show load result message in status bar
        if (totalRelationships > 0) {
            vscode.window.setStatusBarMessage(
                `$(link) Relationship tables loaded: ${totalRelationships} relationships`,
                3000
            );
        }

    } catch (error) {
        console.error(`loadRelationships: Failed to load relationship tables: ${error}`);
        vscode.window.showErrorMessage(`Failed to load relationship tables: ${error}`);
    }
}

/**
 * Incrementally update relationship tables
 * @param changedFiles List of changed file paths
 * @param novelHelperRoot Root path of novel-helper
 */
export async function updateRelationships(changedFiles: string[], novelHelperRoot: string): Promise<void> {
    console.log(`updateRelationships: Incrementally updating ${changedFiles.length} relationship files`);

    const relationshipFiles = changedFiles.filter(file => {
        const fileName = path.basename(file);
        return isRelationshipFile(fileName);
    });

    if (relationshipFiles.length === 0) {
        console.log(`updateRelationships: No relationship files to update`);
        return;
    }

    // Rebuild role UUID mapping (roles may have changed)
    buildRoleUuidMapping();

    // Clear old relationship data associated with the changed files
    for (const filePath of relationshipFiles) {
        clearRelationshipsFromFile(filePath);
    }

    for (const filePath of relationshipFiles) {
        const fileName = path.basename(filePath);
        const relativePath = path.relative(novelHelperRoot, path.dirname(filePath));

        try {
            await loadRelationshipFile(filePath, relativePath, fileName);
        } catch (error) {
            console.error(`updateRelationships: Failed to update file ${filePath}: ${error}`);
        }
    }

    console.log(`updateRelationships: Incremental update complete`);

    // Notification is left to the caller to decide when to show to the user.
}

/**
 * Clear relationship data from a specific file
 * @param filePath File path
 */
function clearRelationshipsFromFile(filePath: string): void {
    console.log(`clearRelationshipsFromFile: Clearing relationship data of file ${filePath}`);

    // Get all relationships
    const allRelationships = globalRelationshipManager.getAllRelationships();
    const relationshipsToRemove: string[] = [];

    // Find relationships belonging to this file
    for (const relationship of allRelationships) {
        if (relationship.metadata?.sourceFile === filePath) {
            // Generate relationship ID for deletion
            const relationshipId = generateRelationshipId(relationship);
            relationshipsToRemove.push(relationshipId);
        }
    }

    // Remove these relationships
    for (const relationshipId of relationshipsToRemove) {
        globalRelationshipManager.removeRelationship(relationshipId);
    }

    console.log(`clearRelationshipsFromFile: Cleared ${relationshipsToRemove.length} relationships`);
}

/**
 * Generate a unique relationship ID (consistent with logic in globalRelationshipManager)
 * @param relationship Relationship object
 * @returns Unique relationship ID
 */
function generateRelationshipId(relationship: any): string {
    const key = `${relationship.sourceRole}-${relationship.targetRole}-${relationship.type}-${relationship.literalValue}`;
    return Buffer.from(key).toString('base64').replace(/[+/=]/g, '');
}
