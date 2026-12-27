import type IO from '../io/IO';
import type { RipPanel, SceneColor, SceneLine, SceneSpan, SceneTextLine } from './Contract';

// LORD's CGA foreground codes in palette order.
export const INKS = '^1234567890!@#$%';
const ESC = '\x1b';
const ANSI_ART_TOKEN = new RegExp(ESC + String.raw`\[([0-9;]+)m|[ -_a-~]+|[\s\S]`, 'gu');
const ANSI_TO_CGA = [0, 4, 2, 6, 1, 5, 3, 7];
export const SCENE_COLORS: Record<SceneColor, number> = {
    blue: 1, green: 2, cyan: 3, red: 4, magenta: 5, gold: 6, white: 7,
};

export interface AnsiSceneArt {
    readonly width: number;
    readonly lines: readonly string[];
}

function fileLines(bytes: Buffer): string[] {
    return bytes.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/);
}

/** Translate a static ASCII picture's foreground SGR into the game's own colors. */
export function parseAnsiSceneArt(bytes: Buffer): AnsiSceneArt {
    const lines = fileLines(bytes);
    if (lines.length > 24) throw new Error('ANSI artwork may have up to 24 rows');
    let width = 0;
    let foreground = 7;
    let bright = false;
    let bold = false;
    const rendered = lines.map(line => {
        let columns = 0;
        let text = '`' + INKS[foreground + (bold || bright ? 8 : 0)];
        for (const match of line.matchAll(ANSI_ART_TOKEN)) {
            if (match[1]) {
                for (const value of match[1].split(';')) {
                    const code = Number(value);
                    if (value === '0') {
                        foreground = 7;
                        bright = bold = false;
                    } else if (value === '1' || value === '22') {
                        bold = code === 1;
                    } else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) {
                        foreground = ANSI_TO_CGA[code % 10];
                        bright = code >= 90;
                    } else {
                        throw new Error('ANSI artwork supports only foreground color, bold and reset');
                    }
                }
                text += '`' + INKS[foreground + (bold || bright ? 8 : 0)];
            } else {
                if (!/^[ -_a-~]+$/.test(match[0])) throw new Error('Invalid character or escape in ANSI artwork');
                text += match[0];
                columns += match[0].length;
            }
        }
        width = Math.max(width, columns);
        return text + '`7';
    });
    if (!width || width > 78) throw new Error('ANSI artwork must be 1 to 78 columns wide');
    return { width, lines: rendered };
}

/** Convert LORD display text with foreground color codes into a scene line. */
export function displaySceneLine(text: string): SceneTextLine {
    if (!text.includes('\x60')) return text || ' ';
    const spans: SceneSpan[] = [];
    const parts = text.split('\x60');
    if (parts[0]) spans.push({ text: parts[0] });
    for (const part of parts.slice(1)) {
        const ink = INKS.indexOf(part[0]);
        if (!part || ink < 0 || ink % 8 === 0) throw new Error('Unsupported LORD color or control code');
        if (part.length > 1) {
            const color = (Object.keys(SCENE_COLORS) as SceneColor[]).find(key => SCENE_COLORS[key] === ink % 8);
            const style = ink === 7 ? {} : { color, ...(ink > 8 ? { bold: true } : {}) };
            spans.push({ text: part.slice(1), ...style });
        }
    }
    if (!spans.length) throw new Error('Display line contains no text');
    return { spans };
}

export const RIP_ART_WIDTH = 640;
export const RIP_PANEL_HEIGHT: Readonly<Record<RipPanel, number>> = { default: 104, tall: 196 };
const RIP_DRAW = /^(?:c[0-9A-F]{2}|S01[0-9A-F]{2}|[LRB][0-9A-Z]{8}|C[0-9A-Z]{6}|@[0-9A-Z]{4}[ A-Za-z0-9.,:()!'?+/-]{1,56})$/;

/** Accept drawing only. The engine owns resets, windows and clickable input. */
export function parseRipSceneArt(bytes: Buffer, panel: RipPanel = 'default'): readonly string[] {
    const lines = fileLines(bytes);
    const height = RIP_PANEL_HEIGHT[panel];
    if (lines.length > 128) throw new Error('RIP artwork may have up to 128 lines');
    for (const line of lines) {
        if (!line.startsWith('!|') || line.length > 120 || /[`\\^]/.test(line)) throw new Error('Invalid RIP drawing line');
        for (const command of line.slice(2).split('|')) {
            if (!RIP_DRAW.test(command)) throw new Error('Unsupported RIP drawing command');
            const type = command[0];
            const values = command.slice(1, type === '@' ? 5 : undefined).match(/../g)?.map(pair => parseInt(pair, 36)) ?? [];
            const [x, y, endX, endY] = values;
            if (type === 'c' || type === 'S') {
                if (values.at(-1)! > 15) throw new Error('RIP artwork color must be between 00 and 0F');
            } else if (x >= RIP_ART_WIDTH || y >= height || (type === 'C'
                ? x - endX < 0 || x + endX >= RIP_ART_WIDTH || y - endX < 0 || y + endX >= height
                : type === '@' ? x + command.slice(5).length * 8 > RIP_ART_WIDTH || y + 8 > height
                    : endX >= RIP_ART_WIDTH || endY >= height)) {
                throw new Error('RIP drawing is outside the 640 x ' + height + ' artwork area');
            }
        }
    }
    return lines;
}

function ripPair(value: number): string {
    return value.toString(36).toUpperCase().padStart(2, '0');
}

// Tall panel pixel budget on the 640 x 350 RIP screen (25 rows of 14 pixels):
// - rows 0-13 (y 0-195): artwork, up to 640 x 196 pixels.
// - rows 14-15 (y 196-223): buttons, 50 x 16 pixels plus bevel and recess,
//   anchored at y 201 so their visible extent stays inside y 196-221.
// - row 15 bottom: frame top at y 222; frame bottom at y 349.
// - rows 16-24 (y 224-349): 9 x 14 pixel text window, 74 columns wide.
// Default panel retains the original 104 pixel art area, frame and 24 x 8
// pixel text window.
export function modRipPanel(art: readonly string[], keys: readonly string[], panel: RipPanel = 'default'): string[] {
    const pairs = keys.filter(key => key === '\r' || /^[A-Z0-9]$/.test(key));
    const first = Math.floor((640 - pairs.length * 70) / 2);
    const buttonY = panel === 'tall' ? '5L' : '8T';
    const buttons = pairs.map((key, index) => {
        const x = ripPair(first + index * 70 + 10);
        const label = key === '\r' ? 'Next' : key;
        const command = key === '\r' ? '^M' : key;
        return '!|1U' + x + buttonY + '00000000<>' + label + '<>' + command;
    });
    if (panel === 'tall') {
        return [
            '!|1K|*|W00|Y00000100',
            ...art,
            '!|c06|R0F66HC9P',
            '!|1B1E0G020QPE03080F0F080700000F0700001E',
            ...buttons,
            '!|w030G240O02|#|#|#',
        ];
    }
    return [
        '!|1K|*|W00|Y00000100',
        ...art,
        '!|c06|R0F2XHC8J',
        '!|1B1E0G020QPE03080F0F080700000F0700001E',
        ...buttons,
        // 74 x 24 cells at 8 x 8 pixels, inset from the header and choices.
        '!|w030E241100|#|#|#',
    ];
}

export async function writeSceneLine(io: IO, line: SceneLine): Promise<void> {
    if (typeof line === 'string') {
        await io.lln(line);
    } else if ('divider' in line) {
        await io.lln(io.divider(0, '`6') + '`7', 0);
    } else if ('spans' in line) {
        const text = line.spans.map(span => {
            const color = SCENE_COLORS[span.color ?? 'white'] + (span.bold ? 8 : 0);
            return '`' + INKS[color] + span.text;
        }).join('');
        await io.lln(text + '`7');
    } else {
        await writeSceneLine(io, displaySceneLine(line.any[0] ?? ''));
    }
}
