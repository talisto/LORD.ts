import type { TavernGamePromptView } from '@lordts/core/GameEvents';
import { TestHarness } from '../harness';

describe('Tavern games', () => {
    let harness: TestHarness;
    afterEach(() => harness.cleanup());

    test.each([
        [0, 'number', 90], [1, 'mugs', 110], [2, 'dagger', 110],
    ] as const)('game %i keeps its wager and original pauses', async (roll, game, expectedGold) => {
        harness = TestHarness.create({ playerOverrides: { gold: 100 } });
        const ctx = harness.context;
        ctx.uiMode.mode = 'modern';
        ctx.uiMode.viewsEnabled = true;
        ctx.display.morechk = true;
        ctx.io.mswait = jest.fn().mockResolvedValue(undefined);
        const prompts: TavernGamePromptView['data'][] = [];
        ctx.events.on(event => {
            if (event.category === 'prompt' && event.view?.kind === 'tavern_game') prompts.push(event.view.data);
        });
        harness.rng.queueRandomValues([roll, 80, 50, 0]);
        harness.queueKeys('G', '\r', '10', '\r', 'R');
        await ctx.forest.darkhorseTavern();
        expect(prompts).toEqual([
            { game, phase: 'offer', gold: 100 },
            { game, phase: 'wager', gold: 100 },
            { game, phase: 'play', gold: 100, bet: 10 },
        ]);
        expect(harness.player!.gold).toBe(expectedGold);
    });
});
