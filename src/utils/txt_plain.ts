// txt_plain.ts
// Chunks plain text by paragraphs/empty lines, preserving original empty line counts (each empty line as an independent block).
// Return format is compatible with mdToPlainText: { text, blocks: { srcLine, text }[] }

export function txtToPlainText(src: string): { text: string; blocks: { srcLine: number; text: string }[] } {
    const lines = src.split(/\r?\n/);
    const blocks: { srcLine: number; text: string }[] = [];
    let i = 0;

    const pushBlock = (start: number, text: string) => {
        // Strip trailing spaces but preserve intra-paragraph newlines
        blocks.push({ srcLine: start, text: text.replace(/[ \t]+$/gm, '') });
    };

    while (i < lines.length) {
        // Empty line -> separate empty block (preserve count)
        if (lines[i].trim() === '') {
            pushBlock(i, '');
            i++;
            continue;
        }

        // Consecutive non-empty lines form a paragraph block
        const start = i;
        const buf: string[] = [];
        while (i < lines.length && lines[i].trim() !== '') {
            buf.push(lines[i].replace(/[ \t]+$/u, ''));
            i++;
        }
        if (buf.length) {
            pushBlock(start, buf.join('\n'));
        }
    }

    // Connect blocks with single newlines; empty blocks cause consecutive newlines, preserving original spacing.
    const text = blocks.map(b => b.text).join('\n');
    return { text, blocks };
}

// Compatibility aliases and default export
export const txt_plain = txtToPlainText;
export default txtToPlainText;
