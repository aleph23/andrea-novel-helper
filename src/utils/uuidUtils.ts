/**
 * UUID v7 Utility Module
 * Provides generation and management functionality for UUID v7
 */

import * as crypto from 'crypto';

/**
 * Generate UUID v7
 * UUID v7 format: Timestamp + Random numbers, ensuring temporal ordering.
 * Format: xxxxxxxx-xxxx-7xxx-yxxx-xxxxxxxxxxxx
 * where x are timestamp and random bits, and the first two bits of y are version and variant identifiers.
 */
export function generateUUIDv7(): string {
    // Get current timestamp (milliseconds)
    const timestamp = Date.now();

    // Generate random bytes
    const randomBytes = crypto.randomBytes(10);

    // Construct UUID v7
    // First 48 bits: Timestamp (ms) => 12 hex digits
    const timestampHex = timestamp.toString(16).padStart(12, '0');

    // Next 16 bits (4 hex): Version (7) in the high 4 bits, remaining 12 bits random
    const randA = (randomBytes[0] << 8) | randomBytes[1];
    const third = (0x7000 | (randA & 0x0fff)).toString(16).padStart(4, '0');

    // Next 16 bits (4 hex): Variant (10xx) in top two bits (0x8000), remaining 14 bits random
    const randB = (randomBytes[2] << 8) | randomBytes[3];
    const fourth = (0x8000 | (randB & 0x3fff)).toString(16).padStart(4, '0');

    // Final 48 bits: Remaining 6 bytes -> 12 hex digits
    const finalRandom = randomBytes.slice(4, 10).toString('hex');

    const uuid = [
        timestampHex.slice(0, 8),
        timestampHex.slice(8, 12),
        third,
        fourth,
        finalRandom
    ].join('-');

    return uuid;
}

/**
 * Validate UUID format
 * @param uuid UUID string to validate
 * @returns Whether the format is valid
 */
export function isValidUUID(uuid: string): boolean {
    if (!uuid || typeof uuid !== 'string') { return false; }
    const s = uuid.trim();
    // Support urn:uuid: prefix and curly brace wrapping
    const stripped = s.replace(/^urn:uuid:/i, '').replace(/^\{|\}$/g, '');
    // Accept standard hyphenated format or 32-digit plain hex
    const hyphenated = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const plain = /^[0-9a-f]{32}$/i;
    if (hyphenated.test(stripped)) { return true; }
    if (plain.test(stripped)) { return true; }
    // Also accept strings containing hex digits with length near 32 (judged after removing non-hex characters)
    // Some legacy/custom generators might produce hex strings slightly shorter than 32 (e.g., 30); we allow 30-32 length.
    const compact = stripped.replace(/[^0-9a-f]/ig, '');
    return compact.length >= 30 && compact.length <= 32 && new RegExp(`^[0-9a-f]{${Math.max(30, compact.length)}}$`, 'i').test(compact);
}

/**
 * Validate if a UUID is v7 format
 * @param uuid UUID string to validate
 * @returns Whether the UUID is v7
 */
export function isValidUUIDv7(uuid: string): boolean {
    if (!isValidUUID(uuid)) { return false; }
    // Extract pure hex string (no hyphens/braces/prefixes)
    const hex = uuid.replace(/[^0-9a-f]/ig, '').toLowerCase();
    // Check version digit at the 13th hex position (index 12)
    if (hex.length < 13) { return false; }
    const versionChar = hex.charAt(12);
    return versionChar === '7';
}

/**
 * Generate UUID-like hash from role name
 * Used for roles in .txt files where content cannot be modified.
 * @param roleName Role name
 * @returns UUID-formatted hash string
 */
export function generateRoleNameHash(roleName: string): string {
    // Generate SHA-256 hash
    const hash = crypto.createHash('sha256').update(roleName, 'utf8').digest('hex');

    // Convert hash to UUID format groupings
    const uuid = [
        hash.slice(0, 8),
        hash.slice(8, 12),
        hash.slice(12, 16),
        hash.slice(16, 20),
        hash.slice(20, 32)
    ].join('-');

    return uuid;
}

/**
 * Extract timestamp from UUID v7
 * @param uuid UUID v7 string
 * @returns Timestamp (ms) or null if not a valid UUID v7
 */
export function extractTimestampFromUUIDv7(uuid: string): number | null {
    if (!isValidUUIDv7(uuid)) {
        return null;
    }

    // Extract first 48 bits as timestamp hex
    const timestampHex = uuid.replace(/-/g, '').slice(0, 12);
    const timestamp = parseInt(timestampHex, 16);

    return timestamp;
}

/**
 * Compare temporal order of two UUID v7 identifiers
 * @param uuid1 First UUID v7
 * @param uuid2 Second UUID v7
 * @returns Negative if uuid1 is earlier, positive if uuid2 is earlier, 0 if identical
 */
export function compareUUIDv7Timestamps(uuid1: string, uuid2: string): number {
    const timestamp1 = extractTimestampFromUUIDv7(uuid1);
    const timestamp2 = extractTimestampFromUUIDv7(uuid2);

    if (timestamp1 === null || timestamp2 === null) {
        return 0;
    }

    return timestamp1 - timestamp2;
}
