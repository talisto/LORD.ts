import { dispStr } from '@lordts/util/Util';
import { stripBacktickCodes } from '@lordts/util/Backtick';

export type SessionActivityCategory =
    | 'session'
    | 'account'
    | 'pvp'
    | 'death'
    | 'mail'
    | 'combat'
    | 'player'
    | 'economy'
    | 'social'
    | 'system';

/** Plain, admin-safe description of one notable game action. */
export interface SessionActivityInput {
    category: SessionActivityCategory;
    type: string;
    actor?: string;
    target?: string;
    summary: string;
    details?: Record<string, unknown>;
    timestamp?: string;
}

function replaceControlCharacters(value: string): string {
    let result = '';
    for (const character of value) {
        const code = character.charCodeAt(0);
        result += code < 32 || code === 127 ? ' ' : character;
    }
    return result;
}

/** Strip LORD colour codes and control characters from a displayed name. */
export function activityName(value: unknown): string {
    if (typeof value !== 'string') return '';
    return replaceControlCharacters(stripBacktickCodes(dispStr(value)))
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 64);
}

/** Keep activity summaries single-line and reasonably short. */
export function activityText(value: string, maxLength: number = 500): string {
    return replaceControlCharacters(value)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLength);
}
