/**
 * Markdown File Parser
 * Supports parsing of Markdown-formatted character galleries, sensitive words, and vocabulary lists.
 */

import { Role } from '../../extension';
import * as path from 'path';
import * as vscode from 'vscode';

/**
 * Chinese alias mapping for fields
 */
export const FIELD_ALIASES: { [key: string]: string } = {
    // Base fields
    'name': '名称',
    'description': '描述',
    'type': '类型',
    'uuid': 'UUID',
    'color': '颜色',
    'affiliation': '从属',
    'alias': '别名',
    'aliases': '别名',
    // Text style fields
    'style': '样式',
    'backgroundColor': '背景色',
    'bold': '粗体',
    'italic': '斜体',
    'strikethrough': '删除线',
    'underline': '下划线',

    // Extension fields
    'age': '年龄',
    'gender': '性别',
    'occupation': '职业',
    'personality': '性格',
    'appearance': '外貌',
    'background': '背景',
    'relationship': '关系',
    'relationships': '关系',
    'skill': '技能',
    'skills': '技能',
    'weakness': '弱点',
    'weaknesses': '弱点',
    'goal': '目标',
    'goals': '目标',
    'motivation': '动机',
    'fear': '恐惧',
    'fears': '恐惧',
    'secret': '秘密',
    'secrets': '秘密',
    'quote': '台词',
    'quotes': '台词',
    'note': '备注',
    'notes': '备注',
    'tag': '标签',
    'tags': '标签',
    'category': '分类',
    'level': '等级',
    'status': '状态',
    'location': '位置',
    'origin': '出身',
    'family': '家庭',
    'education': '教育',
    'hobby': '爱好',
    'hobbies': '爱好',
    // Sensitive word repair candidates (Standard field: fixes; compatible with old fixs)
    'fixes': '修复',
    'fixs': '修复',
    'fix': '修复',
    'replacements': '修复',
    'replacement': '修复'
};

/**
 * Get standard field name based on Chinese alias or English original name
 */
function getStandardFieldName(fieldName: string): string {
    const normalizedField = fieldName.toLowerCase().trim();

    // If it's the English original name, return it directly
    if (Object.keys(FIELD_ALIASES).includes(normalizedField)) {
        return normalizedField;
    }

    // Find the English original name corresponding to the Chinese alias
    for (const [english, chinese] of Object.entries(FIELD_ALIASES)) {
        if (chinese === fieldName.trim()) {
            return english;
        }
    }

    // If no alias is found, return the original field name (lowercase)
    return normalizedField;
}

/**
 * Parse Markdown content into an array of Role objects
 */
export function parseMarkdownRoles(content: string, filePath: string, packagePath: string, defaultType: string): Role[] {
    const roles: Role[] = [];
    // No longer force adding an extra newline; iterate through original content lines and flush at the end.
    const lines = content.split(/\r?\n/);

    let currentRole: Partial<Role> | null = null;
    let currentField = '';
    let currentContent: string[] = [];
    let roleHeaderLevel = 0; // Recorded level of the character title
    let isInRole = false; // Flag for character definition state
    let roleDirectContent: string[] = []; // Direct content under a character (not belonging to any field)

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmedLine = line.trim();

        // Skip empty lines
        if (!trimmedLine) {
            if (currentContent.length > 0) {
                currentContent.push('');
            } else if (isInRole && roleDirectContent.length > 0) {
                roleDirectContent.push('');
            }
            continue;
        }

        // Detect header level
        const headerMatch = trimmedLine.match(/^(#+)\s+(.+)$/);
        if (headerMatch) {
            const headerLevel = headerMatch[1].length;
            const headerText = headerMatch[2].trim();

            // Check for next possible field headers (subheaders)
            const hasSubHeaders = lines.slice(i + 1).some(nextLine => {
                const nextHeaderMatch = nextLine.trim().match(/^(#+)\s+(.+)$/);
                return nextHeaderMatch && nextHeaderMatch[1].length > headerLevel;
            });

            // If this header level is lower than or equal to current character title level, it might be a new character
            if (!isInRole || headerLevel <= roleHeaderLevel) {
                // Save current character
                if (currentRole && currentRole.name) {
                    saveCurrentField(currentRole, currentField, currentContent, filePath);
                    // Save character's direct content to description field (if no description exists)
                    saveRoleDirectContent(currentRole, roleDirectContent, filePath);
                    finalizeRole(currentRole, roles, filePath, packagePath, defaultType);
                }

                // Check if it's a direct field header (next level is a known field)
                const hasDirectFieldHeaders = lines.slice(i + 1).some(nextLine => {
                    const nextHeaderMatch = nextLine.trim().match(/^(#+)\s+(.+)$/);
                    if (nextHeaderMatch && nextHeaderMatch[1].length === headerLevel + 1) {
                        const nextHeaderText = nextHeaderMatch[2].trim();
                        const standardFieldName = getStandardFieldName(nextHeaderText);
                        // Check if it's a known base or extension field
                        return Object.keys(FIELD_ALIASES).includes(standardFieldName) ||
                               Object.values(FIELD_ALIASES).includes(nextHeaderText.trim());
                    }
                    return false;
                });

                // Determine if it's a character title: has subheaders containing any known field title
                if (hasSubHeaders && hasDirectFieldHeaders) {
                    // Start new character
                    currentRole = { name: headerText };
                    roleHeaderLevel = headerLevel;
                    currentField = '';
                    currentContent = [];
                    roleDirectContent = [];
                    isInRole = true;
                    continue;
                } else if (hasSubHeaders) {
                    // If subheaders exist but none are field titles, skip (might be a chapter title)
                    currentRole = null;
                    currentField = '';
                    currentContent = [];
                    roleDirectContent = [];
                    roleHeaderLevel = 0;
                    isInRole = false;
                    continue;
                } else {
                    // Title without subheaders, create simple character (name only)
                    const simpleRole: Role = {
                        name: headerText,
                        type: defaultType,
                        packagePath,
                        sourcePath: filePath
                    };
                    roles.push(simpleRole);

                    currentRole = null;
                    currentField = '';
                    currentContent = [];
                    roleDirectContent = [];
                    roleHeaderLevel = 0;
                    isInRole = false;
                    continue;
                }
            }

            // If inside a character and it's a direct subheader (field title)
            if (isInRole && currentRole && headerLevel === roleHeaderLevel + 1) {
                // Save previous field
                saveCurrentField(currentRole, currentField, currentContent, filePath);

                // Start new field
                currentField = getStandardFieldName(headerText);
                currentContent = [];
                continue;
            }

            // If it's a subheader within a field, treat as content
            if (isInRole && currentRole && headerLevel > roleHeaderLevel + 1) {
                currentContent.push(line);
                continue;
            }
        }

        // Handle regular content
        if (isInRole && currentRole) {
            if (currentField) {
                // Content belongs to current field
                currentContent.push(line);
            } else {
                // Content belongs directly to character's direct content
                roleDirectContent.push(line);
            }
        }
    }

    // Save the last character
    if (currentRole && currentRole.name) {
        saveCurrentField(currentRole, currentField, currentContent, filePath);
        // Save character's direct content to description field (if no description exists)
        saveRoleDirectContent(currentRole, roleDirectContent, filePath);
        finalizeRole(currentRole, roles, filePath, packagePath, defaultType);
    }

    return roles;
}

/**
 * Save direct character content (not belonging to any field) to the description field
 */
function saveRoleDirectContent(role: Partial<Role>, directContent: string[], sourcePath?: string): void {
    if (directContent.length === 0) {
        return;
    }

    // Process Markdown content, preserving formatting
    const processedContent = processMarkdownContent(directContent, sourcePath);

    if (!processedContent) {
        return;
    }

    // If character already has a description, prepend direct content
    if (role.description) {
        role.description = processedContent + '\n\n' + role.description;
    } else {
        // Create description field if it doesn't exist
        role.description = processedContent;
    }
}

/**
 * Save current field content to the role object
 */
function saveCurrentField(role: Partial<Role>, fieldName: string, content: string[], sourcePath?: string): void {
    if (!fieldName || content.length === 0) {
        return;
    }

    // Process Markdown content, preserving formatting
    const processedContent = processMarkdownContent(content, sourcePath);

    if (!processedContent) {
        return;
    }

    // Handle content based on field type
    switch (fieldName) {
        case 'name':
            // Strip Markdown formatting for names, keeping only plain text
            role.name = stripMarkdown(processedContent);
            break;
        case 'description':
            role.description = processedContent;
            break;
        case 'type':
            role.type = stripMarkdown(processedContent);
            break;
        case 'uuid':
            role.uuid = stripMarkdown(processedContent);
            break;
        case 'color': {
            // Extract and validate color format
            const colorText = stripMarkdown(processedContent);
            const extractedColor = extractColor(colorText);
            if (extractedColor) {
                role.color = extractedColor;
            }
            break;
        }
        case 'backgroundColor': {
            // Extract and validate background color format
            const colorText = stripMarkdown(processedContent);
            const extractedColor = extractColor(colorText);
            if (extractedColor) {
                (role as any).backgroundColor = extractedColor;
            }
            break;
        }
        case 'bold':
        case 'italic':
        case 'strikethrough':
        case 'underline': {
            // Boolean style fields: check if content represents "true"
            const text = stripMarkdown(processedContent).toLowerCase().trim();
            const isTrue = text === 'true' || text === 'yes' || text === '是' || text === '真' || text === '1' || text === '✓' || text === '✅';
            if (isTrue) {
                (role as any)[fieldName] = true;
            }
            break;
        }
        case 'style': {
            // style field: attempt to parse JSON object
            const styleText = stripMarkdown(processedContent).trim();
            try {
                // Try JSON parsing
                const parsed = JSON.parse(styleText);
                if (typeof parsed === 'object' && parsed !== null) {
                    (role as any).style = parsed;
                }
            } catch {
                // Ignore if not a valid JSON object (style must be valid JSON)
                console.warn(`Invalid style format in markdown: ${styleText}`);
            }
            break;
        }
        case 'fixes':
        case 'fixs': // Compatible with old field
        case 'fix':
        case 'replacements':
        case 'replacement': {
            // Parse repair candidates: supports
            // 1) Comma/Chinese comma/ideographic comma/semicolon/space separation
            // 2) Newline separation
            const raw = stripMarkdown(processedContent);
            const fixTokens = raw.split(/[，,;；\n\r\t\s·、]+/)
                .map(t => t.trim())
                .filter(t => t.length > 0);
            if (fixTokens.length > 0) {
                (role as any).fixes = Array.from(new Set(fixTokens));
            }
            break;
        }
        case 'affiliation':
            role.affiliation = stripMarkdown(processedContent);
            break;
        case 'alias':
        case 'aliases':
            // Handle aliases: supports comma or newline separation
            const aliases = stripMarkdown(processedContent)
                .split(/[,\n]/)
                .map(alias => alias.trim())
                .filter(alias => alias !== '');
            if (aliases.length > 0) {
                (role as any).aliases = aliases;
            }
            break;
        default:
            // Other fields preserve Markdown format
            (role as any)[fieldName] = processedContent;
            break;
    }
}

/**
 * Convert relative image paths in Markdown lines to absolute paths
 */
function convertRelativeImagePaths(line: string, sourcePath: string): string {
    // Match Markdown image syntax: ![alt](path) or ![alt](path "title")
    const imageRegex = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g;

    return line.replace(imageRegex, (match, alt, imagePath, title) => {
        // Skip absolute paths, URLs, or data URIs
        if (path.isAbsolute(imagePath) || imagePath.startsWith('http://') || imagePath.startsWith('https://') || imagePath.startsWith('data:')) {
            return match;
        }

        try {
            // Get directory containing the Markdown file
            const sourceDir = path.dirname(sourcePath);
            // Resolve relative path to absolute
            const absolutePath = path.resolve(sourceDir, imagePath);
            // Convert to file:// URI recognized by VS Code
            const fileUri = vscode.Uri.file(absolutePath).toString();

            // Reconstruct image link
            if (title) {
                return `![${alt}](${fileUri} "${title}")`;
            } else {
                return `![${alt}](${fileUri})`;
            }
        } catch (error) {
            console.warn(`Failed to convert image path: ${imagePath}`, error);
            return match; // Return original content on error
        }
    });
}

/**
 * Process Markdown content, preserving format and cleaning up
 */
function processMarkdownContent(lines: string[], sourcePath?: string): string {
    if (lines.length === 0) {
        return '';
    }

    // Remove leading and trailing empty lines
    let startIndex = 0;
    let endIndex = lines.length - 1;

    while (startIndex < lines.length && lines[startIndex].trim() === '') {
        startIndex++;
    }

    while (endIndex >= 0 && lines[endIndex].trim() === '') {
        endIndex--;
    }

    if (startIndex > endIndex) {
        return '';
    }

    const contentLines = lines.slice(startIndex, endIndex + 1);

    // Handle indentation: remove common leading spaces
    const minIndent = contentLines
        .filter(line => line.trim() !== '')
        .reduce((min, line) => {
            const match = line.match(/^(\s*)/);
            const indent = match ? match[1].length : 0;
            return Math.min(min, indent);
        }, Infinity);

    let processedLines = contentLines;
    if (minIndent > 0 && minIndent !== Infinity) {
        processedLines = contentLines.map(line => {
            if (line.trim() === '') {
                return '';
            }
            return line.slice(minIndent);
        });
    }

    // Handle image paths: convert relative to absolute
    if (sourcePath) {
        processedLines = processedLines.map(line =>
            convertRelativeImagePaths(line, sourcePath)
        );
    }

    return processedLines.join('\n');
}

/**
 * Extract color value from text
 * Supports multiple formats: #RGB, #RRGGBB, #RRGGBBAA, RGB(), RGBA(), HSL(), HSLA(), HSV(), HSVA() and colors with descriptions.
 *
 * Examples:
 * - "#ff1e40" -> "#ff1e40"
 * - "#ff1e40ff" -> "#ff1e40ff"
 * - "#ff1e40 (Red)" -> "#ff1e40"
 * - "Beautiful #ff1e40 red" -> "#ff1e40"
 * - "#abc" -> "#abc"
 * - "#abcd" -> "#abcd"
 * - "rgb(255, 30, 64)" -> "rgb(255, 30, 64)"
 * - "rgba(255, 30, 64, 0.8)" -> "rgba(255, 30, 64, 0.8)"
 * - "hsl(348, 100%, 56%)" -> "hsl(348, 100%, 56%)"
 * - "hsv(348, 88%, 100%)" -> "hsv(348, 88%, 100%)"
 */
function extractColor(text: string): string | null {
    if (!text) {
        return null;
    }

    // Supported color formats (sorted by priority: match more complex formats first)
    const colorPatterns = [
        // RGB/RGBA format
        /rgba?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0?\.\d+|1(?:\.0+)?|\d+(?:\.\d+)?%?))?\s*\)/i,
        // HSL/HSLA format
        /hsla?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})%?\s*,\s*(\d{1,3})%?\s*(?:,\s*(0?\.\d+|1(?:\.0+)?|\d+(?:\.\d+)?%?))?\s*\)/i,
        // HSV/HSVA format
        /hsva?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})%?\s*,\s*(\d{1,3})%?\s*(?:,\s*(0?\.\d+|1(?:\.0+)?|\d+(?:\.\d+)?%?))?\s*\)/i,
        // HEX format
        /#[0-9A-Fa-f]{8}/, // #RRGGBBAA (8 chars, includes alpha)
        /#[0-9A-Fa-f]{6}/, // #RRGGBB (6 chars standard)
        /#[0-9A-Fa-f]{4}/, // #RGBA (4 chars, includes alpha)
        /#[0-9A-Fa-f]{3}/  // #RGB (3 chars short format)
    ];

    // Attempt matching various color formats
    for (const pattern of colorPatterns) {
        const match = text.match(pattern);
        if (match) {
            const colorValue = match[0];
            // Validate extracted color value
            if (validateColorValue(colorValue)) {
                return colorValue;
            }
        }
    }

    // If no color found, check for pure hex strings after removing non-hex chars
    const cleanText = text.replace(/[^#0-9A-Fa-f]/g, '');
    if (cleanText.startsWith('#')) {
        const hexPatterns = [
            /#[0-9A-Fa-f]{8}/, // #RRGGBBAA
            /#[0-9A-Fa-f]{6}/, // #RRGGBB
            /#[0-9A-Fa-f]{4}/, // #RGBA
            /#[0-9A-Fa-f]{3}/  // #RGB
        ];
        for (const pattern of hexPatterns) {
            if (pattern.test(cleanText)) {
                return cleanText;
            }
        }
    }

    return null;
}

/**
 * Validate color value
 */
function validateColorValue(colorValue: string): boolean {
    // HEX format validation
    if (colorValue.startsWith('#')) {
        return /^#[0-9A-Fa-f]{3,8}$/.test(colorValue);
    }

    // RGB/RGBA format validation
    if (colorValue.toLowerCase().startsWith('rgb')) {
        const rgbMatch = colorValue.match(/rgba?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(0?\.\d+|1(?:\.0+)?|\d+(?:\.\d+)?%?))?\s*\)/i);
        if (rgbMatch) {
            const [, r, g, b, a] = rgbMatch;
            const red = parseInt(r, 10);
            const green = parseInt(g, 10);
            const blue = parseInt(b, 10);

            // Check RGB values range (0-255)
            if (red < 0 || red > 255 || green < 0 || green > 255 || blue < 0 || blue > 255) {
                return false;
            }

            // Check alpha range (0-1)
            if (a !== undefined) {
                const alpha = a.endsWith('%') ? parseFloat(a) / 100 : parseFloat(a);
                if (alpha < 0 || alpha > 1) {
                    return false;
                }
            }

            return true;
        }
        return false;
    }

    // HSL/HSLA format validation
    if (colorValue.toLowerCase().startsWith('hsl')) {
        const hslMatch = colorValue.match(/hsla?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})%?\s*,\s*(\d{1,3})%?\s*(?:,\s*(0?\.\d+|1(?:\.0+)?|\d+(?:\.\d+)?%?))?\s*\)/i);
        if (hslMatch) {
            const [, h, s, l, a] = hslMatch;
            const hue = parseInt(h, 10);
            const saturation = parseInt(s, 10);
            const lightness = parseInt(l, 10);

            // Check HSL values range
            if (hue < 0 || hue > 360 || saturation < 0 || saturation > 100 || lightness < 0 || lightness > 100) {
                return false;
            }

            // Check alpha range (0-1)
            if (a !== undefined) {
                const alpha = a.endsWith('%') ? parseFloat(a) / 100 : parseFloat(a);
                if (alpha < 0 || alpha > 1) {
                    return false;
                }
            }

            return true;
        }
        return false;
    }

    // HSV/HSVA format validation
    if (colorValue.toLowerCase().startsWith('hsv')) {
        const hsvMatch = colorValue.match(/hsva?\s*\(\s*(\d{1,3})\s*,\s*(\d{1,3})%?\s*,\s*(\d{1,3})%?\s*(?:,\s*(0?\.\d+|1(?:\.0+)?|\d+(?:\.\d+)?%?))?\s*\)/i);
        if (hsvMatch) {
            const [, h, s, v, a] = hsvMatch;
            const hue = parseInt(h, 10);
            const saturation = parseInt(s, 10);
            const value = parseInt(v, 10);

            // Check HSV values range
            if (hue < 0 || hue > 360 || saturation < 0 || saturation > 100 || value < 0 || value > 100) {
                return false;
            }

            // Check alpha range (0-1)
            if (a !== undefined) {
                const alpha = a.endsWith('%') ? parseFloat(a) / 100 : parseFloat(a);
                if (alpha < 0 || alpha > 1) {
                    return false;
                }
            }

            return true;
        }
        return false;
    }

    return false;
}

/**
 * Strips Markdown formatting, returning plain text
 */
function stripMarkdown(text: string): string {
    return text
        // Remove header markers
        .replace(/^#{1,6}\s+/gm, '')
        // Remove bold and italic
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/_([^_]+)_/g, '$1')
        // Remove code blocks
        .replace(/```[\s\S]*?```/g, '')
        .replace(/`([^`]+)`/g, '$1')
        // Remove links
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        // Remove images
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
        // Remove standard list markers (Markdown)
        .replace(/^[\s]*[-*+]\s+/gm, '')
        .replace(/^[\s]*\d+\.\s+/gm, '')
        // Remove Unicode list symbols (• ◦ ▪ ▫ ‣ ⁃ ∙, etc.)
        .replace(/^[\s]*[•◦▪▫‣⁃∙▸▹▻►⋆★☆♦♧♠♣♡♢]\s*/gm, '')
        // Remove Chinese list markers
        .replace(/^[\s]*[一二三四五六七八九十]+[、．]\s*/gm, '')
        .replace(/^[\s]*\d+[、．]\s*/gm, '')
        .replace(/^[\s]*[（(]\d+[）)]\s*/gm, '')
        .replace(/^[\s]*[（(][一二三四五六七八九十]+[）)]\s*/gm, '')
        // Remove blockquote markers
        .replace(/^>\s*/gm, '')
        // Clean up redundant whitespace
        .replace(/\n\s*\n/g, '\n')
        .trim();
}

/**
 * Finalize character object construction
 */
function finalizeRole(role: Partial<Role>, roles: Role[], filePath: string, packagePath: string, defaultType: string): void {
    if (!role.name) {
        return;
    }

    const finalRole: Role = {
        name: role.name,
        type: role.type || defaultType,
        description: role.description,
        color: role.color,
        affiliation: role.affiliation,
        packagePath,
        sourcePath: filePath,
        ...role // Includes all other extension fields
    };

    roles.push(finalRole);
}

/**
 * Generate Markdown character template
 */
// Template migration: now provided by templates/templateGenerators
export { generateMarkdownTemplate } from '../../templates/templateGenerators';

/**
 * Validate if filename meets requirements
 */
export function validateMarkdownFileName(fileName: string, roleType: string): boolean {
    const keywords: { [key: string]: string[] } = {
        '角色': ['character', 'role', 'gallery', '角色', '人物'],
        '敏感词': ['sensitive', 'word', '敏感', '敏感词'],
        '词汇': ['vocabulary', 'vocab', 'term', '词汇', '术语']
    };

    const fileKeywords = keywords[roleType] || [];
    const lowerFileName = fileName.toLowerCase();

    return fileKeywords.some((keyword: string) => lowerFileName.includes(keyword.toLowerCase()));
}

/**
 * Generate default filename
 */
export function generateDefaultFileName(roleType: string): string {
    const defaultNames: { [key: string]: string } = {
        '角色': 'character-gallery',
        '敏感词': 'sensitive-words',
        '词汇': 'vocabulary'
    };

    return defaultNames[roleType] || 'character-gallery';
}

/**
 * Get extension fields of a character (excluding base fields)
 */
export function getExtensionFields(role: Role): Array<[string, any]> {
    const baseFields = new Set(['name', 'description', 'type', 'color', 'affiliation', 'aliases', 'fixes', 'packagePath', 'sourcePath']);
    const extensionFields: Array<[string, any]> = [];

    for (const [key, value] of Object.entries(role)) {
        if (!baseFields.has(key) && value !== undefined && value !== null && value !== '') {
            extensionFields.push([key, value]);
        }
    }

    return extensionFields;
}

/**
 * Generate custom filename
 */
export function generateCustomFileName(customName: string, roleType: string): string {
    const keywords: { [key: string]: string } = {
        '角色': 'character',
        '敏感词': 'sensitive',
        '词汇': 'vocabulary'
    };

    const keyword = keywords[roleType] || 'character';

    // Clean custom name
    const cleanName = customName
        .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');

    return `${cleanName}_${keyword}`;
}
