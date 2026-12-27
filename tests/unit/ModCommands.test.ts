import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runModCommand } from '@lordts/core/mods/ModCommands';
import { readModConfig, writeModConfig } from '@lordts/core/mods/Registry';

describe('lordctl mods enable and disable', () => {
    let realm: string;
    let dataDir: string;
    let runtime: string;
    let allowlist: string;

    beforeEach(() => {
        realm = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-mod-commands-'));
        dataDir = path.join(realm, 'data');
        runtime = path.join(realm, 'runtime');
        allowlist = path.join(dataDir, 'mods.json');
        fs.mkdirSync(dataDir);
        fs.writeFileSync(path.join(dataDir, 'settings.json'), '{}');
        jest.replaceProperty(process, 'env', { ...process.env, LORD_RUNTIME_DIR: runtime });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(realm, { recursive: true, force: true });
    });

    function install(id: string, source: 'bundled' | 'local' = 'bundled', version = '1.0.0',
        options: { install?: string[] } = {}): string {
        const packages = source === 'bundled' ? path.join(realm, 'mods') : path.join(runtime, 'mods', 'packages');
        const dir = path.join(packages, id, version);
        fs.mkdirSync(dir, { recursive: true });
        const sourceText = [
            '@verreq 500', '@#INSTALL', '@eventname "Shrine"', '@authid ' + id,
            '@version ' + version, '@stateversion 1',
            ...(options.install ?? []),
            '@#SHRINE',
            '@display',
            'A wayside shrine.',
            '@enddisplay',
            '@menu DEFAULT Q',
            '  @option Q "Leave" EXIT',
            '@endmenu',
        ].join('\n');
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, sourceText);
        return path.relative(realm, file);
    }

    function installSource(id: string, source: string, version = '1.0.0'): string {
        const dir = path.join(realm, 'mods', id, version);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, id + '.ldy2');
        fs.writeFileSync(file, source);
        return path.relative(realm, file);
    }

    function command(...args: string[]): string {
        return runModCommand(realm, args).join('\n');
    }

    function expectLocatedWarning(output: string, fragment: string): void {
        const lines = output.split('\n').filter(line => line.startsWith('Warning: '));
        expect(lines.some(line => /^Warning: .+\.ldy2:\d+:\d+: /.test(line) && line.includes(fragment)))
            .toBe(true);
    }

    test('previews the path selection and requires confirmation', () => {
        const shrine = install('test.shrine');

        expect(command('enable', shrine)).toContain('Would enable test.shrine@1.0.0 from ' + path.resolve(realm, shrine));
        expect(command('enable', shrine)).toContain('Grants: scene');
        expect(fs.existsSync(runtime)).toBe(false);

        expect(command('enable', shrine, '--yes')).toContain('Restart the game server');
        expect(readModConfig(dataDir).mods).toEqual([{ path: shrine }]);
        expect(command('check')).toContain('Validated 1 configured release(s).');
        expect(command('enable', shrine, '--yes')).toContain('already configured');
    });

    test('reads the allowlist from the project data folder', () => {
        const shrine = install('test.data-allowlist');
        fs.mkdirSync(runtime, { recursive: true });
        fs.writeFileSync(path.join(runtime, 'mods.json'), JSON.stringify({
            format: 1, mods: [{ path: 'mods/absent/1.0.0/absent.ldy2' }],
        }));
        fs.writeFileSync(allowlist, JSON.stringify({ format: 1, mods: [{ path: shrine }] }));

        const output = command('list');
        expect(output).toContain('Allowlist ' + allowlist);
        expect(output).toContain('test.data-allowlist@1.0.0');
        expect(readModConfig(dataDir).mods).toEqual([{ path: shrine }]);
    });

    test('selects the exact ldy2 path and rejects duplicate mod IDs', () => {
        const bundled = install('test.shrine');
        const local = install('test.shrine', 'local', '2.0.0');

        command('enable', local, '--yes');
        expect(readModConfig(dataDir).mods).toEqual([{ path: local }]);
        expect(command('enable', local, '--yes')).toContain('already configured');
        expect(() => command('enable', bundled, '--yes')).toThrow(/Selected more than once/);
    });

    test('disables even a missing path while preserving others, realm policy, and saves', () => {
        const keepPath = install('test.keep', 'bundled', '1.0.0', { install: ['@setting luck INTEGER 1 MIN 0 MAX 10'] });
        const missingPath = 'runtime/mods/packages/test.missing/1.0.0/test.missing.ldy2';
        const keep = { path: keepPath, settings: { luck: 2 } };
        const previous = { format: 1, policy: { maxAutomaticOffersPerDay: 4 }, mods: [
            { path: missingPath }, keep,
        ] };
        fs.writeFileSync(allowlist, JSON.stringify(previous));
        fs.mkdirSync(runtime, { recursive: true });
        const saves = path.join(runtime, 'lord.db');
        fs.writeFileSync(saves, 'fixture save data');

        expect(command('disable', missingPath)).toContain('Would disable');
        expect(readModConfig(dataDir)).toEqual(previous);
        expect(command('disable', missingPath, '--yes')).toContain('Player mod data was retained');
        expect(command('disable', missingPath, '--yes')).toContain('already disabled');
        expect(readModConfig(dataDir)).toEqual({ ...previous, mods: [keep] });
        expect(fs.readFileSync(saves, 'utf8')).toBe('fixture save data');
        expect(fs.readdirSync(runtime).sort()).toEqual(['lord.db']);
        expect(fs.readdirSync(dataDir).sort()).toEqual(['mods.json', 'settings.json']);
    });

    test('validates the entire candidate registry before writing', () => {
        const options = {
            install: ['@target TOWN.MENU visit J "Visit" SCENE SHRINE MODES ansi'],
        };
        const first = install('test.first', 'bundled', '1.0.0', options);
        const second = install('test.second', 'bundled', '1.0.0', options);
        command('enable', first, '--yes');
        const saved = fs.readFileSync(allowlist, 'utf8');

        expect(() => command('enable', second, '--yes')).toThrow('conflicts with');
        expect(fs.readFileSync(allowlist, 'utf8')).toBe(saved);
    });

    test('an edit cannot overwrite a newer allowlist', () => {
        const previous = readModConfig(dataDir);
        const newer = { ...previous, policy: { maxAutomaticOffersPerDay: 4 } };
        writeModConfig(dataDir, previous, newer);
        expect(() => writeModConfig(dataDir, previous, { ...previous, policy: { maxAutomaticOffersPerDay: 3 } }))
            .toThrow('allowlist changed');
        expect(readModConfig(dataDir)).toEqual(newer);
        expect(fs.readdirSync(dataDir).sort()).toEqual(['mods.json', 'settings.json']);
        expect(fs.existsSync(runtime)).toBe(false);
    });

    test('removes a stale lock older than sixty seconds and retries the edit once', () => {
        const shrine = install('test.stale');
        const lock = path.join(dataDir, '.mods.lock');
        fs.writeFileSync(lock, '');
        const old = new Date(Date.now() - 120_000);
        fs.utimesSync(lock, old, old);

        expect(command('enable', shrine, '--yes')).toContain('Enabled test.stale@1.0.0');
        expect(readModConfig(dataDir).mods).toEqual([{ path: shrine }]);
        expect(fs.existsSync(lock)).toBe(false);
    });

    test('rejects a fresh lock with a hint naming the lock path', () => {
        const shrine = install('test.locked');
        const lock = path.join(dataDir, '.mods.lock');
        fs.writeFileSync(lock, '');

        let caught: unknown;
        try {
            command('enable', shrine, '--yes');
        } catch (error) {
            caught = error;
        }
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toContain('EEXIST');
        expect((caught as Error).message).toContain(lock);
        expect(fs.existsSync(lock)).toBe(true);
        expect(fs.existsSync(allowlist)).toBe(false);
    });

    test('explains commands for every menu and rejects an unknown menu', () => {
        const menus = [
            ['forest.menu', 'go-forest', 'E', 'Visit forest.menu', 'SCENE ROOM MODES ansi,rip,ui', 'ansi, rip, ui'],
            ['town.menu', 'go-town', 'J', 'Visit town.menu',
                'DESTINATION ROOM MODES ansi,ui AT 10 20 30 40 WHEN &day >= 1', 'ansi, ui'],
            ['inn.menu', 'go-inn', 'A', 'Visit inn.menu', 'SCENE ROOM MODES ansi,ui', 'ansi, ui'],
            ['darkcloak.menu', 'go-darkcloak', 'A', 'Visit darkcloak.menu',
                'SCENE ROOM MODES ansi,ui', 'ansi, ui'],
            ['bank.menu', 'go-bank', 'A', 'Visit bank.menu', 'SCENE ROOM MODES ansi,ui', 'ansi, ui'],
            ['healers.menu', 'go-healers', 'A', 'Visit healers.menu', 'SCENE ROOM MODES ansi,ui', 'ansi, ui'],
            ['training.menu', 'go-training', 'B', 'Visit training.menu', 'SCENE ROOM MODES ansi,ui', 'ansi, ui'],
            ['weapons.menu', 'go-weapons', 'A', 'Visit weapons.menu', 'SCENE ROOM MODES ansi,ui', 'ansi, ui'],
            ['armour.menu', 'go-armour', 'A', 'Visit armour.menu', 'SCENE ROOM MODES ansi,ui', 'ansi, ui'],
            ['other.menu', 'go-other', 'A', 'Visit other.menu', 'SCENE ROOM MODES ansi,ui', 'ansi, ui'],
        ] as const;
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Menus"', '@authid test.menus',
            '@version 1.0.0', '@stateversion 1',
            ...menus.map(([menu, id, key, label, commandLine]) =>
                '@target ' + menu.toUpperCase() + ' ' + id + ' ' + key + ' "' + label + '" ' + commandLine),
            '@#ROOM',
            '@display',
            'A menu room.',
            '@enddisplay',
            '@menu DEFAULT Q',
            '  @option Q "Leave" EXIT',
            '@endmenu',
        ].join('\n');
        const entry = installSource('test.menus', source);
        command('enable', entry, '--yes');

        for (const [menu, id, key, label, , modes] of menus) {
            const mode = menu === 'forest.menu' ? 'rip' : 'ansi';
            const output = command('explain', '--menu', menu, '--mode', mode);
            expect(output).toContain('Menu command preview for ' + menu + ' in ' + mode);
            expect(output).toContain('RIP commands are only accepted on forest.menu');
            expect(output).toContain('Mod test.menus:');
            expect(output).toContain('test.menus/' + id + ' -> key ' + key);
            expect(output).toContain('label "' + label + '"');
            expect(output).toContain('modes ' + modes);
            const extras = menu === 'town.menu'
                ? ['landmark 10,20,30,40', 'when {"day":{"min":1}}', 'destination']
                : menu === 'forest.menu' ? ['not a destination', 'no WHEN condition'] : [];
            for (const fragment of extras) expect(output).toContain(fragment);
        }

        const filtered = command('explain', '--menu', 'town.menu', '--mode', 'rip');
        expect(filtered).toContain('No commands on town.menu in rip.');
        expect(filtered).not.toContain('test.menus/go-town');
        expect(() => command('explain', '--menu', 'master.menu'))
            .toThrow(/Unknown menu master\.menu\. Valid menus: forest\.menu, town\.menu/);
    });

    test('reports orphan scenes and prints warnings from check, check --file and list', () => {
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Orphan"', '@authid test.orphan',
            '@version 1.0.0', '@stateversion 1',
            '@target TOWN.ENTER enter OFFER ROOM',
            '@#ROOM',
            '@display',
            'A reachable room.',
            '@enddisplay',
            '@menu DEFAULT Q',
            '  @option Q "Leave" EXIT',
            '@endmenu',
            '@#LOST',
            '@display',
            'No one reaches this room.',
            '@enddisplay',
            '@menu DEFAULT Q',
            '  @option Q "Leave" EXIT',
            '@endmenu',
        ].join('\n');
        const entry = installSource('test.orphan', source);
        const fileOutput = command('check', '--file', path.resolve(realm, entry));
        expectLocatedWarning(fileOutput, 'Orphan scene lost:');
        expect(fileOutput).toContain('Validated Lady 2.0 source test.orphan@1.0.0.');
        expect(fileOutput).toContain('Grants: scene');

        command('enable', entry, '--yes');
        const checkOutput = command('check');
        expect(checkOutput).toContain('Validated 1 configured release(s).');
        expectLocatedWarning(checkOutput, 'Orphan scene lost:');
        const listOutput = command('list');
        expect(listOutput).toContain('test.orphan@1.0.0');
        expectLocatedWarning(listOutput, 'Orphan scene lost:');
    });

    test('warns about choices and commands that test stamps no effect sets', () => {
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Hidden"', '@authid test.hidden',
            '@version 1.0.0', '@stateversion 1',
            '@stamps present missing',
            '@target TOWN.ENTER enter OFFER ROOM',
            '@target TOWN.MENU go J "Go" SCENE ROOM MODES ansi,ui WHEN &stamp.missing',
            '@#ROOM',
            '@display',
            'A room.',
            '@enddisplay',
            '@menu DEFAULT Q',
            '  @option H "Hidden" DO WHEN &stamp.missing',
            '    @stamp present',
            '    @result "Shown."',
            '  @end',
            '  @option Q "Leave" EXIT',
            '@endmenu',
        ].join('\n');
        const entry = installSource('test.hidden', source);
        const output = command('check', '--file', path.resolve(realm, entry));
        expect(output).toContain('Warning: ');
        expectLocatedWarning(output, 'Choice H in scene room tests stamp missing');
        expectLocatedWarning(output, 'Menu command go tests stamp missing');
    });

    test('warns about unguarded repeatable rewards and allows a read guard', () => {
        const source = (id: string, guarded: boolean): string => [
            '@verreq 500', '@#INSTALL', '@eventname "Repeat"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            '@stamps claimed',
            ...(guarded ? ['@stats "Claimed." WHEN &stamp.claimed'] : []),
            '@target TOWN.MENU loot J "Loot the room" SCENE ROOM MODES ansi,ui',
            '@#ROOM',
            '@display',
            'A room.',
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option G "Grab gold" DO',
            '    @givegold 5',
            ...(guarded ? ['    @stamp claimed'] : []),
            '    @result "You take the gold."',
            '  @end',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n');
        const unguarded = installSource('test.repeat', source('test.repeat', false));
        const unguardedOutput = command('check', '--file', path.resolve(realm, unguarded));
        expectLocatedWarning(unguardedOutput, 'Menu command loot has no WHEN');
        expect(unguardedOutput).toContain('choice G gives 5 gold');

        const guarded = installSource('test.repeat-guarded', source('test.repeat-guarded', true));
        const guardedOutput = command('check', '--file', path.resolve(realm, guarded));
        expect(guardedOutput).not.toContain('Warning:');
    });

    test('warns when an item take ending is unreachable in one display mode', () => {
        const source = (menu: string, key: string, modes: string): string => [
            '@verreq 500', '@#INSTALL', '@eventname "Single"', '@authid test.single',
            '@version 1.0.0', '@stateversion 1',
            '@item book "Ledger" STACK 1',
            '@target ' + menu + ' read ' + key + ' "Read the ledger" SCENE DESK MODES ' + modes,
            '@#DESK',
            '@display',
            'The desk.',
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option T "Take the ledger" DO',
            '    @takeitem book 1',
            '    @result "Taken."',
            '  @end',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n');
        const single = installSource('test.single', source('TOWN.MENU', 'J', 'ansi,ui'));
        const output = command('check', '--file', path.resolve(realm, single));
        expectLocatedWarning(output, 'Item book has no take ending reachable in rip mode');
        expect(output).toContain('reached only in ansi, ui modes');

        const covered = installSource('test.single-covered', source('FOREST.MENU', 'E', 'ansi,rip,ui'));
        expect(command('check', '--file', path.resolve(realm, covered))).not.toContain('Warning:');
    });

    test('does not warn on the bundled mod or the gaol test fixture', () => {
        const project = path.resolve(__dirname, '../..');
        for (const relativePath of [
            'mods/town.silver-hart/1.0.0/town.silver-hart.ldy2',
            'tests/fixtures/gaol.ldy2',
        ]) {
            const output = command('check', '--file', path.join(project, relativePath));
            expect(output).not.toContain('Warning:');
            expect(output).toContain('Validated Lady 2.0 source');
        }
    });
});
