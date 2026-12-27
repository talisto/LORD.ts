import { randomUUID } from 'node:crypto';
import { dispStr } from '@lordts/util/Util';
import type { GameContext } from '../GameContext';
import type { GameEvent } from '../GameEvents';
import { returnKeyForPrompt } from './ReturnToTown';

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

    constructor(private ctx: GameContext, private find: (record: number) => DuelSession | undefined) {
        ctx.events.on(event => this.observe(event));
    }

    get id(): string | undefined { return this.duel?.id; }
    get ended(): boolean { return !!this.duel?.end; }
    get accepted(): boolean { return this.duel?.phase === 'accepted'; }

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
    }

    leave(): void {
        this.end('disconnected');
        this.duel = undefined;
    }
}
