/**
 * Circle Packing visualization data provider
 * Responsible for fetching role reference data and file timeline data from the backend system
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { Role } from '../extension';
import { getDocsUsingRoleKey } from '../context/roleUsageStore';
import type { WordCountProvider } from '../Provider/view/wordCountProvider';

/**
 * Frontend data format: consistent with webview's dataSchema.ts
 */
export interface TimeSeriesDataPoint {
    timestamp: string | number;  // Timestamp or chapter identifier
    value: number;               // Numeric value
    label?: string;              // Custom label (optional)
}

export interface BaseItem {
    id: string;          // Unique identifier
    label: string;       // Display name
    count: number;       // Reference count/weight value
    group?: string;      // Group category (optional)
    color?: string;      // Custom color (optional)
    metadata?: Record<string, any>; // Extended metadata (optional)
}

export interface CompleteItem extends BaseItem {
    timeSeriesData?: TimeSeriesDataPoint[]; // Time series data (optional)
}

export interface DatasetConfig {
    title: string;                 // Dataset title
    description?: string;          // Dataset description (optional)
    items: CompleteItem[];         // List of data items
    timeSeriesConfig?: {           // Time series configuration (optional)
        label: string;             // Axis label
        unit?: string;             // Unit
        startTime?: string | number; // Start time
        endTime?: string | number;   // End time
    };
}

/**
 * File information interface (from word count tree view)
 */
interface FileInfo {
    fsPath: string;      // File path
    label: string;       // Display name
    order: number;       // Sorting order
    uri: vscode.Uri;     // URI
}

/**
 * Circle Packing data provider
 */
export class CirclePackingDataProvider {
    constructor(
        private readonly roles: Role[],
        private readonly wordCountProvider: WordCountProvider
    ) {}

    /**
     * Get role reference dataset
     * Contains total references for each role and timeline data across files
     * Uses batch processing to avoid blocking the main thread
     */
    async getRoleReferenceDataset(): Promise<DatasetConfig> {
        const items: CompleteItem[] = [];
        const files = await this.getOrderedFiles();

        // Batch process roles, yield control after each batch
        const BATCH_SIZE = 50; // Process 50 roles per batch
        const totalRoles = this.roles.length;

        for (let i = 0; i < totalRoles; i += BATCH_SIZE) {
            const batch = this.roles.slice(i, Math.min(i + BATCH_SIZE, totalRoles));

            // Process current batch
            for (const role of batch) {
                const roleKey = this.getRoleKey(role);
                const docs = getDocsUsingRoleKey(roleKey);

                // Calculate total reference count
                const totalCount = docs.reduce((sum, doc) => {
                    const roleEntry = doc.roles.find(r => r.key === roleKey);
                    return sum + (roleEntry?.occurrences || 0);
                }, 0);

                // If no references, skip this role
                if (totalCount === 0) {
                    continue;
                }

                // Generate time series data (in file order)
                const timeSeriesData: TimeSeriesDataPoint[] = [];
                const filePathMap = new Map(files.map(f => [f.fsPath, f]));

                for (const file of files) {
                    const doc = docs.find(d => d.fsPath === file.fsPath);
                    const roleEntry = doc?.roles.find(r => r.key === roleKey);
                    const count = roleEntry?.occurrences || 0;

                    timeSeriesData.push({
                        timestamp: file.order,
                        value: count,
                        label: file.label
                    });
                }

                items.push({
                    id: roleKey,
                    label: role.name,
                    count: totalCount,
                    group: role.type || vscode.l10n.t('Uncategorized'),
                    color: role.color,
                    metadata: {
                        type: role.type,
                        sourcePath: role.sourcePath,
                        uuid: role.uuid
                    },
                    timeSeriesData
                });
            }

            // Yield control after each batch to avoid blocking
            if (i + BATCH_SIZE < totalRoles) {
                await new Promise(resolve => setImmediate(resolve));
            }
        }

        // Sort by total reference count descending
        items.sort((a, b) => b.count - a.count);

        return {
            title: vscode.l10n.t('Role Reference Analysis'),
            description: vscode.l10n.t('Occurrence statistics of roles in different chapters'),
            items,
            timeSeriesConfig: {
                label: vscode.l10n.t('Chapter Order'),
                unit: vscode.l10n.t('Times'),
                startTime: files[0]?.order || 0,
                endTime: files[files.length - 1]?.order || 0
            }
        };
    }

    /**
     * Get ordered file list from word count tree view
     */
    private async getOrderedFiles(): Promise<FileInfo[]> {
        const files: FileInfo[] = [];
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

        if (!workspaceFolder) {
            return files;
        }

        // Get children of root directory
        const rootItems = await this.wordCountProvider.getChildren();

        // Recursively collect all files
        await this.collectFilesRecursively(rootItems, files, 0);

        return files;
    }

    /**
     * Recursively collect files and assign order numbers
     */
    private async collectFilesRecursively(
        items: any[],
        files: FileInfo[],
        startOrder: number
    ): Promise<number> {
        let currentOrder = startOrder;
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];

        for (const item of items) {
            // Skip new node
            if (item.id?.includes('__newFile__') || item.id?.includes('__newFolder__')) {
                continue;
            }

            // If it's a file (no children)
            if (item.collapsibleState === vscode.TreeItemCollapsibleState.None) {
                // Generate path relative to workspace as label
                let label: string;
                if (workspaceFolder && item.resourceUri) {
                    const relativePath = path.relative(workspaceFolder.uri.fsPath, item.resourceUri.fsPath);
                    // Unified use of forward slashes
                    label = relativePath.replace(/\\/g, '/');
                } else {
                    // Fallback to item.label
                    label = typeof item.label === 'string'
                        ? item.label.replace(/^\[\d+\]\s*/, '') // Remove order prefix
                        : String(item.label);
                }

                files.push({
                    fsPath: item.resourceUri.fsPath,
                    label,
                    order: currentOrder++,
                    uri: item.resourceUri
                });
            }
            // If it's a folder, recursively get children
            else if (item.collapsibleState !== undefined) {
                const children = await this.wordCountProvider.getChildren(item);
                currentOrder = await this.collectFilesRecursively(children, files, currentOrder);
            }
        }

        return currentOrder;
    }

    /**
     * Get unique key for role (consistent with roleUsageStore)
     */
    private getRoleKey(role: Role): string {
        if (role.uuid) {
            return 'uuid:' + role.uuid;
        }
        const src = role.sourcePath ? role.sourcePath : '';
        return 'name:' + role.name + '|src:' + src;
    }

    /**
     * Get file timeline data (sorted by word count view)
     * Returns file list and their positions on the timeline
     */
    async getFileTimelineData(): Promise<{
        files: Array<{
            fsPath: string;
            label: string;
            order: number;
            wordCount: number;
        }>;
        totalFiles: number;
    }> {
        const files = await this.getOrderedFiles();
        const result = files.map(f => {
            // Try to get word count from wordCountProvider's itemsById
            const item = (this.wordCountProvider as any).itemsById?.get(f.fsPath);
            const wordCount = item?.stats?.total || 0;

            return {
                fsPath: f.fsPath,
                label: f.label,
                order: f.order,
                wordCount
            };
        });

        return {
            files: result,
            totalFiles: result.length
        };
    }

    /**
     * Get complete dataset (contains role references and file timeline)
     */
    async getCompleteDataset(): Promise<{
        roleReferences: DatasetConfig;
        fileTimeline: {
            files: Array<{
                fsPath: string;
                label: string;
                order: number;
                wordCount: number;
            }>;
            totalFiles: number;
        };
    }> {
        const [roleReferences, fileTimeline] = await Promise.all([
            this.getRoleReferenceDataset(),
            this.getFileTimelineData()
        ]);

        return {
            roleReferences,
            fileTimeline
        };
    }

    /**
     * Export to JSON format (for debugging or export use)
     */
    async exportToJson(): Promise<string> {
        const data = await this.getCompleteDataset();
        return JSON.stringify(data, null, 2);
    }
}

/**
 * Create data provider instance
 */
export function createCirclePackingDataProvider(
    roles: Role[],
    wordCountProvider: WordCountProvider
): CirclePackingDataProvider {
    return new CirclePackingDataProvider(roles, wordCountProvider);
}
