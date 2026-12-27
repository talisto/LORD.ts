/**
 * Modern display mode - text menu suppression tests.
 *
 * The Modern UI renders prompt options from prompt events. Legacy terminal
 * letter menus should stay hidden so raw terminal screens only contain
 * game prose and results.
 */

import { TestHarness, makeDefaultPlayerRecord } from '../harness';

describe('Modern UI menus', () => {
    let harness: TestHarness;

    afterEach(() => {
        harness.cleanup();
    });

    function modern(options?: Parameters<typeof TestHarness.create>[0]): TestHarness {
        harness = TestHarness.create(options);
        harness.context.uiMode.mode = 'modern';
        harness.context.uiMode.viewsEnabled = true;
        return harness;
    }

    test('Slaughter lists players without repeating the menu block', async () => {
        modern();
        harness.context.player!.allPlayers = () => [harness.player!];
        harness.context.rankings.generateRankings = jest.fn().mockReturnValue('Legend - Player Rankings\n  TestHero');
        const buffers: string[] = [];
        harness.context.io.showBuffer = jest.fn(async (buffer: string) => { buffers.push(String(buffer)); });
        const prompts: Array<{ data?: { roster?: unknown } } | undefined> = [];
        harness.context.events.on(event => {
            if (event.category === 'prompt' && event.promptId === 'slaughter_menu') {
                prompts.push(event.view as { data?: { roster?: unknown } } | undefined);
            }
        });
        harness.queueKeys('L', 'R');

        await harness.context.battle.slaughterOthers();

        expect(buffers.join('\n')).toContain('Player Rankings');
        expect(harness.outputContains('Slaughter Other Players')).toBe(false);
        expect(harness.outputContains('(S,L,E,W,R)')).toBe(false);
        expect(harness.outputContains('? for menu')).toBe(false);
        expect(prompts[1]?.data?.roster).toEqual([{ record: harness.player!.Record, name: harness.player!.name }]);
    });

    test('a roster selection skips name entry and attacks the chosen player', async () => {
        modern({ playerOverrides: { Record: 0, name: 'Rowan', pvp_fights: 1 } });
        const rival = makeDefaultPlayerRecord({ Record: 1, name: 'Rival', sex: 'F', weapon: 'Axe' });
        const players = [harness.player!, rival];
        const ctxPlayer = harness.context.player!;
        ctxPlayer.playerLength = () => players.length;
        ctxPlayer.allPlayers = () => players;
        ctxPlayer.playerGet = index => players[index];
        let target: string | undefined;
        harness.context.battle.attackPlayer = jest.fn(async (op) => { target = op.name; });
        harness.context.input.selectPlayer(1);
        harness.queueKeys('S', 'Y', 'R');

        await harness.context.battle.slaughterOthers();

        expect(target).toBe('Rival');
        expect(harness.outputContains('Who would you like to attack?')).toBe(false);
        expect(harness.outputContains('NAME:')).toBe(false);
        expect(harness.outputContains('You hunt around for')).toBe(true);
    });

    test('Town, forest, tavern, bank, healers and trainers keep only prompt events', async () => {
        modern();
        const keys: string[] = [];
        harness.context.events.on(event => {
            if (event.category === 'prompt' && ['main_menu', 'forest_menu', 'darkcloak_menu',
                'bank_menu', 'healers_menu', 'turgons_menu', 'inn_menu'].includes(event.promptId)) {
                keys.push(event.promptId + ':' + event.options.map(option => option.key).join(','));
            }
        });

        harness.queueKeys('Q', 'Y');
        await harness.runUntilExit(() => harness.context.town.run());
        expect(harness.outputContains('(F,S,K,A,H')).toBe(false);
        expect(harness.outputContains('? for menu')).toBe(false);

        harness.queueKeys('R');
        await harness.context.forest.run();
        expect(harness.outputContains('(L,H,R')).toBe(false);
        expect(harness.outputContains('? for menu')).toBe(false);

        harness.rng.queueRandomValues([0]);
        harness.queueKeys('R');
        await harness.context.forest.darkhorseTavern();
        expect(harness.outputContains('(C,E,T,Y,D,G,W,R)')).toBe(false);
        expect(harness.outputContains('Your command?')).toBe(false);

        harness.queueKeys('R');
        await harness.context.bank.run();
        expect(harness.outputContains('(W,D,R,T,Q)')).toBe(false);
        expect(harness.outputContains('? for menu')).toBe(false);

        harness.player!.hp = 10;
        harness.player!.hp_max = 20;
        harness.queueKeys('R');
        await harness.context.healers.run();
        expect(harness.outputContains('(H,C,R)')).toBe(false);
        expect(harness.outputContains('? for menu')).toBe(false);

        harness.queueKeys('R');
        await harness.context.turgons.run();
        expect(harness.outputContains('(Q,A,V,R)')).toBe(false);
        expect(harness.outputContains('? for menu')).toBe(false);

        harness.queueKeys('R');
        await harness.context.redDragonInn.run();
        expect(harness.outputContains('(C,D,F,T,G,H,M,R)')).toBe(false);
        expect(harness.outputContains('? for menu')).toBe(false);

        expect(keys).toEqual(expect.arrayContaining([
            'main_menu:F,S,K,A,H,V,I,T,Y,L,W,D,C,O,M,P,Q',
            'forest_menu:L,H,R',
            'darkcloak_menu:C,E,T,Y,D,G,W,R',
            'bank_menu:W,D,R,T,Q',
            'healers_menu:H,C,R',
            'turgons_menu:Q,A,V,R',
            'inn_menu:C,D,F,T,G,V,H,M,R',
        ]));
    });

    test('Login does not pause on the online roster but Players Online still does', async () => {
        modern();
        const more = jest.spyOn(harness.context.display, 'moreNoMail');
        await harness.context.display.warriorsOnNow(true);
        expect(more).not.toHaveBeenCalled();
        harness.queueKeys('\r');
        await harness.context.display.warriorsOnNow(false);
        expect(more).toHaveBeenCalled();
    });

    test('Modern paging omits MORE markers while legacy output keeps them', async () => {
        modern();
        harness.queueKeys('\r');
        await harness.context.io.moreNoMail();
        expect(harness.outputContains('<MORE>')).toBe(false);
        harness.cleanup();

        harness = TestHarness.create();
        harness.queueKeys('\r');
        await harness.context.io.moreNoMail();
        expect(harness.outputContains('<MORE>')).toBe(true);
    });

    test('Modern instructions print the whole handbook with one Back prompt while legacy still pages', async () => {
        modern();
        const lines = Array.from({ length: 60 }, (_, i) => `  Handbook line ${i + 1}`);
        harness.context.txtindex.HINTS = lines;
        harness.context.display.morechk = true;
        const more = jest.spyOn(harness.context.display, 'moreNoMail');
        const prompts: Array<{ promptId: string; options: Array<{ key: string; label: string }> }> = [];
        harness.context.events.on(event => {
            if (event.category === 'prompt') {
                prompts.push({ promptId: event.promptId, options: event.options });
            }
        });
        harness.queueKeys('\r');

        await harness.context.display.instructions();

        expect(harness.outputContains('Handbook line 1')).toBe(true);
        expect(harness.outputContains('Handbook line 60')).toBe(true);
        expect(harness.outputContains('<MORE>')).toBe(false);
        expect(more).not.toHaveBeenCalled();
        expect(prompts).toEqual([{
            promptId: 'instructions',
            options: [{ key: '\r', label: 'Back' }],
        }]);
        harness.cleanup();

        harness = TestHarness.create();
        harness.context.txtindex.HINTS = lines;
        harness.context.display.morechk = true;
        const legacyPrompts: string[] = [];
        harness.context.events.on(event => {
            if (event.category === 'prompt') legacyPrompts.push(event.promptId);
        });
        harness.queueKeys('\r', '\r', '\r', '\r');

        await harness.context.display.instructions();

        expect(harness.outputContains('Handbook line 60')).toBe(true);
        expect(harness.outputContains('<MORE>')).toBe(true);
        expect(legacyPrompts.length).toBeGreaterThan(1);
        expect(legacyPrompts.every(id => id === 'more')).toBe(true);
    });

    test('Shop catalogues, character classes, tavern prompts and Blackjack do not draw text menus', async () => {
        modern();
        harness.queueKeys('B', '0', 'R');
        await harness.context.kingArthurs.run();
        expect(harness.outputContains('Number Of Weapon')).toBe(false);
        expect(harness.outputContains('to exit')).toBe(false);
        expect(harness.outputContains('(B,S,Y,R)')).toBe(false);
        harness.cleanup();

        modern();
        harness.queueKeys('B', '0', 'R');
        await harness.context.abdulsArmour.run();
        expect(harness.outputContains('Number Of Armour')).toBe(false);
        expect(harness.outputContains('to Exit')).toBe(false);
        expect(harness.outputContains('(B,S,Y,R)')).toBe(false);
        harness.cleanup();

        harness = TestHarness.create({ playerOverrides: { sex: 'M', Record: 0, gem: 2 } });
        harness.context.uiMode.mode = 'modern';
        harness.context.uiMode.viewsEnabled = true;
        harness.context.player!.findPlayer = jest.fn().mockResolvedValue(1);
        (harness.context.player as unknown as Record<string, unknown>).playerGet = jest.fn().mockReturnValue(
            makeDefaultPlayerRecord({ name: 'Rival', Record: 1, clss: 2 }),
        );
        harness.queueKeys('T', 'L', 'N', 'R', 'R');
        await harness.context.forest.darkhorseTavern();
        expect(harness.outputContains('Pay Chance two Gems for the info?')).toBe(true);
        harness.cleanup();

        modern({ playerOverrides: { Record: 0, gem: 10 } });
        const brew = harness.context.redDragonInn as unknown as { _handleBuyGems(): Promise<void> };
        harness.queueKeys('1', 'H', '\r');
        await brew._handleBuyGems();
        expect(harness.outputContains('The bartender retrieves a small cup from the back room.')).toBe(true);
        expect(harness.outputContains('Before you drink it, what do you wish for?')).toBe(true);
        harness.cleanup();

        modern({ playerOverrides: { Record: 0, name: 'TestHero', real_name: 'TestHero', gold: 500, level: 1, clss: 1 } });
        const inn = harness.context.redDragonInn as unknown as { _handleChangeName(): Promise<void> };
        harness.queueKeys('Y', 'Newname', 'Y', '\r');
        await inn._handleChangeName();
        expect(harness.player!.name).toBe('Newname');
        expect(harness.outputContains("Newname?  That's kinda flaky, you sure?")).toBe(true);
        harness.cleanup();

        modern();
        harness.queueKeys('K', '\r');
        await harness.context.player!.chooseProfession(false);
        expect(harness.outputContains('(K)illing')).toBe(true);
        expect(harness.outputContains('(D)abbling')).toBe(true);
        expect(harness.outputContains('(L)ying')).toBe(true);
        expect(harness.outputContains('Pick one.')).toBe(false);
        expect(harness.outputContains('Death Knights')).toBe(true);
        harness.cleanup();

        modern();
        harness.queueKeys('T', '\r');
        await harness.context.blackjack.run();
        expect(harness.outputContains('(G)ive the game a chance')).toBe(false);
        expect(harness.outputContains('Tell the Dwarf to screw off')).toBe(false);
    });

    test('Modern battle labels keep skill uses and mystical use-point costs', async () => {
        modern({ playerOverrides: { levelw: 3, levelm: 12, levelt: 2, skillm: 40 } });
        const prompts: Array<{ promptId: string; options: Array<{ key: string; label: string }> }> = [];
        harness.context.events.on(event => {
            if (event.category === 'prompt' && (event.promptId === 'battle' || event.promptId === 'mystical_skills')) {
                prompts.push({ promptId: event.promptId, options: event.options });
            }
        });
        const battle = harness.context.battle as unknown as {
            battlePrompt(op: unknown): Promise<void>;
            useMysticalSkill(op: unknown, pfight: boolean): Promise<void>;
        };
        const op = { name: 'Goblin', hp: 10, hp_max: 10, str: 1, level: 1, weapon: 'Club' };
        await battle.battlePrompt(op);
        expect(prompts.at(-1)).toEqual({
            promptId: 'battle',
            options: expect.arrayContaining([
                { key: 'D', label: 'Death Knight Attack (3 left)' },
                { key: 'M', label: 'Mystical Skills (12 left)' },
                { key: 'T', label: 'Thieving Skills (2 left)' },
            ]),
        });
        harness.queueKeys('\r');
        await battle.useMysticalSkill(op, false);
        expect(harness.outputContains('You Have 12 Use Points.')).toBe(true);
        const mystical = prompts.at(-1);
        expect(mystical?.promptId).toBe('mystical_skills');
        expect(mystical?.options).toEqual(expect.arrayContaining([
            { key: 'P', label: 'Pinch Real Hard (1 use point)' },
            { key: 'D', label: 'Disappear (4 use points)' },
            { key: 'H', label: 'Heat Wave (8 use points)' },
            { key: 'L', label: 'Light Shield (12 use points)' },
        ]));
        expect(mystical?.options.some(option => option.key === 'S' || option.key === 'M')).toBe(false);
    });

    test('Modern Bard seduction confirmation keeps its question', async () => {
        modern({ playerOverrides: { sex: 'F', seen_violet: false, Record: 0 } });
        harness.context.state!.getState = jest.fn().mockImplementation(() => {
            harness.context.state!.married_to_seth = 1;
            harness.context.state!.married_to_violet = -1;
        });
        const prompts: string[] = [];
        harness.context.events.on(event => {
            if (event.category === 'prompt') prompts.push(event.promptId);
        });
        harness.queueKeys('F', 'N', 'R');
        await harness.context.bard.talkToBard();
        expect(prompts).toContain('seduce_confirm');
        expect(harness.outputContains('Attempt to seduce him anyway?')).toBe(true);
    });

    test('Modern marriage prompts keep rolled moods and proposal pronouns', async () => {
        modern({ playerOverrides: { married_to: 5, sex: 'M', Record: 0 } });
        const spouse = makeDefaultPlayerRecord({ name: 'SpouseGal', Record: 5, sex: 'F' });
        (harness.context.player as unknown as Record<string, unknown>).playerGet = jest.fn().mockReturnValue(spouse);
        harness.rng.queueRandomValues([0.0, 0.0]);
        let options: Array<{ key: string; label: string }> = [];
        harness.context.events.on(event => {
            if (event.category === 'prompt' && event.promptId === 'mood_choice') options = event.options;
        });
        harness.queueKeys('1');
        await harness.context.marriage.checkMarriage();
        expect(options).toEqual([{ key: '1', label: 'Happy' }, { key: '2', label: 'Angry' }]);
    });

    test('Modern marriage proposal options include the partner pronoun', async () => {
        modern({ playerOverrides: { married_to: -1, sex: 'M', Record: 0 } });
        const partner = makeDefaultPlayerRecord({ name: 'Romeo', Record: 3, sex: 'M', married_to: -1 });
        (harness.context.player as unknown as Record<string, unknown>).playerGet = jest.fn().mockReturnValue(partner);
        let options: Array<{ key: string; label: string }> = [];
        harness.context.events.on(event => {
            if (event.category === 'prompt' && event.promptId === 'marriage_response') options = event.options;
        });
        harness.queueKeys('T');
        await harness.context.marriage.handleMarryProposal(3);
        expect(options).toEqual([
            { key: 'S', label: 'Say YES!' },
            { key: 'T', label: 'Turn him down!' },
        ]);
    });

    test('Modern mail keeps reply questions and descriptive choices', async () => {
        modern({ playerOverrides: { Record: 0, sex: 'M' } });
        const target = makeDefaultPlayerRecord({ name: 'Rival', sex: 'F', Record: 1, level: 2 });
        (harness.context.player as unknown as Record<string, unknown>).playerGet = jest.fn().mockReturnValue(target);
        harness.context.io.showLooks = jest.fn();
        const writeMail = jest.fn().mockResolvedValue(undefined);
        (harness.context.mail as unknown as { writeMail: jest.Mock }).writeMail = writeMail;
        const prompts: Record<string, Array<{ key: string; label: string }>> = {};
        harness.context.events.on(event => {
            if (event.category === 'prompt') prompts[event.promptId] = event.options;
        });
        harness.queueKeys('Y', 'Y');
        await harness.context.mail.answerMail(1);
        expect(writeMail).toHaveBeenCalledWith(1, true);
        expect(harness.outputContains('Answer her?')).toBe(true);
        expect(harness.outputContains('Quote what she said?')).toBe(true);
        harness.queueKeys('P');
        await harness.context.mail.smileMail(1);
        expect(prompts.smile_mail_response).toEqual([
            { key: 'P', label: 'Pointedly ignore her' },
            { key: 'S', label: 'Smile hugely' },
        ]);
    });

    test('Modern online duel challenge keeps the acceptance question', async () => {
        modern({ playerOverrides: { Record: 10, hp: 20, hp_max: 20 } });
        const opponent = makeDefaultPlayerRecord({
            name: 'Rival', Record: 1, on_now: true, weapon: 'Sword',
        });
        const ob = harness.context.onlineBattle as unknown as {
            handleOnlineChallenge(op: typeof opponent): Promise<void>;
        };
        jest.spyOn(harness.context.battleCoordinator, 'sendBattleResponse').mockImplementation(() => {});
        harness.queueKeys('N');
        await ob.handleOnlineChallenge(opponent);
        expect(harness.outputContains('Do you accept?')).toBe(true);
    });
});
