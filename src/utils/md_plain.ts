// md_plain.ts
// Zero-dependency Markdown → Plain Text; returns combined text and "block first line" mapping for scroll alignment
export function mdToPlainText(src: string): { text: string; blocks: { srcLine: number; text: string }[] } {
    const lines = src.split(/\r?\n/);
    const blocks: { srcLine: number; text: string }[] = [];
    let i = 0;
    const refDefs = collectRefDefinitions(lines);

    const pushBlock = (start: number, text: string) =>
        blocks.push({ srcLine: start, text: text.replace(/\s+$/, '') });

    while (i < lines.length) {
        const line = lines[i];

        // Reference-style link definition: keep line mapping but drop content
        if (isReferenceDefinitionLine(line)) {
            pushBlock(i, '');
            i++;
            continue;
        }

        // 1) Fenced code block ```lang / ~~~
        const fence = line.match(/^(```+|~~~+)\s*(\w+)?\s*$/);
        if (fence) {
            const start = i;
            const mark = fence[1];
            i++;
            const buf: string[] = [];
            while (i < lines.length && !new RegExp(`^${mark}\\s*$`).test(lines[i])) {
                buf.push(lines[i]);
                i++;
            }
            if (i < lines.length) { i++; } // skip closing
            pushBlock(start, buf.join('\n'));
            continue;
        }

        // 2) ATX Heading
        const atx = line.match(/^(#{1,6})\s*(.+?)\s*#*\s*$/);
        if (atx) {
            pushBlock(i, stripInline(atx[2], refDefs));
            i++;
            continue;
        }

        // 3) Setext Heading
        if (i + 1 < lines.length && /^\s*[-=]{3,}\s*$/.test(lines[i + 1])) {
            pushBlock(i, stripInline(line, refDefs));
            i += 2;
            continue;
        }

        // 4) Blockquote
        if (/^\s*>/.test(line)) {
            const start = i;
            const buf: string[] = [];
            while (i < lines.length && /^\s*>/.test(lines[i])) {
                buf.push(lines[i].replace(/^\s*>+\s?/, ''));
                i++;
            }
            pushBlock(start, stripInline(buf.join('\n'), refDefs));
            continue;
        }

        // 5) List (unordered/ordered/task)
        if (/^\s*([*+\-]|\d+\.)\s+/.test(line)) {
            const start = i;
            const buf: string[] = [];
            while (i < lines.length && /^\s*([*+\-]|\d+\.)\s+/.test(lines[i])) {
                const li = lines[i]
                    .replace(/^\s*(?:\d+\.|[*+\-])\s+/, '')
                    .replace(/^\[([ xX])\]\s+/, (_m, g1) => (g1 === 'x' || g1 === 'X') ? '[x] ' : '[ ] ');
                buf.push(li);
                i++;
            }
            pushBlock(start, stripInline(buf.join('\n'), refDefs));
            continue;
        }

        // 6) Table (Simplified handling)
        if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*[-:| ]+\|[-:| ]+\s*\|?\s*$/.test(lines[i + 1])) {
            const start = i;
            const buf: string[] = [];
            buf.push(stripTableRow(line, refDefs));
            i += 2; // skip separator
            while (i < lines.length && /\|/.test(lines[i])) {
                buf.push(stripTableRow(lines[i], refDefs));
                i++;
            }
            pushBlock(start, buf.join('\n'));
            continue;
        }

        // 7) Horizontal rule
        if (/^\s*([-*_]\s*){3,}\s*$/.test(line)) {
            pushBlock(i, ''); // Do not output separator text
            i++;
            continue;
        }

        // 8) Paragraph / Continuous non-empty lines OR empty line: treat empty lines as separate empty blocks
        const start = i;
        const buf: string[] = [];
        while (i < lines.length && lines[i].trim() !== '') {
            if (/^(```+|~~~+)\s*\w*\s*$/.test(lines[i]) || /^\s*>/.test(lines[i]) || /^\s*([*+\-]|\d+\.)\s+/.test(lines[i])) { break; }
            buf.push(lines[i]);
            i++;
        }
        if (buf.length) {
            // Push paragraph block
            pushBlock(start, stripInline(buf.join('\n'), refDefs));
            // Keep empty lines after paragraph, each as a separate empty block
            while (i < lines.length && lines[i].trim() === '') {
                pushBlock(i, '');
                i++;
            }
            continue;
        } else {
            // Current is empty line: save each consecutive line as a separate empty block
            while (i < lines.length && lines[i].trim() === '') {
                pushBlock(i, '');
                i++;
            }
            continue;
        }
    }
    // Connect blocks with single newline; original empty line counts are accurately preserved as they are represented by empty blocks
    const text = blocks.map(b => b.text).join('\n');
    return { text, blocks };
}

/* —— Inline Processing: strip emphasis/links/images/inline code/tags/entities —— */
export function stripInline(s: string, refDefs?: Set<string>): string {
    let t = s;

    const formatImageText = (alt?: string) => {
        const text = (alt || '').trim();
        return text ? `[image: ${text}]` : '[image]';
    };

    // Inline code
    t = t.replace(/`([^`]+)`/g, '$1');

    // Link [text](url) → text; keep bare links (http...)
    t = t.replace(/\[([^\]]*?)\]\(([^)]+)\)/g, (_m, a1) => a1 || '');
    // Image ![alt](src) → alt
    t = t.replace(/!\[([^\]]*?)\]\([^)]+\)/g, (_m, a1) => formatImageText(a1));
    // Reference-style image ![alt][id] → alt
    t = t.replace(/!\[([^\]]*?)\]\s*\[[^\]]*?\]/g, (_m, a1) => formatImageText(a1));
    // Reference-style link [text][id] / [text][] → text
    t = t.replace(/\[([^\]]+?)\]\s*\[[^\]]*?\]/g, (_m, a1) => a1 || '');
    // Shortcut reference link [text] (only if defined)
    if (refDefs && refDefs.size) {
        t = t.replace(/\[([^\]]+?)\](?!\()/g, (m, a1) => {
            const key = normalizeRefLabel(a1);
            return refDefs.has(key) ? a1 : m;
        });
    }
    // Autolink <https://...> or <mailto:...>
    t = t.replace(/<((?:https?:\/\/|mailto:)[^>]+)>/gi, '$1');

    // Bold / Italic
    t = t.replace(/(\*\*|__)(.*?)\1/g, '$2');
    t = t.replace(/(\*|_)(.*?)\1/g, '$2');

    // Remove HTML tags (keep content)
    t = t.replace(/<\/?[^>]+>/g, '');

    // Entities
    t = t.replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, '\'');

    // Trailing whitespace
    return t.replace(/[ \t]+$/gm, '');
}

export function stripTableRow(line: string, refDefs?: Set<string>): string {
    const cells = line.trim()
        .replace(/^\||\|$/g, '')
        .split('|')
        .map(c => stripInline(c.trim(), refDefs));
    return cells.join('\t'); // Join columns with tabs
}

function normalizeRefLabel(label: string): string {
    return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

function collectRefDefinitions(lines: string[]): Set<string> {
    const defs = new Set<string>();
    for (const line of lines) {
        const m = line.match(/^\s*\[([^\]]+)\]\s*:\s*\S+/);
        if (m) {
            defs.add(normalizeRefLabel(m[1]));
        }
    }
    return defs;
}

function isReferenceDefinitionLine(line: string): boolean {
    return /^\s*\[[^\]]+\]\s*:\s*\S+/.test(line);
}
