/**
 * SessionManager - Game session lifecycle management for LORD
 *
 * Handles creation, tracking, idle monitoring, and cleanup of game sessions.
 * Shared across all connection types (WebSocket, Telnet, CLI).
 */

'use strict';

import { PublicChannel } from './PublicChannel';
import { GameContext } from '../GameContext';
import { dispStr } from '@lordts/util/Util';
import { stripBacktickCodes } from '@lordts/util/Backtick';
import { exitText, GameExitError } from '../GameExitError';
import type { IConnection } from './ConnectionTypes';
import type { ISession } from '../types';
import type { IStorage } from '@lordts/storage/IStorage';
import type AuthManager from './AuthManager';
import AuthHandler from './AuthHandler';
import { SessionLogger } from './SessionLogger';
import { HiddenPlayerPolicy } from '../HiddenPlayerPolicy';
import { DuelSession } from './DuelSession';
import { returnKeyForPrompt, type ReturnPrompt } from './ReturnToTown';
import type { MailDeliveryNotice, MailOpenNotice } from '../Mail';
import type { EconomyEvent, GameEvent } from '../GameEvents';
import { activityName, activityText, type SessionActivityInput } from './SessionActivity';

import * as Sentry from '@sentry/node';

interface RipToggleMessage {
    type: 'rip_toggle';
    enabled: boolean;
}

interface UiToggleMessage {
    type: 'ui_toggle';
    enabled: boolean;
}

interface ResizeMessage {
    type: 'resize';
    rows: number;
    cols: number;
}

interface ReturnToTownMessage {
    type: 'return_to_town';
}

interface SlaughterTargetMessage {
    type: 'slaughter_target';
    record: number;
}

interface TrackedPrompt extends ReturnPrompt {
    serial: number;
    roster?: Map<number, string>;
}

export interface SessionManagerOptions {
    /** Development switch that exposes the in-game god console on web sessions. */
    godModeEnabled?: boolean;
    /** Optional observer for plain admin activity summaries. */
    onActivity?: (activity: SessionActivityInput) => void;
}

interface SessionActivityState {
    pvpOpponent?: string;
    lastDeath?: string;
    lastDeathAt?: number;
}

const formatCount = (value: number): string => value.toLocaleString('en-US');

export class SessionManager {
    readonly publicChannel = new PublicChannel();
    private nextNodeId = 1;
    private activeSessions = new Map<string, ISession>();
    private activeContexts = new Map<string, GameContext>();
    private idleMonitorInterval: ReturnType<typeof setInterval>;
    private maintenanceMode = false;
    private godModeEnabled: boolean;
    private readonly onActivity?: (activity: SessionActivityInput) => void;

    /** Server idle timeout in milliseconds (15 minutes). */
    private readonly SERVER_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
    private readonly MAINTENANCE_MESSAGE = '\r\n\x1b[1;33m*** The realm is closed for maintenance. Please try again shortly. ***\x1b[0m\r\n';

    /**
     * Callback invoked when a player connects or disconnects.
     * Set by the WebSocket handler to broadcast events to all clients.
     */
    onPlayerEvent?: (eventType: 'player_connect' | 'player_disconnect', username: string) => void;

    constructor(
        private projectRoot: string,
        private execDir: string,
        private storage: IStorage,
        private authManager: AuthManager,
        options: SessionManagerOptions = {},
    ) {
        this.godModeEnabled = options.godModeEnabled === true;
        this.onActivity = options.onActivity;
        // ── Session idle monitor ─────────────────────────────────────────
        // Check once per minute for sessions that haven't received input
        // in SERVER_IDLE_TIMEOUT_MS and forcibly close them.
        this.idleMonitorInterval = setInterval(() => {
            this.checkIdleSessions();
        }, 60_000);
        this.idleMonitorInterval.unref();
    }

    setMaintenanceMode(active: boolean): void {
        this.maintenanceMode = active;
    }

    getActiveSessionCount(): number {
        return this.activeSessions.size;
    }

    closeAllSessionsForMaintenance(): void {
        for (const [username, gameConsole] of this.activeSessions) {
            console.log(`[session] ${username}: closing for maintenance window`);
            const ctx = this.activeContexts.get(username);
            if (ctx) {
                ctx.markPlayerOffline();
            }
            gameConsole.write(this.MAINTENANCE_MESSAGE);
            gameConsole.flush();
            gameConsole.closeConnection();
        }
    }

    /**
     * Start the auth flow on a connection (BBS-style login/registration).
     */
    handleAuth(conn: IConnection, initialRip: boolean = false): void {
        if (this.maintenanceMode) {
            if (conn.readyState === 1) {
                conn.send(this.MAINTENANCE_MESSAGE);
            }
            conn.close(1013, 'Maintenance window');
            return;
        }

        new AuthHandler(conn, {
            initialRip,
            systemName: process.env.LORD_SYSTEM_NAME || 'The Realm',
            startGameSession: (c, ioAdapter, username, rip) => this.startSession(c, ioAdapter, username, rip),
            authManager: this.authManager,
            onAuthEvent: (event, username) => this._reportAuthActivity(event, username),
        }, this.projectRoot);
    }

    /**
     * Start a game session for an authenticated user.
     * The caller is responsible for creating and providing the ISession.
     */
    startSession(conn: IConnection, adapter: ISession, username: string, ripEnabled: boolean, uiEnabled: boolean = false, viewsEnabled: boolean = false): void {
        if (this.maintenanceMode) {
            adapter.write(this.MAINTENANCE_MESSAGE);
            adapter.flush();
            adapter.closeConnection();
            if (conn.readyState === 1) {
                conn.close(1013, 'Maintenance window');
            }
            return;
        }

        const nodeId = this.nextNodeId++;
        const remoteIp = conn.remoteAddress;

        // ── Multi-login protection ─────────────────────────────────────
        const existingConsole = this.activeSessions.get(username);
        if (existingConsole) {
            console.log(`[session] ${username}: kicking existing session (new login from ${remoteIp})`);
            existingConsole.write(
                '\r\n\x1b[1;33m*** You have logged in from another location. This session is closing. ***\x1b[0m\r\n'
            );
            existingConsole.flush();
            existingConsole.closeConnection();
        }
        this.activeSessions.set(username, adapter);

        // Wire output: adapter → connection
        adapter.setOutputHandler?.((data: string) => {
            if (conn.readyState === 1) conn.send(data);
        });
        adapter.setInputOverflowHandler?.((reason: string) => {
            console.warn(`[session] ${username}: closing connection (${reason})`);
            if (conn.readyState === 1) {
                try {
                    conn.send('\r\n\x1b[1;31m*** Input limit exceeded ***\x1b[0m\r\n');
                } catch (_e) { /* ignore */ }
                conn.close(4009, 'Input limit exceeded');
            }
        });

        // JSON side-channels (RIP, stats) - only for connections that support JSON
        if (conn.supportsJsonMessages) {
            adapter.setRipHandler?.((msg) => {
                conn.sendJson(msg);
            });

            adapter.setStatsHandler?.((stats) => {
                conn.sendJson({ type: 'player_stats', stats });
            });
        }

        // Build the game context
        const ctx = new GameContext(this.execDir, adapter, username, ripEnabled, remoteIp, nodeId, this.storage, uiEnabled, this.godModeEnabled, viewsEnabled);
        this.activeContexts.set(username, ctx);
        ctx.mail.onDelivered = notice => this._notifyMailDelivery(notice);
        ctx.mail.onMailOpened = notice => this._reportMailOpened(notice);
        const duels = new DuelSession(ctx, record => this._onlineContext(record)?.onlineBattle.duels,
            activity => this._emitActivity(activity));
        ctx.onlineBattle.duels = duels;
        ctx.mail.isCurrentChallenge = (record, id) => duels.matches(record, id);

        let entered = false;
        let leaveReported = false;
        const activityState: SessionActivityState = {};
        const sessionName = () => activityName(ctx.player?.player?.name) || activityName(username) || 'A warrior';
        const reportLeave = (reason: string) => {
            if (!entered || leaveReported) return;
            leaveReported = true;
            const name = sessionName();
            this._emitActivity({
                category: 'session',
                type: 'logout',
                actor: name,
                summary: name + ' left the realm (' + this._exitReasonLabel(reason) + ')',
                details: { username, reason, mode: this._activityMode(ctx) },
            });
        };
        let unsubscribe: (() => void) | undefined;
        const leaveChannel = () => {
            unsubscribe?.();
            unsubscribe = undefined;
        };
        const active = () => this.activeContexts.get(username) === ctx && conn.readyState === 1;

        let serial = 0;
        let lastPrompt: TrackedPrompt | null = null;
        let returnSteps = 0;
        const resetControls = () => {
            lastPrompt = null;
            returnSteps = 0;
        };
        const returnFromMenu = () => {
            const prompt = lastPrompt;
            const key = returnKeyForPrompt(prompt);
            if (!key || !prompt || !active() || !ctx.modern || returnSteps >= 4) {
                returnSteps = 0;
                return;
            }
            lastPrompt = null;
            returnSteps = prompt.promptId === 'main_menu' ? 0 : returnSteps + 1;
            adapter.deliverKeys(key);
        };

        ctx.log.onEntry = text => this.publicChannel.publish({ kind: 'news', text });
        ctx.events.on(event => {
            if (event.category === 'module' || event.category === 'combat') resetControls();
            if (event.category === 'combat' || (event.category === 'prompt' && event.view?.kind === 'duel')) {
                adapter.invalidateStats?.();
            }
            if (event.category === 'navigation') {
                lastPrompt = null;
                if (event.location === 'town' && event.event === 'enter') returnSteps = 0;
            }
            if (event.category !== 'prompt') return;
            serial++;
            const view = event.view;
            const roster = view?.kind === 'report' && view.data.topic === 'rankings' && view.data.roster
                ? new Map(view.data.roster.map(entry => [entry.record, entry.name]))
                : undefined;
            lastPrompt = { ...event, serial, roster };
            if (event.promptId === 'main_menu') returnSteps = 0;
            if (returnSteps) returnFromMenu();
        });
        // The system login fires after the player record is saved, across all transports.
        ctx.events.on(event => {
            if (event.category !== 'system') return;
            if (event.event === 'logout') {
                const reason = typeof event.details?.reason === 'string' ? event.details.reason : 'quit';
                reportLeave(reason);
                entered = false;
                resetControls();
                leaveChannel();
            }
            if (event.event !== 'login' || entered || !active()) return;
            const player = ctx.player?.player;
            if (!player?.on_now) return;
            entered = true;
            leaveReported = false;
            if (player.name && HiddenPlayerPolicy.isVisiblePlayer(ctx.storage, player)) {
                this.publicChannel.publish({ kind: 'arrival', name: player.name });
            }
            const name = sessionName();
            const mode = this._activityMode(ctx);
            this._emitActivity({
                category: 'session',
                type: 'login',
                actor: name,
                summary: name + ' entered the realm (' + mode + ')',
                details: { username, mode, node: nodeId },
            });
        });
        ctx.events.on(event => this._observeSessionActivity(ctx, username, event, activityState));

        // Wire game events to JSON-capable transports (WebSocket).
        // The GameEvents emitter fires synchronously; the listener forwards
        // each event as a JSON message to the client.
        if (conn.supportsJsonMessages) {
            ctx.events.on((event) => {
                if (conn.readyState === 1) {
                    const login = event.category === 'system' && event.event === 'login' && entered;
                    const controls = event.category === 'prompt' && ctx.modern && lastPrompt
                        ? { serial: lastPrompt.serial, canReturnToTown: !!returnKeyForPrompt(lastPrompt) } : {};
                    conn.sendJson({ type: 'game_event', ...event, ...controls, ...(login ? { channels: ['public'] } : {}) });
                }
            });
        }

        // ── Debug session logger (opt-in via DEBUG_LEVEL + DEBUG_PLAYERS env vars) ──
        const sessionLogger = SessionLogger.create(ctx.runtimeDir, username, ctx.events);
        if (sessionLogger) {
            sessionLogger.info('ip=' + remoteIp + ' node=' + nodeId + ' rip=' + ripEnabled + ' ui=' + uiEnabled);
        }

        // Wire up RIP sender for JSON-based transports
        if (ctx.rip) {
            ctx.fileUtils.buildRipIndex();
        }

        // Structured RIP messages are only valid for transports that support
        // the JSON side-channel. Telnet RIP terminals expect raw inline !|...
        // commands in the terminal stream.
        if (conn.supportsJsonMessages && adapter.sendRip) {
            ctx.display.setRipSender((section: string, lines: string[]) => {
                adapter.sendRip?.({
                    type: 'rip',
                    action: 'show',
                    section,
                    lines,
                });
            });
        }

        // Handle control messages (e.g. rip_toggle, ui_toggle)
        adapter.onControlMessage = (msg: Record<string, unknown>) => {
            if (msg.type === 'subscribe' || msg.type === 'unsubscribe') {
                if (msg.channel !== 'public') return;
                if (msg.type === 'unsubscribe') {
                    leaveChannel();
                } else if (!unsubscribe && entered && active() && ctx.modern && conn.supportsJsonMessages) {
                    unsubscribe = this.publicChannel.subscribe(event => {
                        if (active() && ctx.modern && (conn.bufferedAmount ?? 0) < 65536) {
                            conn.sendJson({ type: 'channel_event', channel: 'public', event });
                        }
                    });
                }
                return;
            }
            if (msg && msg.type === 'rip_toggle') {
                ctx.rip = msg.enabled as boolean;
                if (msg.enabled && Object.keys(ctx.ripindex).length === 0) {
                    ctx.fileUtils.buildRipIndex();
                }
            }
            if (msg && msg.type === 'ui_toggle') {
                ctx.modern = msg.enabled as boolean;
            }
            if (msg.type === 'return_to_town' || msg.type === 'slaughter_target') {
                if (!active() || !ctx.modern || !lastPrompt || lastPrompt.source === 'module' ||
                    msg.serial !== lastPrompt.serial) return;
                if (msg.type === 'return_to_town') {
                    returnFromMenu();
                    return;
                }
                const record = msg.record;
                if (lastPrompt.promptId !== 'slaughter_menu' || typeof record !== 'number' ||
                    !lastPrompt.roster?.has(record)) return;
                const name = lastPrompt.roster.get(record);
                const target = ctx.player?.playerGet(record);
                resetControls();
                if (!target || !HiddenPlayerPolicy.isVisiblePlayer(ctx.storage, target) ||
                    target.dead || target.inn || dispStr(target.name).trim() !== name) {
                    // Refresh the list if a warrior disappeared while it was open.
                    adapter.deliverKeys('L');
                    return;
                }
                if (ctx.input.selectPlayer(record)) adapter.deliverKeys('S');
                return;
            }
            if (msg.type === 'ui_toggle' || msg.type === 'rip_toggle') resetControls();
            if (!ctx.modern) {
                leaveChannel();
            }
        };

        // Wire up player stats provider
        adapter.setStatsProvider?.(() => this._getPlayerStats(ctx));

        // Hook into player on_now changes to broadcast connect/disconnect
        try {
            if (ctx.player) {
                ctx.player.on_player_event = (eventType: 'player_connect' | 'player_disconnect', uname: string) => {
                    try { this.onPlayerEvent?.(eventType, uname); } catch (_e) { /* ignore */ }
                };
            }
        } catch (_e) { /* ignore */ }

        console.log(`[session] ${username} connected (node ${nodeId}, rip=${ripEnabled}, ui=${uiEnabled}, ip=${remoteIp})`);

        // ── Initialize terminal dimensions from connection ────────────
        // For Telnet: populated by NAWS negotiation before session start.
        // For WebSocket: defaults (80x24); updated live via resize messages.
        if (conn.termCols > 0) adapter.cols = conn.termCols;
        if (conn.termRows > 0) adapter.rows = conn.termRows;

        // ── Connection → Game (input via deliverKeys) ────────────────
        conn.on('message', (data: Buffer | string) => {
            this._handleSessionMessage(data, adapter, resetControls);
        });

        // ── Telnet live resize (RFC 1073 NAWS) ───────────────────────
        conn.on('resize', ({ cols, rows }: { cols: number; rows: number }) => {
            adapter.cols = cols;
            adapter.rows = rows;
        });

        conn.on('close', () => {
            resetControls();
            leaveChannel();
            duels.end('disconnected');
            reportLeave('disconnected');
            console.log(`[session] ${username} disconnected`);
            ctx.markPlayerOffline();
            adapter.closeConnection();
        });

        // ── Run the game (async) ─────────────────────────────────────
        void this._runGameLoop(ctx, adapter, conn, username, sessionLogger, reportLeave).finally(leaveChannel);
    }

    private _onlineContext(record: number): GameContext | undefined {
        if (!Number.isSafeInteger(record) || record < 0) return;
        for (const ctx of this.activeContexts.values()) {
            const player = ctx.player?.player;
            if (player?.Record === record && player.on_now) return ctx;
        }
    }

    private _emitActivity(activity: SessionActivityInput): void {
        if (!this.onActivity) return;
        try {
            this.onActivity({
                ...activity,
                ...(activity.actor ? { actor: activityText(activity.actor, 64) } : {}),
                ...(activity.target ? { target: activityText(activity.target, 64) } : {}),
                summary: activityText(activity.summary),
            });
        } catch (_e) {
            // Admin activity observers must never affect gameplay.
        }
    }

    private _activityMode(ctx: GameContext): string {
        return ctx.modern ? 'Modern' : ctx.rip ? 'RIP' : 'ANSI';
    }

    private _activityActor(ctx: GameContext, username: string): string {
        return activityName(ctx.player?.player?.name) || activityName(username) || 'A warrior';
    }

    private _activityPlayerName(record: unknown): string | undefined {
        if (typeof record !== 'number' || !Number.isSafeInteger(record) || record < 0) return undefined;
        try {
            const data = this.storage.getRecord('players', record);
            if (!data || typeof data.name !== 'string') return undefined;
            const name = activityName(data.name);
            return name && name !== 'X' ? name : undefined;
        } catch (_e) {
            return undefined;
        }
    }

    private _exitReasonLabel(reason: string): string {
        const labels: Record<string, string> = {
            return: 'returned to menu',
            quit: 'quit',
            disconnected: 'disconnected',
            death: 'died',
            killed_today: 'already killed today',
            fields: 'left the realm',
            inn: 'went to the inn',
            timeout: 'timed out',
            maintenance: 'maintenance',
            error: 'connection error',
            exited: 'session ended',
        };
        const fallback = activityText(reason.replace(/_/g, ' '), 40) || 'session ended';
        return labels[reason] ?? fallback;
    }

    private _reportAuthActivity(event: 'login' | 'register', username: string): void {
        const name = activityName(username) || 'account';
        if (event === 'register') {
            this._emitActivity({
                category: 'account', type: 'account_created', actor: name,
                summary: 'New account ' + name + ' registered',
                details: { username: name },
            });
            return;
        }
        this._emitActivity({
            category: 'account', type: 'account_login', actor: name,
            summary: 'Account ' + name + ' signed in',
            details: { username: name },
        });
    }

    private _reportMailOpened(notice: MailOpenNotice): void {
        if (notice.letters <= 0) return;
        const name = this._activityPlayerName(notice.toRecord) || 'A warrior';
        this._emitActivity({
            category: 'mail', type: 'mail_opened', actor: name,
            summary: name + ' read their mail',
            details: { toRecord: notice.toRecord, lines: notice.letters, challenges: notice.challenges },
        });
    }

    private _notifyMailDelivery(notice: MailDeliveryNotice): void {
        if (notice.kind === 'mail') {
            const from = activityName(notice.fromName) || this._activityPlayerName(notice.fromRecord) || 'System';
            const to = this._activityPlayerName(notice.toRecord);
            this._emitActivity({
                category: 'mail', type: 'mail_sent', actor: from,
                ...(to ? { target: to } : {}),
                summary: to ? from + ' sent mail to ' + to : from + ' sent mail',
                details: {
                    ...(notice.fromRecord !== undefined ? { fromRecord: notice.fromRecord } : {}),
                    toRecord: notice.toRecord,
                },
            });
        }
        const ctx = this._onlineContext(notice.toRecord);
        if (!ctx?.modern || notice.kind === 'arrival') return;
        ctx.events.emitSocial(notice.kind === 'duel_challenge' ? 'duel_challenge' : 'mail_notice', {
            ...(notice.fromName ? { fromName: dispStr(notice.fromName).trim() } : {}),
            ...(notice.duelId ? { duelId: notice.duelId } : {}),
        });
    }

    private _rewardText(gold?: number, exp?: number): string {
        const parts: string[] = [];
        if (typeof gold === 'number' && gold > 0) parts.push(formatCount(gold) + ' gold');
        if (typeof exp === 'number' && exp > 0) parts.push(formatCount(exp) + ' exp');
        return parts.length ? ' (+' + parts.join(', ') + ')' : '';
    }

    private _reportEconomyActivity(event: EconomyEvent, actor: string, username: string, mode: string): void {
        const amount = typeof event.amount === 'number' && Number.isFinite(event.amount)
            ? Math.abs(event.amount) : undefined;
        const item = activityName(event.item);
        const target = activityName(event.details?.to) || undefined;
        const amountText = amount !== undefined ? formatCount(amount) : '';
        let summary = '';
        switch (event.event) {
            case 'purchase':
                summary = actor + ' bought ' + (item || 'an item') + (amountText ? ' for ' + amountText + ' gold' : '');
                break;
            case 'sell':
                summary = actor + ' sold ' + (item || 'an item') + (amountText ? ' for ' + amountText + ' gold' : '');
                break;
            case 'deposit':
                summary = actor + ' deposited ' + amountText + ' gold';
                break;
            case 'withdraw':
                summary = actor + ' withdrew ' + amountText + ' gold';
                break;
            case 'transfer':
                summary = actor + ' transferred ' + amountText + ' gold' + (target ? ' to ' + target : '');
                break;
            case 'gold_gained':
                summary = actor + ' gained ' + amountText + ' gold' + (item ? ' (' + item + ')' : '');
                break;
            case 'gold_lost':
                summary = actor + ' lost ' + amountText + ' gold' + (item ? ' (' + item + ')' : '');
                break;
            case 'gem_gained':
                summary = actor + ' gained ' + amountText + ' gems' + (item ? ' (' + item + ')' : '');
                break;
        }
        if (!summary) return;
        this._emitActivity({
            category: 'economy', type: event.event, actor,
            ...(target ? { target } : {}),
            summary,
            details: {
                username, mode,
                ...(amount !== undefined ? { amount } : {}),
                ...(item ? { item } : {}),
                ...(target ? { to: target } : {}),
            },
        });
    }

    private _observeSessionActivity(
        ctx: GameContext,
        username: string,
        event: GameEvent,
        state: SessionActivityState,
    ): void {
        if (!this.onActivity) return;
        const actor = this._activityActor(ctx, username);
        const mode = this._activityMode(ctx);
        if (event.category === 'system') {
            if (event.event === 'daily_maintenance') {
                this._emitActivity({
                    category: 'system', type: 'daily_maintenance',
                    summary: 'Daily maintenance ran',
                    details: { username },
                });
            } else if (event.event === 'game_over') {
                const winner = activityName(event.details?.winner);
                this._emitActivity({
                    category: 'system', type: 'game_over',
                    ...(winner ? { target: winner } : {}),
                    summary: winner ? 'The game ended: ' + winner + ' won' : 'The game ended',
                    details: { username },
                });
            }
            return;
        }
        if (event.category === 'combat') {
            if (event.event === 'encounter') {
                state.pvpOpponent = event.enemy?.isPlayer
                    ? activityName(event.enemy.name) || undefined : undefined;
                return;
            }
            if (event.event === 'victory' || event.event === 'defeat' || event.event === 'flee') {
                const enemy = activityName(event.enemy);
                if (state.pvpOpponent) {
                    const opponent = state.pvpOpponent;
                    state.pvpOpponent = undefined;
                    if (event.event === 'victory') {
                        this._emitActivity({
                            category: 'pvp', type: 'victory', actor, target: opponent,
                            summary: actor + ' defeated ' + opponent + ' in an Online Duel' +
                                this._rewardText(event.goldGained, event.expGained),
                            details: {
                                username, mode,
                                gold: event.goldGained ?? 0,
                                exp: event.expGained ?? 0,
                            },
                        });
                    }
                    return;
                }
                if (event.event === 'victory') {
                    const target = enemy || 'an enemy';
                    this._emitActivity({
                        category: 'combat', type: 'victory', actor, target,
                        summary: actor + ' defeated ' + target +
                            this._rewardText(event.goldGained, event.expGained),
                        details: {
                            username, mode, enemy: target,
                            gold: event.goldGained ?? 0,
                            exp: event.expGained ?? 0,
                        },
                    });
                }
                return;
            }
            return;
        }
        if (event.category === 'player') {
            if (event.event === 'death') {
                const killedBy = activityName(event.details?.killedBy) || 'unknown causes';
                const now = Date.now();
                const signature = actor + '|' + killedBy;
                if (state.lastDeath === signature && now - (state.lastDeathAt ?? 0) < 5000) return;
                state.lastDeath = signature;
                state.lastDeathAt = now;
                state.pvpOpponent = undefined;
                this._emitActivity({
                    category: 'death', type: 'death', actor, target: killedBy,
                    summary: killedBy === 'unknown causes'
                        ? actor + ' died' : actor + ' was killed by ' + killedBy,
                    details: { username, mode, killedBy },
                });
                return;
            }
            if (event.event === 'level_up') {
                const level = typeof event.details?.level === 'number' ? event.details.level : undefined;
                const trainer = activityName(event.details?.trainer);
                this._emitActivity({
                    category: 'player', type: 'level_up', actor,
                    summary: actor + (level !== undefined ? ' reached level ' + level : ' leveled up') +
                        (trainer ? ' at ' + trainer : ''),
                    details: {
                        username, mode,
                        ...(level !== undefined ? { level } : {}),
                        ...(trainer ? { trainer } : {}),
                    },
                });
            }
            return;
        }
        if (event.category === 'economy') {
            this._reportEconomyActivity(event, actor, username, mode);
            return;
        }
        if (event.category === 'social') {
            if (event.event === 'marriage') {
                const spouse = activityName(event.details?.spouse) || 'a spouse';
                this._emitActivity({
                    category: 'social', type: 'marriage', actor, target: spouse,
                    summary: actor + ' married ' + spouse,
                    details: { username, spouse },
                });
            } else if (event.event === 'divorce') {
                const spouse = activityName(event.details?.spouse);
                this._emitActivity({
                    category: 'social', type: 'divorce', actor,
                    ...(spouse ? { target: spouse } : {}),
                    summary: spouse ? actor + ' divorced ' + spouse : actor + ' was divorced',
                    details: { username, ...(spouse ? { spouse } : {}) },
                });
            }
            return;
        }
    }

    private _getPlayerStats(ctx: GameContext) {
        const player = ctx.player;
        if (!player || !player.player) return null;

        let playersOnline = 0;
        const hiddenPlayers = HiddenPlayerPolicy.getHiddenPlayerIds(ctx.storage);
        for (const record of ctx.storage.getOnlinePlayerIds()) {
            if (!hiddenPlayers.has(record)) playersOnline++;
        }

        const extraStats = ctx.mods?.stats(player) ?? [];
        const achievements = ctx.mods?.achievements(player);
        const p = player.player;
        return {
            name: dispStr(p.name).trim(),
            level: p.level,
            hp: p.hp,
            hp_max: p.hp_max,
            gold: p.gold,
            bank: p.bank,
            exp: p.exp,
            forest_fights: p.forest_fights,
            pvp_fights: p.pvp_fights,
            gems: p.gem,
            weapon: p.weapon,
            armour: p.arm,
            strength: p.str,
            defense: p.def,
            charm: p.cha,
            sex: p.sex,
            classId: p.clss,
            ...(p.level >= 1 && p.level <= 11 ? { trainingTarget: ctx.equipment.getTrainer(p.level).need } : {}),
            children: p.kids,
            horse: p.horse,
            fairy: !!p.has_fairy,
            amulet: p.amulet,
            skills: [
                { classId: 1, rank: p.skillw, uses: p.levelw },
                { classId: 2, rank: p.skillm, uses: p.levelm },
                { classId: 3, rank: p.skillt, uses: p.levelt },
            ],
            dead: p.dead,
            playersOnline,
            ...(extraStats.length > 0 ? { extraStats } : {}),
            ...(achievements ? { achievements } : {}),
        };
    }

    private _handleSessionMessage(data: Buffer | string, adapter: ISession, onInput: () => void): void {
        const str = data.toString();

        // Handle JSON control messages from the client (optional - transport-specific)
        if (str.startsWith('{') && adapter.deliverControlMessage) {
            try {
                const msg = JSON.parse(str) as RipToggleMessage | UiToggleMessage | ResizeMessage
                    | ReturnToTownMessage | SlaughterTargetMessage
                    | { type: 'subscribe' | 'unsubscribe'; channel: string };
                if (msg.type === 'subscribe' || msg.type === 'unsubscribe') {
                    adapter.deliverControlMessage(msg);
                    return;
                }
                if (msg.type === 'return_to_town' || msg.type === 'slaughter_target') {
                    adapter.deliverControlMessage(msg as unknown as Record<string, unknown>);
                    return;
                }
                // Inject Enter so the game loop re-renders the current menu in the new mode
                if (msg.type === 'rip_toggle') {
                    adapter.deliverControlMessage(msg as unknown as Record<string, unknown>);
                    return;
                }
                if (msg.type === 'ui_toggle') {
                    adapter.deliverControlMessage(msg as unknown as Record<string, unknown>);
                    return;
                }
                if (msg.type === 'resize') {
                    const rm = msg;
                    // Clamp to sane bounds; malicious clients could send huge values to trigger OOM
                    if (typeof rm.rows === 'number' && typeof rm.cols === 'number'
                        && rm.rows > 0 && rm.rows <= 500 && rm.cols > 0 && rm.cols <= 500) {
                        adapter.rows = rm.rows;
                        adapter.cols = rm.cols;
                    }
                    return;
                }
            } catch (_e) { /* not JSON - treat as keystroke data */ }
        }

        if (str) onInput();
        adapter.deliverKeys(str);
    }

    private async _runGameLoop(
        ctx: GameContext,
        adapter: ISession,
        conn: IConnection,
        username: string,
        sessionLogger: SessionLogger | null,
        onLeave?: (reason: string) => void,
    ): Promise<void> {
        let leaveReason = 'exited';
        try {
            let exit: GameExitError | undefined;
            try {
                await ctx.game.start();
            } catch (error) {
                if (!(error instanceof GameExitError)) throw error;
                exit = error;
            }
            if (conn.readyState === 1) {
                adapter.flush();
                const reason = exit?.reason ?? (ctx.player?.player?.dead ? 'death' : undefined);
                ctx.events.emitSystem('logout', reason ? { reason, text: stripBacktickCodes(exitText[reason]) } : {});
                leaveReason = reason ?? 'quit';
                onLeave?.(leaveReason);
            } else {
                leaveReason = 'disconnected';
            }
        } catch (e: unknown) {
            const error = e as Error;
            Sentry.captureException(error);
            console.error(`[session] ${username} error:`, error?.message || e);
            leaveReason = 'error';
            if (conn.readyState === 1) {
                conn.send('\r\n\x1b[1;31m*** Internal error: ' + (error?.message || e) + ' ***\x1b[0m\r\n');
            }
        } finally {
            ctx.onlineBattle.duels?.end('disconnected');
            onLeave?.(leaveReason);
            if (ctx.onlineBattle.duels?.id && this.activeContexts.get(username) === ctx) ctx.onlineBattle.obCleanup();
            sessionLogger?.close();
            ctx.markPlayerOffline();

            while (ctx.cleanupFiles.length) {
                try {
                    ctx.fileUtils.fileRemove(ctx.cleanupFiles.shift() as string);
                } catch (_e) { /* ignore */ }
            }

            adapter.flush();

            // Only delete if this is still the active session; a newer login may have replaced us
            if (this.activeSessions.get(username) === adapter) {
                this.activeSessions.delete(username);
            }
            if (this.activeContexts.get(username) === ctx) {
                this.activeContexts.delete(username);
            }

            console.log(`[session] ${username} game exited`);
            if (conn.readyState === 1) conn.close();
        }
    }

    private checkIdleSessions(): void {
        const now = Date.now();
        const nowSecs = Math.floor(now / 1000);
        for (const [username, gameConsole] of this.activeSessions) {
            const idle = now - gameConsole.lastActivityTime;
            if (idle >= this.SERVER_IDLE_TIMEOUT_MS) {
                console.log(`[session] ${username}: closing idle session (${Math.round(idle / 1000)}s since last input)`);
                const ctx = this.activeContexts.get(username);
                if (ctx) ctx.markPlayerOffline();
                gameConsole.closeConnection();
            } else {
                // Piggyback on idle check to persist last-seen timestamp for other nodes
                const ctx = this.activeContexts.get(username);
                try {
                    const rec = ctx?.player?.player;
                    if (rec && rec.on_now) {
                        rec.last_on_unix = nowSecs;
                    }
                } catch (_e) { /* ignore */ }
            }
        }
    }

    /**
     * Stop the idle monitor. Call when shutting down the server.
     */
    shutdown(): void {
        clearInterval(this.idleMonitorInterval);
    }
}

export default SessionManager;
