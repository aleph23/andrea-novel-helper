import AhoCorasick from 'ahocorasick';
import { Role } from '../../extension';
import { roles, onDidChangeRoles } from '../../activate';
import { findCompleteWords, shouldUseSegmentFilter } from '../segmentFilter';

/**
 * Aho-Corasick Automaton Manager
 * Singleton pattern to avoid repeated initialization.
 */
class AhoCorasickManager {
    private static instance: AhoCorasickManager;
    private ac: AhoCorasick | null = null;
    private patternMap = new Map<string, Role>();
    private isInitialized = false;

    private constructor() {}

    public static getInstance(): AhoCorasickManager {
        if (!AhoCorasickManager.instance) {
            AhoCorasickManager.instance = new AhoCorasickManager();
        }
        return AhoCorasickManager.instance;
    }

    /**
     * Initialize (or rebuild) the automaton and patternMap.
     */
    public initAutomaton(): void {
        this.patternMap.clear();
        const patterns: string[] = [];
        for (const r of roles) {
            const nameKey = r.name.trim().normalize('NFC');
            patterns.push(nameKey);
            this.patternMap.set(nameKey, r);
            // Handle aliases
            for (const alias of r.aliases || []) {
                const a = alias.trim().normalize('NFC');
                patterns.push(a);
                this.patternMap.set(a, r);
            }
            // Handle fixes/fixs (fix candidates should also be identified as the role)
            for (const fix of r.fixes || []) {
                const f = fix.trim().normalize('NFC');
                if (f) { // Ensure not empty
                    patterns.push(f);
                    this.patternMap.set(f, r);
                    console.log(`[AhoCorasick] Added fixes pattern: "${f}" -> Role "${r.name}"`);
                }
            }
        }

        console.log(`[AhoCorasick] Total patterns loaded: ${patterns.length}`);
        console.log(`[AhoCorasick] PatternMap size: ${this.patternMap.size}`);

        // @ts-ignore
        this.ac = new AhoCorasick(patterns);
        this.isInitialized = true;
    }

    /**
     * Search for matches in text (supporting word segmentation filter).
     */
    public search(text: string): Array<[number, string | string[]]> {
        if (!this.isInitialized || !this.ac) {
            this.initAutomaton();
        }
        const rawHits = this.ac!.search(text) as Array<[number, string | string[]]>;
        const filteredHits: Array<[number, string | string[]]> = [];
        for (const [endIdx, patOrArr] of rawHits) {
            const patterns = Array.isArray(patOrArr) ? patOrArr : [patOrArr];
            const validPatterns: string[] = [];
            for (const pattern of patterns) {
                const role = this.getRole(pattern);
                if (!role) {
                    continue;
                }
                // Check if segmentation filtering is needed
                if (shouldUseSegmentFilter(pattern, role.wordSegmentFilter)) {
                    // Validate using segmentation filtering
                    const matches = findCompleteWords(text, pattern);
                    const currentEnd = endIdx + 1;
                    const currentStart = currentEnd - pattern.length;
                    // Check if current position is within a complete word match
                    const isValidMatch = matches.some(match =>
                        match.start === currentStart && match.end === currentEnd
                    );
                    if (isValidMatch) {
                        validPatterns.push(pattern);
                    }
                } else {
                    // Accept directly without segmentation filtering
                    validPatterns.push(pattern);
                }
            }
            if (validPatterns.length > 0) {
                filteredHits.push([endIdx, validPatterns.length === 1 ? validPatterns[0] : validPatterns]);
            }
        }
        return filteredHits;
    }

    /**
     * Get corresponding role for a pattern.
     */
    public getRole(pattern: string): Role | undefined {
        return this.patternMap.get(pattern.trim().normalize('NFC'));
    }

    /**
     * Reset the automaton (called when role data changes).
     */
    public reset(): void {
        this.ac = null;
        this.patternMap.clear();
        this.isInitialized = false;
    }
}

export const ahoCorasickManager = AhoCorasickManager.getInstance();

/**
 * Initialize Aho-Corasick Manager.
 * Called during extension activation.
 */
export function initAhoCorasickManager(context: any): void {
    // Listen for role changes to reset the automaton
    context.subscriptions.push(
        onDidChangeRoles(() => {
            ahoCorasickManager.reset();
        })
    );

    // Initial call
    ahoCorasickManager.initAutomaton();
}
