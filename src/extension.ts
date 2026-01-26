import * as vscode from 'vscode';
import { activate as activateMain, deactivate as deactivateMain } from './activate';

// Role definition interface
export interface Role {
	/** Primary name to insert */
	name: string;
	/** Role type: protagonist, supporting role, crossover character, sensitive word, vocabulary, regular expression, etc. */
	type: 'Protagonist' | 'Supporting role' | 'Crossover role' | 'Sensitive words' | 'Vocabulary' | 'Regular expression' | string;
	/** Unique identifier for the role (UUID v7) */
	uuid?: string;
	/** Affiliation tags, e.g., camp, organization, etc. */
	affiliation?: string;
	/** Optional array of aliases */
	aliases?: string[];
	/** Summary/Biography shown in the completion list */
	description?: string;
	/** Hex color (e.g., '#E60033'), takes precedence over type default color */
	color?: string;
	/** Whether to enable word segment filtering to avoid single-character false positives */
	wordSegmentFilter?: boolean;
	/** Package path where the role is located (relative to novel-helper directory) */
	packagePath?: string;
	/** Full path to the source file where the role is defined */
	sourcePath?: string;
	/** Regular expression pattern (only applicable for regular expression roles) */
	regex?: string;
	/** Regular expression flags, e.g., 'gi' (only applicable for regular expression roles) */
	regexFlags?: string;
	/** Colorizer priority (lower numbers have higher priority, default is 999) */
	priority?: number;
	/** Repair candidates for sensitive words (only used when type === 'Sensitive Words'; aliases do not autocomplete, but repair items do) */
	fixes?: string[]; // fixes (backward compatible with legacy fixs field)
	// Additional custom key-value pairs
	[key: string]: any;
}


// Chinese word segmenter (word level)
export const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

export function activate(context: vscode.ExtensionContext) {
	activateMain(context);
}

export function deactivate() {
	deactivateMain();
}
