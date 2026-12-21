'use strict';

// The same closing lines go to terminal sessions and structured event consumers.
export const exitText = {
    killed_today: "`2You have been `4killed`2 today.  You will not be allowed to play until TOMORROW.",
    fields: "`2You find a comfortable place to sleep under a small tree...",
    inn: "You relax on the soft bed, and soon fall asleep, still wearing your armour.",
    death: "You have been defeated on your way to glory.  The road to success is long and hard.  You have encountered a minor setback.  But do `0NOT`2 lose heart, you can continue your struggle tomorrow.",
} as const;

/**
 * Thrown whenever the game needs to end a player session cleanly
 * (e.g. quitting, dying, winning the tournament, connection closed).
 *
 * In server mode this is caught by server.ts's session runner, which
 * cleans up the player record and closes the WebSocket without killing
 * the server process.
 *
 * In CLI mode (lord.ts) it is caught at the top level and the process
 * exits normally.
 */
export class GameExitError extends Error {
    constructor(readonly reason?: keyof typeof exitText) {
        super('Game session ended');
        this.name = 'GameExitError';
    }
}
