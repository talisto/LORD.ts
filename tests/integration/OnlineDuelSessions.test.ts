import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import { GameExitError } from '@lordts/core/GameExitError';
import Game from '@lordts/core/Game';
import { SessionManager } from '@lordts/core/net/SessionManager';
import { WebSocketSession } from '@lordts/core/net/WebSocketSession';
import type AuthManager from '@lordts/core/net/AuthManager';
import { SqliteStorage } from '@lordts/storage/SqliteStorage';
import { queueRandomValues, clearQueuedRandomValues } from '@lordts/util/Util';

const root = path.resolve(__dirname, '../..');
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

describe('Online duels across live sessions', () => {
    let db: SqliteStorage;
    let manager: SessionManager;
    let finish: () => void;

    beforeEach(() => {
        db = new SqliteStorage(':memory:');
        manager = new SessionManager(root, root, db, {} as AuthManager);
        const idle = new Promise<void>(resolve => { finish = resolve; });
        jest.spyOn(Game.prototype, 'start').mockImplementation(() => idle);
    });

    afterEach(async () => {
        finish();
        await flush();
        manager.shutdown();
        db.close();
        clearQueuedRandomValues();
        jest.restoreAllMocks();
    });

    function enter(name: string, mode = 'modern') {
        const ws = new WebSocketSession();
        const conn = Object.assign(new EventEmitter(), {
            readyState: 1, remoteAddress: '127.0.0.1', termRows: 24, termCols: 80,
            useUTF8: true, supportsJsonMessages: true, send: jest.fn(), sendJson: jest.fn(), close: jest.fn(),
        });
        manager.startSession(conn, ws, name, mode === 'rip', mode === 'modern', mode === 'modern');
        const ctx = manager['activeContexts'].get(name)!;
        const player = ctx.player!.playerNew()!;
        ctx.player!.player = player;
        Object.assign(player, {
            name, real_name: name, on_now: true, dead: false, inn: false, hp: 10, hp_max: 10,
            str: 12, def: 0, level: 2, weapon: 'Dagger', sex: 'M', pvp_fights: 4, clss: 1,
        });
        player.put();
        ctx.battleCoordinator.bindPlayer(player.Record);
        ctx.events.emitSystem('login');
        jest.spyOn(ctx.log, 'logLine').mockResolvedValue(undefined);
        jest.spyOn(ctx.dailyMaint, 'tournamentCheck').mockResolvedValue(undefined);
        jest.spyOn(ctx.io, 'deadScreen').mockResolvedValue(undefined);
        // Advance the existing 600 ms poll only when the test requests it.
        let resume: (() => void) | undefined;
        jest.spyOn(ctx.io, 'mswait').mockImplementation(async ms => {
            if (ms === 600) await new Promise<void>(resolve => { resume = resolve; });
        });
        const stats = jest.fn();
        ws.setStatsHandler(stats);
        const events = () => conn.sendJson.mock.calls.map(([msg]) => msg).filter(msg => msg.type === 'game_event');
        const statuses = () => events().filter(msg => msg.event === 'duel_status').map(msg => msg.details);
        return {
            ctx, player, conn, events, statuses, stats,
            async key(key: string) { conn.emit('message', key); await flush(); },
            async tick() {
                if (!resume) throw new Error('No pending duel poll');
                const next = resume;
                resume = undefined;
                next();
                await flush();
            },
        };
    }

    test.each(['modern', 'ansi', 'rip'])('defender strikes first in %s, both sides agree after multiple hits', async mode => {
        const a = enter('Rowan');
        const b = enter('Elara', mode);
        const observer = enter('Bystander');
        const battle = a.ctx.onlineBattle.onlineBattle(a.ctx.player!.playerGet(b.player.Record)!);
        await flush();
        const answer = b.ctx.mail.checkMail();
        await flush();
        if (mode === 'rip') await b.key('\r');
        expect(a.statuses().at(-1).status).toBe('presented');
        queueRandomValues([0, 0, 0, 0]);
        await b.key('Y');
        expect(a.statuses().at(-1)).toMatchObject({ status: 'accepted', first: false });
        await b.key('\r');
        expect(a.statuses().at(-1).status).toBe('opponent_turn');
        await b.key('A');
        await a.tick();
        expect(a.statuses().at(-1).status).toBe('your_turn');
        expect(a.stats.mock.calls.at(-1)?.[0].hp).toBe(4);
        await a.key('A');
        await b.tick();
        expect([a.player.hp, b.player.hp]).toEqual([4, 4]);
        await b.key('A');
        await a.tick();
        expect(a.events().some(msg => msg.event === 'defeat')).toBe(true);
        expect(b.events().some(msg => msg.event === 'victory')).toBe(true);
        expect(a.stats.mock.calls.at(-1)?.[0].hp).toBe(0);
        expect(a.player.pvp_fights).toBe(3);
        expect(a.statuses().at(-1).status).toBe('finished');
        expect(new Set(a.statuses().map(status => status.duelId)).size).toBe(1);
        expect(observer.statuses()).toEqual([]);
        expect(b.statuses().length > 0).toBe(mode === 'modern');
        await a.key('\r');
        await b.key('\r');
        await Promise.all([battle, answer]);
    });

    test('only coarse activity reaches the challenger, then a decline closes both sides', async () => {
        const a = enter('Rowan');
        const b = enter('Elara');
        await a.ctx.mail.mailTo(b.player.Record, 'A letter before the challenge.');
        b.ctx.events.emitNavigation('enter', 'forest');
        b.ctx.io.emitPrompt('battle', [{ key: 'A', label: 'Attack a hidden monster' }]);
        const battle = a.ctx.onlineBattle.onlineBattle(a.ctx.player!.playerGet(b.player.Record)!);
        await flush();
        expect(a.statuses()).toEqual([{
            status: 'opponent_busy', activity: 'forest_fight', duelId: expect.any(String), opponent: 'Elara',
        }]);
        b.ctx.io.emitPrompt('write_mail', [], 'text');
        expect(a.statuses().at(-1).activity).toBe('busy');
        b.ctx.io.emitPrompt('forest_menu', [{ key: 'R', label: 'Return' }]);
        expect(a.statuses().at(-1).status).toBe('challenged');
        const answer = b.ctx.mail.checkMail();
        await flush();
        await b.key('N');
        await a.tick();
        expect(a.statuses().at(-1)).toMatchObject({ status: 'declined', self: false });
        expect(b.statuses().at(-1)).toMatchObject({ status: 'declined', self: true });
        expect(b.events().find(msg => msg.event === 'mail_received')?.details.text)
            .toEqual(['A letter before the challenge.']);
        await a.key('\r');
        await Promise.all([battle, answer]);
        expect(a.player.pvp_fights).toBe(4);
    });

    test('challenger initiative and escape reach the waiting defender', async () => {
        const a = enter('Rowan');
        const b = enter('Elara');
        const battle = a.ctx.onlineBattle.onlineBattle(a.ctx.player!.playerGet(b.player.Record)!);
        await flush();
        const answer = b.ctx.mail.checkMail();
        await flush();
        queueRandomValues([8]);
        await b.key('Y');
        expect(b.statuses().at(-1)).toMatchObject({ status: 'accepted', first: false });
        await a.tick();
        await a.key('\r');
        expect(b.statuses().at(-1).status).toBe('opponent_turn');
        await a.key('R');
        await b.tick();
        expect(b.statuses().at(-1)).toMatchObject({ status: 'fled', self: false });
        await b.key('\r');
        await Promise.all([battle, answer]);
    });

    test('a disconnect invalidates the open invitation', async () => {
        const a = enter('Rowan');
        const b = enter('Elara');
        const battle = a.ctx.onlineBattle.onlineBattle(a.ctx.player!.playerGet(b.player.Record)!);
        await flush();
        const answer = b.ctx.mail.checkMail();
        await flush();
        a.conn.emit('close');
        expect(b.statuses().at(-1).status).toBe('disconnected');
        await b.key('Y');
        await answer;
        expect(b.events().some(msg => msg.event === 'encounter')).toBe(false);
        await Promise.all([expect(battle).rejects.toBeInstanceOf(GameExitError), a.tick()]);
    });

    test.each([true, false])('withdrawal invalidates a challenge (presented = %s)', async presented => {
        const a = enter('Rowan');
        const b = enter('Elara');
        b.player.hp = 2;
        b.player.put();
        const battle = a.ctx.onlineBattle.onlineBattle(a.ctx.player!.playerGet(b.player.Record)!);
        await flush();
        const answer = presented ? b.ctx.mail.checkMail() : undefined;
        await flush();
        for (let i = 0; i < 70; i++) await a.tick();
        await a.key('R');
        await a.tick();
        expect(b.statuses().at(-1)).toMatchObject({ status: 'withdrawn', self: false });
        await a.key('\r');
        await battle;
        if (presented) await b.key('Y');
        await (answer ?? b.ctx.mail.checkMail());
        expect(b.player.hp).toBe(2);
        expect(a.player.pvp_fights).toBe(4);
        expect(b.events().filter(msg => msg.promptId === 'duel_accept')).toHaveLength(presented ? 1 : 0);
        expect(b.ctx.onlineBattle.duels?.id).toBeUndefined();
        expect(db.hasFightLock(a.player.Record)).toBe(false);
    });
});
