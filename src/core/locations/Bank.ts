/**
 * Bank - Ye Olde Bank location for LORD
 * Refactored from lord.js - nested functions extracted as class methods
 */

import { random, prettyInt } from '@lordts/util/Util';
import Lazy from '@lordts/util/Lazy';
import type { LdyManager } from '../lady/LdyManager';
import type IO from '../io/IO';
import type Mail from '../Mail';
import { BankTransferAmountPolicy } from '../BankTransferAmountPolicy';
import type { BankReceiptView, BankViewPhase, PromptViewInput } from '../GameEvents';
import { PlayerIpHistoryPolicy } from '../PlayerIpHistoryPolicy';
import { PlayerRelationPolicy } from '../PlayerRelationPolicy';
import type Player from '../Player';
import type { Settings, PlayerRecord, UiMode } from '../types';
import type { ModHost } from '../mods/ModHost';
import type { HookId } from '../mods/Contract';

export class Bank {
    private classList: string[];
    private pendingResult?: { receipt: BankReceiptView; lines: string[] };
    private pendingHook?: HookId;

    constructor(
        private io: IO,
        private settings: Settings,
        private _uiMode: UiMode,
        private _player: Lazy<Player>,
        private _mail: Lazy<Mail>,
        private _ldyManager: Lazy<LdyManager>,
        private mods?: ModHost,
    ) {
        this.classList = ["stranger", "warrior", "magician", "thief"];
    }

    get rip(): boolean { return this._uiMode.mode === 'rip'; }
    get modern(): boolean { return this._uiMode.mode === 'modern'; }
    get player(): Player { return this._player.value; }
    get mail(): Mail { return this._mail.value; }
    get ldyManager(): LdyManager { return this._ldyManager.value; }

    private bankView(phase: BankViewPhase): PromptViewInput {
        const pending = phase === 'bank_menu' ? this.pendingResult : undefined;
        if (phase === 'bank_menu') this.pendingResult = undefined;
        return {
            kind: 'bank',
            complete: true,
            ...(pending ? { lines: pending.lines.map(text => ({ role: 'result' as const, text })) } : {}),
            data: {
                phase,
                hand: this.player.gold,
                bank: this.player.bank,
                ...(pending ? { receipt: pending.receipt } : {}),
            },
        };
    }

    async menu(): Promise<void> {
        this.io.sclrscr();
        // Bank screens still come from the stock BANK text/RIP assets so the
        // location keeps the original presentation across ANSI and RIP modes.
        if (this.rip) await this.io.showRip("BANK");
        else if (!this.modern) await this.io.showTxt("BANK");
    }

    async prompt(): Promise<void> {
        const commands = this.mods?.commands('bank.menu', this.player) ?? [];
        await this.io.withViewOutput(async () => {
            if (this.modern) return;
            await this.io.sln();
            await this.io.lw("`2Gold In Hand: `0" + prettyInt(this.player.gold), 2);
            if (this.rip) await this.io.sln();
            await this.io.lln("`2Gold In Bank: `0" + prettyInt(this.player.bank));
            if (!this.rip) {
                await this.io.lln("`5The Bank `8(W,D,R,T,Q)  (? for menu)");
                for (const command of commands) {
                    await this.io.lln("`2(`0" + command.key + "`2) `0" + command.label);
                }
            }
        });
        this.io.emitPrompt('bank_menu', [
            { key: 'W', label: 'Withdraw' },
            { key: 'D', label: 'Deposit' },
            { key: 'R', label: 'Return' },
            { key: 'T', label: 'Transfer' },
            ...commands.map(command => ({
                key: command.key, label: command.label,
                ...(command.landmark ? { landmark: command.landmark } : {}),
            })),
            { key: 'Q', label: 'Quit' },
        ], undefined, undefined, this.bankView('bank_menu'));
    }

    async run(): Promise<void> {
        this.pendingHook = undefined;
        await this.menu();
        if (this.mods && await this.mods.offer('bank.enter', this.player, 'town')) await this.menu();
        await this.prompt();
        let ch: string;
        do {
            ch = await this.io.commandPrompt();
            if (this.mods && await this.mods.runCommand('bank.menu', ch, this.player)) {
                await this.menu();
                await this.prompt();
                continue;
            }
            switch (ch) {
                case "W":
                    await this._withdraw();
                    break;
                case "D":
                    await this._deposit();
                    break;
                case "T":
                    await this._transfer();
                    break;
                case "R":
                case "Q":
                case "\r":
                    break;
                case "?":
                    await this.menu();
                    await this.prompt();
                    break;
                case "1":
                    await this.io.sln();
                    await this.io.sln();
                    await this.io.sln("Nice rock.");
                    await this.io.sln();
                    break;
                case "4":
                    await this.io.sln();
                    await this.io.sln();
                    await this.io.lln("`2Look wise guy, these are `)NOT `2secret keys.  They say these things when you click on pictures in RIP.  Nothing more. (Then again...)");
                    await this.io.sln();
                    break;
                case "2":
                    await this._trySteal();
                    break;
                case "3":
                    await this.io.sln();
                    await this.io.sln();
                    await this.io.sln("Maybe there is a Genie in there.");
                    await this.io.sln();
                    break;
            }
            if (this.mods && this.pendingHook) {
                const hook = this.pendingHook;
                this.pendingHook = undefined;
                if (await this.mods.offer(hook, this.player)) {
                    await this.menu();
                    await this.prompt();
                }
            }
        } while ("RQ\r".indexOf(ch) === -1);

        if (this.mods) await this.mods.offer('bank.leave', this.player, 'town');
        if (!this.player.leftbank) {
            this.player.leftbank = true;
            await this.ldyManager.runLeaveBankEvent();
        }
    }

    private async _withdraw(): Promise<void> {
        await this.io.withViewOutput(async () => {
            if (this.rip) {
                await this.io.sln();
                await this.io.lln('`2"How much gold would you like to withdraw?" `0(1 for ALL of it)');
            } else {
                await this.io.lln("`c`%Ye Olde Bank`#");
                await this.io.sln(this.io.divider());
                await this.io.lln(
                    "  `2Gold In Hand: `0" +
                        prettyInt(this.player.gold) +
                        "  `2Gold In Bank: `0" +
                        prettyInt(this.player.bank),
                );
                await this.io.sln();
                await this.io.lln('`2"How much gold would you like to withdraw?" `0(1 for ALL of it)');
            }
            await this.io.sln();
            await this.io.lw("`0AMOUNT : ", 2);
        });
        this.io.emitPrompt('bank_withdraw_amount', [], 'number', undefined, this.bankView('bank_withdraw_amount'));
        let amt = parseInt(await this.io.getstr({ len: 11, integer: true }), 10);
        if (isNaN(amt)) {
            amt = 0;
        }
        // Stock shorthand: entering 1 means "withdraw everything".
        if (amt === 1) {
            amt = this.player.bank;
        }
        // Cap carried gold at LORD's 2,000,000,000 ceiling.
        if (this.player.gold + amt > 2000000000) {
            amt = 2000000000 - this.player.gold;
        }
        let result: { receipt: BankReceiptView; line: string };
        if (amt === 0) {
            result = { receipt: { operation: 'withdraw', applied: 0 }, line: '"Okay. Maybe another time."' };
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(result.line);
            });
        } else if (amt < 0) {
            result = { receipt: { operation: 'withdraw', refused: true }, line: '"Uh...Wouldn\'t that be depositing?!"' };
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(result.line);
            });
        } else if (amt > this.player.bank) {
            result = {
                receipt: { operation: 'withdraw', refused: true },
                line: "\"I'm afraid you don't have that much in your account, " + (this.player.sex === "M" ? 'sir."' : "ma'am.\""),
            };
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.lln(result.line);
            });
        } else {
            result = { receipt: { operation: 'withdraw', applied: amt }, line: "Done! " + prettyInt(amt) + " withdrawn." };
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(result.line);
            });
            this.player.bank -= amt;
            this.player.gold += amt;
            this.io.events?.emitEconomy('withdraw', amt);
            if (this.mods) this.pendingHook = 'bank.withdraw';
        }
        if (this.rip || this.modern) {
            this.pendingResult = { receipt: result.receipt, lines: [result.line] };
            await this.prompt();
        }
    }

    private async _deposit(): Promise<void> {
        await this.io.withViewOutput(async () => {
            if (this.rip) {
                await this.io.lln('`2"How much gold would you like to deposit?" `0(1 for ALL of it)');
            } else {
                await this.io.lln("`c`%Ye Olde Bank`#");
                await this.io.sln(this.io.divider());
                await this.io.lln(
                    "  `2Gold In Hand: `0" +
                        prettyInt(this.player.gold) +
                        "   `2Gold In Bank: `0" +
                        prettyInt(this.player.bank),
                );
                await this.io.sln();
                await this.io.lln('`2"How much gold would you like to deposit?" `0(1 for ALL of it)');
            }
            await this.io.sln();
            await this.io.lw("`0AMOUNT: ", 2);
        });
        this.io.emitPrompt('bank_deposit_amount', [], 'number', undefined, this.bankView('bank_deposit_amount'));
        let amt = parseInt(await this.io.getstr({ len: 11, integer: true }), 10);
        if (isNaN(amt)) {
            amt = 0;
        }
        // Stock shorthand: entering 1 means "deposit everything".
        if (amt === 1) {
            amt = this.player.gold;
        }
        if (this.player.bank + amt > 2000000000) {
            amt = 2000000000 - this.player.bank;
        }
        let result: { receipt: BankReceiptView; line: string };
        if (amt === 0) {
            result = { receipt: { operation: 'deposit', applied: 0 }, line: '"Okay. Maybe another time."' };
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(result.line);
            });
        } else if (amt < 0) {
            result = { receipt: { operation: 'deposit', refused: true }, line: '"Uh...Wouldn\'t that be withdrawing?!"' };
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.lln(result.line);
            });
        } else if (amt > this.player.gold) {
            result = {
                receipt: { operation: 'deposit', refused: true },
                line: "\"I'm afraid you don't have that much on you, " + (this.player.sex === "M" ? 'sir."' : "ma'am.\""),
            };
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(result.line);
            });
        } else if (this.player.bank >= 2000000000) {
            this.player.bank = 2000000000;
            result = { receipt: { operation: 'deposit', refused: true }, line: "\"I'm sorry, but we can only keep 2,000,000,000 gold at a time. " };
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(result.line);
            });
        } else {
            result = { receipt: { operation: 'deposit', applied: amt }, line: "Done! " + prettyInt(amt) + " deposited." };
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(result.line);
            });
            this.player.gold -= amt;
            this.player.bank += amt;
            this.io.events?.emitEconomy('deposit', amt);
            if (this.mods) this.pendingHook = 'bank.deposit';
        }
        if (this.rip || this.modern) {
            this.pendingResult = { receipt: result.receipt, lines: [result.line] };
            await this.prompt();
        }
    }

    private async finishTransfer(receipt: BankReceiptView, ...lines: string[]): Promise<void> {
        if (this.rip || this.modern) {
            this.pendingResult = { receipt, lines };
            await this.prompt();
        }
    }

    private async _transfer(): Promise<void> {
        if (!this.settings.transfers_on) {
            const line = "I'm sorry, but all of our carriers are on permanent vacation.";
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln();
                await this.io.lln("`0" + line);
                await this.io.sln();
            });
            await this.finishTransfer({ operation: 'transfer', refused: true }, line);
            return;
        }
        await this.io.withViewOutput(async () => {
            if (!this.rip) {
                await this.io.lln("`c`%Ye Olde Bank`#");
                await this.io.lln(this.io.divider(), 0);
            }
            await this.io.lw("`2Gold In Hand: `0" + prettyInt(this.player.gold), 2);
            if (this.rip) await this.io.sln();
            await this.io.lln("`2Gold In Bank: `0" + prettyInt(this.player.bank));
            this.io.foreground(2);
            await this.io.sln('"How much gold would you like to transfer?"');
            await this.io.lw("`0AMOUNT : ", 2);
        });
        this.io.emitPrompt('bank_transfer_amount', [], 'number', undefined, this.bankView('bank_transfer_amount'));
        let amt = parseInt(await this.io.getstr({ len: 11, integer: true }), 10);
        if (isNaN(amt)) {
            amt = 0;
        }
        if (amt === 0) {
            const line = '"Okay. Maybe some other time."';
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(line);
            });
            await this.finishTransfer({ operation: 'transfer', applied: 0 }, line);
        } else if (amt < 0) {
            const line = '"Uh...Wouldn\'t that be taking money from his account?!"';
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(line);
            });
            await this.finishTransfer({ operation: 'transfer', refused: true }, line);
        } else if (amt > this.player.bank) {
            const line = "\"I'm afraid you don't have that much in your account, " + (this.player.sex === "M" ? 'sir."' : 'woman."');
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(line);
            });
            await this.finishTransfer({ operation: 'transfer', refused: true }, line);
        } else if (amt > (this.settings.transfer_amount || 0)) {
            const line =
                '"Our messenger will not carry more than ' +
                prettyInt(this.settings.transfer_amount || 0) +
                ' gold pieces at a time!"';
            await this.io.withViewOutput(async () => {
                await this.io.sln();
                await this.io.sln(line);
            });
            await this.finishTransfer({ operation: 'transfer', refused: true }, line);
        } else {
            // Transfer validation layers: daily gold-cap policy,
            // daily courier count, shared-IP abuse checks, then
            // per-player blocking rules before money actually moves.
            const amountCapCheck = BankTransferAmountPolicy.canTransfer(
                this.mail.storage,
                this.player.time,
                this.player.Record,
                amt,
                this.settings.daily_bank_transfer_gold_cap || 0,
            );
            if (!amountCapCheck.allowed) {
                const line = amountCapCheck.remaining > 0
                    ? '"Our ledgers say you may only send ' +
                        prettyInt(amountCapCheck.remaining) +
                        ' more gold today!"'
                    : '"Our ledgers say you have already sent all the gold you may send today."';
                await this.io.withViewOutput(async () => {
                    await this.io.sln();
                    await this.io.sln(line);
                });
                await this.finishTransfer({ operation: 'transfer', refused: true }, line);
            } else if ((this.settings.transfers_per_day || 0) > 0 && this.player.transferred_gold >= (this.settings.transfers_per_day || 0)) {
                const line = '"Very sorry, but all couriers are busy.';
                await this.io.withViewOutput(async () => {
                    await this.io.lln('`0' + line);
                    await this.io.sln();
                });
                await this.finishTransfer({ operation: 'transfer', refused: true }, line);
            } else {
                await this.io.withViewOutput(async () => {
                    await this.io.sln();
                    await this.io.sln('"And who would you like to send this gold to?"');
                });
                const to = await this.player.findPlayer();
                if (to === -1 || to === this.player.Record) {
                    await this.io.withViewOutput(async () => {
                        await this.io.sln();
                        await this.io.sln("Gold Not Sent!");
                    });
                    await this.finishTransfer({ operation: 'transfer', refused: true }, "Gold Not Sent!");
                    return;
                }
                const op = this.player.playerGet(to) as PlayerRecord | null;
                if (
                    this.settings.shared_ip_block_bank_transfers === true
                    && PlayerIpHistoryPolicy.havePlayersSharedRecentIp(this.mail.storage, this.player.time, this.player.Record, to, this.settings)
                ) {
                    await this.io.withViewOutput(async () => {
                        await this.io.sln();
                        await this.io.sln('That player recently shared your address.');
                        await this.io.sln('Gold Not Sent!');
                    });
                    await this.finishTransfer(
                        { operation: 'transfer', refused: true },
                        'That player recently shared your address.',
                        'Gold Not Sent!',
                    );
                    return;
                }
                if (this.settings.player_blocking === true && PlayerRelationPolicy.isPlayerBlocked(this.mail.storage, to, this.player.Record)) {
                    await this.io.withViewOutput(async () => {
                        await this.io.sln();
                        await this.io.sln('That player refuses bank deliveries from you.');
                        await this.io.sln('Gold Not Sent!');
                    });
                    await this.finishTransfer(
                        { operation: 'transfer', refused: true },
                        'That player refuses bank deliveries from you.',
                        'Gold Not Sent!',
                    );
                    return;
                }
                this.player.bank -= amt;
                this.player.transferred_gold += 1;
                this.player.put();
                BankTransferAmountPolicy.recordTransfer(this.mail.storage, this.player.time, this.player.Record, amt);
                this.io.events?.emitEconomy('transfer', amt, undefined, { to: op?.name || 'Someone' });
                if (this.mods) this.pendingHook = 'bank.transfer';
                const line = "Done!  " + (op?.name || "Someone") + " will be notified!";
                await this.io.withViewOutput(async () => {
                    await this.io.sln();
                    await this.io.lln(line);
                });
                const mline =
                    " \n  `%BANK NOTICE:\n`l\n  `0" +
                    this.player.name +
                    " `2has transferred `%" +
                    amt +
                    " `2gold\n  to your account.\n`b" +
                    amt;
                await this.mail.mailTo(to, mline);
                await this.finishTransfer({ operation: 'transfer', applied: amt }, line);
            }
        }
    }

    private async _trySteal(): Promise<void> {
        await this.io.sln();
        await this.io.sln();
        if (this.player.clss === 3) {
            if (this.player.has_fairy) {
                await this.io.lln("`0** `%TRICKY EVENT! `0**`2");
                await this.io.sln();
                await this.io.sln("The buzzing in your pocket reminds you that the little fairy can feel your emotions.");
                await this.io.sln();
                await (this.io).moreNoMail();
                await this.io.lln("`%IT ESCAPES FROM YOUR POCKET AND PICKS THE LOCK!");
                await this.io.sln();
                await (this.io).moreNoMail();
                let amt: number;
                if (this.settings.old_steal) {
                    amt = (random(500) + 500) * this.player.level * this.player.level * this.player.level;
                } else {
                    amt = (random(500) + 500) * this.player.level;
                }
                this.player.has_fairy = false;
                await this.io.lln("`2You steal `0" + prettyInt(amt) + " `2while the banker isn't looking.");
                this.player.gold += amt;
                this.io.events?.emitEconomy('gold_gained', amt, undefined, { source: 'bank_steal' });
                await this.io.sln();
                await (this.io).moreNoMail();
                await this.prompt();
                return;
            }
            await this.io.sln("You're a thief, find the key.");
        } else {
            await this.io.sln("Steal?  Never!");
        }
        await this.io.sln();
    }
}

export default Bank;
