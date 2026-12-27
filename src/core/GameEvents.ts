/**
 * GameEvents - Typed event emitter for LORD GUI mode
 *
 * Provides a structured event system that game classes use to emit events
 * describing what is happening in the game. Transports (WebSocket, Telnet,
 * CLI) can subscribe to these events and forward them to their clients.
 *
 * CLI and Telnet ignore events by default. The WebSocket transport forwards
 * them as JSON messages so the web client can render graphics, animations,
 * or interactive UI elements.
 *
 * Events fall into several categories:
 *   - Navigation:   player enters a location (inn, forest, bank, etc.)
 *   - Combat:       encounter start, attack, defend, victory, defeat
 *   - Prompt:       the game is waiting for input with specific valid options
 *   - Player:       stat changes, level up, death, equipment changes
 *   - Social:       mail, chat, marriage, flirting
 *   - Economy:      gold/gem transactions, bank, shopping
 *   - System:       login, logout, daily maintenance
 */

'use strict';

import type { ModLandmark, SceneSound, SceneTextLine } from './mods/Contract';

// ── Event Payload Interfaces ────────────────────────────────────────────

/** Base shape shared by every game event. */
export interface GameEventBase {
    /** Event category (e.g. 'navigation', 'combat', 'prompt'). */
    category: string;
    /** Specific event name within the category. */
    event: string;
    /** ISO-8601 timestamp of when the event was emitted. */
    timestamp: string;
}

/** Navigation event - player enters or leaves a location. */
export interface NavigationEvent extends GameEventBase {
    category: 'navigation';
    event: 'enter' | 'leave';
    location: string;
}

/** Combat encounter start. */
export interface CombatEncounterEvent extends GameEventBase {
    category: 'combat';
    event: 'encounter';
    enemy: {
        name: string;
        hp: number;
        str: number;
        weapon: string;
        isDragon?: boolean;
        isPlayer?: boolean;
        /** Player class (1 warrior, 2 magician, 3 thief). */
        classId?: number;
        /** Player sex (M/F). */
        sex?: string;
    };
}

/** An attack lands (player or enemy). */
export interface CombatAttackEvent extends GameEventBase {
    category: 'combat';
    event: 'player_attack' | 'enemy_attack';
    damage: number;
    attacker: string;
    defender: string;
    defenderHp: number;
    critical?: boolean;
    /** Display name of the weapon used for this strike, which can vary by round. */
    weapon?: string;
    /** A miss leaves HP unchanged. A hit may also deal zero damage. */
    result?: 'hit' | 'miss';
}

/** Combat ends. */
export interface CombatEndEvent extends GameEventBase {
    category: 'combat';
    event: 'victory' | 'defeat' | 'flee';
    enemy?: string;
    goldGained?: number;
    expGained?: number;
}

/** A prompt option for the GUI to display as a button. */
export interface PromptOption {
    /** The key the game expects (e.g. 'A', 'F', '\r'). */
    key: string;
    /** Human-readable label for the button (e.g. 'Attack', 'Forest'). */
    label: string;
    /** Optional LORD backtick formatting for clients that support coloured labels. */
    backtickLabel?: string;
    /** Optional landmark for an eligible menu command. Removed from the emitted option. */
    landmark?: ModLandmark;
}

/** A validated landmark rectangle carried at the top level of a menu prompt. */
export interface MenuPromptLandmark extends ModLandmark {
    key: string;
}

/**
 * How the GUI should collect the player's input.
 * - `'key'` (default) - single keypress; clicking a button sends one character.
 * - `'string'` - multi-character selection; clicking a button sends all
 *   characters of the key followed by Enter.
 * - `'number'` - numeric input; the GUI shows an input field and sends
 *   the typed number followed by Enter.
 * - `'text'` - free-form text entry; the GUI shows a textarea.
 * - `'line'` - single-line text entry; the GUI shows a text input field.
 */
export type PromptInputMode = 'key' | 'string' | 'number' | 'text' | 'line';

/** Optional presentation metadata attached to a prompt for opted-in clients. */
export interface PromptViewLine {
    role?: string;
    text: string;
}

export interface BlackjackCardView {
    hidden?: true;
    rank?: string;
    suit?: string;
    red?: boolean;
}

export interface BlackjackHandView {
    cards: BlackjackCardView[];
    total: number;
    busted: boolean;
}

export interface BlackjackDealerView {
    cards: BlackjackCardView[];
    total: number | null;
    revealed: boolean;
}

export type BlackjackViewPhase =
    | 'blackjack_menu'
    | 'blackjack_bet'
    | 'split_confirm'
    | 'double_down_confirm'
    | 'hit_stay'
    | 'wizmore'
    | 'play_again';

export interface BlackjackViewData {
    phase: BlackjackViewPhase;
    gold: number;
    bet: number;
    minBet: number;
    maxBet: number;
    dealer: BlackjackDealerView;
    hands: BlackjackHandView[];
    activeHand: number;
}

export interface DuelFighterView {
    name: string;
    hp: number;
    hpMax: number;
    str?: number;
    weapon?: string;
    classId?: number;
    sex?: string;
}

export type DuelViewPhase = 'duel_accept' | 'online_battle_wait' | 'online_battle_menu' | 'battle_yell' | 'more';

export interface DuelViewData {
    duelId?: string;
    phase: DuelViewPhase;
    you: DuelFighterView;
    opponent: DuelFighterView;
    waiting?: boolean;
    canYell?: boolean;
}

export interface PromptViewBase {
    version: 1;
    serial: number;
    source: 'core';
    complete: boolean;
    lines?: PromptViewLine[];
}

export interface BlackjackPromptView extends PromptViewBase {
    kind: 'blackjack';
    data: BlackjackViewData;
}

export interface BankReceiptView {
    operation: 'deposit' | 'withdraw' | 'transfer';
    applied?: number;
    refused?: boolean;
}

export type BankViewPhase =
    | 'bank_menu'
    | 'bank_deposit_amount'
    | 'bank_withdraw_amount'
    | 'bank_transfer_amount';

export interface BankViewData {
    phase: BankViewPhase;
    hand: number;
    bank: number;
    receipt?: BankReceiptView;
}

export interface BankPromptView extends PromptViewBase {
    kind: 'bank';
    data: BankViewData;
}

export interface DuelPromptView extends PromptViewBase {
    kind: 'duel';
    data: DuelViewData;
}

export interface BattleFighterHpView {
    name: string;
    hp: number;
    hpMax: number;
    isDragon?: boolean;
}

export type BattleViewPhase = 'battle' | 'mystical_skills';

export interface BattleViewData {
    phase: BattleViewPhase;
    enemy: BattleFighterHpView;
    player: BattleFighterHpView;
}

export interface BattlePromptView extends PromptViewBase {
    kind: 'battle';
    data: BattleViewData;
}

export interface HealerReceiptView {
    operation: 'heal';
    healed?: number;
    cost?: number;
    refused?: boolean;
}

export type HealerViewPhase = 'healers_menu' | 'heal_amount';

export interface HealerViewData {
    phase: HealerViewPhase;
    hp: number;
    hpMax: number;
    gold: number;
    price: number;
    receipt?: HealerReceiptView;
}

export interface HealerPromptView extends PromptViewBase {
    kind: 'healer';
    data: HealerViewData;
}

export interface ShopItemView {
    key: string;
    name: string;
    price: number;
    /** Strength or defence bonus granted while equipped. */
    bonus: number;
    /** Strength or defence points needed to equip the item. */
    required: number;
}

export type ShopViewPhase =
    | 'king_arthurs_menu'
    | 'abduls_armour_menu'
    | 'buy_weapon'
    | 'buy_armour'
    | 'buy_weapon_confirm'
    | 'buy_armour_confirm'
    | 'sell_weapon_confirm'
    | 'sell_armour_confirm';

/** The quoted transaction, before the player decides whether to accept it. */
export interface ShopOfferView {
    name: string;
    price: number;
    bonus: number;
    purchase?: {
        required: number;
        buyback: boolean;
        occupied: boolean;
        equippedBonus: number;
    };
}

export interface ShopViewData {
    phase: ShopViewPhase;
    kind: 'weapon' | 'armour';
    gold: number;
    equipped: string;
    /** Available strength or defence points, excluding the equipped item bonus. */
    points: number;
    items?: ShopItemView[];
    offer?: ShopOfferView;
}

export interface ShopPromptView extends PromptViewBase {
    kind: 'shop';
    data: ShopViewData;
}

/** Extra item or text rows shown in the ordinary character stats view. */
export type ExtraStatLine =
    | { kind: 'text'; text: string }
    | { kind: 'item'; name: string; quantity: number };

export interface AchievementEntry {
    name: string;
    description?: string;
    score: number;
    earned: boolean;
}

/** Derived achievement progress and score for a character. */
export interface AchievementSummary {
    score: number;
    maxScore: number;
    entries: AchievementEntry[];
}

/** Identifies the character report and adds relationships resolved for this page. */
export interface CharacterPromptView extends PromptViewBase {
    kind: 'character';
    data: {
        spouses: string[];
        revived?: boolean;
        morning?: string[];
        returnNotices?: string[];
        atInn?: boolean;
        extraStats?: ExtraStatLine[];
        achievements?: AchievementSummary;
    };
}

/** Identifies the current narrative pause. The prose remains in the output stream. */
export interface RecoveryPromptView extends PromptViewBase {
    kind: 'recovery';
    data: { phase: 'exhausted' | 'defeat' | 'fairy_alert' | 'fairy_release' | 'fairy_heal' };
}

/** One visible warrior in a clickable report roster. */
export interface ReportRosterEntry {
    record: number;
    name: string;
}

// The topic identifies the report. All text stays in the normal output stream.
export interface ReportPromptView extends PromptViewBase {
    kind: 'report';
    data: {
        topic: 'online' | 'marriages' | 'statistics' | 'rankings';
        /** Players available for selection when the report is an action list. */
        roster?: ReportRosterEntry[];
    };
}

export interface TavernGamePromptView extends PromptViewBase {
    kind: 'tavern_game';
    data: {
        game: 'number' | 'mugs' | 'dagger';
        phase: 'offer' | 'wager' | 'play';
        gold: number;
        bet?: number;
    };
}

export interface FlirtPromptView extends PromptViewBase {
    kind: 'flirt';
    data: { character: 'violet' | 'seth'; accepted: boolean };
}

/** The outcome supplements the original dialogue on the next prompt. */
export function flirtReply(character: FlirtPromptView['data']['character'], accepted: boolean): PromptViewInput {
    return { kind: 'flirt', complete: false, data: { character, accepted } };
}

// New fields are optional so clients built before structured scenes still accept version 1.
export interface ModScenePromptView extends PromptViewBase {
    kind: 'mod_scene';
    data: {
        phase: 'mod_choice' | 'mod_result';
        title: string;
        heading?: string;
        artwork?: { id: string; alt: string };
        lines: SceneTextLine[];
        choices?: { key: string; label: string }[];
        defaultKey?: string;
        sound?: SceneSound;
    };
}

export type PromptView =
    | ModScenePromptView
    | ReportPromptView
    | FlirtPromptView
    | TavernGamePromptView
    | RecoveryPromptView
    | CharacterPromptView
    | BlackjackPromptView
    | DuelPromptView
    | BankPromptView
    | HealerPromptView
    | ShopPromptView
    | BattlePromptView;

export type PromptViewInput =
    | Omit<ModScenePromptView, 'version' | 'serial' | 'source'>
    | Omit<ReportPromptView, 'version' | 'serial' | 'source'>
    | Omit<FlirtPromptView, 'version' | 'serial' | 'source'>
    | Omit<TavernGamePromptView, 'version' | 'serial' | 'source'>
    | Omit<RecoveryPromptView, 'version' | 'serial' | 'source'>
    | Omit<CharacterPromptView, 'version' | 'serial' | 'source'>
    | Omit<BlackjackPromptView, 'version' | 'serial' | 'source'>
    | Omit<DuelPromptView, 'version' | 'serial' | 'source'>
    | Omit<BankPromptView, 'version' | 'serial' | 'source'>
    | Omit<HealerPromptView, 'version' | 'serial' | 'source'>
    | Omit<ShopPromptView, 'version' | 'serial' | 'source'>
    | Omit<BattlePromptView, 'version' | 'serial' | 'source'>;

/** The game is waiting for input. */
export interface PromptEvent extends GameEventBase {
    category: 'prompt';
    event: 'menu';
    /** Identifier for this prompt context (e.g. 'main_menu', 'forest_menu'). */
    promptId: string;
    /** Valid options the player can choose. */
    options: PromptOption[];
    /** How the GUI should collect input (default: 'key'). */
    inputMode?: PromptInputMode;
    /** Pre-filled default value for number/line/text input modes. */
    defaultValue?: string;
    /** Optional versioned presentation view, only when negotiated and opted in. */
    view?: PromptView;
    /** Landmarks declared by eligible commands on this menu, at most eight. */
    landmarks?: MenuPromptLandmark[];
    /** Parent-assigned source. Module prompts always use 'module'. */
    source?: 'core' | 'module';
}

/** Declarative presentation hints supplied by a module's optional hints.json. */
export interface ModuleAmountHint {
    label?: string;
    placeholder?: string;
    help?: string;
}

export interface ModuleHintChoice {
    key: string;
    label: string;
}

export interface ModulePromptHint {
    paragraph?: string;
    choices?: ModuleHintChoice[];
    amount?: ModuleAmountHint;
}

export interface ModuleHints {
    version: 1;
    title?: string;
    subjectId?: string;
    paragraph?: string;
    prompts?: Record<string, ModulePromptHint>;
}

/** An in-game module took over or released the terminal. */
export interface ModuleEvent extends GameEventBase {
    category: 'module';
    event: 'enter' | 'exit';
    scopeId: number;
    name?: string;
    hints?: ModuleHints;
}

/** Player stat or status change. */
export interface PlayerEvent extends GameEventBase {
    category: 'player';
    event: 'level_up' | 'death' | 'revive' | 'equip' | 'stat_change' | 'class_change' | 'healed';
    details?: Record<string, unknown>;
}

/** Social interaction events. */
export interface SocialEvent extends GameEventBase {
    category: 'social';
    event: 'mail_received' | 'mail_notice' | 'duel_challenge' | 'duel_status' | 'mail_opened' | 'flirt' | 'marriage' | 'divorce';
    details?: Record<string, unknown>;
}

/** Economy / transaction events. */
export interface EconomyEvent extends GameEventBase {
    category: 'economy';
    event: 'purchase' | 'sell' | 'deposit' | 'withdraw' | 'transfer' | 'gold_gained' | 'gold_lost' | 'gem_gained';
    amount?: number;
    item?: string;
    details?: Record<string, unknown>;
}

/** System-level events (login, logout, maintenance). */
export interface SystemEvent extends GameEventBase {
    category: 'system';
    event: 'login' | 'logout' | 'daily_maintenance' | 'game_over';
    details?: Record<string, unknown>;
}

/** Forest-specific events */
export interface ForestEvent extends GameEventBase {
    category: 'forest';
    event: 'enter' | 'search' | 'find_gold' | 'find_gem' | 'fairy' | 'event';
    details?: Record<string, unknown>;
}

/** Union of all game event types. */
export type GameEvent =
    | NavigationEvent
    | CombatEncounterEvent
    | CombatAttackEvent
    | CombatEndEvent
    | PromptEvent
    | ModuleEvent
    | PlayerEvent
    | SocialEvent
    | EconomyEvent
    | SystemEvent
    | ForestEvent;

// ── Event Listener Type ─────────────────────────────────────────────────

export type GameEventListener = (event: GameEvent) => void;

// ── GameEvents Class ────────────────────────────────────────────────────

/**
 * GameEvents - typed event emitter for the LORD game.
 *
 * Game classes call `emit()` to fire events. Transports subscribe via
 * `on()` / `off()` to receive them. The emitter is synchronous - listeners
 * run inline, which is safe because they should only be forwarding the
 * event payload to the client (no async work or game-state mutation).
 */
export class GameEvents {
    private _listeners: GameEventListener[] = [];
    private _promptSerial = 0;
    private _moduleScopeSerial = 0;
    private _moduleScopes = new Set<number>();
    private _coverageEnabled = false;
    private _coverageUncovered = true;
    private _coverageOverflow = false;
    private _coverageChars = 0;
    private _coverageSafeDepth = 0;
    private _coverageEchoDepth = 0;
    private static readonly COVERAGE_CHAR_LIMIT = 8192;

    constructor(private _uiMode?: { mode: string; viewsEnabled?: boolean }) {}

    /** Subscribe to all game events. */
    on(listener: GameEventListener): void {
        this._listeners.push(listener);
    }

    /** Unsubscribe a previously registered listener. */
    off(listener: GameEventListener): void {
        const idx = this._listeners.indexOf(listener);
        if (idx !== -1) this._listeners.splice(idx, 1);
    }

    /** Emit an event to all registered listeners. */
    emit(event: GameEvent): void {
        // Only the owner of a scope may announce its lifecycle.
        if (event.category === 'module') return;
        let safeEvent = event;
        if (this._moduleScopes.size > 0 && event.category === 'prompt') {
            const { view: _view, ...rest } = event;
            safeEvent = { ...rest, source: 'module' };
        }
        this.#dispatch(safeEvent);
    }

    #dispatch(safeEvent: GameEvent): void {
        for (const listener of this._listeners) {
            try {
                listener(safeEvent);
            } catch (_e) {
                // Listeners must not throw - swallow silently to protect game flow.
            }
        }
    }

    /** Start a parent-owned module scope and notify clients immediately. */
    beginModuleScope(name?: string, hints?: ModuleHints): number {
        const scopeId = ++this._moduleScopeSerial;
        this._moduleScopes.add(scopeId);
        this.#dispatch({
            category: 'module',
            event: 'enter',
            scopeId,
            ...(name ? { name } : {}),
            ...(this.viewsActive && hints ? { hints } : {}),
            timestamp: new Date().toISOString(),
        });
        return scopeId;
    }

    /** End the module scope. Ignored events from the ended scope cannot leak. */
    endModuleScope(scopeId: number): void {
        if (!this._moduleScopes.delete(scopeId)) return;
        this.#dispatch({
            category: 'module',
            event: 'exit',
            scopeId,
            timestamp: new Date().toISOString(),
        });
    }

    isModuleScopeActive(scopeId: number): boolean {
        return this._moduleScopes.has(scopeId);
    }

    /** Whether this connection can receive versioned prompt views. */
    get viewsActive(): boolean {
        return this._uiMode?.mode === 'modern' && this._uiMode.viewsEnabled === true;
    }

    /**
     * Enable output coverage for an opted-in session. The transport's output
     * observer must call observeOutput() before bytes are buffered.
     */
    enableCoverage(): void {
        this._coverageEnabled = true;
        this._coverageUncovered = true;
        this._coverageOverflow = false;
        this._coverageChars = 0;
    }

    /** Record raw terminal output written during the current prompt interval. */
    observeOutput(data: string, fieldEcho = false): void {
        if (!this._coverageEnabled) return;
        if (!this.viewsActive) {
            this._coverageUncovered = true;
            return;
        }
        this._coverageChars += data.length;
        if (this._coverageChars > GameEvents.COVERAGE_CHAR_LIMIT) {
            this._coverageOverflow = true;
        }
        if (!fieldEcho && this._coverageSafeDepth === 0 && this._coverageEchoDepth === 0) {
            this._coverageUncovered = true;
        }
    }

    /** Mark reviewed output calls as accounted for in the current interval. */
    async withViewOutput<T>(fn: () => Promise<T> | T): Promise<T> {
        if (!this.viewsActive || !this._coverageEnabled) return await fn();
        this._coverageSafeDepth += 1;
        try {
            return await fn();
        } finally {
            this._coverageSafeDepth -= 1;
        }
    }

    /** Mark recognised field setup output as accounted for synchronously. */
    withFieldEchoSync<T>(fn: () => T): T {
        if (!this.viewsActive || !this._coverageEnabled) return fn();
        this._coverageEchoDepth += 1;
        try {
            return fn();
        } finally {
            this._coverageEchoDepth -= 1;
        }
    }

    /** Mark recognised input-field echo as accounted for in the current interval. */
    async withFieldEcho<T>(fn: () => Promise<T> | T): Promise<T> {
        if (!this.viewsActive || !this._coverageEnabled) return await fn();
        this._coverageEchoDepth += 1;
        try {
            return await fn();
        } finally {
            this._coverageEchoDepth -= 1;
        }
    }

    private takeCoverage(): boolean {
        const complete = this.viewsActive && this._coverageEnabled &&
            !this._coverageUncovered && !this._coverageOverflow;
        // Every prompt consumes the interval since the previous prompt.
        this._coverageUncovered = !this.viewsActive;
        this._coverageOverflow = false;
        this._coverageChars = 0;
        return complete;
    }

    /** Forward an event from a module scope, dropping late or untrusted data. */
    emitFromModule(scopeId: number, event: GameEvent): void {
        if (!this.isModuleScopeActive(scopeId)) return;
        this.emit(event);
    }

    /** Remove all listeners (used during cleanup). */
    removeAllListeners(): void {
        this._listeners.length = 0;
    }

    // ── Convenience emitters ────────────────────────────────────────────

    /** Emit a navigation event. */
    emitNavigation(eventName: 'enter' | 'leave', location: string): void {
        this.emit({
            category: 'navigation',
            event: eventName,
            location,
            timestamp: new Date().toISOString(),
        });
    }

    /** Emit a combat encounter event. */
    emitCombatEncounter(enemy: CombatEncounterEvent['enemy']): void {
        this.emit({
            category: 'combat',
            event: 'encounter',
            enemy,
            timestamp: new Date().toISOString(),
        });
    }

    /** Emit a combat attack event. */
    emitCombatAttack(
        eventName: 'player_attack' | 'enemy_attack',
        attacker: string,
        defender: string,
        damage: number,
        defenderHp: number,
        critical?: boolean,
        result: 'hit' | 'miss' = 'hit',
        weapon?: string,
    ): void {
        this.emit({
            category: 'combat',
            event: eventName,
            attacker,
            defender,
            damage,
            defenderHp,
            critical,
            result,
            ...(weapon ? { weapon } : {}),
            timestamp: new Date().toISOString(),
        });
    }

    /** Emit a combat end event. */
    emitCombatEnd(eventName: 'victory' | 'defeat' | 'flee', enemy?: string, goldGained?: number, expGained?: number): void {
        this.emit({
            category: 'combat',
            event: eventName,
            enemy,
            goldGained,
            expGained,
            timestamp: new Date().toISOString(),
        });
    }

    /** Emit a prompt event with available options for the GUI. */
    emitPrompt(
        promptId: string,
        options: PromptOption[],
        inputMode?: PromptInputMode,
        defaultValue?: string,
        viewInput?: PromptViewInput,
    ): void {
        // '?' is a terminal-only 'show menu' key that has no place in GUI button lists.
        const uiOptions = options.filter(o => o.key !== '?');
        const landmarks: MenuPromptLandmark[] = [];
        for (const option of uiOptions) {
            if (option.landmark && landmarks.length < 8) {
                landmarks.push({
                    key: option.key, x: option.landmark.x, y: option.landmark.y,
                    w: option.landmark.w, h: option.landmark.h,
                });
            }
        }
        const payloadOptions = landmarks.length > 0
            ? uiOptions.map(option => {
                if (!option.landmark) return option;
                const { landmark: _landmark, ...plain } = option;
                return plain;
            })
            : uiOptions;
        this._promptSerial += 1;
        const moduleScoped = this._moduleScopes.size > 0;
        const includeView = !moduleScoped && !!viewInput &&
            this.viewsActive;
        const coverageComplete = this.takeCoverage();
        this.emit({
            category: 'prompt',
            event: 'menu',
            promptId,
            options: payloadOptions,
            ...(inputMode ? { inputMode } : {}),
            ...(defaultValue !== undefined ? { defaultValue } : {}),
            ...(landmarks.length > 0 ? { landmarks } : {}),
            ...(moduleScoped ? { source: 'module' as const } : {}),
            ...(includeView ? {
                view: {
                    ...viewInput,
                    version: 1 as const,
                    serial: this._promptSerial,
                    source: 'core' as const,
                    complete: viewInput.complete && coverageComplete,
                } as PromptView,
            } : {}),
            timestamp: new Date().toISOString(),
        });
    }

    /** Emit a player event. */
    emitPlayer(eventName: PlayerEvent['event'], details?: Record<string, unknown>): void {
        this.emit({
            category: 'player',
            event: eventName,
            details,
            timestamp: new Date().toISOString(),
        });
    }

    /** Emit a social event. */
    emitSocial(eventName: SocialEvent['event'], details?: Record<string, unknown>): void {
        this.emit({
            category: 'social',
            event: eventName,
            details,
            timestamp: new Date().toISOString(),
        });
    }

    /** Emit an economy event. */
    emitEconomy(eventName: EconomyEvent['event'], amount?: number, item?: string, details?: Record<string, unknown>): void {
        this.emit({
            category: 'economy',
            event: eventName,
            amount,
            item,
            details,
            timestamp: new Date().toISOString(),
        });
    }

    /** Emit a system event. */
    emitSystem(eventName: SystemEvent['event'], details?: Record<string, unknown>): void {
        this.emit({
            category: 'system',
            event: eventName,
            details,
            timestamp: new Date().toISOString(),
        });
    }

    /** Emit a forest event. */
    emitForest(eventName: ForestEvent['event'], details?: Record<string, unknown>): void {
        this.emit({
            category: 'forest',
            event: eventName,
            details,
            timestamp: new Date().toISOString(),
        });
    }
}

export default GameEvents;
