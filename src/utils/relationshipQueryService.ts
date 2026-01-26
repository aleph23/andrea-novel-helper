/**
 * Relationship Query Service
 * Provides convenient interfaces for querying role relationships
 */

import { globalRelationshipManager } from './globalRelationshipManager';
import { RoleRelationship } from '../types/relationshipTypes';
import { roles } from '../activate';

/**
 * Relationship Query Result
 */
export interface RelationshipQueryResult {
    /** UUID of the queried role */
    roleUuid: string;
    /** Name of the queried role */
    roleName?: string;
    /** Relationships where this role is the source */
    asSource: RoleRelationship[];
    /** Relationships where this role is the target */
    asTarget: RoleRelationship[];
    /** All related relationships */
    allRelationships: RoleRelationship[];
    /** Relationship statistics */
    statistics: {
        totalCount: number;
        asSourceCount: number;
        asTargetCount: number;
        relationshipTypes: string[];
    };
}

/**
 * Relationship Query Service Class
 */
export class RelationshipQueryService {

    /**
     * Query all relationships by role UUID
     * @param roleUuid Role UUID
     * @returns Query result
     */
    static queryByRoleUuid(roleUuid: string): RelationshipQueryResult {
        // Get role name
        const roleName = globalRelationshipManager.getRoleNameByUuid(roleUuid);

        // Get various relationships
        const asSource = globalRelationshipManager.getRelationshipsBySourceUuid(roleUuid);
        const asTarget = globalRelationshipManager.getRelationshipsByTargetUuid(roleUuid);
        const allRelationships = globalRelationshipManager.getAllRelationshipsByUuid(roleUuid);

        // Count relationship types
        const relationshipTypes = [...new Set(allRelationships.map(rel => rel.type))];

        return {
            roleUuid,
            roleName,
            asSource,
            asTarget,
            allRelationships,
            statistics: {
                totalCount: allRelationships.length,
                asSourceCount: asSource.length,
                asTargetCount: asTarget.length,
                relationshipTypes
            }
        };
    }

    /**
     * Query all relationships by role name
     * @param roleName Role name
     * @returns Query result, or null if role UUID not found
     */
    static queryByRoleName(roleName: string): RelationshipQueryResult | null {
        // Find role UUID
        const role = roles.find(r => r.name === roleName);
        if (!role || !role.uuid) {
            return null;
        }

        return this.queryByRoleUuid(role.uuid);
    }

    /**
     * Get relationships between two roles
     * @param roleUuid1 UUID of role 1
     * @param roleUuid2 UUID of role 2
     * @returns List of relationships between the two roles
     */
    static getRelationshipsBetweenUuids(roleUuid1: string, roleUuid2: string): RoleRelationship[] {
        const allRelationships = globalRelationshipManager.getAllRelationships();

        return allRelationships.filter(rel => {
            const sourceUuid = rel.metadata?.sourceRoleUuid;
            const targetUuid = rel.metadata?.targetRoleUuid;

            return (sourceUuid === roleUuid1 && targetUuid === roleUuid2) ||
                   (sourceUuid === roleUuid2 && targetUuid === roleUuid1);
        });
    }

    /**
     * Query relationships by type
     * @param relationshipType Relationship type
     * @returns All relationships of the specified type
     */
    static queryByRelationshipType(relationshipType: string): RoleRelationship[] {
        return globalRelationshipManager.getRelationshipsByType(relationshipType);
    }

    /**
     * Get all relationship types
     * @returns List of relationship types
     */
    static getAllRelationshipTypes(): string[] {
        const allRelationships = globalRelationshipManager.getAllRelationships();
        return [...new Set(allRelationships.map(rel => rel.type))];
    }

    /**
     * Get relationship statistics
     * @returns Relationship statistics
     */
    static getRelationshipStatistics(): {
        totalRelationships: number;
        totalRoles: number;
        relationshipsByType: Record<string, number>;
        topRelationshipTypes: Array<{ type: string; count: number }>;
    } {
        const stats = globalRelationshipManager.getStatistics();
        const relationshipsByType: Record<string, number> = {};

        // Convert Map to plain object
        for (const [type, count] of stats.relationshipsByType) {
            relationshipsByType[type] = count;
        }

        // Get top 5 relationship types
        const topRelationshipTypes = Object.entries(relationshipsByType)
            .sort(([, a], [, b]) => b - a)
            .slice(0, 5)
            .map(([type, count]) => ({ type, count }));

        return {
            totalRelationships: stats.totalRelationships,
            totalRoles: stats.totalRoles,
            relationshipsByType,
            topRelationshipTypes
        };
    }

    /**
     * Search relationships (fuzzy match)
     * @param searchTerm Search term
     * @returns List of matching relationships
     */
    static searchRelationships(searchTerm: string): RoleRelationship[] {
        const allRelationships = globalRelationshipManager.getAllRelationships();
        const lowerSearchTerm = searchTerm.toLowerCase();

        return allRelationships.filter(rel => {
            return rel.sourceRole.toLowerCase().includes(lowerSearchTerm) ||
                   rel.targetRole.toLowerCase().includes(lowerSearchTerm) ||
                   rel.type.toLowerCase().includes(lowerSearchTerm) ||
                   rel.literalValue.toLowerCase().includes(lowerSearchTerm);
        });
    }

    /**
     * Validate if role UUID exists
     * @param roleUuid Role UUID
     * @returns Whether it exists
     */
    static isValidRoleUuid(roleUuid: string): boolean {
        return globalRelationshipManager.getRoleNameByUuid(roleUuid) !== undefined;
    }

    /**
     * Get role relationship network (including indirect relationships)
     * @param roleUuid Role UUID
     * @param maxDepth Maximum depth, defaults to 2
     * @returns Relationship network
     */
    static getRelationshipNetwork(roleUuid: string, maxDepth: number = 2): {
        nodes: Array<{ uuid: string; name: string; depth: number }>;
        relationships: RoleRelationship[];
    } {
        const visited = new Set<string>();
        const nodes: Array<{ uuid: string; name: string; depth: number }> = [];
        const relationships: RoleRelationship[] = [];

        const traverse = (currentUuid: string, depth: number) => {
            if (depth > maxDepth || visited.has(currentUuid)) {
                return;
            }

            visited.add(currentUuid);
            const roleName = globalRelationshipManager.getRoleNameByUuid(currentUuid);
            if (roleName) {
                nodes.push({ uuid: currentUuid, name: roleName, depth });
            }

            // Get all relationships of the current role
            const currentRelationships = globalRelationshipManager.getAllRelationshipsByUuid(currentUuid);
            relationships.push(...currentRelationships);

            // Recursively traverse related roles
            for (const rel of currentRelationships) {
                const nextUuid = rel.metadata?.sourceRoleUuid === currentUuid
                    ? rel.metadata?.targetRoleUuid
                    : rel.metadata?.sourceRoleUuid;

                if (nextUuid && !visited.has(nextUuid)) {
                    traverse(nextUuid, depth + 1);
                }
            }
        };

        traverse(roleUuid, 0);

        // De-duplicate relationships
        const uniqueRelationships = relationships.filter((rel, index, arr) =>
            arr.findIndex(r =>
                r.metadata?.sourceRoleUuid === rel.metadata?.sourceRoleUuid &&
                r.metadata?.targetRoleUuid === rel.metadata?.targetRoleUuid &&
                r.type === rel.type
            ) === index
        );

        return {
            nodes,
            relationships: uniqueRelationships
        };
    }
}

// Export convenient query functions
export const queryRelationshipsByUuid = RelationshipQueryService.queryByRoleUuid;
export const queryRelationshipsByName = RelationshipQueryService.queryByRoleName;
export const getRelationshipStatistics = RelationshipQueryService.getRelationshipStatistics;
