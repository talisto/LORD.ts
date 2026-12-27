// Compiled package contract. The schema validates the compiler output before semantic checks.
export const GRANTS = ['scene', 'menu', 'state.self', 'items.self', 'combat', 'world'] as const;
export type Grant = typeof GRANTS[number];
export type DisplayMode = 'ansi' | 'rip' | 'ui';
export type ModScalar = boolean | number;
export type ModField =
    | { type: 'boolean'; default: boolean }
    | { type: 'integer'; default: number; min: number; max: number };
export type ModSettingField = ModField
    | { type: 'number'; default: number; min: number; max: number };

export const PLAYER_STATS = [
    'level', 'exp', 'hp', 'hp_max', 'str', 'def', 'cha', 'gold', 'bank', 'gem',
    'kids', 'drag_kills', 'forest_fights', 'pvp_fights', 'pvp',
    'skillw', 'skillm', 'skillt', 'levelw', 'levelm', 'levelt',
] as const;
export type PlayerStat = typeof PLAYER_STATS[number];
export const PLAYER_CLASSES = ['death-knight', 'mystical', 'thief'] as const;
export type PlayerClass = typeof PLAYER_CLASSES[number];
export const PLAYER_FLAGS = ['horse', 'amulet', 'fairy'] as const;
export type PlayerFlag = typeof PLAYER_FLAGS[number];
export const PLAYER_SEXES = ['M', 'F'] as const;
export type PlayerSex = typeof PLAYER_SEXES[number];

export type Condition =
    | { all: Condition[] }
    | { any: Condition[] }
    | { not: Condition }
    | { field: string; eq: ModScalar }
    | { field: string; gte: number }
    | { field: string; lte: number }
    | { field: string; gt: number }
    | { field: string; lt: number }
    | { setting: string; eq: ModScalar }
    | { setting: string; gte: number }
    | { setting: string; lte: number }
    | { setting: string; gt: number }
    | { setting: string; lt: number }
    | { stamp: string }
    | { item: string; countLt: number }
    | { item: string; countGte: number }
    | { canCarry: string }
    | { player: PlayerStat; min?: number; max?: number }
    | { player: 'class'; eq: PlayerClass }
    | { player: 'married'; eq: boolean }
    | { player: 'sex'; eq: PlayerSex }
    | { player: PlayerFlag; eq: boolean }
    | { day: { min?: number; max?: number } }
    | { world: string; eq: ModScalar }
    | { world: string; gte: number }
    | { world: string; lte: number }
    | { world: string; gt: number }
    | { world: string; lt: number }
    | { claimed: string }
    | { beacon: true };

export const MAX_GOLD_EFFECT = 100000;
export const MAX_GOLD_GIVEN_PER_DAY = 1000000;
export const DEFAULT_MAX_GOLD_GIVEN_PER_DAY = 10000;
export const MAX_PLAYER_GOLD = 2000000000;
export const MAX_LETTER_SUBJECT = 80;
export const MAX_LETTER_BODY = 600;
export const MAX_WORLD_COUNTERS = 32;
export const MAX_NEWS_LINES = 64;
export const MAX_NEWS_TEXT = 200;
export const MAX_BEACON_NOTE = 200;
export const BEACON_TTL_DAYS = 3;

export interface ModWorldCounter {
    type: 'integer';
    default: number;
    min: number;
    max: number;
}

export interface ModNewsLine {
    text: string;
    when?: Condition;
}

export interface ModLetter {
    subject: string;
    body: string;
}

export type Effect =
    | { give: string; qty: number }
    | { take: string; qty: number }
    | { set: string; value: ModScalar }
    | { increment: string; by: number }
    | { stamp: string }
    | { gold: number }
    | { letter: ModLetter }
    | { world: string; by: number }
    | { claim: string }
    | { beacon: string };

/** One-line effect summary for operator listings. */
export function effectText(effect: Effect): string {
    if ('give' in effect) return 'give ' + effect.give + ' ' + effect.qty;
    if ('take' in effect) return 'take ' + effect.take + ' ' + effect.qty;
    if ('stamp' in effect) return 'stamp ' + effect.stamp;
    if ('gold' in effect) {
        return effect.gold > 0 ? 'give gold ' + effect.gold : 'take gold ' + -effect.gold;
    }
    if ('letter' in effect) return 'letter ' + JSON.stringify(effect.letter.subject);
    if ('world' in effect) return 'add world ' + effect.world + ' by ' + effect.by;
    if ('claim' in effect) return 'claim ' + effect.claim;
    if ('beacon' in effect) return 'beacon ' + JSON.stringify(effect.beacon);
    if ('set' in effect) return 'set ' + effect.set + ' to ' + String(effect.value);
    return 'increment ' + effect.increment + ' by ' + effect.by;
}

export function effectsText(effects: readonly Effect[]): string {
    return effects.map(effectText).join(', ');
}

export type ModStatEntry =
    & { when?: Condition }
    & ({ text: string } | { item: string });

/** One prompted answer on an effects choice, built with ASK ... DO. */
export interface ModAsk {
    question: string;
    number?: true;
    match?: string[];
    store?: string;
    fail?: string;
}

export const DEFAULT_ASK_FAIL = 'That is not the answer.';

export type Choice = { key: string; label: string; when?: Condition } & (
    | { end: true }
    | { back: true }
    | { next: string }
    | { effects: Effect[]; result: string; fight?: string; ask?: ModAsk }
);

export type SceneColor = 'blue' | 'green' | 'cyan' | 'red' | 'magenta' | 'gold' | 'white';
export interface SceneSpan {
    text: string;
    color?: SceneColor;
    bold?: boolean;
}
export const SCENE_SOUNDS = ['coin', 'confirm', 'heal', 'hit', 'miss', 'victory', 'defeat'] as const;
export type SceneSound = typeof SCENE_SOUNDS[number];
export const RIP_PANELS = ['default', 'tall'] as const;
export type RipPanel = typeof RIP_PANELS[number];
export type SceneTextLine = string | { spans: SceneSpan[] } | { divider: true };
export type SceneLine = SceneTextLine | { any: string[] };

export interface Scene {
    heading?: string;
    text: SceneLine[];
    choices: Choice[];
    default: string;
    sound?: SceneSound;
    artwork?: { file?: string; alt?: string; ansi?: string; rip?: string; ripPanel?: RipPanel };
}

export const PLACES = [
    'login', 'town', 'forest', 'inn', 'darkcloak', 'bank', 'healers',
    'training', 'weapons', 'armour', 'other', 'slaughter',
] as const;
export type Place = typeof PLACES[number];

/** Where a hook sits in the flow of a location. Enter hooks accept FROM and leave hooks accept TO. */
export type HookBoundary = 'enter' | 'leave';

/** One automatic hook boundary. This catalogue is the single source of truth. */
export interface HookCatalogueEntry {
    /** Target id as authors write it. The compiler stores lowercase. */
    id: string;
    /** The hook may only be used by observe bindings, never offers. */
    observeOnly?: boolean;
    /** Enter hooks accept a FROM origin filter and leave hooks a TO destination filter. */
    boundary?: HookBoundary;
    /** Observe bindings may apply when the player record is marked dead. */
    dead?: boolean;
    /** Observe bindings may apply when the round has a winner. */
    roundOver?: boolean;
}

export const HOOK_CATALOGUE = [
    { id: 'town.enter', boundary: 'enter' },
    { id: 'town.leave', boundary: 'leave' },
    { id: 'forest.enter', boundary: 'enter' },
    { id: 'forest.leave', boundary: 'leave' },
    { id: 'forest.victory' },
    { id: 'forest.fled' },
    { id: 'forest.event' },
    { id: 'inn.enter', boundary: 'enter' },
    { id: 'inn.leave', boundary: 'leave' },
    { id: 'inn.bartender' },
    { id: 'inn.bard' },
    { id: 'inn.converse' },
    { id: 'inn.violet' },
    { id: 'darkcloak.enter', boundary: 'enter' },
    { id: 'darkcloak.leave', boundary: 'leave' },
    { id: 'darkcloak.bartender' },
    { id: 'darkcloak.chance' },
    { id: 'darkcloak.oldman' },
    { id: 'darkcloak.gamble' },
    { id: 'bank.enter', boundary: 'enter' },
    { id: 'bank.leave', boundary: 'leave' },
    { id: 'bank.deposit' },
    { id: 'bank.withdraw' },
    { id: 'bank.transfer' },
    { id: 'healers.enter', boundary: 'enter' },
    { id: 'healers.leave', boundary: 'leave' },
    { id: 'healers.healed' },
    { id: 'training.enter', boundary: 'enter' },
    { id: 'training.leave', boundary: 'leave' },
    { id: 'training.turgon' },
    { id: 'training.promoted' },
    { id: 'weapons.enter', boundary: 'enter' },
    { id: 'weapons.leave', boundary: 'leave' },
    { id: 'weapons.purchase' },
    { id: 'weapons.sell' },
    { id: 'armour.enter', boundary: 'enter' },
    { id: 'armour.leave', boundary: 'leave' },
    { id: 'armour.purchase' },
    { id: 'armour.sell' },
    { id: 'player.login' },
    { id: 'player.married' },
    { id: 'character.died', observeOnly: true, dead: true },
    { id: 'dragon.slain', observeOnly: true, roundOver: true },
    { id: 'mail.received', observeOnly: true },
    { id: 'pvp.victory', observeOnly: true },
    { id: 'pvp.defeat', observeOnly: true, dead: true },
] as const satisfies readonly HookCatalogueEntry[];

export type HookId = typeof HOOK_CATALOGUE[number]['id'];

/** The catalogue ids, for imports that only need the list. */
export const HOOKS: readonly HookId[] = HOOK_CATALOGUE.map(entry => entry.id);

const HOOK_ENTRIES: ReadonlyMap<string, HookCatalogueEntry> = new Map(HOOK_CATALOGUE.map(entry => [entry.id, entry]));

/** Look up one catalogue entry by target id. */
export function hookEntry(id: string): HookCatalogueEntry | undefined {
    return HOOK_ENTRIES.get(id);
}
export const MENU_HOOKS = [
    'forest.menu', 'town.menu', 'inn.menu', 'darkcloak.menu',
    'bank.menu', 'healers.menu', 'training.menu',
    'weapons.menu', 'armour.menu', 'other.menu',
] as const;
export type MenuHookId = typeof MENU_HOOKS[number];

export type HookBase = {
    id: string;
    on: HookId;
    when?: Condition;
    limit?: { perCharacterDay: number };
    /** Origin (enter hooks) or destination (leave hooks) filter compiled from FROM and TO. */
    place?: Place;
};

export type OfferHook = HookBase & {
    kind: 'offer';
    chancePercent?: number | { setting: string };
    weight?: number;
    offer: string;
};

export type ObserveHook = HookBase & {
    kind: 'observe';
    effects: Effect[];
};

/** Offers another player's outstanding beacon from this mod. */
export type ReceiveHook = HookBase & {
    kind: 'receive';
    weight?: number;
    scene: string;
};

export type Hook = OfferHook | ObserveHook | ReceiveHook;

/** A percentage rectangle from 0 through 100 with at most one decimal place. */
export interface ModLandmark {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
}

export type Command = {
    id: string;
    on: MenuHookId;
    label: string;
    key: string;
    modes: DisplayMode[];
    when?: Condition;
    scene: string;
    destination?: true;
    landmark?: ModLandmark;
};

export interface ModAchievement {
    id: string;
    name: string;
    description?: string;
    score: number;
    when: Condition;
}

export type ModEnemyStat = number | {
    stat: PlayerStat;
    multiplier: number;
    offset: number;
};

export interface ModEnemy {
    name: string;
    weapon: string;
    hp: ModEnemyStat;
    str: ModEnemyStat;
    death: string;
}

export interface ResolvedModEnemy {
    name: string;
    weapon: string;
    hp: number;
    str: number;
    death: string;
}

export interface ModManifest {
    api: 1;
    id: string;
    version: string;
    stateVersion: number;
    title: string;
    grants: Grant[];
    settings?: Record<string, ModSettingField>;
    state?: Record<string, ModField>;
    world?: Record<string, ModWorldCounter>;
    items?: Record<string, { name: string; stack: number; keepsake?: string; token?: boolean }>;
    stamps?: string[];
    news?: ModNewsLine[];
    hooks?: Hook[];
    stats?: ModStatEntry[];
    achievements?: ModAchievement[];
    enemies?: Record<string, ModEnemy>;
    scenes?: Record<string, Scene>;
    commands?: Command[];
}

export interface ModSelection {
    path: string;
    settings?: Record<string, ModScalar>;
}

export interface ModConfig {
    format: 1;
    policy?: {
        maxAutomaticOffersPerDay?: number;
        automaticOffers?: boolean;
        maxGoldGivenPerDay?: number;
    };
    mods: ModSelection[];
}
