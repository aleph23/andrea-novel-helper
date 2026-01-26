/**
 * Global Relationship Manager
 * Used to store and manage all character relationships
 */

import { RoleRelationship } from '../types/relationshipTypes';

/**
 * Global Relationship Manager class
 */
export class GlobalRelationshipManager {
    private relationships: Map<string, RoleRelationship> = new Map();
    private roleIndex: Map<string, Set<string>> = new Map(); // Index from role name to relationship IDs
    private roleUuidToNameMap: Map<string, string> = new Map(); // Mapping from roleUuid to role name

    /**
     * Set mapping between role UUID and name
     * @param roleUuid Role UUID
     * @param roleName Role name
     */
    setRoleMapping(roleUuid: string, roleName: string): void {
        this.roleUuidToNameMap.set(roleUuid, roleName);
    }

    /**
     * Get role name by UUID
     * @param roleUuid Role UUID
     * @returns Role name or undefined
     */
    getRoleNameByUuid(roleUuid: string): string | undefined {
        return this.roleUuidToNameMap.get(roleUuid);
    }

    /**
     * Set multiple role mappings at once
     * @param mappings Object mapping role UUIDs to names
     */
    setRoleMappings(mappings: Record<string, string>): void {
        for (const [uuid, name] of Object.entries(mappings)) {
            this.setRoleMapping(uuid, name);
        }
    }

    /**
     * Add a relationship
     * @param relationship Character relationship
     * @returns Unique ID of the relationship
     */
    addRelationship(relationship: RoleRelationship): string {
        const relationshipId = this.generateRelationshipId(relationship);

        // Store relationship
        this.relationships.set(relationshipId, { ...relationship });

        // Update role index
        this.updateRoleIndex(relationship.sourceRole, relationshipId);
        this.updateRoleIndex(relationship.targetRole, relationshipId);

        return relationshipId;
    }

    /**
     * Remove a relationship
     * @param relationshipId Relationship ID
     * @returns Whether the removal was successful
     */
    removeRelationship(relationshipId: string): boolean {
        const relationship = this.relationships.get(relationshipId);
        if (!relationship) {
            return false;
        }

        // Remove from role index
        this.removeFromRoleIndex(relationship.sourceRole, relationshipId);
        this.removeFromRoleIndex(relationship.targetRole, relationshipId);

        // Delete relationship
        return this.relationships.delete(relationshipId);
    }

    /**
     * Get all relationships for a specific role
     * @param roleName Role name
     * @returns Array of all relationships for that role
     */
    getRelationshipsByRole(roleName: string): RoleRelationship[] {
        const relationshipIds = this.roleIndex.get(roleName) || new Set();
        const relationships: RoleRelationship[] = [];

        for (const id of relationshipIds) {
            const relationship = this.relationships.get(id);
            if (relationship) {
                relationships.push(relationship);
            }
        }

        return relationships;
    }

    /**
     * Get all relationships for a role by its UUID
     * @param roleUuid Role UUID
     * @returns Array of relationships or empty array if UUID not found
     */
    getRelationshipsByRoleUuid(roleUuid: string): RoleRelationship[] {
        const roleName = this.getRoleNameByUuid(roleUuid);
        if (!roleName) {
            console.warn(`No role name found for UUID: ${roleUuid}`);
            return [];
        }
        return this.getRelationshipsByRole(roleName);
    }

    /**
     * Get relationships where the role is the source
     * @param roleUuid Role UUID
     * @returns Array of relationships
     */
    getRelationshipsBySourceUuid(roleUuid: string): RoleRelationship[] {
        const relationships: RoleRelationship[] = [];

        for (const relationship of this.relationships.values()) {
            if (relationship.metadata?.sourceRoleUuid === roleUuid) {
                relationships.push(relationship);
            }
        }

        return relationships;
    }

    /**
     * Get relationships where the role is the target
     * @param roleUuid Role UUID
     * @returns Array of relationships
     */
    getRelationshipsByTargetUuid(roleUuid: string): RoleRelationship[] {
        const relationships: RoleRelationship[] = [];

        for (const relationship of this.relationships.values()) {
            if (relationship.metadata?.targetRoleUuid === roleUuid) {
                relationships.push(relationship);
            }
        }

        return relationships;
    }

    /**
     * Get all relationships for a role by its UUID (both source and target)
     * @param roleUuid Role UUID
     * @returns Array of relationships
     */
    getAllRelationshipsByUuid(roleUuid: string): RoleRelationship[] {
        const relationships: RoleRelationship[] = [];

        for (const relationship of this.relationships.values()) {
            if (relationship.metadata?.sourceRoleUuid === roleUuid ||
                relationship.metadata?.targetRoleUuid === roleUuid) {
                relationships.push(relationship);
            }
        }

        return relationships;
    }

    /**
     * Get relationships between two roles
     * @param role1 Role 1
     * @param role2 Role 2
     * @returns Array of relationships between the roles
     */
    getRelationshipsBetween(role1: string, role2: string): RoleRelationship[] {
        const role1Relationships = this.getRelationshipsByRole(role1);
        return role1Relationships.filter(rel =>
            rel.targetRole === role2 || rel.sourceRole === role2
        );
    }

    /**
     * Get relationships by type
     * @param type Relationship type
     * @returns Array of relationships of that type
     */
    getRelationshipsByType(type: string): RoleRelationship[] {
        const relationships: RoleRelationship[] = [];

        for (const relationship of this.relationships.values()) {
            if (relationship.type === type) {
                relationships.push(relationship);
            }
        }

        return relationships;
    }

    /**
     * Get all relationships
     * @returns Array of all relationships
     */
    getAllRelationships(): RoleRelationship[] {
        return Array.from(this.relationships.values());
    }

    /**
     * Get all roles involved in relationships
     * @returns Set of all role names
     */
    getAllRoles(): Set<string> {
        return new Set(this.roleIndex.keys());
    }

    /**
     * Clear all relationship data
     */
    clear(): void {
        this.relationships.clear();
        this.roleIndex.clear();
        this.roleUuidToNameMap.clear();
    }

    /**
     * Get relationship statistics
     * @returns Statistics object
     */
    getStatistics(): {
        totalRelationships: number;
        totalRoles: number;
        relationshipsByType: Map<string, number>;
    } {
        const relationshipsByType = new Map<string, number>();

        for (const relationship of this.relationships.values()) {
            const count = relationshipsByType.get(relationship.type) || 0;
            relationshipsByType.set(relationship.type, count + 1);
        }

        return {
            totalRelationships: this.relationships.size,
            totalRoles: this.roleIndex.size,
            relationshipsByType
        };
    }

    /**
     * Add multiple relationships at once
     * @param relationships Array of relationships
     * @returns Array of relationship IDs
     */
    addRelationships(relationships: RoleRelationship[]): string[] {
        return relationships.map(rel => this.addRelationship(rel));
    }

    /**
     * Export relationship data
     * @returns JSON string of relationship data
     */
    exportToJSON(): string {
        const data = {
            relationships: Array.from(this.relationships.entries()),
            timestamp: new Date().toISOString()
        };
        return JSON.stringify(data, null, 2);
    }

    /**
     * Import relationship data from JSON
     * @param jsonData JSON string
     * @returns Whether the import was successful
     */
    importFromJSON(jsonData: string): boolean {
        try {
            const data = JSON.parse(jsonData);
            if (!data.relationships || !Array.isArray(data.relationships)) {
                return false;
            }

            this.clear();

            for (const [id, relationship] of data.relationships) {
                this.relationships.set(id, relationship);
                this.updateRoleIndex(relationship.sourceRole, id);
                this.updateRoleIndex(relationship.targetRole, id);
            }

            return true;
        } catch (error) {
            console.error('Failed to import relationship data:', error);
            return false;
        }
    }

    /**
     * Generate relationship ID
     * @param relationship Relationship object
     * @returns Unique relationship ID
     */
    private generateRelationshipId(relationship: RoleRelationship): string {
        const key = `${relationship.sourceRole}-${relationship.targetRole}-${relationship.type}-${relationship.literalValue}`;
        return Buffer.from(key).toString('base64').replace(/[+/=]/g, '');
    }

    /**
     * Update role index
     * @param roleName Role name
     * @param relationshipId Relationship ID
     */
    private updateRoleIndex(roleName: string, relationshipId: string): void {
        if (!this.roleIndex.has(roleName)) {
            this.roleIndex.set(roleName, new Set());
        }
        this.roleIndex.get(roleName)!.add(relationshipId);
    }

    /**
     * Remove relationship from role index
     * @param roleName Role name
     * @param relationshipId Relationship ID
     */
    private removeFromRoleIndex(roleName: string, relationshipId: string): void {
        const relationshipIds = this.roleIndex.get(roleName);
        if (relationshipIds) {
            relationshipIds.delete(relationshipId);
            if (relationshipIds.size === 0) {
                this.roleIndex.delete(roleName);
            }
        }
    }
}

// Global singleton instance
export const globalRelationshipManager = new GlobalRelationshipManager();
