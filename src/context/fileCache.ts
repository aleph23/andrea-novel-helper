/**
 * File content cache manager
 * Provides file content caching, change detection, and incremental update functions
 */

import * as fs from 'fs';
import * as crypto from 'crypto';

interface FileCacheEntry {
    content: string;
    mtime: number;
    hash: string;
}

export class FileCache {
    private cache = new Map<string, FileCacheEntry>();

    /**
     * Get file content, prioritizing reading from cache
     * @param filePath Absolute file path
     * @returns File content, returns null if file doesn't exist or read fails
     */
    getFileContent(filePath: string): string | null {
        try {
            const stat = fs.statSync(filePath);
            const mtime = stat.mtimeMs;
            const cached = this.cache.get(filePath);

            // If cache exists and file hasn't been modified, return cached content directly
            if (cached && cached.mtime === mtime) {
                return cached.content;
            }

            // Read file content
            const content = fs.readFileSync(filePath, 'utf8');
            const hash = this.calculateHash(content);

            // Update cache
            this.cache.set(filePath, {
                content,
                mtime,
                hash
            });

            return content;
        } catch (error) {
            // File doesn't exist or read failed, remove from cache
            this.cache.delete(filePath);
            return null;
        }
    }

    /**
     * Check if the file has changed
     * @param filePath Absolute file path
     * @returns true if the file has changed or no cache exists
     */
    hasFileChanged(filePath: string): boolean {
        try {
            const stat = fs.statSync(filePath);
            const cached = this.cache.get(filePath);

            if (!cached) {
                return true; // No cache, consider changed
            }

            return cached.mtime !== stat.mtimeMs;
        } catch (error) {
            // File doesn't exist, if there's a cache, consider it changed
            return this.cache.has(filePath);
        }
    }

    /**
     * Get the list of changed files
     * @param filePaths List of file paths to check
     * @returns Array of changed file paths
     */
    getChangedFiles(filePaths: string[]): string[] {
        return filePaths.filter(filePath => this.hasFileChanged(filePath));
    }

    /**
     * Force refresh the cache of a specific file
     * @param filePath Absolute file path
     */
    refreshFile(filePath: string): void {
        this.cache.delete(filePath);
        this.getFileContent(filePath); // Re-read and cache
    }

    /**
     * Remove file cache
     * @param filePath Absolute file path
     */
    removeFile(filePath: string): void {
        this.cache.delete(filePath);
    }

    /**
     * Clear all caches
     */
    clear(): void {
        this.cache.clear();
    }

    /**
     * Get cache statistics
     */
    getStats(): { cachedFiles: number; totalSize: number } {
        let totalSize = 0;
        for (const entry of this.cache.values()) {
            totalSize += entry.content.length;
        }
        return {
            cachedFiles: this.cache.size,
            totalSize
        };
    }

    /**
     * Calculate content hash
     */
    private calculateHash(content: string): string {
        return crypto.createHash('md5').update(content, 'utf8').digest('hex');
    }

    /**
     * Get all cached file paths
     */
    getCachedFilePaths(): string[] {
        return Array.from(this.cache.keys());
    }
}

// Global file cache instance
export const globalFileCache = new FileCache();
