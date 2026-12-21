/**
 * OnlineBattle - Feature tests
 *
 * Tests what can be tested without real networking:
 * obCleanup, obGetMessage (file-based), constructor init.
 *
 * Note: Full online battle testing requires socket mocking which is
 * beyond the scope of these integration tests. The key methods that
 * rely on psock/file-based messaging are covered at the unit level.
 */

import { TestHarness, makeDefaultPlayerRecord } from '../harness';
import { PvpLootPolicy } from '@lordts/core/PvpLootPolicy';

describe('OnlineBattle', () => {
    let harness: TestHarness;

    afterEach(() => {
        harness.cleanup();
    });

    describe('constructor', () => {
        test('initializes with cantaunt = false', () => {
            harness = TestHarness.create();

            expect((harness.context.onlineBattle as unknown as Record<string, unknown>)['cantaunt']).toBe(false);
        });
    });

    describe('obCleanup()', () => {
        test('clears battle state', () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 0 },
            });
            const clearWarSpy = jest.spyOn(harness.context.battleCoordinator, 'clearWarMessage');
            const clearFightSpy = jest.spyOn(harness.context.battleCoordinator, 'clearFightLock');
            const clearBattleSpy = jest.spyOn(harness.context.battleCoordinator, 'clearBattleMessage');

            harness.context.onlineBattle.obCleanup();

            expect(clearWarSpy).toHaveBeenCalledWith(0);
            expect(clearFightSpy).toHaveBeenCalledWith(0);
            expect(clearBattleSpy).toHaveBeenCalledWith(0);
        });
    });

    describe('obGetMessage()', () => {
        test('returns false when no message file exists', async () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 0 },
            });

            const op = makeDefaultPlayerRecord({ name: 'Rival', Record: 1 });

            // fileExists is mocked to return false
            const result = await harness.context.onlineBattle.obGetMessage(op);

            expect(result).toBe(false);
        });

        test('reads and displays message when battle message exists', async () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 0 },
            });

            const op = makeDefaultPlayerRecord({ name: 'Rival', Record: 1 });

            // Set a battle message in battleCoordinator for this player
            harness.context.battleCoordinator.setBattleMessage(0, 'You smell!');

            // Stub obReadMsg to return a message
            harness.context.onlineBattle.obReadMsg = jest.fn().mockReturnValue('You smell!');

            harness.queueKeys('\r');  // more prompt
            const result = await harness.context.onlineBattle.obGetMessage(op);

            expect(result).toBe(true);
            expect(harness.outputContains('screams something')).toBe(true);
        });
    });

    describe('player encounter metadata', () => {
        test('emits player class and sex without UI image paths', async () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 10, pvp_fights: 3 },
            });
            const opponent = makeDefaultPlayerRecord({
                name: 'Rival', Record: 1, on_now: true, weapon: 'Sword', clss: 3, sex: 'F',
            });
            const encounters: Array<Record<string, unknown>> = [];
            harness.context.events.on(event => {
                if (event.category === 'combat' && event.event === 'encounter') encounters.push(event.enemy);
            });
            const ob = harness.context.onlineBattle as unknown as {
                onlineBattle(op: typeof opponent): Promise<void>;
                obGetResponse(op: typeof opponent): Promise<string>;
                onBattle(op: typeof opponent, first: boolean): Promise<void>;
            };
            jest.spyOn(harness.context.mail, 'mailTo').mockResolvedValue(undefined as never);
            ob.obGetResponse = jest.fn().mockResolvedValue('A');
            ob.onBattle = jest.fn().mockResolvedValue(undefined);

            await ob.onlineBattle(opponent);

            expect(encounters[0]).toMatchObject({ isPlayer: true, classId: 3, sex: 'F' });
            expect(encounters[0]).not.toHaveProperty('image');
        });

        test('emits defender class and sex when accepting a duel challenge', async () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 10, hp: 20, hp_max: 20 },
            });
            const opponent = makeDefaultPlayerRecord({
                name: 'Rival', Record: 1, on_now: true, weapon: 'Sword', clss: 2, sex: 'M',
            });
            const encounters: Array<Record<string, unknown>> = [];
            harness.context.events.on(event => {
                if (event.category === 'combat' && event.event === 'encounter') encounters.push(event.enemy);
            });
            const ob = harness.context.onlineBattle as unknown as {
                handleOnlineChallenge(op: typeof opponent): Promise<void>;
                onBattle(op: typeof opponent, first: boolean): Promise<void>;
            };
            ob.onBattle = jest.fn().mockResolvedValue(undefined);
            harness.queueKeys('Y');

            await ob.handleOnlineChallenge(opponent);

            expect(encounters[0]).toMatchObject({ isPlayer: true, classId: 2, sex: 'M' });
            expect(encounters[0]).not.toHaveProperty('image');
        });
    });

    describe('challenge and timeout flows', () => {
        test('challenger abort and refusal clean up without spending a fight', async () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 10, pvp_fights: 3 },
            });
            const opponent = makeDefaultPlayerRecord({
                name: 'Rival', Record: 1, on_now: true, weapon: 'Sword',
            });
            const ob = harness.context.onlineBattle as unknown as {
                onlineBattle(op: typeof opponent): Promise<void>;
                obGetResponse(op: typeof opponent): Promise<string>;
            };
            jest.spyOn(harness.context.mail, 'mailTo').mockResolvedValue(undefined as never);
            ob.obGetResponse = jest.fn().mockResolvedValueOnce('ABORT').mockResolvedValueOnce('R');

            harness.queueKeys('\r', '\r');
            await ob.onlineBattle(opponent);
            expect(harness.outputContains('not ready for battle')).toBe(true);
            await ob.onlineBattle(opponent);
            expect(harness.outputContains('hides from you')).toBe(true);
            expect(harness.player!.pvp_fights).toBe(3);
            expect(harness.context.battleCoordinator.hasFightLock(10)).toBe(false);
        });

        test('defender can decline, accept and fall in an online duel', async () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 10, hp: 20, hp_max: 20 },
            });
            const opponent = makeDefaultPlayerRecord({
                name: 'Rival', Record: 1, on_now: true, weapon: 'Sword',
            });
            const ob = harness.context.onlineBattle as unknown as {
                handleOnlineChallenge(op: typeof opponent): Promise<void>;
                onBattle(op: typeof opponent, first: boolean, action?: string): Promise<void>;
            };
            const send = jest.spyOn(harness.context.battleCoordinator, 'sendBattleResponse')
                .mockImplementation(() => {});

            harness.queueKeys('N');
            await ob.handleOnlineChallenge(opponent);
            expect(send).toHaveBeenCalledWith(1, 'R');
            expect(harness.context.battleCoordinator.hasFightLock(10)).toBe(false);

            ob.onBattle = jest.fn().mockImplementation(async () => {
                harness.player!.hp = 0;
            });
            harness.queueKeys('Y');
            await expect(ob.handleOnlineChallenge(opponent)).rejects.toThrow('Game session ended');
            expect(harness.player!.hp).toBe(0);
            expect(harness.player!.dead).toBe(true);
            expect(harness.context.battleCoordinator.hasFightLock(10)).toBe(false);
        });

        test('disconnected opponents answer immediately and a waiting defender can flee after timeout', async () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 10, hp: 20, hp_max: 20 },
            });
            const offline = makeDefaultPlayerRecord({
                name: 'Rival', Record: 1, on_now: false, weapon: 'Sword',
            });
            const online = makeDefaultPlayerRecord({
                name: 'Rival', Record: 1, on_now: true, weapon: 'Sword',
            });
            const ob = harness.context.onlineBattle as unknown as {
                obGetResponse(op: typeof online): Promise<string>;
                obGetMessage(op: typeof online): Promise<boolean>;
            };

            expect(await ob.obGetResponse(offline)).toBe('R');

            jest.spyOn(harness.context.io, 'mswait').mockResolvedValue(undefined);
            let waits = 0;
            jest.spyOn(harness.context.io, 'waitkey').mockImplementation(async () => ++waits > 71);
            jest.spyOn(harness.context.io, 'getkey').mockResolvedValue('R');
            const send = jest.spyOn(harness.context.battleCoordinator, 'sendBattleResponse')
                .mockImplementation(() => {});

            expect(await ob.obGetResponse(online)).toBe('ABORT');
            expect(send).toHaveBeenCalledWith(1, 'R');
        });

        test('a battle message at the timeout keeps the Run Away option', async () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 10, hp: 20, hp_max: 20 },
            });
            harness.context.uiMode.mode = 'modern';
            harness.context.uiMode.viewsEnabled = true;
            const online = makeDefaultPlayerRecord({
                name: 'Rival', Record: 1, on_now: true, weapon: 'Sword',
            });
            const ob = harness.context.onlineBattle as unknown as {
                obGetResponse(op: typeof online): Promise<string>;
                obGetMessage(op: typeof online): Promise<boolean>;
            };
            const waiting: Array<{ options?: Array<{ key: string }> }> = [];
            harness.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'online_battle_wait') waiting.push(event);
            });
            jest.spyOn(harness.context.io, 'mswait').mockResolvedValue(undefined);
            let waits = 0;
            jest.spyOn(harness.context.io, 'waitkey').mockImplementation(async () => ++waits > 71);
            jest.spyOn(harness.context.io, 'getkey').mockResolvedValue('R');
            let messageCalls = 0;
            jest.spyOn(ob, 'obGetMessage').mockImplementation(async () => (++messageCalls === 71));
            const send = jest.spyOn(harness.context.battleCoordinator, 'sendBattleResponse')
                .mockImplementation(() => {});

            expect(await ob.obGetResponse(online)).toBe('ABORT');
            expect(send).toHaveBeenCalledWith(1, 'R');
            const lastWaiting = waiting.at(-1) as { options?: Array<{ key: string }> } | undefined;
            expect(lastWaiting?.options?.map(option => option.key)).toContain('R');
        });

        test('a yell that arrives before an attack is shown instead of the attack', async () => {
            harness = TestHarness.create({
                playerOverrides: { Record: 10, hp: 40, hp_max: 40, weapon: 'Sword' },
            });
            const opponent = makeDefaultPlayerRecord({
                name: 'Rival', Record: 1, on_now: true, hp: 30, hp_max: 30, str: 5, def: 0, weapon: 'Axe',
            });
            const ob = harness.context.onlineBattle as unknown as {
                onBattle(op: typeof opponent, first: boolean, action?: string): Promise<void>;
                obReadMsg(record: number, type: 'war' | 'battle'): Promise<string | undefined>;
                _handleAttack(op: typeof opponent): Promise<boolean>;
            };
            harness.context.battleCoordinator.setBattleMessage(10, 'Stop!');
            jest.spyOn(ob, 'obReadMsg').mockImplementation(async () => {
                opponent.hp = 0;
                return 'Stop!';
            });
            const attack = jest.spyOn(ob, '_handleAttack');

            harness.queueKeys('\r', 'A', '\r');
            await ob.onBattle(opponent, true);

            expect(attack).not.toHaveBeenCalled();
            expect(harness.outputContains('screams something')).toBe(true);
            expect(harness.outputContains('Stop!')).toBe(true);
        });
    });

    describe('onBattle()', () => {
        test('caps gold gained from killing an online opponent', async () => {
            const victories: unknown[] = [];
            harness = TestHarness.create({
                playerOverrides: {
                    Record: 10,
                    gold: 100,
                    hp: 1000,
                    hp_max: 1000,
                    str: 100,
                    def: 100,
                    level: 3,
                },
            });
            harness.context.events.on(event => {
                if (event.category === 'combat' && event.event === 'victory') victories.push(event);
            });
            harness.context.settings.pvp_gold_loot_cap_factor = 1;

            const opponent = makeDefaultPlayerRecord({
                name: 'Rival',
                Record: 1,
                on_now: true,
                hp: 1,
                hp_max: 1,
                str: 1,
                def: 0,
                gold: 100000,
                exp: 100,
                level: 1,
            });
            const expectedReward = PvpLootPolicy.resolveGoldReward(
                opponent.gold,
                harness.player!.level,
                harness.context.monsterStats,
                harness.context.settings,
            );
            const onlineBattle = harness.context.onlineBattle as unknown as {
                onBattle(op: typeof opponent, first: boolean, action?: string): Promise<void>;
            };

            harness.rng.queueRandomValues([0]);
            harness.queueKeys('\r', 'A', '\r');

            await onlineBattle.onBattle(opponent, true);

            expect(harness.player!.gold).toBe(100 + expectedReward);
            expect(harness.outputContains('You receive')).toBe(true);
            expect(victories).toEqual([expect.objectContaining({ goldGained: expectedReward, expGained: 50 })]);
        });

        test('caps gems gained from killing an online opponent', async () => {
            harness = TestHarness.create({
                playerOverrides: {
                    Record: 10,
                    hp: 1000,
                    hp_max: 1000,
                    str: 100,
                    def: 100,
                    gem: 0,
                    level: 3,
                },
            });
            harness.context.settings.pvp_gem_loot_cap = 3;

            const opponent = makeDefaultPlayerRecord({
                name: 'Rival',
                Record: 1,
                on_now: true,
                hp: 1,
                hp_max: 1,
                str: 1,
                def: 0,
                gold: 1000,
                gem: 10,
                exp: 100,
                level: 1,
            });
            const expectedReward = PvpLootPolicy.resolveGemReward(opponent.gem, harness.context.settings);
            const onlineBattle = harness.context.onlineBattle as unknown as {
                onBattle(op: typeof opponent, first: boolean, action?: string): Promise<void>;
            };

            harness.rng.queueRandomValues([0]);
            harness.queueKeys('\r', 'A', '\r');

            await onlineBattle.onBattle(opponent, true);

            expect(harness.player!.gem).toBe(expectedReward);
            expect(harness.outputContains('You also find')).toBe(true);
        });

        test('online duel deaths still remove half the victim gems', async () => {
            harness = TestHarness.create({
                playerOverrides: {
                    Record: 10,
                    hp: 10,
                    hp_max: 10,
                    gem: 10,
                },
            });

            const opponent = makeDefaultPlayerRecord({
                name: 'Rival',
                Record: 1,
                on_now: true,
                weapon: 'Sword',
            });
            const onlineBattle = harness.context.onlineBattle as unknown as {
                onBattle(op: typeof opponent, first: boolean, action?: string): Promise<void>;
            };

            harness.queueKeys('\r');

            await onlineBattle.onBattle(opponent, false, '50');

            expect(harness.player!.dead).toBe(true);
            expect(harness.player!.gem).toBe(5);
        });
    });
});
