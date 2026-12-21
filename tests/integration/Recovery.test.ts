import type { PromptEvent } from '@lordts/core/GameEvents';
import { TestHarness } from '../harness';

describe('Recovery prompts', () => {
    let harness: TestHarness;
    let pauses: PromptEvent[];

    beforeEach(() => {
        harness = TestHarness.create();
        harness.context.display.morechk = true;
        harness.context.uiMode.mode = 'modern';
        harness.context.uiMode.viewsEnabled = true;
        pauses = [];
        harness.context.events.on(event => {
            if (event.category === 'prompt' && event.promptId === 'more') pauses.push(event);
        });
    });
    afterEach(() => harness.cleanup());

    test('only the loss report is annotated, including when there is no killer', async () => {
        harness.queueKeys('\r', '\r', '\r');
        await harness.context.io.output.deadScreen({ name: 'Wild Boar' });
        await harness.context.io.output.deadScreen({ name: null });
        expect(pauses.map(p => p.view?.kind)).toEqual([undefined, 'recovery', 'recovery']);
        expect(pauses[1].view).toMatchObject({ complete: false, data: { phase: 'defeat' } });
        expect(harness.outputContains('TEN PERCENT OF EXPERIENCE')).toBe(true);
    });

    test('re-entering after dying today exits without an extra keypress', async () => {
        const player = harness.player!;
        player.dead = true;
        player.hp = 0;
        player.time = harness.context.state!.days;

        await expect(harness.context.game.hello()).rejects.toMatchObject({ reason: 'killed_today' });

        expect(pauses).toHaveLength(0);
        expect(harness.outputContains('killed')).toBe(true);
        expect(player.on_now).toBe(false);
        expect(player.dead).toBe(true);
    });

    test('revival is scoped to the first report and views are opt-in', async () => {
        harness.queueKeys('\r', '\r', '\r');
        await harness.context.io.output.showStats(true);
        await harness.context.io.output.showStats();
        harness.context.uiMode.viewsEnabled = false;
        await harness.context.io.output.deadScreen({ name: null });
        expect(pauses[0].view).toMatchObject({ kind: 'character', data: { revived: true } });
        expect(pauses[1].view?.data).not.toHaveProperty('revived');
        expect(pauses[2].view).toBeUndefined();
    });
});
