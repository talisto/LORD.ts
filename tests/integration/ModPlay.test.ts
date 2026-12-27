import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { ModHost } from '@lordts/core/mods/ModHost';
import type { PromptEvent } from '@lordts/core/GameEvents';
import { loadRegistry } from '@lordts/core/mods/Registry';
import { Player_Def } from '@lordts/storage/RecordDefs';
import type { LoadedPlayerRecord } from '@lordts/core/types';
import { SessionManager } from '@lordts/core/net/SessionManager';
import { SqliteStorage } from '@lordts/storage/SqliteStorage';
import { ModStore, PENDING_TIMEOUT_MS } from '@lordts/storage/ModStore';
import { TestHarness } from '../harness';
import type Player from '@lordts/core/Player';

const PROJECT = path.resolve(__dirname, '../..');
const EXAMPLE = path.resolve(PROJECT, 'data/mods.example.json');
const MOD = 'town.silver-hart';
const KNIGHT_SCENE = 'A wounded ranger slumps against an oak';
const KNIGHT_PROMISE = 'You tuck the sealed dispatch inside your cloak.';
const KNIGHT_SILENT = 'You take the sealed dispatch.';
const VELL_HANDOVER = 'You kept your word';
const BARGAIN_PIN = 'A fair bargain, if not a noble one.';
const BARGAIN_NOTHING = 'Then the harts owe you a kindness.';
const PIN_GIFT = 'You take the Silver Hart pin from the rim of the well.';
const OATH_FINISHED = 'You fasten the Silver Hart pin to your cloak. The oath is fulfilled.';
const HART_NOD = 'You nod back.';
const GATE_SCENE = 'A hooded warden checks your seal.';

describe('gameplay mods through core gameplay', () => {
    let realm: string;
    let data: string;
    let runtime: string;
    let harness: TestHarness | undefined;

    beforeEach(() => {
        realm = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-mod-play-'));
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
        fs.writeFileSync(path.join(data, 'mods.json'),
            fs.readFileSync(EXAMPLE, 'utf8').replace('"discoveryChancePercent": 25', '"discoveryChancePercent": 100'));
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

    function start(mode: 'ansi' | 'rip' | 'modern', disabled = false, realCombat = false): TestHarness {
        if (disabled) process.env.LORD_MODS_ENABLED = 'false';
        const test = TestHarness.create({ rip: mode === 'rip', playerOverrides: {
            hp: 30000, hp_max: 30000, str: 30000, def: 10000,
        }, projectRoot: realm });
        harness = test;
        const { context } = test;
        context.uiMode.mode = mode;
        context.uiMode.viewsEnabled = true;
        context.txtindex = { MAIN: [], FOREST: [] };
        context.fileUtils.buildRipIndex();
        context.io.more = jest.fn().mockResolvedValue(undefined);
        const saved = context.storage.create('players', Player_Def).new!() as LoadedPlayerRecord;
        for (const { prop } of Player_Def) {
            const source = test.player as unknown as Record<string, unknown>;
            (saved as unknown as Record<string, unknown>)[prop] = source[prop];
        }
        saved.put();
        context.player!.player = saved;
        const state = context.storage.getState();
        state.days = 4;
        state.put();
        // Use the real Forest search, rewards and return paths with one deterministic combat outcome.
        if (!realCombat) jest.spyOn(context.battle, 'fight').mockImplementation(op => {
            op.hp = 0;
            return Promise.resolve('');
        });
        test.rng.queueRandomValues([2, 2, 2]);
        return test;
    }

    function actorFor(test: TestHarness) {
        const storage = test.context.storage as SqliteStorage;
        return new ModStore(storage.db).transact(0, test.player!.real_name, actor => actor);
    }

    function advanceToDay(test: TestHarness, day: number): void {
        const state = test.context.storage.getState();
        state.days = day;
        state.put();
    }

    const gaol = 'town.gallows';

    function localLadyPath(id: string): string {
        return path.join(runtime, 'mods/packages', id, '1.0.0', id + '.ldy2');
    }

    // Test-owned fixtures under tests/fixtures, not shipped packages.
    function installLady(id: string, fixture: string): void {
        const dir = path.join(runtime, 'mods/packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(path.resolve(__dirname, '../fixtures', fixture + '.ldy2'), localLadyPath(id));
    }

    function installSource(id: string, source: string, options: {
        settings?: Record<string, number | boolean>;
        policy?: {
            maxAutomaticOffersPerDay?: number;
            automaticOffers?: boolean;
            maxGoldGivenPerDay?: number;
        };
    } = {}): string {
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, source);
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            ...(options.policy ? { policy: options.policy } : {}),
            mods: [{ path: file, ...(options.settings ? { settings: options.settings } : {}) }],
        }));
        return file;
    }

    test('Lady offers use the normal Forest path, daily limits, god mode and saved stats', async () => {
        const id = 'forest.last-arrow';
        installLady(id, 'last-arrow');
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1, mods: [{ path: localLadyPath(id), settings: { arrowChance: 100 } }],
        }));
        const test = start('modern');
        const { mods, player } = test.context;
        test.queueKeys('F', 'L', '\r', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());
        expect(test.outputContains('the rabbit got away')).toBe(true);
        expect(actorFor(test)).toMatchObject({ offered: 1, pending: null, packages: {} });
        expect(await mods!.offer('forest.victory', player!)).toBe(false);
        test.queueKeys('C', '\r');
        await mods!.forceOffer(id + '/rescue', player!);
        expect(actorFor(test)).toMatchObject({ offered: 1, packages: { [id]: { stamps: ['spared'] } } });
        advanceToDay(test, 5);
        expect(await mods!.offer('forest.victory', player!)).toBe(false);
        expect(mods!.stats(player!)).toEqual([{ kind: 'text', text: 'A one-eyed poacher owes you his life.' }]);
    });

    test('saved jailbreak progress survives a release reload with no item or score drift', async () => {
        const { test, actor } = startGaol('ansi');
        const { mods, player, storage, io, uiMode, state, forest } = test.context;
        test.queueKeys('N', 'H', '\r', 'B', 'C', '\r', 'D', 'T', '\r', 'Q');
        await mods!.runCommand('town.menu', 'E', player!);
        expect(actor().packages[gaol].items).toEqual({ book: 1 });
        installLady(gaol, 'gaol');
        const registry = loadRegistry(PROJECT, {
            format: 1, mods: [{ path: localLadyPath(gaol) }],
        });
        const lady = new ModHost(registry, new ModStore((storage as SqliteStorage).db),
            io, uiMode, state!, enemy => forest.fightQuestEnemy(enemy));
        expect(lady.stats(player!)).toEqual(mods!.stats(player!));
        test.queueKeys('R', 'M', '\r', 'Q');
        await lady.runCommand('forest.menu', 'E', player!);
        expect(actor().packages[gaol].items).toEqual({});
        expect(mods!.achievements(player!)).toEqual(lady.achievements(player!));
        expect(mods!.achievements(player!)).toMatchObject({ score: 30 });
        test.queueKeys('L', 'R', 'Q');
        await mods!.runCommand('town.menu', 'E', player!);
        expect(test.outputContains('All victims may collect')).toBe(true);
    });

    function startGaol(mode: 'ansi' | 'modern' | 'rip') {
        installLady(gaol, 'gaol');
        const entry = localLadyPath(gaol);
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            mods: [{ path: entry }],
        }));
        const test = start(mode, false, true);
        const store = new ModStore((test.context.storage as SqliteStorage).db);
        const menus: string[] = [];
        test.context.events.on(event => {
            if (event.category === 'prompt' && event.promptId === 'mod_choice') {
                menus.push(event.options.map(option => option.key).join(''));
            }
        });
        return { test, menus, actor: () => store.read(0)! };
    }

    describe('Lady gaol release', () => {
        test.each(['ansi', 'modern', 'rip'] as const)('revisits the gaol and exposes Grist in %s', async mode => {
            const { test, actor, menus } = startGaol(mode);
            test.queueKeys(...(mode === 'rip' ? ['F'] : []),
                'E', 'N', 'H', '\r', 'W', 'S', '\r', 'Q',
                'E', 'B', 'C', '\r', 'R', 'B', 'D', 'T', '\r', 'R', 'M', '\r',
                'L', 'R', 'Q', ...(mode === 'rip' ? ['R'] : []), 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());
            expect(menus).toEqual(['NQ', 'HQ', 'WBFQ', 'SBQ', 'BFQ', 'BFQ', 'NCTBQ',
                'DRQ', 'SBQ', 'DRQ', 'TBQ', 'RQ', 'MDBQ', 'LQ', 'RQ', 'Q']);
            expect(test.outputContains('All victims may collect')).toBe(true);
            expect(actor()).toMatchObject({ pending: null, offered: 0, packages: { [gaol]: {
                stamps: ['heard', 'watch', 'open', 'bluff', 'public', 'free'],
            } } });
            expect(actor().packages[gaol].items).toEqual({});
            expect(test.player!.forest_fights).toBe(15);
        });

        test('hidden choices cannot be selected, and thief options are rechecked on input', async () => {
            const { test, actor, menus } = startGaol('ansi');
            const play = () => test.context.mods!.runCommand('town.menu', 'E', test.context.player!);
            test.player!.clss = 1;
            test.queueKeys('N', 'H', '\r', 'F', 'P');
            await play();
            expect(menus.at(-1)).toBe('FBQ');
            expect(actor().packages[gaol].stamps).toEqual(['heard']);
            test.player!.clss = 3;
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.options.some(option => option.key === 'P')) test.player!.clss = 1;
            });
            test.queueKeys('F', 'P', '\r', 'Q');
            await play();
            expect(menus).toContain('PFBQ');
            expect(test.outputContains('The opportunity has passed.')).toBe(true);
            expect(actor().packages[gaol].stamps).toEqual(['heard']);
        });

        test('an interrupted visit keeps committed actions and can resume through a different entrance', async () => {
            const { test, actor, menus } = startGaol('ansi');
            const { io, mods, player, uiMode } = test.context;
            const prompt = io.prompt.bind(io);
            const interrupt = jest.spyOn(io, 'prompt').mockImplementation((...args) => {
                if (args[2] === 'mod_result') throw new Error('disconnected');
                return prompt(...args);
            });
            test.queueKeys('N', 'H');
            await expect(mods!.runCommand('town.menu', 'E', player!)).rejects.toThrow('disconnected');
            interrupt.mockRestore();
            expect(actor().pending).toBeNull();
            uiMode.mode = 'rip';
            test.player!.clss = 3;
            test.queueKeys('F', 'P', '\r', 'D', 'T', '\r', 'R', 'D', '\r', 'Q');
            await mods!.runCommand('forest.menu', 'E', player!);
            expect(menus).toContain('PFBQ');
            expect(actor().packages[gaol].stamps).toEqual(['heard', 'open', 'lock', 'quiet', 'free']);
            expect(actor().packages[gaol].items).toEqual({});
        });

        test('a failed bluff leaves a noncombat rescue route', async () => {
            const { test, actor, menus } = startGaol('modern');
            test.queueKeys('N', 'H', '\r', 'B', 'T', '\r', 'W', 'A', '\r', 'R', 'S', '\r', 'Q');
            await test.context.mods!.runCommand('town.menu', 'E', test.context.player!);
            expect(menus).toContain('ABQ');
            expect(actor().packages[gaol].stamps).toEqual(['heard', 'caught', 'open', 'quiet', 'free']);
        });

        test.each(['ansi', 'modern', 'rip'] as const)('runs actual combat, charges one fight and awards victory once in %s', async mode => {
            const { test, actor, menus } = startGaol(mode);
            const fight = jest.spyOn(test.context.battle, 'fight');
            const before = { gold: test.player!.gold, gem: test.player!.gem, exp: test.player!.exp };
            test.queueKeys('N', 'H', '\r', 'F', 'F', '\r', 'F', 'Y', 'A', '\r', 'Q');
            await test.context.mods!.runCommand('forest.menu', 'E', test.context.player!);
            expect(fight).toHaveBeenCalledTimes(1);
            expect(fight).toHaveBeenCalledWith(expect.objectContaining({ name: 'Grist the Turnkey', is_forest: true }), false, false);
            expect(test.player).toMatchObject({ ...before, forest_fights: 14 });
            expect(menus.at(-1)).toBe('DRQ');
            expect(actor().packages[gaol].stamps).toEqual(['heard', 'open', 'fight']);
            expect(actor().pending).toBeNull();
        });

        test('fleeing keeps the cell locked and zero fights prevents a retry', async () => {
            const { test, actor } = startGaol('ansi');
            test.player!.forest_fights = 1;
            test.queueKeys('N', 'H', '\r', 'F', 'F', 'Y', 'R', '\r', 'F', 'F', '\r', 'Q');
            await test.context.mods!.runCommand('town.menu', 'E', test.context.player!);
            expect(test.outputContains('You escaped')).toBe(true);
            expect(test.outputContains('You need a Forest fight')).toBe(true);
            expect(test.player!.forest_fights).toBe(0);
            expect(actor().packages[gaol].stamps).toEqual(['heard']);
        });

        test('defeat uses Forest death penalties and releases the visit', async () => {
            const { test, actor } = startGaol('ansi');
            Object.assign(test.player!, { exp: 100, gold: 120, hp: 1, def: 0, str: 2 });
            jest.spyOn(test.context.battle, 'say').mockResolvedValue(undefined);
            jest.spyOn(test.context.io, 'deadScreen').mockResolvedValue(undefined);
            test.queueKeys('N', 'H', '\r', 'F', 'F', 'Y', 'A');
            await test.runUntilExit(() => test.context.mods!.runCommand('town.menu', 'E', test.context.player!));
            expect(test.player).toMatchObject({ dead: true, gold: 0, exp: 90, forest_fights: 14 });
            expect(actor().pending).toBeNull();
            expect(actor().packages[gaol].stamps).toEqual(['heard']);
        });
    });

    function installGate(condition?: string, options: {
        setting?: boolean;
        chance?: string;
        selectedSettings?: Record<string, number | boolean>;
    } = {}): void {
        const id = 'test.gate';
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Gate Test"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            ...(options.setting ? ['@setting gateChance NUMBER 50 MIN 0 MAX 100'] : []),
            '@target TOWN.ENTER gate OFFER GATE CHANCE ' + (options.chance ?? '100')
                + (condition === undefined ? '' : ' WHEN ' + condition),
            '@#GATE',
            '@display',
            GATE_SCENE,
            '@enddisplay',
            '@menu DEFAULT C',
            '  @option C "Continue" EXIT',
            '@endmenu',
        ].join('\n');
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, source);
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            mods: [{
                path: file,
                ...(options.selectedSettings ? { settings: options.selectedSettings } : {}),
            }],
        }));
    }

    /** Installs one package whose offer bindings may carry FROM or TO place filters. */
    function installBoundaries(targets: string[], scenes: string[]): void {
        const id = 'test.places';
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, [
            '@verreq 500', '@#INSTALL', '@eventname "Boundaries"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            ...targets,
            ...scenes,
        ].join('\n'));
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            policy: { maxAutomaticOffersPerDay: 100, automaticOffers: true },
            mods: [{ path: file }],
        }));
    }

    function placeScene(id: string, marker: string): string[] {
        return [
            '@#' + id.toUpperCase(),
            '@display',
            marker,
            '@enddisplay',
            '@menu DEFAULT C',
            '  @option C "Continue" EXIT',
            '@endmenu',
        ];
    }

    test('town.enter greets the first Town prompt once and skips redraws', async () => {
        installBoundaries(['@target TOWN.ENTER welcome OFFER GREETING'], placeScene('greeting', 'LOGIN GREETING'));
        const test = start('ansi');
        test.queueKeys('\r', '?', 'D', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('LOGIN GREETING')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: { 'test.places/welcome': 1 },
        });
    });

    test('town.enter reports the arrival origin through FROM filters', async () => {
        installBoundaries(
            ['@target TOWN.ENTER from-forest OFFER FOREST-GATE FROM FOREST',
             '@target TOWN.ENTER from-bank OFFER BANK-GATE FROM BANK'],
            [...placeScene('forest-gate', 'ORIGIN FOREST'), ...placeScene('bank-gate', 'ORIGIN BANK')],
        );
        const test = start('ansi');
        // Login matches neither filter; each child location returns with its own origin.
        test.queueKeys('F', 'R', '\r', 'Y', 'R', '\r', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('ORIGIN FOREST')).toBe(true);
        expect(test.outputContains('ORIGIN BANK')).toBe(true);
        expect(test.context.mods!.listOffers().map(offer => offer.on + (offer.place === undefined ? '' : ':' + offer.place)))
            .toEqual(['town.enter:bank', 'town.enter:forest']);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: { 'test.places/from-forest': 1, 'test.places/from-bank': 1 },
        });
    });

    test('town.leave fires with the chosen destination through TO filters', async () => {
        installBoundaries(
            ['@target TOWN.LEAVE to-forest OFFER LEAVE-FOREST TO FOREST',
             '@target TOWN.LEAVE to-inn OFFER LEAVE-INN TO INN'],
            [...placeScene('leave-forest', 'LEAVING TO THE FOREST'), ...placeScene('leave-inn', 'LEAVING TO THE INN')],
        );
        const test = start('ansi');
        test.queueKeys('F', '\r', 'R', 'I', '\r', 'R', '\r', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('LEAVING TO THE FOREST')).toBe(true);
        expect(test.outputContains('LEAVING TO THE INN')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: { 'test.places/to-forest': 1, 'test.places/to-inn': 1 },
        });
    });

    test('forest.enter and forest.leave bracket the Forest visit', async () => {
        installBoundaries(
            ['@target FOREST.ENTER arrive OFFER WOODS-ENTER', '@target FOREST.LEAVE depart OFFER WOODS-LEAVE'],
            [...placeScene('woods-enter', 'ENTERING THE FOREST'), ...placeScene('woods-leave', 'LEAVING THE FOREST')],
        );
        const test = start('ansi');
        test.queueKeys('F', '\r', 'R', '\r', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('ENTERING THE FOREST')).toBe(true);
        expect(test.outputContains('LEAVING THE FOREST')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: { 'test.places/arrive': 1, 'test.places/depart': 1 },
        });
    });

    test('forest.fled fires when an ordinary fight ends with the monster standing', async () => {
        installBoundaries(['@target FOREST.FLED escaped OFFER ESCAPE'], placeScene('escape', 'FLED THE FIGHT'));
        const test = start('ansi');
        jest.spyOn(test.context.battle, 'fight').mockImplementation(() => Promise.resolve(''));
        test.queueKeys('F', 'L', '\r', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('FLED THE FIGHT')).toBe(true);
        expect(test.player!.forest_fights).toBe(14);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: { 'test.places/escaped': 1 },
        });
    });

    test('forest.event fires after a weird event finishes', async () => {
        installBoundaries(['@target FOREST.EVENT strange OFFER WONDER'], placeScene('wonder', 'A WEIRD EVENT PASSED'));
        const test = start('ansi');
        test.rng.clearQueue();
        test.rng.queueRandomValues([1, 6]);
        test.queueKeys('F', 'L', '\r', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains('A WEIRD EVENT PASSED')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: { 'test.places/strange': 1 },
        });
    });

    test.each(['ansi', 'rip', 'modern'] as const)('plays both scenes in %s mode', async mode => {
        const test = start(mode);
        const { context } = test;
        const drawRip = jest.spyOn(context.display, 'showRipLines');
        const choices: string[][] = [];
        const optionFields: string[][] = [];
        const images: string[] = [];
        context.events.on(event => {
            if (event.category === 'prompt' && event.view?.kind === 'mod_scene'
                && event.view.data.artwork) {
                images.push(event.view.data.artwork.id);
            }
            if (event.category === 'prompt' && event.promptId === 'mod_choice') {
                choices.push(event.options.map(option => option.key + option.label));
                optionFields.push(...event.options.map(option => Object.keys(option).sort()));
            }
        });

        test.queueKeys('F', 'L', 'P', '\r', 'R', 'H', '\r', 'Q', 'Y');
        await test.runUntilExit(() => context.town.run());

        expect(test.outputContains(KNIGHT_PROMISE)).toBe(true);
        expect(test.outputContains(VELL_HANDOVER)).toBe(true);
        expect(choices).toEqual([
            ['PPromise to deliver it', 'TTake it without a word', 'LLeave him be'],
            ['HHand over the dispatch', 'AAsk what the oath is worth', 'RRead the dispatch first', 'WWalk away'],
        ]);
        const imagesSent = mode === 'modern' ? 4 : 0;
        expect(images).toHaveLength(imagesSent);
        expect([...new Set(images)]).toHaveLength(imagesSent / 2);
        expect(images.slice(0, 2)).toEqual(images.slice(0, 1).concat(images.slice(0, 1)));
        expect(images.slice(2)).toEqual(images.slice(2, 3).concat(images.slice(2, 3)));
        expect(test.player!.forest_fights).toBe(14);
        expect(optionFields).toEqual(Array.from({ length: 7 }, () => ['key', 'label']));
        const modPanels = drawRip.mock.calls.filter(([section]) => section.startsWith('MOD-'));
        expect(modPanels).toHaveLength(0);
        expect(test.outputContains('THE SILVER HART')).toBe(false);
        expect(test.output).toContain('\x1b[0;1;33;40m');
        expect(test.output).toContain('\x1b[0;1;36;40m');
        expect(test.output).toMatch(/(?:-=){6,}/);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: {
                'town.silver-hart/find-knight': 1,
                'town.silver-hart/meet-vell': 1,
            },
            packages: {
                [MOD]: {
                    version: 1,
                    state: { sworn: true, resolved: true, epilogue: false, honor: 2 },
                    items: {},
                    stamps: ['oath-sworn', 'oathkeeper'],
                },
            },
        });
    });

    test.each(['ansi', 'rip'] as const)('local mods can still opt into %s artwork', async mode => {
        const dir = path.join(runtime, 'mods/packages/test.art/1.0.0');
        fs.mkdirSync(path.join(dir, 'art'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'art/test.ans'), '\x1b[1;33mHEADER TEST');
        fs.writeFileSync(path.join(dir, 'art/test.rip'), '!|c06|L00000Z0Z\n');
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Artwork"', '@authid test.art',
            '@version 1.0.0', '@stateversion 1',
            '@target TOWN.ENTER gate OFFER GATE',
            '@#GATE',
            '@ansi "art/test.ans"',
            '@rip "art/test.rip"',
            '@display',
            GATE_SCENE,
            '@enddisplay',
            '@menu DEFAULT C',
            '  @option C "Continue" EXIT',
            '@endmenu',
        ].join('\n');
        const file = path.join(dir, 'test.art.ldy2');
        fs.writeFileSync(file, source);
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            mods: [{ path: file }],
        }));
        const test = start(mode);
        const drawRip = jest.spyOn(test.context.display, 'showRipLines');
        test.queueKeys('C', 'F', 'R', 'C', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());
        expect(test.outputContains(GATE_SCENE)).toBe(true);
        expect(test.outputContains('HEADER TEST')).toBe(mode === 'ansi');
        const panels = drawRip.mock.calls.filter(([section]) => section.startsWith('MOD-'));
        expect(panels).toHaveLength(mode === 'rip' ? 2 : 0);
        expect(panels.some(([, lines]) => lines.join('').includes('<>C<>C'))).toBe(mode === 'rip');
    });

    test('RIP scenes fall back to stock panels when no art is packaged', async () => {
        const test = start('rip');
        const drawRip = jest.spyOn(test.context.display, 'showRipLines');
        test.queueKeys('F', 'L', 'P', '\r', 'R', 'H', '\r', 'Q');
        await test.runUntilExit(() => test.context.town.run());
        expect(drawRip.mock.calls.some(([section]) => section.startsWith('MOD-'))).toBe(false);
        expect(test.context.io.showRip).toHaveBeenCalledWith('W1');
        expect(test.outputContains(VELL_HANDOVER)).toBe(true);
    });

    describe('structured mod scenes', () => {
        function writeArtwork(file: string, bytes: Buffer): string {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, bytes);
            return createHash('sha256').update(bytes).digest('hex');
        }

        function webp(): Buffer {
            const bytes = Buffer.alloc(20);
            bytes.write('RIFF', 0, 'ascii');
            bytes.writeUInt32LE(12, 4);
            bytes.write('WEBP', 8, 'ascii');
            return bytes;
        }

        const source = (id: string): string => [
            '@verreq 500', '@#INSTALL', '@eventname "The Double Hanging"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@stamps marked',
            '@target TOWN.MENU open G "Enter the gaol" SCENE YARD MODES ansi,ui',
            '@#YARD',
            '@heading "The Man With the Keys"',
            '@art "art/yard.webp" ALT "The gaol yard"',
            '@sound coin',
            '@display',
            '`$Grist dozes`7 on a stool.',
            '@enddisplay',
            '@divider',
            '@any "A plain line." | "Another plain line."',
            '@menu DEFAULT Q',
            '  @option F "Fight Grist for the keys" DO',
            '    @stamp marked',
            '    @result "The keys are yours."',
            '  @end',
            '  @option Q "Leave the gaol" EXIT',
            '@endmenu',
        ].join('\n');

        test('builds the full structured scene view from the contract fixture', async () => {
            const file = installSource('test.structured', source('test.structured'));
            const id = writeArtwork(path.join(path.dirname(file), 'art/yard.webp'), webp());
            const test = start('modern');
            const { mods, player, events } = test.context;
            const views: { data: unknown }[] = [];
            const data: unknown[] = [];
            events.on(event => {
                if (event.category === 'prompt' && event.view?.kind === 'mod_scene') {
                    views.push(event.view);
                    data.push(event.view.data);
                }
            });
            (mods as unknown as { draw: (max: number) => number }).draw = jest.fn(() => 0);
            test.queueKeys('F', '\r');
            await mods!.runCommand('town.menu', 'G', player!);

            expect(views[0]).toMatchObject({
                kind: 'mod_scene', version: 1, source: 'core', complete: false,
            });
            expect(data).toEqual([{
                phase: 'mod_choice',
                title: 'The Double Hanging',
                heading: 'The Man With the Keys',
                artwork: { id, alt: 'The gaol yard' },
                lines: [
                    { divider: true },
                    { spans: [{ text: 'Grist dozes', color: 'gold', bold: true }, { text: ' on a stool.' }] },
                    { divider: true },
                    'A plain line.',
                ],
                choices: [{ key: 'F', label: 'Fight Grist for the keys' }, { key: 'Q', label: 'Leave the gaol' }],
                defaultKey: 'Q',
                sound: 'coin',
            }, {
                phase: 'mod_result',
                title: 'The Double Hanging',
                heading: 'The Man With the Keys',
                artwork: { id, alt: 'The gaol yard' },
                lines: [{ spans: [{ text: 'The keys are yours.', color: 'green', bold: true }] }],
                sound: 'coin',
            }]);
        });

        test('emits the result view with one line and no choices', async () => {
            const file = installSource('test.structured.result', source('test.structured.result'));
            writeArtwork(path.join(path.dirname(file), 'art/yard.webp'), webp());
            const test = start('modern');
            const { mods, player, events } = test.context;
            const views: { data: unknown }[] = [];
            events.on(event => {
                if (event.category === 'prompt' && event.view?.kind === 'mod_scene') {
                    views.push(event.view);
                }
            });
            (mods as unknown as { draw: (max: number) => number }).draw = jest.fn(() => 0);
            test.queueKeys('F', '\r');
            await mods!.runCommand('town.menu', 'G', player!);
            expect(views).toHaveLength(2);
            expect(views[1].data).toMatchObject({
                phase: 'mod_result',
                lines: [{ spans: [{ text: 'The keys are yours.', color: 'green', bold: true }] }],
            });
            expect(views[1].data).not.toHaveProperty('choices');
            expect(views[1].data).not.toHaveProperty('defaultKey');
        });

        test('emits a mod_scene view for a scene without artwork', async () => {
            installSource('test.no-art', [
                '@verreq 500', '@#INSTALL', '@eventname "Plain Scene"', '@authid test.no-art',
                '@version 1.0.0', '@stateversion 1',
                '@target TOWN.MENU visit J "Visit" SCENE ROOM MODES ansi,ui',
                '@#ROOM',
                '@display',
                'A plain room.',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n'));
            const test = start('modern');
            const { mods, player, events } = test.context;
            const views: { data: unknown }[] = [];
            events.on(event => {
                if (event.category === 'prompt' && event.view?.kind === 'mod_scene') {
                    views.push(event.view);
                }
            });
            test.queueKeys('L');
            await mods!.runCommand('town.menu', 'J', player!);
            expect(views).toHaveLength(1);
            expect(views[0].data).toEqual({
                phase: 'mod_choice',
                title: 'Plain Scene',
                lines: ['A plain room.'],
                choices: [{ key: 'L', label: 'Leave' }],
                defaultKey: 'L',
            });
            expect(views[0].data).not.toHaveProperty('artwork');
        });
    });

    describe('menu landmarks', () => {
        test('sends landmarks for Town commands that declare AT and keeps options plain', async () => {
            installSource('test.landmarks', [
                '@verreq 500', '@#INSTALL', '@eventname "Landmarks"', '@authid test.landmarks',
                '@version 1.0.0', '@stateversion 1',
                '@target TOWN.MENU visit G "Visit the market" SCENE ROOM MODES ansi,ui AT 88 20 10 24',
                '@target TOWN.MENU plain N "Plain command" SCENE ROOM MODES ansi,ui',
                '@#ROOM',
                '@display',
                'A stall.',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n'));
            const test = start('ansi');
            const { mods, player, events } = test.context;
            expect(mods!.commands('town.menu', player!)).toEqual([
                expect.objectContaining({ key: 'N', label: 'Plain command' }),
                expect.objectContaining({
                    key: 'G', label: 'Visit the market', landmark: { x: 88, y: 20, w: 10, h: 24 },
                }),
            ]);
            expect(mods!.commands('town.menu', player!)[1].landmark).toEqual({ x: 88, y: 20, w: 10, h: 24 });
            const prompts: PromptEvent[] = [];
            events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'main_menu') prompts.push(event);
            });
            test.queueKeys('Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());
            expect(prompts.length).toBeGreaterThan(0);
            expect(prompts[0].landmarks).toEqual([{ key: 'G', x: 88, y: 20, w: 10, h: 24 }]);
            expect(prompts[0].options.find(option => option.key === 'G'))
                .toEqual({ key: 'G', label: 'Visit the market' });
            expect(prompts[0].options.every(option => !('landmark' in option))).toBe(true);
        });

        test('leaves a prompt without landmark commands unchanged', async () => {
            installSource('test.no-landmarks', [
                '@verreq 500', '@#INSTALL', '@eventname "No Landmarks"', '@authid test.no-landmarks',
                '@version 1.0.0', '@stateversion 1',
                '@target TOWN.MENU plain N "Plain command" SCENE ROOM MODES ansi,ui',
                '@#ROOM',
                '@display',
                'A stall.',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n'));
            const test = start('ansi');
            const prompts: PromptEvent[] = [];
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'main_menu') prompts.push(event);
            });
            test.queueKeys('Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());
            expect(prompts.length).toBeGreaterThan(0);
            expect(prompts[0]).not.toHaveProperty('landmarks');
        });

        test('sends landmarks on the DarkCloak Tavern prompt', async () => {
            installSource('test.landmarks.darkcloak', [
                '@verreq 500', '@#INSTALL', '@eventname "Tavern Landmarks"', '@authid test.landmarks.darkcloak',
                '@version 1.0.0', '@stateversion 1',
                '@target DARKCLOAK.MENU visit X "Visit the cellar" SCENE ROOM MODES ansi,ui AT 12.5 40 20 35',
                '@#ROOM',
                '@display',
                'A dark cellar.',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n'));
            const test = start('ansi');
            jest.spyOn(test.context.blackjack, 'run').mockResolvedValue(undefined);
            const prompts: PromptEvent[] = [];
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'darkcloak_menu') prompts.push(event);
            });
            test.queueKeys('R');
            await test.context.forest.darkhorseTavern();
            expect(prompts.length).toBeGreaterThan(0);
            expect(prompts[0].landmarks).toEqual([{ key: 'X', x: 12.5, y: 40, w: 20, h: 35 }]);
            expect(prompts[0].options.find(option => option.key === 'X'))
                .toEqual({ key: 'X', label: 'Visit the cellar' });
        });
    });

    test('shows ANSI artwork only when the terminal has room for rows plus eight and width plus two', async () => {
        const file = installSource('test.ansi-size', [
            '@verreq 500', '@#INSTALL', '@eventname "ANSI Size"', '@authid test.ansi-size',
            '@version 1.0.0', '@stateversion 1',
            '@target TOWN.MENU look J "Look at art" SCENE GATE MODES ansi,ui',
            '@#GATE',
            '@ansi "art/header.ans"',
            '@display',
            GATE_SCENE,
            '@enddisplay',
            '@menu DEFAULT C',
            '  @option C "Continue" EXIT',
            '@endmenu',
        ].join('\n'));
        const artFile = path.join(path.dirname(file), 'art/header.ans');
        fs.mkdirSync(path.dirname(artFile), { recursive: true });
        fs.writeFileSync(artFile, Array.from({ length: 10 }, (_, index) => 'ARTLINE' + index).join('\n'));
        const test = start('ansi');
        const { mods, player } = test.context;
        const show = async () => {
            test.queueKeys('C');
            await mods!.runCommand('town.menu', 'J', player!);
        };

        test.session.cols = 80;
        test.session.rows = 17;
        await show();
        expect(test.outputContains('ARTLINE0')).toBe(false);
        test.clearOutput();
        test.session.rows = 18;
        await show();
        expect(test.outputContains('ARTLINE0')).toBe(true);
        test.clearOutput();
        test.session.rows = 24;
        test.session.cols = 9;
        await show();
        expect(test.outputContains('ARTLINE0')).toBe(false);
        test.clearOutput();
        test.session.cols = 10;
        await show();
        expect(test.outputContains('ARTLINE0')).toBe(true);
    });

    test('uses the tall RIP panel and its declared artwork height', async () => {
        const file = installSource('test.tall-rip', [
            '@verreq 500', '@#INSTALL', '@eventname "Tall RIP"', '@authid test.tall-rip',
            '@version 1.0.0', '@stateversion 1',
            '@target FOREST.MENU enter E "Enter the scene" SCENE GATE MODES rip',
            '@#GATE',
            '@rip "art/tall.rip" PANEL tall',
            '@display',
            GATE_SCENE,
            '@enddisplay',
            '@menu DEFAULT C',
            '  @option C "Continue" EXIT',
            '@endmenu',
        ].join('\n'));
        const artFile = path.join(path.dirname(file), 'art/tall.rip');
        fs.mkdirSync(path.dirname(artFile), { recursive: true });
        fs.writeFileSync(artFile, '!|c06|L00005A5A\n');
        const test = start('rip');
        const drawRip = jest.spyOn(test.context.display, 'showRipLines');
        test.queueKeys('C');
        await test.context.mods!.runCommand('forest.menu', 'E', test.context.player!);
        const panels = drawRip.mock.calls.filter(([section]) => section.startsWith('MOD-'));
        expect(panels).toHaveLength(1);
        const lines = panels[0][1];
        expect(lines).toContain('!|c06|L00005A5A');
        expect(lines).toContain('!|c06|R0F66HC9P');
        expect(lines.some(line => line.includes('5L00000000<>C<>C'))).toBe(true);
        expect(lines).toContain('!|w030G240O02|#|#|#');
    });

    test('awards the Silver Hart pin on a later day after asking for nothing in the bargain', async () => {
        const test = start('ansi');
        const { context } = test;
        test.queueKeys('F', 'L', 'P', '\r', 'R', 'A', 'G', '\r', 'Q', 'Y');
        await test.runUntilExit(() => context.town.run());

        expect(test.outputContains(BARGAIN_NOTHING)).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            packages: {
                [MOD]: {
                    version: 1,
                    state: { sworn: true, resolved: true, epilogue: false, honor: 2 },
                    items: {},
                    stamps: ['oath-sworn', 'oathkeeper'],
                },
            },
        });

        advanceToDay(test, 5);
        test.clearOutput();
        // The pin offer meets the returning player at the first Town prompt of the day.
        test.queueKeys('A', '\r', 'Q', 'Y');
        await test.runUntilExit(() => context.town.run());

        expect(test.outputContains('Vell is gone, but a Silver Hart pin lies on the rim of the well.')).toBe(true);
        expect(test.outputContains(PIN_GIFT)).toBe(true);
        expect(actorFor(test)).toMatchObject({
            day: 5,
            offered: 1,
            pending: null,
            counts: { 'town.silver-hart/hart-gift': 1 },
            packages: {
                [MOD]: {
                    version: 1,
                    state: { sworn: true, resolved: true, epilogue: true, oath_complete: false, honor: 2 },
                    items: { pin: 1 },
                    stamps: ['oath-sworn', 'oathkeeper', 'friend-of-the-hart'],
                },
            },
        });
    });

    test.each(['ansi', 'modern'] as const)('uses the conditional town command to finish the Silver Hart oath in %s mode', async mode => {
        const test = start(mode);
        const { context } = test;
        const storage = context.storage as SqliteStorage;
        new ModStore(storage.db).transact(0, test.player!.real_name, actor => {
            actor.packages[MOD] = {
                version: 1,
                state: { sworn: true, resolved: true, epilogue: true, oath_complete: false, honor: 2 },
                items: { pin: 1 },
                stamps: ['oath-sworn', 'oathkeeper', 'friend-of-the-hart'],
            };
            return true;
        });
        const menus: string[][] = [];
        context.events.on(event => {
            if (event.category === 'prompt' && event.promptId === 'main_menu') {
                menus.push(event.options.map(option => option.key));
            }
        });

        test.queueKeys('N', 'J', 'O', '\r', 'Q', 'Y');
        await test.runUntilExit(() => context.town.run());

        expect(menus).toHaveLength(2);
        expect(menus[0]).toContain('J');
        expect(menus[1]).not.toContain('J');
        expect(test.outputContains(OATH_FINISHED)).toBe(true);
        expect(test.outputContains('Wear the Silver Hart pin')).toBe(mode === 'ansi');
        expect(actorFor(test)).toMatchObject({
            pending: null,
            packages: {
                [MOD]: {
                    version: 1,
                    state: { sworn: true, resolved: true, epilogue: true, oath_complete: true, honor: 2 },
                    items: { pin: 1 },
                    stamps: ['oath-sworn', 'oathkeeper', 'friend-of-the-hart', 'oath-complete'],
                },
            },
        });

        test.clearOutput();
        test.queueKeys('\r');
        await context.io.output.showStats();
        expect(test.outputContains('Story items:')).toBe(true);
        expect(test.outputContains('Story item: Silver Hart pin')).toBe(true);
        expect(test.outputContains("The Silver Hart's Oath is complete.")).toBe(true);
        expect(test.outputContains('Achievement Score: 35 / 110')).toBe(true);
        expect(test.outputContains('[Earned] Friend of the Hart (20 points)')).toBe(true);
    });

    test.each(['ansi', 'modern', 'rip'] as const)('finishes the paid bargain on Town return in %s', async mode => {
        const test = start(mode);
        const { context } = test;
        test.queueKeys('F', 'L', 'T', '\r', 'R', 'A', 'P', '\r', 'Q', 'Y');
        await test.runUntilExit(() => context.town.run());

        expect(test.outputContains(KNIGHT_SILENT)).toBe(true);
        expect(test.outputContains(BARGAIN_PIN)).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            packages: {
                [MOD]: {
                    version: 1,
                    state: { sworn: true, resolved: true, epilogue: false, honor: 1 },
                    items: { pin: 1 },
                    stamps: ['paid-oath'],
                },
            },
        });

        advanceToDay(test, 5);
        test.clearOutput();
        // The wear-pin offer meets the returning player at the first Town prompt of the day.
        test.queueKeys('O', '\r', 'Q', 'Y');
        await test.runUntilExit(() => context.town.run());

        expect(test.outputContains(OATH_FINISHED)).toBe(true);
        expect(actorFor(test)).toMatchObject({
            counts: { 'town.silver-hart/wear-pin': 1 },
            packages: { [MOD]: {
                state: { epilogue: true, oath_complete: true, honor: 1 },
                stamps: ['paid-oath', 'oath-complete'],
            } },
        });
        expect(actorFor(test)!.packages[MOD].items).toEqual({ pin: 1 });
    });

    test.each(['K', 'B'])('resolves the read branch %s without stranding an item', async key => {
        const test = start('rip');
        test.queueKeys('F', 'L', 'P', '\r', 'R', 'R', key, '\r', 'Q');
        await test.runUntilExit(() => test.context.town.run());
        advanceToDay(test, 5);
        // The epilogue offer meets the returning player at the first Town prompt of the day.
        test.queueKeys(key === 'K' ? 'G' : 'N', '\r', 'Q');
        await test.runUntilExit(() => test.context.town.run());
        expect(test.outputContains(key === 'K' ? 'The boy takes her hand' : HART_NOD)).toBe(true);
        const progress = actorFor(test)!.packages[MOD];
        expect(progress.items).toEqual({});
        expect(progress.state.oath_complete).toBe(true);
    });

    test.each([
        ['H', 'You press the broken seal shut and pass the dispatch to Vell.', 2, {}, 'oathkeeper'],
        ['B', 'You tell Vell the ranger died bravely, then feed the dispatch to the fire.', 1, {}, 'burned-dispatch'],
        ['K', 'You close your hand over the dispatch.', 0, { dispatch: 1 }, 'kept-dispatch'],
    ] as const)('reading the dispatch and choosing %s has its own consequence', async (
        key, result, honor, items, stamp,
    ) => {
        const test = start('ansi');
        test.queueKeys('F', 'L', 'T', '\r', 'R', 'R', key, '\r', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(result)).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            packages: {
                [MOD]: {
                    version: 1,
                    state: { sworn: true, resolved: true, epilogue: false, honor },
                    items,
                    stamps: [stamp],
                },
            },
        });
    });

    test('Enter declines the ranger, spends the daily offer and allows a later day', async () => {
        const test = start('ansi');
        test.queueKeys('F', 'L', '\r', 'L', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(KNIGHT_SCENE)).toBe(true);
        expect(test.outputContains(KNIGHT_PROMISE)).toBe(false);
        expect(test.outputContains(KNIGHT_SILENT)).toBe(false);
        expect(test.player!.forest_fights).toBe(13);
        let actor = actorFor(test);
        expect(actor).toMatchObject({
            offered: 1,
            pending: null,
            counts: { 'town.silver-hart/find-knight': 1 },
            packages: { [MOD]: { state: { forest_wins: 2 }, items: {}, stamps: [] } },
        });

        advanceToDay(test, 5);
        test.clearOutput();
        test.queueKeys('F', 'L', '\r', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(KNIGHT_SCENE)).toBe(true);
        actor = actorFor(test);
        expect(actor).toMatchObject({
            day: 5,
            offered: 1,
            pending: null,
            counts: { 'town.silver-hart/find-knight': 1 },
            packages: { [MOD]: { state: { forest_wins: 3 }, items: {}, stamps: [] } },
        });
    });

    test('declining Vell with Enter keeps the dispatch until a later day', async () => {
        const test = start('ansi');
        const { context } = test;
        test.queueKeys('F', 'L', 'P', '\r', 'R', '\r', 'F', 'R', 'Q', 'Y');
        await test.runUntilExit(() => context.town.run());

        expect(test.outputContains(KNIGHT_PROMISE)).toBe(true);
        expect(test.outputContains(VELL_HANDOVER)).toBe(false);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            pending: null,
            counts: {
                'town.silver-hart/find-knight': 1,
                'town.silver-hart/meet-vell': 1,
            },
            packages: {
                [MOD]: {
                    version: 1,
                    state: { sworn: true, resolved: false, epilogue: false, honor: 0 },
                    items: { dispatch: 1 },
                    stamps: ['oath-sworn'],
                },
            },
        });

        advanceToDay(test, 5);
        test.clearOutput();
        // The follow-up offer meets the player returning to Town from the Forest.
        test.queueKeys('F', 'R', 'H', '\r', 'Q', 'Y');
        await test.runUntilExit(() => context.town.run());

        expect(test.outputContains(VELL_HANDOVER)).toBe(true);
        expect(actorFor(test)).toMatchObject({
            day: 5,
            offered: 1,
            pending: null,
            counts: { 'town.silver-hart/meet-vell': 1 },
            packages: {
                [MOD]: {
                    version: 1,
                    state: { sworn: true, resolved: true, epilogue: false, honor: 2 },
                    items: {},
                    stamps: ['oath-sworn', 'oathkeeper'],
                },
            },
        });
    });

    test('scales enemy stats from the active player when fighting', async () => {
        const id = 'test.scale';
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, [
            '@verreq 500', '@#INSTALL', '@eventname "Scale Test"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@stamps fought',
            '@enemy guard',
            '  @name "Gate Guard"',
            '  @weapon "Iron spear"',
            '  @hp 2 * &player.level + 10',
            '  @strength 0.5 * &player.str + 2',
            '  @death "The guard falls."',
            '@end',
            '@target TOWN.ENTER challenge OFFER ARENA',
            '@#ARENA',
            '@display',
            'A guard blocks the way.',
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option F "Fight the guard" DO',
            '    @battle guard',
            '    @stamp fought',
            '    @result "You win."',
            '  @end',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n'));
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1, mods: [{ path: file }],
        }));
        const test = start('ansi');
        test.player!.level = 4;
        test.player!.str = 40;
        const fight = jest.mocked(test.context.battle.fight);
        let seen: { name: string; hp: number; str: number } | undefined;
        fight.mockImplementation(op => {
            seen = { name: op.name, hp: op.hp, str: op.str };
            op.hp = 0;
            return Promise.resolve('');
        });
        test.queueKeys('F', 'Y', '\r', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(seen).toEqual({ name: 'Gate Guard', hp: 18, str: 22 });
        expect(test.outputContains('Gate Guard - 18 HP, 22 strength')).toBe(true);
    });

    test('gates offers on player stat ranges without spending failed conditions', async () => {
        installGate('&player.level >= 2 AND &player.level <= 4 AND &player.exp >= 500 AND &player.str >= 18');
        const test = start('ansi');
        test.queueKeys('F', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(GATE_SCENE)).toBe(false);
        expect(actorFor(test)).toMatchObject({ offered: 0, counts: {}, packages: {} });

        test.player!.level = 3;
        test.player!.exp = 500;
        test.player!.str = 18;
        test.clearOutput();
        test.queueKeys('C', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(GATE_SCENE)).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            counts: { 'test.gate/gate': 1 },
        });

        advanceToDay(test, 5);
        test.player!.level = 5;
        test.clearOutput();
        test.queueKeys('F', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(GATE_SCENE)).toBe(false);
        expect(actorFor(test)).toMatchObject({ day: 5, offered: 0, counts: {} });
    });

    test('gates offers on player class and both player and NPC marriages', async () => {
        installGate('&player.class = "thief" AND &player.married = TRUE');
        const test = start('ansi');
        test.queueKeys('F', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(GATE_SCENE)).toBe(false);

        test.player!.clss = 3;
        test.player!.married_to = 2;
        test.clearOutput();
        test.queueKeys('C', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(GATE_SCENE)).toBe(true);

        test.player!.married_to = -1;
        test.context.state!.married_to_violet = test.player!.Record;
        test.clearOutput();
        test.queueKeys('C', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(GATE_SCENE)).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 2,
            counts: { 'test.gate/gate': 2 },
        });
    });

    test('gates offers on unmarried characters', async () => {
        installGate('&player.married = FALSE');
        const test = start('ansi');
        test.queueKeys('C', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(GATE_SCENE)).toBe(true);

        advanceToDay(test, 5);
        test.player!.married_to = 0;
        test.clearOutput();
        test.queueKeys('F', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(GATE_SCENE)).toBe(false);
    });

    test.each([
        [124_999, true],
        [125_000, false],
    ])('rolls fractional percentage settings at fixed resolution (%i)', async (drawValue, offered) => {
        installGate(undefined, {
            setting: true,
            chance: '&config.gateChance',
            selectedSettings: { gateChance: 12.5 },
        });
        const test = start('ansi');
        const host = (test.context.forest as unknown as { mods?: { draw: (max: number) => number } }).mods;
        expect(host).toBeDefined();
        const draw = jest.fn((max: number) => max === 1_000_000 ? drawValue : 0);
        if (host) host.draw = draw;
        test.queueKeys(...(offered ? ['C', 'Q', 'Y'] : ['F', 'R', 'Q', 'Y']));
        await test.runUntilExit(() => test.context.town.run());

        expect(draw).toHaveBeenCalledWith(1_000_000);
        expect(test.outputContains(GATE_SCENE)).toBe(offered);
        expect(actorFor(test)).toMatchObject({ offered: offered ? 1 : 0 });
    });

    test('publishes carried items and notes as ordinary player stats in the Modern UI view', async () => {
        const test = start('modern');
        test.context.display.morechk = true;
        const storage = test.context.storage as SqliteStorage;
        const store = new ModStore(storage.db);
        const prompts: { view?: { kind?: string; data?: unknown } }[] = [];
        test.context.events.on(event => {
            if (event.category === 'prompt' && event.promptId === 'more') {
                prompts.push(event as unknown as { view?: { kind?: string; data?: unknown } });
            }
        });
        const setPackage = (state: Record<string, boolean | number>, items: Record<string, number>) => {
            store.transact(0, test.player!.real_name, actor => {
                actor.packages[MOD] = { version: 1, state, items, stamps: [] };
                return true;
            });
        };
        const readStats = (SessionManager.prototype as unknown as {
            _getPlayerStats(context: unknown): { extraStats?: unknown; achievements?: unknown } | null;
        })._getPlayerStats;

        setPackage({ sworn: true, resolved: false, epilogue: false, honor: 0 }, { dispatch: 1 });
        test.queueKeys('\r');
        await test.context.io.output.showStats();
        expect(test.outputContains('Story item: Sealed dispatch')).toBe(true);
        expect(test.outputContains("The Silver Hart's Oath")).toBe(false);
        expect(test.outputContains("Accept the wounded ranger's sealed dispatch.")).toBe(false);
        expect(prompts.at(-1)?.view).toMatchObject({
            kind: 'character',
            data: { extraStats: [
                { kind: 'item', name: 'Sealed dispatch', quantity: 1 },
            ] },
        });
        expect(readStats.call(null, test.context)?.extraStats).toEqual([
            { kind: 'item', name: 'Sealed dispatch', quantity: 1 },
        ]);

        setPackage({ sworn: true, resolved: true, epilogue: true, oath_complete: true, honor: 2 }, { pin: 1 });
        store.transact(0, test.player!.real_name, actor => {
            actor.packages[MOD].stamps = ['oath-sworn', 'oathkeeper', 'friend-of-the-hart'];
            return true;
        });
        test.clearOutput();
        prompts.length = 0;
        test.queueKeys('\r');
        await test.context.io.output.showStats();
        expect(test.outputContains('Story item: Silver Hart pin')).toBe(true);
        expect(test.outputContains("The Silver Hart's Oath is complete.")).toBe(true);
        expect(test.outputContains('Achievement Score: 35 / 110')).toBe(true);
        expect(test.outputContains("Accept the wounded ranger's sealed dispatch.")).toBe(true);
        expect(test.outputContains('Count two Forest victories for the Silver Hart.')).toBe(false);
        expect(test.outputContains('[Locked] Warden of the Wood (10 points)')).toBe(true);
        expect(test.outputContains('Sealed dispatch')).toBe(false);
        expect(test.output).not.toContain("`%The Silver Hart's Oath`2");
        expect(prompts.at(-1)?.view).toMatchObject({
            kind: 'character',
            data: { extraStats: [
                { kind: 'item', name: 'Silver Hart pin', quantity: 1 },
                { kind: 'text', text: "The Silver Hart's Oath is complete." },
            ], achievements: {
                score: 35,
                maxScore: 110,
                entries: [
                    { name: 'Oath Sworn', score: 5, earned: true },
                    { name: 'Keeper of the Oath', score: 10, earned: true },
                    { name: 'Friend of the Hart', score: 20, earned: true },
                    { name: 'Warden of the Wood', score: 10, earned: false },
                    { name: 'Lamplit Oath', score: 10, earned: false },
                    { name: 'Keeper of the Well', score: 15, earned: false },
                    { name: 'The Hollow Stag', score: 15, earned: false },
                    { name: "Traveler's Charm", score: 10, earned: false },
                    { name: 'Friend of the Camp', score: 10, earned: false },
                    { name: 'Ballad of the Hart', score: 5, earned: false },
                ],
            } },
        });
        expect(prompts).toHaveLength(1);
        expect(readStats.call(null, test.context)?.achievements).toMatchObject({ score: 35, maxScore: 110 });

        store.transact(0, test.player!.real_name, actor => {
            delete actor.packages[MOD];
            return true;
        });
        test.clearOutput();
        prompts.length = 0;
        test.queueKeys('\r');
        await test.context.io.output.showStats();
        expect(test.outputContains("The Silver Hart's Oath")).toBe(false);
        expect((prompts.at(-1)?.view?.data as { extraStats?: unknown } | undefined)?.extraStats).toBeUndefined();
        expect(readStats.call(null, test.context)?.extraStats).toBeUndefined();
    });

    test.each(['ansi', 'rip'] as const)('shows carried items and notes as ordinary stats in %s mode', async mode => {
        const test = start(mode);
        test.context.display.morechk = true;
        const store = new ModStore((test.context.storage as SqliteStorage).db);
        store.transact(0, test.player!.real_name, actor => {
            actor.packages[MOD] = {
                version: 1,
                state: { sworn: true, resolved: true, epilogue: true, oath_complete: true, honor: 2 },
                items: { pin: 1 },
                stamps: ['oathkeeper'],
            };
            return true;
        });
        test.queueKeys('\r');
        await test.context.io.output.showStats();
        expect(test.outputContains('Story item: Silver Hart pin')).toBe(true);
        expect(test.outputContains('Story items:')).toBe(true);
        expect(test.outputContains("The Silver Hart's Oath is complete.")).toBe(true);
        expect(test.outputContains('Achievement Score: 30 / 110')).toBe(true);
        expect(test.output).not.toContain("`%The Silver Hart's Oath`2");
    });

    describe('character report pagination', () => {
        function morePauses(test: TestHarness): PromptEvent[] {
            const pauses: PromptEvent[] = [];
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'more') pauses.push(event);
            });
            return pauses;
        }

        test('mods off keeps classic stats pagination', async () => {
            const test = start('modern', true);
            test.context.display.morechk = true;
            test.session.rows = 10;
            const pauses = morePauses(test);
            await test.context.io.output.showStats();

            expect(pauses.length).toBeGreaterThan(1);
            expect(pauses[0].view).toBeUndefined();
            expect(pauses.filter(pause => pause.view?.kind === 'character')).toHaveLength(1);
            expect(pauses.at(-1)?.view).toMatchObject({ kind: 'character' });
        });

        test('hook-only mod keeps classic stats pagination', async () => {
            installSource('test.hookonly', [
                '@verreq 500', '@#INSTALL', '@eventname "Hook Only"', '@authid test.hookonly',
                '@version 1.0.0', '@stateversion 1',
                '@state count INTEGER 0 MIN 0 MAX 9',
                '@target TOWN.ENTER ping DO',
                '  @increment &quest.count BY 1',
                '@end',
            ].join('\n'));
            const test = start('modern');
            test.context.display.morechk = true;
            test.session.rows = 10;
            const pauses = morePauses(test);
            await test.context.io.output.showStats();

            expect(pauses.length).toBeGreaterThan(1);
            expect(pauses[0].view).toBeUndefined();
            expect(pauses.filter(pause => pause.view?.kind === 'character')).toHaveLength(1);
            expect(pauses.at(-1)?.view).toMatchObject({ kind: 'character' });
        });

        test('a player with mod stats rows gets a scrollable character report', async () => {
            const test = start('modern');
            test.context.display.morechk = true;
            test.session.rows = 10;
            const store = new ModStore((test.context.storage as SqliteStorage).db);
            store.transact(0, test.player!.real_name, actor => {
                actor.packages[MOD] = {
                    version: 1,
                    state: { sworn: true, resolved: true, epilogue: true, oath_complete: true, honor: 2 },
                    items: { pin: 1 },
                    stamps: ['oath-sworn', 'oathkeeper', 'friend-of-the-hart'],
                };
                return true;
            });
            const pauses = morePauses(test);
            await test.context.io.output.showStats();

            expect(pauses).toHaveLength(1);
            expect(pauses[0].view).toMatchObject({ kind: 'character' });
            expect((pauses[0].view?.data as { extraStats?: unknown }).extraStats).toBeDefined();
            expect(test.outputContains('Story item: Silver Hart pin')).toBe(true);
        });

        test('a player with mod achievements gets a scrollable character report', async () => {
            installSource('test.achonly', [
                '@verreq 500', '@#INSTALL', '@eventname "Achievement Only"', '@authid test.achonly',
                '@version 1.0.0', '@stateversion 1',
                '@state done INTEGER 0 MIN 0 MAX 1',
                '@achievement finished 5 "Finished" WHEN &quest.done = 1',
            ].join('\n'));
            const test = start('modern');
            test.context.display.morechk = true;
            test.session.rows = 10;
            const pauses = morePauses(test);
            await test.context.io.output.showStats();

            expect(pauses).toHaveLength(1);
            expect(pauses[0].view).toMatchObject({ kind: 'character' });
            expect((pauses[0].view?.data as { achievements?: unknown }).achievements).toMatchObject({
                score: 0, maxScore: 5,
            });
            expect(test.outputContains('Achievement Score: 0 / 5')).toBe(true);
        });
    });

    test('fastening the pin keeps it and stops offering the oath again', async () => {
        const test = start('ansi');
        const { context } = test;
        const store = new ModStore((context.storage as SqliteStorage).db);
        store.transact(0, test.player!.real_name, actor => {
            actor.packages[MOD] = {
                version: 1,
                state: { sworn: true, resolved: true, epilogue: true, oath_complete: false, honor: 2 },
                items: { pin: 1 },
                stamps: ['oath-sworn', 'oathkeeper', 'friend-of-the-hart'],
            };
            return true;
        });
        test.queueKeys('O', '\r');

        expect(await context.mods!.offer('town.enter', context.player!)).toBe(true);
        expect(test.outputContains(OATH_FINISHED)).toBe(true);
        expect(actorFor(test)!.packages[MOD]).toMatchObject({
            state: { epilogue: true, oath_complete: true, honor: 2 },
            items: { pin: 1 },
            stamps: ['oath-sworn', 'oathkeeper', 'friend-of-the-hart', 'oath-complete'],
        });

        advanceToDay(test, 5);
        test.clearOutput();
        expect(await context.mods!.offer('town.enter', context.player!)).toBe(false);
        expect(test.outputContains(OATH_FINISHED)).toBe(false);
        expect(context.mods!.commands('town.menu', context.player!)).toEqual([
            expect.objectContaining({ modId: MOD, commandId: 'well-lantern', key: 'U', scene: 'well' }),
        ]);
    });

    test('gifted pin ending completes the oath and keeps the pin', async () => {
        const test = start('ansi');
        test.queueKeys('F', 'L', 'P', '\r', 'R', 'A', 'G', '\r', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());
        advanceToDay(test, 5);
        test.clearOutput();
        test.queueKeys('A', '\r', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());
        advanceToDay(test, 6);
        test.clearOutput();
        test.queueKeys('O', '\r', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(OATH_FINISHED)).toBe(true);
        expect(actorFor(test)!.packages[MOD]).toMatchObject({
            state: { epilogue: true, oath_complete: true, honor: 2 },
            items: { pin: 1 },
            stamps: ['oath-sworn', 'oathkeeper', 'friend-of-the-hart', 'oath-complete'],
        });
    });

    describe('Silver Hart showcase', () => {
        test('tends the Well command: riddle, lantern, claim, beacon, news and the leave filter', async () => {
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const store = new ModStore((storage as SqliteStorage).db);
            expect(mods!.commands('town.menu', player!)).toEqual([expect.objectContaining({
                commandId: 'well-lantern', key: 'U', scene: 'well',
                landmark: { x: 76, y: 44, w: 16, h: 24 },
            })]);
            expect(mods!.listCommands().find(command => command.commandId === 'forest-camp')).toMatchObject({
                on: 'forest.menu', key: 'C', modes: ['ansi', 'ui', 'rip'], destination: true,
                landmark: { x: 60, y: 34, w: 16, h: 24 },
            });

            test.queueKeys('U',
                'R', 'wrong', '\r',
                'R', 'oath', '\r',
                'L', '\r',
                'C', '\r',
                'B', '\r',
                'W', 'F', 'R', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());

            expect(test.outputContains('What do the Silver Harts guard above all?')).toBe(true);
            expect(test.outputContains('The lanterns flicker. The well does not answer.')).toBe(true);
            expect(test.outputContains('ten gold into the cup')).toBe(true);
            expect(test.outputContains('You drop a coin in the cup and light a lantern.')).toBe(true);
            expect(test.outputContains('claims the cup of the Well Keeper')).toBe(true);
            expect(test.outputContains('You tuck a silver charm into the hollow stone')).toBe(true);
            expect(test.player!.gold).toBe(512);
            expect(store.readWorld(MOD, 'lamps', 0)).toBe(1);
            expect(store.readClaim(MOD, 'well-keeper')).toEqual({ holder: 'TestHero', day: 4 });
            expect(store.readBeacons(MOD)).toEqual([expect.objectContaining({
                senderSlot: 0,
                senderAccount: 'TestHero',
                senderName: 'TestHero',
                day: 4,
                note: "TestHero left a charm at the Silver Hart's well on day 4. "
                    + 'Take it, and keep his oath as he did.',
            })]);
            expect(actorFor(test)).toMatchObject({
                offered: 0,
                pending: null,
                counts: { 'town.silver-hart/well-blessing': 1 },
                packages: { [MOD]: {
                    state: { forest_wins: 0, pledge: 0 },
                    items: {},
                    stamps: ['well-riddle', 'lamp-lighter', 'well-keeper'],
                } },
            });
            expect(await mods!.observe('town.leave', player!, 'forest')).toBe(false);
            expect(test.player!.gold).toBe(512);
            expect(mods!.newsLines()).toEqual([
                '`2  Lanterns burn at the Town well for the Silver Hart.',
                "`2  The Silver Hart's Well Keeper is TestHero.",
            ]);
            expect(mods!.stats(player!)).toContainEqual({ kind: 'text', text: 'You are the Well Keeper.' });
            expect(mods!.stats(player!)).toContainEqual({
                kind: 'text', text: 'A charm waits at the well for another traveler.',
            });
            expect(mods!.achievements(player!)).toMatchObject({ score: 25 });
        });

        test("receives a traveler's charm from another player's beacon at Town", async () => {
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const store = new ModStore((storage as SqliteStorage).db);
            const other = storage.create('players', Player_Def).new!() as LoadedPlayerRecord;
            other.name = 'Traveler';
            other.real_name = 'traveler';
            other.put();
            store.transact(other.Record, 'traveler', (_actor, _day, context) => {
                context.setBeacon(MOD, {
                    senderSlot: other.Record,
                    senderAccount: 'traveler',
                    senderName: 'Traveler',
                    note: 'A charm for TestHero on day 4.',
                    day: 4,
                });
                return true;
            });

            test.queueKeys('T', '\r', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());

            expect(test.outputContains('A small silver charm rests in the hollow stone beside a folded note.'))
                .toBe(true);
            expect(test.outputContains('The note is signed by Traveler: "A charm for TestHero on day 4."'))
                .toBe(true);
            expect(test.outputContains("TestHero tucks the charm away. The note crumbles to dust."))
                .toBe(true);
            expect(store.readBeacons(MOD)).toEqual([]);
            expect(actorFor(test)).toMatchObject({
                offered: 1,
                pending: null,
                counts: { 'town.silver-hart/receive-charm': 1 },
                packages: { [MOD]: {
                    items: { charm: 1 },
                    stamps: ['traveler-met'],
                } },
            });
            expect(mods!.stats(player!)).toContainEqual({
                kind: 'item', name: "Traveler's silver charm", quantity: 1,
            });
            expect(mods!.achievements(player!)).toMatchObject({ score: 10 });
        });

        test('plays the Forest camp: class cache, number questions, pledge and the Hollow Stag', async () => {
            const test = start('ansi');
            const fight = jest.mocked(test.context.battle.fight);
            let seen: { name: string; hp: number; str: number } | undefined;
            fight.mockImplementation(op => {
                seen = { name: op.name, hp: op.hp, str: op.str };
                op.hp = 0;
                return Promise.resolve('');
            });
            test.player!.clss = 3;
            test.queueKeys('F', 'C',
                'T', '\r',
                'N', '7', '\r',
                'N', '8', '\r',
                'P', '9', '\r',
                'P', '3', '\r',
                'F', 'Y', '\r',
                'L', 'R', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());

            expect(test.outputContains('Your fingers find a loose knot in the hollow tree.')).toBe(true);
            expect(test.outputContains('The wind stirs the leaves. That is not the number.')).toBe(true);
            expect(test.outputContains('The shrine clicks open.')).toBe(true);
            expect(test.outputContains('ten gold spill into your hand.')).toBe(true);
            expect(test.outputContains('The camp post will take no such number.')).toBe(true);
            expect(test.outputContains('You carve your pledge into the camp post.')).toBe(true);
            expect(test.outputContains('The Hollow Stag - 24 HP, 6 strength')).toBe(true);
            expect(test.outputContains('A purse of 25 gold')).toBe(true);
            expect(seen).toEqual({ name: 'The Hollow Stag', hp: 24, str: 6 });
            expect(test.player!.gold).toBe(550);
            expect(test.player!.forest_fights).toBe(14);
            expect(actorFor(test)).toMatchObject({
                offered: 0,
                pending: null,
                packages: { [MOD]: {
                    state: { forest_wins: 0, pledge: 3 },
                    items: {},
                    stamps: ['thief-cache', 'camp-friend', 'well-pledge', 'stag-felled'],
                } },
            });
            expect(test.context.mods!.stats(test.context.player!).some(line =>
                line.kind === 'text' && line.text === 'You have pledged lanterns at the forest camp.')).toBe(true);
            expect(test.context.mods!.achievements(test.context.player!)).toMatchObject({ score: 25 });
        });

        test('offers the ballad at the Red Dragon Inn after a lantern is lit', async () => {
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            expect(await mods!.offer('inn.enter', player!, 'town')).toBe(false);
            new ModStore((storage as SqliteStorage).db).transact(0, player!.real_name, actor => {
                actor.packages[MOD] = { version: 1, state: {}, items: {}, stamps: ['lamp-lighter'] };
                return true;
            });

            test.queueKeys('L', '\r');
            expect(await mods!.offer('inn.enter', player!, 'town')).toBe(true);

            expect(test.outputContains('A bard in a silver cloak sings of a hart that kept its oath.')).toBe(true);
            expect(test.outputContains('You listen until the last verse fades.')).toBe(true);
            expect(actorFor(test)).toMatchObject({
                offered: 1,
                pending: null,
                counts: { 'town.silver-hart/bard-song': 1 },
                packages: { [MOD]: {
                    items: {},
                    stamps: ['lamp-lighter', 'bard-song'],
                } },
            });
            expect(mods!.achievements(player!)).toMatchObject({ score: 5 });
        });

        test('uses BACK from the bargain to Vell and then hands over the dispatch', async () => {
            const test = start('ansi');
            test.queueKeys('F', 'L', 'P', '\r', 'R', 'A', 'B', 'H', '\r', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());

            expect(test.outputContains('Vell waits by the well')).toBe(true);
            expect(test.outputContains(VELL_HANDOVER)).toBe(true);
            expect(test.outputContains(BARGAIN_PIN)).toBe(false);
            expect(actorFor(test)!.packages[MOD]).toMatchObject({
                state: { sworn: true, resolved: true, epilogue: false, honor: 2 },
                items: {},
                stamps: ['oath-sworn', 'oathkeeper'],
            });
        });

        test('delivers the oath letter with substituted pronouns and keeps the pin', async () => {
            const test = start('ansi');
            const { context } = test;
            const store = new ModStore((context.storage as SqliteStorage).db);
            store.transact(0, test.player!.real_name, actor => {
                actor.packages[MOD] = {
                    version: 1,
                    state: { sworn: true, resolved: true, epilogue: true, oath_complete: false, honor: 2 },
                    items: { pin: 1 },
                    stamps: ['oath-sworn', 'oathkeeper', 'friend-of-the-hart'],
                };
                return true;
            });
            test.player!.name = 'Aldric';
            test.player!.sex = 'M';
            test.player!.put();
            test.queueKeys('O', '\r');
            expect(await context.mods!.offer('town.enter', context.player!)).toBe(true);

            expect(test.outputContains(OATH_FINISHED)).toBe(true);
            const stored = context.storage.getMail(0).join('\n');
            expect(stored).toContain('The Oath Is Kept for Aldric');
            expect(stored).toContain(
                "Dear Aldric, on day 4 he fastened the Silver Hart's pin at the well. "
                + 'He kept his word, and the harts will remember him. '
                + 'Let this letter be his proof: let Him be known as a friend of the Silver Hart, '
                + 'and let His door stay open to him.',
            );
            expect(actorFor(test)!.packages[MOD]).toMatchObject({
                state: { epilogue: true, oath_complete: true },
                items: { pin: 1 },
                stamps: ['oath-sworn', 'oathkeeper', 'friend-of-the-hart', 'oath-complete'],
            });
        });
    });

    describe('pack rules', () => {
        function packSource(id: string, items: string[], extra: string[]): string {
            return [
                '@verreq 500', '@#INSTALL', '@eventname "Pack Test"', '@authid ' + id,
                '@version 1.0.0', '@stateversion 1',
                ...items,
                ...extra,
            ].join('\n');
        }

        function installPack(mods: { id: string; items: string[]; extra?: string[] }[]): void {
            const selections = mods.map(mod => {
                const dir = path.join(runtime, 'mods', 'packages', mod.id, '1.0.0');
                fs.mkdirSync(dir, { recursive: true });
                const file = path.join(dir, mod.id + '.ldy2');
                fs.writeFileSync(file, packSource(mod.id, mod.items, mod.extra ?? []));
                return { path: file };
            });
            fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({ format: 1, mods: selections }));
        }

        function seedPackages(test: TestHarness, packages: Record<string, Record<string, number>>): void {
            const store = new ModStore((test.context.storage as SqliteStorage).db);
            store.transact(0, test.player!.real_name, actor => {
                actor.packages = Object.fromEntries(Object.entries(packages).map(([id, items]) => [
                    id, { version: 1, state: {}, items, stamps: [] },
                ]));
                return true;
            });
        }

        function itemLines(ids: string[]): string[] {
            return ids.map(id => '@item ' + id + ' "' + id + '" STACK 1 KEEPSAKE "Test item."');
        }

        test('token items ignore a full per-mod and realm pack', async () => {
            installPack([
                { id: 'test.pack', items: [
                    ...itemLines(['a', 'b', 'c', 'd']),
                    '@item tok "Token" STACK 1 TOKEN KEEPSAKE "Test token."',
                ], extra: [
                    '@target FOREST.FLED token-do DO WHEN CANCARRY(tok)',
                    '  @giveitem tok 1',
                    '@end',
                ] },
                { id: 'test.other', items: itemLines(['e', 'f', 'g', 'h']) },
            ]);
            const test = start('ansi');
            const { mods, player } = test.context;
            seedPackages(test, {
                'test.pack': { a: 1, b: 1, c: 1, d: 1 },
                'test.other': { e: 1, f: 1, g: 1, h: 1 },
            });

            expect(await mods!.observe('forest.fled', player!)).toBe(true);
            expect(actorFor(test)?.packages['test.pack'].items).toEqual({
                a: 1, b: 1, c: 1, d: 1, tok: 1,
            });
            expect(await mods!.observe('forest.fled', player!)).toBe(false);
            expect(actorFor(test)?.packages['test.pack'].items).toEqual({
                a: 1, b: 1, c: 1, d: 1, tok: 1,
            });
        });

        test('enforces a per-mod budget of four non-token stacks', async () => {
            installPack([{
                id: 'test.pack',
                items: itemLines(['a', 'b', 'c', 'd', 'e']),
                extra: [
                    '@target FOREST.FLED give-e DO WHEN CANCARRY(e)',
                    '  @giveitem e 1',
                    '@end',
                ],
            }]);
            const test = start('ansi');
            const { mods, player } = test.context;
            seedPackages(test, { 'test.pack': { a: 1, b: 1, c: 1, d: 1 } });

            expect(await mods!.observe('forest.fled', player!)).toBe(false);
            expect(actorFor(test)?.packages['test.pack'].items).toEqual({ a: 1, b: 1, c: 1, d: 1 });

            seedPackages(test, { 'test.pack': { a: 1, b: 1, c: 1 } });
            expect(await mods!.observe('forest.fled', player!)).toBe(true);
            expect(actorFor(test)?.packages['test.pack'].items).toEqual({ a: 1, b: 1, c: 1, e: 1 });
            expect(await mods!.observe('forest.fled', player!)).toBe(false);
        });

        test('enforces the realm total of eight non-token stacks across mods', async () => {
            installPack([
                { id: 'test.pack', items: itemLines(['a', 'b', 'c', 'd']) },
                { id: 'test.other', items: itemLines(['e', 'f', 'g', 'h']) },
                { id: 'test.third', items: itemLines(['x', 'y']), extra: [
                    '@target FOREST.FLED give-x DO WHEN CANCARRY(x)',
                    '  @giveitem x 1',
                    '@end',
                    '@target FOREST.EVENT give-y DO',
                    '  @giveitem y 1',
                    '@end',
                ] },
            ]);
            const test = start('ansi');
            const { mods, player } = test.context;
            seedPackages(test, {
                'test.pack': { a: 1, b: 1, c: 1, d: 1 },
                'test.other': { e: 1, f: 1, g: 1, h: 1 },
            });

            expect(await mods!.observe('forest.fled', player!)).toBe(false);
            expect(await mods!.observe('forest.event', player!)).toBe(false);
            expect(actorFor(test)?.packages['test.third']).toBeUndefined();

            seedPackages(test, {
                'test.pack': { a: 1, b: 1, c: 1 },
                'test.other': { e: 1, f: 1, g: 1, h: 1 },
            });
            expect(await mods!.observe('forest.fled', player!)).toBe(true);
            expect(actorFor(test)?.packages['test.third'].items).toEqual({ x: 1 });
            expect(await mods!.observe('forest.event', player!)).toBe(false);
            expect(actorFor(test)?.packages['test.third'].items).toEqual({ x: 1 });
        });

        test('ignores stale stacks from a mismatched state version when counting the realm pack', async () => {
            installPack([
                { id: 'test.pack', items: itemLines(['a', 'b', 'c', 'd']) },
                { id: 'test.other', items: itemLines(['e', 'f', 'g', 'h']) },
                { id: 'test.third', items: itemLines(['x']), extra: [
                    '@target FOREST.FLED give-x DO WHEN CANCARRY(x)',
                    '  @giveitem x 1',
                    '@end',
                ] },
            ]);
            const test = start('ansi');
            const { mods, player } = test.context;
            const store = new ModStore((test.context.storage as SqliteStorage).db);
            store.transact(0, player!.real_name, actor => {
                actor.packages['test.pack'] = {
                    version: 1, state: {}, items: { a: 1, b: 1, c: 1, d: 1 }, stamps: [],
                };
                actor.packages['test.other'] = {
                    version: 2, state: {}, items: { e: 1, f: 1, g: 1, h: 1 }, stamps: [],
                };
                return true;
            });

            expect(await mods!.observe('forest.fled', player!)).toBe(true);
            expect(actorFor(test)?.packages['test.third'].items).toEqual({ x: 1 });
            expect(actorFor(test)?.packages['test.other'].items).toEqual({ e: 1, f: 1, g: 1, h: 1 });
        });

        test('allows extending a stack and swapping items at the pack limit', async () => {
            installPack([{
                id: 'test.pack',
                items: [
                    '@item a "A" STACK 2 KEEPSAKE "Test item."',
                    ...itemLines(['b', 'c', 'd', 'e']),
                ],
                extra: [
                    '@target FOREST.FLED extend DO',
                    '  @giveitem a 1',
                    '@end',
                    '@target FOREST.EVENT swap DO',
                    '  @takeitem a 1',
                    '  @giveitem e 1',
                    '@end',
                ],
            }]);
            const test = start('ansi');
            const { mods, player } = test.context;

            seedPackages(test, { 'test.pack': { a: 1, b: 1, c: 1, d: 1 } });
            expect(await mods!.observe('forest.fled', player!)).toBe(true);
            expect(actorFor(test)?.packages['test.pack'].items).toEqual({ a: 2, b: 1, c: 1, d: 1 });

            seedPackages(test, { 'test.pack': { a: 1, b: 1, c: 1, d: 1 } });
            expect(await mods!.observe('forest.event', player!)).toBe(true);
            expect(actorFor(test)?.packages['test.pack'].items).toEqual({ b: 1, c: 1, d: 1, e: 1 });
            expect(await mods!.observe('forest.event', player!)).toBe(false);
        });

        test('lists story items without showing pack usage', async () => {
            installPack([{
                id: 'test.pack',
                items: [
                    '@item a "Item A" STACK 1 KEEPSAKE "Test item."',
                    '@item tok "Token" STACK 1 TOKEN KEEPSAKE "Test token."',
                    '@stats ITEM a',
                    '@stats ITEM tok',
                    '@stats "Pack note."',
                ],
            }]);
            const test = start('ansi');
            const { mods, player } = test.context;
            seedPackages(test, { 'test.pack': { a: 1, tok: 1 } });

            expect(mods!.stats(player!)).toEqual([
                { kind: 'item', name: 'Item A', quantity: 1 },
                { kind: 'item', name: 'Token', quantity: 1 },
                { kind: 'text', text: 'Pack note.' },
            ]);
            test.context.display.morechk = true;
            test.queueKeys('\r');
            await test.context.io.output.showStats();
            expect(test.outputContains('Story items:')).toBe(true);
            expect(test.outputContains('Story item: Item A')).toBe(true);
            expect(test.outputContains('Story item: Token')).toBe(true);
            expect(test.outputContains('of 8 slots')).toBe(false);

            seedPackages(test, { 'test.pack': { tok: 1 } });
            expect(mods!.stats(player!).filter(line => line.kind === 'item').map(line => line.name))
                .toEqual(['Token']);
        });
    });

    describe('observe bindings', () => {
        const observeMod = [
            '@verreq 500', '@#INSTALL', '@eventname "Observe Test"', '@authid test.observe',
            '@version 1.0.0', '@stateversion 1',
            '@state wins INTEGER 0 MIN 0 MAX 2',
            '@state maxed INTEGER 2 MIN 0 MAX 2',
            '@item token "Token" STACK 1 KEEPSAKE "Test item."',
            '@item stone "Stone" STACK 1 KEEPSAKE "Test item."',
            '@item feather "Feather" STACK 1 KEEPSAKE "Test item."',
            '@item bone "Bone" STACK 1 KEEPSAKE "Test item."',
            '@item charm "Charm" STACK 1 KEEPSAKE "Test item."',
            '@stamps touched marked',
            '@target FOREST.VICTORY limited DO LIMIT 1',
            '  @increment &quest.wins BY 1',
            '@end',
            '@target FOREST.FLED broken DO',
            '  @stamp touched',
            '  @increment &quest.maxed BY 1',
            '@end',
            '@target FOREST.EVENT crowded DO',
            '  @stamp marked',
            '  @giveitem charm 1',
            '@end',
            '@target TOWN.ENTER from-forest DO FROM FOREST',
            '  @increment &quest.wins BY 1',
            '@end',
            '@target CHARACTER.DIED fallen DO',
            '  @increment &quest.wins BY 1',
            '@end',
        ].join('\n');

        function installObserveMod(): void {
            installSource('test.observe', observeMod);
        }

        test('counts Forest victories across days and fires the turn-in on the third win', async () => {
            installLady('forest.wolf-hunt', 'wolf-hunt');
            fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
                format: 1,
                policy: { maxAutomaticOffersPerDay: 1, automaticOffers: true },
                mods: [{ path: localLadyPath('forest.wolf-hunt') }],
            }));
            const test = start('ansi');
            const { mods, player } = test.context;

            expect(await mods!.observe('forest.victory', player!)).toBe(true);
            expect(actorFor(test)).toMatchObject({
                day: 4, offered: 0, pending: null, counts: {},
                packages: { 'forest.wolf-hunt': { version: 1, state: { wins: 1 }, items: {}, stamps: [] } },
            });
            expect(mods!.stats(player!)).toEqual([{ kind: 'text', text: 'The wolf hunt has begun.' }]);

            advanceToDay(test, 5);
            await mods!.observe('forest.victory', player!);
            expect(actorFor(test)?.packages['forest.wolf-hunt'].state.wins).toBe(2);

            advanceToDay(test, 6);
            // The third victory applies the observe binding before the turn-in offer is drawn.
            test.queueKeys('C', 'wolf', '\r');
            expect(await mods!.offer('forest.victory', player!)).toBe(true);
            expect(test.outputContains('Three wolves have fallen to your blade.')).toBe(true);
            expect(actorFor(test)).toMatchObject({
                day: 6, offered: 1, pending: null,
                counts: { 'forest.wolf-hunt/turn-in': 1 },
                packages: { 'forest.wolf-hunt': { version: 1, state: { wins: 3 }, items: {}, stamps: ['done'] } },
            });
        });

        test('a normal Forest victory applies the observe binding before drawing offers', async () => {
            installLady('forest.wolf-hunt', 'wolf-hunt');
            fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
                format: 1,
                policy: { maxAutomaticOffersPerDay: 1, automaticOffers: true },
                mods: [{ path: localLadyPath('forest.wolf-hunt') }],
            }));
            const test = start('ansi');
            new ModStore((test.context.storage as SqliteStorage).db).transact(
                0, test.player!.real_name, actor => {
                    actor.packages['forest.wolf-hunt'] = {
                        version: 1, state: { wins: 2 }, items: {}, stamps: [],
                    };
                    return true;
                },
            );
            test.queueKeys('F', 'L', 'C', 'wolf', '\r', 'R', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());

            expect(test.outputContains('Three wolves have fallen to your blade.')).toBe(true);
            expect(actorFor(test)).toMatchObject({
                offered: 1, pending: null,
                counts: { 'forest.wolf-hunt/turn-in': 1 },
                packages: { 'forest.wolf-hunt': { version: 1, state: { wins: 3 }, stamps: ['done'] } },
            });
        });

        test('automaticOffers false skips offers but still applies observe bindings', async () => {
            installLady('forest.wolf-hunt', 'wolf-hunt');
            fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
                format: 1,
                policy: { automaticOffers: false },
                mods: [{ path: localLadyPath('forest.wolf-hunt') }],
            }));
            const test = start('ansi');
            const { mods, player } = test.context;
            new ModStore((test.context.storage as SqliteStorage).db).transact(
                0, test.player!.real_name, actor => {
                    actor.packages['forest.wolf-hunt'] = {
                        version: 1, state: { wins: 2 }, items: {}, stamps: [],
                    };
                    return true;
                },
            );

            expect(await mods!.offer('forest.victory', player!)).toBe(false);
            expect(actorFor(test)).toMatchObject({
                offered: 0, pending: null, counts: {},
                packages: { 'forest.wolf-hunt': { state: { wins: 3 }, stamps: [] } },
            });
            expect(test.outputContains('Three wolves have fallen to your blade.')).toBe(false);
        });

        test('observe LIMIT applies at most once per character day without consuming offer quota', async () => {
            installObserveMod();
            const test = start('ansi');
            const { mods, player } = test.context;

            expect(await mods!.observe('forest.victory', player!)).toBe(true);
            expect(await mods!.observe('forest.victory', player!)).toBe(false);
            expect(actorFor(test)).toMatchObject({
                day: 4, offered: 0, pending: null,
                counts: { 'test.observe/limited': 1 },
                packages: { 'test.observe': { state: { wins: 1 } } },
            });

            advanceToDay(test, 5);
            expect(await mods!.observe('forest.victory', player!)).toBe(true);
            expect(await mods!.observe('forest.victory', player!)).toBe(false);
            expect(actorFor(test)).toMatchObject({
                day: 5, offered: 0, pending: null,
                counts: { 'test.observe/limited': 1 },
                packages: { 'test.observe': { state: { wins: 2 } } },
            });
        });

        test('a failed observe increment leaves no partial write', async () => {
            installObserveMod();
            const test = start('ansi');
            const { mods, player } = test.context;
            new ModStore((test.context.storage as SqliteStorage).db).transact(
                0, test.player!.real_name, actor => {
                    actor.packages['test.observe'] = {
                        version: 1, state: { wins: 0, maxed: 2 }, items: {}, stamps: [],
                    };
                    return true;
                },
            );

            expect(await mods!.observe('forest.fled', player!)).toBe(false);
            expect(actorFor(test)?.packages['test.observe']).toEqual({
                version: 1, state: { wins: 0, maxed: 2 }, items: {}, stamps: [],
            });
        });

        test('an observe give over the shared pack cap is skipped without a partial write', async () => {
            installObserveMod();
            const test = start('ansi');
            const { mods, player } = test.context;
            new ModStore((test.context.storage as SqliteStorage).db).transact(
                0, test.player!.real_name, actor => {
                    actor.packages['test.observe'] = {
                        version: 1, state: { wins: 0, maxed: 2 },
                        items: { token: 1, stone: 1, feather: 1, bone: 1 }, stamps: [],
                    };
                    return true;
                },
            );

            expect(await mods!.observe('forest.event', player!)).toBe(false);
            expect(actorFor(test)?.packages['test.observe']).toEqual({
                version: 1, state: { wins: 0, maxed: 2 },
                items: { token: 1, stone: 1, feather: 1, bone: 1 }, stamps: [],
            });
        });

        test('observe honors place filters and observe-only hooks', async () => {
            installObserveMod();
            const test = start('ansi');
            const { mods, player } = test.context;

            expect(await mods!.observe('town.enter', player!, 'town')).toBe(false);
            expect(actorFor(test)?.packages).toEqual({});
            expect(await mods!.observe('character.died', player!)).toBe(true);
            expect(actorFor(test)?.packages['test.observe'].state.wins).toBe(1);
            expect(await mods!.observe('town.enter', player!, 'forest')).toBe(true);
            expect(actorFor(test)?.packages['test.observe'].state.wins).toBe(2);
        });
    });

    describe('conditions', () => {
        function probeSource(
            stats: string[],
            stateLines: string[] = ['@state wins INTEGER 0 MIN 0 MAX 99'],
            settingLines: string[] = [],
        ): string {
            return [
                '@verreq 500', '@#INSTALL', '@eventname "Probe"', '@authid test.probe',
                '@version 1.0.0', '@stateversion 1',
                ...settingLines,
                ...stateLines,
                ...stats,
                '@#PROBE',
                '@display',
                'A quiet room.',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n');
        }

        test('evaluates state, setting and day range operators true and false', async () => {
            installSource('test.probe', probeSource([
                '@stats "q-gte-true" WHEN &quest.wins >= 3',
                '@stats "q-gte-false" WHEN &quest.wins >= 4',
                '@stats "q-lte-true" WHEN &quest.wins <= 3',
                '@stats "q-lte-false" WHEN &quest.wins <= 2',
                '@stats "q-gt-true" WHEN &quest.wins > 2',
                '@stats "q-gt-false" WHEN &quest.wins > 3',
                '@stats "q-lt-true" WHEN &quest.wins < 4',
                '@stats "q-lt-false" WHEN &quest.wins < 3',
                '@stats "q-eq-true" WHEN &quest.wins = 3',
                '@stats "q-eq-false" WHEN &quest.wins = 4',
                '@stats "q-neq-true" WHEN &quest.wins <> 4',
                '@stats "q-neq-false" WHEN &quest.wins <> 3',
                '@stats "c-gte-true" WHEN &config.chances >= 3',
                '@stats "c-gte-false" WHEN &config.chances >= 4',
                '@stats "c-lte-true" WHEN &config.chances <= 3',
                '@stats "c-lte-false" WHEN &config.chances <= 2',
                '@stats "c-gt-true" WHEN &config.chances > 2',
                '@stats "c-gt-false" WHEN &config.chances > 3',
                '@stats "c-lt-true" WHEN &config.chances < 4',
                '@stats "c-lt-false" WHEN &config.chances < 3',
                '@stats "c-eq-true" WHEN &config.chances = 3',
                '@stats "c-eq-false" WHEN &config.chances = 4',
                '@stats "c-neq-true" WHEN &config.chances <> 4',
                '@stats "c-neq-false" WHEN &config.chances <> 3',
                '@stats "flag-true" WHEN &config.enabled = TRUE',
                '@stats "flag-false" WHEN &config.enabled = FALSE',
                '@stats "day-gte-true" WHEN &day >= 5',
                '@stats "day-gte-false" WHEN &day >= 6',
                '@stats "day-lte-true" WHEN &day <= 5',
                '@stats "day-lte-false" WHEN &day <= 4',
                '@stats "day-eq-true" WHEN &day = 5',
                '@stats "day-eq-false" WHEN &day = 4',
            ], ['@state wins INTEGER 0 MIN 0 MAX 99'], [
                '@setting chances NUMBER 3 MIN 0 MAX 99',
                '@setting enabled BOOLEAN TRUE',
            ]), { settings: { chances: 3, enabled: true } });
            const test = start('ansi');
            advanceToDay(test, 5);
            new ModStore((test.context.storage as SqliteStorage).db).transact(
                0, test.player!.real_name, actor => {
                    actor.packages['test.probe'] = {
                        version: 1, state: { wins: 3 }, items: {}, stamps: [],
                    };
                    return true;
                },
            );

            expect(test.context.mods!.stats(test.context.player!).map(line =>
                line.kind === 'text' ? line.text : line.kind)).toEqual([
                'q-gte-true', 'q-lte-true', 'q-gt-true', 'q-lt-true', 'q-eq-true', 'q-neq-true',
                'c-gte-true', 'c-lte-true', 'c-gt-true', 'c-lt-true', 'c-eq-true', 'c-neq-true',
                'flag-true',
                'day-gte-true', 'day-lte-true', 'day-eq-true',
            ]);
        });

        test('evaluates the new player facts', () => {
            installSource('test.probe', probeSource([
                '@stats "sex-f" WHEN &player.sex = "F"',
                '@stats "sex-m" WHEN &player.sex = "M"',
                '@stats "horse-yes" WHEN &player.horse = TRUE',
                '@stats "horse-no" WHEN &player.horse = FALSE',
                '@stats "amulet-yes" WHEN &player.amulet = TRUE',
                '@stats "fairy-yes" WHEN &player.fairy = TRUE',
                '@stats "fairy-no" WHEN &player.fairy = FALSE',
                '@stats "lw" WHEN &player.levelw >= 2',
                '@stats "lm" WHEN &player.levelm = 1',
                '@stats "lt" WHEN &player.levelt >= 3',
            ]));
            const test = start('ansi');
            const { mods, player } = test.context;

            expect(mods!.stats(player!).map(line => line.kind === 'text' ? line.text : line.kind))
                .toEqual(['sex-m', 'horse-no', 'fairy-no']);

            Object.assign(test.player!, {
                sex: 'F', horse: true, amulet: true, has_fairy: true,
                levelw: 2, levelm: 1, levelt: 3,
            });
            expect(mods!.stats(player!).map(line => line.kind === 'text' ? line.text : line.kind))
                .toEqual(['sex-f', 'horse-yes', 'amulet-yes', 'fairy-yes', 'lw', 'lm', 'lt']);
        });

        test.each([
            [50, true],
            [25, false],
        ])('gates a hook on an overridden setting (%i)', async (value, offered) => {
            installGate('&config.gateChance >= 40', { setting: true, selectedSettings: { gateChance: value } });
            const test = start('ansi');
            test.queueKeys(...(offered ? ['C', 'Q', 'Y'] : ['F', 'R', 'Q', 'Y']));
            await test.runUntilExit(() => test.context.town.run());

            expect(test.outputContains(GATE_SCENE)).toBe(offered);
        });

        test('gates hooks on the persisted world day', async () => {
            installGate('&day >= 5');
            const test = start('ansi');
            test.queueKeys('F', 'R', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());
            expect(test.outputContains(GATE_SCENE)).toBe(false);

            advanceToDay(test, 5);
            test.clearOutput();
            test.queueKeys('C', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());
            expect(test.outputContains(GATE_SCENE)).toBe(true);
        });

        test('gates hooks on sex, companions and class-level facts', async () => {
            installGate('&player.sex = "F" AND &player.horse = TRUE AND &player.amulet = TRUE'
                + ' AND &player.fairy = TRUE AND &player.levelw >= 2 AND &player.levelm = 1 AND &player.levelt <= 3');
            const test = start('ansi');
            test.queueKeys('F', 'R', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());
            expect(test.outputContains(GATE_SCENE)).toBe(false);

            Object.assign(test.player!, {
                sex: 'F', horse: true, amulet: true, has_fairy: true,
                levelw: 2, levelm: 1, levelt: 3,
            });
            test.clearOutput();
            test.queueKeys('C', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());
            expect(test.outputContains(GATE_SCENE)).toBe(true);
        });

        test('threads day and setting conditions through commands, choices, stats and achievements', async () => {
            installSource('test.probe', [
                '@verreq 500', '@#INSTALL', '@eventname "Probe"', '@authid test.probe',
                '@version 1.0.0', '@stateversion 1',
                '@setting unlocked BOOLEAN TRUE',
                '@stamps marked',
                '@stats "Open for business." WHEN &config.unlocked = TRUE AND &day >= 5',
                '@achievement opened 5 "Opened" WHEN &config.unlocked = TRUE AND &day >= 5',
                '@target TOWN.MENU visit U "Visit" SCENE ROOM MODES ansi,ui WHEN &config.unlocked = TRUE AND &day >= 5',
                '@#ROOM',
                '@display',
                'A room waits.',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option E "Early option" DO WHEN &config.unlocked = TRUE AND &day <= 5',
                '    @stamp marked',
                '    @result "Taken."',
                '  @end',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n'), { settings: { unlocked: true } });
            const test = start('ansi');
            const { mods, player } = test.context;

            expect(await mods!.runCommand('town.menu', 'U', player!)).toBe(false);
            expect(mods!.commands('town.menu', player!)).toEqual([]);
            expect(mods!.stats(player!)).toEqual([]);
            expect(mods!.achievements(player!)).toMatchObject({ score: 0, entries: [{ earned: false }] });

            advanceToDay(test, 5);
            expect(mods!.commands('town.menu', player!)).toHaveLength(1);
            expect(mods!.stats(player!)).toEqual([{ kind: 'text', text: 'Open for business.' }]);
            expect(mods!.achievements(player!)).toMatchObject({ score: 5, entries: [{ earned: true }] });

            const options: string[][] = [];
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'mod_choice') {
                    options.push(event.options.map(option => option.key));
                }
            });
            test.queueKeys('L');
            expect(await mods!.runCommand('town.menu', 'U', player!)).toBe(true);
            expect(options).toEqual([['E', 'L']]);
        });
    });

    describe('gold and letters', () => {
        const goldId = 'test.gold';
        const letterId = 'test.letters';

        function source(id: string, lines: string[]): string {
            return [
                '@verreq 500', '@#INSTALL', '@eventname "Wealth"', '@authid ' + id,
                '@version 1.0.0', '@stateversion 1',
                ...lines,
            ].join('\n');
        }

        function storedActor(test: TestHarness) {
            return new ModStore((test.context.storage as SqliteStorage).db).read(0);
        }

        test('observe gold effects update both rows, use live gold, and emit events once', async () => {
            installSource(goldId, source(goldId, [
                '@state n INTEGER 0 MIN 0 MAX 9',
                '@target TOWN.ENTER grant DO',
                '  @givegold 100',
                '  @takegold 40',
                '  @increment &quest.n BY 1',
                '@end',
                '@target FOREST.ENTER toll DO',
                '  @takegold 25',
                '@end',
            ]));
            const test = start('modern');
            const { mods, player, storage } = test.context;
            player!.gold = 1000;
            const economy: Array<Record<string, unknown>> = [];
            test.context.events.on(event => {
                if (event.category === 'economy') economy.push(event as unknown as Record<string, unknown>);
            });

            expect(await mods!.observe('town.enter', player!)).toBe(true);
            expect(player!.gold).toBe(1060);
            expect((storage as SqliteStorage).getPlayer(0)?.gold).toBe(1060);
            expect(actorFor(test)).toMatchObject({
                goldGiven: 100,
                packages: { [goldId]: { state: { n: 1 } } },
            });
            expect(economy).toHaveLength(1);
            expect(economy[0]).toMatchObject({
                category: 'economy', event: 'gold_gained', amount: 60, details: { source: 'mod' },
            });
            expect(economy[0].item).toBeUndefined();

            player!.put();
            expect((storage as SqliteStorage).getPlayer(0)?.gold).toBe(1060);

            expect(await mods!.observe('forest.enter', player!)).toBe(true);
            expect(player!.gold).toBe(1035);
            expect((storage as SqliteStorage).getPlayer(0)?.gold).toBe(1035);
            expect(economy).toHaveLength(2);
            expect(economy[1]).toMatchObject({
                category: 'economy', event: 'gold_lost', amount: 25, details: { source: 'mod' },
            });
            expect(economy[1].item).toBeUndefined();
        });

        test('a later failing effect leaves both rows unchanged', async () => {
            installSource(goldId, source(goldId, [
                '@state n INTEGER 1 MIN 1 MAX 1',
                '@target TOWN.MENU spend J "Spend" DESTINATION ROOM MODES ansi,ui',
                '@#ROOM',
                '@display',
                'TILL',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option P "Pay" DO',
                '    @givegold 100',
                '    @increment &quest.n BY 1',
                '    @result "PAID"',
                '  @end',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ]));
            const test = start('ansi');
            const economy: unknown[] = [];
            test.context.events.on(event => {
                if (event.category === 'economy') economy.push(event);
            });
            test.queueKeys('P', '\r', 'L');
            await test.context.mods!.runCommand('town.menu', 'J', test.context.player!);

            expect(test.outputContains('The opportunity has passed.')).toBe(true);
            expect(test.outputContains('PAID')).toBe(false);
            expect(test.player!.gold).toBe(500);
            expect((test.context.storage as SqliteStorage).getPlayer(0)?.gold).toBe(500);
            expect(actorFor(test)).toMatchObject({ goldGiven: 0, packages: {}, pending: null });
            expect(economy).toHaveLength(0);
        });

        test('insufficient gold fails the whole batch with no change', async () => {
            installSource(goldId, source(goldId, [
                '@state n INTEGER 0 MIN 0 MAX 9',
                '@target TOWN.ENTER drain DO',
                '  @takegold 600',
                '  @increment &quest.n BY 1',
                '@end',
                '@target FOREST.ENTER overdraw DO',
                '  @givegold 100',
                '  @takegold 600',
                '@end',
            ]));
            const test = start('ansi');
            const economy: unknown[] = [];
            test.context.events.on(event => {
                if (event.category === 'economy') economy.push(event);
            });

            expect(await test.context.mods!.observe('town.enter', test.context.player!)).toBe(false);
            expect(test.player!.gold).toBe(500);
            expect((test.context.storage as SqliteStorage).getPlayer(0)?.gold).toBe(500);
            expect(storedActor(test)).toBeUndefined();

            expect(await test.context.mods!.observe('forest.enter', test.context.player!)).toBe(false);
            expect(test.player!.gold).toBe(500);
            expect(storedActor(test)).toBeUndefined();
            expect(economy).toHaveLength(0);
        });

        test('enforces the daily gold budget and resets it at rollover', async () => {
            installSource(goldId, source(goldId, [
                '@target TOWN.ENTER grant DO',
                '  @givegold 6000',
                '@end',
            ]), { policy: { maxGoldGivenPerDay: 10000 } });
            const test = start('ansi');
            const { mods, player } = test.context;

            expect(await mods!.observe('town.enter', player!)).toBe(true);
            expect(player!.gold).toBe(6500);
            expect(actorFor(test)?.goldGiven).toBe(6000);

            expect(await mods!.observe('town.enter', player!)).toBe(false);
            expect(player!.gold).toBe(6500);
            expect(actorFor(test)?.goldGiven).toBe(6000);

            advanceToDay(test, 5);
            expect(await mods!.observe('town.enter', player!)).toBe(true);
            expect(player!.gold).toBe(12500);
            expect(actorFor(test)).toMatchObject({ day: 5, goldGiven: 6000 });
        });

        test('a give cannot push gold above the maximum', async () => {
            installSource(goldId, source(goldId, [
                '@target TOWN.ENTER grant DO',
                '  @givegold 1000',
                '@end',
            ]));
            const test = start('ansi');
            test.player!.gold = 2000000000;

            expect(await test.context.mods!.observe('town.enter', test.context.player!)).toBe(false);
            expect(test.player!.gold).toBe(2000000000);
            expect(storedActor(test)).toBeUndefined();
        });

        test('a letter is stored after a commit and surfaces at the next mail check', async () => {
            installSource(letterId, source(letterId, [
                '@target TOWN.ENTER note DO',
                '  @letter "Notice for {name}" "Dear {name}, on day {day} {he} keeps {his} word."',
                '@end',
            ]));
            const test = start('modern');
            const { mods, player, storage, mail } = test.context;
            player!.name = 'Aldric';
            player!.sex = 'M';
            player!.put();
            const mailState = mail as unknown as Record<string, unknown>;
            delete mailState.mailCheck;
            delete mailState.checkMail;
            const received: Array<Record<string, unknown>> = [];
            test.context.events.on(event => {
                if (event.category === 'social' && event.event === 'mail_received') {
                    received.push(event as unknown as Record<string, unknown>);
                }
            });

            expect(mail.mailCheck()).toBe(false);
            expect(await mods!.observe('town.enter', player!)).toBe(true);
            expect(storage.hasMail(0)).toBe(true);
            const stored = storage.getMail(0).join('\n');
            expect(stored).toContain('Notice for Aldric');
            expect(stored).toContain('Dear Aldric, on day 4 he keeps his word.');
            expect(stored).toContain('Seth Able');

            await mail.checkMail();
            expect(mail.mailCheck()).toBe(false);
            expect(received).toHaveLength(1);
            const details = received[0].details as { text: string[] };
            expect(details.text.join('\n')).toContain('Notice for Aldric');
            expect(details.text.join('\n')).toContain('Dear Aldric, on day 4 he keeps his word.');
        });

        test('delivers the full 600-character letter body', async () => {
            const body = 'x'.repeat(600);
            installSource(letterId, source(letterId, [
                '@target TOWN.ENTER note DO',
                '  @letter "Long" "' + body + '"',
                '@end',
            ]));
            const test = start('ansi');

            expect(await test.context.mods!.observe('town.enter', test.context.player!)).toBe(true);
            expect(test.context.storage.getMail(0).join('\n')).toContain(body);
        });

        test('no letter is stored on a cancelled or failed choice', async () => {
            installSource(letterId, source(letterId, [
                '@state n INTEGER 1 MIN 1 MAX 1',
                '@target TOWN.MENU visit J "Visit" DESTINATION ROOM MODES ansi,ui',
                '@#ROOM',
                '@display',
                'DESK',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option F "Fail" DO',
                '    @letter "Should not arrive" "Failed."',
                '    @increment &quest.n BY 1',
                '    @result "FAILED"',
                '  @end',
                '  @option S "Send" DO',
                '    @letter "Arrives {name}" "Body."',
                '    @result "SENT"',
                '  @end',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ]));
            const test = start('ansi');
            const { mods, player, storage } = test.context;

            test.queueKeys('L');
            await mods!.runCommand('town.menu', 'J', player!);
            expect(storage.hasMail(0)).toBe(false);

            test.queueKeys('F', '\r', 'L');
            await mods!.runCommand('town.menu', 'J', player!);
            expect(test.outputContains('The opportunity has passed.')).toBe(true);
            expect(storage.hasMail(0)).toBe(false);
            expect(actorFor(test)).toMatchObject({ pending: null });

            test.queueKeys('S', '\r', 'L');
            await mods!.runCommand('town.menu', 'J', player!);
            expect(storage.getMail(0).join('\n')).toContain('Arrives TestHero');
            expect(storage.getMail(0).join('\n')).toContain('Body.');
        });

        test('mods off changes neither gold nor mail and creates no mod table', async () => {
            installSource(goldId, source(goldId, [
                '@target TOWN.ENTER gift DO',
                '  @givegold 100',
                '  @letter "Ignored" "Nothing."',
                '@end',
            ]));
            const test = start('ansi', true);
            expect(test.context.mods).toBeUndefined();
            test.queueKeys('Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());

            expect(test.player!.gold).toBe(500);
            expect(test.context.storage.hasMail(0)).toBe(false);
            const storage = test.context.storage as SqliteStorage;
            expect(storage.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'mod_actors'").get())
                .toBeUndefined();
        });
    });

    test('disabled realm runs without creating mod tables', async () => {
        installGate();
        const test = start('ansi', true);
        test.queueKeys('F', 'L', 'R', 'Q', 'Y');
        await test.runUntilExit(() => test.context.town.run());

        expect(test.outputContains(GATE_SCENE)).toBe(false);
        expect(test.outputContains(KNIGHT_SCENE)).toBe(false);
        const storage = test.context.storage as SqliteStorage;
        expect(storage.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'mod_actors'").get()).toBeUndefined();
    });

    test('reads the allowlist from the project data folder, not the runtime directory', () => {
        fs.mkdirSync(runtime, { recursive: true });
        fs.writeFileSync(path.join(runtime, 'mods.json'), JSON.stringify({
            format: 1, mods: [{ path: 'mods/absent/1.0.0/absent.ldy2' }],
        }));
        const test = start('ansi');
        expect(test.context.mods).toBeDefined();
    });

    describe('text substitutions and random lines', () => {
        const tokenSource = [
            '@verreq 500', '@#INSTALL',
            '@eventname "Greetings, {name}"',
            '@authid test.tokens',
            '@version 1.0.0', '@stateversion 1',
            '@stamps done',
            '@stats "Day {day} for {name}."',
            '@achievement greeting 5 "Hello {name}" "Day {day} for {his} honor." WHEN &day >= 1',
            '@target TOWN.MENU greet G "Greet {name}" SCENE ROOM MODES ansi,ui',
            '@#ROOM',
            '@heading "{name} and {his} tale"',
            '@display',
            '{name} lifts {his} blade on day {day}.',
            'Capital {He} {Him} {His} and lower {he} {him} {his}.',
            'A literal {{ brace.',
            '@enddisplay',
            '@any "First {name}." | "Second {his}." | "Third day {day}."',
            '@menu DEFAULT L',
            '  @option C "Claim {name}" DO',
            '    @stamp done',
            '    @result "{name} claims {his} reward on day {day}."',
            '  @end',
            '  @option L "Leave {name}" EXIT',
            '@endmenu',
        ].join('\n');

        test.each([
            ['M', 'Aldric', 'he', 'him', 'his', 'He', 'Him', 'His'],
            ['F', 'Aldra', 'she', 'her', 'her', 'She', 'Her', 'Her'],
        ] as const)('renders every token and one random line for %s players', async (
            sex, name, lowerHe, lowerHim, lowerHis, upperHe, upperHim, upperHis,
        ) => {
            installSource('test.tokens', tokenSource);
            const test = start('ansi');
            const { mods, player } = test.context;
            player!.name = name;
            player!.sex = sex;
            player!.put();
            const host = mods as unknown as { draw: (max: number) => number };
            host.draw = jest.fn(() => 1);
            const options: string[][] = [];
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'mod_choice') {
                    options.push(event.options.map(option => option.key + ':' + option.label));
                }
            });

            expect(mods!.stats(player!)).toEqual([{ kind: 'text', text: 'Day 4 for ' + name + '.' }]);
            expect(mods!.achievements(player!)).toMatchObject({
                entries: [{ name: 'Hello ' + name, description: 'Day 4 for ' + lowerHis + ' honor.' }],
            });
            expect(mods!.commands('town.menu', player!))
                .toEqual([expect.objectContaining({ label: 'Greet ' + name })]);

            test.queueKeys('C', '\r');
            await mods!.runCommand('town.menu', 'G', player!);

            expect(host.draw).toHaveBeenCalledWith(3);
            expect(options).toEqual([['C:Claim ' + name, 'L:Leave ' + name]]);
            expect(test.outputContains(name + ' and ' + lowerHis + ' tale')).toBe(true);
            expect(test.outputContains(name + ' lifts ' + lowerHis + ' blade on day 4.')).toBe(true);
            expect(test.outputContains(
                'Capital ' + upperHe + ' ' + upperHim + ' ' + upperHis
                + ' and lower ' + lowerHe + ' ' + lowerHim + ' ' + lowerHis + '.',
            )).toBe(true);
            expect(test.outputContains('A literal { brace.')).toBe(true);
            expect(test.outputContains('Second ' + lowerHis + '.')).toBe(true);
            expect(test.outputContains(name + ' claims ' + lowerHis + ' reward on day 4.')).toBe(true);
            expect(actorFor(test)).toMatchObject({ pending: null, pendingAt: null });
            expect(actorFor(test)?.packages['test.tokens'].stamps).toEqual(['done']);
        });

        test('sanitized names cannot inject color codes or substitution tokens', async () => {
            installSource('test.tokens', tokenSource);
            const test = start('ansi');
            const { mods, player } = test.context;
            player!.name = '  `2Ma{name}l\x1b[31m  ';
            player!.sex = 'M';
            player!.put();
            (mods as unknown as { draw: (max: number) => number }).draw = jest.fn(() => 0);
            test.queueKeys('L');

            await mods!.runCommand('town.menu', 'G', player!);

            expect(test.outputContains('2Manamel[31m')).toBe(true);
            expect(test.outputContains('{name}')).toBe(false);
            expect(test.output).not.toContain('`2Ma');
            expect(test.outputContains('A literal { brace.')).toBe(true);
        });
    });

    describe('blocked menu commands and pending expiry', () => {
        const blockedSource = [
            '@verreq 500', '@#INSTALL', '@eventname "Blocked"', '@authid test.blocked',
            '@version 1.0.0', '@stateversion 1',
            '@stamps touched',
            '@target TOWN.ENTER gate OFFER ROOM',
            '@target TOWN.MENU visit G "Visit" SCENE ROOM MODES ansi,ui',
            '@#ROOM',
            '@display',
            'BLOCKED ROOM',
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option C "Claim" DO',
            '    @stamp touched',
            '    @result "TOUCHED"',
            '  @end',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n');

        function installBlocked(): void {
            installSource('test.blocked', blockedSource);
        }

        function blockedStore(test: TestHarness): ModStore {
            return new ModStore((test.context.storage as SqliteStorage).db);
        }

        test('a fresh pending token blocks a menu command and consumes the key', async () => {
            installBlocked();
            const test = start('ansi');
            const { mods, player } = test.context;
            const store = blockedStore(test);
            store.transact(0, player!.real_name, actor => {
                actor.pending = 'busy';
                actor.pendingAt = Date.now();
                return true;
            });

            expect(await mods!.runCommand('town.menu', 'G', player!)).toBe(true);
            expect(test.outputContains('An earlier story is still open. It clears at the new day.')).toBe(true);
            expect(test.outputContains('BLOCKED ROOM')).toBe(false);
            expect(store.read(0)).toMatchObject({ pending: 'busy' });
        });

        test('a stranded token older than thirty minutes is replaced by a menu command', async () => {
            installBlocked();
            const test = start('ansi');
            const { mods, player } = test.context;
            const store = blockedStore(test);
            store.transact(0, player!.real_name, actor => {
                actor.pending = 'stale';
                actor.pendingAt = Date.now() - PENDING_TIMEOUT_MS - 1;
                return true;
            });
            test.queueKeys('C', '\r');

            expect(await mods!.runCommand('town.menu', 'G', player!)).toBe(true);
            expect(test.outputContains('BLOCKED ROOM')).toBe(true);
            expect(test.outputContains('An earlier story is still open')).toBe(false);
            expect(actorFor(test)).toMatchObject({ pending: null, pendingAt: null });
            expect(actorFor(test)?.packages['test.blocked'].stamps).toEqual(['touched']);
        });

        test('a stranded token older than thirty minutes is replaced by a new automatic offer', async () => {
            installBlocked();
            const test = start('ansi');
            const { mods, player } = test.context;
            const store = blockedStore(test);
            store.transact(0, player!.real_name, actor => {
                actor.pending = 'stale';
                actor.pendingAt = Date.now() - PENDING_TIMEOUT_MS - 1;
                return true;
            });
            test.queueKeys('C', '\r');

            expect(await mods!.offer('town.enter', player!)).toBe(true);
            expect(test.outputContains('BLOCKED ROOM')).toBe(true);
            expect(actorFor(test)).toMatchObject({ offered: 1, pending: null, pendingAt: null });
            expect(actorFor(test)?.packages['test.blocked'].stamps).toEqual(['touched']);
        });

        test('a won round explains why a command cannot open and consumes the key', async () => {
            installBlocked();
            const test = start('ansi');
            const { mods, player } = test.context;
            const state = test.context.storage.getState();
            state.won_by = 0;
            state.put();

            expect(await mods!.runCommand('town.menu', 'G', player!)).toBe(true);
            expect(test.outputContains('The story waits for the new round.')).toBe(true);
            expect(test.outputContains('BLOCKED ROOM')).toBe(false);
            expect(actorFor(test)).toBeUndefined();
        });

        test('a state version mismatch explains why a command cannot open', async () => {
            installBlocked();
            const test = start('ansi');
            const { mods, player } = test.context;
            const store = blockedStore(test);
            store.transact(0, player!.real_name, actor => {
                actor.packages['test.blocked'] = { version: 2, state: {}, items: {}, stamps: [] };
                return true;
            });

            expect(await mods!.runCommand('town.menu', 'G', player!)).toBe(true);
            expect(test.outputContains('This story cannot continue with your saved progress.')).toBe(true);
            expect(test.outputContains('BLOCKED ROOM')).toBe(false);
        });

        test('an expired pending token can no longer commit scene effects', async () => {
            installBlocked();
            const test = start('ansi');
            const { mods, player } = test.context;
            const store = blockedStore(test);
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'mod_choice') {
                    store.transact(0, player!.real_name, actor => {
                        actor.pendingAt = Date.now() - PENDING_TIMEOUT_MS - 1;
                        return true;
                    });
                }
            });
            test.queueKeys('C', '\r');

            expect(await mods!.runCommand('town.menu', 'G', player!)).toBe(true);
            expect(test.outputContains('BLOCKED ROOM')).toBe(true);
            expect(test.outputContains('The opportunity has passed.')).toBe(true);
            expect(test.outputContains('TOUCHED')).toBe(false);
            expect(actorFor(test)?.packages['test.blocked']).toBeUndefined();
        });
    });

    describe('ask options', () => {
        const ROOM_QUESTION = 'What word, {name}?';
        const ROOM_RESULT = '{name} opened the way.';
        const ROOM_FAIL = 'Not that word, {name}.';
        const roomQuestion = 'What word, TestHero?';
        const roomResult = 'TestHero opened the way.';
        const roomFail = 'Not that word, TestHero.';

        function askRoom(choices: string[], options: { allowed?: boolean } = {}): string {
            return [
                '@verreq 500', '@#INSTALL', '@eventname "Questions"', '@authid test.ask',
                '@version 1.0.0', '@stateversion 1',
                '@state score INTEGER 0 MIN 0 MAX 99',
                '@state pick INTEGER 1 MIN 1 MAX 10',
                '@state allowed BOOLEAN ' + (options.allowed === false ? 'FALSE' : 'TRUE'),
                '@stamps answered',
                '@target TOWN.ENTER gate OFFER ROOM',
                '@target TOWN.MENU visit G "Visit" SCENE ROOM MODES ansi,ui',
                '@#ROOM',
                '@display',
                'A quiet room.',
                '@enddisplay',
                '@menu DEFAULT L',
                ...choices,
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n');
        }

        const textChoice = [
            '  @option A "Say the word" ASK "' + ROOM_QUESTION + '" MATCH "open" "sesame" DO',
            '    @increment &quest.score BY 1',
            '    @stamp answered',
            '    @result "' + ROOM_RESULT + '"',
            '    @fail "' + ROOM_FAIL + '"',
            '  @end',
        ];

        function startAsk(mode: 'ansi' | 'rip' | 'modern', source: string) {
            installSource('test.ask', source);
            const test = start(mode);
            return { test, mods: test.context.mods!, player: test.context.player! };
        }

        function promptEvents(test: TestHarness): PromptEvent[] {
            const events: PromptEvent[] = [];
            test.context.events.on(event => {
                if (event.category === 'prompt') events.push(event);
            });
            return events;
        }

        function promptIds(events: PromptEvent[]): string[] {
            return events.map(event => event.promptId);
        }

        test.each(['  SeSaMe  ', 'OPEN', ' sesame '])(
            'accepts text answer %j after trimming and ignoring case', async answer => {
                const { test, mods, player } = startAsk('ansi', askRoom(textChoice));
                const events = promptEvents(test);
                test.queueKeys('A', answer, '\r');
                await mods.offer('town.enter', player);

                expect(test.outputContains(roomQuestion)).toBe(true);
                expect(test.outputContains(roomResult)).toBe(true);
                expect(promptIds(events)).toEqual(['mod_choice', 'mod_question', 'mod_result']);
                expect(events[1].inputMode).toBe('line');
                expect(events[1].options).toEqual([]);
                expect(events[2].options).toEqual([{ key: '\r', label: 'Continue' }]);
                expect(actorFor(test)).toMatchObject({
                    pending: null,
                    packages: {
                        'test.ask': {
                            state: { score: 1, pick: 1, allowed: true },
                            stamps: ['answered'],
                        },
                    },
                });
            },
        );

        test('a wrong answer shows fail text, Continue and redraws with no state change', async () => {
            const { test, mods, player } = startAsk('ansi', askRoom(textChoice));
            const events = promptEvents(test);
            const pendingSeen: (string | null)[] = [];
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'mod_choice') {
                    pendingSeen.push(actorFor(test)?.pending ?? null);
                }
            });
            test.queueKeys('A', 'wrong', '\r', 'L');
            await mods.offer('town.enter', player);

            expect(test.outputContains(roomFail)).toBe(true);
            expect(test.outputContains(roomResult)).toBe(false);
            expect(promptIds(events)).toEqual(['mod_choice', 'mod_question', 'mod_result', 'mod_choice']);
            expect(events[2].options).toEqual([{ key: '\r', label: 'Continue' }]);
            expect(pendingSeen).toHaveLength(2);
            expect(pendingSeen[0]).not.toBeNull();
            expect(pendingSeen[1]).toBe(pendingSeen[0]);
            const actor = actorFor(test);
            expect(actor).toMatchObject({ pending: null });
            expect(actor?.packages['test.ask']).toBeUndefined();
        });

        test('uses the default fail text when @fail is omitted', async () => {
            const choice = [
                '  @option A "Say the word" ASK "What word?" MATCH "open" DO',
                '    @increment &quest.score BY 1',
                '    @result "Opened."',
                '  @end',
            ];
            const { test, mods, player } = startAsk('ansi', askRoom(choice));
            test.queueKeys('A', 'shut', '\r', 'L');
            await mods.offer('town.enter', player);

            expect(test.outputContains('That is not the answer.')).toBe(true);
            expect(test.outputContains('Opened.')).toBe(false);
            expect(actorFor(test)?.packages['test.ask']).toBeUndefined();
        });

        test('an empty answer cancels and redraws with no fail or result', async () => {
            const { test, mods, player } = startAsk('ansi', askRoom(textChoice));
            const events = promptEvents(test);
            test.queueKeys('A', '', 'L');
            await mods.offer('town.enter', player);

            expect(test.outputContains(roomQuestion)).toBe(true);
            expect(test.outputContains(roomFail)).toBe(false);
            expect(test.outputContains(roomResult)).toBe(false);
            expect(promptIds(events)).toEqual(['mod_choice', 'mod_question', 'mod_choice']);
            expect(actorFor(test)?.packages['test.ask']).toBeUndefined();
        });

        test('a number question matches MATCH values by value', async () => {
            const choice = [
                '  @option N "Guess" ASK "Name the number." NUMBER MATCH "7" "13" DO',
                '    @increment &quest.score BY 1',
                '    @stamp answered',
                '    @result "Right number."',
                '  @end',
            ];
            const { test, mods, player } = startAsk('ansi', askRoom(choice));
            const events = promptEvents(test);
            test.queueKeys('N', '7.5', '\r', 'N', ' 013 ', '\r');
            await mods.offer('town.enter', player);

            expect(test.outputContains('That is not the answer.')).toBe(true);
            expect(test.outputContains('Right number.')).toBe(true);
            expect(promptIds(events)).toEqual([
                'mod_choice', 'mod_question', 'mod_result',
                'mod_choice', 'mod_question', 'mod_result',
            ]);
            expect(events.filter(event => event.promptId === 'mod_question')
                .every(event => event.inputMode === 'number')).toBe(true);
            expect(actorFor(test)?.packages['test.ask']).toMatchObject({
                state: { score: 1 }, stamps: ['answered'],
            });
        });

        test('a number question with STORE accepts answers inside field bounds', async () => {
            const choice = [
                '  @option S "Choose" ASK "Pick one through ten." NUMBER STORE &quest.pick DO',
                '    @increment &quest.score BY 1',
                '    @result "Choice stored."',
                '  @end',
            ];
            const { test, mods, player } = startAsk('ansi', askRoom(choice));
            const events = promptEvents(test);
            test.queueKeys('S', '99', '\r', 'S', '0', '\r', 'S', '5', '\r');
            await mods.offer('town.enter', player);

            expect(promptIds(events).filter(id => id === 'mod_result')).toHaveLength(3);
            expect(test.outputContains('That is not the answer.')).toBe(true);
            expect(test.outputContains('Choice stored.')).toBe(true);
            expect(actorFor(test)?.packages['test.ask']).toMatchObject({
                state: { pick: 5, score: 1 },
            });
        });

        test('a number question may combine MATCH and STORE', async () => {
            const choice = [
                '  @option B "Code" ASK "What is the code?" NUMBER MATCH "4" STORE &quest.pick DO',
                '    @increment &quest.score BY 1',
                '    @result "Code accepted."',
                '  @end',
            ];
            const { test, mods, player } = startAsk('ansi', askRoom(choice));
            test.queueKeys('B', '6', '\r', 'B', '4', '\r');
            await mods.offer('town.enter', player);

            expect(test.outputContains('Code accepted.')).toBe(true);
            expect(actorFor(test)?.packages['test.ask']).toMatchObject({
                state: { pick: 4, score: 1 },
            });
        });

        test('an ASK option hidden by WHEN is not listed and is not asked', async () => {
            const choice = [
                '  @option H "Hidden" ASK "Should not be asked?" MATCH "yes" DO WHEN &quest.allowed = TRUE',
                '    @increment &quest.score BY 1',
                '    @result "Hidden result."',
                '  @end',
            ];
            const { test, mods, player } = startAsk('modern', askRoom(choice, { allowed: false }));
            const events = promptEvents(test);
            const views: unknown[] = [];
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'mod_choice') {
                    views.push(event.view?.data);
                }
            });
            test.queueKeys('L');
            await mods.offer('town.enter', player);

            expect(promptIds(events)).toEqual(['mod_choice']);
            expect(events[0].options.map(option => option.key)).toEqual(['L']);
            expect(views[0]).toMatchObject({ choices: [{ key: 'L', label: 'Leave' }] });
            expect(test.outputContains('Should not be asked?')).toBe(false);
            expect(actorFor(test)?.packages['test.ask']).toBeUndefined();
        });

        test('a WHEN that becomes false after display hides the option and does not ask', async () => {
            const choice = [
                '  @option A "Answer" ASK "Should not ask?" MATCH "yes" DO WHEN &quest.allowed = TRUE',
                '    @increment &quest.score BY 1',
                '    @result "Answered."',
                '  @end',
            ];
            const { test, mods, player } = startAsk('ansi', askRoom(choice));
            const store = new ModStore((test.context.storage as SqliteStorage).db);
            const events = promptEvents(test);
            let flipped = false;
            test.context.events.on(event => {
                if (!flipped && event.category === 'prompt' && event.promptId === 'mod_choice') {
                    flipped = true;
                    store.transact(0, player.real_name, actor => {
                        actor.packages['test.ask'] = { version: 1, state: { allowed: false }, items: {}, stamps: [] };
                        return true;
                    });
                }
            });
            test.queueKeys('A', 'L');
            await mods.offer('town.enter', player);

            expect(test.outputContains('Should not ask?')).toBe(false);
            expect(promptIds(events)).toEqual(['mod_choice', 'mod_choice']);
            expect(events[0].options.map(option => option.key)).toEqual(['A', 'L']);
            expect(events[1].options.map(option => option.key)).toEqual(['L']);
            expect(actorFor(test)?.packages['test.ask']?.state?.score ?? 0).toBe(0);
        });

        test('a WHEN that becomes false before the answer rejects the answer', async () => {
            const choice = [
                '  @option A "Answer" ASK "Only when allowed?" MATCH "yes" DO WHEN &quest.allowed = TRUE',
                '    @increment &quest.score BY 1',
                '    @stamp answered',
                '    @result "Answered."',
                '  @end',
            ];
            const { test, mods, player } = startAsk('ansi', askRoom(choice));
            const store = new ModStore((test.context.storage as SqliteStorage).db);
            test.context.events.on(event => {
                if (event.category === 'prompt' && event.promptId === 'mod_question') {
                    store.transact(0, player.real_name, actor => {
                        actor.packages['test.ask'] = { version: 1, state: { allowed: false }, items: {}, stamps: [] };
                        return true;
                    });
                }
            });
            test.queueKeys('A', 'yes', '\r');
            await mods.offer('town.enter', player);

            expect(test.outputContains('Only when allowed?')).toBe(true);
            expect(test.outputContains('The opportunity has passed.')).toBe(true);
            expect(test.outputContains('Answered.')).toBe(false);
            const pkg = actorFor(test)?.packages['test.ask'];
            expect(pkg?.state).toMatchObject({ allowed: false });
            expect(pkg?.state?.score ?? 0).toBe(0);
            expect(pkg?.stamps).toEqual([]);
        });

        test.each(['ansi', 'rip', 'modern'] as const)(
            'runs the question flows in %s mode', async mode => {
                const source = askRoom([
                    ...textChoice,
                    '  @option N "Number" ASK "Pick a number." NUMBER MATCH "7" DO',
                    '    @increment &quest.score BY 1',
                    '    @stamp answered',
                    '    @result "Seven it is."',
                    '  @end',
                ]);
                const { test, mods, player } = startAsk(mode, source);
                const events = promptEvents(test);
                const showRip = test.context.io.showRip as jest.Mock;
                showRip.mockClear();
                const ripOrder: string[] = [];
                if (mode === 'rip') {
                    showRip.mockImplementation(async (name: string) => {
                        ripOrder.push('rip:' + name);
                    });
                    test.context.events.on(event => {
                        if (event.category === 'prompt' && event.promptId === 'mod_question') {
                            ripOrder.push('question');
                        }
                    });
                }

                test.queueKeys('A', 'nope', '\r', 'A', 'OPEN', '\r');
                await mods.offer('town.enter', player);
                test.queueKeys('N', '7', '\r');
                await mods.offer('town.enter', player);

                expect(test.outputContains(roomQuestion)).toBe(true);
                expect(test.outputContains(roomFail)).toBe(true);
                expect(test.outputContains(roomResult)).toBe(true);
                expect(test.outputContains('Pick a number.')).toBe(true);
                expect(test.outputContains('Seven it is.')).toBe(true);
                const questions = events.filter(event => event.promptId === 'mod_question');
                expect(questions.map(event => event.inputMode)).toEqual(['line', 'line', 'number']);
                expect(questions.every(event => event.options.length === 0)).toBe(true);
                expect(promptIds(events).filter(id => id === 'mod_result')).toHaveLength(3);
                expect(actorFor(test)?.packages['test.ask']).toMatchObject({
                    state: { score: 2 }, stamps: ['answered'],
                });
                expect(ripOrder.slice(0, 3)).toEqual(
                    mode === 'rip' ? ['rip:W1', 'rip:W1', 'question'] : [],
                );
                const w1Calls = showRip.mock.calls.filter(([name]) => name === 'W1').length;
                expect(w1Calls > 0).toBe(mode === 'rip');
            },
        );
    });

    describe('shared world, claims and daily news', () => {
        function worldSource(extra: string[] = []): string {
            return [
                '@verreq 500', '@#INSTALL', '@eventname "Shared World"', '@authid test.world',
                '@version 1.0.0', '@stateversion 1',
                '@world fund MIN 0 MAX 3',
                '@world tally MIN 2 MAX 5',
                '@stamps patron',
                '@target TOWN.ENTER add DO',
                '  @addworld fund BY 1',
                '@end',
                '@target FOREST.EVENT claim-it DO',
                '  @claim patron',
                '@end',
                ...extra,
            ].join('\n');
        }

        function newsSource(lines: string[]): string {
            return [
                '@verreq 500', '@#INSTALL', '@eventname "Shared News"', '@authid test.news',
                '@version 1.0.0', '@stateversion 1',
                '@world fund MIN 0 MAX 3',
                '@stamps patron',
                ...lines,
            ].join('\n');
        }

        function secondPlayer(storage: SqliteStorage, name: string, account: string): Player {
            const saved = storage.create('players', Player_Def).new!() as LoadedPlayerRecord;
            saved.name = name;
            saved.real_name = account;
            saved.put();
            return {
                Record: saved.Record,
                name,
                real_name: account,
                is_npc: false,
                dead: false,
                sex: 'F',
                clss: 1,
                married_to: -1,
                gold: 0,
            } as unknown as Player;
        }

        test('two different players contribute to one world counter in sequence', async () => {
            installSource('test.world', worldSource());
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const second = secondPlayer(storage as SqliteStorage, 'Second Hero', 'secondhero');
            const store = new ModStore((storage as SqliteStorage).db);

            expect(await mods!.observe('town.enter', player!)).toBe(true);
            expect(await mods!.observe('town.enter', second)).toBe(true);
            expect(store.readWorld('test.world', 'fund', 0)).toBe(2);
            expect(store.read(0)?.packages['test.world']).toBeDefined();
            expect(store.read(1)?.packages['test.world']).toBeDefined();
        });

        test('a missing world row reads the declared minimum', async () => {
            installSource('test.world', [
                '@verreq 500', '@#INSTALL', '@eventname "Minimum"', '@authid test.minimum',
                '@version 1.0.0', '@stateversion 1',
                '@world tally MIN 2 MAX 5',
                '@target FOREST.FLED tally DO WHEN &world.tally = 2',
                '  @addworld tally BY 1',
                '@end',
            ].join('\n'));
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const store = new ModStore((storage as SqliteStorage).db);

            expect(await mods!.observe('forest.fled', player!)).toBe(true);
            expect(store.readWorld('test.minimum', 'tally', 0)).toBe(3);
        });

        test('world bounds fail the whole batch with no partial write', async () => {
            installSource('test.world', [
                '@verreq 500', '@#INSTALL', '@eventname "Bounds"', '@authid test.bounds',
                '@version 1.0.0', '@stateversion 1',
                '@world fund MIN 0 MAX 3',
                '@stamps patron',
                '@target FOREST.FLED too-much DO',
                '  @stamp patron',
                '  @addworld fund BY 2',
                '  @addworld fund BY 2',
                '@end',
            ].join('\n'));
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const store = new ModStore((storage as SqliteStorage).db);

            expect(await mods!.observe('forest.fled', player!)).toBe(false);
            expect(store.readWorld('test.bounds', 'fund', 0)).toBe(0);
            expect(store.read(0)?.packages['test.bounds']).toBeUndefined();

            store.transact(0, player!.real_name, (_actor, _day, context) => {
                context.setWorld('test.bounds', 'fund', 3);
                return true;
            });
            expect(await mods!.observe('forest.fled', player!)).toBe(false);
            expect(store.readWorld('test.bounds', 'fund', 0)).toBe(3);
            expect(store.read(0)?.packages['test.bounds']).toBeUndefined();
        });

        test('each world condition operator reads the shared counter', async () => {
            installSource('test.world', worldSource([
                '@stats "eq" WHEN &world.fund = 2',
                '@stats "ne" WHEN &world.fund <> 2',
                '@stats "gte" WHEN &world.fund >= 2',
                '@stats "lte" WHEN &world.fund <= 2',
                '@stats "gt" WHEN &world.fund > 2',
                '@stats "lt" WHEN &world.fund < 2',
            ]));
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const store = new ModStore((storage as SqliteStorage).db);
            const setFund = (value: number): void => {
                store.transact(0, player!.real_name, (_actor, _day, context) => {
                    context.setWorld('test.world', 'fund', value);
                    return true;
                });
            };
            const lines = (): string[] => mods!.stats(player!).map(line =>
                line.kind === 'text' ? line.text : line.name);

            setFund(2);
            expect(lines()).toEqual(['eq', 'gte', 'lte']);
            setFund(3);
            expect(lines()).toEqual(['ne', 'gte', 'gt']);
            setFund(1);
            expect(lines()).toEqual(['ne', 'lte', 'lt']);
        });

        test('first claim stamps the first player, ignores the second and renders the holder', async () => {
            installSource('test.world', worldSource([
                '@stats "Claimed by {holder:patron}" WHEN &claimed.patron',
                '@stats "Open claim" WHEN NOT &claimed.patron',
                '@stats "Holder:{holder:patron}"',
            ]));
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const second = secondPlayer(storage as SqliteStorage, 'Brienne', 'brienne');
            const store = new ModStore((storage as SqliteStorage).db);
            const lines = (who: Player): string[] => mods!.stats(who).map(line =>
                line.kind === 'text' ? line.text : line.name);

            expect(lines(player!)).toEqual(['Open claim', 'Holder:']);
            player!.name = ' Test`Hero ';
            expect(await mods!.observe('forest.event', player!)).toBe(true);
            expect(store.readClaim('test.world', 'patron')).toEqual({ holder: 'TestHero', day: 4 });
            expect(store.read(0)?.packages['test.world'].stamps).toEqual(['patron']);
            expect(lines(player!)).toEqual(['Claimed by TestHero', 'Holder:TestHero']);

            expect(await mods!.observe('forest.event', second)).toBe(true);
            expect(store.readClaim('test.world', 'patron')).toEqual({ holder: 'TestHero', day: 4 });
            expect(store.read(1)?.packages['test.world'].stamps).toEqual([]);
            expect(lines(second)).toEqual(['Claimed by TestHero', 'Holder:TestHero']);

            advanceToDay(test, 5);
            adminReset(test);
            expect(store.readClaim('test.world', 'patron')).toBeUndefined();
            expect(await mods!.observe('forest.event', second)).toBe(true);
            expect(store.readClaim('test.world', 'patron')).toEqual({ holder: 'Brienne', day: 5 });
        });

        function adminReset(test: TestHarness): void {
            (test.context.storage as SqliteStorage).resetRoundRecords!(() => {});
        }

        test('news appends matching lines at the end of Town daily news without storing them', async () => {
            installSource('test.news', newsSource([
                '@news "Matching bridge news day {day} holder {holder:patron}." WHEN &world.fund >= 2',
                '@news "Unmatched bridge news." WHEN &world.fund >= 3',
                '@news "Always bridge news."',
            ]));
            const test = start('ansi');
            const { storage } = test.context;
            const store = new ModStore((storage as SqliteStorage).db);
            store.transact(0, test.player!.real_name, (_actor, _day, context) => {
                context.setWorld('test.news', 'fund', 2);
                context.claim('test.news', 'patron', 'Patron One', 4);
                return true;
            });
            storage.appendLog('today', '`2  Stock entry');
            delete (test.context.log as unknown as Record<string, unknown>).showLog;
            const showBuffer = test.context.display.showBuffer as jest.Mock;
            test.queueKeys('D', 'C', 'Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());

            const buffer = showBuffer.mock.calls.at(-1)?.[0] as string;
            const lines = buffer.split('\n');
            expect(lines[0]).toContain('Stock entry');
            expect(lines.slice(-2)).toEqual([
                "`2  Matching bridge news day 4 holder Patron One.",
                "`2  Always bridge news.",
            ]);
            expect(buffer).not.toContain('Unmatched bridge news.');
            expect(showBuffer).toHaveBeenCalledTimes(1);
            expect(storage.getLogLines('today')).not.toContainEqual(
                expect.stringContaining('Matching bridge news'));
        });

        test('news appends matching lines at the end of the login daily news', async () => {
            installSource('test.news', newsSource([
                '@news "Login bridge news day {day}." WHEN &world.fund >= 2',
            ]));
            const test = start('ansi');
            const { storage } = test.context;
            const store = new ModStore((storage as SqliteStorage).db);
            store.transact(0, test.player!.real_name, (_actor, _day, context) => {
                context.setWorld('test.news', 'fund', 2);
                return true;
            });
            storage.appendLog('today', '`2  Stock login entry');
            delete (test.context.log as unknown as Record<string, unknown>).showLog;
            test.player!.time = test.context.state!.days;
            const showBuffer = test.context.display.showBuffer as jest.Mock;
            test.queueKeys('C');
            await test.context.game.hello();

            const buffer = showBuffer.mock.calls.at(-1)?.[0] as string;
            expect(buffer.split('\n').at(-1)).toBe('`2  Login bridge news day 4.');
            expect(showBuffer).toHaveBeenCalledTimes(1);
            expect(storage.getLogLines('today')).not.toContainEqual(
                expect.stringContaining('Login bridge news'));
        });

        test('news makes no mod database reads when no selected mod declares news', async () => {
            installSource('test.world', worldSource());
            const test = start('ansi');
            const readDay = jest.spyOn(ModStore.prototype, 'readDay');
            const readWorld = jest.spyOn(ModStore.prototype, 'readWorld');
            const readClaim = jest.spyOn(ModStore.prototype, 'readClaim');
            test.context.storage.appendLog('today', '`2  Stock entry');
            delete (test.context.log as unknown as Record<string, unknown>).showLog;
            test.queueKeys('C');
            await test.context.log.showLog();

            expect(test.context.mods!.newsLines()).toEqual([]);
            expect(readDay).not.toHaveBeenCalled();
            expect(readWorld).not.toHaveBeenCalled();
            expect(readClaim).not.toHaveBeenCalled();
        });

        test('news leaves paging and output unchanged when no condition matches', async () => {
            installSource('test.news', newsSource([
                '@news "Unmatched bridge news." WHEN &world.fund >= 3',
            ]));
            const test = start('ansi');
            test.context.storage.appendLog('today', '`2  Stock entry');
            delete (test.context.log as unknown as Record<string, unknown>).showLog;
            const showBuffer = test.context.display.showBuffer as jest.Mock;
            test.queueKeys('C');
            await test.context.log.showLog();

            expect(showBuffer).toHaveBeenCalledTimes(1);
            expect(showBuffer).toHaveBeenLastCalledWith('`2  Stock entry', false, false, false);
        });

        test('mods off leaves the daily news unchanged', async () => {
            installSource('test.news', newsSource([
                '@news "Enabled bridge news."',
            ]));
            const test = start('ansi', true);
            expect(test.context.mods).toBeUndefined();
            test.context.storage.appendLog('today', '`2  Stock entry');
            delete (test.context.log as unknown as Record<string, unknown>).showLog;
            const showBuffer = test.context.display.showBuffer as jest.Mock;
            test.queueKeys('C');
            await test.context.log.showLog();

            expect(showBuffer).toHaveBeenCalledTimes(1);
            expect(showBuffer).toHaveBeenLastCalledWith('`2  Stock entry', false, false, false);
        });
    });

    describe('beacons', () => {
        function beaconSource(extra: string[] = []): string {
            return [
                '@verreq 500', '@#INSTALL', '@eventname "Beacon Test"', '@authid test.beacon',
                '@version 1.0.0', '@stateversion 1',
                '@stamps taken',
                '@target FOREST.EVENT send DO',
                '  @beacon "A parcel from {name}."',
                '@end',
                '@target FOREST.FLED send-two DO',
                '  @beacon "Second parcel."',
                '@end',
                '@target TOWN.ENTER find RECEIVE PARCEL LIMIT 5',
                ...extra,
                '@#PARCEL',
                '@display',
                'A parcel from {sender} reads: {note}',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option T "Take the parcel" DO',
                '    @stamp taken',
                '    @result "You take the parcel from {sender}."',
                '  @end',
                '  @option L "Leave it" EXIT',
                '@endmenu',
            ].join('\n');
        }

        function secondPlayer(storage: SqliteStorage, name: string, account: string): Player {
            const saved = storage.create('players', Player_Def).new!() as LoadedPlayerRecord;
            saved.name = name;
            saved.real_name = account;
            saved.put();
            return {
                Record: saved.Record,
                name,
                real_name: account,
                is_npc: false,
                dead: false,
                sex: 'F',
                clss: 1,
                married_to: -1,
                gold: 0,
            } as unknown as Player;
        }

        function adminReset(test: TestHarness): void {
            (test.context.storage as SqliteStorage).resetRoundRecords!(() => {});
        }

        test('a different player is offered the receive scene and declining keeps the beacon', async () => {
            installSource('test.beacon', beaconSource());
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const finder = secondPlayer(storage as SqliteStorage, 'Finder', 'finder');
            const store = new ModStore((storage as SqliteStorage).db);

            expect(await mods!.observe('forest.event', player!)).toBe(true);
            expect(store.readBeacons('test.beacon')).toEqual([{
                senderSlot: 0, senderAccount: 'TestHero', senderName: 'TestHero',
                note: 'A parcel from TestHero.', day: 4,
            }]);

            test.queueKeys('L');
            expect(await mods!.offer('town.enter', finder)).toBe(true);
            expect(test.outputContains('A parcel from TestHero reads: A parcel from TestHero.')).toBe(true);
            expect(store.readBeacons('test.beacon')).toHaveLength(1);
            expect(store.read(finder.Record)?.pending).toBeNull();
        });

        test('committing the receive choice consumes the beacon and applies effects to the receiver only', async () => {
            installSource('test.beacon', beaconSource());
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const finder = secondPlayer(storage as SqliteStorage, 'Finder', 'finder');
            const store = new ModStore((storage as SqliteStorage).db);

            expect(await mods!.observe('forest.event', player!)).toBe(true);
            test.queueKeys('T', '\r');
            expect(await mods!.offer('town.enter', finder)).toBe(true);

            expect(test.outputContains('You take the parcel from TestHero.')).toBe(true);
            expect(store.readBeacons('test.beacon')).toEqual([]);
            expect(store.read(finder.Record)?.packages['test.beacon']).toMatchObject({
                state: {}, items: {}, stamps: ['taken'],
            });
            expect(store.read(0)?.packages['test.beacon']).toMatchObject({
                state: {}, items: {}, stamps: [],
            });
        });

        test('the sender cannot receive their own beacon', async () => {
            installSource('test.beacon', beaconSource());
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const store = new ModStore((storage as SqliteStorage).db);

            expect(await mods!.observe('forest.event', player!)).toBe(true);
            expect(await mods!.offer('town.enter', player!)).toBe(false);
            expect(test.outputContains('A parcel from')).toBe(false);
            expect(store.readBeacons('test.beacon')).toHaveLength(1);
        });

        test('a second beacon from the same sender replaces the first', async () => {
            installSource('test.beacon', beaconSource());
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const finder = secondPlayer(storage as SqliteStorage, 'Finder', 'finder');
            const store = new ModStore((storage as SqliteStorage).db);

            expect(await mods!.observe('forest.event', player!)).toBe(true);
            expect(await mods!.observe('forest.fled', player!)).toBe(true);
            expect(store.readBeacons('test.beacon')).toEqual([{
                senderSlot: 0, senderAccount: 'TestHero', senderName: 'TestHero',
                note: 'Second parcel.', day: 4,
            }]);

            test.queueKeys('L');
            expect(await mods!.offer('town.enter', finder)).toBe(true);
            expect(test.outputContains('reads: Second parcel.')).toBe(true);
            expect(test.outputContains('A parcel from TestHero.')).toBe(false);
        });

        test('a beacon older than three game days is not offered and stops counting as outstanding', async () => {
            installSource('test.beacon', beaconSource(['@stats "Waiting for pickup" WHEN &beacon']));
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const finder = secondPlayer(storage as SqliteStorage, 'Finder', 'finder');
            const store = new ModStore((storage as SqliteStorage).db);
            const lines = (): string[] => mods!.stats(player!).map(line =>
                line.kind === 'text' ? line.text : line.name);

            expect(await mods!.observe('forest.event', player!)).toBe(true);
            advanceToDay(test, 7);
            expect(lines()).toEqual(['Waiting for pickup']);
            test.queueKeys('L');
            expect(await mods!.offer('town.enter', finder)).toBe(true);

            advanceToDay(test, 8);
            expect(lines()).toEqual([]);
            expect(await mods!.offer('town.enter', finder)).toBe(false);
            expect(store.readBeacons('test.beacon')).toHaveLength(1);
        });

        test('round reset clears beacons', async () => {
            installSource('test.beacon', beaconSource());
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const finder = secondPlayer(storage as SqliteStorage, 'Finder', 'finder');
            const store = new ModStore((storage as SqliteStorage).db);

            expect(await mods!.observe('forest.event', player!)).toBe(true);
            adminReset(test);
            expect(store.readBeacons('test.beacon')).toEqual([]);
            expect(await mods!.offer('town.enter', finder)).toBe(false);
        });

        test('two receivers race for one beacon and only the first commit succeeds', async () => {
            installSource('test.beacon', beaconSource());
            const test = start('ansi');
            const { mods, player, storage, io } = test.context;
            const store = new ModStore((storage as SqliteStorage).db);
            const blocked = secondPlayer(storage as SqliteStorage, 'Blocked Finder', 'blockedfinder');
            const winner = secondPlayer(storage as SqliteStorage, 'Winner Finder', 'winnerfinder');

            expect(await mods!.observe('forest.event', player!)).toBe(true);

            let releaseBlocked: (key: string) => void = () => {};
            const blockedChoice = new Promise<string>(resolve => { releaseBlocked = resolve; });
            let markBlocked: () => void = () => {};
            const blockedShown = new Promise<void>(resolve => { markBlocked = resolve; });
            let calls = 0;
            jest.spyOn(io, 'prompt').mockImplementation((_text, _options, promptId) => {
                calls++;
                if (calls === 1) {
                    markBlocked();
                    return blockedChoice;
                }
                return Promise.resolve(promptId === 'mod_choice' ? 'T' : '\r');
            });

            const blockedOffer = mods!.offer('town.enter', blocked);
            await blockedShown;
            expect(store.read(blocked.Record)?.pending).not.toBeNull();
            expect(await mods!.offer('town.enter', winner)).toBe(true);
            expect(store.readBeacons('test.beacon')).toEqual([]);
            expect(store.read(winner.Record)?.packages['test.beacon']).toMatchObject({
                stamps: ['taken'],
            });

            releaseBlocked('T');
            expect(await blockedOffer).toBe(true);
            expect(test.outputContains('You take the parcel from TestHero.')).toBe(true);
            expect(test.outputContains('The opportunity has passed.')).toBe(true);
            expect(store.read(blocked.Record)?.packages['test.beacon']).toBeUndefined();
            expect(store.read(blocked.Record)?.pending).toBeNull();
        });

        test('renders sender and note tokens in the receive scene and empty outside it, with &beacon', async () => {
            installSource('test.beacon', beaconSource([
                '@stats "Waiting for pickup" WHEN &beacon',
                '@stats "Empty:{sender}|{note}"',
            ]));
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const finder = secondPlayer(storage as SqliteStorage, 'Finder', 'finder');
            const store = new ModStore((storage as SqliteStorage).db);
            const lines = (who: Player): string[] => mods!.stats(who).map(line =>
                line.kind === 'text' ? line.text : line.name);

            player!.name = ' Test`Hero ';
            expect(lines(player!)).toEqual(['Empty:|']);
            expect(await mods!.observe('forest.event', player!)).toBe(true);
            expect(store.readBeacons('test.beacon')[0]).toMatchObject({
                senderName: 'TestHero', note: 'A parcel from TestHero.',
            });
            expect(lines(player!)).toEqual(['Waiting for pickup', 'Empty:|']);
            expect(lines(finder)).toEqual(['Empty:|']);

            test.queueKeys('L');
            expect(await mods!.offer('town.enter', finder)).toBe(true);
            expect(test.outputContains('A parcel from TestHero reads: A parcel from TestHero.')).toBe(true);

            test.queueKeys('T', '\r');
            expect(await mods!.offer('town.enter', finder)).toBe(true);
            expect(store.readBeacons('test.beacon')).toEqual([]);
            expect(lines(player!)).toEqual(['Empty:|']);
        });

        test('a stored beacon note stays literal and is never treated as markup in an @any line', async () => {
            installSource('test.beacon', [
                '@verreq 500', '@#INSTALL', '@eventname "Beacon Literal"', '@authid test.beacon',
                '@version 1.0.0', '@stateversion 1',
                '@target FOREST.EVENT send DO',
                '  @beacon "Literal {{name}"',
                '@end',
                '@target TOWN.ENTER find RECEIVE PARCEL LIMIT 5',
                '@#PARCEL',
                '@any "Parcel says: {note}" | "Empty parcel."',
                '@menu DEFAULT L',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n'));
            const test = start('ansi');
            const { mods, player, storage } = test.context;
            const finder = secondPlayer(storage as SqliteStorage, 'Finder', 'finder');
            const store = new ModStore((storage as SqliteStorage).db);
            const host = mods as unknown as { draw: (max: number) => number };
            host.draw = jest.fn(() => 0);

            expect(await mods!.observe('forest.event', player!)).toBe(true);
            expect(store.readBeacons('test.beacon')[0].note).toBe('Literal {name}');
            test.queueKeys('L');
            expect(await mods!.offer('town.enter', finder)).toBe(true);
            expect(test.outputContains('Parcel says: Literal {name}')).toBe(true);
            expect(test.outputContains('Literal TestHero')).toBe(false);

            store.transact(0, player!.real_name, (_actor, _day, context) => {
                context.setBeacon('test.beacon', {
                    senderSlot: 0, senderAccount: player!.real_name, senderName: 'TestHero',
                    note: '`4DANGER {{name}}', day: 4,
                });
                return true;
            });
            test.clearOutput();
            test.queueKeys('L');
            expect(await mods!.offer('town.enter', finder)).toBe(true);
            expect(test.outputContains('Parcel says: 4DANGER {{name}}')).toBe(true);
            expect(test.outputContains('Parcel says: DANGER')).toBe(false);
            expect(test.outputContains('4DANGER TestHero')).toBe(false);
        });

        test('mods off creates no beacon table or prompt', async () => {
            installSource('test.beacon', beaconSource());
            const test = start('ansi', true);
            expect(test.context.mods).toBeUndefined();
            test.queueKeys('Q', 'Y');
            await test.runUntilExit(() => test.context.town.run());

            expect(test.outputContains('A parcel from')).toBe(false);
            const storage = test.context.storage as SqliteStorage;
            expect(storage.db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'mod_beacons'").get())
                .toBeUndefined();
        });
    });
});
