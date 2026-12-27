import { EventEmitter } from 'events';
import * as path from 'path';
import { HiddenPlayerPolicy } from '@lordts/core/HiddenPlayerPolicy';
import Game from '@lordts/core/Game';
import { GameExitError } from '@lordts/core/GameExitError';
import { SessionManager } from '@lordts/core/net/SessionManager';
import type { IConnection } from '@lordts/core/net/ConnectionTypes';
import type { ISession } from '@lordts/core/types';
import type { IStorage } from '@lordts/storage/IStorage';
import type AuthManager from '@lordts/core/net/AuthManager';
import { SqliteStorage } from '@lordts/storage/SqliteStorage';
import { WebSocketSession } from '@lordts/core/net/WebSocketSession';

class TestConnection extends EventEmitter implements IConnection {
    readyState = 1;
    remoteAddress = '127.0.0.1';
    useUTF8 = true;
    supportsJsonMessages = false;
    termCols = 80;
    termRows = 24;
    send = jest.fn();
    sendJson = jest.fn();
    close = jest.fn((_code?: number, _reason?: string) => {
        this.readyState = 0;
        this.emit('close');
    });
}

const projectRoot = path.resolve(__dirname, '..', '..');

async function flushAsync(turns: number = 8): Promise<void> {
    for (let i = 0; i < turns; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
    }
}

describe('SessionManager', () => {
    test('public events are opt-in, in realm only, and separate from terminal input', async () => {
        const storage = new SqliteStorage(':memory:');
        const manager = new SessionManager(projectRoot, projectRoot, storage, {} as AuthManager);
        let finish!: () => void;
        const waiting = new Promise<void>(resolve => { finish = resolve; });
        const start = jest.spyOn(Game.prototype, 'start').mockImplementation(() => waiting);
        const conn = new TestConnection();
        conn.supportsJsonMessages = true;
        const adapter = new WebSocketSession();
        const keys = jest.spyOn(adapter, 'deliverKeys');
        const subscribe = () => conn.emit('message', Buffer.from('{"type":"subscribe","channel":"public"}'));
        const received = () => conn.sendJson.mock.calls.map(([msg]) => msg)
            .filter(msg => msg.type === 'channel_event').map(msg => msg.event);
        const enter = (user: string, name: string, hidden = false) => {
            const ctx = manager['activeContexts'].get(user)!;
            const player = ctx.player!.playerNew()!;
            ctx.player!.player = player;
            player.name = name;
            player.on_now = true;
            player.put();
            if (hidden) HiddenPlayerPolicy.hidePlayer(ctx.storage, player.Record, 1, 'test');
            ctx.events.emitSystem('login', { player: name });
            return ctx;
        };
        try {
            manager.startSession(conn, adapter, 'reader', false, true);
            subscribe();
            enter('reader', 'Rowan');
            expect(conn.sendJson).toHaveBeenCalledWith(expect.objectContaining({
                event: 'login', channels: ['public'],
            }));
            manager.publicChannel.publish({ kind: 'news', text: 'early' });
            expect(received()).toEqual([]);
            subscribe();
            subscribe();
            manager.startSession(new TestConnection(), new WebSocketSession(), 'private-account', false);
            const writer = enter('private-account', 'Elara');
            writer.events.emitSystem('login');
            manager.startSession(new TestConnection(), new WebSocketSession(), 'hidden', false);
            enter('hidden', 'Invisible', true);
            storage.appendLog('today', 'heading');
            const text = '`2First\n`%Second';
            await writer.log.logLine(text);
            expect(storage.getLogLines('today')).toContain('  `2First\n  `%Second');
            expect(received()).toEqual([{ kind: 'arrival', name: 'Elara' }, { kind: 'news', text }]);
            conn.emit('message', '{"type":"unsubscribe","channel":"public"}');
            await writer.log.logLine('muted');
            subscribe();
            conn.emit('message', '{"type":"ui_toggle","enabled":false}');
            await writer.log.logLine('terminal');
            expect(received()).toHaveLength(2);
            expect(keys).not.toHaveBeenCalled();
        } finally {
            finish();
            await flushAsync();
            start.mockRestore();
            manager.shutdown();
            storage.close();
        }
    });

    test('handleAuth rejects new auth sessions while maintenance mode is active', () => {
        const sessionManager = new SessionManager(
            '/tmp/project',
            '/tmp/project',
            {} as IStorage,
            {} as AuthManager,
        );
        const conn = new TestConnection();
        sessionManager.setMaintenanceMode(true);

        sessionManager.handleAuth(conn);

        expect(conn.send).toHaveBeenCalledWith(expect.stringContaining('maintenance'));
        expect(conn.close).toHaveBeenCalledWith(1013, 'Maintenance window');
        sessionManager.shutdown();
    });

    test('startSession rejects authenticated sessions while maintenance mode is active', () => {
        const sessionManager = new SessionManager(
            '/tmp/project',
            '/tmp/project',
            {} as IStorage,
            {} as AuthManager,
        );
        const conn = new TestConnection();
        const adapter = {
            write: jest.fn(),
            flush: jest.fn(),
            closeConnection: jest.fn(),
            lastActivityTime: Date.now(),
        } as unknown as ISession;
        sessionManager.setMaintenanceMode(true);

        sessionManager.startSession(conn, adapter, 'testuser', false);

        expect((adapter.write as jest.Mock)).toHaveBeenCalledWith(expect.stringContaining('maintenance'));
        expect((adapter.closeConnection as jest.Mock)).toHaveBeenCalled();
        expect(conn.close).toHaveBeenCalledWith(1013, 'Maintenance window');
        expect(sessionManager.getActiveSessionCount()).toBe(0);
        sessionManager.shutdown();
    });

    test.each(['return', 'death', 'killed_today', 'fields', 'inn'] as const)(
        'flushes final output and sends one logout before close (%s)', async outcome => {
            const storage = new SqliteStorage(':memory:');
            const manager = new SessionManager(projectRoot, projectRoot, storage as unknown as IStorage, {} as AuthManager);
            const conn = new TestConnection();
            conn.supportsJsonMessages = true;
            const adapter = new WebSocketSession();
            const start = jest.spyOn(Game.prototype, 'start').mockImplementationOnce(async function (this: Game) {
                adapter.write('last line');
                if (outcome === 'return') return;
                if (outcome === 'death') {
                    this.player.player = this.player.playerNew(true);
                    this.player.dead = true;
                    throw new GameExitError();
                }
                throw new GameExitError(outcome);
            });
            try {
                manager.startSession(conn, adapter, 'testuser', false);
                await flushAsync();
                const events = conn.sendJson.mock.calls.map(([event]) => event);
                const logout = events.filter(event => event.event === 'logout');
                expect(logout).toHaveLength(1);
                const text = expect.stringMatching(/^[^`]+$/);
                expect(logout[0].details).toEqual(outcome === 'return' ? {} : { reason: outcome, text });
                const order = conn.sendJson.mock.invocationCallOrder[events.indexOf(logout[0])];
                expect(conn.send).toHaveBeenCalledWith(expect.stringContaining('last line'));
                expect(conn.send.mock.invocationCallOrder[0]).toBeLessThan(order);
                expect(order).toBeLessThan(conn.close.mock.invocationCallOrder[0]);
            } finally {
                start.mockRestore();
                manager.shutdown();
                storage.close();
            }
        },
    );

    test.each([false, true])('godModeEnabled=%s configures the session god console', async enabled => {
        const storage = new SqliteStorage(':memory:');
        const manager = new SessionManager(
            projectRoot, projectRoot, storage as unknown as IStorage, {} as AuthManager,
            { godModeEnabled: enabled },
        );
        const conn = new TestConnection();
        const adapter = new WebSocketSession();
        let godMode: unknown;
        const start = jest.spyOn(Game.prototype, 'start').mockImplementationOnce(async function (this: Game) {
            godMode = (this as unknown as { io: { input: { godMode: unknown } } }).io.input.godMode;
        });
        try {
            manager.startSession(conn, adapter, 'testuser', false);
            await flushAsync();
            expect(godMode !== null).toBe(enabled);
        } finally {
            start.mockRestore();
            adapter.closeConnection();
            if (conn.readyState === 1) conn.close();
            storage.close();
            manager.shutdown();
        }
    });

    test('non-JSON sessions keep RIP screens in the raw terminal stream', async () => {
        const storage = new SqliteStorage(':memory:');
        const sessionManager = new SessionManager(
            projectRoot,
            projectRoot,
            storage as unknown as IStorage,
            {} as AuthManager,
        );
        const conn = new TestConnection();
        const adapter = new WebSocketSession();
        const sendRipSpy = jest.spyOn(adapter, 'sendRip');

        sessionManager.startSession(conn, adapter, 'testuser', true);
        conn.emit('message', '\rQ');
        await flushAsync(12);

        expect(sendRipSpy).not.toHaveBeenCalled();
        expect(conn.send).toHaveBeenCalledWith(expect.stringContaining('!|'));

        adapter.closeConnection();
        if (conn.readyState === 1) {
            conn.close();
        }
        storage.close();
        sessionManager.shutdown();
    });

    test('player stats count only visible online players via storage query', () => {
        const storage = {
            getOnlinePlayerIds: jest.fn(() => [0, 1, 2]),
            getConfig: jest.fn((name: string) => name === 'hidden_players' ? {
                '1': { hidden_since_day: 3, reason: 'inactive' },
            } : null),
        } as unknown as IStorage;
        const manager = new SessionManager(projectRoot, projectRoot, storage, {} as AuthManager);
        const record = {
            Record: 0, name: 'Hero', level: 1, hp: 20, hp_max: 20,
            gold: 10, bank: 5, exp: 0, forest_fights: 2, pvp_fights: 1,
            gem: 0, weapon: 'Stick', arm: 'Coat', str: 5, def: 5, cha: 5,
            sex: 'M', clss: 1, kids: 0, horse: false, has_fairy: false,
            amulet: false, skillw: 0, skillm: 0, skillt: 0,
            levelw: 0, levelm: 0, levelt: 0, dead: false,
        };
        const ctx = {
            storage,
            player: { player: record },
            equipment: { getTrainer: () => ({ need: 100 }) },
        };
        const stats = (manager as unknown as {
            _getPlayerStats(context: typeof ctx): { playersOnline: number } | null;
        })._getPlayerStats(ctx);
        expect(stats?.playersOnline).toBe(2);
        expect(storage.getConfig).toHaveBeenCalledTimes(1);
        manager.shutdown();
    });
});