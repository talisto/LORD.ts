import { TestHarness } from '../harness';

describe('Inn flirt replies', () => {
    let harness: TestHarness;
    afterEach(() => harness.cleanup());

    test.each([
        ['violet', 'W', 0, 0, false], ['violet', 'W', 1, 0, true],
        ['seth', 'W', 0, 0, false], ['seth', 'W', 1, 0, true],
        ['violet', 'C', 40, 1, true], ['violet', 'C', 40, 0, false],
        ['seth', 'C', 40, 2, true], ['seth', 'C', 40, 0, false],
    ] as const)('%s %s charm %i roll %i', async (character, key, cha, roll, accepted) => {
        harness = TestHarness.create({ playerOverrides: { sex: character === 'violet' ? 'M' : 'F', cha, exp: 0 } });
        const ctx = harness.context;
        ctx.display.morechk = true;
        ctx.uiMode.mode = 'modern';
        ctx.uiMode.viewsEnabled = true;
        ctx.settings.clean_mode = false;
        ctx.io.mswait = jest.fn().mockResolvedValue(undefined);
        const replies: unknown[] = [];
        ctx.events.on(event => {
            if (event.category === 'prompt' && event.view?.kind === 'flirt') replies.push(event.view.data);
        });
        harness.rng.queueRandomValues([roll, 0]);
        harness.queueKeys(key, '\r', 'R');
        if (character === 'violet') await ctx.violet.flirtWithViolet();
        else await ctx.bard.singleSeth();
        expect(replies).toEqual([{ character, accepted }]);
        expect(harness.player!.exp > 0).toBe(accepted);
    });
});
