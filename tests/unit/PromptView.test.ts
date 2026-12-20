import { GameEvents } from '@lordts/core/GameEvents';
import { Blackjack } from '@lordts/core/locations/Blackjack';
import OnlineBattle from '@lordts/core/OnlineBattle';
import { Lazy } from '@lordts/util/Lazy';
import type { BlackjackViewData, ModuleEvent, PromptEvent, PromptViewInput } from '@lordts/core/GameEvents';
import type Player from '@lordts/core/Player';
import type IO from '@lordts/core/io/IO';
import type { LoadedPlayerRecord, MonsterStats, Settings, UiMode } from '@lordts/core/types';

const viewInput: PromptViewInput = {
    kind: 'blackjack',
    complete: false,
    data: {
        phase: 'blackjack_bet',
        gold: 850,
        bet: 0,
        minBet: 200,
        maxBet: 1000,
        dealer: { cards: [], total: null, revealed: false },
        hands: [],
        activeHand: 0,
    },
};

describe('Prompt view negotiation', () => {
    test('views are attached only when negotiated and in modern mode', () => {
        const events: PromptEvent[] = [];
        const uiMode = { mode: 'modern', lastScreen: '', viewsEnabled: true };
        const emitter = new GameEvents(uiMode);
        emitter.on(event => {
            if (event.category === 'prompt') events.push(event);
        });

        emitter.emitPrompt('blackjack_bet', [], 'number', '200', viewInput);
        emitter.emitPrompt('blackjack_bet', [], 'number', '200', viewInput);
        expect(events[0].view).toMatchObject({
            version: 1, serial: 1, source: 'core', kind: 'blackjack', complete: false,
            data: { phase: 'blackjack_bet', gold: 850 },
        });
        expect(events[1].view?.serial).toBe(2);

        uiMode.mode = 'ansi';
        emitter.emitPrompt('blackjack_bet', [], 'number', '200', viewInput);
        expect(events[2].view).toBeUndefined();

        uiMode.mode = 'modern';
        uiMode.viewsEnabled = false;
        emitter.emitPrompt('blackjack_bet', [], 'number', '200', viewInput);
        expect(events[3].view).toBeUndefined();
        expect(events[3].promptId).toBe('blackjack_bet');
    });

    test('clients without a negotiated view keep the original prompt event', () => {
        const events: PromptEvent[] = [];
        const emitter = new GameEvents();
        emitter.on(event => {
            if (event.category === 'prompt') events.push(event);
        });
        emitter.emitPrompt('main_menu', [{ key: 'F', label: 'Forest' }]);
        expect(events[0]).toEqual({
            category: 'prompt',
            event: 'menu',
            promptId: 'main_menu',
            options: [{ key: 'F', label: 'Forest' }],
            timestamp: expect.any(String),
        });
    });
});

describe('Complete view coverage', () => {
    const bankView: PromptViewInput = {
        kind: 'bank',
        complete: true,
        data: { phase: 'bank_menu', hand: 600, bank: 2550 },
    };

    test('switching back from terminal mode preserves unreviewed output', () => {
        const mode = { mode: 'modern', viewsEnabled: true };
        const emitter = new GameEvents(mode);
        const events: PromptEvent[] = [];
        emitter.on(event => {
            if (event.category === 'prompt') events.push(event);
        });
        emitter.enableCoverage();
        const prompt = () => emitter.emitPrompt('bank_menu', [], undefined, undefined, bankView);
        prompt();
        mode.mode = 'rip';
        emitter.observeOutput('Terminal message');
        mode.mode = 'modern';
        prompt();
        prompt();
        expect(events.map(event => event.view?.complete)).toEqual([false, false, true]);
    });

    test('complete views require enabled coverage and accounted output', async () => {
        const events: PromptEvent[] = [];
        const emitter = new GameEvents({ mode: 'modern', viewsEnabled: true });
        emitter.on(event => {
            if (event.category === 'prompt') events.push(event);
        });
        const lastView = () => events[events.length - 1]?.view;

        emitter.emitPrompt('bank_menu', [], undefined, undefined, bankView);
        expect(lastView()?.kind).toBe('bank');
        expect(lastView()?.complete).toBe(false);

        emitter.enableCoverage();
        emitter.observeOutput('Unexpected line');
        emitter.emitPrompt('bank_menu', [], undefined, undefined, bankView);
        expect(lastView()?.complete).toBe(false);

        await emitter.withViewOutput(async () => {
            emitter.observeOutput('  Gold In Hand: 600');
            await Promise.resolve();
            emitter.observeOutput('\r\n');
        });
        emitter.emitPrompt('bank_menu', [], undefined, undefined, bankView);
        expect(lastView()?.complete).toBe(true);

        await emitter.withFieldEcho(async () => {
            emitter.observeOutput('250', true);
        });
        emitter.emitPrompt('bank_menu', [], undefined, undefined, bankView);
        expect(lastView()?.complete).toBe(true);

        emitter.observeOutput('Unexpected line');
        emitter.emitPrompt('bank_menu', [], undefined, undefined, bankView);
        expect(lastView()?.complete).toBe(false);

        emitter.observeOutput('x'.repeat(9000));
        emitter.emitPrompt('bank_menu', [], undefined, undefined, bankView);
        expect(lastView()?.complete).toBe(false);

        await emitter.withViewOutput(() => emitter.observeOutput('Done!'));
        emitter.emitPrompt('bank_menu', [], undefined, undefined, bankView);
        expect(lastView()?.complete).toBe(true);
    });

    test('producers that do not request complete stay incomplete', async () => {
        const events: PromptEvent[] = [];
        const emitter = new GameEvents({ mode: 'modern', viewsEnabled: true });
        emitter.on(event => {
            if (event.category === 'prompt') events.push(event);
        });
        emitter.enableCoverage();
        await emitter.withViewOutput(() => emitter.observeOutput('safe'));
        emitter.emitPrompt('bank_menu', [], undefined, undefined, { ...bankView, complete: false });
        expect(events[0].view?.complete).toBe(false);
    });
});

describe('Module scopes', () => {
    test('parent scope tags prompts, strips views and emits enter/exit', () => {
        const events: PromptEvent[] = [];
        const moduleEvents: ModuleEvent[] = [];
        const emitter = new GameEvents({ mode: 'modern', viewsEnabled: true });
        emitter.on(event => {
            if (event.category === 'prompt') events.push(event);
            if (event.category === 'module') moduleEvents.push(event);
        });

        const scopeId = emitter.beginModuleScope('Dummy Module');
        emitter.emitFromModule(scopeId, {
            category: 'module', event: 'exit', scopeId, timestamp: new Date().toISOString(),
        });
        expect(moduleEvents).toHaveLength(1);
        emitter.emitPrompt('main_menu', [{ key: 'Q', label: 'Quit' }], undefined, undefined, viewInput);
        emitter.emitFromModule(scopeId, {
            category: 'prompt', event: 'menu', promptId: 'battle', options: [],
            view: { version: 1, serial: 99, source: 'core', kind: 'blackjack', complete: true, data: viewInput.data },
            timestamp: new Date().toISOString(),
        });
        emitter.endModuleScope(scopeId);

        expect(moduleEvents.map(event => event.event)).toEqual(['enter', 'exit']);
        expect(moduleEvents[0].name).toBe('Dummy Module');
        expect(events).toHaveLength(2);
        expect(events[0]).toMatchObject({ promptId: 'main_menu', source: 'module' });
        expect(events[0].view).toBeUndefined();
        expect(events[1]).toMatchObject({ promptId: 'battle', source: 'module' });
        expect(events[1].view).toBeUndefined();

        // Late events from the ended scope are ignored.
        emitter.emitFromModule(scopeId, {
            category: 'prompt', event: 'menu', promptId: 'main_menu', options: [],
            timestamp: new Date().toISOString(),
        });
        expect(events).toHaveLength(2);
    });
});

describe('Online duel prompt views', () => {
    test('duel views expose public fighter state and emit waiting only for opted-in views', () => {
        const uiMode = { mode: 'modern', lastScreen: '', viewsEnabled: true };
        const events = new GameEvents(uiMode);
        const emitted: PromptEvent[] = [];
        events.on(event => {
            if (event.category === 'prompt') emitted.push(event);
        });
        const io = { events, emitPrompt: jest.fn() } as unknown as IO;
        (io.emitPrompt as jest.Mock).mockImplementation((...args: unknown[]) => events.emitPrompt(...args as [string, never[]]));
        const player = {
            name: 'Aveline', hp: 33, hp_max: 36, str: 17, weapon: 'Short Sword',
            clss: 1, sex: 'M',
        };
        const opponent = {
            name: 'Drakka', hp: 39, hp_max: 48, str: 22, weapon: 'Broad Sword',
            clss: 3, sex: 'F',
        } as LoadedPlayerRecord;
        const ob = new OnlineBattle(
            io,
            {} as Settings,
            [] as MonsterStats[][],
            new Lazy(() => ({} as never)),
            new Lazy(() => player as unknown as Player),
            new Lazy(() => ({} as never)),
            new Lazy(() => ({} as never)),
            uiMode as unknown as UiMode,
            new Lazy(() => ({} as never)),
        );
        const privateBattle = ob as unknown as {
            duelView(phase: string, op: LoadedPlayerRecord, extra?: Record<string, unknown>): PromptViewInput;
            emitWaiting(op: LoadedPlayerRecord, canFlee: boolean): void;
        };

        const view = privateBattle.duelView('online_battle_menu', opponent, { canYell: true });
        expect(view).toMatchObject({
            kind: 'duel', complete: false,
            data: {
                phase: 'online_battle_menu',
                you: { name: 'Aveline', hp: 33, hpMax: 36, classId: 1, sex: 'M' },
                opponent: { name: 'Drakka', hp: 39, hpMax: 48, classId: 3, sex: 'F' },
                canYell: true,
            },
        });

        privateBattle.emitWaiting(opponent, false);
        expect(emitted[0]).toMatchObject({
            promptId: 'online_battle_wait',
            view: { kind: 'duel', data: { phase: 'online_battle_wait', waiting: true } },
        });
        expect(emitted[0].source).toBeUndefined();
        expect(emitted[0].options).toEqual([]);

        uiMode.viewsEnabled = false;
        privateBattle.emitWaiting(opponent, true);
        expect(emitted).toHaveLength(1);
    });
});

describe('Blackjack prompt views', () => {
    test('only public cards and visible totals are exposed', () => {
        const player = { gold: 850, level: 1 } as Player;
        const bj = new Blackjack({} as IO, { mode: 'modern', lastScreen: '' } as UiMode, { value: player } as Lazy<Player>);
        const privateState = bj as unknown as {
            hands: { dealer: { suit: number; val: number }[][]; player: { suit: number; val: number }[][] };
            dealerRevealed: boolean;
            activeHand: number;
            bet: number;
            view(phase: string): { data: BlackjackViewData };
        };
        privateState.hands = {
            dealer: [[{ suit: 0, val: 9 }, { suit: 1, val: 0 }]],
            player: [[{ suit: 2, val: 0 }, { suit: 3, val: 12 }]],
        };
        privateState.dealerRevealed = false;
        privateState.activeHand = 0;
        privateState.bet = 200;

        const hidden = privateState.view('hit_stay').data;
        expect(hidden.dealer.cards).toEqual([
            { rank: '10', suit: '♠', red: false },
            { hidden: true },
        ]);
        expect(hidden.dealer.total).toBeNull();
        expect(hidden.dealer.revealed).toBe(false);
        expect(hidden.hands[0].cards).toEqual([
            { rank: 'A', suit: '♣', red: false },
            { rank: 'K', suit: '♦', red: true },
        ]);
        expect(hidden.hands[0].total).toBe(21);

        privateState.dealerRevealed = true;
        const shown = privateState.view('wizmore').data;
        expect(shown.dealer.cards[1]).toEqual({ rank: 'A', suit: '♥', red: true });
        expect(shown.dealer.total).toBe(21);
        expect(shown.dealer.revealed).toBe(true);
    });
});
