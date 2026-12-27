import { stripBacktickCodes } from '@lordts/util/Backtick';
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

    test('exhaustion annotates the original pause and returns to the forest', async () => {
        harness.player!.forest_fights = 0;
        harness.queueKeys('L', '\r', 'R');
        await harness.context.forest.run();
        expect(pauses).toHaveLength(1);
        expect(pauses[0].view).toMatchObject({ kind: 'recovery', complete: false, data: { phase: 'exhausted' } });
        expect(harness.outputContains('You are too tired.')).toBe(true);
        expect(harness.outputContains('Try again tomorrow.')).toBe(true);
        expect(harness.player!.forest_fights).toBe(0);
    });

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

    test('daily notices match the reset and are scoped to one report', async () => {
        const player = harness.player!;
        player.clss = 1;
        player.kids = 2;
        player.horse = true;
        player.inn = true;
        player.gone = 0;
        const morning = await harness.context.redDragonInn.wakeUp();
        expect(morning.join(' ')).toContain('Death Knight');
        expect(stripBacktickCodes(morning.join(' '))).toContain('2 EXTRA FOREST FIGHTS');
        expect(morning.join(' ')).toContain('You ready your horse');
        expect(morning.join(' ')).toContain('head down to the bar');
        harness.queueKeys('\r', '\r');
        await harness.context.io.output.showStats(false, morning);
        await harness.context.io.output.showStats();
        expect(pauses[0].view?.data).toMatchObject({ morning });
        expect(pauses[1].view?.data).not.toHaveProperty('morning');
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

    test('mods off keeps classic stats pagination before the character report', async () => {
        harness.context.mods = undefined;
        harness.session.rows = 10;
        harness.queueKeys('\r', '\r', '\r', '\r', '\r', '\r');
        await harness.context.io.output.showStats();
        expect(pauses.length).toBeGreaterThan(1);
        expect(pauses[0].view).toBeUndefined();
        expect(pauses.filter(pause => pause.view?.kind === 'character')).toHaveLength(1);
        expect(pauses.at(-1)?.view).toMatchObject({ kind: 'character' });
    });
});
