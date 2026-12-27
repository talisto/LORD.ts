import { EventEmitter } from 'node:events';
import * as path from 'node:path';
import Game from '@lordts/core/Game';
import { SessionManager } from '@lordts/core/net/SessionManager';
import { WebSocketSession } from '@lordts/core/net/WebSocketSession';
import type AuthManager from '@lordts/core/net/AuthManager';
import type { SessionActivityInput } from '@lordts/core/net/SessionActivity';
import { SqliteStorage } from '@lordts/storage/SqliteStorage';

const root = path.resolve(__dirname, '../..');
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

describe('admin session activity', () => {
    let db: SqliteStorage;
    let manager: SessionManager;
    let finish: () => void;
    let activities: SessionActivityInput[];

    beforeEach(() => {
        db = new SqliteStorage(':memory:');
        activities = [];
        manager = new SessionManager(root, root, db, {} as AuthManager, {
            onActivity: activity => activities.push(activity),
        });
        const idle = new Promise<void>(resolve => { finish = resolve; });
        jest.spyOn(Game.prototype, 'start').mockImplementation(() => idle);
    });

    afterEach(async () => {
        finish();
        await flush();
        manager.shutdown();
        db.close();
        jest.restoreAllMocks();
    });

    function enter(name: string, mode: 'modern' | 'ansi' | 'rip' = 'modern') {
        const ws = new WebSocketSession();
        const conn = Object.assign(new EventEmitter(), {
            readyState: 1, remoteAddress: '127.0.0.1', termRows: 24, termCols: 80,
            useUTF8: true, supportsJsonMessages: false, send: jest.fn(), sendJson: jest.fn(), close: jest.fn(),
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
        ctx.events.emitSystem('login');
        jest.spyOn(ctx.log, 'logLine').mockResolvedValue(undefined);
        return { ctx, player, conn };
    }

    test('reports login, mail, pvp, deaths, economy and logout activity without mail content', async () => {
        const rowan = enter('Rowan');
        const elara = enter('Elara', 'ansi');
        expect(activities.slice(0, 2)).toMatchObject([
            { category: 'session', type: 'login', actor: 'Rowan', summary: 'Rowan entered the realm (Modern)' },
            { category: 'session', type: 'login', actor: 'Elara', summary: 'Elara entered the realm (ANSI)' },
        ]);
        expect(activities[0].details).toMatchObject({ username: 'Rowan', mode: 'Modern' });

        await rowan.ctx.mail.mailTo(elara.player.Record, 'private letter text');
        const sent = activities.filter(activity => activity.type === 'mail_sent');
        expect(sent).toMatchObject([{
            category: 'mail', actor: 'Rowan', target: 'Elara', summary: 'Rowan sent mail to Elara',
        }]);
        expect(JSON.stringify(sent)).not.toContain('private letter text');

        await elara.ctx.mail.checkMail();
        const opened = activities.filter(activity => activity.type === 'mail_opened');
        expect(opened).toMatchObject([{
            category: 'mail', actor: 'Elara', summary: 'Elara read their mail',
        }]);
        expect(JSON.stringify(opened)).not.toContain('private letter text');

        expect(rowan.ctx.onlineBattle.duels!.challenge(elara.player.Record)).toBe(true);
        elara.ctx.onlineBattle.duels!.accept(false);
        elara.ctx.onlineBattle.duels!.end('declined');
        expect(activities.filter(activity => activity.category === 'pvp').map(activity => activity.summary)).toEqual([
            'Rowan challenged Elara to an Online Duel',
            "Elara accepted Rowan's Online Duel challenge",
            "Elara declined Rowan's Online Duel challenge",
        ]);

        rowan.ctx.events.emitCombatEncounter({
            name: 'Elara', hp: 10, str: 1, weapon: 'Dagger', isPlayer: true,
        });
        rowan.ctx.events.emitCombatEnd('victory', 'Elara', 500, 61);
        expect(activities.at(-1)).toMatchObject({
            category: 'pvp', type: 'victory', actor: 'Rowan', target: 'Elara',
            summary: 'Rowan defeated Elara in an Online Duel (+500 gold, 61 exp)',
        });

        elara.ctx.events.emitCombatEncounter({
            name: 'Rowan', hp: 10, str: 1, weapon: 'Dagger', isPlayer: true,
        });
        elara.ctx.events.emitCombatEnd('defeat', 'Rowan');
        elara.ctx.events.emitPlayer('death', { killedBy: '`4Rowan' });
        elara.ctx.events.emitPlayer('death', { killedBy: '`4Rowan' });
        expect(activities.filter(activity => activity.category === 'death')).toMatchObject([{
            actor: 'Elara', target: 'Rowan', summary: 'Elara was killed by Rowan',
        }]);
        expect(activities.some(activity => activity.category === 'pvp' && activity.type === 'defeat')).toBe(false);

        rowan.ctx.events.emitPlayer('level_up', { level: 5, trainer: 'Turgon' });
        expect(activities.at(-1)).toMatchObject({
            category: 'player', summary: 'Rowan reached level 5 at Turgon',
        });
        rowan.ctx.events.emitEconomy('purchase', 100, 'Dagger');
        expect(activities.at(-1)).toMatchObject({
            category: 'economy', summary: 'Rowan bought Dagger for 100 gold',
        });

        rowan.ctx.events.emitSystem('logout', { reason: 'death' });
        rowan.ctx.events.emitSystem('logout', { reason: 'death' });
        expect(activities.filter(activity => activity.category === 'session' && activity.type === 'logout'))
            .toMatchObject([{ actor: 'Rowan', summary: 'Rowan left the realm (died)' }]);
    });
});
