import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { compileLady } from '@lordts/core/lady/v2/Compile';
import { runModCommand } from '@lordts/core/mods/ModCommands';
import { loadRegistry } from '@lordts/core/mods/Registry';

const project = path.resolve(__dirname, '../..');
// Test-owned LDY2 fixtures under tests/fixtures. They are not shipped packages.
const fixtures = path.resolve(__dirname, '../fixtures');
const fixture = (name: string) => fs.readFileSync(path.join(fixtures, name + '.ldy2'), 'utf8');
const gaol = fixture('gaol');
const arrow = fixture('last-arrow');
const wolfHunt = fixture('wolf-hunt');
const bridgeFund = fixture('bridge-fund');
const minimal = [
    '@verreq 500', '@#INSTALL', '@authid test.one', '@version 1.0.0', '@stateversion 1',
    '@eventname "One"', '@#ROOM', '@display', '  ; literal', '@enddisplay',
    '@menu DEFAULT Q', '  @option Q "Quit" EXIT', '@endmenu',
].join('\n');
const compile = (input: string | Buffer) => compileLady('story.ldy2', input);

describe('Lady 2.0 compiler', () => {
    test('the entire gaol compiles to an immutable playable definition', () => {
        const actual = compile(gaol);
        expect(actual).toMatchObject({
            id: 'town.gallows', version: '1.0.0', stateVersion: 1, title: 'The Double Hanging',
            grants: ['scene', 'menu', 'state.self', 'items.self', 'combat'],
        });
        expect(actual.commands?.[0]).toMatchObject({
            id: 'gaol', on: 'town.menu', key: 'E', scene: 'yard', modes: ['ansi', 'ui'], destination: true,
        });
        expect(actual.enemies?.grist).toMatchObject({
            name: 'Grist the Turnkey',
            hp: { stat: 'level', multiplier: 8, offset: 24 },
            str: { stat: 'level', multiplier: 3, offset: 9 },
        });
        expect(Object.keys(actual.scenes ?? {})).toHaveLength(10);
        expect(Object.isFrozen(actual.scenes?.yard.choices)).toBe(true);
    });

    test('the gaol test fixture matches its editable copy', () => {
        expect(fixture('gaol-editable')).toBe(gaol);
    });

    test('reads UTF-8 BOM, CRLF, comments, escapes, case and literal display content', () => {
        const source = minimal.replace('@#ROOM', '; note\n@#Room').replace('@display', '@DiSpLaY')
            .replace('  ; literal', '  ; literal\n@saveplayer').replace('"Quit"', '"Say \\"hi\\" \\\\ quit"');
        const scene = compile(Buffer.from('\uFEFF' + source.replaceAll('\n', '\r\n'))).scenes!.room;
        expect(scene.text).toEqual(['  ; literal', '@saveplayer']);
        expect(scene.choices).toEqual([{ key: 'Q', label: 'Say "hi" \\ quit', end: true }]);
    });

    test('combines typed guards and ordered state changes with art and settings', () => {
        const source = arrow.replace('@stamps spared', [
            '@stamps spared', '@state found BOOLEAN FALSE', '@state honor INTEGER 0 MIN 0 MAX 3',
            '@stats "Safe" WHEN &player.level >= 3 AND NOT &player.married = TRUE OR &quest.found <> FALSE',
        ].join('\n')).replace('@stamp spared', '@set &quest.found TO TRUE\n    @increment &quest.honor BY 1\n    @stamp spared')
            .replace('@display', '@art "art/oak.webp" ALT "Oak"\n@ansi "art/oak.ans"\n@rip "art/oak.rip"\n@divider\n@display');
        const result = compile(source);
        expect(result.stats?.[0].when).toEqual({ any: [
            { all: [{ player: 'level', min: 3 }, { not: { player: 'married', eq: true } }] },
            { not: { field: 'found', eq: false } },
        ] });
        expect(result.hooks?.[0]).toMatchObject({ chancePercent: { setting: 'arrowChance' }, limit: { perCharacterDay: 1 } });
        expect(result.scenes?.arrow.artwork).toEqual({ file: 'art/oak.webp', alt: 'Oak', ansi: 'art/oak.ans', rip: 'art/oak.rip' });
        expect(result.scenes?.arrow.choices[0]).toMatchObject({ effects: [
            { set: 'found', value: true }, { increment: 'honor', by: 1 }, { stamp: 'spared' },
        ] });
    });

    test('compiles the wolf hunt fixture with an observe counter and turn-in offer', () => {
        const actual = compile(wolfHunt);
        expect(actual.hooks).toEqual([
            {
                id: 'count-wins', on: 'forest.victory', kind: 'observe',
                when: { not: { stamp: 'done' } },
                effects: [{ increment: 'wins', by: 1 }],
            },
            {
                id: 'turn-in', on: 'forest.victory', kind: 'offer', offer: 'turn-in',
                when: { all: [{ field: 'wins', gte: 3 }, { not: { stamp: 'done' } }] },
            },
        ]);
        expect(actual.stats?.[0]).toEqual({
            text: 'The wolf hunt has begun.',
            when: { field: 'wins', gte: 1 },
        });
        expect(actual.scenes?.['turn-in'].text).toContainEqual({
            any: ["He says {his} path is clear.", "The elder nods toward {name}.", "A pelt is laid at {name}'s feet."],
        });
        expect(actual.scenes?.['turn-in'].choices[0]).toMatchObject({
            key: 'C',
            ask: {
                question: 'What beast did you hunt, {name}?',
                match: ['wolf', 'wolves'],
                fail: 'The elder shakes his head. That is not what fell in the forest.',
            },
            effects: [{ stamp: 'done' }],
            result: '{name} receives {his} reward from the village elder.',
        });
    });

    test('compiles the bridge fund fixture with a world counter, first claim and news line', () => {
        const actual = compile(bridgeFund);
        expect(actual.grants).toEqual(['scene', 'menu', 'state.self', 'world']);
        expect(actual.world?.fund).toEqual({ type: 'integer', default: 0, min: 0, max: 3 });
        expect(actual.stamps).toEqual(['patron']);
        expect(actual.news).toEqual([{
            text: 'The bridge fund is full on day {day}. First patron: {holder:patron}.',
            when: { world: 'fund', gte: 3 },
        }]);
        expect(actual.stats?.[0]).toEqual({
            text: 'The bridge fund is taking shape.',
            when: { world: 'fund', gte: 1 },
        });
        expect(actual.stats?.[1]).toEqual({
            text: 'The bridge has its first patron.',
            when: { claimed: 'patron' },
        });
        expect(actual.commands?.[0]).toMatchObject({
            id: 'bridge', on: 'town.menu', key: 'J', scene: 'bridge', destination: true,
        });
        expect(actual.scenes?.bridge.choices[0]).toMatchObject({
            key: 'C',
            when: { world: 'fund', lt: 3 },
            effects: [{ world: 'fund', by: 1 }, { claim: 'patron' }],
        });
    });

    test('validates substitution tokens with source locations and keeps doubled braces literal', () => {
        expect(() => compile(minimal.replace('  ; literal', '  Hello {nome}')))
            .toThrow(/story\.ldy2:9:1: Unknown substitution token \{nome\}/);
        expect(() => compile(minimal.replace('  ; literal', '  Hello {name')))
            .toThrow(/story\.ldy2:9:1: Unclosed brace/);
        expect(() => compile(minimal.replace('"Quit"', '"Quit {nome}"')))
            .toThrow(/story\.ldy2:12:3: Unknown substitution token \{nome\}/);
        expect(compile(minimal.replace('  ; literal', '  Hello {{name}}')).scenes?.room.text[0])
            .toBe('  Hello {{name}}');
    });

    test('compiles fixed and player-scaled enemy stats', () => {
        const scaled = compile(gaol
            .replace('@hp 8 * &player.level + 24', '@hp 2.5 * &player.hp_max + 10')
            .replace('@strength 3 * &player.level + 9', '@strength &player.str * 0.75 - 4'));
        expect(scaled.enemies?.grist).toMatchObject({
            hp: { stat: 'hp_max', multiplier: 2.5, offset: 10 },
            str: { stat: 'str', multiplier: 0.75, offset: -4 },
        });
        expect(compile(gaol.replace('@hp 8 * &player.level + 24', '@hp 32')).enemies?.grist.hp).toBe(32);
    });

    test('derives grants from usage and rejects @requires', () => {
        expect(compile(gaol).grants).toEqual(['scene', 'menu', 'state.self', 'items.self', 'combat']);
        expect(compile(minimal).grants).toEqual(['scene']);
        expect(() => compile(minimal.replace('@#ROOM', '@requires scene\n@#ROOM')))
            .toThrow('story.ldy2:7:1: Grants are derived automatically; remove @requires');
    });

    test('points to the action or link responsible for a missing reference', () => {
        const line = gaol.split('\n').findIndex(text => text.includes('@battle grist')) + 1;
        expect(() => compile(gaol.replace('@battle grist', '@battle absent')))
            .toThrow('story.ldy2:' + line + ':5: Unknown enemy absent');
        expect(() => compile(minimal.replace('  @option Q', '  @option A "Forward" NEXT MISSING\n  @option Q')))
            .toThrow('story.ldy2:12:3: Unknown scene missing');
    });

    test.each([
        ['', /story.ldy2:1:1: Expected @verreq/],
        [Buffer.from([0xff]), /Invalid UTF-8/],
        ['a'.repeat(262145), /256 KiB/],
        [minimal.replace('500', '407'), /:1:9: Expected 500/],
        [minimal.replace('literal', '\x1b'), /Invalid control/],
        [minimal.replace('@enddisplay', ''), /Missing @enddisplay/],
        [minimal.replace('@display', '@enddisplay'), /Unexpected @enddisplay/],
        [minimal.replace('  ; literal', '\x60c'), /Unsupported LORD/],
        [minimal.replace('Quit"', 'Quit'), /:12:13: Invalid quoted/],
        [minimal.replace('@menu', '@saveplayer\n@menu'), /:11:1: .*@saveplayer/],
        [minimal.replace('DEFAULT Q', 'DEFAULT Z'), /:11:1: Default must end/],
        [minimal + '\n@#room', /Duplicate .*room/],
        [minimal.replace('@version 1.0.0', '@version 1.0.0\n@version 1.0.0'), /Duplicate .*version/],
        [arrow.replace('NOT &stamp.spared', 'NOT '.repeat(30) + '&stamp.spared'), /nesting/],
        [arrow.replace('NOT &stamp.spared', '&player.password = 1'), /Unknown player stat/],
        [arrow.replace('NOT &stamp.spared', '&stamp.unknown'), /Unknown stamp/],
        [arrow.replace('CHANCE &config.arrowChance', 'CHANCE 101'), /chancePercent/],
        [arrow.replace('@stamp spared', '@set &player.gold TO 100'), /Only &quest/],
        [gaol.replace('@battle grist', '@battle missing'), /Unknown enemy missing/],
        [gaol.replace('@hp 8 * &player.level + 24', '@hp &player.luck * 2'), /Unknown player stat luck/],
        [gaol.replace('@hp 8 * &player.level + 24', '@hp 2 * 3'), /Expected &player\.<stat>/],
        [gaol.replace('@hp 8 * &player.level + 24', '@hp 2000 * &player.level'), /\/enemies\/grist\/hp/],
        [gaol.replace('@hp 8 * &player.level + 24', '@hp 32.5'), /\/enemies\/grist\/hp/],
        [gaol.replace('@strength 3 * &player.level + 9', '@strength 2 * &player.level + 40000'), /\/enemies\/grist\/str/],
        [gaol.replace('NEXT NELL', 'NEXT YARD'), /Scene cycle/],
        [gaol.replace('@result', '@battle grist\n@result'), /Expected an effect/],
        [gaol.replace('DEFAULT Q', 'DEFAULT W'), /Default must end/],
    ] as const)('rejects malformed or unsupported source %#', (input, issue) => {
        expect(() => compile(input)).toThrow(issue);
    });
});

describe('Lady 2.0 releases', () => {
    let root: string;
    let dir: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'lady-release-'));
        dir = path.join(root, 'mods/packages/forest.last-arrow/1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        fs.mkdirSync(path.join(root, 'data'));
        fs.writeFileSync(path.join(root, 'data', 'settings.json'), '{}');
        jest.replaceProperty(process, 'env', { ...process.env, LORD_RUNTIME_DIR: root });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('checks standalone source and assets without an installed registry', () => {
        const file = path.join(root, 'test.ldy2');
        fs.writeFileSync(file, arrow.replace('@display', '@ansi "art/oak.ans"\n@display'));
        expect(runModCommand(root, ['check', '--file', file])).toEqual([
            expect.stringContaining('oak.ans'), 'Validated Lady 2.0 source forest.last-arrow@1.0.0.',
            'Grants: scene, state.self',
        ]);
        expect(fs.readdirSync(path.join(root, 'mods'))).toEqual(['packages']);
    });

    test('checks the wolf hunt fixture standalone source', () => {
        const file = path.join(root, 'wolf-hunt.ldy2');
        fs.writeFileSync(file, wolfHunt);
        expect(runModCommand(root, ['check', '--file', file])).toEqual([
            'Validated Lady 2.0 source forest.wolf-hunt@1.0.0.',
            'Grants: scene, state.self',
        ]);
    });

    test('supports normal enable, check, list, explain and disable', () => {
        const entry = path.join(dir, 'forest.last-arrow.ldy2');
        fs.writeFileSync(entry, arrow);
        const run = (...args: string[]) => runModCommand(root, args).join('\n');
        expect(run('enable', entry)).toContain('Grants: scene, state.self');
        run('enable', entry, '--yes');
        run('enable', path.join(project, 'mods/town.silver-hart/1.0.0/town.silver-hart.ldy2'), '--yes');
        expect(run('list')).toContain('forest.last-arrow@1.0.0');
        expect(run('check')).toContain('Validated 2');
        expect(run('explain', 'forest.victory')).toContain('forest.last-arrow/rescue -> scene arrow, 12.5%');
        run('disable', entry, '--yes');
        expect(run('check')).toContain('Validated 1');
    });

    test('loads runtime path selections and rejects missing, wrong, duplicate or linked files', () => {
        const file = path.join(dir, 'custom-entry.ldy2');
        const load = (entryPath = file) => loadRegistry(root, { format: 1, mods: [{ path: entryPath }] });
        expect(() => load()).toThrow(/File not found/);
        fs.writeFileSync(file + '.txt', arrow);
        expect(() => load(file + '.txt')).toThrow(/Expected a \.ldy2 file/);
        fs.writeFileSync(file, arrow.replace('500', '600'));
        expect(() => load()).toThrow(/Expected 500/);
        fs.writeFileSync(file, arrow);
        expect(load().mods[0]).toMatchObject({ id: 'forest.last-arrow', path: file });
        fs.writeFileSync(file, minimal);
        expect(load().mods[0].id).toBe('test.one');
        fs.writeFileSync(file, arrow);
        const duplicate = path.join(dir, 'other.ldy2');
        fs.writeFileSync(duplicate, arrow);
        expect(() => loadRegistry(root, { format: 1, mods: [{ path: file }, { path: duplicate }] }))
            .toThrow(/Selected more than once/);
        fs.renameSync(file, file + '.bak');
        fs.symlinkSync(file + '.bak', file);
        expect(() => load()).toThrow(/regular/);
    });
});
