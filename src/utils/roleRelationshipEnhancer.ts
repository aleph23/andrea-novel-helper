/**
 * Role Relationship Enhancer
 * Used to add relationship properties to roles, converting relationship data to custom key-value pairs
 */

import { Role } from '../extension';
import { RelationshipQueryService } from './relationshipQueryService';
import { globalRelationshipManager } from './globalRelationshipManager';
import { RoleRelationship } from '../types/relationshipTypes';

/**
 * Relationship property configuration
 */
export interface RelationshipPropertyConfig {
    /** Prefix for relationship keys, defaults to "Relationship" */
    keyPrefix?: string;
    /** Whether to include the relationship type, defaults to true */
    includeType?: boolean;
    /** Whether to include the literal value of the relationship, defaults to true */
    includeLiteralValue?: boolean;
    /** Separator for key and value, defaults to ":" */
    valueSeparator?: string;
    /** Connector for multiple relationships, defaults to "+" */
    relationshipConnector?: string;
}

/**
 * Role relationship mapping entry
 */
interface RoleRelationshipMapping {
    /** Role UUID */
    roleUuid: string;
    /** Role name */
    roleName: string;
    /** Relationships grouped by relationship type */
    relationshipsByType: Map<string, RoleRelationship[]>;
    /** All relationships */
    allRelationships: RoleRelationship[];
}

/**
 * Default configuration
 */
const DEFAULT_CONFIG: Required<RelationshipPropertyConfig> = {
    keyPrefix: 'Relationship',
    includeType: true,
    includeLiteralValue: true,
    valueSeparator: ':',
    relationshipConnector: '+'
};

/**
 * Build mapping table from role UUID to its relationships
 * @returns Role relationship mapping table
 */
function buildRoleRelationshipMapping(): Map<string, RoleRelationshipMapping> {
    console.log('Building role relationship mapping table...');
    const startTime = Date.now();

    const mappingTable = new Map<string, RoleRelationshipMapping>();

    // Get all relationships
    const allRelationships = globalRelationshipManager.getAllRelationships();
    console.log(`Total relationships: ${allRelationships.length}`);

    // Traverse all relationships to build the table
    for (const relationship of allRelationships) {
        const sourceUuid = relationship.metadata?.sourceRoleUuid;
        const targetUuid = relationship.metadata?.targetRoleUuid;

        // Handle source role
        if (sourceUuid) {
            if (!mappingTable.has(sourceUuid)) {
                const roleName = globalRelationshipManager.getRoleNameByUuid(sourceUuid);
                if (roleName) {
                    mappingTable.set(sourceUuid, {
                        roleUuid: sourceUuid,
                        roleName,
                        relationshipsByType: new Map(),
                        allRelationships: []
                    });
                }
            }

            const sourceMapping = mappingTable.get(sourceUuid);
            if (sourceMapping) {
                sourceMapping.allRelationships.push(relationship);

                if (!sourceMapping.relationshipsByType.has(relationship.type)) {
                    sourceMapping.relationshipsByType.set(relationship.type, []);
                }
                sourceMapping.relationshipsByType.get(relationship.type)!.push(relationship);
            }
        }

        // Handle target role
        if (targetUuid) {
            if (!mappingTable.has(targetUuid)) {
                const roleName = globalRelationshipManager.getRoleNameByUuid(targetUuid);
                if (roleName) {
                    mappingTable.set(targetUuid, {
                        roleUuid: targetUuid,
                        roleName,
                        relationshipsByType: new Map(),
                        allRelationships: []
                    });
                }
            }

            const targetMapping = mappingTable.get(targetUuid);
            if (targetMapping) {
                targetMapping.allRelationships.push(relationship);

                if (!targetMapping.relationshipsByType.has(relationship.type)) {
                    targetMapping.relationshipsByType.set(relationship.type, []);
                }
                targetMapping.relationshipsByType.get(relationship.type)!.push(relationship);
            }
        }
    }

    const endTime = Date.now();
    console.log(`Relationship mapping table built: ${mappingTable.size} roles, took ${endTime - startTime}ms`);

    return mappingTable;
}

/**
 * Generate relationship properties for a single role using pre-built mapping table
 * @param role Role object
 * @param roleMapping Role relationship mapping
 * @param config Configuration options
 * @returns Generated relationship property key-value pairs
 */
function generateRelationshipPropertiesFromMapping(
    role: Role,
    roleMapping: RoleRelationshipMapping | undefined,
    config: RelationshipPropertyConfig = {}
): Record<string, string> {
    const finalConfig = { ...DEFAULT_CONFIG, ...config };
    const relationshipProperties: Record<string, string> = {};

    // Return empty if no mapping exists
    if (!roleMapping || roleMapping.allRelationships.length === 0) {
        return relationshipProperties;
    }

    // Generate independent property keys for each relationship
    let relationshipIndex = 1; // Auto-increment numeric ID

    for (const rel of roleMapping.allRelationships) {
        // Determine name of the other role in the relationship
        let targetRoleName: string;

        if (rel.metadata?.sourceRoleUuid === role.uuid) {
            // Current role is source, the other is target
            targetRoleName = rel.targetRole;
        } else {
            // Current role is target, the other is source
            targetRoleName = rel.sourceRole;
        }

        // Build relationship value string
        let relationshipValue = `With: ${targetRoleName}`;

        if (finalConfig.includeLiteralValue && rel.literalValue) {
            relationshipValue += ` ${finalConfig.relationshipConnector} ${rel.literalValue}`;
        }

        // Build property key: Prefix-index (type)
        let propertyKey = `${finalConfig.keyPrefix}-${relationshipIndex} (${rel.type})`;

        relationshipProperties[propertyKey] = relationshipValue;
        relationshipIndex++;
    }

    return relationshipProperties;
}

/**
 * Generate relationship properties for a single role (legacy compatible function)
 * @param role Role object
 * @param config Configuration options
 * @returns Generated relationship property key-value pairs
 * @deprecated Use enhanceAllRolesWithRelationships for better performance
 */
export function generateRelationshipProperties(
    role: Role,
    config: RelationshipPropertyConfig = {}
): Record<string, string> {
    const finalConfig = { ...DEFAULT_CONFIG, ...config };
    const relationshipProperties: Record<string, string> = {};

    // Cannot query without UUID
    if (!role.uuid) {
        console.log(`Role ${role.name} has no UUID, skipping relationship property generation`);
        return relationshipProperties;
    }

    // Query all relationships for the role
    const queryResult = RelationshipQueryService.queryByRoleUuid(role.uuid);

    if (queryResult.allRelationships.length === 0) {
        console.log(`Role ${role.name} has no relationship data`);
        return relationshipProperties;
    }

    // Group by relationship type
    const relationshipsByType = new Map<string, RoleRelationship[]>();

    for (const relationship of queryResult.allRelationships) {
        const type = relationship.type;
        if (!relationshipsByType.has(type)) {
            relationshipsByType.set(type, []);
        }
        relationshipsByType.get(type)!.push(relationship);
    }

    // Generate property keys for each relationship type
    for (const [relationshipType, relationships] of relationshipsByType) {
        // Build array of relationship values
        const relationshipValues: string[] = [];

        for (const rel of relationships) {
            // Determine name of the other role
            let targetRoleName: string;

            if (rel.metadata?.sourceRoleUuid === role.uuid) {
                targetRoleName = rel.targetRole;
            } else {
                targetRoleName = rel.sourceRole;
            }

            // Build relationship value string
            let relationshipValue = `Target Role (${targetRoleName})`;

            if (finalConfig.includeLiteralValue && rel.literalValue) {
                relationshipValue += ` ${finalConfig.relationshipConnector} ${rel.literalValue}`;
            }

            relationshipValues.push(relationshipValue);
        }

        // Build property key
        let propertyKey = finalConfig.keyPrefix;

        if (finalConfig.includeType) {
            propertyKey += ` (${relationshipType}) ${finalConfig.valueSeparator} `;
        } else {
            propertyKey += ` ${finalConfig.valueSeparator} `;
        }

        // Join relationship values
        const combinedValue = relationshipValues.join(` ${finalConfig.relationshipConnector}`);
        propertyKey += combinedValue + ')';

        relationshipProperties[propertyKey] = combinedValue;
    }

    return relationshipProperties;
}

/**
 * Add relationship properties to all roles (optimized version)
 * @param roles Roles array
 * @param config Configuration options
 * @returns Enhancement results status
 */
export function enhanceAllRolesWithRelationships(
    roles: Role[],
    config: RelationshipPropertyConfig = {}
): {
    totalRoles: number;
    enhancedRoles: number;
    totalRelationshipProperties: number
} {
    console.log('Enhancing all roles with relationship properties (optimized version)...');
    const startTime = Date.now();

    // 1. Pre-build relationship mapping
    const relationshipMapping = buildRoleRelationshipMapping();

    // 2. Batch process roles
    let enhancedRoles = 0;
    let totalRelationshipProperties = 0;

    for (const role of roles) {
        if (!role.uuid) {
            continue;
        }

        // Retrieve relationship data from mapping table
        const roleMapping = relationshipMapping.get(role.uuid);
        const relationshipProperties = generateRelationshipPropertiesFromMapping(role, roleMapping, config);

        if (Object.keys(relationshipProperties).length > 0) {
            // Assign relationship properties to role object
            Object.assign(role, relationshipProperties);
            enhancedRoles++;
            totalRelationshipProperties += Object.keys(relationshipProperties).length;

            console.log(`Added ${Object.keys(relationshipProperties).length} relationship properties to role ${role.name}`);

            // Debug: show added properties
            for (const [key, value] of Object.entries(relationshipProperties)) {
                console.log(`  - ${key}: ${value}`);
            }
        }
    }

    const endTime = Date.now();
    const result = {
        totalRoles: roles.length,
        enhancedRoles,
        totalRelationshipProperties
    };

    console.log(`Relationship enhancement complete: ${result.totalRoles} total roles, ${result.enhancedRoles} enhanced, ${result.totalRelationshipProperties} total properties, took ${endTime - startTime}ms`);

    return result;
}

/**
 * Clear relationship properties from roles
 * @param roles Roles array
 * @param keyPrefix Prefix of property keys to clear, defaults to "Relationship"
 */
export function clearRelationshipProperties(roles: Role[], keyPrefix: string = 'Relationship'): void {
    console.log(`Clearing role relationship properties with prefix: ${keyPrefix}`);

    let clearedCount = 0;

    for (const role of roles) {
        const keysToDelete = Object.keys(role).filter(key => key.startsWith(keyPrefix));

        for (const key of keysToDelete) {
            delete (role as any)[key];
            clearedCount++;
        }
    }

    console.log(`Cleared ${clearedCount} relationship properties`);
}
