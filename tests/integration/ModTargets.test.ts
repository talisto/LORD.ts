import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Player_Def } from '@lordts/storage/RecordDefs';
import State from '@lordts/core/State';
import type { LoadedPlayerRecord } from '@lordts/core/types';
import { SqliteStorage } from '@lordts/storage/SqliteStorage';
import { ModStore } from '@lordts/storage/ModStore';
import { TestHarness, makeDefaultPlayerRecord } from '../harness';

const PROJECT = path.resolve(__dirname, '../..');
const MOD = 'test.targets';

describe('additional mod hook targets', () => {
    let realm: string;
    let data: string;
    let runtime: string;
    let harness: TestHarness | undefined;

    beforeEach(() => {
        realm = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-mod-targets-'));
        data = path.join(realm, 'data');
        runtime = path.join(realm, 'runtime');
        fs.mkdirSync(data);
        for (const name of fs.readdirSync(path.join(PROJECT, 'data'))) {
            if (name === 'mods.json' || name === 'mods.example.json' || name === '.DS_Store') continue;
            fs.cpSync(path.join(PROJECT, 'data', name), path.join(data, name), { recursive: true });
        }
        fs.cpSync(path.join(PROJECT, 'ldy'), path.join(realm, 'ldy'), { recursive: true });
        fs.cpSync(path.join(PROJECT, 'mods'), path.join(realm, 'mods'), { recursive: true });
        fs.copyFileSync(path.join(PROJECT, 'package.json'), path.join(realm, 'package.json'));
        jest.replaceProperty(process, 'env', {
            ...process.env,
            LORD_MODS_ENABLED: 'true',
            LORD_RUNTIME_DIR: runtime,
        });
    });

    afterEach(() => {
        harness?.context.storage.close();
        harness?.cleanup();
        harness = undefined;
        jest.restoreAllMocks();
        fs.rmSync(realm, { recursive: true, force: true });
    });

    function installTargets(targets: readonly string[], commands: readonly string[] = []): void {
        const id = MOD;
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const scenes = targets.flatMap((target, index) => [
            '@#SCENE-' + index,
            '@display',
            'TARGET ' + target,
            '@enddisplay',
            '@menu DEFAULT C',
            '  @option C "Continue" EXIT',
            '@endmenu',
        ]);
        if (commands.length) {
            scenes.push(
                '@#CMD',
                '@display',
                'COMMAND SCENE',
                '@enddisplay',
                '@menu DEFAULT C',
                '  @option C "Continue" EXIT',
                '@endmenu',
            );
        }
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Target Test"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            ...targets.map((target, index) => {
                const [hook, ...filter] = target.split(' ');
                return '@target ' + hook.toUpperCase() + ' hook-' + index + ' OFFER SCENE-' + index
                    + ' CHANCE 100' + (filter.length ? ' ' + filter.join(' ') : '');
            }),
            ...commands,
            ...scenes,
        ].join('\n');
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, source);
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            policy: { maxAutomaticOffersPerDay: 100, automaticOffers: true },
            mods: [{ path: file }],
        }));
    }

    function start(overrides: Partial<LoadedPlayerRecord> = {}, mode: 'ansi' | 'modern' = 'ansi'): TestHarness {
        const test = TestHarness.create({ playerOverrides: {
            level: 5, hp: 30000, hp_max: 30000, str: 30000, def: 10000,
            ...overrides,
        }, projectRoot: realm });
        harness = test;
        const { context } = test;
        context.uiMode.mode = mode;
        context.uiMode.viewsEnabled = true;
        context.io.more = jest.fn().mockResolvedValue(undefined);
        const saved = context.storage.create('players', Player_Def).new!() as LoadedPlayerRecord;
        for (const { prop } of Player_Def) {
            (saved as unknown as Record<string, unknown>)[prop] = (test.player as unknown as Record<string, unknown>)[prop];
        }
        saved.put();
        context.player!.player = saved;
        const state = context.storage.getState();
        state.days = 4;
        state.put();
        test.rng.queueRandomValues([2, 2, 2]);
        return test;
    }

    function actorFor(test: TestHarness) {
        return new ModStore((test.context.storage as SqliteStorage).db)
            .transact(0, test.player!.real_name, actor => actor);
    }

    function storedActor(test: TestHarness) {
        return new ModStore((test.context.storage as SqliteStorage).db).read(0);
    }

    function installObservers(hooks: readonly string[]): void {
        const id = MOD;
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Observe Test"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@state count INTEGER 0 MIN 0 MAX 99',
            ...hooks.map((hook, index) => [
                '@target ' + hook.toUpperCase() + ' observe-' + index + ' DO',
                '  @increment &quest.count BY 1',
                '@end',
            ].join('\n')),
        ].join('\n');
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, source);
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            policy: { maxAutomaticOffersPerDay: 100, automaticOffers: true },
            mods: [{ path: file }],
        }));
    }

    function installDragonObserver(): void {
        const id = MOD;
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Dragon Observe"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@state count INTEGER 0 MIN 0 MAX 9',
            '@target DRAGON.SLAIN slain DO WHEN &player.drag_kills >= 1',
            '  @increment &quest.count BY 1',
            '  @givegold 25',
            '@end',
        ].join('\n');
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, source);
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            policy: { maxAutomaticOffersPerDay: 100, automaticOffers: true },
            mods: [{ path: file }],
        }));
    }

    test('offers on entering and talking in the Red Dragon Inn', async () => {
        installTargets(['inn.enter', 'inn.bartender', 'inn.converse', 'inn.bard']);
        const test = start();
        test.queueKeys(
            'I', '\r',          // enter inn, inn.enter scene
            'T', 'R', '\r',     // open bartender menu, leave it, inn.bartender scene
            'C', 'C', '\r',     // bar conversation, inn.converse scene
            'H', 'R', '\r',     // hear Seth Able, close his menu, inn.bard scene
            'R',                // leave inn
            'Q', 'Y',           // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        for (const target of ['inn.enter', 'inn.bartender', 'inn.converse', 'inn.bard']) {
            expect(test.outputContains('TARGET ' + target)).toBe(true);
        }
        expect(actorFor(test)).toMatchObject({
            offered: 4,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
                [MOD + '/hook-2']: 1,
                [MOD + '/hook-3']: 1,
            },
        });
    });

    test('offers after Flirt and when leaving the Red Dragon Inn', async () => {
        installTargets(['inn.violet', 'inn.leave']);
        const test = start();
        test.queueKeys(
            'I',                // enter inn, no inn.enter binding
            'F', 'R', '\r',     // flirt with Violet, return, inn.violet scene
            'R', '\r',          // leave the inn, inn.leave scene
            'Q', 'Y',           // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('TARGET inn.violet')).toBe(true);
        expect(test.outputContains('TARGET inn.leave')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
            },
        });
    });

    test('offers on entering and interacting in the DarkCloak Tavern', async () => {
        installTargets(['darkcloak.enter', 'darkcloak.bartender', 'darkcloak.chance', 'darkcloak.oldman']);
        const test = start();
        test.queueKeys(
            '\r',               // darkcloak.enter scene
            'C', 'C', '\r',     // converse at the bar, darkcloak.bartender scene
            'T', 'R', '\r',     // talk to Chance, leave his menu, darkcloak.chance scene
            'W', 'R', '\r',     // visit the old man, leave his menu, darkcloak.oldman scene
            'R',                // leave tavern
        );
        await test.context.forest.darkhorseTavern();

        for (const target of ['darkcloak.enter', 'darkcloak.bartender', 'darkcloak.chance', 'darkcloak.oldman']) {
            expect(test.outputContains('TARGET ' + target)).toBe(true);
        }
        expect(actorFor(test)).toMatchObject({
            offered: 4,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
                [MOD + '/hook-2']: 1,
                [MOD + '/hook-3']: 1,
            },
        });
    });

    test('does not offer after backing out of gambling and offers when leaving the DarkCloak Tavern', async () => {
        installTargets(['darkcloak.gamble', 'darkcloak.leave']);
        const test = start();
        jest.spyOn(test.context.blackjack, 'run').mockResolvedValue(undefined);
        test.queueKeys(
            'G', '0',           // gamble, chicken out without a wager
            'R', '\r',          // leave tavern, darkcloak.leave scene
        );
        await test.context.forest.darkhorseTavern();

        expect(test.outputContains('TARGET darkcloak.gamble')).toBe(false);
        expect(test.outputContains('TARGET darkcloak.leave')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: {
                [MOD + '/hook-1']: 1,
            },
        });
    });

    test('offers darkcloak.gamble after a real game and when leaving the DarkCloak Tavern', async () => {
        installTargets(['darkcloak.gamble', 'darkcloak.leave']);
        const test = start();
        test.rng.clearQueue();
        test.rng.queueRandomValues([2, 80]);
        jest.spyOn(test.context.blackjack, 'run').mockResolvedValue(undefined);
        test.queueKeys(
            'G', '1', '\r',     // gamble a gold, win the dagger game, darkcloak.gamble scene
            'R', '\r',          // leave tavern, darkcloak.leave scene
        );
        await test.context.forest.darkhorseTavern();

        expect(test.outputContains('TARGET darkcloak.gamble')).toBe(true);
        expect(test.outputContains('TARGET darkcloak.leave')).toBe(true);
        expect(test.player!.gold).toBe(501);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
            },
        });
    });

    test('offers bank enter, transactions and leave hooks and returns to Town once', async () => {
        installTargets([
            'bank.enter FROM town',
            'bank.withdraw',
            'bank.deposit',
            'bank.transfer',
            'bank.leave TO town',
            'town.enter FROM bank',
        ]);
        const test = start({ gold: 1000, bank: 5000, Record: 0, transferred_gold: 0, leftbank: true, time: 42 });
        const { context } = test;
        context.settings.transfers_on = true;
        context.settings.transfers_per_day = 5;
        context.settings.transfer_amount = 10000;
        context.settings.daily_bank_transfer_gold_cap = 0;
        context.settings.shared_ip_block_bank_transfers = false;
        context.settings.player_blocking = false;
        context.player!.findPlayer = jest.fn().mockResolvedValue(1);
        jest.spyOn(context.player!, 'playerGet').mockReturnValue(makeDefaultPlayerRecord({ name: 'Rival', Record: 1 }));

        test.queueKeys(
            'Y', '\r',          // enter bank, bank.enter scene
            'W', '500', '\r',   // withdraw, bank.withdraw scene
            'D', '200', '\r',   // deposit, bank.deposit scene
            'T', '100', '\r',   // transfer, bank.transfer scene
            'R', '\r',          // leave bank, bank.leave scene
            '\r',               // town.enter FROM bank scene
            'Q', 'Y',           // quit town
        );
        await test.runUntilExit(() => context.town.run());

        for (const text of [
            'TARGET bank.enter FROM town',
            'TARGET bank.withdraw',
            'TARGET bank.deposit',
            'TARGET bank.transfer',
            'TARGET bank.leave TO town',
            'TARGET town.enter FROM bank',
        ]) {
            expect(test.outputContains(text)).toBe(true);
        }
        expect(test.player!.gold).toBe(1300);
        expect(test.player!.bank).toBe(4600);
        expect(actorFor(test)).toMatchObject({
            offered: 6,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
                [MOD + '/hook-2']: 1,
                [MOD + '/hook-3']: 1,
                [MOD + '/hook-4']: 1,
                [MOD + '/hook-5']: 1,
            },
        });
    });

    test('location enter and leave hooks only match their place filters', async () => {
        installTargets([
            'bank.enter FROM forest',
            'bank.leave TO forest',
            'healers.enter FROM forest',
            'healers.leave TO forest',
            'training.enter FROM forest',
            'training.leave TO forest',
            'town.enter FROM forest',
        ]);
        const test = start({ hp: 10, hp_max: 20, gold: 1000, level: 1, exp: 1, seen_master: false, leftbank: true });
        test.queueKeys('Y', 'R', 'H', 'R', 'T', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('TARGET ')).toBe(false);
    });

    test('offers healers enter, healed and leave hooks around paid healing', async () => {
        installTargets([
            'healers.enter FROM town',
            'healers.healed',
            'healers.leave TO town',
            'town.enter FROM healers',
        ]);
        const test = start({ hp: 10, hp_max: 20, gold: 1000, level: 1 });
        test.queueKeys(
            'H', '\r',          // enter healers, healers.enter scene
            'C', '5', '\r',     // heal some, healers.healed scene
            'H', '\r',          // heal all, healers.healed scene and exit
            '\r',               // healers.leave scene
            '\r',               // town.enter FROM healers scene
            'Q', 'Y',           // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('TARGET healers.enter FROM town')).toBe(true);
        expect(test.outputContains('TARGET healers.healed')).toBe(true);
        expect(test.outputContains('TARGET healers.leave TO town')).toBe(true);
        expect(test.outputContains('TARGET town.enter FROM healers')).toBe(true);
        expect(test.player!.hp).toBe(20);
        expect(test.player!.gold).toBe(950);
        expect(actorFor(test)).toMatchObject({
            offered: 5,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 2,
                [MOD + '/hook-2']: 1,
                [MOD + '/hook-3']: 1,
            },
        });
    });

    test('offers healers.healed after partial healing and leaves normally', async () => {
        installTargets(['healers.enter FROM town', 'healers.healed', 'healers.leave TO town']);
        const test = start({ hp: 1, hp_max: 20, gold: 30, level: 1 });
        test.queueKeys(
            'H', '\r',          // enter healers, healers.enter scene
            'H', '\r',          // heal all partially, healers.healed scene
            'R', '\r',          // return, healers.leave scene
            'Q', 'Y',           // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.player!.hp).toBe(7);
        expect(test.player!.gold).toBe(0);
        expect(test.outputContains('TARGET healers.healed')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 3,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
                [MOD + '/hook-2']: 1,
            },
        });
    });

    test('uses forest as the origin and destination for healer visits from the Forest', async () => {
        installTargets(['healers.enter FROM forest', 'healers.leave TO forest']);
        const test = start({ hp: 10, hp_max: 20, gold: 1000, level: 1 });
        test.queueKeys(
            'H', '\r',          // forest menu -> healers, healers.enter scene
            'R', '\r',          // leave healers menu, healers.leave scene
            'R',                // leave forest
        );
        await test.context.forest.run();

        expect(test.outputContains('TARGET healers.enter FROM forest')).toBe(true);
        expect(test.outputContains('TARGET healers.leave TO forest')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
            },
        });
    });

    test('offers forest.enter when returning from the Healers or the DarkCloak Tavern', async () => {
        installTargets(['forest.enter FROM healers', 'forest.enter FROM darkcloak']);
        const test = start({ horse: true, hp: 20, hp_max: 20 });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        jest.spyOn(test.context.blackjack, 'run').mockResolvedValue(undefined);
        test.queueKeys(
            'H', '\r',          // forest -> healers, forest.enter FROM healers scene
            'T', 'R', '\r',     // ride to tavern, leave it, forest.enter FROM darkcloak scene
            'R',                // leave forest
        );
        await test.context.forest.run();

        expect(test.outputContains('TARGET forest.enter FROM healers')).toBe(true);
        expect(test.outputContains('TARGET forest.enter FROM darkcloak')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
            },
        });
    });

    test('offers forest.enter once after the random Dark Horse Tavern encounter', async () => {
        installTargets(['forest.enter FROM darkcloak', 'forest.event']);
        const test = start({ horse: true, hp: 20, hp_max: 20 });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        jest.spyOn(test.context.blackjack, 'run').mockResolvedValue(undefined);
        test.rng.clearQueue();
        test.rng.queueRandomValues([1, 7]);
        test.queueKeys(
            'L',                // forest -> weird event roll 7 (Dark Horse Tavern)
            'R',                // leave tavern
            '\r',               // forest.enter FROM darkcloak scene
            '\r',               // forest.event scene
            'R',                // leave forest
        );
        await test.context.forest.run();

        expect(test.outputContains('TARGET forest.enter FROM darkcloak')).toBe(true);
        expect(test.outputContains('TARGET forest.event')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
            },
        });
    });

    test('does not offer healers.healed when Heal All heals nothing for lack of gold', async () => {
        installTargets(['healers.healed']);
        const test = start({ hp: 10, hp_max: 20, gold: 0, level: 1 });
        test.queueKeys('H', 'R');
        await test.context.healers.run();

        expect(test.outputContains('TARGET healers.healed')).toBe(false);
        expect(storedActor(test)).toBeUndefined();
        expect(test.player!.hp).toBe(10);
        expect(test.player!.gold).toBe(0);
    });

    test('offers training enter, session and leave hooks without training.promoted', async () => {
        installTargets([
            'training.enter FROM town',
            'training.turgon',
            'training.promoted',
            'training.leave TO town',
            'town.enter FROM training',
        ]);
        const test = start({ level: 1, exp: 1, seen_master: false, weapon: 'Stick', hp: 50, hp_max: 50, str: 10, def: 1 });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.queueKeys(
            'T', '\r',          // enter training, training.enter scene
            'A', '\r',          // attack master, training.turgon scene
            'R', '\r',          // leave training, training.leave scene
            '\r',               // town.enter FROM training scene
            'Q', 'Y',           // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('TARGET training.enter FROM town')).toBe(true);
        expect(test.outputContains('TARGET training.turgon')).toBe(true);
        expect(test.outputContains('TARGET training.promoted')).toBe(false);
        expect(test.outputContains('TARGET training.leave TO town')).toBe(true);
        expect(test.outputContains('TARGET town.enter FROM training')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 4,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
                [MOD + '/hook-3']: 1,
                [MOD + '/hook-4']: 1,
            },
        });
    });

    test('offers training.promoted before training.turgon after a winning session', async () => {
        installTargets([
            'training.enter FROM town',
            'training.turgon',
            'training.promoted',
            'training.leave TO town',
            'town.enter FROM training',
        ]);
        const test = start({
            level: 1, exp: 999999, seen_master: false, weapon: 'Stick',
            hp: 32000, hp_max: 32000, str: 32000, def: 10000, clss: 1,
        });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.context.battle.fight = jest.fn().mockImplementation((enemy: any) => {
            enemy.hp = 0;
        });
        test.queueKeys(
            'T', '\r',          // enter training, training.enter scene
            'A', '\r', '\r',    // attack master, training.promoted then training.turgon scenes
            'R', '\r',          // leave training, training.leave scene
            '\r',               // town.enter FROM training scene
            'Q', 'Y',           // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.player!.level).toBe(2);
        const promotedAt = test.output.indexOf('TARGET training.promoted');
        const turgonAt = test.output.indexOf('TARGET training.turgon');
        expect(promotedAt).toBeGreaterThan(-1);
        expect(turgonAt).toBeGreaterThan(promotedAt);
        expect(test.outputContains('TARGET training.enter FROM town')).toBe(true);
        expect(test.outputContains('TARGET training.leave TO town')).toBe(true);
        expect(test.outputContains('TARGET town.enter FROM training')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 5,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
                [MOD + '/hook-2']: 1,
                [MOD + '/hook-3']: 1,
                [MOD + '/hook-4']: 1,
            },
        });
    });

    test('does not offer training session hooks on help, heroes or questions', async () => {
        installTargets(['training.turgon', 'training.promoted', 'training.leave TO town']);
        const test = start({ level: 1, exp: 1, seen_master: false, weapon: 'Stick' });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.context.io.showBuffer = jest.fn();
        test.queueKeys('?', 'V', 'Q', 'R', '\r');
        await test.context.turgons.run();

        expect(test.outputContains('TARGET training.turgon')).toBe(false);
        expect(test.outputContains('TARGET training.promoted')).toBe(false);
        expect(test.outputContains('TARGET training.leave TO town')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: { [MOD + '/hook-2']: 1 },
        });
    });

    test('offers training.turgon once and not after a refused repeat Attack Master', async () => {
        installTargets(['training.turgon']);
        const test = start({ level: 1, exp: 1, seen_master: false, weapon: 'Stick' });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.queueKeys('A', '\r', 'A', 'R');
        await test.context.turgons.run();

        expect((test.output.match(/TARGET training\.turgon/g) ?? [])).toHaveLength(1);
        expect(test.player!.seen_master).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: { [MOD + '/hook-0']: 1 },
        });
    });

    test.each(['ansi', 'modern'] as const)(
        'lists and dispatches bank, healers and training menu commands in %s mode', async mode => {
            installTargets([], [
                '@target BANK.MENU bank-command J "Visit Bank Shrine" SCENE CMD MODES ansi,ui',
                '@target HEALERS.MENU healers-command K "Visit Healers Shrine" SCENE CMD MODES ansi,ui',
                '@target TRAINING.MENU training-command L "Visit Training Shrine" SCENE CMD MODES ansi,ui',
            ]);
            const test = start({
                hp: 10, hp_max: 20, gold: 1000, level: 1, exp: 1,
                seen_master: false, leftbank: true,
            }, mode);
            const menus: Record<string, string[]> = {};
            test.context.events.on(event => {
                if (event.category === 'prompt' && typeof event.promptId === 'string') {
                    menus[event.promptId] = event.options.map(option => option.key + ':' + option.label);
                }
            });
            test.queueKeys(
                'Y', 'J', '\r', 'R',       // bank command and return
                'H', 'K', '\r', 'R',       // healers command and return
                'T', 'L', '\r', 'R',       // training command and return
                'Q', 'Y',                  // quit town
            );
            await test.runUntilExit(() => test.context.town.run());

            expect(menus['bank_menu']).toEqual(expect.arrayContaining(['J:Visit Bank Shrine']));
            expect(menus['healers_menu']).toEqual(expect.arrayContaining(['K:Visit Healers Shrine']));
            expect(menus['turgons_menu']).toEqual(expect.arrayContaining(['L:Visit Training Shrine']));
            expect((test.output.match(/COMMAND SCENE/g) ?? []).length).toBe(3);
            expect(test.outputContains('(J) Visit Bank Shrine')).toBe(mode === 'ansi');
            expect(test.outputContains('(K) Visit Healers Shrine')).toBe(mode === 'ansi');
            expect(test.outputContains('(L) Visit Training Shrine')).toBe(mode === 'ansi');
            expect(test.outputContains('Visit Bank Shrine')).toBe(mode === 'ansi');
            expect(test.outputContains('Visit Healers Shrine')).toBe(mode === 'ansi');
            expect(test.outputContains('Visit Training Shrine')).toBe(mode === 'ansi');
            expect(actorFor(test)).toMatchObject({ offered: 0, pending: null });
        });

    test.each(['ansi', 'modern'] as const)(
        'lists and dispatches weapons and armour menu commands in %s mode', async mode => {
            installTargets([], [
                '@target WEAPONS.MENU weapon-command J "Visit Weapon Shrine" SCENE CMD MODES ansi,ui',
                '@target ARMOUR.MENU armour-command K "Visit Armour Shrine" SCENE CMD MODES ansi,ui',
            ]);
            const test = start({ gold: 1000, level: 1 }, mode);
            const menus: Record<string, string[]> = {};
            test.context.events.on(event => {
                if (event.category === 'prompt' && typeof event.promptId === 'string') {
                    menus[event.promptId] = event.options.map(option => option.key + ':' + option.label);
                }
            });
            test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
            test.queueKeys(
                'K', 'J', '\r', 'R',       // weapons command and return
                'A', 'K', '\r', 'R',       // armour command and return
                'Q', 'Y',                  // quit town
            );
            await test.runUntilExit(() => test.context.town.run());

            expect(menus['king_arthurs_menu']).toEqual(expect.arrayContaining(['J:Visit Weapon Shrine']));
            expect(menus['abduls_armour_menu']).toEqual(expect.arrayContaining(['K:Visit Armour Shrine']));
            expect((test.output.match(/COMMAND SCENE/g) ?? []).length).toBe(2);
            expect(test.outputContains('(J) Visit Weapon Shrine')).toBe(mode === 'ansi');
            expect(test.outputContains('(K) Visit Armour Shrine')).toBe(mode === 'ansi');
            expect(actorFor(test)).toMatchObject({ offered: 0, pending: null });
        });

    test('offers weapons enter, purchase, sell and leave hooks after committed trades', async () => {
        installTargets([
            'weapons.enter FROM town',
            'weapons.purchase',
            'weapons.sell',
            'weapons.leave TO town',
        ]);
        const test = start({ gold: 1000, str: 10, weapon_num: 0, weapon: 'Fists' });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.queueKeys(
            'K', '\r',              // enter weapons, enter scene
            'B', '1', 'Y', '\r',    // buy Stick, purchase scene
            'S', 'Y', '\r',         // sell Stick, sell scene
            'R', '\r',              // leave weapons, leave scene
            'Q', 'Y',               // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        for (const text of [
            'TARGET weapons.enter FROM town',
            'TARGET weapons.purchase',
            'TARGET weapons.sell',
            'TARGET weapons.leave TO town',
        ]) {
            expect(test.outputContains(text)).toBe(true);
        }
        expect(test.player!.weapon_num).toBe(0);
        expect(actorFor(test)).toMatchObject({
            offered: 4,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
                [MOD + '/hook-2']: 1,
                [MOD + '/hook-3']: 1,
            },
        });
    });

    test('offers armour enter, purchase, sell and leave hooks after committed trades', async () => {
        installTargets([
            'armour.enter FROM town',
            'armour.purchase',
            'armour.sell',
            'armour.leave TO town',
        ]);
        const test = start({ gold: 1000, def: 1, arm_num: 0, arm: 'Nothing!' });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.queueKeys(
            'A', '\r',              // enter armour, enter scene
            'B', '1', 'Y', '\r',    // buy Coat, purchase scene
            'S', 'Y', '\r',         // sell Coat, sell scene
            'R', '\r',              // leave armour, leave scene
            'Q', 'Y',               // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        for (const text of [
            'TARGET armour.enter FROM town',
            'TARGET armour.purchase',
            'TARGET armour.sell',
            'TARGET armour.leave TO town',
        ]) {
            expect(test.outputContains(text)).toBe(true);
        }
        expect(test.player!.arm_num).toBe(0);
        expect(actorFor(test)).toMatchObject({
            offered: 4,
            pending: null,
            counts: {
                [MOD + '/hook-0']: 1,
                [MOD + '/hook-1']: 1,
                [MOD + '/hook-2']: 1,
                [MOD + '/hook-3']: 1,
            },
        });
    });

    test('cancelled shop sales fire no sell hooks', async () => {
        installTargets(['weapons.sell', 'armour.sell']);
        const test = start({ weapon_num: 1, arm_num: 1 });
        test.context.io.more = jest.fn().mockResolvedValue(undefined);
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.queueKeys(
            'K', 'S', 'N', 'R',     // cancel weapon sale and leave
            'A', 'S', 'N', 'R',     // cancel armour sale and leave
            'Q', 'Y',               // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('TARGET weapons.sell')).toBe(false);
        expect(test.outputContains('TARGET armour.sell')).toBe(false);
        expect(storedActor(test)).toBeUndefined();
    });

    test('rejected shop sales fire no sell hooks', async () => {
        installTargets(['weapons.sell', 'armour.sell']);
        const test = start({ weapon_num: 0, weapon: 'Fists', arm_num: 0, arm: 'Nothing!' });
        test.context.io.more = jest.fn().mockResolvedValue(undefined);
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.queueKeys(
            'K', 'S', 'R',          // rejected weapon sale and leave
            'A', 'S', 'R',          // rejected armour sale and leave
            'Q', 'Y',               // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('TARGET weapons.sell')).toBe(false);
        expect(test.outputContains('TARGET armour.sell')).toBe(false);
        expect(storedActor(test)).toBeUndefined();
    });

    test('lists other.menu commands after IGM entries and dispatches them', async () => {
        installTargets([], [
            '@target OTHER.MENU other-command X "Visit Crossroads" SCENE CMD MODES ansi,ui',
        ]);
        const test = start();
        const desc = '`2(`01`2) Shrine';
        test.context.igm.createOtherPlaces = jest.fn().mockReturnValue([
            { cmdline: 'shrine', desc: 'Shrine', menu: desc },
        ]);
        const prompts: string[][] = [];
        test.context.events.on(event => {
            if (event.category === 'prompt' && event.promptId === 'other_places') {
                prompts.push(event.options.map(option => option.key + ':' + option.label));
            }
        });
        test.queueKeys(
            'O',                    // enter Other Places
            'X', '\r',              // crossroads command and scene
            'Q',                    // leave Other Places
            'Q', 'Y',               // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(prompts.length).toBeGreaterThan(0);
        const options = prompts[prompts.length - 1];
        expect(options.indexOf('X:Visit Crossroads')).toBeGreaterThan(options.indexOf('1:Shrine'));
        expect(options.indexOf('X:Visit Crossroads')).toBeLessThan(options.indexOf('Q:Quit'));
        expect(test.outputContains('(X) Visit Crossroads')).toBe(true);
        expect(test.outputContains('COMMAND SCENE')).toBe(true);
        expect(actorFor(test)).toMatchObject({ offered: 0, pending: null });
    });

    test('offers player.login once at session start and not on later Town menu turns', async () => {
        installTargets(['player.login']);
        const test = start();
        test.queueKeys(
            '\r',       // player.login scene at the first Town prompt
            'V',        // a later menu turn
            '?',        // another menu turn
            'Q', 'Y',   // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect((test.output.match(/TARGET player\.login/g) ?? [])).toHaveLength(1);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: { [MOD + '/hook-0']: 1 },
        });
    });

    test('offers player.married once after the Violet marriage and returns to the inn menu', async () => {
        installTargets(['player.married']);
        const test = start({ cha: 100, sex: 'M', married_to: -1, seen_violet: false });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.queueKeys(
            'I',                    // enter inn
            'F',                    // flirt with Violet
            'M', '\r',              // marry, player.married scene
            'R',                    // leave inn
            'Q', 'Y',               // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.context.state!.married_to_violet).toBe(0);
        expect(test.outputContains('TARGET player.married')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: { [MOD + '/hook-0']: 1 },
        });
    });

    test('offers player.married once after the Seth Able marriage and returns to the inn menu', async () => {
        installTargets(['player.married']);
        const test = start({ cha: 120, sex: 'F', married_to: -1, seen_violet: false });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.queueKeys(
            'I',                    // enter inn
            'H', 'F', 'M',          // hear Seth, flirt, propose marriage
            'R',                    // leave the bard menu
            '\r',                   // player.married scene
            'R',                    // leave inn
            'Q', 'Y',               // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.context.state!.married_to_seth).toBe(0);
        expect(test.outputContains('TARGET player.married')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: { [MOD + '/hook-0']: 1 },
        });
    });

    test('character.died observe binding applies once while the player is dead', async () => {
        installObservers(['character.died']);
        const test = start();
        const io = test.context.io;
        const deadScreen = io.output.deadScreen.bind(io.output);
        io.deadScreen = jest.fn(async (op: { name: string | null }) => {
            await deadScreen(op);
        });
        io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.player!.dead = true;
        test.player!.hp = 0;
        test.player!.put();
        await io.deadScreen({ name: 'Wolf' });

        expect(storedActor(test)).toMatchObject({
            packages: { [MOD]: { state: { count: 1 } } },
        });
    });

    test.each([0, 1])(
        'dragon.slain observe sees post-kill drag_kills and keeps mod gold after the reset (win_deeds %i)',
        async winDeeds => {
            installDragonObserver();
            const test = start({
                level: 5, hp: 30000, hp_max: 30000, str: 30000, def: 10000,
                gold: 500, drag_kills: 0,
            });
            const state = test.context.state!;
            state.getState = State.prototype.getState.bind(state);
            state.putState = State.prototype.putState.bind(state);
            test.context.settings.win_deeds = winDeeds;
            test.context.io.more = jest.fn().mockResolvedValue(undefined);
            test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
            test.queueKeys('A');
            await test.runUntilExit(() => test.context.battle.fightDragon(false));

            expect(test.player!.drag_kills).toBe(1);
            expect(test.player!.gold).toBe(525);
            expect(storedActor(test)).toMatchObject({
                packages: { [MOD]: { state: { count: 1 } } },
            });
        });


    test('mail.received observe binding applies once when new mail is noticed', async () => {
        installObservers(['mail.received']);
        const test = start();
        test.context.storage.sendMail(0, 'Hello from a friend');
        const mail = test.context.mail;
        const checkMail = Object.getPrototypeOf(mail).checkMail as () => Promise<void>;
        mail.checkMail = jest.fn(async () => {
            await checkMail.call(mail);
        });
        await mail.checkMail();
        expect(storedActor(test)).toMatchObject({
            packages: { [MOD]: { state: { count: 1 } } },
        });
        await mail.checkMail();
        expect(storedActor(test)).toMatchObject({
            packages: { [MOD]: { state: { count: 1 } } },
        });
    });

    test('pvp.victory observe binding applies once after an online duel win', async () => {
        installObservers(['pvp.victory']);
        const test = start({ hp: 1000, hp_max: 1000, str: 100, def: 100, gold: 100, level: 3 });
        test.context.settings.pvp_gold_loot_cap_factor = 1;
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        const opponent = makeDefaultPlayerRecord({
            name: 'Rival', Record: 1, on_now: true, hp: 1, hp_max: 1, str: 1, def: 0,
            gold: 1000, exp: 100, level: 1,
        });
        const onlineBattle = test.context.onlineBattle as unknown as {
            onBattle(op: typeof opponent, first: boolean, action?: string): Promise<void>;
        };
        test.rng.queueRandomValues([0]);
        test.queueKeys('\r', 'A', '\r');
        await onlineBattle.onBattle(opponent, true);

        expect(storedActor(test)).toMatchObject({
            packages: { [MOD]: { state: { count: 1 } } },
        });
    });

    test('pvp.defeat observe binding applies once while the player is dead', async () => {
        installObservers(['pvp.defeat']);
        const test = start({ hp: 10, hp_max: 10, gem: 10 });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        const opponent = makeDefaultPlayerRecord({
            name: 'Rival', Record: 1, on_now: true, weapon: 'Sword',
        });
        const onlineBattle = test.context.onlineBattle as unknown as {
            onBattle(op: typeof opponent, first: boolean, action?: string): Promise<void>;
        };
        test.queueKeys('\r');
        await onlineBattle.onBattle(opponent, false, '50');

        expect(test.player!.dead).toBe(true);
        expect(storedActor(test)).toMatchObject({
            packages: { [MOD]: { state: { count: 1 } } },
        });
    });

    test('disabled mods produce no offers or command lines and create no mod tables', async () => {
        installTargets([
            'bank.enter FROM town', 'bank.withdraw', 'bank.leave TO town',
            'healers.enter FROM town', 'healers.healed', 'healers.leave TO town',
            'training.enter FROM town', 'training.turgon', 'training.promoted', 'training.leave TO town',
            'weapons.enter FROM town', 'weapons.purchase', 'weapons.sell', 'weapons.leave TO town',
            'armour.enter FROM town', 'armour.purchase', 'armour.sell', 'armour.leave TO town',
            'player.married',
            'town.enter FROM bank', 'town.enter FROM healers', 'town.enter FROM training',
            'town.enter FROM weapons', 'town.enter FROM armour', 'town.enter FROM other',
        ], [
            '@target BANK.MENU bank-command J "Visit Bank Shrine" SCENE CMD MODES ansi,ui',
            '@target HEALERS.MENU healers-command K "Visit Healers Shrine" SCENE CMD MODES ansi,ui',
            '@target TRAINING.MENU training-command L "Visit Training Shrine" SCENE CMD MODES ansi,ui',
            '@target WEAPONS.MENU weapon-command M "Visit Weapon Shrine" SCENE CMD MODES ansi,ui',
            '@target ARMOUR.MENU armour-command N "Visit Armour Shrine" SCENE CMD MODES ansi,ui',
            '@target OTHER.MENU other-command P "Visit Crossroads Shrine" SCENE CMD MODES ansi,ui',
        ]);
        process.env.LORD_MODS_ENABLED = 'false';
        const test = start({
            hp: 10, hp_max: 20, gold: 1000, bank: 500, level: 1, exp: 1,
            seen_master: false, weapon: 'Stick', leftbank: true,
        });
        test.context.io.moreNoMail = jest.fn().mockResolvedValue(undefined);
        test.queueKeys(
            'Y', 'W', '100', 'D', '100', 'R',   // bank transactions and return
            'H', 'C', '5', 'R',                 // heal and return
            'T', 'A', 'R',                      // training session and return
            'K', 'S', 'N', 'R',                 // cancelled weapon sale and return
            'A', 'S', 'N', 'R',                 // cancelled armour sale and return
            'O', 'Q',                           // other places and return
            'Q', 'Y',                           // quit town
        );
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('TARGET ')).toBe(false);
        expect(test.outputContains('Visit Bank Shrine')).toBe(false);
        expect(test.outputContains('Visit Healers Shrine')).toBe(false);
        expect(test.outputContains('Visit Training Shrine')).toBe(false);
        expect(test.outputContains('Visit Weapon Shrine')).toBe(false);
        expect(test.outputContains('Visit Armour Shrine')).toBe(false);
        expect(test.outputContains('Visit Crossroads Shrine')).toBe(false);
        expect(test.context.mods).toBeUndefined();
        const storage = test.context.storage as SqliteStorage;
        expect(storage.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'mod_actors'").get()).toBeUndefined();
    });
});