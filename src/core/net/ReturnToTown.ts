/**
 * Prompt-driven return to town.
 *
 * A realtime notification can arrive while the player is looking at a menu or
 * sub-screen. Instead of trying to unwind game code mid-action, the caller
 * feeds the current prompt through this helper to choose the same key a player
 * would press to back out. Prompts that own an active fight, duel, wager or
 * composer are left alone.
 */

export interface ReturnPrompt {
    promptId: string;
    options?: ReadonlyArray<{ key: string; label?: string }>;
    inputMode?: string;
    source?: string;
}

const TOP_LEVEL_RETURN_MENUS = new Set([
    'forest_menu',
    'slaughter_menu',
    'inn_menu',
    'darkcloak_menu',
    'bank_menu',
    'king_arthurs_menu',
    'abduls_armour_menu',
    'healers_menu',
    'turgons_menu',
]);

export function returnKeyForPrompt(prompt: ReturnPrompt | null | undefined): string | null {
    if (!prompt || prompt.source === 'module' || (prompt.inputMode ?? 'key') !== 'key') return null;
    // Only known menu commands are safe. Even Escape or a generic No can
    // commit an editor or answer an unrelated question.
    if (prompt.promptId === 'main_menu') return '\r';
    const key = prompt.promptId === 'other_places' ? 'Q' : TOP_LEVEL_RETURN_MENUS.has(prompt.promptId) ? 'R' : null;
    return key && prompt.options?.some(option => option.key === key) ? key : null;
}
