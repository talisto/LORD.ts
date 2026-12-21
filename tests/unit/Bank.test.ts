import { Bank } from '@lordts/core/locations/Bank';
import { Lazy } from '@lordts/util/Lazy';

describe('Bank', () => {
    let mockContext: any;
    let bank: any;

    beforeEach(() => {
        mockContext = {
            io: {
                sclrscr: jest.fn(),
                showRip: jest.fn(),
                showTxt: jest.fn(),
                sln: jest.fn(),
                lw: jest.fn(),
                lln: jest.fn(),
                foreground: jest.fn(),
                commandPrompt: jest.fn(),
                getkey: jest.fn(),
                getstr: jest.fn(),
                emitPrompt: jest.fn(),
                divider: jest.fn(() => '-------------------------------------'),
                withViewOutput: jest.fn(async (fn: () => unknown) => await fn()),
            },
            settings: {},
            uiMode: { mode: 'ansi', lastScreen: '' },
            player: {
                gold: 1000,
                bank: 5000,
                sex: 'M'
            },
            mail: {},
            ldyManager: { runLeaveBankEvent: jest.fn().mockResolvedValue('ok') },
        };

        bank = new Bank(
            mockContext.io,
            mockContext.settings,
            mockContext.uiMode,
            new Lazy(() => mockContext.player),
            new Lazy(() => mockContext.mail),
            new Lazy(() => mockContext.ldyManager),
        );
    });

    describe('menu', () => {
        test('should display bank menu', () => {
            bank.menu();
            expect(mockContext.io.sclrscr).toHaveBeenCalled();
            expect(mockContext.io.showTxt).toHaveBeenCalledWith('BANK');
        });

        test('should display rip menu if rip is enabled', () => {
            mockContext.uiMode.mode = 'rip';
            bank = new Bank(
                mockContext.io,
                mockContext.settings,
                mockContext.uiMode,
                new Lazy(() => mockContext.player),
                new Lazy(() => mockContext.mail),
                new Lazy(() => mockContext.ldyManager),
            );
            bank.menu();
            expect(mockContext.io.sclrscr).toHaveBeenCalled();
            expect(mockContext.io.showRip).toHaveBeenCalledWith('BANK');
        });
    });

    describe('prompt', () => {
        test('should display bank prompt', async () => {
            await bank.prompt();
            expect(mockContext.io.lw).toHaveBeenCalledWith('`2Gold In Hand: `01,000', 2);
            expect(mockContext.io.lln).toHaveBeenCalledWith('`2Gold In Bank: `05,000');
            expect(mockContext.io.lln).toHaveBeenCalledWith('`5The Bank `8(W,D,R,T,Q)  (? for menu)');
            const view = mockContext.io.emitPrompt.mock.calls.at(-1)?.[4];
            expect(view).toMatchObject({
                kind: 'bank', complete: true,
                data: { phase: 'bank_menu', hand: 1000, bank: 5000 },
            });
        });

        test('deposit emits a receipt with exact balances and the result line', async () => {
            mockContext.uiMode.mode = 'modern';
            mockContext.io.getstr.mockResolvedValue('250');
            await bank._deposit();
            const view = mockContext.io.emitPrompt.mock.calls.at(-1)?.[4];
            expect(view).toMatchObject({
                kind: 'bank', complete: true,
                lines: [{ role: 'result', text: 'Done! 250 deposited.' }],
                data: {
                    phase: 'bank_menu', hand: 750, bank: 5250,
                    receipt: { operation: 'deposit', applied: 250 },
                },
            });
            expect(mockContext.io.emitPrompt.mock.calls.at(-1)?.[0]).toBe('bank_menu');
        });

        test('a refused withdrawal exposes no applied amount', async () => {
            mockContext.uiMode.mode = 'modern';
            mockContext.io.getstr.mockResolvedValue('9999');
            await bank._withdraw();
            const view = mockContext.io.emitPrompt.mock.calls.at(-1)?.[4];
            expect(view).toMatchObject({
                kind: 'bank', complete: true,
                data: {
                    phase: 'bank_menu', hand: 1000, bank: 5000,
                    receipt: { operation: 'withdraw', refused: true },
                },
            });
            expect(view.data.receipt.applied).toBeUndefined();
        });

        test('a canceled transfer reopens the bank menu with its result line', async () => {
            mockContext.uiMode.mode = 'modern';
            mockContext.settings.transfers_on = true;
            mockContext.io.getstr.mockResolvedValue('0');
            await bank._transfer();
            expect(mockContext.io.emitPrompt.mock.calls.at(-1)?.[0]).toBe('bank_menu');
            const view = mockContext.io.emitPrompt.mock.calls.at(-1)?.[4];
            expect(view).toMatchObject({
                kind: 'bank', complete: true,
                lines: [{ role: 'result', text: '"Okay. Maybe some other time."' }],
                data: {
                    phase: 'bank_menu', hand: 1000, bank: 5000,
                    receipt: { operation: 'transfer', applied: 0 },
                },
            });
        });
    });
});
