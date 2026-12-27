import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Player_Def } from '@lordts/storage/RecordDefs';
import type { LoadedPlayerRecord } from '@lordts/core/types';
import { SqliteStorage } from '@lordts/storage/SqliteStorage';
import { ModStore } from '@lordts/storage/ModStore';
import { TestHarness } from '../harness';

const PROJECT = path.resolve(__dirname, '../..');
const EXAMPLE = path.resolve(PROJECT, 'data/mods.example.json');
const KNIGHT_SCENE = 'A wounded ranger slumps against an oak';
const GATE_SCENE = 'A hooded warden checks your seal.';

function queueCommand(harness: TestHarness, command: string): void {
    harness.session.queueString(command);
    harness.queueKeys('\r');
}

describe('God mode mod events', () => {
    let realm: string;
    let data: string;
    let runtime: string;
    let harness: TestHarness | undefined;

    beforeEach(() => {
        realm = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-godmods-'));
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

    function startGodMode(): TestHarness {
        const test = TestHarness.create({ godMode: true, projectRoot: realm });
        harness = test;
        const saved = test.context.storage.create('players', Player_Def).new!() as LoadedPlayerRecord;
        for (const { prop } of Player_Def) {
            const source = test.player as unknown as Record<string, unknown>;
            (saved as unknown as Record<string, unknown>)[prop] = source[prop];
        }
        saved.put();
        test.context.player!.player = saved;
        const state = test.context.storage.getState();
        state.days = 4;
        state.put();
        return test;
    }

    function actorFor(test: TestHarness) {
        const storage = test.context.storage as SqliteStorage;
        return new ModStore(storage.db).transact(0, test.player!.real_name, actor => actor);
    }

    const COMMAND_SCENE = 'A command gate blocks the corridor.';
    const ORIGIN_SCENE = 'A forest traveller waits at the gate.';

    function installCommandMod(): void {
        const id = 'test.commands';
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, [
            '@verreq 500', '@#INSTALL', '@eventname "Command Test"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@state opened BOOLEAN FALSE',
            '@target TOWN.MENU assay J "Open the command gate" SCENE GATE MODES ansi,ui',
            '@target TOWN.MENU uionly B "Open the modern gate" SCENE GATE MODES ui',
            '@target TOWN.MENU locked E "Open the locked gate" SCENE GATE MODES ansi,ui WHEN &player.level >= 99',
            '@#GATE',
            '@display',
            COMMAND_SCENE,
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option C "Open the gate" DO',
            '    @set &quest.opened TO TRUE',
            '    @result "The command gate opens."',
            '  @end',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n'));
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1, mods: [{ path: file }],
        }));
    }

    function installAmbiguousCommands(): void {
        const files = ['test.alpha', 'test.beta'].map((id, index) => {
            const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
            fs.mkdirSync(dir, { recursive: true });
            const file = path.join(dir, id + '.ldy2');
            const key = index === 0 ? 'J' : 'E';
            fs.writeFileSync(file, [
                '@verreq 500', '@#INSTALL', '@eventname "Shared"', '@authid ' + id,
                '@version 1.0.0', '@stateversion 1',
                '@target TOWN.MENU shared ' + key + ' "Shared command" SCENE ROOM MODES ansi,ui',
                '@#ROOM',
                '@display',
                'A shared room.',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n'));
            return { path: file };
        });
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({ format: 1, mods: files }));
    }

    function installOriginMod(): void {
        const id = 'test.origin';
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, [
            '@verreq 500', '@#INSTALL', '@eventname "Origin"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@target TOWN.ENTER gate OFFER GATE FROM FOREST',
            '@#GATE',
            '@display',
            ORIGIN_SCENE,
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n'));
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1, mods: [{ path: file }],
        }));
    }

    function installGate(): void {
        const id = 'test.gate';
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Gate Test"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@state opened BOOLEAN FALSE',
            '@target FOREST.VICTORY gate OFFER GATE CHANCE 0 LIMIT 1 WHEN &player.level >= 99',
            '@#GATE',
            '@display',
            GATE_SCENE,
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option C "Open the gate" DO',
            '    @set &quest.opened TO TRUE',
            '    @result "The gate opens."',
            '  @end',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n');
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, source);
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            mods: [{ path: file }],
        }));
    }

    test('lists configured mod offer hooks', async () => {
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event list mod');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('Mod events:')).toBe(true);
        expect(test.outputContains('town.silver-hart/find-knight')).toBe(true);
        expect(test.outputContains('town.silver-hart/find-knight on forest.victory -> knight (100%, weight 2,'))
            .toBe(true);
        expect(test.outputContains('limit 1/day)')).toBe(true);
        expect(test.outputContains('town.silver-hart/hart-gift')).toBe(true);
    });

    test('rolls normal mod offers for a boundary', async () => {
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event mod forest.victory');
        test.queueKeys('L');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('Rolling normal mod offers for forest.victory.')).toBe(true);
        expect(test.outputContains(KNIGHT_SCENE)).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 1,
            pending: null,
            counts: { 'town.silver-hart/find-knight': 1 },
        });
    });

    test('forces a specific mod event without conditions, chance, limits or offer quota', async () => {
        installGate();
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event mod forest.victory');
        queueCommand(test, 'event mod test.gate/gate');
        test.queueKeys('C', '\r');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('No mod offer was selected.')).toBe(true);
        expect(test.outputContains('Forcing mod event test.gate/gate -> gate.')).toBe(true);
        expect(test.outputContains(GATE_SCENE)).toBe(true);
        expect(test.outputContains('The gate opens.')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 0,
            pending: null,
            counts: {},
            packages: {
                'test.gate': {
                    version: 1,
                    state: { opened: true },
                    items: {},
                    stamps: [],
                },
            },
        });
    });

    function installObserveGate(): void {
        const id = 'test.observe';
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, [
            '@verreq 500', '@#INSTALL', '@eventname "Observe Test"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@state wins INTEGER 0 MIN 0 MAX 9',
            '@stamps marked',
            '@target FOREST.VICTORY count DO LIMIT 1 WHEN &player.level >= 99',
            '  @increment &quest.wins BY 1',
            '  @stamp marked',
            '@end',
        ].join('\n'));
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1,
            policy: { maxAutomaticOffersPerDay: 0, automaticOffers: true },
            mods: [{ path: file }],
        }));
    }

    test('lists and forces an observe binding without conditions, limits or quota', async () => {
        installObserveGate();
        const test = startGodMode();
        new ModStore((test.context.storage as SqliteStorage).db).transact(
            0, test.player!.real_name, actor => {
                actor.counts['test.observe/count'] = 1;
                return true;
            },
        );
        test.queueKeys('/');
        queueCommand(test, 'event list mod');
        queueCommand(test, 'event mod test.observe/count');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('test.observe/count on forest.victory -> observe increment wins by 1, stamp'))
            .toBe(true);
        expect(test.outputContains('marked (limit 1/day)')).toBe(true);
        expect(test.outputContains('Forcing mod observe event test.observe/count -> increment wins by 1, stamp'))
            .toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 0,
            pending: null,
            counts: { 'test.observe/count': 1 },
            packages: {
                'test.observe': {
                    version: 1,
                    state: { wins: 1 },
                    items: {},
                    stamps: ['marked'],
                },
            },
        });
    });

    test('resolves a unique hook id and reports unknown events', async () => {
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event mod hart-gift');
        test.queueKeys('D');
        queueCommand(test, 'event mod missing/hook');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('Forcing mod event town.silver-hart/hart-gift -> pin.')).toBe(true);
        expect(test.outputContains('God mode error: Unknown mod event: missing/hook')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 0,
            pending: null,
            counts: {},
        });
    });

    function installBeaconMod(): void {
        const id = 'test.beacon';
        const dir = path.join(runtime, 'mods', 'packages', id, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, [
            '@verreq 500', '@#INSTALL', '@eventname "Beacon Test"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@target TOWN.ENTER find RECEIVE PARCEL LIMIT 2',
            '@#PARCEL',
            '@display',
            'A parcel from {sender}: {note}',
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n'));
        fs.writeFileSync(path.join(data, 'mods.json'), JSON.stringify({
            format: 1, mods: [{ path: file }],
        }));
    }

    test('lists receive bindings and refuses to force one without another player beacon', async () => {
        installBeaconMod();
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event list mod');
        queueCommand(test, 'event mod test.beacon/find');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('test.beacon/find on town.enter -> receive parcel (weight 1, limit 2/day)'))
            .toBe(true);
        expect(test.session.plainOutput.replace(/\s+/g, ' ')).toContain(
            'God mode error: Cannot force test.beacon/find: '
            + 'no outstanding beacon from another player is available.',
        );
        expect(actorFor(test)).toMatchObject({ offered: 0, pending: null, counts: {} });
    });

    test('lists configured mod menu commands and the listing hint', async () => {
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event list mod');
        queueCommand(test, 'event list mod commands');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('Use event list mod commands to list menu commands.')).toBe(true);
        expect(test.outputContains('Mod menu commands:')).toBe(true);
        expect(test.session.plainOutput.replace(/\s+/g, ' ')).toContain(
            'town.silver-hart/finish-oath on town.menu key J "Wear the Silver Hart pin" (ansi, ui) -> oath',
        );
    });

    test('runs a menu command by id in the right display mode', async () => {
        installCommandMod();
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event mod command assay');
        test.queueKeys('C', '\r');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('Running mod command test.commands/assay on town.menu key J.')).toBe(true);
        expect(test.outputContains(COMMAND_SCENE)).toBe(true);
        expect(test.outputContains('The command gate opens.')).toBe(true);
        expect(actorFor(test)).toMatchObject({
            offered: 0,
            pending: null,
            counts: {},
            packages: {
                'test.commands': {
                    version: 1,
                    state: { opened: true },
                    items: {},
                    stamps: [],
                },
            },
        });
    });

    test('reports unknown and ambiguous command ids', async () => {
        installAmbiguousCommands();
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event mod command missing/command');
        queueCommand(test, 'event mod command shared');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.session.plainOutput.replace(/\s+/g, ' ')).toContain(
            'God mode error: Unknown mod command: missing/command. Use event list mod commands to see configured menu commands.',
        );
        expect(test.session.plainOutput.replace(/\s+/g, ' ')).toContain(
            'God mode error: Multiple mod commands are named shared: test.alpha/shared, test.beta/shared.',
        );
    });

    test('reports commands that are ineligible by display mode or condition', async () => {
        installCommandMod();
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event mod command test.commands/uionly');
        queueCommand(test, 'event mod command test.commands/locked');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.session.plainOutput.replace(/\s+/g, ' ')).toContain(
            'God mode error: Cannot run mod command test.commands/uionly: '
            + 'it is not available in ansi mode (declared modes: ui).',
        );
        expect(test.session.plainOutput.replace(/\s+/g, ' ')).toContain(
            'God mode error: Cannot run mod command test.commands/locked: '
            + 'the command is not eligible for the current player.',
        );
        expect(test.outputContains(COMMAND_SCENE)).toBe(false);
    });

    test('passes an origin filter to an enter hook offer roll', async () => {
        installOriginMod();
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event mod town.enter');
        queueCommand(test, 'event mod town.enter from forest');
        test.queueKeys('L');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('Rolling normal mod offers for town.enter.')).toBe(true);
        expect(test.outputContains('No mod offer was selected.')).toBe(true);
        expect(test.outputContains('Rolling normal mod offers for town.enter from forest.')).toBe(true);
        expect(test.outputContains(ORIGIN_SCENE)).toBe(true);
    });

    test('accepts to as an alias for from in event mod', async () => {
        installOriginMod();
        const test = startGodMode();
        test.queueKeys('/');
        queueCommand(test, 'event mod town.enter to forest');
        test.queueKeys('L');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('Rolling normal mod offers for town.enter from forest.')).toBe(true);
        expect(test.outputContains(ORIGIN_SCENE)).toBe(true);
    });

    test('forces a receive binding when another player left a beacon', async () => {
        installBeaconMod();
        const test = startGodMode();
        const storage = test.context.storage as SqliteStorage;
        const other = storage.create('players', Player_Def).new!() as LoadedPlayerRecord;
        other.name = 'Other';
        other.real_name = 'other';
        other.put();
        new ModStore(storage.db).transact(other.Record, 'other', (_actor, _day, context) => {
            context.setBeacon('test.beacon', {
                senderSlot: other.Record, senderAccount: 'other', senderName: 'Other',
                note: 'Look here.', day: 4,
            });
            return true;
        });
        test.queueKeys('/');
        queueCommand(test, 'event mod test.beacon/find');
        test.queueKeys('L');
        queueCommand(test, 'exit');
        test.queueKeys('A');

        const ch = await test.context.input.getkey();

        expect(ch).toBe('A');
        expect(test.outputContains('Forcing mod receive event test.beacon/find -> parcel.')).toBe(true);
        expect(test.outputContains('A parcel from Other: Look here.')).toBe(true);
        expect(new ModStore(storage.db).readBeacons('test.beacon')).toHaveLength(1);
    });
});
