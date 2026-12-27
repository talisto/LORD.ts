import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { compileLady } from '@lordts/core/lady/v2/Compile';
import { compileConfig } from '@lordts/core/mods/Validate';
import { runModCommand } from '@lordts/core/mods/ModCommands';
import { loadRegistry, readModConfig, explainHook } from '@lordts/core/mods/Registry';
import {
    SUBSTITUTION_TOKENS, sanitizeName, substitute, substituteSpans, validateSubstitutions,
} from '@lordts/core/mods/Substitute';
import {
    GRANTS, HOOKS, MENU_HOOKS, PLACES, PLAYER_STATS, RIP_PANELS, SCENE_SOUNDS, hookEntry,
} from '@lordts/core/mods/Contract';
import type { ModSelection } from '@lordts/core/mods/Contract';

interface SchemaNode {
    enum?: string[];
    const?: unknown;
    properties?: Record<string, SchemaNode>;
    oneOf?: SchemaNode[];
}

const project = path.resolve(__dirname, '../..');
const bundled = path.join(project, 'mods');
const silverHartFile = path.join(bundled, 'town.silver-hart', '1.0.0', 'town.silver-hart.ldy2');
// The gaol source is a test-owned fixture under tests/fixtures, not a shipped package.
const gaolFile = path.join(project, 'tests/fixtures/gaol.ldy2');
const silverHart = fs.readFileSync(silverHartFile, 'utf8');
const gaol = fs.readFileSync(gaolFile, 'utf8');
const exampleConfig = fs.readFileSync(path.join(project, 'data/mods.example.json'), 'utf8');
const schema = JSON.parse(fs.readFileSync(path.join(project, 'src/core/mods/manifest.schema.json'), 'utf8')) as {
    definitions: Record<string, SchemaNode>;
};

describe('gameplay mod package inspection', () => {
    let realm: string;
    let runtime: string;

    beforeEach(() => {
        realm = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-mods-'));
        runtime = path.join(realm, 'runtime');
    });

    afterEach(() => fs.rmSync(realm, { recursive: true, force: true }));

    function writeRelease(name: string, source: string, version = '1.0.0'): ModSelection {
        const dir = path.join(runtime, 'mods', 'packages', name, version);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, name + '.ldy2');
        fs.writeFileSync(file, source);
        return { path: file };
    }

    function replacedId(source: string, id: string): string {
        return source.replace('@authid town.silver-hart', '@authid ' + id);
    }

    function withCondition(condition: string): string {
        return silverHart.replace('@stats ITEM dispatch',
            '@target TOWN.ENTER gate OFFER KNIGHT WHEN ' + condition + '\n@stats ITEM dispatch');
    }

    function withStats(lines: string[]): string {
        const start = silverHart.indexOf('@stats ITEM dispatch');
        const end = silverHart.indexOf('\n@achievement');
        return silverHart.slice(0, start) + lines.join('\n') + silverHart.slice(end);
    }

    function itemSource(itemLine: string, choices: string[] = []): string {
        return [
            '@verreq 500', '@#INSTALL', '@eventname "Item Test"', '@authid test.item',
            '@version 1.0.0', '@stateversion 1',
            itemLine,
            '@#SHRINE',
            '@display',
            'A token waits here.',
            '@enddisplay',
            '@menu DEFAULT L',
            ...choices,
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n');
    }

    function commandPackage(id: string, command: string): string {
        return [
            '@verreq 500', '@#INSTALL', '@eventname "Menu Test"', '@authid ' + id,
            '@version 1.0.0', '@stateversion 1',
            command,
            '@#KNIGHT',
            '@display',
            'A wayside shrine.',
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n');
    }

    test('validates the published sample with the configured chance and RIP fallback', () => {
        const manifest = compileLady(silverHartFile, silverHart);
        expect(Object.isFrozen(manifest.hooks)).toBe(true);
        const config = compileConfig('mods.json', exampleConfig);
        const registry = loadRegistry(project, config);
        expect(registry.mods.map(mod => mod.settings))
            .toEqual([{ discoveryChancePercent: 25, wellVigil: true }]);

        fs.mkdirSync(path.join(realm, 'data'));
        fs.writeFileSync(path.join(realm, 'data', 'settings.json'), '{}');
        fs.cpSync(bundled, path.join(realm, 'mods'), { recursive: true });
        fs.writeFileSync(path.join(realm, 'data', 'mods.json'), exampleConfig);
        expect(runModCommand(realm, ['explain', 'forest.victory', '--mode', 'rip']).join('\n'))
            .toContain('town.silver-hart/find-knight -> scene knight, 25%, weight 2, W1');
        expect(fs.readdirSync(path.join(realm, 'data')).sort()).toEqual(['mods.json', 'settings.json']);
        expect(fs.existsSync(runtime)).toBe(false);
    });

    test('handles missing package artwork without disabling its scenes', () => {
        const missingArt = replacedId(silverHart, 'sample.missing-art').replace(
            '@art "art/forest.webp" ALT "Sunlight cuts through the trees of the Forest."',
            '@art "art/forest.webp" ALT "Sunlight cuts through the trees of the Forest."\n'
                + '@ansi "art/well.ans"\n@rip "art/forest.rip"',
        );
        const release = writeRelease('sample.missing-art', missingArt);
        const registry = loadRegistry(project, { format: 1, mods: [release] });
        expect(registry.mods[0].artwork?.size).toBe(0);
        expect(registry.mods[0].terminalArtwork?.size).toBe(0);
        expect(registry.mods[0].artworkWarnings).toEqual(expect.arrayContaining([
            expect.stringContaining('art/forest.webp'), expect.stringContaining('art/forest.rip'),
            expect.stringContaining('art/well.ans'),
        ]));
        expect(registry.mods[0].manifest.scenes?.knight).toBeDefined();
        const unsafe = silverHart.replace('art/forest.webp', '../forest.webp');
        expect(() => compileLady('story.ldy2', unsafe)).toThrow(/artwork\/file/);
    });

    test('leaves an uninitialized runtime untouched', () => {
        expect(readModConfig(path.join(realm, 'data'))).toEqual({ format: 1, mods: [] });
        const registry = loadRegistry(project, { format: 1, mods: [
            { path: 'tests/fixtures/gaol.ldy2' },
            { path: 'mods/town.silver-hart/1.0.0/town.silver-hart.ldy2' },
        ] });
        expect(registry.mods.map(mod => mod.id)).toEqual(['town.gallows', 'town.silver-hart']);
        expect(fs.existsSync(runtime)).toBe(false);
        expect(fs.existsSync(path.join(realm, 'data'))).toBe(false);
    });

    test.each([
        ['duplicate state', silverHart.replace('@state resolved BOOLEAN FALSE',
            '@state resolved BOOLEAN FALSE\n@state resolved BOOLEAN TRUE'), /Duplicate \/state\/resolved/],
        ['unknown hook target', silverHart.replace('FOREST.VICTORY find-knight', 'FOREST.CLIENTEVENT find-knight'),
            /hooks\/0\/on/],
        ['missing chance setting', silverHart.replace('CHANCE &config.discoveryChancePercent', 'CHANCE &config.missing'),
            /Chance setting/],
        ['unknown offer scene', silverHart.replace('OFFER KNIGHT', 'OFFER ABSENT'), /Unknown scene absent/],
        ['default not exit', silverHart.replace('@menu DEFAULT L', '@menu DEFAULT P'), /Default must end without effects/],
        ['duplicate key', silverHart.replace('@option T "Take it without a word"', '@option P "Take it without a word"'),
            /Invalid or duplicate choice key P/],
        ['scene cycle', silverHart.replace('@option L "Leave him be" EXIT', '@option L "Leave him be" NEXT KNIGHT'),
            /Scene cycle/],
        ['unknown item', silverHart.replace('@giveitem dispatch 1', '@giveitem constructor 1'),
            /unknown item constructor/],
        ['invalid assignment', silverHart.replace('@set &quest.sworn TO TRUE', '@set &quest.sworn TO 1'),
            /Invalid assignment/],
    ] as const)('rejects a malformed package (%s)', (_name, input, error) => {
        expect(() => compileLady('story.ldy2', input)).toThrow(error);
    });

    test('checks conditional choices, safe defaults, fight references and combat permissions', () => {
        expect(compileLady(gaolFile, gaol).commands?.[0]).toHaveProperty('destination', true);
        for (const [from, to, error] of [
            ['@battle grist', '@battle ghost', /Unknown enemy ghost/],
            ['@hp 8 * &player.level + 24', '@hp 0', /enemies/],
            ['@option N "Answer the whisper at the barred window" NEXT NELL WHEN NOT &stamp.heard',
                '@option N "Answer the whisper at the barred window" NEXT NELL WHEN &stamp.missing',
                /Unknown stamp missing/],
            ['@menu DEFAULT Q', '@menu DEFAULT N', /Default must end/],
            ['@option Q "Leave the gaol" EXIT', '@option Q "Leave the gaol" EXIT WHEN &stamp.heard', /unconditional/],
        ] as const) {
            expect(() => compileLady('gaol.ldy2', gaol.replace(from, to))).toThrow(error);
        }
        const derivedCombat = compileLady('gaol.ldy2', gaol);
        expect(derivedCombat.grants).toEqual(['scene', 'menu', 'state.self', 'items.self', 'combat']);
        expect(loadRegistry(project, { format: 1, mods: [{
            path: 'tests/fixtures/gaol.ldy2',
        }] }).mods).toHaveLength(1);
    });

    test('accepts fractional percentage chance settings and hook values', () => {
        const { mods: [selection] } = compileConfig('mods.json', exampleConfig);
        const registry = loadRegistry(project, {
            format: 1, mods: [{ ...selection, settings: { discoveryChancePercent: 12.5 } }],
        });
        expect(registry.mods[0].settings).toEqual({ discoveryChancePercent: 12.5, wellVigil: true });

        const manifest = compileLady('story.ldy2',
            silverHart.replace('CHANCE &config.discoveryChancePercent', 'CHANCE 12.5'));
        expect(manifest.hooks?.[0]).toMatchObject({ kind: 'offer', chancePercent: 12.5 });
        expect(() => compileConfig('mods.json', JSON.stringify({
            format: 1, mods: [{ ...selection, settings: { discoveryChancePercent: 12.5001 } }],
        }))).not.toThrow();
    });

    test('rejects unknown target options', () => {
        expect(() => compileLady('story.ldy2',
            silverHart.replace('CHANCE &config.discoveryChancePercent', 'CHANCEBPS 25')))
            .toThrow(/Unexpected argument/);
    });

    test.each([
        ['number above one hundred', '100.1', /chancePercent/],
        ['negative percentage', '-0.1', /percentage/],
        ['quoted percentage', '"25"', /Expected a word/],
        ['unknown setting reference', '&config.missing', /Chance setting/],
    ] as const)('rejects invalid chancePercent hook values (%s)', (_name, value, error) => {
        const source = silverHart.replace('CHANCE &config.discoveryChancePercent', 'CHANCE ' + value);
        expect(() => compileLady('story.ldy2', source)).toThrow(error);
    });

    test.each([
        ['negative minimum', silverHart.replace('NUMBER 25 MIN 0 MAX 100', 'NUMBER 25 MIN -1 MAX 100')],
        ['maximum above one hundred', silverHart.replace('NUMBER 25 MIN 0 MAX 100', 'NUMBER 25 MIN 0 MAX 100.5')],
        ['non numeric setting', silverHart.replace(
            '@setting discoveryChancePercent NUMBER 25 MIN 0 MAX 100',
            '@setting discoveryChancePercent BOOLEAN TRUE')],
    ])('rejects a chance setting that is not bounded to 0 through 100 (%s)', (_name, source) => {
        expect(() => compileLady('story.ldy2', source)).toThrow(/Chance setting/);
    });

    test.each([
        ['range', '&player.level >= 3 AND &player.level <= 10'],
        ['maximum only', '&player.exp <= 5000'],
        ['minimum only', '&player.str >= 18'],
        ['class', '&player.class = "mystical"'],
        ['marriage', '&player.married = FALSE'],
        ['nested tree', '(&player.level >= 5 AND (&player.class = "death-knight" OR '
            + '&player.class = "thief") AND NOT &player.married = TRUE)'],
        ['state gte', '&quest.honor >= 1'],
        ['state lte', '&quest.honor <= 2'],
        ['state gt', '&quest.honor > 0'],
        ['state lt', '&quest.honor < 2'],
        ['state equality', '&quest.honor = 1'],
        ['state inequality', '&quest.honor <> 1'],
        ['setting range', '&config.discoveryChancePercent >= 10 AND &config.discoveryChancePercent <= 100'],
        ['setting equality', '&config.discoveryChancePercent = 25'],
        ['day range', '&day >= 4 AND &day <= 10'],
        ['day equality', '&day = 5'],
        ['sex', '&player.sex = "F"'],
        ['horse', '&player.horse = TRUE'],
        ['amulet', '&player.amulet = FALSE'],
        ['fairy', '&player.fairy = TRUE'],
        ['class level uses', '&player.levelw >= 1 AND &player.levelm = 2 AND &player.levelt <= 3'],
    ] as const)('accepts valid conditions (%s)', (_name, condition) => {
        expect(() => compileLady('story.ldy2', withCondition(condition))).not.toThrow();
    });

    test('compiles new condition forms into the shared condition contract', () => {
        for (const [text, expected] of [
            ['&quest.honor > 0', { field: 'honor', gt: 0 }],
            ['&quest.honor <> 1', { not: { field: 'honor', eq: 1 } }],
            ['&config.discoveryChancePercent <= 50', { setting: 'discoveryChancePercent', lte: 50 }],
            ['&day >= 4', { day: { min: 4 } }],
            ['&day <= 10', { day: { max: 10 } }],
            ['&day = 5', { day: { min: 5, max: 5 } }],
            ['&player.sex = "F"', { player: 'sex', eq: 'F' }],
            ['&player.fairy = TRUE', { player: 'fairy', eq: true }],
            ['&player.levelw = 2', { player: 'levelw', min: 2, max: 2 }],
        ] as const) {
            const manifest = compileLady('story.ldy2', withCondition(text));
            expect(manifest.hooks?.find(hook => hook.id === 'gate')?.when).toEqual(expected);
        }
    });

    test('accepts boolean setting equality and rejects invalid new conditions with locations', () => {
        const booleanSetting = silverHart.replace('@setting discoveryChancePercent NUMBER 25 MIN 0 MAX 100',
            '@setting discoveryChancePercent NUMBER 25 MIN 0 MAX 100\n@setting flag BOOLEAN TRUE');
        const gateSource = (condition: string) => booleanSetting.replace('@stats ITEM dispatch',
            '@target TOWN.ENTER gate OFFER KNIGHT WHEN ' + condition + '\n@stats ITEM dispatch');
        expect(() => compileLady('story.ldy2', gateSource('&config.flag = TRUE AND &config.flag = FALSE'))).not.toThrow();
        expect(() => compileLady('story.ldy2', gateSource('&config.flag >= 1')))
            .toThrow(/story\.ldy2:\d+:\d+: Range comparison requires a numeric setting .*boolean/);
        expect(() => compileLady('story.ldy2', withCondition('&quest.sworn >= 1')))
            .toThrow(/story\.ldy2:\d+:\d+: Range comparison requires an integer state field .*boolean/);
        expect(() => compileLady('story.ldy2', withCondition('&config.missing >= 1')))
            .toThrow(/Unknown setting missing/);
        expect(() => compileLady('story.ldy2', withCondition('&player.sex = "X"')))
            .toThrow(/story\.ldy2:\d+:\d+: Unknown player sex X/);
        expect(() => compileLady('story.ldy2', withCondition('&player.horse = 1')))
            .toThrow(/Expected FALSE/);
        expect(() => compileLady('story.ldy2', withCondition('&quest.honor >= 1.5')))
            .toThrow(/story\.ldy2:\d+:\d+:/);
        expect(() => compileLady('story.ldy2', withCondition('&day >= 1.5')))
            .toThrow(/story\.ldy2:\d+:\d+:/);
    });

    test.each([
        ['unknown stat', '&player.luck >= 1'],
        ['unknown class', '&player.class = "bard"'],
        ['fractional bound', '&player.level >= 2.5'],
    ] as const)('rejects invalid player conditions (%s)', (_name, condition) => {
        expect(() => compileLady('story.ldy2', withCondition(condition))).toThrow();
    });

    test('accepts stamp conditions and rejects undeclared stamps', () => {
        expect(() => compileLady('story.ldy2', withCondition('&stamp.oathkeeper'))).not.toThrow();
        expect(() => compileLady('story.ldy2', withCondition('&stamp.missing')))
            .toThrow(/Unknown stamp missing/);
    });

    test('requires each item to have an endgame use or an explicit keepsake reason', () => {
        expect(() => compileLady('story.ldy2', itemSource('@item token "Token" STACK 1')))
            .toThrow(/Item token needs a take effect or keepsake reason/);
        expect(() => compileLady('story.ldy2',
            itemSource('@item token "Token" STACK 1 KEEPSAKE "Kept as a memento of the journey."')))
            .not.toThrow();
        const use = [
            '  @option U "Use the token" DO',
            '    @takeitem token 1',
            '    @result "The token fades."',
            '  @end',
        ];
        expect(() => compileLady('story.ldy2', itemSource('@item token "Token" STACK 1', use))).not.toThrow();
    });

    test('compiles token items with or without a keepsake reason', () => {
        const manifest = compileLady('story.ldy2',
            itemSource('@item pass "Quest pass" STACK 1 TOKEN KEEPSAKE "Proof of the promise."'));
        expect(manifest.items?.pass).toEqual({
            name: 'Quest pass', stack: 1, token: true, keepsake: 'Proof of the promise.',
        });
        expect(() => compileLady('story.ldy2', itemSource('@item pass "Quest pass" STACK 1 TOKEN')))
            .toThrow(/Item pass needs a take effect or keepsake reason/);
        const reverse = compileLady('story.ldy2',
            itemSource('@item pass "Quest pass" STACK 1 KEEPSAKE "Proof of the promise." TOKEN'));
        expect(reverse.items?.pass).toMatchObject({ token: true, keepsake: 'Proof of the promise.' });
        const use = [
            '  @option U "Hand over the pass" DO',
            '    @takeitem pass 1',
            '    @result "The pass is gone."',
            '  @end',
        ];
        expect(() => compileLady('story.ldy2', itemSource('@item pass "Quest pass" STACK 1 TOKEN', use))).not.toThrow();
        expect(() => compileLady('story.ldy2', itemSource('@item pass "Quest pass" STACK 1 TOKEN TOKEN')))
            .toThrow(/Duplicate TOKEN/);
    });

    test('keeps the JSON schema enums in step with the hook catalogue', () => {
        const expectedHooks = [
            'town.enter', 'town.leave',
            'forest.enter', 'forest.leave', 'forest.victory', 'forest.fled', 'forest.event',
            'inn.enter', 'inn.leave', 'inn.bartender', 'inn.bard', 'inn.converse', 'inn.violet',
            'darkcloak.enter', 'darkcloak.leave', 'darkcloak.bartender', 'darkcloak.chance',
            'darkcloak.oldman', 'darkcloak.gamble',
            'bank.enter', 'bank.leave', 'bank.deposit', 'bank.withdraw', 'bank.transfer',
            'healers.enter', 'healers.leave', 'healers.healed',
            'training.enter', 'training.leave', 'training.turgon', 'training.promoted',
            'weapons.enter', 'weapons.leave', 'weapons.purchase', 'weapons.sell',
            'armour.enter', 'armour.leave', 'armour.purchase', 'armour.sell',
            'player.login', 'player.married',
            'character.died', 'dragon.slain', 'mail.received', 'pvp.victory', 'pvp.defeat',
        ];
        expect([...HOOKS]).toEqual(expectedHooks);
        expect(HOOKS).toContain('player.login');
        const hookVariants = schema.definitions.hook.oneOf ?? [];
        expect(hookVariants.map(variant => variant.properties?.kind?.const)).toEqual(['offer', 'observe', 'receive']);
        for (const variant of hookVariants) {
            expect(variant.properties?.on?.enum).toEqual(expectedHooks);
        }
        expect(schema.definitions.place.enum).toEqual([...PLACES]);
        expect(schema.definitions.command.properties?.on?.enum).toEqual([...MENU_HOOKS]);
        const conditionVariants = schema.definitions.condition.oneOf ?? [];
        const playerCondition = conditionVariants.find(variant => variant.properties?.player);
        expect(playerCondition?.properties?.player?.enum).toEqual([
            ...PLAYER_STATS, 'class', 'married', 'sex', 'horse', 'amulet', 'fairy',
        ]);
        for (const operator of ['gte', 'lte', 'gt', 'lt']) {
            expect(conditionVariants.some(variant => variant.properties?.field && variant.properties[operator])).toBe(true);
            expect(conditionVariants.some(variant => variant.properties?.setting && variant.properties[operator])).toBe(true);
        }
        expect(conditionVariants.some(variant => variant.properties?.day)).toBe(true);
        expect(schema.definitions.enemyStat.oneOf?.[1]?.properties?.stat?.enum).toEqual([...PLAYER_STATS]);
        expect(HOOKS).toEqual([...new Set(HOOKS)]);
        expect(PLACES).toEqual([...new Set(PLACES)]);
        expect(HOOKS.every(id => /^[a-z]+\.[a-z]+$/.test(id))).toBe(true);
        expect(hookEntry('character.died')).toMatchObject({ observeOnly: true, dead: true });
        expect(hookEntry('dragon.slain')).toMatchObject({ observeOnly: true, roundOver: true });
        expect(hookEntry('mail.received')).toMatchObject({ observeOnly: true });
        expect(hookEntry('pvp.victory')).toMatchObject({ observeOnly: true });
        expect(hookEntry('pvp.defeat')).toMatchObject({ observeOnly: true, dead: true });
        expect(hookEntry('weapons.enter')).toMatchObject({ boundary: 'enter' });
        expect(hookEntry('armour.leave')).toMatchObject({ boundary: 'leave' });
        expect(schema.definitions.sound.enum).toEqual([...SCENE_SOUNDS]);
        expect(schema.definitions.ripPanel.enum).toEqual([...RIP_PANELS]);
        expect(schema.definitions.grant.enum).toEqual([...GRANTS]);
        expect(conditionVariants.some(variant => variant.properties?.world)).toBe(true);
        expect(conditionVariants.some(variant => variant.properties?.claimed)).toBe(true);
        expect(conditionVariants.some(variant => variant.properties?.beacon)).toBe(true);
        const effectVariants = schema.definitions.effect.oneOf ?? [];
        expect(effectVariants.some(variant => variant.properties?.world)).toBe(true);
        expect(effectVariants.some(variant => variant.properties?.claim)).toBe(true);
        expect(effectVariants.some(variant => variant.properties?.beacon)).toBe(true);
    });

    test('accepts every catalogue hook target and menu commands', () => {
        const targets = HOOKS.map((on, index) => hookEntry(on)?.observeOnly
            ? '@target ' + on.toUpperCase() + ' hook-' + index + ' DO\n  @stamp oathkeeper\n@end'
            : '@target ' + on.toUpperCase() + ' hook-' + index + ' OFFER KNIGHT');
        targets.push('@target DARKCLOAK.MENU cloak-action Z "Inspect the cloak" SCENE KNIGHT MODES ansi,ui');
        targets.push('@target BANK.MENU bank-action Z "Inspect the bank" SCENE KNIGHT MODES ansi,ui');
        targets.push('@target HEALERS.MENU healers-action Z "Inspect the healers" SCENE KNIGHT MODES ansi,ui');
        targets.push('@target TRAINING.MENU training-action Z "Inspect the training" SCENE KNIGHT MODES ansi,ui');
        targets.push('@target WEAPONS.MENU weapon-action Z "Inspect the weapons" SCENE KNIGHT MODES ansi,ui');
        targets.push('@target ARMOUR.MENU armour-action Z "Inspect the armour" SCENE KNIGHT MODES ansi,ui');
        targets.push('@target OTHER.MENU other-action Z "Inspect the crossroads" SCENE KNIGHT MODES ansi,ui');
        const source = silverHart.replace('@stats ITEM dispatch', [...targets, '@stats ITEM dispatch'].join('\n'));
        expect(() => compileLady('story.ldy2', source)).not.toThrow();
    });

    test('rejects duplicate or malformed achievements', () => {
        expect(() => compileLady('story.ldy2', silverHart.replace('@achievement keeper 10', '@achievement oath-sworn 10')))
            .toThrow(/Duplicate achievement ID/);
        expect(() => compileLady('story.ldy2', silverHart.replace('@achievement oath-sworn 5', '@achievement oath-sworn 0')))
            .toThrow(/achievements\/0\/score/);
    });

    test('validates stats contribution entries', () => {
        const valid = withStats([
            '@stats ITEM dispatch',
            '@stats ITEM dispatch WHEN &item.dispatch >= 1',
            '@stats "The story is complete." WHEN &quest.epilogue = TRUE',
            '@stats "Always shown."',
        ]);
        expect(() => compileLady('story.ldy2', valid)).not.toThrow();
    });

    test.each([
        ['unknown item', ['@stats ITEM missing'], /Unknown item missing/],
        ['invalid condition field', ['@stats "Line" WHEN &quest.missing = TRUE'], /Invalid comparison with missing/],
        ['unknown condition item', ['@stats "Line" WHEN &item.missing >= 1'], /Unknown item missing/],
        ['too many entries', Array.from({ length: 65 }, () => '@stats "Line"'), /stats/],
    ] as const)('rejects invalid stats contributions (%s)', (_name, lines, error) => {
        expect(() => compileLady('story.ldy2', withStats([...lines]))).toThrow(error);
    });

    test('derives grants and validates overridden settings and policy fields', () => {
        const { mods: [selection] } = compileConfig('mods.json', exampleConfig);
        expect(loadRegistry(project, { format: 1, mods: [selection] }).mods[0].manifest.grants)
            .toEqual(['scene', 'menu', 'state.self', 'items.self', 'combat', 'world']);
        expect(loadRegistry(project, { format: 1, mods: [] }).policy)
            .toEqual({ maxAutomaticOffersPerDay: 2, automaticOffers: true, maxGoldGivenPerDay: 10000 });
        expect(compileConfig('mods.json', JSON.stringify({
            format: 1, policy: { automaticOffers: false, maxAutomaticOffersPerDay: 4 }, mods: [],
        }))).toEqual({ format: 1, policy: { automaticOffers: false, maxAutomaticOffersPerDay: 4 }, mods: [] });
        expect(() => compileConfig('mods.json', JSON.stringify({
            format: 1, policy: { maxAutomaticOffersPerHookEvent: 1 }, mods: [],
        }))).toThrow(/additional properties|maxAutomaticOffersPerHookEvent/);
        expect(() => compileConfig('mods.json', JSON.stringify({
            format: 1, mods: [{ ...selection, grants: ['scene'] }],
        }))).toThrow();
        expect(() => compileConfig('mods.json', JSON.stringify({
            format: 1, mods: [{ id: 'town.silver-hart', source: 'bundled', version: '1.0.0' }],
        }))).toThrow();
        expect(() => loadRegistry(project, {
            format: 1, mods: [{ ...selection, settings: { discoveryChancePercent: 100.1 } }],
        })).toThrow('value outside bounds');
        expect(() => compileConfig('mods.json', JSON.stringify({
            format: 1, mods: [selection, selection],
        }))).toThrow('Multiple selections');
    });

    test('derives grants and rejects @requires with a source location', () => {
        expect(compileLady('story.ldy2', silverHart).grants)
            .toEqual(['scene', 'menu', 'state.self', 'items.self', 'combat', 'world']);
        expect(() => compileLady('story.ldy2',
            silverHart.replace('@stats ITEM dispatch', '@requires scene\n@stats ITEM dispatch')))
            .toThrow(/story\.ldy2:\d+:1: Grants are derived automatically; remove @requires/);
        const bare = [
            '@verreq 500', '@#INSTALL', '@eventname "Bare"', '@authid test.bare',
            '@version 1.0.0', '@stateversion 1',
        ].join('\n');
        expect(compileLady('story.ldy2', bare).grants).toEqual([]);
    });

    test('rejects duplicate selections and menu collisions', () => {
        const invoke = (id: string, on: string, modes: string) => writeRelease(id, commandPackage(id,
            '@target ' + on + ' visit J "Hart Warden" SCENE KNIGHT MODES ' + modes));
        const one = invoke('sample.one', 'TOWN.MENU', 'ansi');
        const two = invoke('sample.two', 'TOWN.MENU', 'ansi');
        const secret = invoke('sample.secret', 'FOREST.MENU', 'ansi');
        const painted = invoke('sample.painted', 'TOWN.MENU', 'rip');
        expect(() => loadRegistry(project, { format: 1, mods: [one, two] })).toThrow(/sample\.two.*conflicts with sample\.one/);
        expect(() => loadRegistry(project, { format: 1, mods: [secret] })).toThrow('Stock key J');
        expect(() => loadRegistry(project, { format: 1, mods: [painted] })).toThrow('no RIP text menu');
        expect(() => loadRegistry(project, { format: 1, mods: [
            one, { path: path.resolve(one.path) },
        ] })).toThrow(/Selected more than once|Multiple selections/);
    });

    test.each([
        ['BANK.MENU', 'W', 'J'],
        ['HEALERS.MENU', 'H', 'J'],
        ['TRAINING.MENU', 'A', 'J'],
        ['WEAPONS.MENU', 'B', 'J'],
        ['WEAPONS.MENU', 'L', 'J'],
        ['ARMOUR.MENU', 'L', 'J'],
        ['ARMOUR.MENU', 'V', 'J'],
        ['OTHER.MENU', 'Q', 'X'],
        ['OTHER.MENU', '1', 'X'],
        ['OTHER.MENU', '0', 'X'],
    ] as const)('reserves stock keys on %s and accepts a free key', (menu, stock, free) => {
        const build = (id: string, key: string) => writeRelease(id, commandPackage(id,
            '@target ' + menu + ' visit ' + key + ' "Visit" SCENE KNIGHT MODES ansi,ui'));
        const blocked = build('sample.blocked', stock);
        expect(() => loadRegistry(project, { format: 1, mods: [blocked] }))
            .toThrow('Stock key ' + stock);
        const allowed = build('sample.allowed', free);
        expect(loadRegistry(project, { format: 1, mods: [allowed] }).mods).toHaveLength(1);
    });

    describe('origin filters', () => {
        // The @target under test is always line 7 of this source.
        const placeSource = (target: string): string => [
            '@verreq 500', '@#INSTALL', '@eventname "Origins"', '@authid test.place',
            '@version 1.0.0', '@stateversion 1',
            target,
            '@#KNIGHT',
            '@display',
            'A wayside shrine.',
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n');

        test('compiles FROM and TO into the single place field', () => {
            expect(compileLady('story.ldy2', placeSource('@target TOWN.ENTER gate OFFER KNIGHT FROM FOREST'))
                .hooks?.[0].place).toBe('forest');
            expect(compileLady('story.ldy2', placeSource('@target FOREST.LEAVE gate OFFER KNIGHT TO TOWN'))
                .hooks?.[0].place).toBe('town');
            expect(compileLady('story.ldy2',
                placeSource('@target TOWN.ENTER gate OFFER KNIGHT')).hooks?.[0].place).toBeUndefined();
        });

        test('shows the place filter in explain output', () => {
            const release = writeRelease('sample.places', placeSource(
                '@target TOWN.ENTER gate OFFER KNIGHT FROM FOREST\n'
                + '@target TOWN.LEAVE exit OFFER KNIGHT TO FOREST'));
            const registry = loadRegistry(project, { format: 1, mods: [release] });
            expect(explainHook(registry, 'town.enter', 'ansi').join('\n'))
                .toContain('test.place/gate -> scene knight, 100%, weight 1, text prompt, no package filter, from forest');
            expect(explainHook(registry, 'town.leave', 'ansi').join('\n'))
                .toContain('test.place/exit -> scene knight, 100%, weight 1, text prompt, no package filter, to forest');
        });

        test.each([
            ['FROM on a hook that is not an enter boundary',
                '@target FOREST.VICTORY gate OFFER KNIGHT FROM TOWN', 'story.ldy2:7:42: FROM filters an enter hook such as town.enter'],
            ['FROM on player.login',
                '@target PLAYER.LOGIN gate OFFER KNIGHT FROM TOWN', 'story.ldy2:7:40: FROM filters an enter hook such as town.enter'],
            ['FROM on a leave hook',
                '@target TOWN.LEAVE gate OFFER KNIGHT FROM FOREST', 'story.ldy2:7:38: FROM filters an enter hook such as town.enter'],
            ['TO on a hook that is not a leave boundary',
                '@target TOWN.ENTER gate OFFER KNIGHT TO TOWN', 'story.ldy2:7:38: TO filters a leave hook such as town.leave'],
            ['TO on a plain hook',
                '@target INN.BARTENDER gate OFFER KNIGHT TO TOWN', 'story.ldy2:7:41: TO filters a leave hook such as town.leave'],
            ['FROM and TO together',
                '@target TOWN.ENTER gate OFFER KNIGHT FROM FOREST TO TOWN', 'story.ldy2:7:50: A target accepts either FROM or TO, not both'],
            ['an unknown place',
                '@target TOWN.ENTER gate OFFER KNIGHT FROM ATLANTIS', 'story.ldy2:7:43: Unknown place atlantis'],
        ])('rejects invalid origin filters (%s)', (_name, target, error) => {
            expect(() => compileLady('story.ldy2', placeSource(target))).toThrow(error);
        });
    });

    describe('observe bindings', () => {
        const observeSource = (targets: string[]): string => [
            '@verreq 500', '@#INSTALL', '@eventname "Observe"', '@authid test.observe',
            '@version 1.0.0', '@stateversion 1',
            '@state wins INTEGER 0 MIN 0 MAX 9',
            '@stamps marked',
            ...targets,
            '@#KNIGHT',
            '@display',
            'A wayside shrine.',
            '@enddisplay',
            '@menu DEFAULT L',
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n');

        test('compiles observe bindings and observe-only hooks', () => {
            const manifest = compileLady('story.ldy2', observeSource([
                '@target TOWN.ENTER count DO LIMIT 2 FROM FOREST WHEN &quest.wins < 9',
                '  @increment &quest.wins BY 1',
                '  @stamp marked',
                '@end',
                '@target CHARACTER.DIED fallen DO',
                '  @increment &quest.wins BY 1',
                '@end',
                '@target FOREST.VICTORY find OFFER KNIGHT',
            ]));
            expect(manifest.hooks?.[0]).toEqual({
                id: 'count', on: 'town.enter', kind: 'observe',
                limit: { perCharacterDay: 2 }, place: 'forest',
                when: { field: 'wins', lt: 9 },
                effects: [{ increment: 'wins', by: 1 }, { stamp: 'marked' }],
            });
            expect(manifest.hooks?.[1]).toMatchObject({
                id: 'fallen', on: 'character.died', kind: 'observe',
                effects: [{ increment: 'wins', by: 1 }],
            });
            expect(manifest.hooks?.[2]).toMatchObject({
                id: 'find', on: 'forest.victory', kind: 'offer', offer: 'knight',
            });
        });

        test.each([
            ['@battle in an observe block',
                ['@target FOREST.VICTORY bad DO', '  @battle grist', '@end'],
                /story\.ldy2:\d+:\d+: @battle is not allowed inside an observe block/],
            ['@result in an observe block',
                ['@target FOREST.VICTORY bad DO', '  @result "No."', '@end'],
                /story\.ldy2:\d+:\d+: @result is not allowed inside an observe block/],
            ['an empty observe block',
                ['@target FOREST.VICTORY bad DO', '@end'],
                /story\.ldy2:\d+:\d+: Observe block requires at least one effect/],
            ['an offer on an observe-only hook',
                ['@target CHARACTER.DIED bad OFFER KNIGHT'],
                /story\.ldy2:\d+:\d+: Hook character\.died is observe only and cannot offer scenes/],
            ['an offer on the pvp.victory hook',
                ['@target PVP.VICTORY bad OFFER KNIGHT'],
                /story\.ldy2:\d+:\d+: Hook pvp\.victory is observe only and cannot offer scenes/],
            ['an offer on the dragon.slain hook',
                ['@target DRAGON.SLAIN bad OFFER KNIGHT'],
                /story\.ldy2:\d+:\d+: Hook dragon\.slain is observe only and cannot offer scenes/],
            ['a FROM filter on a leave observe hook',
                ['@target TOWN.LEAVE bad DO FROM FOREST', '  @stamp marked', '@end'],
                /story\.ldy2:\d+:\d+: FROM filters an enter hook such as town\.enter/],
        ] as const)('rejects invalid observe bindings (%s)', (_name, targetLines, error) => {
            expect(() => compileLady('story.ldy2', observeSource([...targetLines]))).toThrow(error);
        });

        test('rejects observe blocks with more than sixteen effects', () => {
            const source = observeSource([
                '@target FOREST.VICTORY bad DO',
                ...Array.from({ length: 17 }, () => '  @stamp marked'),
                '@end',
            ]);
            expect(() => compileLady('story.ldy2', source))
                .toThrow(/story\.ldy2:\d+:\d+: Observe block allows at most sixteen effects/);
        });

        test('lists observe bindings with their effects in explain output', () => {
            const release = writeRelease('sample.observe', observeSource([
                '@target FOREST.VICTORY count DO LIMIT 1 WHEN NOT &stamp.marked',
                '  @increment &quest.wins BY 1',
                '  @stamp marked',
                '@end',
                '@target FOREST.VICTORY turn-in OFFER KNIGHT WHEN &quest.wins >= 3',
            ]));
            const registry = loadRegistry(project, { format: 1, mods: [release] });
            const lines = explainHook(registry, 'forest.victory', 'ansi').join('\n');
            expect(lines).toContain(
                'test.observe/count -> observe increment wins by 1, stamp marked, when '
                + '{"not":{"stamp":"marked"}}, up to 1 per character per day',
            );
            expect(lines).toContain('test.observe/turn-in -> scene knight');
        });
    });

    describe('text substitutions', () => {
        test('substitutes every token for a male and a female player', () => {
            const text = '{name}|{he}|{him}|{his}|{He}|{Him}|{His}|{day}';
            expect(substitute(text, { name: 'Aldric', sex: 'M', day: 7 }))
                .toBe('Aldric|he|him|his|He|Him|His|7');
            expect(substitute(text, { name: 'Aldra', sex: 'F', day: 7 }))
                .toBe('Aldra|she|her|her|She|Her|Her|7');
            expect(SUBSTITUTION_TOKENS).toEqual([
                'name', 'he', 'him', 'his', 'He', 'Him', 'His', 'day', 'sender', 'note',
            ]);
            expect(substitute(text)).toBe('|||||||');
            expect(substitute('{sender}|{note}', { sender: ' Aldric ', note: 'A parcel.' }))
                .toBe('Aldric|A parcel.');
            expect(substitute('{sender}|{note}')).toBe('|');
        });

        test('renders doubled braces literally and keeps substituted values inert', () => {
            expect(substitute('{{name} and {{', { name: 'Aldric', sex: 'M', day: 1 }))
                .toBe('{name} and {');
            const unsafe = '`2{his}\x1b[31m' + 'x'.repeat(40);
            const cleaned = sanitizeName('  ' + unsafe + '  ');
            expect(cleaned).toHaveLength(30);
            expect(cleaned).toContain('2his[31m');
            expect(cleaned).not.toMatch(/[`{}]/);
            expect(sanitizeName('  A\u0080\u0085\u009f\u2028\u2029B  ')).toBe('AB');
            expect(substitute('{name}', { name: unsafe, sex: 'M', day: 1 })).toBe(cleaned);
            expect(validateSubstitutions('Hello {{name}} {day}')).toBeUndefined();
            expect(validateSubstitutions('Hello {nome}')).toContain('{nome}');
            expect(validateSubstitutions('Hello {name')).toContain('brace');
        });

        test('clamps long rendered lines by truncating substituted values', () => {
            const name = 'A'.repeat(20);
            const authored = '{name} '.repeat(10) + 'x'.repeat(120);
            expect(authored.length).toBe(190);
            const rendered = substitute(authored, { name, sex: 'M', day: 1 });
            expect([...rendered]).toHaveLength(260);
            expect(rendered.startsWith('A'.repeat(20))).toBe(true);
            expect(rendered.endsWith('x'.repeat(120))).toBe(true);
            expect(rendered).not.toContain('{name}');

            const spans = substituteSpans(
                [{ text: '{name}'.repeat(10) + 'y'.repeat(120), color: 'green' }],
                { name, sex: 'M', day: 1 },
            );
            expect(spans[0].color).toBe('green');
            expect([...spans[0].text]).toHaveLength(260);
            expect(spans[0].text.endsWith('y'.repeat(120))).toBe(true);
        });

        test('compiles random line variants with authored LORD colors', () => {
            const source = [
                '@verreq 500', '@#INSTALL', '@eventname "Any"', '@authid test.any',
                '@version 1.0.0', '@stateversion 1',
                '@#ROOM',
                '@any "`2First {name}" | "Second {his}" | "Third {{brace}}"',
                '@menu DEFAULT Q',
                '  @option Q "Quit" EXIT',
                '@endmenu',
            ].join('\n');
            const manifest = compileLady('story.ldy2', source);
            expect(manifest.scenes?.room.text).toEqual([
                { any: ['`2First {name}', 'Second {his}', 'Third {{brace}}'] },
            ]);
        });

        test.each([
            ['one variant', '"Only one"', /story\.ldy2:8:1: @any requires two to eight quoted variants/],
            ['nine variants', Array.from({ length: 9 }, (_, index) => '"V' + index + '"').join(' | '),
                /story\.ldy2:8:1: @any requires two to eight quoted variants/],
            ['an invalid color code', '"`2A" | "`cB"', /story\.ldy2:8:1: Unsupported LORD color or control code/],
        ] as const)('rejects random lines with %s', (_name, line, error) => {
            const source = [
                '@verreq 500', '@#INSTALL', '@eventname "Any"', '@authid test.any',
                '@version 1.0.0', '@stateversion 1',
                '@#ROOM',
                '@any ' + line,
                '@menu DEFAULT Q',
                '  @option Q "Quit" EXIT',
                '@endmenu',
            ].join('\n');
            expect(() => compileLady('story.ldy2', source)).toThrow(error);
        });
    });

    describe('gold and letters', () => {
        function effectSource(effects: string[]): string {
            return [
                '@verreq 500', '@#INSTALL', '@eventname "Effects"', '@authid test.effects',
                '@version 1.0.0', '@stateversion 1',
                '@state n INTEGER 0 MIN 0 MAX 9',
                '@target TOWN.ENTER gift DO',
                ...effects.map(effect => '  ' + effect),
                '@end',
            ].join('\n');
        }

        test('compiles gold and letter effects inside observe and choice blocks', () => {
            const source = [
                '@verreq 500', '@#INSTALL', '@eventname "Wealth"', '@authid test.wealth',
                '@version 1.0.0', '@stateversion 1',
                '@state n INTEGER 0 MIN 0 MAX 9',
                '@target TOWN.ENTER gift DO',
                '  @givegold 25',
                '  @takegold 10',
                '  @letter "Notice {name}" "Body for {name} on day {day}."',
                '@end',
                '@#ROOM',
                '@display',
                'A room.',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option G "Gift" DO',
                '    @givegold 50',
                '    @letter "Choice" "Chosen."',
                '    @result "Done."',
                '  @end',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n');
            const manifest = compileLady('story.ldy2', source);
            expect(manifest.hooks?.[0]).toMatchObject({
                id: 'gift', on: 'town.enter', kind: 'observe',
                effects: [
                    { gold: 25 },
                    { gold: -10 },
                    { letter: { subject: 'Notice {name}', body: 'Body for {name} on day {day}.' } },
                ],
            });
            expect(manifest.scenes?.room.choices[0]).toMatchObject({
                effects: [
                    { gold: 50 },
                    { letter: { subject: 'Choice', body: 'Chosen.' } },
                ],
            });
            const release = writeRelease('sample.wealth', source);
            const registry = loadRegistry(project, { format: 1, mods: [release] });
            const listing = explainHook(registry, 'town.enter', 'ansi').join('\n');
            expect(listing).toContain('Gold given is limited to 10000 per character per day (maxGoldGivenPerDay).');
            expect(listing).toContain(
                'test.wealth/gift -> observe give gold 25, take gold 10, letter "Notice {name}"',
            );
        });

        test.each([
            ['zero gold', ['@givegold 0'], /story\.ldy2:9:13: Gold amount must be an integer from 1 through 100000/],
            ['fractional gold', ['@givegold 12.5'],
                /story\.ldy2:9:13: Gold amount must be an integer from 1 through 100000/],
            ['too much given gold', ['@givegold 100001'],
                /story\.ldy2:9:13: Gold amount must be an integer from 1 through 100000/],
            ['too much taken gold', ['@takegold 100001'],
                /story\.ldy2:9:13: Gold amount must be an integer from 1 through 100000/],
            ['negative given gold', ['@givegold -5'],
                /story\.ldy2:9:13: Gold amount must be an integer from 1 through 100000/],
            ['a long subject', ['@letter "' + 'S'.repeat(81) + '" "Body"'],
                /story\.ldy2:9:11: Letter subject must be 1 through 80 characters/],
            ['a long body', ['@letter "Subject" "' + 'B'.repeat(601) + '"'],
                /story\.ldy2:9:\d+: Letter body must be 1 through 600 characters/],
            ['an empty subject', ['@letter "" "Body"'],
                /story\.ldy2:9:11: Letter subject must be 1 through 80 characters/],
            ['a backtick in the subject', ['@letter "`cBad" "Body"'],
                /story\.ldy2:\d+:\d+: Text must not contain backticks or control characters/],
            ['a backtick in the body', ['@letter "Subject" "`cBad"'],
                /story\.ldy2:\d+:\d+: Text must not contain backticks or control characters/],
            ['an unknown letter token', ['@letter "Hi {name}" "Bye {nome}"'],
                /story\.ldy2:8:1: Unknown substitution token \{nome\}/],
        ] as const)('rejects invalid gold and letter effects (%s)', (_name, effects, error) => {
            expect(() => compileLady('story.ldy2', effectSource([...effects]))).toThrow(error);
        });

        test('validates the maxGoldGivenPerDay policy and rejects giving mods when it is 0', () => {
            expect(compileConfig('mods.json', JSON.stringify({
                format: 1, policy: { maxGoldGivenPerDay: 0 }, mods: [],
            }))).toEqual({ format: 1, policy: { maxGoldGivenPerDay: 0 }, mods: [] });
            expect(compileConfig('mods.json', JSON.stringify({
                format: 1, policy: { maxGoldGivenPerDay: 1000000 }, mods: [],
            }))).toBeDefined();
            for (const invalid of [-1, 1000001, 100.5]) {
                expect(() => compileConfig('mods.json', JSON.stringify({
                    format: 1, policy: { maxGoldGivenPerDay: invalid }, mods: [],
                }))).toThrow(/maxGoldGivenPerDay/);
            }

            const giving = writeRelease('sample.giving', effectSource(['@givegold 5']));
            expect(() => loadRegistry(project, {
                format: 1, policy: { maxGoldGivenPerDay: 0 }, mods: [giving],
            })).toThrow(/test\.effects@1\.0\.0: test\.effects\/gift gives gold/);

            const taking = writeRelease('sample.taking', effectSource(['@takegold 5']));
            expect(loadRegistry(project, {
                format: 1, policy: { maxGoldGivenPerDay: 0 }, mods: [taking],
            }).mods).toHaveLength(1);

            const sceneGift = [
                '@verreq 500', '@#INSTALL', '@eventname "Scene Gift"', '@authid test.scenegift',
                '@version 1.0.0', '@stateversion 1',
                '@#ROOM',
                '@display',
                'A room.',
                '@enddisplay',
                '@menu DEFAULT L',
                '  @option G "Gift" DO',
                '    @givegold 5',
                '    @result "Done."',
                '  @end',
                '  @option L "Leave" EXIT',
                '@endmenu',
            ].join('\n');
            const scene = writeRelease('sample.scenegift', sceneGift);
            expect(() => loadRegistry(project, {
                format: 1, policy: { maxGoldGivenPerDay: 0 }, mods: [scene],
            })).toThrow(/test\.scenegift@1\.0\.0: test\.scenegift\/room\/G gives gold/);
        });
    });

    describe('ask options', () => {
        const askSource = (
            choices: string[],
            states: string[] = ['@state score INTEGER 0 MIN 0 MAX 99'],
        ): string => [
            '@verreq 500', '@#INSTALL', '@eventname "Questions"', '@authid test.ask',
            '@version 1.0.0', '@stateversion 1',
            ...states,
            '@stamps marked',
            '@#ROOM',
            '@display',
            'A room.',
            '@enddisplay',
            '@menu DEFAULT L',
            ...choices,
            '  @option L "Leave" EXIT',
            '@endmenu',
        ].join('\n');

        test('compiles text, number match and number store questions', () => {
            const manifest = compileLady('story.ldy2', askSource([
                '  @option A "Answer" ASK "Who goes there, {name}?" MATCH "friend" "ally" DO WHEN &quest.score < 99',
                '    @increment &quest.score BY 1',
                '    @stamp marked',
                '    @result "{name} answers."',
                '    @fail "Wrong, {name}."',
                '  @end',
                '  @option N "Number" ASK "Pick a number." NUMBER MATCH "3" "7" DO',
                '    @stamp marked',
                '    @result "A number."',
                '  @end',
                '  @option S "Store" ASK "Pick a value." NUMBER STORE &quest.score DO',
                '    @stamp marked',
                '    @result "Stored."',
                '  @end',
                '  @option B "Both" ASK "Pick the code." NUMBER MATCH "4" STORE &quest.score DO',
                '    @stamp marked',
                '    @result "Matched and stored."',
                '  @end',
            ]));
            expect(manifest.scenes?.room.choices[0]).toEqual({
                key: 'A', label: 'Answer',
                when: { field: 'score', lt: 99 },
                ask: { question: 'Who goes there, {name}?', match: ['friend', 'ally'], fail: 'Wrong, {name}.' },
                effects: [{ increment: 'score', by: 1 }, { stamp: 'marked' }],
                result: '{name} answers.',
            });
            expect(manifest.scenes?.room.choices[1]).toMatchObject({
                key: 'N', ask: { question: 'Pick a number.', number: true, match: ['3', '7'] },
            });
            expect(manifest.scenes?.room.choices[2]).toMatchObject({
                key: 'S', ask: { question: 'Pick a value.', number: true, store: 'score' },
            });
            expect(manifest.scenes?.room.choices[3]).toMatchObject({
                key: 'B', ask: { question: 'Pick the code.', number: true, match: ['4'], store: 'score' },
            });
        });

        test('accepts repeated MATCH clauses and repeated quoted answers', () => {
            const manifest = compileLady('story.ldy2', askSource([
                '  @option A "Answer" ASK "Yes?" MATCH "yes" "aye" MATCH "yep" DO',
                '    @stamp marked',
                '    @result "Agreed."',
                '  @end',
            ]));
            expect(manifest.scenes?.room.choices[0]).toMatchObject({
                ask: { question: 'Yes?', match: ['yes', 'aye', 'yep'] },
            });
        });

        test.each([
            ['missing MATCH for text question',
                ['  @option A "Answer" ASK "Who?" DO', '    @stamp marked', '    @result "Done."', '  @end'],
                /A text question requires at least one MATCH answer/],
            ['STORE without NUMBER',
                ['  @option A "Answer" ASK "Who?" MATCH "me" STORE &quest.score DO',
                    '    @stamp marked', '    @result "Done."', '  @end'],
                /STORE requires NUMBER/],
            ['NUMBER with neither MATCH nor STORE',
                ['  @option A "Answer" ASK "Who?" NUMBER DO', '    @stamp marked', '    @result "Done."', '  @end'],
                /A NUMBER question requires MATCH or STORE/],
            ['non-integer MATCH value for NUMBER',
                ['  @option A "Answer" ASK "How many?" NUMBER MATCH "3.5" DO',
                    '    @stamp marked', '    @result "Done."', '  @end'],
                /MATCH answers must be integers for a NUMBER question/],
            ['non-integer word MATCH value for NUMBER',
                ['  @option A "Answer" ASK "How many?" NUMBER MATCH "many" DO',
                    '    @stamp marked', '    @result "Done."', '  @end'],
                /MATCH answers must be integers for a NUMBER question/],
            ['more than eight MATCH answers',
                ['  @option A "Answer" ASK "Say it." MATCH "a" "b" "c" "d" "e" "f" "g" "h" "i" DO',
                    '    @stamp marked', '    @result "Done."', '  @end'],
                /MATCH accepts at most eight answers/],
            ['@battle inside an ASK option',
                ['  @option A "Answer" ASK "Fight?" MATCH "yes" DO', '    @battle grist', '    @result "Done."', '  @end'],
                /@battle is not allowed in an ASK option/],
            ['@battle after @result in an ASK option',
                ['  @option A "Answer" ASK "Fight?" MATCH "yes" DO', '    @stamp marked',
                    '    @result "Done."', '    @battle grist', '  @end'],
                /@battle is not allowed in an ASK option/],
            ['@fail before @result in an ASK option',
                ['  @option A "Answer" ASK "Who?" MATCH "me" DO', '    @stamp marked',
                    '    @fail "No."', '    @result "Done."', '  @end'],
                /@fail must follow @result/],
            ['duplicate @fail in an ASK option',
                ['  @option A "Answer" ASK "Who?" MATCH "me" DO', '    @stamp marked',
                    '    @result "Done."', '    @fail "No."', '    @fail "No again."', '  @end'],
                /Duplicate @fail/],
            ['@fail in a DO option before @result',
                ['  @option A "Do" DO', '    @stamp marked', '    @fail "No."', '    @result "Done."', '  @end'],
                /@fail is only allowed in an ASK option/],
            ['@fail in a DO option after @result',
                ['  @option A "Do" DO', '    @stamp marked', '    @result "Done."', '    @fail "No."', '  @end'],
                /@fail is only allowed in an ASK option/],
            ['@fail on an EXIT option',
                ['  @option A "Leave quietly" EXIT', '  @fail "No."'],
                /@fail is only allowed in an ASK option/],
            ['an ASK with no effects',
                ['  @option A "Answer" ASK "Who?" MATCH "me" DO', '    @result "Done."', '  @end'],
                /Ask option requires at least one effect/],
            ['an ASK with more than sixteen effects',
                ['  @option A "Answer" ASK "Who?" MATCH "me" DO',
                    ...Array.from({ length: 17 }, () => '    @stamp marked'),
                    '    @result "Done."', '  @end'],
                /Ask option allows at most sixteen effects/],
            ['an unknown clause before DO',
                ['  @option A "Answer" ASK "Who?" MATCH "me" BOGUS DO', '    @stamp marked', '    @result "Done."', '  @end'],
                /Expected DO/],
            ['NUMBER after MATCH',
                ['  @option A "Answer" ASK "How many?" MATCH "3" NUMBER DO', '    @stamp marked', '    @result "Done."', '  @end'],
                /Expected DO/],
            ['STORE without the quest prefix',
                ['  @option A "Answer" ASK "How many?" NUMBER STORE &player.gold DO',
                    '    @stamp marked', '    @result "Done."', '  @end'],
                /Only &quest fields can be assigned/],
            ['an unknown token in the question',
                ['  @option A "Answer" ASK "Who is {nome}?" MATCH "me" DO',
                    '    @stamp marked', '    @result "Done."', '  @end'],
                /Unknown substitution token \{nome\}/],
            ['an unknown token in the fail text',
                ['  @option A "Answer" ASK "Who?" MATCH "me" DO', '    @stamp marked',
                    '    @result "Done."', '    @fail "Wrong {nome}."', '  @end'],
                /Unknown substitution token \{nome\}/],
        ] as const)('rejects an invalid ASK option (%s)', (_name, choices, error) => {
            const source = askSource([...choices]);
            expect(() => compileLady('story.ldy2', source)).toThrow(error);
            expect(() => compileLady('story.ldy2', source)).toThrow(/story\.ldy2:\d+:\d+:/);
        });

        test('rejects STORE fields that are unknown or not integers', () => {
            const unknown = askSource([
                '  @option A "Answer" ASK "Pick." NUMBER STORE &quest.absent DO',
                '    @stamp marked', '    @result "Done."', '  @end',
            ]);
            expect(() => compileLady('story.ldy2', unknown)).toThrow(/STORE requires a declared integer state field/);
            const boolean = askSource([
                '  @option A "Answer" ASK "Pick." NUMBER STORE &quest.flag DO',
                '    @stamp marked', '    @result "Done."', '  @end',
            ], ['@state score INTEGER 0 MIN 0 MAX 99', '@state flag BOOLEAN FALSE']);
            expect(() => compileLady('story.ldy2', boolean)).toThrow(/STORE requires a declared integer state field/);
        });

        test('rejects an ASK option as the menu default', () => {
            const source = askSource([
                '  @option A "Answer" ASK "Who?" MATCH "me" DO',
                '    @stamp marked', '    @result "Done."', '  @end',
            ]).replace('@menu DEFAULT L', '@menu DEFAULT A');
            expect(() => compileLady('story.ldy2', source)).toThrow(/An ASK option cannot be the menu default/);
        });
    });

    describe('scene presentation and landmarks', () => {
        // Scene content starts on line 8 of this source.
        const roomSource = (content: string[]): string => [
            '@verreq 500', '@#INSTALL', '@eventname "Scene"', '@authid test.scene',
            '@version 1.0.0', '@stateversion 1',
            '@#ROOM',
            ...content,
            '@menu DEFAULT Q',
            '  @option Q "Quit" EXIT',
            '@endmenu',
        ].join('\n');

        const targetSource = (target: string): string => commandPackage('test.landmarks', target);

        test('compiles every fixed sound cue and rejects others with a location', () => {
            for (const sound of SCENE_SOUNDS) {
                const manifest = compileLady('story.ldy2', roomSource(['@sound ' + sound, '@writeln "A room."']));
                expect(manifest.scenes?.room.sound).toBe(sound);
            }
            expect(() => compileLady('story.ldy2', roomSource(['@sound bell', '@writeln "A room."'])))
                .toThrow(/story\.ldy2:8:8: Unknown sound bell/);
            expect(() => compileLady('story.ldy2', roomSource(['@sound "coin"', '@writeln "A room."'])))
                .toThrow(/story\.ldy2:8:8: Expected a word/);
        });

        test('counts the heading divider in the twelve-line scene limit', () => {
            const body = Array.from({ length: 11 }, (_, index) => 'Line ' + index);
            expect(() => compileLady('story.ldy2', roomSource([
                '@heading "Header"', '@display', ...body, '@enddisplay',
            ]))).not.toThrow();
            expect(() => compileLady('story.ldy2', roomSource([
                '@heading "Header"', '@display', ...body, 'One line too many.', '@enddisplay',
            ]))).toThrow(/story\.ldy2:8:1: Scene heading and text exceed twelve lines/);
        });

        test('compiles the tall RIP panel and rejects unknown panels', () => {
            const tall = compileLady('story.ldy2', roomSource([
                '@rip "art/test.rip" PANEL tall', '@writeln "A room."',
            ]));
            expect(tall.scenes?.room.artwork).toEqual({ rip: 'art/test.rip', ripPanel: 'tall' });
            const plain = compileLady('story.ldy2', roomSource([
                '@rip "art/test.rip"', '@writeln "A room."',
            ]));
            expect(plain.scenes?.room.artwork).toEqual({ rip: 'art/test.rip' });
            expect(() => compileLady('story.ldy2', roomSource([
                '@rip "art/test.rip" PANEL wide', '@writeln "A room."',
            ]))).toThrow(/story\.ldy2:8:\d+: Unknown RIP panel wide/);
            expect(() => compileLady('story.ldy2', roomSource([
                '@ansi "art/test.ans" PANEL tall', '@writeln "A room."',
            ]))).toThrow(/story\.ldy2:8:\d+: Unexpected argument/);
        });

        test('compiles landmark rectangles after MODES and before WHEN', () => {
            const manifest = compileLady('story.ldy2', targetSource(
                '@target TOWN.MENU visit J "Visit" SCENE KNIGHT MODES ansi,ui AT 88 20 10 24 WHEN &day >= 1'));
            expect(manifest.commands?.[0]).toMatchObject({
                key: 'J', landmark: { x: 88, y: 20, w: 10, h: 24 }, when: { day: { min: 1 } },
            });
            const decimal = compileLady('story.ldy2', targetSource(
                '@target DARKCLOAK.MENU mem X "Memory" SCENE KNIGHT MODES ansi,ui AT 12.5 0 87.5 100'));
            expect(decimal.commands?.[0].landmark).toEqual({ x: 12.5, y: 0, w: 87.5, h: 100 });
            expect(() => compileLady('story.ldy2', targetSource(
                '@target TOWN.MENU visit J "Visit" SCENE KNIGHT MODES ansi,ui WHEN &day >= 1 AT 88 20 10 24')))
                .toThrow(/story\.ldy2:7:\d+: Unexpected argument/);
        });

        test('rejects landmarks on menus without a painted scene with a location', () => {
            const source = targetSource(
                '@target INN.MENU visit J "Visit" SCENE KNIGHT MODES ansi,ui AT 10 10 10 10');
            expect(() => compileLady('story.ldy2', source)).toThrow(/story\.ldy2:7:\d+:/);
            expect(() => compileLady('story.ldy2', source)).toThrow(/painted menu/);
        });

        test('rejects more than eight landmark commands on one menu at registry load', () => {
            const keys = 'CEFGIKNOU';
            const build = (id: string, start: number, count: number) => writeRelease(id, commandPackage(id,
                Array.from({ length: count }, (_, offset) => {
                    const index = start + offset;
                    return '@target FOREST.MENU lm' + index + ' ' + keys[index]
                        + ' "Landmark ' + index + '" SCENE KNIGHT MODES ansi AT 1 1 10 10';
                }).join('\n')));
            const first = build('test.landmark-a', 0, 4);
            const fourMore = build('test.landmark-b', 4, 4);
            expect(() => loadRegistry(project, { format: 1, mods: [first, fourMore] })).not.toThrow();
            const fiveMore = build('test.landmark-c', 4, 5);
            expect(() => loadRegistry(project, { format: 1, mods: [first, fiveMore] }))
                .toThrow(/More than eight landmark commands/);
        });

        test.each([
            ['negative x', 'AT -1 0 10 10', /Landmark/],
            ['x above one hundred', 'AT 101 0 10 10', /Landmark/],
            ['y above one hundred', 'AT 0 101 10 10', /Landmark/],
            ['width above one hundred', 'AT 0 0 101 10', /Landmark/],
            ['height above one hundred', 'AT 0 0 10 101', /Landmark/],
            ['too many decimals', 'AT 1.25 0 10 10', /at most one decimal/],
            ['zero width', 'AT 0 0 0 10', /above zero/],
            ['zero height', 'AT 0 0 10 0', /above zero/],
            ['negative width', 'AT 0 0 -1 10', /Landmark/],
            ['negative height', 'AT 0 0 10 -1', /Landmark/],
            ['rectangle past right edge', 'AT 95 0 10 10', /inside 0 through 100/],
            ['rectangle past bottom edge', 'AT 0 95 10 10', /inside 0 through 100/],
            ['quoted number', 'AT "10" 0 10 10', /Expected a word/],
            ['non numeric number', 'AT x 0 10 10', /at most one decimal/],
            ['missing height', 'AT 10 0 10', /Expected a word/],
        ] as const)('rejects an invalid landmark rectangle (%s)', (_name, at, error) => {
            const source = targetSource(
                '@target TOWN.MENU visit J "Visit" SCENE KNIGHT MODES ansi,ui ' + at);
            expect(() => compileLady('story.ldy2', source)).toThrow(error);
            expect(() => compileLady('story.ldy2', source)).toThrow(/story\.ldy2:7:\d+:/);
        });
    });
});

describe('shared world, claims and news compilation', () => {
    const bare = (install: string[], targets: string[] = []): string => [
        '@verreq 500', '@#INSTALL', '@eventname "Shared"', '@authid test.shared',
        '@version 1.0.0', '@stateversion 1',
        ...install,
        ...targets,
    ].join('\n');

    const source = (install: string[], targets: string[] = []): string => bare([
        ...install,
        ...targets,
        '@#ROOM',
        '@display',
        'A room.',
        '@enddisplay',
        '@menu DEFAULT Q',
        '  @option Q "Quit" EXIT',
        '@endmenu',
    ]);

    test('compiles world counters, addworld, claims, shared conditions and news', () => {
        const manifest = compileLady('story.ldy2', source([
            '@world fund MIN 0 MAX 5',
            '@stamps patron',
            '@news "Day {day}: {holder:patron}" WHEN &world.fund >= 2',
            '@stats "Funded" WHEN &world.fund <> 3',
            '@target TOWN.ENTER contribute DO',
            '  @addworld fund BY 1',
            '  @claim patron',
            '@end',
        ]));
        expect(manifest.world).toEqual({ fund: { type: 'integer', default: 0, min: 0, max: 5 } });
        expect(manifest.news).toEqual([
            { text: 'Day {day}: {holder:patron}', when: { world: 'fund', gte: 2 } },
        ]);
        expect(manifest.stats?.[0].when).toEqual({ not: { world: 'fund', eq: 3 } });
        expect(manifest.hooks?.[0]).toMatchObject({
            id: 'contribute', on: 'town.enter', kind: 'observe',
            effects: [{ world: 'fund', by: 1 }, { claim: 'patron' }],
        });
        expect(manifest.grants).toEqual(['scene', 'state.self', 'world']);
    });

    test.each([
        ['&world.fund = 2', { world: 'fund', eq: 2 }],
        ['&world.fund <> 2', { not: { world: 'fund', eq: 2 } }],
        ['&world.fund >= 2', { world: 'fund', gte: 2 }],
        ['&world.fund <= 2', { world: 'fund', lte: 2 }],
        ['&world.fund > 2', { world: 'fund', gt: 2 }],
        ['&world.fund < 2', { world: 'fund', lt: 2 }],
        ['&claimed.patron', { claimed: 'patron' }],
    ] as const)('compiles %s into its shared condition variant', (condition, expected) => {
        const manifest = compileLady('story.ldy2', source([
            '@world fund MIN 0 MAX 10',
            '@stamps patron',
        ], ['@target TOWN.ENTER gate OFFER ROOM WHEN ' + condition]));
        expect(manifest.hooks?.[0].when).toEqual(expected);
    });

    test('derives the world grant from declarations, claims and news', () => {
        expect(compileLady('story.ldy2', bare(['@world fund MIN 0 MAX 1'])).grants)
            .toEqual(['world']);
        expect(compileLady('story.ldy2', bare(['@news "Shared line."'])).grants)
            .toEqual(['world']);
        expect(compileLady('story.ldy2', bare([
            '@stamps patron',
            '@target TOWN.ENTER claim DO',
            '  @claim patron',
            '@end',
        ])).grants).toEqual(['state.self', 'world']);
        expect(compileLady('story.ldy2', bare([
            '@stamps patron',
            '@stats "Claimed" WHEN &claimed.patron',
        ])).grants).toEqual(['state.self', 'world']);
        expect(compileLady('story.ldy2', bare([
            '@stamps patron',
            '@stats "Holder:{holder:patron}"',
        ])).grants).toEqual(['state.self', 'world']);
        expect(() => compileLady('story.ldy2', bare(['@requires world'])))
            .toThrow(/story\.ldy2:\d+:\d+: Grants are derived automatically; remove @requires/);
    });

    test.each([
        ['unknown world condition', ['@stats "X" WHEN &world.missing >= 1'], /Unknown world counter missing/],
        ['unknown world effect', ['@world fund MIN 0 MAX 1', '@target TOWN.ENTER add DO',
            '  @addworld missing BY 1', '@end'], /Unknown world counter missing/],
        ['unknown claimed stamp', ['@stats "X" WHEN &claimed.missing'], /Unknown stamp missing/],
        ['unknown claim stamp', ['@target TOWN.ENTER claim DO', '  @claim missing', '@end'],
            /Unknown stamp missing/],
        ['world minimum above maximum', ['@world fund MIN 5 MAX 1'], /World minimum exceeds maximum/],
        ['fractional world bounds', ['@world fund MIN 0.5 MAX 1'], /World bounds must be integers/],
        ['fractional world change', ['@world fund MIN 0 MAX 5', '@target TOWN.ENTER add DO',
            '  @addworld fund BY 1.5', '@end'], /World change must be an integer/],
        ['duplicate world counter', ['@world fund MIN 0 MAX 1', '@world fund MIN 0 MAX 2'],
            /Duplicate \/world\/fund/],
        ['too many world counters', Array.from({ length: 33 }, (_, index) =>
            '@world w' + index + ' MIN 0 MAX 1'), /World allows at most 32 counters/],
        ['too many news lines', Array.from({ length: 65 }, () => '@news "News line."'),
            /News allows at most 64 lines/],
        ['long news text', ['@news "' + 'N'.repeat(201) + '"'],
            /News text must be 1 through 200 characters/],
        ['empty news text', ['@news ""'], /News text must be 1 through 200 characters/],
        ['unknown news stamp token', ['@news "Holder {holder:missing}"'], /Unknown stamp missing/],
        ['unknown news token', ['@news "Hello {nome}"'], /Unknown substitution token \{nome\}/],
        ['unknown news setting', ['@news "News" WHEN &config.missing >= 1'], /Unknown setting missing/],
    ] as const)('rejects invalid shared declarations (%s)', (_name, install, error) => {
        expect(() => compileLady('story.ldy2', bare([...install]))).toThrow(error);
        expect(() => compileLady('story.ldy2', bare([...install]))).toThrow(/story\.ldy2:\d+:\d+:/);
    });

    test.each([
        ['&quest.honor = 1'],
        ['&stamp.met'],
        ['&item.key >= 1'],
        ['&player.level >= 1'],
        ['CANCARRY(key)'],
    ])('rejects player-specific news condition %s', condition => {
        const input = bare([
            '@state honor INTEGER 0 MIN 0 MAX 3',
            '@stamps met',
            '@item key "Key" STACK 1 KEEPSAKE "Test."',
            '@news "Shared news" WHEN ' + condition,
        ]);
        expect(() => compileLady('story.ldy2', input))
            .toThrow(/News conditions cannot use player-specific references/);
        expect(() => compileLady('story.ldy2', input)).toThrow(/story\.ldy2:\d+:\d+:/);
    });

    test.each(['{name}', '{he}', '{him}', '{his}', '{He}', '{Him}', '{His}', '{sender}', '{note}'])(
        'rejects player token %s in news text', token => {
            const input = bare(['@news "Shared ' + token + '"']);
            expect(() => compileLady('story.ldy2', input))
                .toThrow(/News text only allows \{day\} and \{holder:<stamp>\}/);
        },
    );

    test('renders holder tokens with sanitized claimant names and shared text rules', () => {
        expect(substitute('By {holder:patron} on day {day}', {
            day: 7,
            holder: stamp => stamp === 'patron' ? ' Aldric ' : '',
        })).toBe('By Aldric on day 7');
        expect(substitute('By {holder:patron}.', { holder: () => '' })).toBe('By .');
        expect(substitute('{holder:patron}', { holder: () => '`2Evil{name}' })).toBe('2Evilname');
        expect(validateSubstitutions('Hello {holder:patron}', { stamps: ['patron'] })).toBeUndefined();
        expect(validateSubstitutions('Hello {holder:missing}', { stamps: ['patron'] }))
            .toContain('Unknown stamp missing');
        expect(validateSubstitutions('Hello {name}', {
            allowPlayerTokens: false, stamps: [], label: 'News',
        })).toContain('News text only allows');
    });
});

describe('beacons', () => {
    let realm: string;
    let runtime: string;

    beforeEach(() => {
        realm = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-beacons-'));
        runtime = path.join(realm, 'runtime');
    });

    afterEach(() => fs.rmSync(realm, { recursive: true, force: true }));

    function writeRelease(name: string, source: string): ModSelection {
        const dir = path.join(runtime, 'mods', 'packages', name, '1.0.0');
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, name + '.ldy2');
        fs.writeFileSync(file, source);
        return { path: file };
    }

    const beaconSource = (targets: string[] = [], install: string[] = []): string => [
        '@verreq 500', '@#INSTALL', '@eventname "Beacon"', '@authid test.beacon',
        '@version 1.0.0', '@stateversion 1',
        ...install,
        ...targets,
        '@#PARCEL',
        '@display',
        'A parcel for {name} from {sender}: {note}',
        '@enddisplay',
        '@menu DEFAULT L',
        '  @option T "Take it" DO',
        '    @beacon "Note for {name}"',
        '    @result "Taken."',
        '  @end',
        '  @option L "Leave" EXIT',
        '@endmenu',
    ].join('\n');

    test('compiles beacon effects, receive targets, tokens and the beacon condition', () => {
        const manifest = compileLady('story.ldy2', beaconSource([
            '@target TOWN.ENTER send DO',
            '  @beacon "From {name}: {his} parcel"',
            '@end',
            '@target TOWN.ENTER find RECEIVE PARCEL LIMIT 2 WEIGHT 3 FROM FOREST WHEN NOT &beacon',
            '@stats "Waiting" WHEN &beacon',
        ]));
        expect(manifest.hooks?.[0]).toEqual({
            id: 'send', on: 'town.enter', kind: 'observe',
            effects: [{ beacon: 'From {name}: {his} parcel' }],
        });
        expect(manifest.hooks?.[1]).toEqual({
            id: 'find', on: 'town.enter', kind: 'receive', scene: 'parcel',
            limit: { perCharacterDay: 2 }, weight: 3, place: 'forest',
            when: { not: { beacon: true } },
        });
        expect(manifest.scenes?.parcel.choices[0]).toMatchObject({
            effects: [{ beacon: 'Note for {name}' }],
        });
        expect(manifest.grants).toEqual(['scene', 'world']);
    });

    test.each([
        ['CHANCE on RECEIVE', '@target TOWN.ENTER find RECEIVE PARCEL CHANCE 50',
            /RECEIVE does not accept CHANCE/],
        ['RECEIVE on an observe-only hook', '@target CHARACTER.DIED find RECEIVE PARCEL',
            /Hook character\.died is observe only and cannot receive beacons/],
        ['unknown receive scene', '@target TOWN.ENTER find RECEIVE ABSENT',
            /Unknown scene absent/],
        ['a FROM filter on a non-enter hook', '@target FOREST.VICTORY find RECEIVE PARCEL FROM TOWN',
            /FROM filters an enter hook/],
    ] as const)('rejects invalid receive targets (%s)', (_name, target, error) => {
        expect(() => compileLady('story.ldy2', beaconSource([target]))).toThrow(error);
    });

    test.each([
        ['an empty note', '""'],
        ['a note above two hundred characters', '"' + 'N'.repeat(201) + '"'],
    ] as const)('rejects a beacon note that is %s', (_name, note) => {
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Beacon"', '@authid test.beacon',
            '@version 1.0.0', '@stateversion 1',
            '@target TOWN.ENTER send DO',
            '  @beacon ' + note,
            '@end',
        ].join('\n');
        expect(() => compileLady('story.ldy2', source))
            .toThrow(/Beacon note must be 1 through 200 characters/);
    });

    test('rejects backticks in a beacon note with a source location', () => {
        const source = [
            '@verreq 500', '@#INSTALL', '@eventname "Beacon"', '@authid test.beacon',
            '@version 1.0.0', '@stateversion 1',
            '@target TOWN.ENTER send DO',
            '  @beacon "`cNot markup"',
            '@end',
        ].join('\n');
        expect(() => compileLady('story.ldy2', source))
            .toThrow(/story\.ldy2:\d+:\d+: Text must not contain backticks or control characters/);
    });

    test('derives the world grant from beacon effects and conditions', () => {
        expect(compileLady('story.ldy2', beaconSource([
            '@target TOWN.ENTER send DO',
            '  @beacon "A note."',
            '@end',
        ])).grants).toEqual(['scene', 'world']);
        expect(compileLady('story.ldy2', beaconSource([
            '@stats "Waiting" WHEN &beacon',
        ])).grants).toEqual(['scene', 'world']);
    });

    test('lists receive bindings in explain output', () => {
        const release = writeRelease('sample.receive', beaconSource([
            '@target TOWN.ENTER find RECEIVE PARCEL LIMIT 2',
        ]));
        const registry = loadRegistry(project, { format: 1, mods: [release] });
        expect(explainHook(registry, 'town.enter', 'ansi').join('\n')).toContain(
            'test.beacon/find -> receive scene parcel, weight 1, text prompt, no package filter, '
            + 'up to 2 per character per day, requires a beacon from another player',
        );
    });

    test('summarizes beacon effects in observe listings', () => {
        const release = writeRelease('sample.beacon-send', beaconSource([
            '@target TOWN.ENTER send DO',
            '  @beacon "A note."',
            '@end',
        ]));
        const registry = loadRegistry(project, { format: 1, mods: [release] });
        expect(explainHook(registry, 'town.enter', 'ansi').join('\n'))
            .toContain('test.beacon/send -> observe beacon "A note."');
    });
});
