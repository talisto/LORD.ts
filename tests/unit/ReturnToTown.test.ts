import { returnKeyForPrompt } from '@lordts/core/net/ReturnToTown';

const prompt = (promptId: string, options: Array<{ key: string; label?: string }> = [], inputMode?: string) => ({
    promptId,
    options,
    ...(inputMode ? { inputMode } : {}),
});

describe('returnKeyForPrompt', () => {
    test('backs out through the stock location menus to town', () => {
        expect(returnKeyForPrompt(prompt('forest_menu', [
            { key: 'L', label: 'Look for Something to Kill' },
            { key: 'R', label: 'Return to Town' },
        ]))).toBe('R');
        expect(returnKeyForPrompt(prompt('slaughter_menu', [
            { key: 'S', label: 'Search for player' },
            { key: 'R', label: 'Return' },
        ]))).toBe('R');
        expect(returnKeyForPrompt(prompt('inn_menu', [{ key: 'R', label: 'Return' }]))).toBe('R');
        expect(returnKeyForPrompt(prompt('other_places', [
            { key: '1', label: 'Cave' },
            { key: 'Q', label: 'Quit' },
        ]))).toBe('Q');
        expect(returnKeyForPrompt(prompt('main_menu'))).toBe('\r');
    });

    test('never answers unknown questions, skips pauses, or submits an editor', () => {
        for (const id of ['attack_player_confirm', 'answer_mail_confirm', 'unknown', 'mail_contact_action']) {
            expect(returnKeyForPrompt(prompt(id, [
                { key: 'N', label: 'No' }, { key: 'R', label: 'Return' },
            ]))).toBeNull();
        }
        for (const id of ['find_player_name', 'dirt_inscription', 'forest_menu']) {
            expect(returnKeyForPrompt(prompt(id, [{ key: 'R' }], 'line'))).toBeNull();
        }
        expect(returnKeyForPrompt(prompt('pager', [{ key: 'S', label: 'Stop' }]))).toBeNull();
        expect(returnKeyForPrompt(prompt('more', [{ key: '\r', label: 'Continue' }]))).toBeNull();
    });

    test('leaves active combat, duels, wagered games, composers and modules alone', () => {
        expect(returnKeyForPrompt(prompt('battle', [{ key: 'R', label: 'Run' }]))).toBeNull();
        expect(returnKeyForPrompt(prompt('duel_accept', [
            { key: 'Y', label: 'Yes' },
            { key: 'N', label: 'No' },
        ]))).toBeNull();
        expect(returnKeyForPrompt(prompt('online_battle_menu', [{ key: 'R', label: 'Run' }]))).toBeNull();
        expect(returnKeyForPrompt(prompt('blackjack_bet', [{ key: 'N', label: 'No' }]))).toBeNull();
        expect(returnKeyForPrompt(prompt('write_mail', []))).toBeNull();
        expect(returnKeyForPrompt(prompt('mod_choice', [{ key: 'N', label: 'No' }]))).toBeNull();
        expect(returnKeyForPrompt({ ...prompt('forest_menu', [{ key: 'R', label: 'Return' }]), source: 'module' })).toBeNull();
        expect(returnKeyForPrompt(prompt('intro_menu', [{ key: 'Q', label: 'Quit' }]))).toBeNull();
        expect(returnKeyForPrompt(null)).toBeNull();
    });
});
