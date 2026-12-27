import { randomUUID } from 'node:crypto';
import { dispStr } from '@lordts/util/Util';
import type { GameContext } from '../GameContext';
import type { GameEvent } from '../GameEvents';
import { returnKeyForPrompt } from './ReturnToTown';
import { activityName, type SessionActivityInput } from './SessionActivity';

type Activity = 'forest_fight' | 'busy' | 'available';
type End = 'declined' | 'withdrawn' | 'disconnected' | 'fled' | 'finished';
type Status = End | 'challenged' | 'opponent_busy' | 'presented' | 'accepted' | 'your_turn' | 'opponent_turn';

interface Duel {
    id: string;
    challenger: DuelSession;
    defender: DuelSession;
    phase: 'pending' | 'presented' | 'accepted';
    turn?: DuelSession;
    end?: End;
}

/**
 * One endpoint per connected game session. Only the two participants share
 * this object. The existing coordinator still carries strikes and taunts.
 */
export class DuelSession {
    private duel?: Duel;
    private activity: Activity = 'available';
    private forest = false;

    constructor(
        private ctx: GameContext,
        private find: (record: number) => DuelSession | undefined,
        private onActivity?: (activity: SessionActivityInput) => void,
    ) {
        ctx.events.on(event => this.observe(event));
    }

    get id(): string | undefined { return this.duel?.id; }
    get ended(): boolean { return !!this.duel?.end; }
    get accepted(): boolean { return this.duel?.phase === 'accepted'; }

    private nameOf(side: DuelSession): string {
        return activityName(side.ctx.player?.name) || 'A warrior';
    }

    private emitActivity(activity: SessionActivityInput): void {
        try {
            this.onActivity?.(activity);
        } catch (_e) {
            // Admin activity must never interfere with the duel.
        }
    }

    private notify(status: Status, extra: Record<string, unknown> = {}): void {
        const duel = this.duel;
        if (!duel || !this.ctx.modern) return;
        const other = duel.challenger === this ? duel.defender : duel.challenger;
        this.ctx.events.emitSocial('duel_status', {
            duelId: duel.id, status, opponent: dispStr(other.ctx.player?.name ?? '').trim(), ...extra,
        });
    }

    private reportActivity(): void {
        const duel = this.duel;
        if (!duel || duel.end || duel.phase !== 'pending' || duel.defender !== this) return;
        if (this.activity === 'available') duel.challenger.notify('challenged');
        else duel.challenger.notify('opponent_busy', { activity: this.activity });
    }

    private observe(event: GameEvent): void {
        if (event.category === 'navigation' && event.event === 'enter') this.forest = event.location === 'forest';
        if (event.category !== 'prompt' && event.category !== 'module') return;
        const activity = event.category === 'prompt' && returnKeyForPrompt(event) ? 'available'
            : event.category === 'prompt' && event.source !== 'module' && this.forest &&
                ['battle', 'mystical_skills'].includes(event.promptId) ? 'forest_fight' : 'busy';
        if (this.activity !== activity) {
            this.activity = activity;
            this.reportActivity();
        }
        const duel = this.duel;
        if (event.category === 'prompt' && event.promptId === 'online_battle_menu' &&
            duel && !duel.end && this.accepted && duel.turn !== this) {
            duel.turn = this;
            this.notify('your_turn');
            (duel.challenger === this ? duel.defender : duel.challenger).notify('opponent_turn');
        }
    }

    challenge(record: number): boolean {
        const defender = this.find(record);
        if (!defender || defender === this || this.duel || defender.duel) return false;
        this.duel = defender.duel = { id: randomUUID(), challenger: this, defender, phase: 'pending' };
        defender.reportActivity();
        const challengerName = this.nameOf(this);
        const defenderName = this.nameOf(defender);
        this.emitActivity({
            category: 'pvp',
            type: 'challenge',
            actor: challengerName,
            target: defenderName,
            summary: challengerName + ' challenged ' + defenderName + ' to an Online Duel',
            details: { duelId: this.duel.id },
        });
        return true;
    }

    matches(record: number, id?: string): boolean {
        const duel = this.duel;
        return !!duel && !duel.end && duel.defender === this && duel.id === id &&
            duel.challenger.ctx.player?.Record === record && !this.accepted;
    }

    present(): void {
        if (!this.duel) return;
        this.duel.phase = 'presented';
        this.duel.challenger.notify('presented');
    }

    accept(defenderFirst: boolean): void {
        if (!this.duel) return;
        this.duel.phase = 'accepted';
        this.duel.challenger.notify('accepted', { first: !defenderFirst });
        this.notify('accepted', { first: defenderFirst });
        const defender = this.duel.defender;
        const challenger = this.duel.challenger;
        const defenderName = this.nameOf(defender);
        const challengerName = this.nameOf(challenger);
        this.emitActivity({
            category: 'pvp',
            type: 'accepted',
            actor: defenderName,
            target: challengerName,
            summary: defenderName + ' accepted ' + challengerName + "'s Online Duel challenge",
            details: {
                duelId: this.duel.id,
                first: defenderFirst ? defenderName : challengerName,
            },
        });
    }

    end(reason: End): void {
        const duel = this.duel;
        if (!duel || duel.end) return;
        duel.end = reason;
        for (const side of [duel.challenger, duel.defender]) {
            side.notify(reason, { self: side === this });
        }
        // A defender who has not opened the messenger has no battle loop to unwind.
        if (duel.phase === 'pending') duel.defender.duel = undefined;
        const actorName = this.nameOf(this);
        const other = duel.challenger === this ? duel.defender : duel.challenger;
        const otherName = this.nameOf(other);
        if (reason === 'declined') {
            this.emitActivity({
                category: 'pvp', type: 'declined', actor: actorName, target: otherName,
                summary: actorName + ' declined ' + otherName + "'s Online Duel challenge",
                details: { duelId: duel.id },
            });
        } else if (reason === 'withdrawn') {
            this.emitActivity({
                category: 'pvp', type: 'withdrawn', actor: actorName, target: otherName,
                summary: actorName + ' withdrew their Online Duel challenge to ' + otherName,
                details: { duelId: duel.id },
            });
        } else if (reason === 'fled') {
            this.emitActivity({
                category: 'pvp', type: 'fled', actor: actorName, target: otherName,
                summary: actorName + ' fled the Online Duel against ' + otherName,
                details: { duelId: duel.id },
            });
        } else if (reason === 'disconnected') {
            const accepted = duel.phase === 'accepted';
            this.emitActivity({
                category: 'pvp', type: 'disconnected', actor: actorName, target: otherName,
                summary: accepted
                    ? actorName + ' disconnected during an Online Duel against ' + otherName
                    : actorName + ' disconnected and cancelled the Online Duel challenge with ' + otherName,
                details: { duelId: duel.id, accepted },
            });
        }
    }

    leave(): void {
        this.end('disconnected');
        this.duel = undefined;
    }
}
