import { MAX_TEXT_BYTES } from '../../mods/Validate';

interface Token {
    value: string;
    column: number;
    quoted: boolean;
}

/** One directive. Columns are one-based offsets in the original line. */
export class Line {
    private cursor = 0;

    constructor(readonly source: string, readonly number: number, readonly raw: string,
        private tokens: Token[], readonly display = false) {}

    get name(): string { return this.tokens[0]?.value.toLowerCase() ?? ''; }
    get more(): boolean { return this.cursor < this.tokens.length; }
    get quoted(): boolean { return this.tokens[this.cursor]?.quoted ?? false; }
    peek(): string | undefined { return this.tokens[this.cursor]?.value; }
    get column(): number { return this.tokens[this.cursor]?.column ?? this.raw.length + 1; }

    fail(message: string, column = this.tokens[0]?.column ?? 1): never {
        throw new Error(this.source + ':' + this.number + ':' + column + ': ' + message);
    }

    /** Source location of the directive for operator-facing messages. */
    location(): string {
        return this.source + ':' + this.number + ':' + (this.tokens[0]?.column ?? 1);
    }

    accept(keyword: string): boolean {
        if (this.quoted || this.tokens[this.cursor]?.value.toUpperCase() !== keyword.toUpperCase()) return false;
        this.cursor++;
        return true;
    }

    expect(keyword: string): void {
        if (!this.accept(keyword)) this.fail('Expected ' + keyword, this.column);
    }

    word(): string {
        if (!this.more || this.quoted) this.fail('Expected a word', this.column);
        return this.tokens[this.cursor++].value;
    }

    text(): string {
        if (!this.quoted) this.fail('Expected quoted text', this.column);
        return this.tokens[this.cursor++].value;
    }

    numeric(): number {
        const column = this.column;
        const token = this.word();
        if (!/^-?\d+(?:\.\d+)?$/.test(token) || !Number.isFinite(Number(token))) this.fail('Expected a number', column);
        return Number(token);
    }

    scalar(): boolean | number {
        if (this.accept('TRUE')) return true;
        if (this.accept('FALSE')) return false;
        return this.numeric();
    }

    finish(): void {
        if (this.more) this.fail('Unexpected argument', this.column);
    }
}

export function scan(source: string, input: string | Buffer): Line[] {
    if (Buffer.byteLength(input) > MAX_TEXT_BYTES) throw new Error(source + ': Lady source exceeds 256 KiB');
    let content: string;
    try {
        content = typeof input === 'string' ? input.replace(/^\uFEFF/, '') : new TextDecoder('utf-8', { fatal: true }).decode(input);
    } catch {
        throw new Error(source + ': Invalid UTF-8');
    }

    const lines: Line[] = [];
    let display: Line | undefined;
    for (const [index, raw] of content.split(/\r?\n/).entries()) {
        const number = index + 1;
        const control = raw.search(/[\x00-\x08\x0a-\x1f\x7f-\x9f\u2028\u2029]/); // eslint-disable-line no-control-regex
        if (control >= 0) throw new Error(source + ':' + number + ':' + (control + 1) + ': Invalid control character');
        if (display && raw.trim().toLowerCase() !== '@enddisplay') {
            lines.push(new Line(source, number, raw, [], true));
            continue;
        }
        if (!display && raw.trim().toLowerCase() === '@enddisplay') {
            throw new Error(source + ':' + number + ':1: Unexpected @enddisplay');
        }
        if (!raw.trim() || raw.trimStart().startsWith(';')) continue;
        const tokens: Token[] = [];
        const line = new Line(source, number, raw, tokens);
        const lex = /\s+|"((?:[^"\\]|\\["\\])*)"|>=|<=|<>|[=<>(),]|[^\s"=<>(),]+/gy;
        while (lex.lastIndex < raw.length) {
            const start = lex.lastIndex;
            const match = lex.exec(raw);
            if (!match) return line.fail('Invalid quoted string or escape', start + 1);
            if (!match[0].trim()) continue;
            if (tokens.length >= 512) line.fail('Too many tokens in directive', start + 1);
            tokens.push({ value: match[1]?.replace(/\\(["\\])/g, '$1') ?? match[0], column: start + 1, quoted: match[1] !== undefined });
        }
        if (line.quoted || !line.name.startsWith('@')) line.fail('Expected a directive');
        if (line.name === '@display') display = line;
        else if (line.name === '@enddisplay') display = undefined;
        lines.push(line);
    }
    if (display) display.fail('Missing @enddisplay');
    return lines;
}
