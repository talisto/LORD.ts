/**
 * Town Menu - Integration tests
 *
 * Tests the main game loop (town square) dispatch. Each key in the
 * town menu routes to a feature - we verify the correct feature is
 * invoked and that the loop handles quit/dead states correctly.
 */

import { TestHarness } from '../harness';

describe('Town Menu (Game.town)', () => {
    let harness: TestHarness;

    afterEach(() => {
        harness.cleanup();
    });

    test('Other Places keeps configured colours alongside plain prompt labels', async () => {
        harness = TestHarness.create();
        const { igm, io, game } = harness.context;
        const desc = "`#Violet`2's `0C`2ottage";
        jest.mocked(igm.createOtherPlaces).mockReturnValue([{ cmdline: 'violet', desc, menu: '`2(`01`2) ' + desc }]);
        const prompt = jest.spyOn(io, 'emitPrompt');
        harness.queueKeys('O', 'Q', 'Q', 'Y');
        await harness.runUntilExit(() => game.town.run());

        expect(prompt).toHaveBeenCalledWith('other_places', expect.arrayContaining([
            { key: '1', label: "Violet's Cottage", backtickLabel: desc },
        ]), undefined);
    });

    test('V - View Stats is invoked', async () => {
        harness = TestHarness.create();
        // V to view stats, then Q + Y to quit
        harness.queueKeys('V', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.io.showStats).toHaveBeenCalled();
    });

    test('D - Daily Log is shown', async () => {
        harness = TestHarness.create();
        harness.queueKeys('D', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.log.showLog).toHaveBeenCalled();
    });

    test('F - Forest is entered', async () => {
        harness = TestHarness.create();
        harness.context.forest.run = jest.fn();
        harness.queueKeys('F', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.forest.run).toHaveBeenCalled();
    });

    test('F - Player death in forest ends loop', async () => {
        harness = TestHarness.create();
        harness.context.forest.run = jest.fn().mockImplementation(() => {
            harness.player!.dead = true;
        });
        harness.queueKeys('F');
        await harness.context.game.town.run();

        // Loop should exit because player is dead
        expect(harness.context.forest.run).toHaveBeenCalled();
    });

    test('K - King Arthurs is entered', async () => {
        harness = TestHarness.create();
        harness.context.kingArthurs.run = jest.fn();
        harness.queueKeys('K', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.kingArthurs.run).toHaveBeenCalled();
    });

    test('A - Abduls Armour is entered', async () => {
        harness = TestHarness.create();
        harness.context.abdulsArmour.run = jest.fn();
        harness.queueKeys('A', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.abdulsArmour.run).toHaveBeenCalled();
    });

    test('H - Healers is entered', async () => {
        harness = TestHarness.create();
        harness.context.healers.run = jest.fn();
        harness.queueKeys('H', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.healers.run).toHaveBeenCalled();
    });

    test('I - Red Dragon Inn is entered', async () => {
        harness = TestHarness.create();
        harness.context.redDragonInn.run = jest.fn();
        harness.queueKeys('I', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.redDragonInn.run).toHaveBeenCalled();
    });

    test('I - Inn causes quit when player sleeps at inn', async () => {
        harness = TestHarness.create();
        harness.context.redDragonInn.run = jest.fn().mockImplementation(() => {
            harness.player!.inn = true;
        });
        harness.queueKeys('I');
        await harness.context.game.town.run();

        expect(harness.context.redDragonInn.run).toHaveBeenCalled();
    });

    test('T - Turgons is entered', async () => {
        harness = TestHarness.create();
        harness.context.turgons.run = jest.fn();
        harness.queueKeys('T', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.turgons.run).toHaveBeenCalled();
    });

    test('Y - Bank is entered', async () => {
        harness = TestHarness.create();
        harness.context.bank.run = jest.fn();
        harness.queueKeys('Y', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.bank.run).toHaveBeenCalled();
    });

    test('S - Slaughter others is entered', async () => {
        harness = TestHarness.create();
        harness.context.battle.slaughterOthers = jest.fn();
        harness.queueKeys('S', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.battle.slaughterOthers).toHaveBeenCalled();
    });

    test('W - Write mail is entered', async () => {
        harness = TestHarness.create();
        harness.queueKeys('W', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.mail.composeMail).toHaveBeenCalled();
    });

    test('L - List players is shown', async () => {
        harness = TestHarness.create();
        harness.queueKeys('L', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.rankings.listPlayers).toHaveBeenCalled();
    });

    test('C - Conjugality list is shown', async () => {
        harness = TestHarness.create();
        harness.context.marriage.conjugalityList = jest.fn();
        harness.queueKeys('C', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.marriage.conjugalityList).toHaveBeenCalled();
    });

    test('O - Other places menu shows and Q exits', async () => {
        harness = TestHarness.create();
        harness.queueKeys('O', 'Q', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.igm.createOtherPlaces).toHaveBeenCalled();
    });

    test('O - exiting an IGM restores town navigation', async () => {
        harness = TestHarness.create();
        harness.context.igm.createOtherPlaces = jest.fn().mockReturnValue([
            { cmdline: 'test', desc: 'Test Place', menu: '1. Test Place' },
        ]);
        harness.context.igm.handleIgm = jest.fn().mockImplementation(() => {
            harness.context.events.emitNavigation('enter', 'sandbar');
            harness.context.events.emitNavigation('leave', 'sandbar');
            return false;
        });
        const locations: string[] = [];
        harness.context.events.on(event => {
            if (event.category === 'navigation') locations.push(event.event + ':' + event.location);
        });
        harness.queueKeys('O', '1', 'Q', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.igm.handleIgm).toHaveBeenCalled();
        expect(locations.lastIndexOf('enter:town')).toBeGreaterThan(locations.indexOf('leave:sandbar'));
    });

    test('X - Toggle expert mode', async () => {
        harness = TestHarness.create();
        harness.player!.expert = false;
        harness.queueKeys('X', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.outputContains('EXPERT MODE ON')).toBe(true);
    });

    test('X - Toggle expert mode off', async () => {
        harness = TestHarness.create();
        harness.player!.expert = true;
        harness.queueKeys('X', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.outputContains('EXPERT MODE OFF')).toBe(true);
    });

    test('M - Announcements is shown', async () => {
        harness = TestHarness.create();
        harness.queueKeys('M', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.io.announce).toHaveBeenCalled();
    });

    test('P - Players online is shown', async () => {
        harness = TestHarness.create();
        harness.queueKeys('P', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.io.warriorsOnNow).toHaveBeenCalled();
    });

    test('Q then N does not quit', async () => {
        harness = TestHarness.create();
        // Q then N (don't quit), then Q then Y (do quit)
        harness.queueKeys('Q', 'N', 'Q', 'Y');
        await expect(harness.runUntilExit(() => harness.context.game.town.run())).resolves.toBeUndefined();

        // runUntilExit completing confirms the game eventually exited (after the second Q+Y)
    });

    test('Q goodbye text is flushed before exit for the farewell screen', async () => {
        harness = TestHarness.create();
        harness.queueKeys('Q', 'Y');
        const flush = jest.spyOn(harness.context.io, 'flush');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.outputContains('Quitting To The Fields')).toBe(true);
        expect(harness.outputContains('You find a comfortable place to sleep under a small tree')).toBe(true);
        expect(flush).toHaveBeenCalled();
    });

    test('? shows menu', async () => {
        harness = TestHarness.create();
        harness.queueKeys('?', 'Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.io.showTxt).toHaveBeenCalledWith('MAIN');
    });

    test('player at inn starts at Red Dragon Inn', async () => {
        harness = TestHarness.create();
        harness.player!.inn = true;
        const locations: string[] = [];
        harness.context.events.on(event => {
            if (event.category === 'navigation' && event.event === 'enter') locations.push(event.location);
        });
        // RedDragonInn.run sets inn to false so main loop continues
        harness.context.redDragonInn.run = jest.fn().mockImplementation(() => {
            harness.player!.inn = false;
        });
        harness.queueKeys('Q', 'Y');
        await harness.runUntilExit(() => harness.context.game.town.run());

        expect(harness.context.redDragonInn.run).toHaveBeenCalled();
        expect(locations).toEqual(['red_dragon_inn', 'town']);
    });
});
