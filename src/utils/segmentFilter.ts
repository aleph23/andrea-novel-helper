import { segmenter } from '../extension';
import * as vscode from 'vscode';

/**
 * Check if the text contains complete words (avoid single-character mis-matches)
 * @param text Text to search within
 * @param target Target word
 * @returns Array of matches with start and end indices
 */
export function findCompleteWords(text: string, target: string): Array<{ start: number; end: number }> {
    const results: Array<{ start: number; end: number }> = [];
    const segments = Array.from(segmenter.segment(text));

    let currentIndex = 0;
    for (const { segment, isWordLike } of segments) {
        if (isWordLike && segment === target) {
            results.push({
                start: currentIndex,
                end: currentIndex + segment.length
            });
        }
        currentIndex += segment.length;
    }

    return results;
}

/**
 * Check whether to use segmentation filtering
 * @param roleName Role name
 * @param roleWordSegmentFilter Role-level setting override
 * @returns Whether to use segmentation filtering
 */
export function shouldUseSegmentFilter(roleName: string, roleWordSegmentFilter?: boolean): boolean {
    try {
        const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
        const globalEnabled = cfg.get<boolean>('enableWordSegmentFilter', true);
        if (!globalEnabled) { return false; }
        if (roleWordSegmentFilter !== undefined) { return roleWordSegmentFilter; } // Role override
        const maxAuto = cfg.get<number>('wordSegment.autoFilterMaxLength', 1) ?? 1;
        return roleName.length <= Math.max(1, maxAuto);
    } catch {
        return roleName.length === 1; // Fallback to maintain original logic
    }
}
