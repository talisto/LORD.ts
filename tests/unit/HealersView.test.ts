import { Healers } from '@lordts/core/locations/Healers';
import type IO from '@lordts/core/io/IO';
import type Player from '@lordts/core/Player';
import type { UiMode } from '@lordts/core/types';

describe('Healer prompt views', () => {
    function create() {
        const io = {
            sclrscr: jest.fn(),
            showTxt: jest.fn(),
            showRip: jest.fn(),
            sln: jest.fn(),
            lln: jest.fn(),
            lw: jest.fn(),
            commandPrompt: jest.fn(),
            getstr: jest.fn(),
            emitPrompt: jest.fn(),
            withViewOutput: jest.fn(async (fn: () => unknown) => await fn()),
        };
        const player = { hp: 10, hp_max: 20, gold: 1000, level: 1 };
        const uiMode = { mode: 'modern', lastScreen: '' } as UiMode;
        const healers = new Healers(io as unknown as IO, player as unknown as Player, uiMode);
        return { io, player, healers };
    }

    function answerWith(io: { commandPrompt: jest.Mock; emitPrompt: jest.Mock }, answers: string[]) {
        io.commandPrompt.mockImplementation((promptId?: string, options?: unknown[], _echo?: boolean, view?: unknown) => {
            if (promptId !== undefined && options !== undefined) {
                io.emitPrompt(promptId, options, undefined, undefined, view);
            }
            return Promise.resolve(answers.shift());
        });
    }

    test('menu and amount prompts include balances and prices', async () => {
        const { io, healers } = create();
        answerWith(io, ['C', 'R']);
        io.getstr.mockResolvedValue('5');

        await healers.run();

        const amount = io.emitPrompt.mock.calls.find((call: unknown[]) => call[0] === 'heal_amount');
        expect(amount?.[4]).toMatchObject({
            kind: 'healer', complete: true,
            data: { phase: 'heal_amount', hp: 10, hpMax: 20, gold: 1000, price: 5 },
        });
        const menus = io.emitPrompt.mock.calls.filter((call: unknown[]) => call[0] === 'healers_menu');
        expect(menus).toHaveLength(2);
        expect(menus[0][4]).toMatchObject({ data: { phase: 'healers_menu', hp: 10, gold: 1000 } });
        expect(menus[1][4]).toMatchObject({
            kind: 'healer', complete: true,
            lines: [{ role: 'result', text: 'Done!' }],
            data: {
                phase: 'healers_menu', hp: 15, hpMax: 20, gold: 975, price: 5,
                receipt: { operation: 'heal', healed: 5, cost: 25 },
            },
        });
    });

    test('refusals carry the original line without an applied amount', async () => {
        const { io, healers } = create();
        answerWith(io, ['C', 'R']);
        io.getstr.mockResolvedValue('11');

        await healers.run();

        const menu = io.emitPrompt.mock.calls.filter((call: unknown[]) => call[0] === 'healers_menu').at(-1);
        expect(menu?.[4]).toMatchObject({
            lines: [{ role: 'result', text: '"It would be deadly to over heal yourself!!"' }],
            data: {
                phase: 'healers_menu', hp: 10, gold: 1000,
                receipt: { operation: 'heal', refused: true },
            },
        });
        expect(menu?.[4].data.receipt.healed).toBeUndefined();
        expect(menu?.[4].data.receipt.cost).toBeUndefined();
    });
});
