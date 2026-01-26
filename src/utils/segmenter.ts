import { segmenter } from "../extension";
import * as vscode from 'vscode';
import { roles } from '../activate';
import type { Jieba as JiebaCtor } from '@node-rs/jieba';

// Create Jieba instance
let jiebaInstance: any = null;
let jiebaLoadError: Error | null = null;
let customDictLoaded = false;
let jiebaWarningShown = false;
let JiebaClass: { new(): JiebaCtor } | null = null;
let jiebaModuleError: Error | null = null;

// Attempt to load @node-rs/jieba, preventing extension crash if top-level import fails
try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires, @typescript-eslint/no-require-imports
    JiebaClass = (require('@node-rs/jieba') as { Jieba: JiebaCtor }).Jieba as unknown as { new(): JiebaCtor };
} catch (err) {
    jiebaModuleError = err as Error;
    console.warn('[ANH][Segmenter] Failed to load @node-rs/jieba, falling back to Intl tokenization.', err);
}

/**
 * Build a custom dictionary from role data
 */
function buildCustomDict(): string[] {
    const customWords: string[] = [];

    try {
        for (const role of roles) {
            // Add role names
            if (role.name && role.name.trim()) {
                customWords.push(role.name.trim());
            }

            // Add aliases
            if (role.aliases) {
                for (const alias of role.aliases) {
                    if (alias && alias.trim()) {
                        customWords.push(alias.trim());
                    }
                }
            }

            // Add fix items (sensitive words)
            if (role.fixes) {
                for (const fix of role.fixes) {
                    if (fix && fix.trim()) {
                        customWords.push(fix.trim());
                    }
                }
            }

            // Compatibility with legacy fixs field
            if ((role as any).fixs) {
                for (const fix of (role as any).fixs) {
                    if (fix && fix.trim()) {
                        customWords.push(fix.trim());
                    }
                }
            }
        }

        // Deduplicate and filter empty strings
        const uniqueWords = [...new Set(customWords.filter(word => word.length > 0))];
        console.log(`[ANH][Segmenter] Built custom dictionary: ${uniqueWords.length} terms`);
        return uniqueWords;
    } catch (error) {
        console.error('[ANH][Segmenter] Failed to build custom dictionary:', error);
        return [];
    }
}

/**
 * Initialize Jieba tokenizer and load custom dictionary
 */
function initializeJieba() {
    if (jiebaInstance !== null || jiebaLoadError !== null) {
        return; // Already initialized
    }

    try {
        if (!JiebaClass) {
            throw jiebaModuleError || new Error('Module @node-rs/jieba not found');
        }
        // Initialize with default dictionary
        jiebaInstance = new JiebaClass();

        // Load custom dictionary
        const customWords = buildCustomDict();
        if (customWords.length > 0) {
            // @node-rs/jieba supports adding custom words
            // Use insertWord method with high weight to ensure correct segmentation
            for (const word of customWords) {
                try {
                    jiebaInstance.insertWord(word, 1000); // High weight
                } catch (error) {
                    // Ignore failures for individual terms
                }
            }
            customDictLoaded = true;
            console.log(`[ANH][Segmenter] Jieba tokenizer loaded successfully with ${customWords.length} custom terms`);
        } else {
            console.log('[ANH][Segmenter] Jieba tokenizer loaded successfully, no custom terms to load');
        }
    } catch (error) {
        jiebaLoadError = error as Error;
        console.warn('[ANH][Segmenter] Jieba tokenizer failed to load:', error);
        if (!jiebaWarningShown) {
            jiebaWarningShown = true;
            void vscode.window.showWarningMessage(
                'Jieba tokenizer failed to load. Falling back to Intl tokenizer (performance may be affected).',
                { modal: false }
            );
        }
    }
}

// Initialize Jieba tokenizer
initializeJieba();

export type SegmenterType = 'intl' | 'jieba' | 'auto';

/**
 * Get user-configured tokenizer type
 */
export function getSegmenterType(): SegmenterType {
    const cfg = vscode.workspace.getConfiguration('AndreaNovelHelper');
    return cfg.get<SegmenterType>('completion.segmenterType', 'auto');
}

/**
 * Perform tokenization using Jieba
 */
function segmentWithJieba(text: string): string[] {
    if (!jiebaInstance) {
        throw new Error('Jieba tokenizer not loaded');
    }
    try {
        // Perform precise cutting with Jieba
        return jiebaInstance.cut(text, false);
    } catch (error) {
        console.error('[ANH][Segmenter] Jieba tokenization failed:', error);
        throw error;
    }
}

/**
 * Perform tokenization using Intl.Segmenter
 */
function segmentWithIntl(text: string): string[] {
    const segments: string[] = [];
    try {
        for (const { segment, isWordLike } of segmenter.segment(text)) {
            if (isWordLike) {
                segments.push(segment);
            }
        }
        return segments;
    } catch (error) {
        console.error('[ANH][Segmenter] Intl.Segmenter tokenization failed:', error);
        throw error;
    }
}

/**
 * Intelligently select tokenizer
 * Uses Jieba if available and text is primarily Chinese, otherwise uses Intl.Segmenter
 */
function segmentWithAuto(text: string): string[] {
    // Check if Jieba is available
    if (jiebaInstance) {
        // Check ratio of Chinese characters in the text
        const chineseChars = (text.match(/[\p{Script=Han}]/gu) || []).length;
        const totalChars = text.replace(/\s/g, '').length;

        if (totalChars > 0 && chineseChars / totalChars > 0.3) {
            // Use Jieba if Chinese characters exceed 30%
            try {
                return segmentWithJieba(text);
            } catch (error) {
                console.warn('[ANH][Segmenter] Jieba tokenization failed, falling back to Intl.Segmenter:', error);
            }
        }
    }

    // Fallback to Intl.Segmenter
    return segmentWithIntl(text);
}

/**
 * Unified tokenization interface
 * @param text Text to tokenize
 * @param type Tokenizer type. If omitted, uses user configuration.
 * @returns Array of tokens
 */
export function segmentText(text: string, type?: SegmenterType): string[] {
    const segmenterType = type || getSegmenterType();

    try {
        switch (segmenterType) {
            case 'jieba':
                return segmentWithJieba(text);
            case 'intl':
                return segmentWithIntl(text);
            case 'auto':
            default:
                return segmentWithAuto(text);
        }
    } catch (error) {
        console.warn(`[ANH][Segmenter] Failed with ${segmenterType} tokenizer, falling back to regex tokenization:`, error);
        // Final fallback: use regex-based tokenization
        return fallbackSegment(text);
    }
}

/**
 * Fallback tokenization using regular expressions
 */
function fallbackSegment(text: string): string[] {
    const segments: string[] = [];

    // Match sequences of Chinese characters or alphanumeric/underscores
    const regex = /([\p{Script=Han}]+|[A-Za-z0-9_]+)/gu;
    let match;

    while ((match = regex.exec(text)) !== null) {
        segments.push(match[1]);
    }

    return segments;
}

/**
 * Get the last word in the text as a completion prefix
 * @param line Current line of text
 * @param type Tokenizer type. If omitted, uses user configuration.
 * @returns Last word as prefix
 */
export function getLastWord(line: string, type?: SegmenterType): string {
    const segments = segmentText(line, type);
    return segments.length > 0 ? segments[segments.length - 1] : '';
}

/**
 * Check if the target text contains the specified prefix
 * Supports intelligent tokenizer-based matching
 */
export function containsPrefix(target: string, prefix: string, segmenterType?: SegmenterType): boolean {
    if (!prefix) return false;

    // Simple inclusion check (legacy behavior)
    if (target.includes(prefix)) {
        return true;
    }

    // For short prefixes (1-2 chars), use token matching to avoid false positives
    if (prefix.length <= 2 && segmenterType !== 'intl') {
        try {
            const targetSegments = segmentText(target, segmenterType);
            return targetSegments.includes(prefix);
        } catch (error) {
            // Fail back to simple matching
            return target.includes(prefix);
        }
    }

    return false;
}

/**
 * Reload custom Jieba dictionary
 * Call this when role data is updated to refresh the tokenizer
 */
export function reloadCustomDict() {
    if (jiebaInstance) {
        try {
            const customWords = buildCustomDict();
            if (customWords.length > 0) {
                // Since @node-rs/jieba may lack clearDict, we simply re-insert
                for (const word of customWords) {
                    try {
                        jiebaInstance.insertWord(word, 1000); // High weight
                    } catch (error) {
                        // Ignore individual term failures
                    }
                }
                customDictLoaded = true;
                console.log(`[ANH][Segmenter] Custom dictionary reloaded with ${customWords.length} terms`);
            }
        } catch (error) {
            console.error('[ANH][Segmenter] Failed to reload custom dictionary:', error);
        }
    }
}

/**
 * Get current tokenizer status information
 */
export function getSegmenterInfo() {
    return {
        jiebaAvailable: jiebaInstance !== null,
        jiebaLoadError: jiebaLoadError?.message || null,
        customDictLoaded,
        currentType: getSegmenterType()
    };
}
