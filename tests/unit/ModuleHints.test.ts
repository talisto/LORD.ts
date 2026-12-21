import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadModuleHints, MODULE_HINTS_FILE, validateModuleHints } from '@lordts/igm/ModuleHints';

const valid = {
    version: 1,
    title: 'The Crystal Caverns',
    portrait: 'img/portraits/dragon.png',
    paragraph: 'A voice echoes from the dark.',
    prompts: {
        battle: {
            paragraph: 'Crystals hum as the guardian wakes.',
            choices: [
                { key: 'A', label: 'Strike the crystal guardian' },
                { key: 'R', label: 'Sprint for the entrance' },
            ],
        },
        tribute: { amount: { label: 'Offer gold', placeholder: 'How much?', help: 'Enter a number.' } },
    },
};

describe('ModuleHints', () => {
    test('validates declarative fields and ignores unknown keys', () => {
        const hints = validateModuleHints({
            ...valid,
            portrait: '/img/portraits/dragon.png',
            ignored: 'not forwarded',
        });
        expect(hints).toMatchObject({
            version: 1,
            title: 'The Crystal Caverns',
            portrait: 'img/portraits/dragon.png',
            paragraph: 'A voice echoes from the dark.',
        });
        expect('ignored' in (hints || {})).toBe(false);
        expect(hints?.prompts?.battle.choices).toEqual(valid.prompts.battle.choices);
        expect(validateModuleHints(valid)).toEqual(hints);
    });

    test('rejects unknown versions, unsafe assets, bad keys and oversized values', () => {
        expect(validateModuleHints(null)).toBeUndefined();
        expect(validateModuleHints({ ...valid, version: 2 })).toBeUndefined();
        expect(validateModuleHints({ ...valid, title: 'x'.repeat(81) })).toBeUndefined();
        expect(validateModuleHints({ ...valid, paragraph: 'x'.repeat(481) })).toBeUndefined();
        for (const portrait of [
            'https://example.com/a.png', 'img/../secret.png', 'img/x.svg',
            'img/x.png?x=1', '/etc/passwd', 'img/x.gif',
        ]) {
            expect(validateModuleHints({ ...valid, portrait })).toBeUndefined();
        }
        expect(validateModuleHints({ ...valid, prompts: [] })).toBeUndefined();
        expect(validateModuleHints(JSON.parse('{"version":1,"prompts":{"__proto__":{"paragraph":"x"}}}'))).toBeUndefined();
        expect(validateModuleHints({
            ...valid,
            prompts: { battle: { choices: [{ key: 'A', label: 'One' }, { key: 'A', label: 'Two' }] } },
        })).toBeUndefined();
        expect(validateModuleHints({ ...valid, prompts: { battle: { choices: [] } } })).toBeUndefined();
        expect(validateModuleHints({ ...valid, prompts: { bad: { amount: {} } } })).toBeUndefined();
        expect(validateModuleHints({ ...valid, prompts: { bad: { choices: [{ key: '\u0007', label: 'Bell' }] } } })).toBeUndefined();
        expect(validateModuleHints({
            ...valid,
            prompts: { good: { paragraph: 'ok' }, 'bad key!': { paragraph: 'nope' } },
        })).toBeUndefined();
    });

    test('ships validated hints for every player-facing IGM', () => {
        const igmDir = path.resolve(__dirname, '..', '..', 'igm');
        const bundled = [
            'aratime', 'barak', 'felicity', 'freeworld2', 'gravyard', 'lordcave',
            'lotto', 'oorphans', 'outhouse', 'sandbar', 'teamlord', 'violet',
        ];
        const onDisk = fs.readdirSync(igmDir).filter(name => {
            const dir = path.join(igmDir, name);
            return fs.statSync(dir).isDirectory();
        });
        expect(onDisk.filter(name => fs.existsSync(path.join(igmDir, name, MODULE_HINTS_FILE))).sort())
            .toEqual([...bundled].sort());
        for (const name of bundled) {
            const modulePath = path.join(igmDir, name, `${name}.ts`);
            const hints = loadModuleHints(modulePath);
            expect(hints?.title).toBeTruthy();
            expect(hints?.paragraph).toBeTruthy();
            expect(hints?.portrait).toBeUndefined();
            expect(Object.keys(hints?.prompts || {}).length).toBeGreaterThan(0);
        }
    });

    test('loads hints.json beside a module and ignores missing or invalid files', () => {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-hints-'));
        try {
            const modulePath = path.join(tmp, 'sample.ts');
            expect(loadModuleHints(modulePath)).toBeUndefined();
            fs.writeFileSync(path.join(tmp, MODULE_HINTS_FILE), JSON.stringify(valid), 'utf8');
            expect(loadModuleHints(modulePath)?.title).toBe('The Crystal Caverns');
            fs.writeFileSync(path.join(tmp, MODULE_HINTS_FILE), '{"version":9}', 'utf8');
            expect(loadModuleHints(modulePath)).toBeUndefined();
            fs.writeFileSync(path.join(tmp, MODULE_HINTS_FILE), '{not json', 'utf8');
            expect(loadModuleHints(modulePath)).toBeUndefined();
            fs.writeFileSync(path.join(tmp, MODULE_HINTS_FILE), 'x'.repeat(65 * 1024), 'utf8');
            expect(loadModuleHints(modulePath)).toBeUndefined();
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    });
});
