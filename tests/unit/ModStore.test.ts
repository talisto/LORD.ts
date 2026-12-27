import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ModStore, PENDING_TIMEOUT_MS, activePendingToken } from '@lordts/storage/ModStore';
import { SqliteStorage } from '@lordts/storage/SqliteStorage';

describe('mod persistence lifecycle', () => {
    let dir: string;
    let server: SqliteStorage;
    let admin: SqliteStorage;
    let store: ModStore;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-mod-store-'));
        const file = path.join(dir, 'lord.db');
        server = new SqliteStorage(file);
        admin = new SqliteStorage(file);
        const player = server.newPlayer()!;
        player.name = 'Hart Hero';
        player.real_name = 'harthero';
        player.put();
        const state = server.getState();
        state.days = 4;
        state.put();
        store = new ModStore(server.db);
        store.transact(0, 'harthero', actor => {
            actor.packages['town.silver-hart'] = { version: 1, state: {}, items: { dispatch: 1 }, stamps: [] };
            actor.pending = 'test-offer';
            actor.pendingAt = Date.now();
            actor.offered = 1;
            return true;
        });
    });

    afterEach(() => {
        server.close();
        admin.close();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test('read returns saved progress without requiring a live player or writing', () => {
        expect(store.read(0)).toMatchObject({
            pending: 'test-offer', offered: 1,
            packages: { 'town.silver-hart': { version: 1, items: { dispatch: 1 } } },
        });
        expect(store.read(7)).toBeUndefined();
        // Advance the persisted day without triggering rollover in a read.
        const state = server.getState();
        state.days = 6;
        state.put();
        expect(store.read(0)).toMatchObject({ day: 4, pending: 'test-offer', offered: 1 });
    });

    test('readDay reads the persisted game day without writing', () => {
        expect(store.readDay()).toBe(4);
        const state = server.getState();
        state.days = 6;
        state.put();
        expect(store.readDay()).toBe(6);
        expect(store.read(0)).toMatchObject({ day: 4, pending: 'test-offer', offered: 1 });
    });

    test('renames preserve inventory and marks for deletion retire it across connections', () => {
        const player = admin.getPlayer(0)!;
        player.name = 'Renamed';
        player.put();
        expect(store.transact(0, 'harthero', actor => actor.packages['town.silver-hart'].items.dispatch)).toBe(1);

        player.name = 'X';
        player.put();
        expect(store.transact(0, 'harthero', actor => actor.pending)).toBeUndefined();
        player.name = 'Renamed';
        player.put();
        expect(store.transact(0, 'harthero', actor => actor.packages)).toEqual({});
    });

    test('a reset of the same character invalidates pending choices', () => {
        const player = admin.getPlayer(0)!;
        player.reInit();
        player.name = 'Hart Hero';
        player.real_name = 'harthero';
        player.put();
        expect(store.transact(0, 'harthero', actor => actor.pending)).toBeNull();
    });

    test('round reset invalidates offers and rolls back when a stock write fails', () => {
        expect(() => admin.resetRoundRecords(() => { throw new Error('fixture'); })).toThrow('fixture');
        expect(store.transact(0, 'harthero', actor => actor.pending)).toBe('test-offer');
        admin.resetRoundRecords(() => {
            const state = admin.getState();
            state.days = 0;
            state.put();
        });
        expect(store.transact(0, 'harthero', actor => actor.packages)).toEqual({});
    });

    test('round reset caches the mod table check and still clears tables created later', () => {
        const fresh = new SqliteStorage(':memory:');
        try {
            const prepare = jest.spyOn(fresh.db, 'prepare');
            const modQueries = (): number => prepare.mock.calls
                .filter(call => String(call[0]).includes('sqlite_master')).length;
            fresh.resetRoundRecords(() => {});
            expect(modQueries()).toBe(1);
            prepare.mockClear();
            fresh.resetRoundRecords(() => {});
            expect(modQueries()).toBe(0);

            new ModStore(fresh.db);
            fresh.db.exec("INSERT INTO mod_actors (slot, data) VALUES (0, '{}')");
            prepare.mockClear();
            fresh.resetRoundRecords(() => {});
            expect(modQueries()).toBe(0);
            expect(fresh.db.prepare('SELECT COUNT(*) AS cnt FROM mod_actors').get()).toEqual({ cnt: 0 });
        } finally {
            fresh.close();
        }
    });

    test('round reset discovers mod tables created by another connection', () => {
        const file = path.join(dir, 'cross.db');
        const first = new SqliteStorage(file);
        let second: SqliteStorage | undefined;
        try {
            const prepare = jest.spyOn(first.db, 'prepare');
            const modQueries = (): number => prepare.mock.calls
                .filter(call => String(call[0]).includes('sqlite_master')).length;
            first.resetRoundRecords(() => {});
            expect(modQueries()).toBe(1);
            prepare.mockClear();
            first.resetRoundRecords(() => {});
            expect(modQueries()).toBe(0);

            second = new SqliteStorage(file);
            new ModStore(second.db);
            second.db.exec("INSERT INTO mod_actors (slot, data) VALUES (0, '{}')");
            first.resetRoundRecords(() => {});
            expect(modQueries()).toBe(1);
            expect(first.db.prepare('SELECT COUNT(*) AS cnt FROM mod_actors').get()).toEqual({ cnt: 0 });

            prepare.mockClear();
            first.resetRoundRecords(() => {});
            expect(modQueries()).toBe(0);
        } finally {
            second?.close();
            first.close();
        }
    });

    test('midnight invalidates pending replies without removing inventory', () => {
        const state = admin.getState();
        state.days = 5;
        state.put();
        expect(store.transact(0, 'harthero', actor => actor)).toMatchObject({
            day: 5, pending: null, offered: 0, packages: { 'town.silver-hart': { items: { dispatch: 1 } } },
        });
    });

    test('dead transactions skip only the dead guard and keep every other check', () => {
        const player = admin.getPlayer(0)!;
        player.dead = true;
        player.put();
        expect(store.transact(0, 'harthero', actor => actor.packages)).toBeUndefined();
        expect(store.transact(0, 'harthero', actor => actor.packages, { dead: true })).toEqual({
            'town.silver-hart': { version: 1, state: {}, items: { dispatch: 1 }, stamps: [] },
        });
        expect(store.transact(0, 'otherhero', actor => actor.packages, { dead: true })).toBeUndefined();

        const state = admin.getState();
        state.won_by = 0;
        state.put();
        expect(store.transact(0, 'harthero', actor => actor.packages, { dead: true })).toBeUndefined();
        state.won_by = -1;
        state.days = 5;
        state.put();
        expect(store.transact(0, 'harthero', actor => actor, { dead: true })).toMatchObject({
            day: 5, pending: null, offered: 0, packages: { 'town.silver-hart': { items: { dispatch: 1 } } },
        });

        player.is_npc = true;
        player.put();
        expect(store.transact(0, 'harthero', actor => actor.packages, { dead: true })).toBeUndefined();
    });

    test('round-over transactions skip only the open-round guard and keep every other check', () => {
        const state = admin.getState();
        state.won_by = 0;
        state.put();
        expect(store.transact(0, 'harthero', actor => actor.pending)).toBeUndefined();
        expect(store.transact(0, 'harthero', actor => actor.pending, { roundOver: true })).toBe('test-offer');
        expect(store.transact(0, 'otherhero', actor => actor.pending, { roundOver: true })).toBeUndefined();

        const player = admin.getPlayer(0)!;
        player.dead = true;
        player.put();
        expect(store.transact(0, 'harthero', actor => actor.pending, { roundOver: true })).toBeUndefined();
        expect(store.transact(0, 'harthero', actor => actor.pending, { dead: true, roundOver: true })).toBe('test-offer');
        player.dead = false;
        player.is_npc = true;
        player.put();
        expect(store.transact(0, 'harthero', actor => actor.pending, { roundOver: true })).toBeUndefined();

        player.is_npc = false;
        player.put();
        state.days = 5;
        state.put();
        expect(store.transact(0, 'harthero', actor => actor, { roundOver: true })).toMatchObject({
            day: 5, pending: null, pendingAt: null, offered: 0,
            packages: { 'town.silver-hart': { items: { dispatch: 1 } } },
        });
    });

    test('a pending token expires after thirty minutes and a new reservation replaces it', () => {
        const now = Date.now();
        const saved = store.read(0)!;
        expect(activePendingToken(saved, now)).toBe('test-offer');

        store.transact(0, 'harthero', actor => {
            actor.pendingAt = now - PENDING_TIMEOUT_MS - 1;
            return true;
        });
        expect(activePendingToken(store.read(0)!, now)).toBeNull();
        expect(activePendingToken(store.read(0)!, now - PENDING_TIMEOUT_MS - 2)).toBe('test-offer');

        const replacement = store.transact(0, 'harthero', actor => {
            expect(actor.pending).toBeNull();
            expect(actor.pendingAt).toBeNull();
            actor.pending = 'new-offer';
            actor.pendingAt = now;
            return actor.pending;
        });
        expect(replacement).toBe('new-offer');
        expect(store.read(0)).toMatchObject({ pending: 'new-offer', pendingAt: now });
    });

    test('a saved pending token without a timestamp is treated as expired', () => {
        server.db.prepare("UPDATE mod_actors SET data = json_remove(data, '$.pendingAt') WHERE slot = 0").run();
        expect(store.read(0)?.pending).toBe('test-offer');
        expect(store.read(0)?.pendingAt).toBeNull();
        expect(store.transact(0, 'harthero', actor => actor.pending)).toBeNull();
        expect(store.read(0)).toMatchObject({ pending: null, pendingAt: null });
    });

    test('readActor rejects an invalid pending timestamp', () => {
        server.db.prepare("UPDATE mod_actors SET data = json_set(data, '$.pendingAt', -1) WHERE slot = 0").run();
        expect(() => store.read(0)).toThrow('Invalid saved mod actor');
        server.db.prepare("UPDATE mod_actors SET data = json_set(data, '$.pendingAt', 'soon') WHERE slot = 0").run();
        expect(() => store.read(0)).toThrow('Invalid saved mod actor');
    });

    test('release clears a matching fresh token and its timestamp only', () => {
        store.release(0, 'other-offer');
        expect(store.read(0)).toMatchObject({ pending: 'test-offer' });
        expect(store.read(0)?.pendingAt).toEqual(expect.any(Number));
        store.release(0, 'test-offer');
        expect(store.read(0)).toMatchObject({ pending: null, pendingAt: null });
    });

    test('setGold updates the players row and mod row in one transaction', () => {
        const result = store.transact(0, 'harthero', (actor, _day, context) => {
            context.setGold(1234);
            actor.goldGiven = 50;
            return true;
        });
        expect(result).toBe(true);
        expect(admin.getPlayer(0)?.gold).toBe(1234);
        expect(store.read(0)).toMatchObject({ goldGiven: 50, pending: 'test-offer' });
    });

    test('a thrown transaction rolls back both the players row and the mod row', () => {
        const beforeGold = admin.getPlayer(0)!.gold;
        const beforeActor = store.read(0);
        expect(() => store.transact(0, 'harthero', (actor, _day, context) => {
            context.setGold(99);
            actor.goldGiven = 10;
            throw new Error('boom');
        })).toThrow('boom');
        expect(admin.getPlayer(0)?.gold).toBe(beforeGold);
        expect(store.read(0)).toEqual(beforeActor);
    });

    test('setGold uses the player idx and account guards and rejects invalid gold', () => {
        const beforeGold = admin.getPlayer(0)!.gold;
        expect(store.transact(0, 'otherhero', (_actor, _day, context) => {
            context.setGold(99);
            return true;
        })).toBeUndefined();
        expect(admin.getPlayer(0)?.gold).toBe(beforeGold);
        expect(() => store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setGold(-1);
            return true;
        })).toThrow('Invalid player gold value');
        expect(admin.getPlayer(0)?.gold).toBe(beforeGold);
    });

    test('daily gold given resets at day rollover and old saved rows default to zero', () => {
        store.transact(0, 'harthero', (actor, _day, context) => {
            context.setGold(200);
            actor.goldGiven = 700;
            return true;
        });
        expect(store.read(0)?.goldGiven).toBe(700);

        server.db.prepare("UPDATE mod_actors SET data = json_remove(data, '$.goldGiven') WHERE slot = 0").run();
        expect(store.read(0)?.goldGiven).toBe(0);

        const state = admin.getState();
        state.days = 5;
        state.put();
        expect(store.transact(0, 'harthero', actor => actor)).toMatchObject({
            day: 5, goldGiven: 0, offered: 0, counts: {},
        });
        expect(admin.getPlayer(0)?.gold).toBe(200);
    });

    test('world counters read the declared initial value and accumulate across players and connections', () => {
        const second = admin.newPlayer()!;
        second.name = 'Second Hero';
        second.real_name = 'secondhero';
        second.put();

        expect(store.readWorld('town.bridge', 'fund', 2)).toBe(2);
        expect(store.transact(0, 'harthero', (_actor, _day, context) => {
            const before = context.world('town.bridge', 'fund', 2);
            context.setWorld('town.bridge', 'fund', before + 1);
            return true;
        })).toBe(true);

        const otherStore = new ModStore(admin.db);
        expect(otherStore.readWorld('town.bridge', 'fund', 2)).toBe(3);
        expect(otherStore.transact(second.Record as number, 'secondhero', (_actor, _day, context) => {
            const before = context.world('town.bridge', 'fund', 2);
            context.setWorld('town.bridge', 'fund', before + 1);
            return true;
        })).toBe(true);
        expect(store.readWorld('town.bridge', 'fund', 2)).toBe(4);
    });

    test('staged world and claim writes roll back when a transaction is skipped or throws', () => {
        expect(store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setWorld('town.bridge', 'fund', 5);
            context.claim('town.bridge', 'patron', 'Hart Hero', 4);
            return undefined;
        })).toBeUndefined();
        expect(store.readWorld('town.bridge', 'fund', 0)).toBe(0);
        expect(store.readClaim('town.bridge', 'patron')).toBeUndefined();

        expect(() => store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setWorld('town.bridge', 'fund', 9);
            context.claim('town.bridge', 'patron', 'Hart Hero', 4);
            throw new Error('boom');
        })).toThrow('boom');
        expect(store.readWorld('town.bridge', 'fund', 0)).toBe(0);
        expect(store.readClaim('town.bridge', 'patron')).toBeUndefined();
    });

    test('first claims record only once and round reset clears shared rows', () => {
        store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setWorld('town.bridge', 'fund', 2);
            return true;
        });
        expect(store.transact(0, 'harthero', (_actor, _day, context) =>
            context.claim('town.bridge', 'patron', 'Hart Hero', 4))).toBe(true);
        expect(store.readClaim('town.bridge', 'patron')).toEqual({ holder: 'Hart Hero', day: 4 });
        expect(store.transact(0, 'harthero', (_actor, _day, context) =>
            context.claim('town.bridge', 'patron', 'Second Hero', 4))).toBe(false);
        expect(store.readClaim('town.bridge', 'patron')).toEqual({ holder: 'Hart Hero', day: 4 });

        ModStore.retire(admin.db, 0);
        expect(store.readWorld('town.bridge', 'fund', 0)).toBe(2);
        expect(store.readClaim('town.bridge', 'patron')).toEqual({ holder: 'Hart Hero', day: 4 });

        expect(() => admin.resetRoundRecords(() => { throw new Error('fixture'); })).toThrow('fixture');
        expect(store.readWorld('town.bridge', 'fund', 0)).toBe(2);
        expect(store.readClaim('town.bridge', 'patron')).toEqual({ holder: 'Hart Hero', day: 4 });

        admin.resetRoundRecords(() => {});
        expect(store.readWorld('town.bridge', 'fund', 0)).toBe(0);
        expect(store.readClaim('town.bridge', 'patron')).toBeUndefined();
    });

    test('beacons persist by mod and sender slot, replace on rewrite and consume once', () => {
        const beacon = {
            senderSlot: 0, senderAccount: 'harthero', senderName: 'Hart Hero', note: 'First note.', day: 4,
        };
        expect(store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setBeacon('town.bridge', beacon);
            return true;
        })).toBe(true);
        expect(store.readBeacons('town.bridge')).toEqual([beacon]);
        expect(store.readBeacon('town.bridge', 0)).toEqual(beacon);
        expect(store.readBeacon('town.bridge', 1)).toBeUndefined();
        expect(new ModStore(admin.db).readBeacons('town.bridge')).toEqual([beacon]);

        const replacement = { ...beacon, senderName: 'Renamed', note: 'Second note.' };
        store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setBeacon('town.bridge', replacement);
            return true;
        });
        expect(store.readBeacons('town.bridge')).toEqual([replacement]);

        expect(store.transact(0, 'harthero', (_actor, _day, context) =>
            context.consumeBeacon('town.bridge', 1))).toBe(false);
        expect(store.readBeacons('town.bridge')).toEqual([replacement]);

        expect(store.transact(0, 'harthero', (_actor, _day, context) => {
            context.consumeBeacon('town.bridge', 0);
            return true;
        })).toBe(true);
        expect(store.readBeacons('town.bridge')).toEqual([]);
    });

    test('beacon reads order oldest first and round reset clears them while slot retirement keeps them', () => {
        const early = { senderSlot: 1, senderAccount: 'otherhero', senderName: 'Other', note: 'Early.', day: 3 };
        const late = { senderSlot: 0, senderAccount: 'harthero', senderName: 'Hart Hero', note: 'Late.', day: 4 };
        store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setBeacon('town.bridge', late);
            context.setBeacon('town.bridge', early);
            return true;
        });
        expect(store.readBeacons('town.bridge')).toEqual([early, late]);

        expect(store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setBeacon('town.other', early);
            return undefined;
        })).toBeUndefined();
        expect(store.readBeacons('town.other')).toEqual([]);

        expect(() => store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setBeacon('town.other', early);
            throw new Error('boom');
        })).toThrow('boom');
        expect(store.readBeacons('town.other')).toEqual([]);

        ModStore.retire(admin.db, 0);
        expect(store.readBeacons('town.bridge')).toEqual([early, late]);

        expect(() => admin.resetRoundRecords(() => { throw new Error('fixture'); })).toThrow('fixture');
        expect(store.readBeacons('town.bridge')).toEqual([early, late]);

        admin.resetRoundRecords(() => {});
        expect(store.readBeacons('town.bridge')).toEqual([]);
    });

    test('mod_beacons is a system table excluded from IGM table listings', () => {
        store.transact(0, 'harthero', (_actor, _day, context) => {
            context.setBeacon('town.bridge', {
                senderSlot: 0, senderAccount: 'harthero', senderName: 'Hart Hero', note: 'Note.', day: 4,
            });
            return true;
        });
        expect(admin.listIgmTables().map(table => table.name)).not.toContain('mod_beacons');
    });
});
