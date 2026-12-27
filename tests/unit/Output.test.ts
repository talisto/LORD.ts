import { Output } from '@lordts/core/io/Output';
import { Lazy } from '@lordts/util/Lazy';
import type { ISession, Connection } from '@lordts/core/types';

describe('Output', () => {
    let mockSession: ISession;
    let mockConnection: Connection;
    let output: Output;
    let printSpy: jest.Mock;
    let clearSpy: jest.Mock;

    beforeEach(() => {
        printSpy = jest.fn();
        clearSpy = jest.fn();
        mockSession = {
            print: printSpy,
            println: jest.fn(),
            inkey: jest.fn().mockReturnValue(undefined),
            clear: clearSpy,
            rows: 24,
            cols: 80,
            attr: { value: 0x07 } // default CGA attribute (white on black)
        } as unknown as ISession;

        mockConnection = {
            supportsRip: false,
            remoteIp: '127.0.0.1',
            node: 1
        } as Connection;

        const mockContext: any = {
            io: null,
            fileUtils: {},
            settings: {},
            ver: '4.07',
            user: { username: 'testuser' },
            baseDir: '/test',
            _shared: {},
            _uiMode: { mode: 'ansi', lastScreen: '' },
            player: {},
            mail: {},
            state: {},
            log: {},
            dailyMaint: {},
            onlineBattle: {},
            marriage: {},
            igm: undefined,
            storage: {}
        };

        output = new Output(
            mockContext.io,
            mockContext._uiMode,
            mockContext.fileUtils,
            mockContext.settings,
            mockContext.ver,
            mockSession,
            mockContext.user,
            mockConnection,
            mockContext.baseDir,
            mockContext._shared,
            new Lazy(() => mockContext.player),
            new Lazy(() => mockContext.mail),
            new Lazy(() => mockContext.state),
            new Lazy(() => mockContext.log),
            new Lazy(() => mockContext.dailyMaint),
            new Lazy(() => mockContext.onlineBattle),
            new Lazy(() => mockContext.marriage),
            new Lazy(() => mockContext.igm),
            new Lazy(() => mockContext.storage)
        );
    });

    describe('constructor', () => {
        test('initializes with default values', () => {
            expect(output.curcolnum).toBe(1);
            expect(output.curlinenum).toBe(1);
            expect(output.morechk).toBe(true);
        });
    });

    describe('sw()', () => {
        test('does nothing for empty string', () => {
            output.sw('');
            expect(printSpy).not.toHaveBeenCalled();
        });

        test('prints string and updates column number', () => {
            output.sw('hello');
            expect(printSpy).toHaveBeenCalledWith('hello');
            expect(output.curcolnum).toBe(6); // 1 + 5
        });

        test('resets column to 1 on newline', () => {
            output.sw('test');
            expect(output.curcolnum).toBe(5);
            output.sw('\r\n');
            expect(output.curcolnum).toBe(1);
        });

        test('newline does not add to column count', () => {
            output.curcolnum = 10;
            output.sw('\r\n');
            expect(output.curcolnum).toBe(1);
        });
    });

    describe('foreground()', () => {
        test('sets foreground color using ANSI codes', () => {
            output.foreground(2); // green
            expect(printSpy).toHaveBeenCalled();
            const call = printSpy.mock.calls[0][0];
            expect(call).toContain('\x1b['); // ANSI escape sequence
        });
    });

    describe('background()', () => {
        test('sets background color using ANSI codes', () => {
            output.background(1); // blue bg
            expect(printSpy).toHaveBeenCalled();
            const call = printSpy.mock.calls[0][0];
            expect(call).toContain('\x1b['); // ANSI escape sequence
        });
    });

    describe('flush()', () => {
        test('does not throw', () => {
            expect(() => output.flush()).not.toThrow();
        });
    });

    describe('sclrscr()', () => {
        test('clears screen and resets cursor', () => {
            output.sclrscr();
            expect(output.curcolnum).toBe(1);
            expect(output.curlinenum).toBe(1);
            expect(clearSpy).toHaveBeenCalled();
        });
    });

    describe('rip getter/setter', () => {
        test('returns uiMode.mode rip state', () => {
            expect(output.rip).toBe(false);
        });
    });

    describe('lastrip getter/setter', () => {
        test('returns uiMode.lastScreen', () => {
            expect(output.lastrip).toBe('');
        });

        test('sets uiMode.lastScreen', () => {
            output.lastrip = 'test_screen';
            expect(output.lastrip).toBe('test_screen');
        });
    });

    describe('showRip()', () => {
        test('does not clear the raw terminal after inline RIP output', async () => {
            (output as unknown as { _uiMode: { mode: string } })._uiMode.mode = 'rip';
            (output as unknown as { _shared: { ripindex: Record<string, string[]> } })._shared.ripindex = {
                LOGON: [
                    '!|1K|*|w0000000000',
                    '!|#|#|#',
                ],
            };

            await output.showRip('LOGON');

            expect(clearSpy).not.toHaveBeenCalled();
            expect(printSpy).toHaveBeenCalledWith('!|1K|*|w0000000000');
        });

        test('modern mode suppresses RIP art', async () => {
            (output as unknown as { _uiMode: { mode: string } })._uiMode.mode = 'modern';
            (output as unknown as { _shared: { ripindex: Record<string, string[]> } })._shared.ripindex = {
                LOGON: ['!|1K|*|w0000000000'],
            };

            await output.showRip('LOGON');

            expect(printSpy).not.toHaveBeenCalled();
        });
    });

    describe('showBuffer()', () => {
        test('nonstop prints every line without paging prompts', async () => {
            const getkey = jest.fn();
            const emitPrompt = jest.fn();
            output.io = { getkey, emitPrompt } as never;
            const lines = Array.from({ length: 40 }, (_, i) => '  Line ' + i);

            await output.showBuffer(lines.join('\n'), false, false, true);

            expect(getkey).not.toHaveBeenCalled();
            expect(emitPrompt).not.toHaveBeenCalled();
            const printed = printSpy.mock.calls.map(call => call[0]).join('');
            expect(printed).toContain('Line 0');
            expect(printed).toContain('Line 39');
        });
    });

    describe('showTxt() in modern mode', () => {
        test('keeps plain prose from art-only story sections and drops the art', async () => {
            (output as unknown as { _uiMode: { mode: string } })._uiMode.mode = 'modern';
            (output as unknown as { _shared: { txtindex: Record<string, string[]> } })._shared.txtindex = {
                OLIVIA: ['\x1b[1;35m███\x1b[0mYou sit next to the head ███', '<More>'],
                BANK: ['████ BANK ART ████'],
            };

            await output.showTxt('OLIVIA');
            const printed = printSpy.mock.calls.map(call => call[0]).join('');
            expect(printed).toContain('You sit next to the head');
            expect(printed).not.toContain('█');

            printSpy.mockClear();
            await output.showTxt('BANK');
            expect(printSpy).not.toHaveBeenCalled();
        });

        test('joins pre-wrapped trainer level prose into one Modern line while legacy keeps it split', async () => {
            (output as unknown as { _uiMode: { mode: string } })._uiMode.mode = 'modern';
            (output as unknown as { _shared: { txtindex: Record<string, string[]> } })._shared.txtindex = {
                LEVEL1MALE: ['  "Hello there, traveler.', '  Continue your journey."'],
            };
            output.morechk = false;

            await output.showTxt('LEVEL1MALE');
            const modern = printSpy.mock.calls.map(call => call[0]).join('');
            expect(modern).toContain('  "Hello there, traveler. Continue your journey."\r\n');
            expect(modern).not.toContain('traveler.\r\n');

            printSpy.mockClear();
            (output as unknown as { _uiMode: { mode: string } })._uiMode.mode = 'ansi';
            await output.showTxt('LEVEL1MALE');
            const legacy = printSpy.mock.calls.map(call => call[0]).join('');
            expect(legacy).toContain('  "Hello there, traveler.\r\n');
            expect(legacy).toContain('  Continue your journey."\r\n');
        });
    });

    describe('Modern line wrapping', () => {
        const longLine = 'Are you sure you want to announce something?  It will appear to EVERYONE in the daily happenings.';

        beforeEach(() => {
            mockSession.cols = 40;
            output.morechk = false;
        });

        test('sln leaves prose unwrapped in Modern mode and keeps legacy wrapping', async () => {
            const mode = (output as unknown as { _uiMode: { mode: string } })._uiMode;
            mode.mode = 'modern';
            await output.sln(longLine);
            const modern = printSpy.mock.calls.map(call => call[0]).join('');
            expect(modern).toBe('  ' + longLine + '\r\n');

            printSpy.mockClear();
            mode.mode = 'ansi';
            await output.sln(longLine);
            const legacy = printSpy.mock.calls.map(call => call[0]).join('');
            expect(legacy).not.toContain(longLine);
            expect(legacy.split('\r\n').filter(Boolean).length).toBeGreaterThan(1);
        });

        test('lln leaves prose unwrapped in Modern mode and keeps legacy wrapping', async () => {
            const mode = (output as unknown as { _uiMode: { mode: string } })._uiMode;
            mode.mode = 'modern';
            await output.lln(longLine);
            const modern = printSpy.mock.calls.map(call => call[0]).join('');
            expect(modern).toContain(longLine);

            printSpy.mockClear();
            mode.mode = 'ansi';
            await output.lln(longLine);
            const legacy = printSpy.mock.calls.map(call => call[0]).join('');
            expect(legacy).not.toContain(longLine);
            expect(legacy.split('\r\n').filter(Boolean).length).toBeGreaterThan(1);
        });

        test('lln still expands explicit backtick newlines in Modern mode', async () => {
            (output as unknown as { _uiMode: { mode: string } })._uiMode.mode = 'modern';
            await output.lln('`2First line`nSecond line');
            const printed = printSpy.mock.calls.map(call => call[0]).join('');
            expect(printed).toContain('First line');
            expect(printed).toContain('Second line');
            expect(printed.split('\r\n').filter(line => line.includes('First line')).length).toBe(1);
            expect(printed).toMatch(/First line\r\n/);
        });
    });
});
