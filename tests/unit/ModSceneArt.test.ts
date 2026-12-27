import { modRipPanel, parseAnsiSceneArt, parseRipSceneArt } from '@lordts/core/mods/ScenePresentation';
import { getRipSectionDimensions } from '@lordts/core/io/RipSupport';

describe('mod terminal artwork', () => {
    test('translates ANSI foregrounds and bold without emitting raw controls from the file', () => {
        expect(parseAnsiSceneArt(Buffer.from('\x1b[1;33mHart\x1b[22;36m Well\n\x1b[0mDone')))
            .toEqual({ width: 9, lines: ['`7`$Hart`3 Well`7', '`3`7Done`7'] });
    });

    test.each(['\x1b[2J', '\x1b[50m', '`c', 'a\rb', 'a\u2028b'])('rejects unsafe ANSI art (%#)', art => {
        expect(() => parseAnsiSceneArt(Buffer.from(art))).toThrow();
    });

    test.each(['!|1U00000000000000<>Quit<>Q', '!|w030E241100', '!|*', '!|Iload', '!|L000000ZZ', '!|c10'])(
        'rejects non-drawing commands and out-of-bounds graphics (%s)', art => {
            expect(() => parseRipSceneArt(Buffer.from(art))).toThrow();
        },
    );

    test('keeps the default RIP panel output unchanged', () => {
        const art = parseRipSceneArt(Buffer.from('!|c06|L00000Z0Z\n'));
        expect(modRipPanel(art, ['A', 'N'])).toEqual([
            '!|1K|*|W00|Y00000100',
            '!|c06|L00000Z0Z',
            '!|c06|R0F2XHC8J',
            '!|1B1E0G020QPE03080F0F080700000F0700001E',
            '!|1U788T00000000<>A<>A',
            '!|1U968T00000000<>N<>N',
            '!|w030E241100|#|#|#',
        ]);
        expect(modRipPanel(art, ['\r'])).toEqual([
            '!|1K|*|W00|Y00000100',
            '!|c06|L00000Z0Z',
            '!|c06|R0F2XHC8J',
            '!|1B1E0G020QPE03080F0F080700000F0700001E',
            '!|1U878T00000000<>Next<>^M',
            '!|w030E241100|#|#|#',
        ]);
    });

    test('generates only the buttons for the current prompt and uses a readable terminal viewport', () => {
        const art = parseRipSceneArt(Buffer.from('!|c06|L00000Z0Z\n'));
        const prompt = modRipPanel(art, ['A', 'N']);
        const result = modRipPanel(art, ['\r']);
        expect(getRipSectionDimensions(prompt)).toEqual({ rows: 24, cols: 73, reset: true });
        expect(prompt.join('\n')).toContain('<>A<>A');
        expect(result.join('\n')).toContain('<>Next<>^M');
        expect(result.join('\n')).not.toContain('<>A<>A');
    });

    test('accepts ANSI art up to 24 rows by 78 columns', () => {
        const large = parseAnsiSceneArt(Buffer.from(Array.from({ length: 24 }, () => 'x'.repeat(78)).join('\n')));
        expect(large.width).toBe(78);
        expect(large.lines).toHaveLength(24);
        expect(() => parseAnsiSceneArt(Buffer.from(Array.from({ length: 25 }, () => 'x').join('\n'))))
            .toThrow('ANSI artwork may have up to 24 rows');
        expect(() => parseAnsiSceneArt(Buffer.from('x'.repeat(79))))
            .toThrow('ANSI artwork must be 1 to 78 columns wide');
    });

    test('validates RIP drawing bounds against the declared panel height', () => {
        const tallLine = Buffer.from('!|c06|L00005A5A\n');
        expect(() => parseRipSceneArt(tallLine)).toThrow('640 x 104');
        expect(parseRipSceneArt(tallLine, 'tall')).toEqual(['!|c06|L00005A5A']);
        expect(() => parseRipSceneArt(Buffer.from('!|c06|L00005G5G\n'), 'tall'))
            .toThrow('640 x 196');
    });

    test('builds the tall RIP panel with artwork, buttons and text window inside 25 text rows', () => {
        const art = parseRipSceneArt(Buffer.from('!|c06|L00005A5A\n'), 'tall');
        const panel = modRipPanel(art, ['A', '\r'], 'tall');
        expect(panel).toEqual([
            '!|1K|*|W00|Y00000100',
            '!|c06|L00005A5A',
            '!|c06|R0F66HC9P',
            '!|1B1E0G020QPE03080F0F080700000F0700001E',
            '!|1U785L00000000<>A<>A',
            '!|1U965L00000000<>Next<>^M',
            '!|w030G240O02|#|#|#',
        ]);
        expect(getRipSectionDimensions(panel)).toEqual({ rows: 9, cols: 73, reset: true });
    });
});
