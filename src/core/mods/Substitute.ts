import type { SceneSpan } from './Contract';

/** Tokens accepted in authored mod text. Case matters for the pronoun forms. */
export const SUBSTITUTION_TOKENS = [
    'name', 'he', 'him', 'his', 'He', 'Him', 'His', 'day', 'sender', 'note',
] as const;
export type SubstitutionToken = typeof SUBSTITUTION_TOKENS[number];

const TOKENS: ReadonlySet<string> = new Set(SUBSTITUTION_TOKENS);
const HOLDER_PREFIX = 'holder:';
const STAMP_ID = /^[a-z][a-z0-9_-]*$/;
export const MAX_NAME_LENGTH = 30;
export const MAX_RENDERED_LINE = 260;

export interface SubstitutionRules {
    /** False for shared text such as news, which may only use {day} and {holder:<stamp>}. */
    allowPlayerTokens?: boolean;
    /** Declared stamp IDs that {holder:<stamp>} tokens may reference. */
    stamps?: readonly string[];
    /** Name used in errors when a shared text token is rejected. */
    label?: string;
}

export interface SubstitutionContext {
    name?: string;
    sex?: string;
    day?: number;
    holder?: (stamp: string) => string;
    /** Sender display name for a receive scene; empty outside one. */
    sender?: string;
    /** Stored beacon note for a receive scene; empty outside one. */
    note?: string;
}

/** Remove LORD markup and control characters from a literal substituted value. */
export function sanitizeLiteral(value: string): string {
    // eslint-disable-next-line no-control-regex
    return value.replace(/[`\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '');
}

/** Trim, remove markup and control characters, and cap the player display name. */
export function sanitizeName(name: string): string {
    // eslint-disable-next-line no-control-regex
    const cleaned = name.trim().replace(/[`\u0000-\u001f\u007f-\u009f\u2028\u2029{}]/g, '');
    return Array.from(cleaned).slice(0, MAX_NAME_LENGTH).join('');
}

type ParsedToken = { kind: 'token'; token: SubstitutionToken } | { kind: 'holder'; stamp: string };

function parseToken(token: string): ParsedToken | undefined {
    if (TOKENS.has(token)) return { kind: 'token', token: token as SubstitutionToken };
    if (token.startsWith(HOLDER_PREFIX)) {
        const stamp = token.slice(HOLDER_PREFIX.length);
        if (STAMP_ID.test(stamp) && stamp.length <= 48) return { kind: 'holder', stamp };
    }
    return undefined;
}

/** Return whether authored text contains a valid {holder:<stamp>} token. */
export function usesHolderToken(text: string): boolean {
    for (let index = 0; index < text.length; index++) {
        if (text[index] !== '{') continue;
        if (text[index + 1] === '{') {
            index++;
            continue;
        }
        const end = text.indexOf('}', index + 1);
        if (end < 0) return false;
        const parsed = parseToken(text.slice(index + 1, end));
        if (parsed?.kind === 'holder') return true;
        index = end;
    }
    return false;
}

/** Return the first brace syntax error, or undefined when the authored text is valid. */
export function validateSubstitutions(text: string, rules?: SubstitutionRules): string | undefined {
    const allowPlayer = rules?.allowPlayerTokens !== false;
    const label = rules?.label ?? 'Shared';
    for (let index = 0; index < text.length; index++) {
        if (text[index] !== '{') continue;
        if (text[index + 1] === '{') {
            index++;
            continue;
        }
        const end = text.indexOf('}', index + 1);
        if (end < 0) return 'Unclosed brace (write {{ for a literal brace)';
        const token = text.slice(index + 1, end);
        const parsed = parseToken(token);
        if (!parsed) return 'Unknown substitution token {' + token + '}';
        if (parsed.kind === 'token') {
            if (!allowPlayer && parsed.token !== 'day') {
                return label + ' text only allows {day} and {holder:<stamp>}, not {' + token + '}';
            }
        } else if (rules?.stamps && !rules.stamps.includes(parsed.stamp)) {
            return 'Unknown stamp ' + parsed.stamp;
        }
        index = end;
    }
    return undefined;
}

type Part = { literal: string } | { token: SubstitutionToken } | { holder: string };

function parseParts(text: string): Part[] {
    const parts: Part[] = [];
    let literal = '';
    const flush = (): void => {
        if (literal) {
            parts.push({ literal });
            literal = '';
        }
    };
    for (let index = 0; index < text.length; index++) {
        const ch = text[index];
        if (ch !== '{') {
            literal += ch;
            continue;
        }
        if (text[index + 1] === '{') {
            literal += '{';
            index++;
            continue;
        }
        const end = text.indexOf('}', index + 1);
        if (end < 0) {
            literal += ch;
            continue;
        }
        const token = text.slice(index + 1, end);
        const parsed = parseToken(token);
        if (parsed?.kind === 'token') {
            flush();
            parts.push({ token: parsed.token });
        } else if (parsed?.kind === 'holder') {
            flush();
            parts.push({ holder: parsed.stamp });
        } else {
            literal += text.slice(index, end + 1);
        }
        index = end;
    }
    flush();
    return parts;
}

function lengthOf(text: string): number {
    return Array.from(text).length;
}

function tokenValues(context: SubstitutionContext | undefined): Record<SubstitutionToken, string> {
    if (!context) {
        return {
            name: '', he: '', him: '', his: '', He: '', Him: '', His: '', day: '',
            sender: '', note: '',
        };
    }
    const male = context.sex === 'M';
    return {
        name: sanitizeName(context.name ?? ''),
        he: male ? 'he' : 'she',
        him: male ? 'him' : 'her',
        his: male ? 'his' : 'her',
        He: male ? 'He' : 'She',
        Him: male ? 'Him' : 'Her',
        His: male ? 'His' : 'Her',
        day: typeof context.day === 'number' && Number.isFinite(context.day) ? String(context.day) : '',
        sender: sanitizeName(context.sender ?? ''),
        note: sanitizeLiteral(context.note ?? ''),
    };
}

function holderResolver(context: SubstitutionContext | undefined): (stamp: string) => string {
    const cache = new Map<string, string>();
    return (stamp: string): string => {
        let value = cache.get(stamp);
        if (value === undefined) {
            value = sanitizeName(context?.holder?.(stamp) ?? '');
            cache.set(stamp, value);
        }
        return value;
    };
}

function partText(
    part: Part, values: Record<SubstitutionToken, string>, holder: (stamp: string) => string,
): string {
    if ('literal' in part) return part.literal;
    if ('token' in part) return values[part.token];
    return holder(part.holder);
}

function budgetFor(
    groups: readonly Part[][], values: Record<SubstitutionToken, string>,
    holder: (stamp: string) => string, limit = MAX_RENDERED_LINE,
): number {
    let literal = 0;
    let total = 0;
    for (const parts of groups) {
        for (const part of parts) {
            const length = lengthOf(partText(part, values, holder));
            if ('literal' in part) literal += length;
            total += length;
        }
    }
    if (total <= limit) return Infinity;
    return Math.max(0, limit - literal);
}

function renderParts(
    parts: readonly Part[], values: Record<SubstitutionToken, string>,
    holder: (stamp: string) => string, budget: number,
): { text: string; remaining: number } {
    let text = '';
    let remaining = budget;
    for (const part of parts) {
        if ('literal' in part) {
            text += part.literal;
            continue;
        }
        const characters = Array.from(partText(part, values, holder));
        const take = Math.min(characters.length, remaining);
        if (take > 0) text += characters.slice(0, take).join('');
        if (remaining !== Infinity) remaining -= take;
    }
    return { text, remaining };
}

/** Replace substitution tokens in one authored string. Values are never rescanned for tokens. */
export function substitute(text: string, context?: SubstitutionContext, maxLength = MAX_RENDERED_LINE): string {
    const values = tokenValues(context);
    const holder = holderResolver(context);
    const parts = parseParts(text);
    return renderParts(parts, values, holder, budgetFor([parts], values, holder, maxLength)).text;
}

/** Replace tokens across a styled line while keeping the total rendered width bounded. */
export function substituteSpans(spans: readonly SceneSpan[], context?: SubstitutionContext): SceneSpan[] {
    const values = tokenValues(context);
    const holder = holderResolver(context);
    const parsed = spans.map(span => parseParts(span.text));
    let remaining = budgetFor(parsed, values, holder);
    return spans.map((span, index) => {
        const rendered = renderParts(parsed[index], values, holder, remaining);
        remaining = rendered.remaining;
        return { ...span, text: rendered.text };
    });
}
