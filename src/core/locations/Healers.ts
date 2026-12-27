/**
 * Healers - The Healer's Hut location for LORD.
 *
 * Lets players purchase HP restoration. The cost scales with the amount of
 * health needed and the player's current gold. Supports full heal, partial
 * heal, and the free inn recovery path.
 */
import { prettyInt } from '@lordts/util/Util';
import type IO from '../io/IO';
import type Player from '../Player';
import type { UiMode } from '../types';
import type { HealerReceiptView, HealerViewPhase, PromptViewInput } from '../GameEvents';
import type { ModHost } from '../mods/ModHost';
import type { Place } from '../mods/Contract';

export class Healers {
    private pendingResult?: { receipt: HealerReceiptView; line: string };
    private pendingHealed = false;

    constructor(
        private io: IO,
        private player: Player,
        private _uiMode: UiMode,
        private mods?: ModHost,
    ) {}

    get rip(): boolean { return this._uiMode.mode === 'rip'; }
    get modern(): boolean { return this._uiMode.mode === 'modern'; }

    private healerView(phase: HealerViewPhase): PromptViewInput {
        const pending = phase === 'healers_menu' ? this.pendingResult : undefined;
        if (phase === 'healers_menu') this.pendingResult = undefined;
        return {
            kind: 'healer',
            complete: true,
            ...(pending ? { lines: [{ role: 'result', text: pending.line }] } : {}),
            data: {
                phase,
                hp: this.player.hp,
                hpMax: this.player.hp_max,
                gold: this.player.gold,
                price: 5 * this.player.level,
                ...(pending ? { receipt: pending.receipt } : {}),
            },
        };
    }

    // ── Healer operations ────────────────────────────────────────────

    private async healAll(): Promise<boolean> {
        let afford: number;
        let need: number;
        let ret = false;

        this.io.sclrscr();
        await this.io.sln();
        await this.io.sln();
        if (!this.rip) {
            await this.io.lln("`%Healers`#");
            await this.io.sln(this.io.divider());
        }
        this.io.foreground(2);
        await this.io.sln();
        // DIFF: was just =
        if (this.player.hp >= this.player.hp_max) {
            await this.io.lln('`0"You look fine to us!"');
        } else {
            // Healing costs 5 * level gold per HP; afford = max HP the player can pay for
            afford = parseInt(String(this.player.gold / 5 / this.player.level), 10);
            need = this.player.hp_max - this.player.hp;
            // DIFF: Was >, not >=
            if (this.player.gold >= need * 5 * this.player.level) {
                this.player.hp += need;
                await this.io.lln("`0" + prettyInt(need) + "`2 hit points are healed and you feel much better.");
                const cost = need * 5 * this.player.level;
                this.player.gold -= cost;
                this.io.events?.emitPlayer('healed', { hp: need, cost });
                this.io.events?.emitEconomy('gold_lost', cost, 'healing');
                if (this.mods && need > 0 && cost > 0) this.pendingHealed = true;
                ret = true;
            } else if (afford < need) {
                this.player.hp += afford;
                await this.io.lln("`0" + prettyInt(afford) + "`2 hit points are healed and you feel much better.");
                const cost = afford * 5 * this.player.level;
                this.player.gold -= cost;
                this.io.events?.emitPlayer('healed', { hp: afford, cost });
                this.io.events?.emitEconomy('gold_lost', cost, 'healing');
                if (this.mods && afford > 0 && cost > 0) this.pendingHealed = true;
            }
        }
        await this.io.sln();
        await this.io.more();
        return ret;
    }

    private async healSome(): Promise<void> {
        let amt: number;

        await this.io.withViewOutput(async () => {
            this.io.sclrscr();
            await this.io.sln();
            await this.io.sln();
            if (this.rip) {
                await this.io.lln("`%Healers`#");
                await this.io.lln(this.io.divider(), 0);
            }
            await this.io.sln();
            await this.io.lw("`2HitPoints: (`0" + prettyInt(this.player.hp) + " `2of `0" + prettyInt(this.player.hp_max) + "`2)", 2);
            await this.io.lln("`2Gold: `0" + prettyInt(this.player.gold));
            await this.io.lln("`2(it costs `%" + prettyInt(5 * this.player.level) + " `2to heal 1 hitpoint)");
            await this.io.sln();
            await this.io.sln('"How many hit points would you like healed?"');
            await this.io.lw("`0AMOUNT : `%", 2);
        });
        this.io.emitPrompt('heal_amount', [], 'number', undefined, this.healerView('heal_amount'));
        amt = parseInt(await this.io.getstr({ len: 5, integer: true }), 10);
        if (isNaN(amt)) {
            amt = 0;
        }
        const price = 5 * this.player.level;
        if (amt === 0) {
            const line = '"Maybe some other time.."';
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(line);
            });
            this.pendingResult = { receipt: { operation: 'heal', healed: 0, cost: 0 }, line };
        } else if (amt < 0) {
            const line = '"Uh...Wouldn\'t that be hurting yourself?!"';
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(line);
            });
            this.pendingResult = { receipt: { operation: 'heal', refused: true }, line };
        } else {
            if (amt * price > this.player.gold) {
                const line = "\"I'm afraid you don't have enough gold to cover that.\"";
                await this.io.withViewOutput(async () => {
                    await this.io.sln();
                    await this.io.sln(line);
                });
                this.pendingResult = { receipt: { operation: 'heal', refused: true }, line };
            } else if (amt > this.player.hp_max - this.player.hp) {
                const line = '"It would be deadly to over heal yourself!!"';
                await this.io.withViewOutput(async () => {
                    await this.io.sln();
                    await this.io.sln(line);
                });
                this.pendingResult = { receipt: { operation: 'heal', refused: true }, line };
            } else {
                await this.io.withViewOutput(async () => {
                    await this.io.sln();
                    await this.io.sln("Done!");
                });
                this.player.gold = this.player.gold - amt * price;
                this.player.hp += amt;
                this.pendingResult = { receipt: { operation: 'heal', healed: amt, cost: amt * price }, line: 'Done!' };
                this.io.events?.emitPlayer('healed', { hp: amt,  cost: (amt * price)});
                this.io.events?.emitEconomy('gold_lost', amt * price, 'healing');
                if (this.mods && amt > 0 && amt * price > 0) this.pendingHealed = true;
            }
        }
    }

    async menu(): Promise<boolean> {
        this.io.sclrscr();
        if (this.rip) await this.io.showRip("HEAL");
        else if (!this.modern) await this.io.showTxt("HEAL");
        // DIFF: Was just ===
        if (this.player.hp >= this.player.hp_max) {
            if (this.rip) {
                await this.io.lln('`4`0"You look fine to us!"`2 the healers tell you.');
            } else {
                await this.io.sln();
                await this.io.sln();
                this.io.foreground(15);
                await this.io.lln("`%Healers`#");
                await this.io.sln(this.io.divider());
                await this.io.lln('`4`0"You look fine to us!"`2 the healers tell you.');
            }
            await this.io.sln();
            await this.io.more();
            return true;
        }
        return false;
    }

    async run(origin: Place = 'town'): Promise<void> {
        let ch: string;

        if (this.player.hp < 0) {
            this.player.hp = 1;
        }
        this.pendingHealed = false;
        const destination: Place = origin === 'forest' ? 'forest' : 'town';

        if (await this.menu()) {
            if (this.mods) {
                await this.mods.offer('healers.enter', this.player, origin);
                await this.mods.offer('healers.leave', this.player, destination);
            }
            return;
        }
        if (this.mods && await this.mods.offer('healers.enter', this.player, origin)) {
            if (this.player.dead) return;
            await this.menu();
        }

        let done = false;
        do {
            const commands = this.mods?.commands('healers.menu', this.player) ?? [];
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.lln("`3`2HitPoints: (`0" + prettyInt(this.player.hp) + " `2of`0 " + prettyInt(this.player.hp_max) + "`2)");
                if (this.rip) await this.io.sln();
                await this.io.lln("`2Gold: `0" + prettyInt(this.player.gold));
                await this.io.lln("`2(it costs `%" + prettyInt(5 * this.player.level) + "`2 to heal 1 hitpoint)");
                await this.io.sln();
                if (!this.rip && !this.modern) {
                    await this.io.lln("`5The Healers`2   (H,C,R)  (`0? for menu`2)");
                    for (const command of commands) {
                        await this.io.lln("`2(`0" + command.key + "`2) `0" + command.label);
                    }
                }
            });
            ch = await this.io.commandPrompt('healers_menu', [
                { key: 'H', label: 'Heal All' },
                { key: 'C', label: 'Heal Some' },
                ...commands.map(command => ({
                    key: command.key, label: command.label,
                    ...(command.landmark ? { landmark: command.landmark } : {}),
                })),
                { key: 'R', label: 'Return' },
            ], undefined, this.healerView('healers_menu'));
            if (this.mods && await this.mods.runCommand('healers.menu', ch, this.player)) {
                if (this.player.dead) return;
                await this.menu();
                continue;
            }
            switch (ch) {
                case "1":
                    await this.io.sln();
                    await this.io.sln("I wonder what's cooking..");
                    await this.io.sln();
                    break;
                case "2":
                    await this.io.sln();
                    await this.io.sln("Eye am not sure what you're looking at.");
                    await this.io.sln();
                    break;
                case "3":
                    await this.io.sln();
                    await this.io.sln("Used to be a patient..  Hmmm.");
                    await this.io.sln();
                    break;
                case "C":
                    await this.healSome();
                    break;
                case "?":
                    if (await this.menu()) {
                        done = true;
                    }
                    break;
                case "H":
                    if (await this.healAll()) {
                        done = true;
                    }
                    break;
                // DIFF: space used to continue without show HitPoints etc...
            }
            if (this.mods && this.pendingHealed) {
                this.pendingHealed = false;
                if (await this.mods.offer('healers.healed', this.player) && !done && !this.player.dead) {
                    await this.menu();
                }
            }
        } while (!done && "RQ\r".indexOf(ch) === -1);
        if (this.mods) await this.mods.offer('healers.leave', this.player, destination);
    }
}

export default Healers;
