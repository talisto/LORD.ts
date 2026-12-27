import type { AchievementSummary, ExtraStatLine, ModScenePromptView, PromptViewInput } from '../GameEvents';
import { randomInt, randomUUID } from 'node:crypto';
import * as path from 'node:path';
import type { IStorage } from '@lordts/storage/IStorage';
import {
    ModStore, activePendingToken,
    type ModActor, type ModProgress, type ModClaim, type ModBeacon, type ModTransactContext,
    type ModWorldReader, type ModWorldWriter,
} from '@lordts/storage/ModStore';
import { SqliteStorage } from '@lordts/storage/SqliteStorage';
import type IO from '../io/IO';
import type Player from '../Player';
import type State from '../State';
import type { UiMode } from '../types';
import { hookEntry } from './Contract';
import {
    BEACON_TTL_DAYS, DEFAULT_ASK_FAIL, MAX_BEACON_NOTE, MAX_LETTER_BODY, MAX_LETTER_SUBJECT,
    MAX_PLAYER_GOLD,
    effectsText,
    type Choice, type Command, type Condition, type DisplayMode, type Effect, type Hook,
    type HookId, type MenuHookId, type ModAsk, type ModLandmark, type ModLetter, type ObserveHook, type OfferHook, type Place,
    type ModEnemy, type ModField, type ModScalar, type PlayerClass, type ResolvedModEnemy, type Scene, type SceneLine,
    type SceneTextLine,
} from './Contract';
import { displaySceneLine, modRipPanel, writeSceneLine } from './ScenePresentation';
import { sanitizeName, substitute, substituteSpans, type SubstitutionContext } from './Substitute';
import { loadRegistry, readModConfig, type ModRegistry, type SelectedMod } from './Registry';

const PACK_CAPACITY = 8;
const PER_MOD_PACK_CAPACITY = 4;
const CHANCE_SCALE = 1_000_000;

/** Player-facing explanations when a matched menu command cannot open its scene. */
export const COMMAND_BLOCKED_MESSAGES = {
    pending: '`8An earlier story is still open. It clears at the new day.',
    roundOver: '`8The story waits for the new round.',
    stateVersion: '`8This story cannot continue with your saved progress.',
} as const;
type BlockedReason = keyof typeof COMMAND_BLOCKED_MESSAGES;
const CLASS_IDS: Record<PlayerClass, number> = {
    'death-knight': 1,
    mystical: 2,
    thief: 3,
};
const realms = new WeakMap<SqliteStorage, { registry: ModRegistry; store: ModStore } | null>();
let warnedBackend = false;

interface Binding {
    mod: SelectedMod;
    key: string;
    scene: string;
    weight: number;
    percent: number;
    beacon?: ModBeacon;
}

interface Offer extends Binding {
    destination?: boolean;
    token: string;
}

export type ModOfferListing =
    | {
        readonly kind: 'offer';
        readonly key: string;
        readonly modId: string;
        readonly hookId: string;
        readonly on: HookId;
        readonly scene: string;
        readonly chancePercent: number;
        readonly weight: number;
        readonly perCharacterDay?: number;
        readonly place?: Place;
    }
    | {
        readonly kind: 'receive';
        readonly key: string;
        readonly modId: string;
        readonly hookId: string;
        readonly on: HookId;
        readonly scene: string;
        readonly weight: number;
        readonly perCharacterDay?: number;
        readonly place?: Place;
    }
    | {
        readonly kind: 'observe';
        readonly key: string;
        readonly modId: string;
        readonly hookId: string;
        readonly on: HookId;
        readonly effects: string;
        readonly perCharacterDay?: number;
        readonly place?: Place;
    };

export interface ModMenuCommand {
    readonly modId: string;
    readonly commandId: string;
    readonly on: MenuHookId;
    readonly key: string;
    readonly label: string;
    readonly scene: string;
    readonly landmark?: ModLandmark;
}

/** Diagnostic listing of every configured menu command in stable order. */
export interface ModCommandListing {
    readonly id: string;
    readonly modId: string;
    readonly commandId: string;
    readonly on: MenuHookId;
    readonly key: string;
    readonly label: string;
    readonly modes: readonly DisplayMode[];
    readonly scene: string;
    readonly destination?: true;
    readonly landmark?: ModLandmark;
}

function own<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
    return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

function defaults(fields: Record<string, ModField>): Record<string, ModScalar> {
    return Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.default]));
}

function progressFor(actor: ModActor, mod: SelectedMod): ModProgress | undefined {
    const saved = own(actor.packages, mod.id);
    if (saved && saved.version !== mod.manifest.stateVersion) return undefined;
    return {
        version: mod.manifest.stateVersion,
        state: { ...defaults(mod.manifest.state ?? {}), ...saved?.state },
        items: { ...saved?.items },
        stamps: [...(saved?.stamps ?? [])],
    };
}

/** A beacon is outstanding while it is at most three game days old. */
function beaconActive(beacon: ModBeacon, day: number): boolean {
    return day - beacon.day <= BEACON_TTL_DAYS;
}

function testPlayerCondition(
    condition: Extract<Condition, { player: string }>, player: Player, state: State,
): boolean {
    if (condition.player === 'class') return player.clss === CLASS_IDS[condition.eq];
    if (condition.player === 'married') {
        const married = player.married_to > -1
            || state.married_to_seth === player.Record
            || state.married_to_violet === player.Record;
        return married === condition.eq;
    }
    if (condition.player === 'sex') {
        const sex = typeof player.sex === 'string' ? player.sex.toUpperCase() : '';
        return sex === condition.eq;
    }
    if (condition.player === 'horse') return Boolean(player.horse) === condition.eq;
    if (condition.player === 'amulet') return Boolean(player.amulet) === condition.eq;
    if (condition.player === 'fairy') return Boolean(player.has_fairy) === condition.eq;
    if ('eq' in condition) return false;
    const value = player[condition.player];
    return typeof value === 'number'
        && (condition.min === undefined || value >= condition.min)
        && (condition.max === undefined || value <= condition.max);
}

class ReadShared implements ModWorldReader {
    private worlds = new Map<string, number>();
    private claims = new Map<string, ModClaim | null>();
    private beaconRows = new Map<string, ModBeacon[]>();

    constructor(private store: ModStore) {}

    world(modId: string, worldId: string, initial: number): number {
        const key = modId + '\0' + worldId;
        if (!this.worlds.has(key)) this.worlds.set(key, this.store.readWorld(modId, worldId, initial));
        return this.worlds.get(key)!;
    }

    claimed(modId: string, stamp: string): ModClaim | undefined {
        const key = modId + '\0' + stamp;
        if (!this.claims.has(key)) this.claims.set(key, this.store.readClaim(modId, stamp) ?? null);
        return this.claims.get(key) ?? undefined;
    }

    beacons(modId: string): ModBeacon[] {
        let rows = this.beaconRows.get(modId);
        if (!rows) {
            rows = this.store.readBeacons(modId);
            this.beaconRows.set(modId, rows);
        }
        return rows;
    }
}

class SharedDraft implements ModWorldWriter {
    private worlds = new Map<string, { modId: string; worldId: string; value: number }>();
    private claims = new Map<string, { modId: string; stamp: string; holder: string; day: number }>();
    private beaconWrites = new Map<string, { modId: string; beacon: ModBeacon }>();
    private beaconDeletes = new Map<string, { modId: string; senderSlot: number }>();

    constructor(private base: ModWorldWriter) {}

    world(modId: string, worldId: string, initial: number): number {
        const local = this.worlds.get(modId + '\0' + worldId);
        return local ? local.value : this.base.world(modId, worldId, initial);
    }

    setWorld(modId: string, worldId: string, value: number): void {
        this.worlds.set(modId + '\0' + worldId, { modId, worldId, value });
    }

    claimed(modId: string, stamp: string): ModClaim | undefined {
        const local = this.claims.get(modId + '\0' + stamp);
        if (local) return { holder: local.holder, day: local.day };
        return this.base.claimed(modId, stamp);
    }

    claim(modId: string, stamp: string, holder: string, day: number): boolean {
        if (this.claimed(modId, stamp)) return false;
        this.claims.set(modId + '\0' + stamp, { modId, stamp, holder, day });
        return true;
    }

    beacons(modId: string): ModBeacon[] {
        const merged = new Map<number, ModBeacon>();
        for (const beacon of this.base.beacons(modId)) merged.set(beacon.senderSlot, beacon);
        for (const deleted of this.beaconDeletes.values()) {
            if (deleted.modId === modId) merged.delete(deleted.senderSlot);
        }
        for (const write of this.beaconWrites.values()) {
            if (write.modId === modId) merged.set(write.beacon.senderSlot, write.beacon);
        }
        return Array.from(merged.values()).sort((a, b) =>
            a.day - b.day || a.senderSlot - b.senderSlot);
    }

    setBeacon(modId: string, beacon: ModBeacon): void {
        const key = modId + '\0' + beacon.senderSlot;
        this.beaconDeletes.delete(key);
        this.beaconWrites.set(key, { modId, beacon });
    }

    consumeBeacon(modId: string, senderSlot: number): boolean {
        if (!this.beacons(modId).some(beacon => beacon.senderSlot === senderSlot)) return false;
        const key = modId + '\0' + senderSlot;
        this.beaconWrites.delete(key);
        this.beaconDeletes.set(key, { modId, senderSlot });
        return true;
    }

    commit(): void {
        for (const write of this.worlds.values()) {
            this.base.setWorld(write.modId, write.worldId, write.value);
        }
        for (const write of this.claims.values()) {
            this.base.claim(write.modId, write.stamp, write.holder, write.day);
        }
        for (const deleted of this.beaconDeletes.values()) {
            this.base.consumeBeacon(deleted.modId, deleted.senderSlot);
        }
        for (const write of this.beaconWrites.values()) {
            this.base.setBeacon(write.modId, write.beacon);
        }
    }
}

interface EffectEnvironment {
    day: number;
    holder: string;
    shared: ModWorldWriter;
    senderSlot: number;
    senderAccount: string;
    context: SubstitutionContext;
}

function testCondition(
    condition: Condition, mod: SelectedMod, progress: ModProgress, canCarry: (item: string) => boolean,
    player: Player, state: State, day: number, shared: ModWorldReader,
): boolean {
    if ('all' in condition) {
        return condition.all.every(child =>
            testCondition(child, mod, progress, canCarry, player, state, day, shared));
    }
    if ('any' in condition) {
        return condition.any.some(child =>
            testCondition(child, mod, progress, canCarry, player, state, day, shared));
    }
    if ('not' in condition) {
        return !testCondition(condition.not, mod, progress, canCarry, player, state, day, shared);
    }
    if ('field' in condition) {
        const value = own(progress.state, condition.field);
        if ('eq' in condition) return value === condition.eq;
        if (typeof value !== 'number') return false;
        if ('gte' in condition) return value >= condition.gte;
        if ('lte' in condition) return value <= condition.lte;
        if ('gt' in condition) return value > condition.gt;
        return value < condition.lt;
    }
    if ('world' in condition) {
        const counter = own(mod.manifest.world ?? {}, condition.world);
        if (!counter) return false;
        const value = shared.world(mod.id, condition.world, counter.default);
        if ('eq' in condition) return value === condition.eq;
        if ('gte' in condition) return value >= condition.gte;
        if ('lte' in condition) return value <= condition.lte;
        if ('gt' in condition) return value > condition.gt;
        return value < condition.lt;
    }
    if ('claimed' in condition) return shared.claimed(mod.id, condition.claimed) !== undefined;
    if ('beacon' in condition) {
        return shared.beacons(mod.id).some(beacon =>
            beacon.senderSlot === player.Record
            && beacon.senderAccount === player.real_name
            && beaconActive(beacon, day));
    }
    if ('setting' in condition) {
        const value = own(mod.settings, condition.setting);
        if ('eq' in condition) return value === condition.eq;
        if (typeof value !== 'number') return false;
        if ('gte' in condition) return value >= condition.gte;
        if ('lte' in condition) return value <= condition.lte;
        if ('gt' in condition) return value > condition.gt;
        return value < condition.lt;
    }
    if ('day' in condition) {
        return (condition.day.min === undefined || day >= condition.day.min)
            && (condition.day.max === undefined || day <= condition.day.max);
    }
    if ('stamp' in condition) return progress.stamps.includes(condition.stamp);
    if ('player' in condition) return testPlayerCondition(condition, player, state);
    if ('canCarry' in condition) return canCarry(condition.canCarry);
    const quantity = own(progress.items, condition.item) ?? 0;
    return 'countLt' in condition ? quantity < condition.countLt : quantity >= condition.countGte;
}

function chanceThreshold(percent: number): number {
    return Math.round(percent * (CHANCE_SCALE / 100));
}

function enemyStat(value: ModEnemy['hp'], player: Player): number {
    if (typeof value === 'number') return value;
    const raw = player[value.stat];
    const stat = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
    return Math.min(32000, Math.max(1, Math.round(stat * value.multiplier + value.offset)));
}

function resolveEnemy(enemy: ModEnemy, player: Player, context: SubstitutionContext): ResolvedModEnemy {
    return {
        name: substitute(enemy.name, context),
        weapon: substitute(enemy.weapon, context),
        hp: enemyStat(enemy.hp, player),
        str: enemyStat(enemy.str, player),
        death: substitute(enemy.death, context),
    };
}

type ProgressEffect = Exclude<Effect, { gold: number } | { letter: ModLetter }>;

function applyEffect(
    mod: SelectedMod, progress: ModProgress, effect: ProgressEffect, env: EffectEnvironment,
): boolean {
    if ('give' in effect || 'take' in effect) {
        const item = 'give' in effect ? effect.give : effect.take;
        const qty = (own(progress.items, item) ?? 0) + ('give' in effect ? effect.qty : -effect.qty);
        const max = own(mod.manifest.items ?? {}, item)?.stack ?? 0;
        if (qty < 0 || qty > max) return false;
        if (qty === 0) delete progress.items[item];
        else progress.items[item] = qty;
    } else if ('world' in effect) {
        const counter = own(mod.manifest.world ?? {}, effect.world);
        if (!counter || counter.type !== 'integer') return false;
        const before = env.shared.world(mod.id, effect.world, counter.default);
        const after = before + effect.by;
        if (!Number.isSafeInteger(after) || after < counter.min || after > counter.max) return false;
        env.shared.setWorld(mod.id, effect.world, after);
    } else if ('claim' in effect) {
        if (env.shared.claim(mod.id, effect.claim, env.holder, env.day)
            && !progress.stamps.includes(effect.claim)) {
            progress.stamps.push(effect.claim);
        }
    } else if ('beacon' in effect) {
        const note = substitute(effect.beacon, env.context, MAX_BEACON_NOTE);
        env.shared.setBeacon(mod.id, {
            senderSlot: env.senderSlot,
            senderAccount: env.senderAccount,
            senderName: sanitizeName(env.context.name ?? ''),
            note,
            day: env.day,
        });
    } else if ('set' in effect) {
        progress.state[effect.set] = effect.value;
    } else if ('increment' in effect) {
        const { increment, by } = effect;
        const field = own(mod.manifest.state ?? {}, increment);
        const before = own(progress.state, increment);
        if (field?.type !== 'integer' || typeof before !== 'number') return false;
        const after = before + by;
        if (after < field.min || after > field.max) return false;
        progress.state[increment] = after;
    } else if ('stamp' in effect) {
        if (!progress.stamps.includes(effect.stamp)) progress.stamps.push(effect.stamp);
    } else {
        return false;
    }
    return true;
}

interface AppliedEffects {
    ok: boolean;
    goldGiven: number;
    goldTaken: number;
    letters: ModLetter[];
}

function applyEffects(
    mod: SelectedMod, progress: ModProgress, effects: readonly Effect[], env: EffectEnvironment,
): AppliedEffects {
    let goldGiven = 0;
    let goldTaken = 0;
    const letters: ModLetter[] = [];
    for (const effect of effects) {
        if ('gold' in effect) {
            if (effect.gold > 0) goldGiven += effect.gold;
            else goldTaken -= effect.gold;
            continue;
        }
        if ('letter' in effect) {
            letters.push(effect.letter);
            continue;
        }
        if (!applyEffect(mod, progress, effect, env)) {
            return { ok: false, goldGiven: 0, goldTaken: 0, letters: [] };
        }
    }
    return { ok: true, goldGiven, goldTaken, letters };
}

interface PendingLetter {
    mod: SelectedMod;
    letter: ModLetter;
}

interface ModEffectTransaction {
    readonly liveGold: number;
    projectedGold: number;
    goldTouched: boolean;
    readonly letters: PendingLetter[];
    readonly maxGoldPerDay: number;
}

function newEffectTransaction(player: Player, maxGoldPerDay: number): ModEffectTransaction {
    return {
        liveGold: player.gold,
        projectedGold: player.gold,
        goldTouched: false,
        letters: [],
        maxGoldPerDay,
    };
}

export class ModHost {
    /** The input is a content ID. Only images loaded for this realm can be served. */
    static artwork(storage: IStorage, id: string): Buffer | undefined {
        if (!(storage instanceof SqliteStorage)) return undefined;
        for (const mod of realms.get(storage)?.registry.mods ?? []) {
            for (const image of mod.artwork?.values() ?? []) {
                if (image.id === id) return image.bytes;
            }
        }
    }

    static open(
        storage: IStorage, projectRoot: string, io: IO, uiMode: UiMode, state: State,
        fightEnemy: (enemy: ResolvedModEnemy) => Promise<boolean>,
        deliverLetter: (player: Player, letter: ModLetter) => void = () => {},
    ): ModHost | undefined {
        if (!(storage instanceof SqliteStorage)) {
            if (!warnedBackend) console.warn('[mods] Gameplay mods currently require SQLite');
            warnedBackend = true;
            return undefined;
        }
        if (!realms.has(storage)) {
            try {
                const registry = loadRegistry(projectRoot, readModConfig(path.join(projectRoot, 'data')));
                for (const mod of registry.mods) {
                    for (const warning of mod.artworkWarnings ?? []) console.warn('[mods] ' + warning);
                }
                if (registry.mods.some(mod => (mod.manifest.hooks?.length ?? 0) > 0
                    || (mod.manifest.stats?.length ?? 0) > 0
                    || (mod.manifest.achievements?.length ?? 0) > 0
                    || (mod.manifest.commands?.length ?? 0) > 0
                    || (mod.manifest.news?.length ?? 0) > 0)) {
                    realms.set(storage, { registry, store: new ModStore(storage.db) });
                } else {
                    realms.set(storage, null);
                }
            } catch (error) {
                console.warn('[mods] Configuration rejected:', error instanceof Error ? error.message : String(error));
                realms.set(storage, null);
            }
        }
        const realm = realms.get(storage);
        return realm
            ? new ModHost(realm.registry, realm.store, io, uiMode, state, fightEnemy, deliverLetter)
            : undefined;
    }

    constructor(
        private registry: ModRegistry,
        private store: ModStore,
        private io: IO,
        private uiMode: UiMode,
        private state: State,
        private fightEnemy: (enemy: ResolvedModEnemy) => Promise<boolean>,
        private deliverLetter: (player: Player, letter: ModLetter) => void = () => {},
        private draw: (max: number) => number = randomInt,
    ) {}

    private modStacks(mod: SelectedMod, progress: ModProgress | undefined): number {
        let count = 0;
        for (const [item, quantity] of Object.entries(progress?.items ?? {})) {
            if (quantity > 0 && !own(mod.manifest.items ?? {}, item)?.token) count++;
        }
        return count;
    }

    private realmStacks(actor: ModActor, currentMod: SelectedMod, draft: ModProgress): number {
        return this.registry.mods.reduce((count, mod) => {
            const progress = mod === currentMod ? draft : progressFor(actor, mod);
            return count + this.modStacks(mod, progress);
        }, 0);
    }

    private withinBudget(actor: ModActor, mod: SelectedMod, draft: ModProgress): boolean {
        return this.modStacks(mod, draft) <= PER_MOD_PACK_CAPACITY
            && this.realmStacks(actor, mod, draft) <= PACK_CAPACITY;
    }

    private canCarry(actor: ModActor, mod: SelectedMod, progress: ModProgress, item: string): boolean {
        const definition = own(mod.manifest.items ?? {}, item);
        const qty = own(progress.items, item) ?? 0;
        const max = definition?.stack ?? 0;
        if (qty >= max) return false;
        if (definition?.token) return true;
        if (qty > 0) return true;
        return this.modStacks(mod, progress) < PER_MOD_PACK_CAPACITY
            && this.realmStacks(actor, mod, progress) < PACK_CAPACITY;
    }

    private chancePercent(mod: SelectedMod, hook: OfferHook): number {
        const chance = hook.chancePercent ?? 100;
        return typeof chance === 'number' ? chance : Number(mod.settings[chance.setting]);
    }

    private contextFor(
        player: Player, day: number, mod?: SelectedMod, reader?: ModWorldReader, beacon?: ModBeacon,
    ): SubstitutionContext {
        if (!mod) return { name: player.name, sex: player.sex, day };
        return {
            name: player.name,
            sex: player.sex,
            day,
            holder: (stamp: string): string =>
                (reader ? reader.claimed(mod.id, stamp) : this.store.readClaim(mod.id, stamp))?.holder ?? '',
            ...(beacon ? { sender: beacon.senderName, note: beacon.note } : {}),
        };
    }

    private readShared(): ModWorldReader {
        return new ReadShared(this.store);
    }

    private testWorldCondition(
        condition: Condition, mod: SelectedMod, day: number, reader: ModWorldReader,
    ): boolean {
        if ('all' in condition) {
            return condition.all.every(child => this.testWorldCondition(child, mod, day, reader));
        }
        if ('any' in condition) {
            return condition.any.some(child => this.testWorldCondition(child, mod, day, reader));
        }
        if ('not' in condition) return !this.testWorldCondition(condition.not, mod, day, reader);
        if ('world' in condition) {
            const counter = own(mod.manifest.world ?? {}, condition.world);
            if (!counter) return false;
            const value = reader.world(mod.id, condition.world, counter.default);
            if ('eq' in condition) return value === condition.eq;
            if ('gte' in condition) return value >= condition.gte;
            if ('lte' in condition) return value <= condition.lte;
            if ('gt' in condition) return value > condition.gt;
            return value < condition.lt;
        }
        if ('claimed' in condition) return reader.claimed(mod.id, condition.claimed) !== undefined;
        if ('day' in condition) {
            return (condition.day.min === undefined || day >= condition.day.min)
                && (condition.day.max === undefined || day <= condition.day.max);
        }
        if ('setting' in condition) {
            const value = own(mod.settings, condition.setting);
            if ('eq' in condition) return value === condition.eq;
            if (typeof value !== 'number') return false;
            if ('gte' in condition) return value >= condition.gte;
            if ('lte' in condition) return value <= condition.lte;
            if ('gt' in condition) return value > condition.gt;
            return value < condition.lt;
        }
        return false;
    }

    /** Display-time shared news lines for today's log. Makes no database reads without news declarations. */
    newsLines(): string[] {
        if (!this.registry.mods.some(mod => (mod.manifest.news?.length ?? 0) > 0)) return [];
        let day: number;
        try {
            day = this.store.readDay() ?? 0;
        } catch (error) {
            console.warn('[mods] Unable to read gameplay mod news:', error instanceof Error ? error.message : String(error));
            return [];
        }
        const reader = this.readShared();
        const lines: string[] = [];
        for (const mod of this.registry.mods) {
            const entries = mod.manifest.news ?? [];
            if (entries.length === 0) continue;
            const context: SubstitutionContext = {
                day,
                holder: (stamp: string): string => reader.claimed(mod.id, stamp)?.holder ?? '',
            };
            for (const entry of entries) {
                if (entry.when && !this.testWorldCondition(entry.when, mod, day, reader)) continue;
                lines.push("`2  " + substitute(entry.text, context));
            }
        }
        return lines;
    }

    private findBinding(key: string): { mod: SelectedMod; hook: Hook } | undefined {
        for (const mod of this.registry.mods) {
            for (const hook of mod.manifest.hooks ?? []) {
                if (mod.id + '/' + hook.id === key) return { mod, hook };
            }
        }
        return undefined;
    }

    /** Diagnostic listing of executable offer and observe bindings in stable order. */
    listOffers(): ModOfferListing[] {
        const offers: ModOfferListing[] = [];
        for (const mod of this.registry.mods) {
            for (const hook of mod.manifest.hooks ?? []) {
                const key = mod.id + '/' + hook.id;
                const common = {
                    key, modId: mod.id, hookId: hook.id, on: hook.on,
                    ...(hook.limit ? { perCharacterDay: hook.limit.perCharacterDay } : {}),
                    ...(hook.place !== undefined ? { place: hook.place } : {}),
                };
                if (hook.kind === 'offer') {
                    offers.push({
                        ...common, kind: 'offer', scene: hook.offer,
                        chancePercent: this.chancePercent(mod, hook), weight: hook.weight ?? 1,
                    });
                } else if (hook.kind === 'receive') {
                    offers.push({
                        ...common, kind: 'receive', scene: hook.scene, weight: hook.weight ?? 1,
                    });
                } else {
                    offers.push({ ...common, kind: 'observe', effects: effectsText(hook.effects) });
                }
            }
        }
        return offers.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    }

    private observeBindings(hookId: HookId): { mod: SelectedMod; hook: ObserveHook; key: string }[] {
        const bindings: { mod: SelectedMod; hook: ObserveHook; key: string }[] = [];
        for (const mod of this.registry.mods) {
            for (const hook of mod.manifest.hooks ?? []) {
                if (hook.kind === 'observe' && hook.on === hookId) {
                    bindings.push({ mod, hook, key: mod.id + '/' + hook.id });
                }
            }
        }
        return bindings.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    }

    private canApplyGold(applied: AppliedEffects, tx: ModEffectTransaction, actor: ModActor): boolean {
        if (applied.goldTaken > tx.liveGold) return false;
        const nextGold = tx.projectedGold + applied.goldGiven - applied.goldTaken;
        if (nextGold < 0 || nextGold > MAX_PLAYER_GOLD) return false;
        return actor.goldGiven + applied.goldGiven <= tx.maxGoldPerDay;
    }

    private commitEffects(
        applied: AppliedEffects, tx: ModEffectTransaction, actor: ModActor, mod: SelectedMod,
    ): void {
        if (applied.goldGiven > 0 || applied.goldTaken > 0) {
            tx.projectedGold = tx.projectedGold + applied.goldGiven - applied.goldTaken;
            tx.goldTouched = true;
        }
        actor.goldGiven += applied.goldGiven;
        for (const letter of applied.letters) tx.letters.push({ mod, letter });
    }

    private applyObserves(
        actor: ModActor, hookId: HookId, place: Place | undefined, player: Player, day: number,
        tx: ModEffectTransaction, shared: ModWorldWriter,
    ): boolean {
        let anyApplied = false;
        const holder = sanitizeName(player.name);
        for (const { mod, hook, key } of this.observeBindings(hookId)) {
            if (hook.place !== undefined && hook.place !== place) continue;
            const progress = progressFor(actor, mod);
            if (!progress) continue;
            const limit = hook.limit?.perCharacterDay;
            if (limit !== undefined && (own(actor.counts, key) ?? 0) >= limit) continue;
            const canCarry = (item: string): boolean => this.canCarry(actor, mod, progress, item);
            if (hook.when
                && !testCondition(hook.when, mod, progress, canCarry, player, this.state, day, shared)) continue;
            const draft = progressFor(actor, mod);
            if (!draft) continue;
            const draftShared = new SharedDraft(shared);
            const context = this.contextFor(player, day, mod, draftShared);
            const resolution = applyEffects(mod, draft, hook.effects, {
                day, holder, shared: draftShared,
                senderSlot: player.Record, senderAccount: player.real_name, context,
            });
            if (!resolution.ok || !this.withinBudget(actor, mod, draft)) continue;
            if (!this.canApplyGold(resolution, tx, actor)) continue;
            this.commitEffects(resolution, tx, actor, mod);
            actor.packages[mod.id] = draft;
            draftShared.commit();
            if (hook.limit) actor.counts[key] = (own(actor.counts, key) ?? 0) + 1;
            anyApplied = true;
        }
        return anyApplied;
    }

    private receiveBeacon(
        mod: SelectedMod, player: Player, day: number, shared: ModWorldReader,
    ): ModBeacon | undefined {
        return shared.beacons(mod.id).find(beacon =>
            beacon.senderSlot !== player.Record
            && beacon.senderAccount !== player.real_name
            && beaconActive(beacon, day));
    }

    private eligible(
        actor: ModActor, hookId: HookId, place: Place | undefined, player: Player, day: number,
        shared: ModWorldReader,
    ): Binding[] {
        const candidates: Binding[] = [];
        for (const mod of this.registry.mods) {
            const progress = progressFor(actor, mod);
            if (!progress) continue;
            for (const hook of mod.manifest.hooks ?? []) {
                if (hook.on !== hookId || (hook.kind !== 'offer' && hook.kind !== 'receive')) continue;
                // A binding with an origin or destination filter only matches that place.
                if (hook.place !== undefined && hook.place !== place) continue;
                let scene: string;
                let percent: number;
                let beacon: ModBeacon | undefined;
                if (hook.kind === 'receive') {
                    beacon = this.receiveBeacon(mod, player, day, shared);
                    if (!beacon) continue;
                    scene = hook.scene;
                    percent = 100;
                } else {
                    scene = hook.offer;
                    percent = this.chancePercent(mod, hook);
                }
                const binding: Binding = {
                    mod, key: mod.id + '/' + hook.id, scene, weight: hook.weight ?? 1, percent,
                    ...(beacon ? { beacon } : {}),
                };
                const limit = hook.limit?.perCharacterDay;
                if (limit !== undefined && (own(actor.counts, binding.key) ?? 0) >= limit) continue;
                const canCarry = (item: string): boolean => this.canCarry(actor, mod, progress, item);
                if (!hook.when
                    || testCondition(hook.when, mod, progress, canCarry, player, this.state, day, shared)) {
                    candidates.push(binding);
                }
            }
        }
        return candidates.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
            .filter(binding => this.draw(CHANCE_SCALE) < chanceThreshold(binding.percent));
    }

    /** Read-only items and notes shown in the ordinary player stats view. */
    stats(player: Player): ExtraStatLine[] {
        if (!this.registry.mods.some(mod => (mod.manifest.stats?.length ?? 0) > 0
            || Object.keys(mod.manifest.items ?? {}).length > 0)) return [];
        let saved: ModActor | undefined;
        let day: number;
        try {
            saved = this.store.read(player.Record);
            day = this.store.readDay() ?? saved?.day ?? 0;
        } catch (error) {
            console.warn('[mods] Unable to read gameplay mod stats:', error instanceof Error ? error.message : String(error));
            return [];
        }
        const actor: ModActor = saved ?? {
            packages: {}, day, counts: {}, offered: 0, goldGiven: 0, pending: null, pendingAt: null,
        };
        const shared = this.readShared();
        const lines: ExtraStatLine[] = [];
        let carriedStacks = 0;
        for (const mod of this.registry.mods) {
            const progress = progressFor(actor, mod);
            if (!progress) continue;
            carriedStacks += this.modStacks(mod, progress);
            const entries = mod.manifest.stats ?? [];
            if (entries.length === 0) continue;
            const context = this.contextFor(player, day, mod, shared);
            const canCarry = (item: string): boolean => this.canCarry(actor, mod, progress, item);
            for (const entry of entries) {
                if (entry.when
                    && !testCondition(entry.when, mod, progress, canCarry, player, this.state, day, shared)) continue;
                if ('text' in entry) {
                    lines.push({ kind: 'text', text: substitute(entry.text, context) });
                    continue;
                }
                const quantity = own(progress.items, entry.item) ?? 0;
                if (quantity <= 0) continue;
                const item = own(mod.manifest.items ?? {}, entry.item);
                if (item) lines.push({ kind: 'item', name: substitute(item.name, context), quantity });
            }
        }
        if (carriedStacks > 0) {
            lines.push({ kind: 'text', text: 'Story items: ' + carriedStacks + ' of ' + PACK_CAPACITY + ' slots' });
        }
        return lines;
    }

    private commandMode(): DisplayMode {
        return this.uiMode.mode === 'modern' ? 'ui' : this.uiMode.mode === 'rip' ? 'rip' : 'ansi';
    }

    private commandMatches(
        actor: ModActor, mod: SelectedMod, command: Command, player: Player, day: number,
        shared: ModWorldReader,
    ): boolean {
        const progress = progressFor(actor, mod);
        if (!progress) return false;
        const canCarry = (item: string): boolean => this.canCarry(actor, mod, progress, item);
        return !command.when
            || testCondition(command.when, mod, progress, canCarry, player, this.state, day, shared);
    }

    /** Diagnostic listing of all configured menu commands in stable order. */
    listCommands(): ModCommandListing[] {
        const commands: ModCommandListing[] = [];
        for (const mod of this.registry.mods) {
            for (const command of mod.manifest.commands ?? []) {
                commands.push({
                    id: mod.id + '/' + command.id,
                    modId: mod.id,
                    commandId: command.id,
                    on: command.on,
                    key: command.key,
                    label: command.label,
                    modes: command.modes,
                    scene: command.scene,
                    ...(command.destination ? { destination: command.destination } : {}),
                    ...(command.landmark ? { landmark: command.landmark } : {}),
                });
            }
        }
        return commands.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    }

    /** Eligible executable menu commands for the current character and display mode. */
    commands(menu: MenuHookId, player: Player): ModMenuCommand[] {
        if (!this.registry.mods.some(mod => mod.manifest.commands?.some(command =>
            command.on === menu))) return [];
        let saved: ModActor | undefined;
        let day: number;
        try {
            saved = this.store.read(player.Record);
            day = this.store.readDay() ?? saved?.day ?? 0;
        } catch (error) {
            console.warn('[mods] Unable to read gameplay mod commands:', error instanceof Error ? error.message : String(error));
            return [];
        }
        const actor: ModActor = saved ?? {
            packages: {}, day, counts: {}, offered: 0, goldGiven: 0, pending: null, pendingAt: null,
        };
        const shared = this.readShared();
        const mode = this.commandMode();
        const commands: ModMenuCommand[] = [];
        for (const mod of this.registry.mods) {
            for (const command of mod.manifest.commands ?? []) {
                if (command.on !== menu || !command.modes.includes(mode)) continue;
                if (!this.commandMatches(actor, mod, command, player, day, shared)) continue;
                const context = this.contextFor(player, day, mod, shared);
                commands.push({
                    modId: mod.id, commandId: command.id, on: command.on,
                    key: command.key, label: substitute(command.label, context), scene: command.scene,
                    ...(command.landmark ? { landmark: command.landmark } : {}),
                });
            }
        }
        return commands.sort((a, b) => {
            const ka = a.modId + '/' + a.commandId;
            const kb = b.modId + '/' + b.commandId;
            return ka < kb ? -1 : ka > kb ? 1 : 0;
        });
    }

    private async openCommand(
        mod: SelectedMod, command: Command, player: Player,
    ): Promise<'opened' | 'ineligible' | BlockedReason> {
        const outcome: { blocked?: BlockedReason } = {};
        const result = this.transact(player, (actor, day, _effects, shared) => {
            if (activePendingToken(actor) !== null) {
                outcome.blocked = 'pending';
                return undefined;
            }
            const saved = own(actor.packages, mod.id);
            if (saved && saved.version !== mod.manifest.stateVersion) {
                outcome.blocked = 'stateVersion';
                return undefined;
            }
            if (!this.commandMatches(actor, mod, command, player, day, shared)) return undefined;
            const token = randomUUID();
            actor.pending = token;
            actor.pendingAt = Date.now();
            return { offer: {
                mod, key: mod.id + '/' + command.id, scene: command.scene,
                weight: 1, percent: 100, token, destination: command.destination,
            } };
        });
        if (!result) {
            if (outcome.blocked) return outcome.blocked;
            return this.store.readDay() === undefined ? 'roundOver' : 'ineligible';
        }
        await this.visit(result.offer, player);
        return 'opened';
    }

    /** Open a selected menu command's scene after rechecking eligibility and state. */
    async runCommand(menu: MenuHookId, key: string, player: Player): Promise<boolean> {
        if (player.dead || player.is_npc) return false;
        const mode = this.commandMode();
        let match: { mod: SelectedMod; command: Command } | undefined;
        for (const mod of this.registry.mods) {
            for (const command of mod.manifest.commands ?? []) {
                if (command.on === menu && command.key === key && command.modes.includes(mode)) {
                    match = { mod, command };
                    break;
                }
            }
            if (match) break;
        }
        if (!match) return false;
        const outcome = await this.openCommand(match.mod, match.command, player);
        if (outcome === 'opened') return true;
        if (outcome === 'ineligible') return false;
        await this.io.lln(COMMAND_BLOCKED_MESSAGES[outcome]);
        return true;
    }

    /**
     * Sysop testing helper: open a menu command by its mod-id/command-id key
     * through the same mode, eligibility and transaction checks as runCommand.
     */
    async runCommandById(id: string, player: Player): Promise<void> {
        let found: { mod: SelectedMod; command: Command } | undefined;
        for (const mod of this.registry.mods) {
            for (const command of mod.manifest.commands ?? []) {
                if (mod.id + '/' + command.id === id) {
                    found = { mod, command };
                    break;
                }
            }
            if (found) break;
        }
        if (!found) throw new Error('Unknown mod command: ' + id);
        if (player.dead || player.is_npc) {
            throw new Error('Cannot run mod command ' + id + ': the active player cannot receive mod offers.');
        }
        const mode = this.commandMode();
        if (!found.command.modes.includes(mode)) {
            throw new Error('Cannot run mod command ' + id + ': it is not available in ' + mode
                + ' mode (declared modes: ' + found.command.modes.join(', ') + ').');
        }
        const outcome = await this.openCommand(found.mod, found.command, player);
        if (outcome === 'opened') return;
        if (outcome === 'ineligible') {
            throw new Error('Cannot run mod command ' + id + ': the command is not eligible for the current player.');
        }
        if (outcome === 'pending') {
            throw new Error('Cannot run mod command ' + id + ': a mod offer is already pending.');
        }
        if (outcome === 'stateVersion') {
            throw new Error('Cannot run mod command ' + id + ': saved progress for ' + found.mod.id
                + ' uses a different stateVersion.');
        }
        throw new Error('Cannot run mod command ' + id + ': the round is over.');
    }

    /** Derived achievement status and score for character reports. */
    achievements(player: Player): AchievementSummary | undefined {
        if (!this.registry.mods.some(mod => (mod.manifest.achievements?.length ?? 0) > 0)) return undefined;
        let saved: ModActor | undefined;
        let day: number;
        try {
            saved = this.store.read(player.Record);
            day = this.store.readDay() ?? saved?.day ?? 0;
        } catch (error) {
            console.warn('[mods] Unable to read gameplay mod achievements:', error instanceof Error ? error.message : String(error));
            return undefined;
        }
        const actor: ModActor = saved ?? {
            packages: {}, day, counts: {}, offered: 0, goldGiven: 0, pending: null, pendingAt: null,
        };
        const shared = this.readShared();
        const entries: AchievementSummary['entries'] = [];
        for (const mod of this.registry.mods) {
            const declared = mod.manifest.achievements ?? [];
            if (declared.length === 0) continue;
            const progress = progressFor(actor, mod);
            if (!progress) continue;
            const context = this.contextFor(player, day, mod, shared);
            const canCarry = (item: string): boolean => this.canCarry(actor, mod, progress, item);
            for (const achievement of declared) {
                entries.push({
                    name: substitute(achievement.name, context),
                    ...(achievement.description !== undefined
                        ? { description: substitute(achievement.description, context) } : {}),
                    score: achievement.score,
                    earned: testCondition(achievement.when, mod, progress, canCarry, player, this.state, day, shared),
                });
            }
        }
        if (entries.length === 0) return undefined;
        return {
            score: entries.reduce((sum, entry) => sum + (entry.earned ? entry.score : 0), 0),
            maxScore: entries.reduce((sum, entry) => sum + entry.score, 0),
            entries,
        };
    }

    private transact<T>(
        player: Player,
        apply: (actor: ModActor, day: number, effects: ModEffectTransaction, shared: ModTransactContext) => T | undefined,
        options?: { dead?: boolean; roundOver?: boolean },
        beacon?: ModBeacon,
    ): T | undefined {
        const effects = newEffectTransaction(player, this.registry.policy.maxGoldGivenPerDay);
        let day = 0;
        let result: T | undefined;
        try {
            result = this.store.transact(player.Record, player.real_name, (actor, currentDay, context) => {
                day = currentDay;
                const outcome = apply(actor, currentDay, effects, context);
                if (outcome !== undefined && effects.goldTouched) context.setGold(effects.projectedGold);
                return outcome;
            }, options);
        } catch (error) {
            console.warn('[mods] Unable to process gameplay mod state:', error instanceof Error ? error.message : String(error));
            return undefined;
        }
        if (result === undefined) return undefined;
        if (effects.goldTouched) {
            const before = player.gold;
            player.gold = effects.projectedGold;
            const delta = effects.projectedGold - before;
            if (delta !== 0) {
                this.io.events?.emitEconomy(delta > 0 ? 'gold_gained' : 'gold_lost',
                    Math.abs(delta), undefined, { source: 'mod' });
            }
        }
        if (effects.letters.length > 0) {
            for (const { mod, letter } of effects.letters) {
                try {
                    const context = this.contextFor(player, day, mod, undefined, beacon);
                    this.deliverLetter(player, {
                        subject: substitute(letter.subject, context, MAX_LETTER_SUBJECT),
                        body: substitute(letter.body, context, MAX_LETTER_BODY),
                    });
                } catch (error) {
                    console.warn('[mods] Unable to deliver gameplay mod letter:',
                        error instanceof Error ? error.message : String(error));
                }
            }
        }
        return result;
    }

    /** Apply every matching observe binding without drawing or visiting a scene. */
    observe(hookId: HookId, player: Player, place?: Place): Promise<boolean> {
        const entry = hookEntry(hookId);
        if (player.is_npc) return Promise.resolve(false);
        if (player.dead && !entry?.dead) return Promise.resolve(false);
        const matching = this.observeBindings(hookId).some(({ hook }) =>
            hook.place === undefined || hook.place === place);
        if (!matching) return Promise.resolve(false);
        const allowDead = entry?.dead === true;
        const allowRoundOver = entry?.roundOver === true;
        const options = allowDead || allowRoundOver
            ? { dead: allowDead, roundOver: allowRoundOver }
            : undefined;
        const applied = this.transact(player, (actor, day, effects, shared) =>
            this.applyObserves(actor, hookId, place, player, day, effects, shared) ? true : undefined, options);
        return Promise.resolve(applied === true);
    }

    async offer(hookId: HookId, player: Player, place?: Place): Promise<boolean> {
        if (player.dead || player.is_npc) return false;
        const policy = this.registry.policy;
        const relevant = this.registry.mods.some(mod => mod.manifest.hooks?.some(hook =>
            hook.on === hookId
            && (hook.place === undefined || hook.place === place)
            && (hook.kind === 'observe' || policy.automaticOffers)));
        if (!relevant) return false;
        const result = this.transact(player, (actor, day, effects, shared) => {
            const observed = this.applyObserves(actor, hookId, place, player, day, effects, shared);
            let offer: Offer | undefined;
            if (activePendingToken(actor) === null && actor.offered < policy.maxAutomaticOffersPerDay
                && policy.automaticOffers) {
                const candidates = this.eligible(actor, hookId, place, player, day, shared);
                if (candidates.length) {
                    let pick = this.draw(candidates.reduce((sum, candidate) => sum + candidate.weight, 0));
                    for (const binding of candidates) {
                        if (pick < binding.weight) {
                            const token = randomUUID();
                            actor.pending = token;
                            actor.pendingAt = Date.now();
                            actor.offered++;
                            actor.counts[binding.key] = (own(actor.counts, binding.key) ?? 0) + 1;
                            offer = { ...binding, token };
                            break;
                        }
                        pick -= binding.weight;
                    }
                }
            }
            if (!offer) return observed ? { observed: true } : undefined;
            return { offer, observed };
        });
        if (!result || !('offer' in result) || !result.offer) return false;
        await this.visit(result.offer, player);
        return true;
    }

    /**
     * Sysop testing helper: open one offer hook immediately, or apply one observe
     * binding immediately, skipping conditions, chance rolls, daily limits and
     * realm offer caps without consuming offer quota. Offer effects still wait
     * for the pending token so commits stay atomic.
     */
    async forceOffer(key: string, player: Player): Promise<void> {
        if (player.dead || player.is_npc) {
            throw new Error('Cannot force ' + key + ': the active player cannot receive mod offers.');
        }
        const match = this.findBinding(key);
        if (!match) throw new Error('Unknown mod binding: ' + key);
        const { mod, hook } = match;
        if (hook.kind === 'observe') {
            type ForceObserveResult = { error: string } | { observed: true };
            const result = this.transact<ForceObserveResult>(player, (actor, day, tx, shared) => {
                const progress = progressFor(actor, mod);
                if (!progress) {
                    return { error: 'saved progress for ' + mod.id + ' uses a different stateVersion.' };
                }
                const draft = progressFor(actor, mod);
                if (!draft) {
                    return { error: 'the observe effects could not be applied.' };
                }
                const draftShared = new SharedDraft(shared);
                const context = this.contextFor(player, day, mod, draftShared);
                const resolution = applyEffects(mod, draft, hook.effects, {
                    day, holder: sanitizeName(player.name), shared: draftShared,
                    senderSlot: player.Record, senderAccount: player.real_name, context,
                });
                if (!resolution.ok || !this.withinBudget(actor, mod, draft)
                    || !this.canApplyGold(resolution, tx, actor)) {
                    return { error: 'the observe effects could not be applied.' };
                }
                this.commitEffects(resolution, tx, actor, mod);
                actor.packages[mod.id] = draft;
                draftShared.commit();
                return { observed: true };
            });
            if (!result) throw new Error('Cannot force ' + key + ': the player or world state is unavailable.');
            if ('error' in result) throw new Error('Cannot force ' + key + ': ' + result.error);
            return;
        }
        if (hook.kind === 'receive') {
            type ForceResult = { error: string } | { offer: Offer };
            const result = this.transact<ForceResult>(player, (actor, day, _tx, shared) => {
                if (activePendingToken(actor) !== null) return { error: 'a mod offer is already pending.' };
                if (!progressFor(actor, mod)) {
                    return { error: 'saved progress for ' + mod.id + ' uses a different stateVersion.' };
                }
                const beacon = this.receiveBeacon(mod, player, day, shared);
                if (!beacon) {
                    return { error: 'no outstanding beacon from another player is available.' };
                }
                const token = randomUUID();
                actor.pending = token;
                actor.pendingAt = Date.now();
                return { offer: {
                    mod, key: mod.id + '/' + hook.id, scene: hook.scene,
                    weight: hook.weight ?? 1, percent: 100, token, beacon,
                } };
            });
            if (!result) throw new Error('Cannot force ' + key + ': the player or world state is unavailable.');
            if ('error' in result) throw new Error('Cannot force ' + key + ': ' + result.error);
            await this.visit(result.offer, player);
            return;
        }
        const percent = this.chancePercent(mod, hook);
        type ForceResult = { error: string } | { offer: Offer };
        const result = this.transact<ForceResult>(player, (actor) => {
            if (activePendingToken(actor) !== null) return { error: 'a mod offer is already pending.' };
            if (!progressFor(actor, mod)) {
                return { error: 'saved progress for ' + mod.id + ' uses a different stateVersion.' };
            }
            const token = randomUUID();
            actor.pending = token;
            actor.pendingAt = Date.now();
            return { offer: {
                mod, key: mod.id + '/' + hook.id, scene: hook.offer, weight: hook.weight ?? 1, percent, token,
            } };
        });
        if (!result) throw new Error('Cannot force ' + key + ': the player or world state is unavailable.');
        if ('error' in result) throw new Error('Cannot force ' + key + ': ' + result.error);
        const offer = result.offer;
        await this.visit(offer, player);
    }

    private async visit(offer: Offer, player: Player): Promise<void> {
        const slot = player.Record;
        try {
            await this.runScene(offer, player);
        } finally {
            try {
                this.store.release(slot, offer.token);
            } catch (error) {
                console.warn('[mods] Could not release scene:', error instanceof Error ? error.message : String(error));
            }
        }
    }

    private viewLine(line: SceneTextLine): SceneTextLine {
        if (typeof line === 'string') return line;
        if ('divider' in line) return { divider: true };
        return { spans: line.spans.map(span => ({
            text: span.text,
            ...(span.color !== undefined ? { color: span.color } : {}),
            ...(span.bold !== undefined ? { bold: span.bold } : {}),
        })) };
    }

    private sceneView(
        mod: SelectedMod, sceneId: string, scene: Scene, phase: ModScenePromptView['data']['phase'],
        context: SubstitutionContext, lines: readonly SceneTextLine[],
        choices?: readonly { key: string; label: string }[],
    ): PromptViewInput {
        const image = mod.artwork?.get(sceneId);
        // The original terminal output still supplies the scene and result text.
        const data: ModScenePromptView['data'] = {
            phase,
            title: substitute(mod.manifest.title, context),
            ...(scene.heading !== undefined ? { heading: substitute(scene.heading, context) } : {}),
            ...(image ? { artwork: { id: image.id, alt: substitute(image.alt, context) } } : {}),
            lines: lines.map(line => this.viewLine(line)),
            ...(phase === 'mod_choice' && choices
                ? { choices: choices.map(({ key, label }) => ({ key, label })) } : {}),
            ...(phase === 'mod_choice' ? { defaultKey: scene.default } : {}),
            ...(scene.sound !== undefined ? { sound: scene.sound } : {}),
        };
        return { kind: 'mod_scene', complete: false, data };
    }

    private async showSceneRip(mod: SelectedMod, id: string, keys: readonly string[]): Promise<boolean> {
        const art = mod.terminalArtwork?.get(id)?.rip;
        if (!art) return false;
        await this.io.output.showRipLines('MOD-' + mod.id + '/' + id, modRipPanel(art.image, keys, art.panel));
        return true;
    }

    private async writeHeading(scene: Scene, context: SubstitutionContext): Promise<void> {
        if (!scene.heading) return;
        await writeSceneLine(this.io, {
            spans: [{ text: substitute(scene.heading, context), color: 'gold', bold: true }],
        });
        await writeSceneLine(this.io, { divider: true });
    }

    private renderSceneLine(line: SceneLine, context: SubstitutionContext): SceneTextLine {
        if (typeof line === 'string') return substitute(line, context);
        if ('divider' in line) return { divider: true };
        if ('spans' in line) return { spans: substituteSpans(line.spans, context) };
        const index = this.draw(line.any.length);
        const variant = line.any[index] ?? line.any[0] ?? '';
        const authored = substitute(variant, context);
        try {
            return displaySceneLine(authored);
        } catch {
            return authored;
        }
    }

    private async drawScene(
        mod: SelectedMod, id: string, scene: Scene, context: SubstitutionContext,
    ): Promise<string | undefined> {
        const options = scene.choices.map(({ key, label }) => ({ key, label: substitute(label, context) }));
        const yesNo = options.length === 2 && options.every(option => option.key === 'Y' || option.key === 'N');
        let customRip = false;
        if (this.uiMode.mode === 'rip') {
            customRip = await this.showSceneRip(mod, id, options.map(option => option.key));
            if (!customRip) {
                const section = yesNo ? 'W5' : 'W1';
                if (!this.io.output.ripindex[section] || !this.io.output.ripindex.W1) return undefined;
                await this.io.showRip(section);
            }
        } else {
            this.io.sclrscr();
            const art = mod.terminalArtwork?.get(id)?.ansi?.image;
            if (this.uiMode.mode === 'ansi' && art
                && this.io.output.cols >= art.width + 2
                && this.io.output.rows >= art.lines.length + 8) {
                for (const line of art.lines) await this.io.lln(line, 2, false, false);
                await this.io.sln();
            }
        }

        await this.writeHeading(scene, context);
        const rendered = scene.text.map(line => this.renderSceneLine(line, context));
        for (const line of rendered) await writeSceneLine(this.io, line);
        if (this.uiMode.mode !== 'modern' && (!yesNo || customRip)) {
            if (scene.heading) await writeSceneLine(this.io, { divider: true });
            for (const option of options) {
                await this.io.lln('`$' + '(' + option.key + ') ' + '`7' + option.label);
            }
        }
        const viewLines: SceneTextLine[] = [
            ...(scene.heading !== undefined ? [{ divider: true } as const] : []),
            ...rendered,
        ];
        return this.io.prompt(null, options, 'mod_choice', {
            echo: false, defaultKey: scene.default,
            view: this.sceneView(mod, id, scene, 'mod_choice', context, viewLines, options),
        });
    }

    private visibleScene(
        offer: Offer, id: string, player: Player,
    ): { scene: Scene; day: number } | undefined {
        const { mod } = offer;
        const scene = own(mod.manifest.scenes ?? {}, id);
        if (!scene) return undefined;
        let actor: ModActor | undefined;
        let day: number;
        try {
            actor = this.store.read(player.Record);
            day = this.store.readDay() ?? actor?.day ?? 0;
        } catch (error) {
            console.warn('[mods] Unable to read scene:', error instanceof Error ? error.message : String(error));
            return undefined;
        }
        if (!actor || activePendingToken(actor) !== offer.token) return undefined;
        const progress = progressFor(actor, mod);
        if (!progress) return undefined;
        const shared = this.readShared();
        const canCarry = (item: string): boolean => this.canCarry(actor, mod, progress, item);
        const choices = scene.choices.filter(choice =>
            !choice.when
            || testCondition(choice.when, mod, progress, canCarry, player, this.state, day, shared));
        return { scene: { ...scene, choices }, day };
    }

    /** Validate against a fresh draft, including inventory capacity before risking a fight. */
    private resolveChoice(
        offer: Offer, player: Player, choice: Choice, phase: 'select' | 'victory',
        leading: readonly Effect[] = [],
    ): boolean {
        const { mod } = offer;
        return this.transact(player, (actor, day, tx, shared) => {
            if (activePendingToken(actor) !== offer.token || player.dead || player.is_npc) return undefined;
            const progress = progressFor(actor, mod);
            if (!progress) return undefined;
            const canCarry = (item: string): boolean => this.canCarry(actor, mod, progress, item);
            // Eligibility is checked at the last confirmation. Combat itself can change HP and fights.
            if (phase === 'select' && choice.when
                && !testCondition(choice.when, mod, progress, canCarry, player, this.state, day, shared)) {
                return undefined;
            }
            if ('effects' in choice) {
                const effects = leading.length > 0 ? [...leading, ...choice.effects] : choice.effects;
                const draftShared = new SharedDraft(shared);
                const context = this.contextFor(player, day, mod, draftShared, offer.beacon);
                const resolution = applyEffects(mod, progress, effects, {
                    day, holder: sanitizeName(player.name), shared: draftShared,
                    senderSlot: player.Record, senderAccount: player.real_name, context,
                });
                if (!resolution.ok || !this.withinBudget(actor, mod, progress)) return undefined;
                if (!this.canApplyGold(resolution, tx, actor)) return undefined;
                if (!choice.fight || phase === 'victory') {
                    if (offer.beacon && !shared.consumeBeacon(mod.id, offer.beacon.senderSlot)) {
                        return undefined;
                    }
                    this.commitEffects(resolution, tx, actor, mod);
                    actor.packages[mod.id] = progress;
                    draftShared.commit();
                }
            }
            return true;
        }, undefined, offer.beacon) === true;
    }

    private askSelectable(offer: Offer, player: Player, choice: Choice): 'ok' | 'closed' | 'hidden' {
        if (player.dead || player.is_npc) return 'closed';
        let actor: ModActor | undefined;
        let day: number;
        try {
            actor = this.store.read(player.Record);
            day = this.store.readDay() ?? actor?.day ?? 0;
        } catch (error) {
            console.warn('[mods] Unable to read scene:', error instanceof Error ? error.message : String(error));
            return 'closed';
        }
        if (!actor || activePendingToken(actor) !== offer.token) return 'closed';
        const current = actor;
        const progress = progressFor(current, offer.mod);
        if (!progress) return 'closed';
        if (!choice.when) return 'ok';
        const canCarry = (item: string): boolean => this.canCarry(current, offer.mod, progress, item);
        const shared = this.readShared();
        return testCondition(choice.when, offer.mod, progress, canCarry, player, this.state, day, shared)
            ? 'ok' : 'hidden';
    }

    private askAccepted(ask: ModAsk, answer: string, mod: SelectedMod): { ok: boolean; value?: number } {
        if (ask.number) {
            const text = answer.trim();
            if (!/^-?\d+$/.test(text)) return { ok: false };
            const value = Number(text);
            if (!Number.isSafeInteger(value)) return { ok: false };
            if (ask.match && !ask.match.some(match => Number(match) === value)) return { ok: false };
            if (ask.store !== undefined) {
                const field = own(mod.manifest.state ?? {}, ask.store);
                if (!field || field.type !== 'integer' || value < field.min || value > field.max) {
                    return { ok: false };
                }
            }
            return { ok: true, value };
        }
        const normalized = answer.trim().toLowerCase();
        return { ok: (ask.match ?? []).some(match => match.trim().toLowerCase() === normalized) };
    }

    private async askAnswer(ask: ModAsk, context: SubstitutionContext): Promise<string> {
        if (this.uiMode.mode === 'rip' && this.io.output.ripindex.W1) {
            await this.io.showRip('W1');
        }
        await writeSceneLine(this.io, substitute(ask.question, context));
        this.io.emitPrompt('mod_question', [], ask.number ? 'number' : 'line');
        const answer = await this.io.getstr(ask.number ? { len: 11, integer: true } : { len: 79 });
        if (this.uiMode.mode !== 'modern') await this.io.sln();
        return answer;
    }

    private async showResult(
        offer: Offer, id: string, scene: Scene, context: SubstitutionContext,
        text: string, committed: boolean,
    ): Promise<void> {
        if (this.uiMode.mode === 'rip') {
            if (!await this.showSceneRip(offer.mod, id, ['\r']) && this.io.output.ripindex.W1) {
                await this.io.showRip('W1');
            }
            await this.writeHeading(scene, context);
        } else if (scene.heading) {
            await writeSceneLine(this.io, { divider: true });
        }
        const resultLine: SceneTextLine = scene.heading
            ? { spans: [{ text, color: committed ? 'green' : 'white', bold: true }] }
            : text;
        await writeSceneLine(this.io, resultLine);
        await this.io.prompt('<Continue>', [{ key: '\r', label: 'Continue' }], 'mod_result', {
            echo: false,
            view: this.sceneView(offer.mod, id, scene, 'mod_result', context, [resultLine]),
        });
    }

    private async confirmFight(enemy: ResolvedModEnemy): Promise<boolean> {
        if (this.uiMode.mode === 'rip') {
            if (!this.io.output.ripindex.W1) return false;
            await this.io.showRip('W1');
        }
        await writeSceneLine(this.io, { divider: true });
        await writeSceneLine(this.io, enemy.name + ' - ' + enemy.hp + ' HP, ' + enemy.str + ' strength');
        await writeSceneLine(this.io, 'Costs one Forest fight. You can run. Death costs all carried gold and 10% of your experience.');
        return await this.io.prompt('Fight? [N] ', [
            { key: 'Y', label: 'Fight' }, { key: 'N', label: 'Stand down' },
        ], 'mod_choice', { defaultKey: 'N', echo: false }) === 'Y';
    }

    private async runScene(offer: Offer, player: Player): Promise<void> {
        const path = [offer.scene];
        // Each forward path is acyclic and at most eight deep. Back and return visits
        // are player driven. No transaction spans a prompt or combat round.
        for (;;) {
            const id = path[path.length - 1];
            const visible = this.visibleScene(offer, id, player);
            if (!visible) return;
            const { scene, day } = visible;
            const context = this.contextFor(player, day, offer.mod, undefined, offer.beacon);
            const key = await this.drawScene(offer.mod, id, scene, context);
            const choice = scene.choices.find(choice => choice.key === key);
            if (!choice || 'end' in choice) return;
            if ('back' in choice || 'next' in choice) {
                if (!this.resolveChoice(offer, player, choice, 'select')) return;
                if ('next' in choice) path.push(choice.next);
                else if (path.length > 1) path.pop();
                else return;
                continue;
            }

            if (choice.ask) {
                const selectable = this.askSelectable(offer, player, choice);
                if (selectable === 'closed') return;
                if (selectable === 'hidden') continue;
                const ask = choice.ask;
                const answer = await this.askAnswer(ask, context);
                if (answer.trim() === '') continue;
                const accepted = this.askAccepted(ask, answer, offer.mod);
                if (!accepted.ok) {
                    const failText = substitute(ask.fail ?? DEFAULT_ASK_FAIL, context);
                    await this.showResult(offer, id, scene, context, failText, false);
                    continue;
                }
                const leading: Effect[] = ask.store !== undefined && accepted.value !== undefined
                    ? [{ set: ask.store, value: accepted.value }] : [];
                const committed = this.resolveChoice(offer, player, choice, 'select', leading);
                const result = committed ? substitute(choice.result, context) : 'The opportunity has passed.';
                await this.showResult(offer, id, scene, context, result, committed);
                if (!offer.destination) return;
                path.length = 1;
                continue;
            }

            let committed = false;
            let failure = 'The opportunity has passed.';
            if (choice.fight) {
                const template = own(offer.mod.manifest.enemies ?? {}, choice.fight);
                if (!template) return;
                const enemy = resolveEnemy(template, player, context);
                if (player.forest_fights < 1 || player.hp < 1) {
                    failure = 'You need a Forest fight and at least one hit point to fight.';
                } else if (!await this.confirmFight(enemy)) {
                    continue;
                } else if (player.forest_fights > 0 && player.hp > 0 && this.resolveChoice(offer, player, choice, 'select')) {
                    if (await this.fightEnemy(enemy)) committed = this.resolveChoice(offer, player, choice, 'victory');
                    else failure = 'You escaped. Your foe still stands.';
                }
            } else {
                committed = this.resolveChoice(offer, player, choice, 'select');
            }
            const result = committed ? substitute(choice.result, context) : failure;
            await this.showResult(offer, id, scene, context, result, committed);
            if (!offer.destination) return;
            path.length = 1;
        }
    }
}
