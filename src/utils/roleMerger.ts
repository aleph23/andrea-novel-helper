/**
 * Role Merger
 * Responsible for merging role data with the same UUID
 */

import { Role } from '../extension';
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Record of priority components
 */
export interface PriorityBreakdown {
    total: number;  // Total priority
    source: {
        fileDefined?: number;  // Priority defined in the file
        location?: number;     // Location-based priority
        fileName?: number;     // Filename-based priority
        fileType?: number;     // File extension-based priority
        default?: number;      // Default priority
    };
}

/**
 * Role Priority Configuration
 */
export interface RolePriorityConfig {
    // Base strategy
    strategy: 'loadOrder' | 'custom';  // Based on load order or custom priority

    // Custom priority components (each can be enabled/disabled independently)
    enableFileNamePriority?: boolean;  // Enable filename-based priority
    enableFileTypePriority?: boolean;  // Enable file type-based priority
    enableLocationPriority?: boolean;  // Enable location-based priority (external vs internal)

    // Filename priority configuration
    fileNamePriority?: {
        prefixes?: { [prefix: string]: number };  // Prefixes and their corresponding priority values
        naturalSort?: boolean;  // Use natural sort order (file1 < file2)
    };

    // File type priority configuration
    fileTypePriority?: { [ext: string]: number };

    // Location priority configuration
    locationPriority?: {
        external?: number;  // Priority for external files (directories containing __init__.ojson5)
        internal?: number;  // Priority for internal files
    };

    // Default priority
    defaultPriority?: number;
}

/**
 * Default file type priorities
 */
export const DEFAULT_FILE_TYPE_PRIORITY: { [key: string]: number } = {
    '.md': 1,        // Markdown files default to lowest priority
    '.json5': 2,     // JSON5 files have medium priority
    '.ojson5': 3,    // OJSON5 files have high priority
    '.txt': 0        // TXT files have lowest priority
};

/**
 * Default filename prefix priorities
 */
export const DEFAULT_PREFIX_PRIORITY: { [key: string]: number } = {
    '__': 1000,      // Double underscore prefix
    '!!': 2000,      // Double exclamation prefix
    '!!!': 3000,     // Triple exclamation prefix
    'override_': 1500, // Override prefix
    'config_': 500,   // Config prefix
};

/**
 * Smart Role Adder
 * Automatically handles merging when adding roles
 */
export class SmartRoleAdder {
    private roles: Role[];
    private uuidMap = new Map<string, Role>();
    private nameMap = new Map<string, Role>();
    private priorityConfig: RolePriorityConfig;

    constructor(rolesArray: Role[], priorityConfig?: Partial<RolePriorityConfig>) {
        this.roles = rolesArray;
        // Fetch configuration
        const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
        const configFromSettings = cfg.get<object>('rolePriority') || {};

        // Default configuration
        this.priorityConfig = {
            strategy: 'loadOrder',
            enableFileNamePriority: false,
            enableFileTypePriority: false,
            enableLocationPriority: false,
            fileNamePriority: {
                prefixes: DEFAULT_PREFIX_PRIORITY,
                naturalSort: true
            },
            fileTypePriority: DEFAULT_FILE_TYPE_PRIORITY,
            locationPriority: {
                external: 100,
                internal: 0
            },
            defaultPriority: 0,
            ...priorityConfig,
            ...configFromSettings
        };
        // Build mapping tables during initialization
        this.rebuildMaps();
    }

    /**
     * Determine if it's an external file (directory containing __init__.ojson5)
     */
    private isExternalFile(filePath: string): boolean {
        // Check if the file is in an external role directory
        // determined by the presence of a nearby __init__.ojson5 file
        const dir = path.dirname(filePath);
        const initFile = path.join(dir, '__init__.ojson5');
        try {
            if (fs.existsSync(initFile)) {
                return true;
            }
        } catch {
            // Ignore errors
        }
        return false;
    }

    /**
     * Natural sort comparison
     * Handles numbers in filenames correctly (file1.txt < file2.txt < file10.txt)
     */
    private naturalCompare(a: string, b: string): number {
        const regex = /(\d+)|(\D+)/g;
        const aParts = a.match(regex) || [];
        const bParts = b.match(regex) || [];

        const len = Math.min(aParts.length, bParts.length);

        for (let i = 0; i < len; i++) {
            const aPart = aParts[i];
            const bPart = bParts[i];

            if (aPart !== bPart) {
                const aIsNum = /^\d+$/.test(aPart);
                const bIsNum = /^\d+$/.test(bPart);

                if (aIsNum && bIsNum) {
                    return parseInt(aPart) - parseInt(bPart);
                } else if (aIsNum) {
                    return -1;
                } else if (bIsNum) {
                    return 1;
                } else {
                    return aPart.localeCompare(bPart);
                }
            }
        }

        return aParts.length - bParts.length;
    }

    /**
     * Calculate role priority (returns detailed breakdown)
     */
    private calculateRolePriority(role: Role): PriorityBreakdown {
        const breakdown: PriorityBreakdown = {
            total: 0,
            source: {}
        };

        if (!role.sourcePath || this.priorityConfig.strategy === 'loadOrder') {
            // Load order strategy uses pre-set priority
            const fileDefinedPriority = (role as any)._priority || role.priority || 0;
            breakdown.total = fileDefinedPriority;
            breakdown.source.fileDefined = fileDefinedPriority;
            return breakdown;
        }

        const fileName = path.basename(role.sourcePath);
        const ext = path.extname(role.sourcePath).toLowerCase();
        const isExternal = this.isExternalFile(role.sourcePath);

        // 1. Priority defined within the file (highest precedence)
        const fileDefinedPriority = (role as any)._priority || 0;
        if (fileDefinedPriority !== 0) {
            breakdown.source.fileDefined = fileDefinedPriority;
            breakdown.total += fileDefinedPriority;
        }

        // 2. Location-based priority (external vs internal)
        if (this.priorityConfig.enableLocationPriority) {
            const locationBonus = isExternal
                ? (this.priorityConfig.locationPriority?.external || 0)
                : (this.priorityConfig.locationPriority?.internal || 0);
            if (locationBonus !== 0) {
                breakdown.source.location = locationBonus;
                breakdown.total += locationBonus;
            }
        }

        // 3. Filename-based priority
        if (this.priorityConfig.enableFileNamePriority) {
            let fileNameBonus = 0;

            // Prefix priority
            const prefixes = this.priorityConfig.fileNamePriority?.prefixes || {};
            for (const [prefix, value] of Object.entries(prefixes)) {
                if (fileName.startsWith(prefix)) {
                    fileNameBonus = value;
                    break;
                }
            }

            // Natural sort (alphabetical order)
            if (fileNameBonus === 0 && this.priorityConfig.fileNamePriority?.naturalSort) {
                // Placeholder: needs a baseline for comparison
            }

            if (fileNameBonus !== 0) {
                breakdown.source.fileName = fileNameBonus;
                breakdown.total += fileNameBonus;
            }
        }

        // 4. File extension-based priority
        if (this.priorityConfig.enableFileTypePriority) {
            const typePriority = this.priorityConfig.fileTypePriority?.[ext] || 0;
            if (typePriority !== 0) {
                breakdown.source.fileType = typePriority;
                breakdown.total += typePriority;
            }
        }

        // 5. Default priority
        const defaultPriority = this.priorityConfig.defaultPriority || 0;
        if (defaultPriority !== 0) {
            breakdown.source.default = defaultPriority;
            breakdown.total += defaultPriority;
        }

        return breakdown;
    }

    /**
     * Update priority configuration
     */
    updatePriorityConfig(config: Partial<RolePriorityConfig>) {
        this.priorityConfig = { ...this.priorityConfig, ...config };
    }

    /**
     * Rebuild mapping tables
     */
    private rebuildMaps() {
        this.uuidMap.clear();
        this.nameMap.clear();

        for (const role of this.roles) {
            if (role.uuid) {
                this.uuidMap.set(role.uuid, role);
            }
            this.nameMap.set(role.name, role);
        }
    }

    /**
     * Smartly add a role, merging if a duplicate UUID is found
     * @param newRole The role to add
     */
    addRole(newRole: Role) {
        // If it has a UUID, check for existing matches
        if (newRole.uuid) {
            const existingRole = this.uuidMap.get(newRole.uuid);
            if (existingRole) {
                // Determine base and merge roles based on priority strategy
                let baseRole = existingRole;
                let mergeRole = newRole;

                if (this.priorityConfig.strategy === 'custom') {
                    // Calculate priorities
                    const existingBreakdown = this.calculateRolePriority(existingRole);
                    const newBreakdown = this.calculateRolePriority(newRole);

                    console.log(`[SmartRoleAdder] Priority Comparison: ${existingRole.name}(${existingBreakdown.total}) vs ${newRole.name}(${newBreakdown.total})`);
                    console.log(`[SmartRoleAdder] ${existingRole.name} Breakdown:`, existingBreakdown.source);
                    console.log(`[SmartRoleAdder] ${newRole.name} Breakdown:`, newBreakdown.source);

                    // Swap if the new role has higher priority
                    if (newBreakdown.total > existingBreakdown.total) {
                        baseRole = newRole;
                        mergeRole = existingRole;
                    }
                }

                // Merge roles
                const merged = mergeRoles(baseRole, mergeRole);

                // Update priority info after merge (using base role priority)
                if (this.priorityConfig.strategy === 'custom') {
                    const baseBreakdown = this.calculateRolePriority(baseRole);
                    (merged as any)._computedPriority = baseBreakdown.total;
                    (merged as any)._priorityBreakdown = baseBreakdown;
                }

                // Update mapped role objects
                if (baseRole.uuid) {
                    this.uuidMap.set(baseRole.uuid, merged);
                }
                if (merged.name) {
                    this.nameMap.set(merged.name, merged);
                }

                // Update role object in the original array
                const index = this.roles.indexOf(existingRole);
                if (index !== -1) {
                    this.roles[index] = merged;
                }

                console.log(`[SmartRoleAdder] Merged Roles: ${baseRole.name} + ${mergeRole.name} = ${merged.name} (UUID: ${baseRole.uuid})`);
                if ((merged as any)._priorityBreakdown) {
                    console.log(`[SmartRoleAdder] Merged Priority Breakdown:`, (merged as any)._priorityBreakdown.source);
                }
                return;
            }
        }

        // No UUID conflict, add directly
        // Calculate and save priority info
        const priorityBreakdown = this.calculateRolePriority(newRole);
        (newRole as any)._computedPriority = priorityBreakdown.total;
        (newRole as any)._priorityBreakdown = priorityBreakdown;

        this.roles.push(newRole);
        if (newRole.uuid) {
            this.uuidMap.set(newRole.uuid, newRole);
        }
        this.nameMap.set(newRole.name, newRole);

        console.log(`[SmartRoleAdder] Added Role: ${newRole.name} (UUID: ${newRole.uuid}, Priority: ${priorityBreakdown.total})`);
        console.log(`[SmartRoleAdder] Priority Breakdown:`, priorityBreakdown.source);
    }

    /**
     * Retrieve role by UUID
     */
    getRoleByUuid(uuid: string): Role | undefined {
        return this.uuidMap.get(uuid);
    }

    /**
     * Retrieve role by name
     */
    getRoleByName(name: string): Role | undefined {
        return this.nameMap.get(name);
    }

    /**
     * Retrieve all UUID mappings
     */
    getAllUuidMappings(): Map<string, Role> {
        return new Map(this.uuidMap);
    }

    /**
     * Remove all roles belonging to a specific file and rebuild maps
     * @param filePath File path
     */
    removeRolesByFile(filePath: string): void {
        const removed = new Set<Role>();
        // Remove from array
        for (let i = this.roles.length - 1; i >= 0; i--) {
            if (this.roles[i].sourcePath === filePath) {
                const role = this.roles[i];
                removed.add(role);
                this.roles.splice(i, 1);
            }
        }
        // Rebuild maps (to remove deleted roles)
        if (removed.size > 0) {
            this.rebuildMaps();
            console.log(`[SmartRoleAdder] Removed ${removed.size} roles from ${filePath}`);
        }
    }
}

/**
 * Merge two role objects
 * @param baseRole Base role object (properties prioritized)
 * @param mergeRole Role object to merge in
 * @returns Combined role object
 */
export function mergeRoles(baseRole: Role, mergeRole: Role): Role {
    // Create new object to avoid mutating originals
    const merged: Role = { ...baseRole };

    // Merging Strategy:
    // 1. Core attributes like UUID and Type from baseRole are preserved
    // 2. If names differ, add the secondary name to aliases
    // 3. Combine non-empty attributes, favoring baseRole
    // 4. Special handling for arrays and nested objects

    // Handle name: if different, add mergeRole name to aliases
    const allNames = new Set<string>();
    allNames.add(baseRole.name);
    if (mergeRole.name && mergeRole.name !== baseRole.name) {
        allNames.add(mergeRole.name);
    }

    // Combine descriptions
    if (mergeRole.description && !baseRole.description) {
        merged.description = mergeRole.description;
    }

    // Combine colors (favoring baseRole)
    if (mergeRole.color && !baseRole.color) {
        merged.color = mergeRole.color;
    }

    // Combine affiliation info
    if (mergeRole.affiliation && !baseRole.affiliation) {
        merged.affiliation = mergeRole.affiliation;
    }

    // Combine aliases: includes existing aliases and any differing name
    const baseAliases = baseRole.aliases || [];
    const mergeAliases = mergeRole.aliases || [];
    const allAliases = new Set<string>(baseAliases);

    // Add mergeRole's aliases
    for (const alias of mergeAliases) {
        allAliases.add(alias);
    }

    // Remove aliases that already exist in the name set
    for (const alias of allAliases) {
        if (allNames.has(alias)) {
            allAliases.delete(alias);
        }
    }

    // Finalize aliases
    merged.aliases = Array.from(allAliases);

    // Combine fix candidates (deduplicated array merge)
    if (mergeRole.fixes && mergeRole.fixes.length > 0) {
        const baseFixes = baseRole.fixes || [];
        merged.fixes = [...new Set([...baseFixes, ...mergeRole.fixes])];
    }

    // Combine priority values (choosing smaller value, indicating higher priority)
    if (mergeRole.priority !== undefined && baseRole.priority !== undefined) {
        merged.priority = Math.min(baseRole.priority, mergeRole.priority);
    } else if (mergeRole.priority !== undefined) {
        merged.priority = mergeRole.priority;
    }

    // Combine tokenization filter settings
    if (mergeRole.wordSegmentFilter !== undefined && baseRole.wordSegmentFilter === undefined) {
        merged.wordSegmentFilter = mergeRole.wordSegmentFilter;
    }

    // Deep merge for style field
    try {
        const baseStyle = (baseRole.style && typeof baseRole.style === 'object') ? baseRole.style : {};
        const mergeStyle = (mergeRole.style && typeof mergeRole.style === 'object') ? mergeRole.style : {};
        const mergedStyle: any = { ...baseStyle };

        // Combine style properties (favoring baseRole)
        for (const key of Object.keys(mergeStyle)) {
            if (mergedStyle[key] === undefined) {
                mergedStyle[key] = mergeStyle[key];
            }
        }
        // Apply style only if content exists
        if (Object.keys(mergedStyle).length > 0) {
            merged.style = mergedStyle;
        }
    } catch (error) {
        console.error('[mergeRoles] Style field merge failed:', error, 'baseRole:', baseRole.name, 'mergeRole:', mergeRole.name);
        // Fallback: retain baseRole style if possible
        if (baseRole.style) {
            merged.style = baseRole.style;
        } else if (mergeRole.style) {
            merged.style = mergeRole.style;
        }
    }

    // Combine regex info (for regex-based roles)
    if (mergeRole.regex && !baseRole.regex) {
        merged.regex = mergeRole.regex;
    }
    if (mergeRole.regexFlags && !baseRole.regexFlags) {
        merged.regexFlags = mergeRole.regexFlags;
    }

    // Combine computed priorities (favoring baseRole)
    const baseComputedPriority = (baseRole as any)._computedPriority;
    const mergeComputedPriority = (mergeRole as any)._computedPriority;
    if (baseComputedPriority !== undefined && mergeComputedPriority !== undefined) {
        // Retain highest priority among merged roles
        (merged as any)._computedPriority = Math.max(baseComputedPriority, mergeComputedPriority);
    } else if (baseComputedPriority !== undefined) {
        (merged as any)._computedPriority = baseComputedPriority;
    }

    // Combine internal file priorities (choosing highest)
    const baseFilePriority = (baseRole as any)._priority;
    const mergeFilePriority = (mergeRole as any)._priority;
    if (baseFilePriority !== undefined && mergeFilePriority !== undefined) {
        (merged as any)._priority = Math.max(baseFilePriority, mergeFilePriority);
    } else if (baseFilePriority !== undefined) {
        (merged as any)._priority = baseFilePriority;
    } else if (mergeFilePriority !== undefined) {
        (merged as any)._priority = mergeFilePriority;
    }

    // Combine priority breakdowns (merging sources)
    const baseBreakdown = (baseRole as any)._priorityBreakdown;
    const mergeBreakdown = (mergeRole as any)._priorityBreakdown;
    if (baseBreakdown || mergeBreakdown) {
        const combinedBreakdown: PriorityBreakdown = {
            total: (merged as any)._computedPriority || 0,
            source: {}
        };

        // Combine each source component
        const sources = ['fileDefined', 'location', 'fileName', 'fileType', 'default'] as const;
        for (const source of sources) {
            const baseValue = baseBreakdown?.source?.[source];
            const mergeValue = mergeBreakdown?.source?.[source];
            if (baseValue !== undefined || mergeValue !== undefined) {
                combinedBreakdown.source[source] = Math.max(
                    baseValue || 0,
                    mergeValue || 0
                );
            }
        }

        (merged as any)._priorityBreakdown = combinedBreakdown;
    }

    // Combine any other custom attributes
    for (const key in mergeRole) {
        if (key === 'name' || key === 'uuid' || key === 'type' ||
            key === 'description' || key === 'color' || key === 'affiliation' ||
            key === 'aliases' || key === 'fixes' || key === 'priority' ||
            key === 'wordSegmentFilter' || key === 'regex' || key === 'regexFlags' ||
            key === 'style') {
            continue; // Already processed
        }

        // Copy property if missing in baseRole but present in mergeRole
        if (baseRole[key as keyof Role] === undefined && mergeRole[key as keyof Role] !== undefined) {
            (merged as any)[key] = mergeRole[key as keyof Role];
        }
    }

    return merged;
}

/**
 * Merge role array based on UUID
 * @param roles Roles array
 * @returns Deduplicated role array (single role per UUID)
 */
export function mergeRolesByUUID(roles: Role[]): Role[] {
    // Create UUID-to-Role mapping
    const uuidMap = new Map<string, Role>();

    for (const role of roles) {
        if (!role.uuid) {
            // Add roles without UUID directly
            uuidMap.set(role.name, role);
            continue;
        }

        const existing = uuidMap.get(role.uuid);
        if (existing) {
            // Merge roles
            const merged = mergeRoles(existing, role);
            uuidMap.set(role.uuid, merged);
        } else {
            // First time encountering this UUID
            uuidMap.set(role.uuid, role);
        }
    }

    // Convert back to array
    return Array.from(uuidMap.values());
}
