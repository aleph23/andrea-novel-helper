import { RoleRelationship, GraphData, GraphRoleNode, GraphRelationshipLine } from '../types/relationshipTypes';
import { globalRelationshipManager } from './globalRelationshipManager';
import * as fs from 'fs';
import * as path from 'path';
import JSON5 from 'json5';

/**
 * Node Role Parser Class
 */
export class NodeRoleParser {
  private nodeMap: Map<string, GraphRoleNode> = new Map();

  /**
   * Parse graph data and extract role relationships
   * @param graphData Graph data
   * @returns Array of parsed relationships
   */
  public parseGraphData(graphData: GraphData): RoleRelationship[] {
    this.buildNodeMap(graphData.nodes);
    const relationships: RoleRelationship[] = [];

    for (const line of graphData.lines) {
      const relationship = this.parseLineToRelationship(line);
      if (relationship) {
        relationships.push(relationship);
        // Add relationship to global manager
        globalRelationshipManager.addRelationship(relationship);
      }
    }

    return relationships;
  }

  /**
   * Build node mapping table
   * @param nodes Array of nodes
   */
  private buildNodeMap(nodes: GraphRoleNode[]): void {
    this.nodeMap.clear();
    for (const node of nodes) {
      this.nodeMap.set(node.id, node);
    }
  }

  /**
   * Convert line data to relationship object
   * @param line Line data
   * @returns Relationship object or null
   */
  private parseLineToRelationship(line: GraphRelationshipLine): RoleRelationship | null {
    const fromNode = this.nodeMap.get(line.from);
    const toNode = this.nodeMap.get(line.to);

    if (!fromNode || !toNode) {
      console.warn(`Unable to find nodes: from=${line.from}, to=${line.to}`);
      return null;
    }

    // Use role names from node data, prioritizing data.text, then text
    const sourceRoleName = fromNode.data.text || fromNode.text;
    const targetRoleName = toNode.data.text || toNode.text;

    return {
      sourceRole: sourceRoleName,
      targetRole: targetRoleName,
      literalValue: line.text,
      type: line.data.type, // Use type directly from line data
      metadata: {
        sourceRoleUuid: fromNode.data.roleUuid,
        targetRoleUuid: toNode.data.roleUuid,
        lineId: line.id,
        strength: line.data.strength,
        status: line.data.status,
        tags: line.data.tags,
        isDirectional: line.data.isDirectional
      }
    };
  }

  /**
   * Map relationship type string to standard type
   * @param typeString Type string
   * @returns Relationship type string
   */


  /**
   * Parse relationship data from file
   * @param filePath File path
   * @returns Array of parsed relationships
   */
  public async parseFromFile(filePath: string): Promise<RoleRelationship[]> {
    // Use static imports, avoid dynamic imports
    try {
      const fullPath = path.resolve(filePath);
      console.log(`Parsing file: ${fullPath}`);

      const content = fs.readFileSync(fullPath, 'utf-8');
      let graphData: GraphData;

      try {
        // Prefer JSON5 for parsing to support rjson5 / ojson5
        graphData = (JSON5 as any).parse(content);
      } catch (json5Err) {
        try {
          // Fallback to standard JSON parsing
          graphData = JSON.parse(content);
        } catch (jsonErr) {
          // Both failed, throw error with details
          const err: any = new Error(
            `JSON5 parse failed: ${String(json5Err) || ''}; JSON parse failed: ${String(jsonErr) || ''}`
          );
          throw err;
        }
      }

      const relationships = this.parseGraphData(graphData);

      // Add source file info to each relationship
      for (const relationship of relationships) {
        if (relationship.metadata) {
          relationship.metadata.sourceFile = fullPath;
        }
      }

      return relationships;
    } catch (error) {
      console.error(`Failed to parse file: ${filePath}`, error);
      throw error;
    }
  }

  /**
   * Clear node mapping
   */
  public clear(): void {
    this.nodeMap.clear();
  }

  /**
   * Get count of currently parsed nodes
   */
  public getNodeCount(): number {
    return this.nodeMap.size;
  }

  /**
   * Find node by role UUID
   * @param roleUuid Role UUID
   * @returns Node data or undefined
   */
  public findNodeByRoleUuid(roleUuid: string): GraphRoleNode | undefined {
    for (const node of this.nodeMap.values()) {
      if (node.data.roleUuid === roleUuid) {
        return node;
      }
    }
    return undefined;
  }

  /**
   * Find nodes by role name
   * @param roleName Role name
   * @returns Array of node data
   */
  public findNodesByRoleName(roleName: string): GraphRoleNode[] {
    const results: GraphRoleNode[] = [];
    for (const node of this.nodeMap.values()) {
      if (node.data.text === roleName || node.text === roleName) {
        results.push(node);
      }
    }
    return results;
  }
}

// Export singleton instance
export const nodeRoleParser = new NodeRoleParser();
