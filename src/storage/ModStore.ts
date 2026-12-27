import type Database from 'better-sqlite3';

export interface ModProgress {
    version: number;
    state: Record<string, boolean | number>;
    items: Record<string, number>;
    stamps: string[];
}

export interface ModActor {
    packages: Record<string, ModProgress>;
    day: number;
    counts: Record<string, number>;
    offered: number;
    /** Gold given to this character by mod effects during the current game day. */
    goldGiven: number;
    pending: string | null;
    /** Unix milliseconds when the pending scene was reserved, or null. */
    pendingAt: number | null;
}

export interface ModClaim {
    holder: string;
    day: number;
}

/** One outstanding note left by a player for another player to find. */
export interface ModBeacon {
    senderSlot: number;
    senderAccount: string;
    senderName: string;
    note: string;
    day: number;
}

/** Shared realm reads available to conditions and display-time projections. */
export interface ModWorldReader {
    world(modId: string, worldId: string, initial: number): number;
    claimed(modId: string, stamp: string): ModClaim | undefined;
    beacons(modId: string): ModBeacon[];
}

/** Shared realm writes staged inside one mod transaction. */
export interface ModWorldWriter extends ModWorldReader {
    setWorld(modId: string, worldId: string, value: number): void;
    claim(modId: string, stamp: string, holder: string, day: number): boolean;
    setBeacon(modId: string, beacon: ModBeacon): void;
    consumeBeacon(modId: string, senderSlot: number): boolean;
}

/** Atomic writes requested by a mod transaction callback. */
export interface ModTransactContext extends ModWorldWriter {
    /** Persist a new gold value for the player in the same transaction. */
    setGold(gold: number): void;
}

export const PENDING_TIMEOUT_MS = 30 * 60 * 1000;

interface SavedActor { data: string }
interface WorldRow { value: number }
interface ClaimRow { holder: string; day: number }
interface WorldWrite { modId: string; worldId: string; value: number }
interface ClaimWrite { modId: string; stamp: string; holder: string; day: number }
interface BeaconRow {
    sender_slot: number;
    sender_account: string;
    sender_name: string;
    note: string;
    day: number;
}
interface BeaconWrite { modId: string; beacon: ModBeacon }
interface BeaconDelete { modId: string; senderSlot: number }

function object(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function count(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function timestamp(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Return the token only while it is recent enough to belong to a live scene. */
export function activePendingToken(actor: ModActor, now = Date.now()): string | null {
    if (actor.pending === null) return null;
    const pendingAt = actor.pendingAt;
    if (pendingAt === null || !timestamp(pendingAt) || now - pendingAt > PENDING_TIMEOUT_MS) {
        return null;
    }
    return actor.pending;
}

function readActor(data: string): ModActor {
    const value: unknown = JSON.parse(data);
    if (!object(value) || !object(value.packages) || !object(value.counts)
        || !Object.values(value.counts).every(count)
        || !count(value.day) || !count(value.offered)
        || !(value.goldGiven === undefined || count(value.goldGiven))
        || !(value.pending === null || typeof value.pending === 'string')
        || !(value.pendingAt === undefined || value.pendingAt === null || timestamp(value.pendingAt))) {
        throw new Error('Invalid saved mod actor');
    }
    for (const pkg of Object.values(value.packages)) {
        if (!object(pkg) || !count(pkg.version) || !object(pkg.state) || !object(pkg.items)
            || !Object.values(pkg.items).every(quantity => count(quantity) && quantity > 0 && quantity <= 3)
            || !Object.values(pkg.state).every(field => typeof field === 'boolean' || Number.isSafeInteger(field))
            || !Array.isArray(pkg.stamps) || !pkg.stamps.every(stamp => typeof stamp === 'string')) {
            throw new Error('Invalid saved mod package state');
        }
    }
    const actor = value as unknown as ModActor;
    if (actor.goldGiven === undefined) actor.goldGiven = 0;
    if (actor.pendingAt === undefined) actor.pendingAt = null;
    return actor;
}

export interface ModTransactOptions {
    /** Allow a transaction while the player record is marked dead. */
    dead?: boolean;
    /** Allow a transaction after a winner has closed the round. */
    roundOver?: boolean;
}

const WORLD_DAY_SQL = `
    SELECT json_extract(data, '$.days') AS day FROM state
    WHERE idx = 0 AND json_valid(data) AND json_extract(data, '$.won_by') = -1
`;

const WORLD_DAY_ANY_SQL = `
    SELECT json_extract(data, '$.days') AS day FROM state
    WHERE idx = 0 AND json_valid(data)
`;

const modTablesCreated = new WeakSet<object>();

export class ModStore {
    constructor(private db: Database.Database) {
        // Installed lazily. Triggers also protect saved state when mods are disabled.
        db.exec(`
            CREATE TABLE IF NOT EXISTS mod_actors (slot INTEGER PRIMARY KEY, data TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS mod_world (
                mod_id TEXT NOT NULL,
                world_id TEXT NOT NULL,
                value INTEGER NOT NULL,
                PRIMARY KEY (mod_id, world_id)
            );
            CREATE TABLE IF NOT EXISTS mod_claims (
                mod_id TEXT NOT NULL,
                stamp TEXT NOT NULL,
                holder TEXT NOT NULL,
                day INTEGER NOT NULL,
                PRIMARY KEY (mod_id, stamp)
            );
            CREATE TABLE IF NOT EXISTS mod_beacons (
                mod_id TEXT NOT NULL,
                sender_slot INTEGER NOT NULL,
                sender_account TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                note TEXT NOT NULL,
                day INTEGER NOT NULL,
                PRIMARY KEY (mod_id, sender_slot)
            );
            CREATE TRIGGER IF NOT EXISTS mod_player_retired AFTER UPDATE ON players
                WHEN NOT json_valid(OLD.data) OR json_extract(NEW.data, '$.name') IN ('', 'X')
                    OR json_extract(OLD.data, '$.name') IN ('', 'X')
                    OR json_extract(OLD.data, '$.real_name') IS NOT json_extract(NEW.data, '$.real_name')
                BEGIN DELETE FROM mod_actors WHERE slot = NEW.idx; END;
            CREATE TRIGGER IF NOT EXISTS mod_player_deleted AFTER DELETE ON players
                BEGIN DELETE FROM mod_actors WHERE slot = OLD.idx; END;
        `);
        modTablesCreated.add(db);
    }

    /** Whether this database connection created the mod tables. */
    static tablesCreated(db: object): boolean {
        return modTablesCreated.has(db);
    }

    /** Read saved package state without eligibility checks, day rollover or writes. */
    read(slot: number): ModActor | undefined {
        const saved = this.db.prepare('SELECT data FROM mod_actors WHERE slot = ?').get(slot) as SavedActor | undefined;
        return saved ? readActor(saved.data) : undefined;
    }

    /** Read the persisted game day without eligibility checks, rollover or writes. */
    readDay(): number | undefined {
        const world = this.db.prepare(WORLD_DAY_SQL).get() as { day: number } | undefined;
        return world && count(world.day) ? world.day : undefined;
    }

    /** Read one shared counter, returning the declared initial value when no row exists. */
    readWorld(modId: string, worldId: string, initial: number): number {
        const row = this.db.prepare(
            'SELECT value FROM mod_world WHERE mod_id = ? AND world_id = ?',
        ).get(modId, worldId) as WorldRow | undefined;
        return row && Number.isSafeInteger(row.value) ? row.value : initial;
    }

    /** Read one first claim for the current round, or undefined when unclaimed. */
    readClaim(modId: string, stamp: string): ModClaim | undefined {
        const row = this.db.prepare(
            'SELECT holder, day FROM mod_claims WHERE mod_id = ? AND stamp = ?',
        ).get(modId, stamp) as ClaimRow | undefined;
        return row ? { holder: row.holder, day: row.day } : undefined;
    }

    /** Read every beacon for one mod, oldest first, without expiry checks. */
    readBeacons(modId: string): ModBeacon[] {
        const rows = this.db.prepare(`
            SELECT sender_slot, sender_account, sender_name, note, day
            FROM mod_beacons WHERE mod_id = ?
            ORDER BY day ASC, sender_slot ASC
        `).all(modId) as BeaconRow[];
        return rows.map(row => ({
            senderSlot: row.sender_slot,
            senderAccount: row.sender_account,
            senderName: row.sender_name,
            note: row.note,
            day: row.day,
        }));
    }

    /** Read one player's beacon for a mod without expiry checks. */
    readBeacon(modId: string, senderSlot: number): ModBeacon | undefined {
        const row = this.db.prepare(`
            SELECT sender_slot, sender_account, sender_name, note, day
            FROM mod_beacons WHERE mod_id = ? AND sender_slot = ?
        `).get(modId, senderSlot) as BeaconRow | undefined;
        return row ? {
            senderSlot: row.sender_slot,
            senderAccount: row.sender_account,
            senderName: row.sender_name,
            note: row.note,
            day: row.day,
        } : undefined;
    }

    static retire(db: Database.Database, slot?: number, tablesPresent = false): void {
        const hasTable = (name: string): boolean => tablesPresent
            || !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
        if (hasTable('mod_actors')) {
            if (slot === undefined) db.exec('DELETE FROM mod_actors');
            else db.prepare('DELETE FROM mod_actors WHERE slot = ?').run(slot);
        }
        if (slot === undefined) {
            if (hasTable('mod_world')) db.exec('DELETE FROM mod_world');
            if (hasTable('mod_claims')) db.exec('DELETE FROM mod_claims');
            if (hasTable('mod_beacons')) db.exec('DELETE FROM mod_beacons');
        }
    }

    /** Death can invalidate normal writes while a quest fight is still unwinding. */
    release(slot: number, token: string): void {
        this.db.prepare(`
            UPDATE mod_actors SET data = json_set(data, '$.pending', NULL, '$.pendingAt', NULL)
            WHERE slot = ? AND json_extract(data, '$.pending') = ?
        `).run(slot, token);
    }

    /** Re-read player eligibility and day in the same transaction as the atomic sidecar write. */
    transact<T>(
        slot: number, account: string,
        apply: (actor: ModActor, day: number, context: ModTransactContext) => T | undefined,
        options?: ModTransactOptions,
    ): T | undefined {
        return this.db.transaction(() => {
            const deadClause = options?.dead ? '' : "AND NOT COALESCE(json_extract(data, '$.dead'), 0)";
            const player = this.db.prepare(`
                SELECT 1 FROM players WHERE idx = ? AND json_valid(data)
                    AND json_extract(data, '$.real_name') = ?
                    AND json_extract(data, '$.name') NOT IN ('', 'X')
                    ${deadClause}
                    AND NOT COALESCE(json_extract(data, '$.is_npc'), 0)
            `).get(slot, account);
            const world = this.db.prepare(options?.roundOver ? WORLD_DAY_ANY_SQL : WORLD_DAY_SQL)
                .get() as { day: number } | undefined;
            if (!player || !world || !count(world.day)) return undefined;

            const saved = this.db.prepare('SELECT data FROM mod_actors WHERE slot = ?').get(slot) as SavedActor | undefined;
            const actor = saved ? readActor(saved.data) : {
                day: world.day, offered: 0, counts: {}, packages: {}, goldGiven: 0,
                pending: null, pendingAt: null,
            };
            if (actor.day > world.day) throw new Error('Game day moved backwards');
            if (actor.day < world.day) {
                Object.assign(actor, {
                    day: world.day, offered: 0, counts: {}, goldGiven: 0, pending: null, pendingAt: null,
                });
            } else if (actor.pending === null) {
                if (actor.pendingAt !== null) actor.pendingAt = null;
            } else if (activePendingToken(actor) === null) {
                actor.pending = null;
                actor.pendingAt = null;
            }
            const worldRead = this.db.prepare(
                'SELECT value FROM mod_world WHERE mod_id = ? AND world_id = ?',
            );
            const claimRead = this.db.prepare(
                'SELECT holder, day FROM mod_claims WHERE mod_id = ? AND stamp = ?',
            );
            const beaconRead = this.db.prepare(`
                SELECT sender_slot, sender_account, sender_name, note, day
                FROM mod_beacons WHERE mod_id = ?
                ORDER BY day ASC, sender_slot ASC
            `);
            const worlds = new Map<string, number>();
            const worldWrites = new Map<string, WorldWrite>();
            const claims = new Map<string, ModClaim | null>();
            const claimWrites = new Map<string, ClaimWrite>();
            const beaconRows = new Map<string, ModBeacon[]>();
            const beaconWrites = new Map<string, BeaconWrite>();
            const beaconDeletes = new Map<string, BeaconDelete>();
            const worldKey = (modId: string, worldId: string): string => modId + '\0' + worldId;
            const claimKey = (modId: string, stamp: string): string => modId + '\0' + stamp;
            const beaconKey = (modId: string, senderSlot: number): string =>
                modId + '\0' + senderSlot;
            const claimed = (modId: string, stamp: string): ModClaim | undefined => {
                const key = claimKey(modId, stamp);
                if (!claims.has(key)) {
                    const row = claimRead.get(modId, stamp) as ClaimRow | undefined;
                    claims.set(key, row ? { holder: row.holder, day: row.day } : null);
                }
                return claims.get(key) ?? undefined;
            };
            const modBeacons = (modId: string): ModBeacon[] => {
                let rows = beaconRows.get(modId);
                if (!rows) {
                    rows = (beaconRead.all(modId) as BeaconRow[]).map(row => ({
                        senderSlot: row.sender_slot,
                        senderAccount: row.sender_account,
                        senderName: row.sender_name,
                        note: row.note,
                        day: row.day,
                    }));
                    beaconRows.set(modId, rows);
                }
                return rows;
            };
            const beacons = (modId: string): ModBeacon[] => {
                const merged = new Map<number, ModBeacon>();
                for (const beacon of modBeacons(modId)) merged.set(beacon.senderSlot, beacon);
                for (const deleted of beaconDeletes.values()) {
                    if (deleted.modId === modId) merged.delete(deleted.senderSlot);
                }
                for (const write of beaconWrites.values()) {
                    if (write.modId === modId) merged.set(write.beacon.senderSlot, write.beacon);
                }
                return Array.from(merged.values()).sort((a, b) =>
                    a.day - b.day || a.senderSlot - b.senderSlot);
            };
            let requestedGold: number | undefined;
            const context: ModTransactContext = {
                setGold(gold: number): void {
                    if (!Number.isSafeInteger(gold) || gold < 0 || gold > 2000000000) {
                        throw new Error('Invalid player gold value');
                    }
                    requestedGold = gold;
                },
                world(modId: string, worldId: string, initial: number): number {
                    const key = worldKey(modId, worldId);
                    if (!worlds.has(key)) {
                        const row = worldRead.get(modId, worldId) as WorldRow | undefined;
                        worlds.set(key, row && Number.isSafeInteger(row.value) ? row.value : initial);
                    }
                    return worlds.get(key)!;
                },
                setWorld(modId: string, worldId: string, value: number): void {
                    if (!Number.isSafeInteger(value)) throw new Error('Invalid world counter value');
                    const key = worldKey(modId, worldId);
                    worlds.set(key, value);
                    worldWrites.set(key, { modId, worldId, value });
                },
                claimed,
                claim(modId: string, stamp: string, holder: string, day: number): boolean {
                    if (claimed(modId, stamp)) return false;
                    const record = { holder, day };
                    const key = claimKey(modId, stamp);
                    claims.set(key, record);
                    claimWrites.set(key, { modId, stamp, holder, day });
                    return true;
                },
                beacons,
                setBeacon(modId: string, beacon: ModBeacon): void {
                    if (!Number.isSafeInteger(beacon.senderSlot) || beacon.senderSlot < 0
                        || typeof beacon.senderAccount !== 'string'
                        || typeof beacon.senderName !== 'string'
                        || typeof beacon.note !== 'string'
                        || !Number.isSafeInteger(beacon.day) || beacon.day < 0) {
                        throw new Error('Invalid beacon');
                    }
                    const key = beaconKey(modId, beacon.senderSlot);
                    beaconDeletes.delete(key);
                    beaconWrites.set(key, { modId, beacon: { ...beacon } });
                },
                consumeBeacon(modId: string, senderSlot: number): boolean {
                    if (!beacons(modId).some(beacon => beacon.senderSlot === senderSlot)) return false;
                    const key = beaconKey(modId, senderSlot);
                    beaconWrites.delete(key);
                    beaconDeletes.set(key, { modId, senderSlot });
                    return true;
                },
            };
            const result = apply(actor, world.day, context);
            if (result !== undefined) {
                this.db.prepare('INSERT OR REPLACE INTO mod_actors (slot, data) VALUES (?, ?)')
                    .run(slot, JSON.stringify(actor));
                if (requestedGold !== undefined) {
                    const update = this.db.prepare(`
                        UPDATE players SET data = json_set(data, '$.gold', ?)
                        WHERE idx = ? AND json_valid(data)
                            AND json_extract(data, '$.real_name') = ?
                            AND json_extract(data, '$.name') NOT IN ('', 'X')
                            AND NOT COALESCE(json_extract(data, '$.is_npc'), 0)
                    `).run(requestedGold, slot, account);
                    if (update.changes !== 1) throw new Error('Player record changed during mod transaction');
                }
                const upsertWorld = this.db.prepare(`
                    INSERT INTO mod_world (mod_id, world_id, value) VALUES (?, ?, ?)
                    ON CONFLICT(mod_id, world_id) DO UPDATE SET value = excluded.value
                `);
                for (const write of worldWrites.values()) {
                    upsertWorld.run(write.modId, write.worldId, write.value);
                }
                const insertClaim = this.db.prepare(`
                    INSERT OR IGNORE INTO mod_claims (mod_id, stamp, holder, day) VALUES (?, ?, ?, ?)
                `);
                for (const write of claimWrites.values()) {
                    insertClaim.run(write.modId, write.stamp, write.holder, write.day);
                }
                const deleteBeacon = this.db.prepare(
                    'DELETE FROM mod_beacons WHERE mod_id = ? AND sender_slot = ?',
                );
                for (const deleted of beaconDeletes.values()) {
                    deleteBeacon.run(deleted.modId, deleted.senderSlot);
                }
                const upsertBeacon = this.db.prepare(`
                    INSERT INTO mod_beacons (mod_id, sender_slot, sender_account, sender_name, note, day)
                    VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(mod_id, sender_slot) DO UPDATE SET
                        sender_account = excluded.sender_account,
                        sender_name = excluded.sender_name,
                        note = excluded.note,
                        day = excluded.day
                `);
                for (const write of beaconWrites.values()) {
                    upsertBeacon.run(write.modId, write.beacon.senderSlot, write.beacon.senderAccount,
                        write.beacon.senderName, write.beacon.note, write.beacon.day);
                }
            }
            return result;
        }).immediate();
    }
}
