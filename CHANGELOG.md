# Changelog

All notable changes to Legend of the Red Dragon (LORD) are documented in this file.

This project is a Node.js / TypeScript port of the classic BBS door game LORD v4.08,
originally created by Seth Able Robinson.

## Unreleased

- Added `AuthManager.logout(token)` to revoke a session for shared single-sign-on sign-out.

- Online duels pair the participants using a unique invitation ID. Modern sessions receive private activity, acceptance, initiative, turn and end events. Withdrawn and disconnected invitations expire even at the acceptance prompt. ANSI and RIP retain their existing combat commands and pacing.

- Surviving a duel hit saves the new HP before the next exchange. Remote strikes refresh the HUD, including at defeat.

- Mail delivery supplies sender and delivery metadata separately from mailbox content. Online Modern recipients receive `mail_notice` or `duel_challenge` events through `SessionManager`. Login announcements stay quiet.

- Added an optional admin activity observer on `SessionManager` with plain summaries for logins, exits, auth events, mail delivery and reads, duels, deaths, combat victories, training and economy actions. The observer never receives mailbox bodies and works across Modern, ANSI and RIP sessions.

- Modern `return_to_town` and `slaughter_target` controls require the current prompt serial and consume it once. Returning to town follows explicit menu exits and stops at a question, editor, fight, game or module.

- Slaughter Other Players now uses the same visible rankings snapshot for the report and clickable roster. The game checks the selected warrior again before attacking and retains the normal confirmation prompt.

- Inactivity cleanup now treats the `time` "never played this cycle" sentinel (`2147483648`, set on round reset and legacy records) as game day `0` for `delete_days` and `del_1xp_days` checks. Players who have not logged in since a round reset are no longer permanently exempt from inactivity deletion.

- Added `delete_warning_days` (`LORD_DELETE_WARNING_DAYS`, default `3`) to configure how many days before an inactivity deletion the web notification worker sends an opt-in warning email; `0` disables warnings.

- Added `del_1xp_days` (`LORD_DEL_1XP_DAYS`) to set a separate inactivity grace period for deleting 1 XP players during daily maintenance. `0` keeps the existing behavior of deleting them at the next cleanup.

- Added read-only mailbox summaries and cursor-based line retrieval for admin reporting. Exposed the web session lifetime for consistent session counts.

- Game-over admin emails now send when the round is won (dragon or tournament) instead of waiting for a later login, fall back to `CONTACT_TO` when `SMTP_TO` is unset, and only write the `gameover_notified` dedup flag after a successful send. Missing SMTP configuration or a failed send no longer suppresses later notification attempts, and incomplete SMTP settings log a warning.

- In Modern mode, `Output.sln()` and `Output.lln()` no longer hard-wrap prose to the terminal width, and trainer level speeches in `showTxt()` are emitted as one logical quote. Clients join terminal soft wraps and reflow pre-wrapped mail, announcements, daily news and Town Crier notices while preserving blank lines, lists, indentation, columns, dividers and colours. ANSI, RIP and Telnet output is unchanged.

- In Modern mode, the Instructions screen prints all of `HINTS` in one pass and emits a single `instructions` prompt with a `\r` Back option; ANSI, RIP and Telnet keep the original paged `more` flow.

- Character stats now group story items, notes and achievements into compact Journal sections, with story items labeled distinctly from ordinary possessions. Pack usage lines such as `Story items: 1 of 8 slots` are no longer shown; carried non-token and `TOKEN` items both appear as story items without exposing capacity counts. Terminal, RIP and Telnet output adds a `Journal` heading and section spacing, and the morning/return report keeps deliberate blank lines between sections. Locked achievements show only their name, status and points; their descriptions are omitted until earned.

- Authenticated game sessions advertise a public WebSocket channel for new daily log entries and visible character arrivals. Subscription controls stay separate from game input.

## [1.7.0] - 2026-12-27

### Gameplay mods: Lady 2.0 language and compiler

- Lady 2.0 is now the only gameplay adventure format. Packages use `.ldy2` source files, conventionally named `<package-id>.ldy2`, and the loader accepts any single `.ldy2` file in a release directory. The JSON manifest loader and dormant TypeScript provider declarations were removed, and older package formats are no longer accepted. The Silver Hart's Oath keeps its package ID, state version, and saves. The classic `ldy/` loader refuses Lady 2.0 files. Inspect a source with `lordctl mods check --file PATH` and see `mods/README.md`.
- The compiled manifest schema is renamed to `manifest.schema.json` with the `https://lordts.local/schema/manifest.json` identifier.
- The Lady 2.0 compiler derives used grants (`scene`, `menu`, `state.self`, `items.self`, `combat`, `world`) from declarations and references and stores them in stable order in the compiled manifest's `grants` field. Authors do not declare grants: the author-facing `@requires` directive is removed and rejected with a source-located error saying grants are derived automatically. `mods list`, `mods check --file`, and the `mods enable` preview print a derived `Grants: ...` line.
- Gameplay mods support conditional dialogue choices, Back navigation, revisitable destinations and confirmed Forest battles via the new `combat` grant.
- Mod condition trees can test awarded stamps. Mods can declare scored achievements with unlock conditions; character stats, character prompt views and `player_stats` updates show earned/locked tasks and total score.
- Gameplay mods can declare read-only `stats` text lines and carried-item rows that appear as ordinary character stats, without mod headings or a separate tab. The Silver Hart example lists its dispatch, pin, and completion line in ANSI, RIP, Telnet, and prompt-view clients. Classic character stats pagination is unchanged when mods are off or a mod adds no stats or achievements.
- Mod items require a matching `@takeitem` effect somewhere in the package or a `KEEPSAKE` reason. Silver Hart now lets players finish with either a paid or gifted pin on returning from the Forest, and give a retained dispatch to the ranger's son.
- Mod scenes support ANSI headers, custom RIP artwork, and styled text with LORD colors, bold and dividers. Silver Hart uses styled text, stock RIP windows and optional WebP illustrations.
- Mod scenes can declare package-local WebP artwork with alt text. Clients that support scene artwork show it beside the scene text and keep the same choices when it is unavailable.
- ANSI scene artwork limits are raised from 9 rows by 68 columns to 24 rows by 78 columns. The runtime shows ANSI art only when the terminal has at least the art's row count plus 8 spare rows and the art's width plus 2 spare columns.
- RIP scene artwork accepts `@rip "art/file.rip" PANEL tall`, validating drawing bounds against the declared panel height. The tall panel allows up to 640 x 196 pixels (fourteen 14-pixel text rows), places clickable buttons below the artwork and the text window below the buttons inside the 25 text rows of the RIP screen, and stores the panel kind on the compiled scene as `artwork.ripPanel`. The default panel output is unchanged.
- Mod enemies can define `@hp` and `@strength` as linear expressions against player stats, such as `8 * &player.level + 24` or `0.5 * &player.str + 2`. Values are evaluated at fight time, rounded, and clamped from 1 through 32000; fixed integer stats remain supported.
- Menu commands can be conditional and can be added to `town.menu`, `forest.menu`, `inn.menu` and `darkcloak.menu`. Eligible scene commands appear in ANSI/Telnet menus and structured prompt clients, dispatch with the same atomic effects as offers, and do not consume automatic offer limits.
- Menu commands accept `AT <x> <y> <w> <h>` after `MODES` and before `WHEN`. Each value is a percentage from `0` through `100` with at most one decimal, `w` and `h` are above zero, and the rectangle must lie inside `0` through `100` on both axes. Landmarks are accepted only on `town.menu`, `forest.menu`, and `darkcloak.menu`, and registry load rejects more than eight landmark commands on one menu. The compiler stores `Command.landmark` and `ModHost.commands` returns it. Menu prompts carry a top-level `landmarks` array of at most eight `{ key, x, y, w, h }` entries for eligible commands on that menu, while option objects stay plain `key` and `label`; prompts with no landmark commands are unchanged.
- Lady 2.0 scenes, results, headings, labels, stats, achievements, commands, item and enemy text, artwork alt text, and package titles support text substitutions: `{name}` (sanitized display name), `{he}`, `{him}`, `{his}`, `{He}`, `{Him}`, `{His}`, and `{day}` (persisted game day). Unknown tokens and unclosed braces are compile errors with source locations; `{{` renders a literal `{`. Substitution happens at render time, never at compile time, and long rendered lines are clamped to 260 characters by truncating substituted values first. Scene body lines also support `@any "first" | "second"` with two to eight LORD-colored variants drawn once per scene display from the mod RNG.
- Lady 2.0 conditions add integer state ranges (`>=`, `<=`, `>`, `<`), declared setting comparisons with `&config.<id>`, the player facts `sex`, `horse`, `amulet`, `fairy`, `levelw`, `levelm`, and `levelt`, and persisted game day tests with `&day >= n`, `&day <= n`, and `&day = n`. Conditions can also test stock player stats, class, and marriage status. The new conditions evaluate in hooks, menu commands, scene choices, stats, and achievements. Range comparisons on boolean state or boolean settings are compile errors with source locations.
- Lady 2.0 choices support `@option <key> "label" ASK "<question>" [NUMBER] [MATCH "<answer>" ...] [STORE &quest.<integer field>] DO [WHEN <expr>]` with one to sixteen effect lines, `@result "text"`, an optional `@fail "text"` after `@result`, and `@end`. Text questions require one to eight `MATCH` answers and compare the trimmed answer without case; `NUMBER` questions take a whole number, match integer `MATCH` values by value, and can store an in-bounds answer into a declared integer state field via `STORE`. `NUMBER` without `MATCH` or `STORE` is rejected, as are `@battle` inside `ASK`, an `ASK` default, and `@fail` outside `ASK`. `@fail` defaults to `That is not the answer.`, and substitution tokens apply to the question, result, and fail text. Selecting an `ASK` choice rechecks `WHEN`, emits the `mod_question` prompt with input mode `line` or `number` and no options, and prints the question (showing the stock `W1` window first in RIP). An empty answer redraws the scene with no effects; a wrong answer shows the fail text and Continue then redraws with the reservation kept; a right answer commits the stored field before the other effects in the same atomic transaction as a `DO` choice, shows the result and Continue, then follows the same exit, back, or destination behavior.
- Structured `mod_scene` prompt views now emit for every mod scene prompt, with or without artwork, and carry `phase`, the substituted mod `title`, optional `heading`, optional `artwork`, `lines` (plain strings, colored `{ spans }` objects, or `{ divider: true }`), visible `choices` and `defaultKey` in `mod_choice`, and optional `sound` from the fixed palette (`coin`, `confirm`, `heal`, `hit`, `miss`, `victory`, `defeat`). A heading divider counts as one line in the twelve-line scene limit; an `@any` line contributes the variant chosen for that display. New scene directive `@sound <name>` compiles to `Scene.sound` and rejects other names with a source location. Version 1 fields remain optional so older clients keep working, and ANSI, RIP and Telnet output is unchanged.
- Lady 2.0 choices and observe bindings support `@givegold n` and `@takegold n` for integers from `1` through `100000`. Gold uses the live in-memory player gold plus the batch net delta, cannot go below zero or above `2000000000`, and fails the whole batch when a taking batch exceeds live gold. The allowlist policy adds `maxGoldGivenPerDay` (integer `0` through `1000000`, default `10000`), tracked per character per game day and reset at rollover; `0` rejects any selected mod with a giving effect at registry load. `mods explain` prints the gold policy.
- Lady 2.0 choices and observe bindings support `@letter "Subject" "Body"` with a subject up to `80` characters and a body up to `600` characters, both supporting substitution tokens. Failed or cancelled choices store no letter. Letter subjects and bodies reject backticks and control characters with source locations and a plain-text error message.
- Lady 2.0 adds realm-wide shared state and daily news projection. `@world <id> MIN n MAX n` declares up to 32 integer counters per mod with default value `MIN`; `@addworld <id> BY n` changes a counter in the mod transaction; `&world.<id>` supports `=`, `<>`, `>=`, `<=`, `>` and `<`. `@claim <stamp>` records the first claimant of the round with the sanitized display name and game day and adds the local stamp only for that player; later claims are no-ops and the batch still succeeds. `&claimed.<stamp>` tests whether a stamp was claimed and `{holder:<stamp>}` renders the claimant name or an empty string. `@news "text" [WHEN expr]` adds up to 64 shared news lines per mod (text up to 200 characters before substitution) whose conditions may use only `&world.*`, `&claimed.*`, `&day` and `&config.*` and whose text allows only `{day}` and `{holder:<stamp>}`. Matching lines are appended at display time to today's daily news for every player and never stored; paging is unchanged when none match and no mod database read occurs when no selected mod declares news. World counters and claims live in the new `mod_world` and `mod_claims` tables and reset with the round. The compiler derives the new `world` grant.
- Lady 2.0 adds beacons so one player can leave a note or parcel for another player to find later. `@beacon "note"` is available in `DO` choices and observe blocks, accepts a `1` through `200` character note with substitution tokens rendered in the sender's context at creation, and stores one outstanding beacon per mod per sender, replacing any earlier beacon from the same sender. Beacons are stored in the new `mod_beacons` table keyed by mod id and sender slot with the sender account, sanitized display name, note text, and creation game day; they expire after three game days and are cleared by round reset. A new receive target `@target <hook> <id> RECEIVE <scene> [LIMIT n] [WEIGHT n] [FROM p | TO p] [WHEN expr]` competes with offers by weight, accepts no `CHANCE`, is rejected on observe-only hooks, and requires an outstanding beacon from a different account name and character slot at most three game days old. Receive scenes can use `{sender}` for the sender's sanitized display name and `{note}` for the stored note text, both rendering as empty strings outside receive scenes, and `&beacon` tests whether the current player has an outstanding beacon for the mod. Beacon notes reject backticks and control characters with source locations and a plain-text error message, and stored beacon notes render through `{note}` as literal text that is never re-expanded or treated as markup. The compiler derives the `world` grant for beacon effects and conditions.
- Lady 2.0 items can declare `TOKEN` to mark quest evidence or flags that never count against pack capacity. `CANCARRY` is true for a token whenever its own stack is not full, and tokens still need a `@takeitem` ending or a `KEEPSAKE` reason. Pack capacity is now four non-token stacks per mod within a realm total of eight non-token stacks. Character stats show one usage line such as `Story items: 3 of 8 slots` while carrying a non-token pack item, with token stacks excluded from both numbers. The bundled Silver Hart pin is now a keepsake that stays with the character after the oath is fastened.
- The mod allowlist policy switch `maxAutomaticOffersPerHookEvent` is replaced by the boolean `automaticOffers` setting, defaulting to `true`. When `false`, automatic offers are never selected, but observe bindings still apply. The old key is rejected as an unknown property. Mod policy settings are `maxAutomaticOffersPerDay` and `automaticOffers`; the unused `stockRewards` and `ripPanels` settings were removed, so mod RIP artwork is always used when present and falls back to stock W1/W5 panels otherwise.
- Internal cleanup removed always-true handler checks, the `self.` state field prefix artifact, and renamed `src/core/mods/Compiler.ts` to `src/core/mods/Validate.ts`.

### Gameplay mods: hooks, runtime and persistence

- Added an opt-in gameplay mod runtime for ordinary Forest victories and returns to Town, with a bundled Silver Hart story and persistent SQLite inventory. The example works with ANSI, RIP, and prompt-view clients.
- Gameplay mod hooks now cover the Red Dragon Inn, DarkCloak Tavern, Ye Olde Bank, the Healers' Hut, Turgon's Warrior Training, King Arthur's Weapons, Abdul's Armour, and the Other Places crossroads and marriages.
- Town arrival and departure hooks: `town.enter` (formerly `town.return`) fires at every Town arrival, after each child location returns (Forest, Inn, Bank, Healers, Training, Weapons, Armour, Other Places, online battle) and at the first Town prompt of a session, not only after the Forest. `town.leave` fires when a Town menu key leaves Town; `forest.enter` and `forest.leave` bracket the Forest visit, while `forest.fled` and `forest.event` fire around ordinary fights and weird events. `forest.enter` also fires when returning from the Healers' Hut (`FROM healers`) and the DarkCloak Tavern (`FROM darkcloak`), on both the horse ride and the random forest encounter.
- Inn and tavern hooks: `inn.enter`, `inn.bartender`, `inn.bard` (formerly `inn.seth`, it fires after Hear Seth Able), `inn.converse`, `inn.leave`, and `inn.violet` (the Flirt option); `darkcloak.enter`, `darkcloak.bartender`, `darkcloak.chance`, `darkcloak.oldman`, `darkcloak.leave`, and `darkcloak.gamble` (the Gamble option, firing only after a played gamble game).
- Bank, healer and training hooks: `bank.enter`, `bank.leave`, `bank.deposit`, `bank.withdraw`, and `bank.transfer` fire on bank visits and committed transactions; `healers.enter`, `healers.leave`, and `healers.healed` cover healer visits and paid healing, with `healers.healed` firing only after actual healing; `training.enter`, `training.leave`, `training.turgon`, and `training.promoted` cover training visits and Attack Master sessions, with promotion offers raised before the session hook, `training.turgon` firing only after an Attack Master session, and `training.promoted` marking a level gain.
- Shop and marriage hooks: `weapons.enter`, `weapons.leave`, `weapons.purchase`, and `weapons.sell` cover the weapons shop; `armour.enter`, `armour.leave`, `armour.purchase`, and `armour.sell` cover the armour shop; `player.married` fires after a Violet marriage at the next safe menu and also after Seth Able's marriage (player-to-player marriages are not hooked because mail-driven proposals have no single safe completion point at a menu).
- Session and observe-only hooks: `player.login` is now a catalogue hook that fires once at the first playable Town prompt of a session. Observe-only `character.died`, `dragon.slain`, `mail.received`, `pvp.victory`, and `pvp.defeat` are now wired to their gameplay events. Observe-only death and defeat bindings can record while the character is dead, and `dragon.slain` can record after the round is won and its observes run after the dragon victory reset, kill count, and round winner state are recorded. Observe-only hooks accept observe bindings and still reject offers.
- Enter hooks accept `FROM <place>` and leave hooks accept `TO <place>`. The places are `login`, `town`, `forest`, `inn`, `darkcloak`, `bank`, `healers`, `training`, `weapons`, `armour`, `other`, and `slaughter`. `mods explain` and god mode's offer listing show the filter. Existing packages using `town.return` or `inn.seth` must rename their targets; the bundled Silver Hart story is migrated and its Town scenes now also appear at login.
- Menu commands are available on `town.menu`, `forest.menu`, `inn.menu`, `darkcloak.menu`, `weapons.menu`, `armour.menu`, `other.menu`, `bank.menu`, `healers.menu`, and `training.menu`. Stock keys reserved on those menus are `BLQRSY` for `weapons.menu`, `BLQRSVY` for `armour.menu`, `Q0123456789` for `other.menu`, `DQRTW1234` for `bank.menu`, `CHQR123` for `healers.menu`, and `AQRV` for `training.menu`.
- Observe bindings: `@target <hook> <id> DO [LIMIT n] [FROM p | TO p] [WHEN expr]`, with one to sixteen effect lines and `@end`. Observe bindings run silently before offers for the same event inside one transaction, apply in stable binding order, count only successful applications for `LIMIT`, skip an entire binding when any effect fails, and never consume offer quota. `mods explain` lists observe bindings with their effects.
- Hook chance settings use percentages (fractions down to 0.0001% resolution), settings support fractional `NUMBER` fields, and the bundled Silver Hart setting is `discoveryChancePercent`.
- Pack budgets: each mod allows four non-token stacks within a realm total of eight non-token stacks, and realm pack capacity ignores stale stacks from a mismatched state version.
- Menu commands that match a key but cannot open now print one explanation line and consume the key instead of falling through silently: `An earlier story is still open. It clears at the new day.` for a pending visit, `The story waits for the new round.` for a won round, and `This story cannot continue with your saved progress.` for a saved state version mismatch. Pending tokens now save their reservation time (`pendingAt` in unix milliseconds); tokens older than thirty minutes, or saved without a timestamp, are treated as expired and can be replaced by a new offer or command, and expired tokens can no longer commit effects.
- Mod effect batches are atomic. Gold writes the players row `$.gold` and the mod row together in one immediate transaction before updating the in-memory player, and emits one `gold_gained` or `gold_lost` economy event after a commit that changes gold. Letters are delivered once to the player's existing mailbox from the game's system sender with substitutions at delivery time and no prompt, appearing at the next normal mail check; a crash between commit and delivery can lose the letter. `@addworld` fails the whole batch with no partial write when outside bounds, and `@claim` records only the first claimant, with later claims as no-ops. Committing a `DO` or `ASK` choice consumes an outstanding beacon in the same transaction and fails with the existing commit failure text and no writes when the beacon is already gone. Declining a receive offer leaves the beacon outstanding.
- Round resets clear world counters, claims, and beacons, and reset per-character daily gold limits. Round resets with mods off cache the single mod-table existence check keyed to the database schema version so tables created by another connection are still cleared. Disabling a mod preserves saved mod progress.
- Mod persistence uses the SQLite tables `mod_actors` (persistent inventory and actor state), `mod_world` (world counters), `mod_claims` (claim records), and `mod_beacons` (beacons keyed by mod id and sender slot with sender account, sanitized display name, note text, and creation game day).
- `sanitizeName` strips C1 controls and Unicode line separators.

### Gameplay mods: tools and bundled example

- Added read-only `lordctl mods list`, `mods check` and `mods explain` commands for validating installed mod packages. The bundled Silver Hart example can be inspected offline.
- `lordctl mods enable` and `mods disable` preview and apply allowlist changes and take a path. Disabling preserves saved mod progress.
- The mod allowlist now lives at `data/mods.json` in the game folder instead of the runtime directory. Each entry contains a `path` to a `.ldy2` file (relative to the game root or absolute) and optional `settings`, instead of `id`, `source`, and `version`; allowlist entries do not repeat capability grants because each mod's grants are derived from its package source. The example allowlist is `data/mods.example.json`, `data/mods.json` is local and gitignored so only the example is committed, and `.mods.lock` is written beside the allowlist. A stale `.mods.lock` older than sixty seconds is removed and the edit retried once; a fresh lock error names the lock path.
- `mods explain --menu <menu> [--mode ansi|rip|ui]` lists each selected mod's commands for a menu and display mode in binding ID order with key, label, modes, landmark rectangle, `WHEN` summary, and destination flag, and rejects unknown menus with the valid list. `mods explain` also lists observe bindings with their effects, shows `FROM`/`TO` filters, supports receive bindings, and prints the gold policy.
- `mods list`, `mods check`, and `mods check --file` now print heuristic authoring warnings as `Warning: <location>: <message>` lines (never changing exit status) for orphan scenes, choices or commands testing stamps no effect sets, repeatable unguarded rewards, and items whose take endings miss a display mode.
- Bundled gameplay mods and their authoring guide now live in the top-level `mods/` directory. The bundled mod set now contains only The Silver Hart's Oath under `mods/town.silver-hart/1.0.0/`, and `mods/README.md` is the single Lady 2.0 authoring reference. Classic `ldy/README.md` again covers only choice labels.
- The Silver Hart's Oath showcase is enriched to demonstrate nearly the full Lady 2.0 language while keeping its package ID, state version, story flow, scene IDs, core choice keys and binding IDs. It adds `@author`, a boolean `wellVigil` setting, the `forest_wins` and `pledge` integer state fields, a `TOKEN` keepsake `charm`, new stamps, a scaled Hollow Stag enemy, a shared `lamps` world counter, two conditional `@news` lines, guarded `@stats` entries, seven new achievements (total score `110`), a Forest victory observe binding, a `FROM FOREST` filter on `meet-vell`, a `town.leave TO FOREST` observe binding, an Inn arrival offer, a `town.enter` receive target for beacons, Town and Forest destination menu commands with `AT` landmarks (keys `U` and `C`), text and number `ASK` questions, gold give and take, a battle choice, a `@letter` ending, per-scene WebP illustrations, and an expanded `mods/README.md` walkthrough. The `mods/README.md` bundled summary, package notes and playthrough now cover every new route.
- Classic LDY events can provide prompt choice labels through `; @choice-label` comment markers above `@choice` commands. All bundled LDY events include labels for their choices. The classic `ldy/` loader refuses Lady 2.0 files.
- The hook catalogue drift test, the `mods list` validation claim, and the README hook tables, command syntax and letter substitution notes were corrected.

### God mode, web and Telnet sessions

- Web and Telnet sessions can enable the god console with `LORD_GOD_MODE=true`; typing `/` at an in-game key prompt opens it.
- God mode can list gameplay mod offer hooks and trigger either a normal boundary roll or a forced specific mod event for testing without consuming offer quota.
- God mode adds `event list mod commands` (plus a hint line in `event list mod`) and `event mod command <mod-id>/<command-id>` with a unique bare command-id short form, checking display mode and normal eligibility before running the command path without a key press.
- `event mod <hook> [from <place>]` passes an origin or destination place to the offer roll and accepts `to` as an alias for `from`.
- God mode lists observe bindings and can force one immediately. God mode's mod event listing and forcing also support receive bindings; forcing one still requires another player's beacon.

### Prompt views and Modern display mode

- Clients with prompt views can scroll player rankings at the inn, at the opening menu and in Slaughter Other Players. The Slaughter menu identifies ranking output with a report topic.
- Clients that opt into prompt views receive a report topic with the final Continue prompt for the online roster, conjugality list and game statistics. These reports retain the original text and omit intermediate paging for those clients.
- A blank first line in modern mail cancels the draft, including quoted replies. ANSI and RIP retain the configurable default greeting.
- Modern display mode hides the legacy alias prompt label and echoes no typed line input in the terminal. Modern input no longer echoes answers to visible questions or repeats mail and announcement drafts and terminal input markers.
- The existing forest exhaustion pause now emits the `exhausted` recovery phase for clients using prompt views.
- Login reports include an optional `atInn` flag when the player wakes at the inn.
- Character prompt views can include `returnNotices` to preserve the online roster and same-day login messages across the stats screen clear.
- Daily News and the Town List Warriors sheet now render in nonstop mode for prompt-view sessions, sending the whole page for the client's scrollable reading sheet instead of emitting page-break prompts.
- Prompt options can include an optional `backtickLabel`. Other Places supplies the original coloured destination names alongside plain labels.
- Shop prompt views now include each stock item's strength or defence bonus and point requirement, plus the player's available strength or defence points excluding the equipped item bonus.
- A blank first line in the announcement composer now cancels the announcement instead of logging an empty one.
- The forest rescue castle prompt ignores Enter and requires an explicit castle selection; the prompt view no longer locks its options after an ignored Enter key.
- The character creation gender prompt now prints its original question so the character prompt view never shows it as empty.
- The first character report of a new day can include the original colour-coded daily notices in optional prompt metadata. Clients using these views receive one scrollable report without intermediate terminal page breaks.
- Modern display mode now hides legacy letter menus, menu headers, prompt key labels and `<MORE>`/`<CLICK>` paging markers across locations, shops, combat, taverns, mail, marriage, character creation and the forest events. The same choices and Continue prompts remain available through prompt events, so prompt-view clients use their own controls without duplicating text menus in the terminal. Option labels keep remaining skill uses and mystical use-point costs, class selection keeps its flavor lines, and hidden confirmation questions such as seduction, mail replies, duel challenges, brew wishes and name changes stay in the scene text.

### Other fixes and changes

- AuthManager can look up an account for a password reset by username or email, and reset a password without the current password while invalidating that account's existing sessions.
- Dependencies were refreshed (Sentry 11, nodemailer 11, better-sqlite3 13, ws 8.23, Jest 30, TypeScript 6) and the removed Sentry `sendDefaultPii` option was dropped from initialization. TypeScript 6 lint findings in core, door and storage files were cleaned up.
- Player statistics now count visible online players through a dedicated storage query instead of loading every player record and reparsing the hidden-player config per player. Unchanged stats are not resent, and idle wait polling skips redundant stat recalculation.

## [1.6.1] - 2026-12-21

- Logout events include the original closing line as plain text for defeat, same-day re-entry, the inn and the fields.

## [1.6.0] - 2026-12-21

- PvP combat encounter events now report player `classId` and `sex` and no longer include image paths.
- Module hints now accept an optional `subjectId`. Legacy `portrait` fields are ignored while other valid hints are preserved.

## [1.5.0] - 2026-12-21

### Added

- Optional flirt prompt metadata identifies the character and whether an advance was accepted.

- Clean session endings flush output before the logout event. Optional logout reasons identify death, same-day lockout, staying at the inn and quitting to the fields without adding a keypress.

- Optional tavern game prompts identify the challenge, phase, available gold and accepted wager.

- Optional prompt metadata identifies the defeat report, fairy rescue stages and the first character report after revival.

- Enemy attack events can report the weapon selected for that strike, including misses and changes during battle.

- Shop confirmation prompts can include the actual sale, purchase or buyback price, equipment bonuses and purchase requirements. Merchant dialogue remains part of the response.
- Player stats include class, sex, skill ranks, uses, companions, children, the accuracy amulet and the current trainer's experience target. The character report identifies its final pause with an optional character prompt view including spouse names.
- Combat attack events report hits and misses through `result` and mark power moves with `critical`. A miss reports zero damage and unchanged defender HP.
- WebSocket clients can opt into versioned prompt views (`views=1`) and the Blackjack encounter now sends public hands, totals, wagers and the active split hand without exposing face-down cards; a numeric wager prompt replaces the raw line wait
- The Bank now sends a `bank` prompt view with exact hand and bank balances, phase and a deposit, withdrawal or refusal receipt including the original result line
- Healer full-heal events and Forest victory events now report applied rewards and costs after caps instead of nominal values
- PvE battle and Mystical Skills prompts now send a `battle` prompt view with the enemy and player HP snapshots so client HP displays stay accurate after skills, healing and other interventions
- Dragon encounters now emit defeat and victory combat events and identify the dragon in battle snapshots
- Bundled player-facing IGMs now include optional `hints.json` manifests with module titles, intro paragraphs, clarified choice labels and amount-field help. Manifests cover Aragorn's Timer, Barak's House, Felicity's Temple, FreeWorld II, The Warrior's Graveyard, L.O.R.D. Cavern, Seth's Lotto, Olodrin's Orphanage, The Outhouse, Sandtiger's Bar, TeamLord and Violet's Cottage; maintenance-only IGMs remain unchanged and bundled manifests do not reference web-client asset paths.
- Module visits now accept an optional `hints.json` manifest beside the module with a versioned title, portrait, paragraph, choice-label and amount-field hints; hints are validated and sent only to opted-in sessions, while Game text remains visible and unmodified modules behave exactly as before
- Resuming a player who stayed at the Red Dragon Inn now emits the `red_dragon_inn` navigation before the resumed inn menu and the Town navigation after leaving, so prompt-view clients no longer show a blank Town Square with inn commands
- Non-interactive single-page `mail_received` events now include the visible mail text for modern clients. Interactive mail keeps its original prompts, and `SessionLogger` logs social events without message text
- Online duel waiting prompts keep the Run Away option after the timeout even when a battle yell is displayed in the same wait cycle
- Online duel victories now emit a victory combat event with the applied gold and experience rewards
- Healers now send a `healer` prompt view with exact HP, gold, price and heal or refusal receipt including the original result line
- King Arthur's Weapons and Abdul's Armour now send a `shop` prompt view with the equipped item, gold and server stock item names and exact prices
- Opt-in prompt views now include output coverage. A session observes raw writes before buffering and only marks a `complete` view complete when every write in the interval was classified or recognised field echo; unexpected text downgrades Bank, Healer and shop catalogue views to incomplete
- Online duels now emit structured challenger, defender, waiting and yell prompt views with public fighter state, class and sex, including a waiting prompt only for opted-in sessions
- Parent-owned module scopes now wrap every `IGM.handleIgm` call, emitting enter/exit events, tagging and sandboxing module prompts as `source: 'module'` with presentation views stripped, and dropping late child events after a scope ends

### Fixed

- Quitting from Town flushes the final `Quitting To The Fields...` goodbye text before throwing the normal exit, so prompt-view clients showing the farewell screen receive the message alongside the exit illustration.
- Normal game exits now emit a system logout event so clients can close the game session cleanly instead of presenting the closed socket as a dropped connection. Confirmations for player searches, romantic mail proposals and PvP attacks include their dynamic target text in modern mode.
- Bank transfers now re-open the bank menu with a transfer receipt or refusal line after any outcome, and Bank prompt views no longer print duplicate balance text above the ledger.
- Leaving an in-process module from Other Places now emits Town navigation so the Town Square scene and menu restore correctly.
- Blackjack wagers and romantic message line reads no longer prefill `edit` in modern mode because the client already restores the prompt default, preventing duplicated default text.
- Red Dragon Inn now turns away level 1 warriors from the bartender menu in modern mode instead of skipping the rejection branch.
- Modern display mode keeps readable prose from the Olivia, tower, creepy event and game-over ANSI art sections, suppresses RIP art, and accounts mail checks made while opening a complete prompt view.
- IGM prompts keep their question text visible in modern mode, known IGM line prompts use their server length limits, LordCave answer reads use `len`, Team Lord training hours parse a full submitted number, and Dragon, PvP, Turgon master and Online Duel combat events report the correct encounter, victory, defeat and flee state.
- The Dark Cloak Tavern menu now advertises Y for stats and describes the etchings, bartender and old man's actions accurately.

- Seth's conversation prompt now advertises the actions handled by the game and omits the seduction option in clean mode.

- Negotiated views follow display mode changes and retain unreviewed terminal output. Battle snapshots carry character traits and dragon identity so each client can choose its own art.
- Module callbacks cannot emit late prompts through their scoped event helpers or send lifecycle messages through the general event emitter.
- Interactive line and number reads in the Flower Garden, bartender name change, DarkCloak Tavern and Wizard's test now emit prompts before reading input so prompt-view clients show a field instead of staying on the previous menu
- IGM child processes now load the already-authenticated caller record directly instead of rerunning the interactive login flow, preventing launches from crashing when battle-coordinator dependencies are unavailable
- Legacy winner-history rows stored as plain names, arrays, or nested JSON are recovered instead of hidden, so older installations keep their hall of fame after upgrading or resetting the game
- `reset-game` no longer skips backfilling the outgoing winner when that player record is stored at an index above the current player count, and it keeps the won round intact if the history write fails

## [1.4.6] - 2026-05-23

### Changed

- Felicity's Temple nursery now caps households at 12 children, doubles adoption prices for each child already owned, and keeps child resale at a fixed 250,000 gold so wealthy players cannot use the nursery to stockpile children for daily forest-fight and bank-income abuse
- LordCave's `women.rhp` child-award encounter now respects the cave's 16-child family cap, and the RHP engine clamps all scripted `@KIDS@` rewards to the same limit so custom scripts cannot silently bypass it

## [1.4.5] - 2026-05-23

### Changed

- Olodrin's Orphanage now caps households at 12 children, doubles adoption prices for each child already owned, pays a fixed low resale value, caps the child-for-horse trade at the same limit, and no longer grants extra feral-child gains once the player already has a child

## [1.4.4] - 2026-05-22

### Fixed

- session debug logger now sanitizes filenames derived from account usernames with `filenamify` before creating files under `runtime/logs`, preventing path traversal or unsafe filename issues from crafted usernames

## [1.4.3] - 2026-05-22

### Fixed

- **Sandbar disconnect exploit**: BarCoin balance is now persisted immediately on every spend/earn, preventing players from disconnecting mid-session to keep purchased stats (forest fights, XP, gems) while retaining unspent BarCoins

### Added

- **Session debug logger**: per-player activity logging. Set `DEBUG_LEVEL=debug` and `DEBUG_PLAYERS=*` (or comma-separated names) to log all game events to `runtime/logs/<username>.log`. Levels: `none` (default), `error`, `info`, `debug`
- Forest event instrumentation: rescue success/fail outcomes, Olivia castle hint reveals, and event roll details are now emitted as game events (visible in debug logs and WebSocket clients)
- Sandbar economy events: gold-to-BarCoin exchanges, fight/XP/gem purchases now emit structured economy events

### Changed

- SQLite-backed record stores now log and skip malformed non-JSON record rows instead of silently dropping them or crashing winner-history reads
- winner-history now rejects invalid winner snapshots before writing incomplete rows, and logs incomplete persisted winner snapshots when it has to apply default values for missing fields

## [1.4.2] - 2026-05-13

### Changed in 1.4.2

- telnet now probes RIP-capable telnet terminals and displays RIP graphics correctly, uploads missing RIP icon assets through compatible RIP cache support

## [1.4.1] - 2026-05-13

### Changed in 1.4.1

- telnet terminal-type negotiation now requests the client terminal name after `WILL TERMINAL_TYPE`, so SyncTERM-style BBS clients switch to CP437 output instead of receiving garbled UTF-8 ANSI art

## [1.4.0] - 2026-05-13

### Changed in 1.4.0

- moved tournament configuration into `data/settings.json` and the normal `LORD_*` env override flow, replacing the separate `tournament_settings.json` loader with `tournament_*` settings
- fixed the `LORD_BEEF_UP` setting path so combat and the status display read the same `beef_up` setting key loaded from config/env

## [1.3.24] - 2026-05-13

### Added

- `LORD_AUTH_REQUIRE_EMAIL`, optional auth-account email storage, and shared account endpoints for updating email and changing passwords

### Changed in 1.3.24

- removed the unused `LORD_NEW_UGLY_STICK` setting from the README and `.env.example`
- removed the legacy `new_ugly_stick` field from the `Settings` interface and matching helper tooling
- extracted Violet's inn interaction into a dedicated `src/core/locations/Violet.ts` class while keeping NPC marriage maintenance in `Marriage.ts`
- web and telnet auth can now stop older accounts at login until a required email address is collected
- completed rounds now append winner snapshots to a `winner_history` ledger

## [1.3.23] - 2026-05-13

### Changed in 1.3.23

- the static webclient now loads `@xterm/xterm` 6.0.0 and `@xterm/addon-fit` 0.11.0 from the CDN instead of the older 5.5.0 / 0.10.0 pair
- the static webclient now waits for the `Web437-IBM-VGA` webfont with `@xterm/addon-web-fonts` before opening xterm, so the terminal measures correctly on first render

## [1.3.22] - 2026-04-25

### Added in 1.3.22

- shared-IP restriction settings and config-backed `player_ip_history` tracking for abuse-prone player interactions

### Changed in 1.3.22

- successful player logins can now record recent public IP history for later abuse checks
- PvP, bank transfers, and the romantic-mail branch can now be blocked between players who recently shared an IP, while ordinary mail remains allowed

## [1.3.21] - 2026-04-25

### Added in 1.3.21

- `LORD_BANK_XFER_GOLD_CAP`, `LORD_BANK_XFER_GOLD_RESET_KILL`, and config-backed `bank_transfer_amount_usage` tracking for daily bank-transfer gold limits

### Changed in 1.3.21

- bank transfers can now enforce a daily total-gold cap alongside the existing per-transfer and per-day-count limits
- waking up now clears tracked bank-transfer gold usage for the new day, and dragon kills can optionally reset the same-day limit

## [1.3.20] - 2026-04-25

### Added in 1.3.20

- `LORD_PVP_GEM_LOOT_CAP` for capping player-kill gem rewards without changing the stock victim-side half-gem loss

### Changed in 1.3.20

- offline and online PvP kills can now cap the attacker's gem payout while still applying the standard victim gem penalty

## [1.3.19] - 2026-04-25

### Added in 1.3.19

- `LORD_PVP_GOLD_LOOT_CAP_FACTOR` for capping player-kill gold rewards against the attacker's eligible forest gold pool

### Changed in 1.3.19

- offline and online PvP kills can now cap the attacker's gold payout while still stripping all carried gold from the victim

## [1.3.18] - 2026-04-25

### Added in 1.3.18

- `LORD_INACTIVE_PLAYER_POLICY=hide` and `hidden_players` support for preserving inactive accounts without exposing them to normal gameplay

### Changed in 1.3.18

- daily maintenance can now hide inactive players instead of deleting their records, and successful login restores hidden accounts automatically
- hidden spouses now use missing-style messaging without forcing an immediate divorce or charm loss

## [1.3.17] - 2026-04-25

### Added in 1.3.17

- `LORD_INACT_RES_SPREAD_MINS` and `scheduled_resurrections` support for delayed inactive-player revivals

### Changed in 1.3.17

- daily maintenance can now spread eligible inactive-player resurrections across a configurable post-midnight window instead of reviving everyone immediately
- scheduled resurrections are applied from maintenance ticks, login flow, and player-record fallback checks so they still complete on lightly used servers

## [1.3.16] - 2026-04-25

### Added in 1.3.16

- `LORD_AUTO_RESET_WON_ROUND` and a shared `GameRoundResetService` for maintenance-driven round resets

### Changed in 1.3.16

- scheduled maintenance can now automatically reset a won round using the same reset logic exposed by `lordctl reset-game`
- game-over messaging now tells players when a won round will reset automatically after midnight maintenance

## [1.3.15] - 2026-04-25

### Added in 1.3.15

- `LORD_MAINT_WINDOW_SECONDS` and `LORD_MAINT_FORCE_DISCONNECT` for scheduled midnight maintenance windows
- reusable `DailyMaintenanceRunner` and `MaintenanceScheduler` services for server-driven maintenance

### Changed in 1.3.15

- `lordctl maint` now uses the shared canonical maintenance runner instead of duplicating the maintenance sequence inline
- `SessionManager` can reject or disconnect sessions while a maintenance window is active so scheduled maintenance has a safe execution window

## [1.3.14] - 2026-04-25

### Added in 1.3.14

- announcement cap settings and config-backed `announcement_usage` tracking for daily per-player and global limits

### Changed in 1.3.14

- `Output.announce()` can now enforce one-line mode, daily per-player caps, and daily global caps without changing the rendered news log format

## [1.3.13] - 2026-04-25

### Added in 1.3.13

- `LORD_PLAYER_BLOCKING` and config-backed `player_blocks` state for player-managed contact blocking

### Changed in 1.3.13

- blocked players can no longer send direct mail, start offline PvP, or transfer bank gold to the blocker
- the mail flow now exposes simple block and unblock actions for the selected player

## [1.3.12] - 2026-04-25

### Added in 1.3.12

- `LORD_BLANK_MAIL_DEFAULT_MSG` to preserve or disable the stock canned fallback line for blank mail

### Changed in 1.3.12

- blank-first-line mail can now cancel cleanly with `Mail cancelled.` instead of always sending filler text

## [1.3.11] - 2026-04-25

### Added in 1.3.11

- `LORD_SHOP_BUYBACK_ENABLED` and `LORD_SHOP_RESTORE_ITEM_ON_FAIL` for same-visit shop buyback and failed-upgrade restoration

### Changed in 1.3.11

- King Arthur's Weapons and Abdul's Armour now keep per-visit pending sale state so a sold item can be bought back immediately or restored after a failed upgrade attempt when configured

## [1.3.10] - 2026-04-25

### Added in 1.3.10

- `LORD_DK_USE_POINT_DIVISOR` and `LORD_THIEF_USE_POINT_DIVISOR` for configurable class use-point gain

### Changed in 1.3.10

- Death Knight and thief wake-up recalculation plus class-raise messaging now resolve through the configured divisors, with `LORD_OLD_SKILL_POINTS` retained as a compatibility alias for divisor `5`

## [1.3.9] - 2026-04-25

### Added in 1.3.9

- `LORD_BAR_NPC_CHATTER_PROB` to control how often the daily NPC bar responder posts chatter

### Changed in 1.3.9

- Daily NPC bar chatter now uses a configurable probability while keeping `LORD_NOCHAT` as the hard off switch

## [1.3.8] - 2026-04-25

### Added in 1.3.8

- `LORD_FOREST_POWER_MOVES` to control whether generic forest monsters can use enemy power moves

### Changed in 1.3.8

- Forest-loaded monsters now carry explicit forest combat context so disabling their power moves does not affect PvP, arena, dragon, or other combat paths

## [1.3.7] - 2026-04-25

### Changed in 1.3.7

- Raised the default gameplay inactivity timeout from 300 seconds to 900 seconds so the shipped in-game timeout matches the existing 15-minute server idle timeout

## [1.3.6] - 2026-04-25

### Added in 1.3.6

- `LORD_DRAGON_HORSE_SAC_DAMAGE` to configure how much damage the dragon takes when a horse dies intercepting its attack

### Changed in 1.3.6

- Dragon horse saves now optionally subtract configured damage from dragon HP while leaving the stock zero-damage behavior unchanged by default

## [1.3.5] - 2026-04-25

### Added in 1.3.5

- `LORD_FOREST_L1_ABOVE_L1` to keep or exclude level 1 encounters from higher-level mixed forest monster rolls

### Changed in 1.3.5

- Higher-level forest mixed-pool encounters can now skip monster bucket 0 while leaving the dedicated level-1 monster path unchanged

## [1.3.4] - 2026-04-25

### Added in 1.3.4

- `LORD_FLOWER_BG_COLORS` to keep funky flower foreground colors while optionally stripping garden background color codes

### Changed in 1.3.4

- Flower garden messages and conversation playback now remove only `r0` through `r7` codes when the new background-color toggle is disabled, instead of forcing the all-or-nothing `funky_flowers` behavior

## [1.3.3] - 2026-04-24

### Added in 1.3.3

- `LORD_BLOCK_LOGIN_PEND_BATTLE` to refuse login when an attacker reconnects before an unresolved offline PvP battle has been cleared

### Changed in 1.3.3

- Offline PvP participant tracking now records both sides of the pending battle so login-time checks and orphaned-lock cleanup stay symmetric in local storage

## [1.3.2] - 2026-04-24

### Added in 1.3.2

- `LORD_BLOCK_PVP_IF_IN_BATTLE` to opt into blocking a second offline PvP attacker from targeting a player who already has a local battle lock

### Fixed in 1.3.2

- The local battle coordinator now returns the existing attacker's record for locked targets instead of silently overwriting the battle lock when the new PvP-target setting is enabled

## [1.3.1] - 2026-04-24

### Added in 1.3.1

- `LORD_DK_DAMAGE_MULTIPLIER` for configurable Death Knight skill damage, with `LORD_DK_BOOST` retained as a compatibility alias for the legacy 3.3x boost

### Changed in 1.3.1

- Death Knight combat damage and the in-game modifier summary now resolve through the normalized multiplier value, and invalid configured multipliers fall back to stock 3.0x damage

## [1.3.0] - 2026-04-20

### Added in 1.3.0

- `LORD_AUTH_RUNTIME_DIR` to separate shared auth users and session storage from per-instance game runtime data

### Changed in 1.3.0

- Web session validation now resolves tokens from shared storage on demand, allowing multiple server instances to honor the same auth session without requiring a restart

## [1.2.0] - 2026-04-19

### Added in 1.2.0

- CLI entrypoints now support `--env-file` so `door.ts`, `play.sh`, `play-door.sh`, and `lordctl.ts` can load environment variables from a specified file

## [1.1.3] - 2026-04-18

### Fixed in 1.1.3

- Sandtiger's Bar skill changes now grant the extra same-day use point through the correct `levelw`, `levelm`, or `levelt` field, so the purchased bonus is immediately usable
- Olivia encounter progression now uses `olivia_count` consistently, restoring the intended repeat-visit gating
- Class 3 skill training no longer writes to a stray `skillr` field; thief skill gains now correctly update `skillt`

### Changed in 1.1.3

- Player runtime-only fields now follow the original SBBS naming more closely, including `fairy_lore`
- Legacy player records that still use the old Olivia `asshole` key are normalized to `olivia_asshole` on load
- Dead or invented runtime player fields such as `got_dark` and the Sandbar-only `uses*` counters were removed from the active player definition

### Added in 1.1.3

- Regression coverage for Olivia encounter gating, Sandbar skill-change daily-use bonuses, and legacy player-field normalization

## [1.1.2] - 2026-04-18

### Fixed in 1.1.2

- Dark Horse blackjack card rendering no longer emits garbled CP437 border and suit characters after split-hand setup or dealer card reveals
- Blackjack rendering now uses the same Unicode-safe card drawing path for normal deals, split hands, and dealer reveals

### Added in 1.1.2

- Regression coverage for split-hand and dealer-reveal blackjack card rendering

## [1.1.1] - 2026-04-18

### Added in 1.1.1

- Local CLI god mode via `door.ts --local --god` and `./play.sh --god`
- In-game `/` god console for editing player fields, saving records, viewing state, and forcing random values
- Direct event triggers for hard-coded forest events, LDY forest events, inn flows, bank exit events, and DarkCloak Tavern entry points

### Changed in 1.1.1

- Forest event handling now exposes reusable entry points for the god console instead of keeping those paths buried in the main random dispatcher
- Test harness seeded randomness now respects the shared runtime random queue so god-mode tests and live behavior use the same override path

## [1.1.0] - 2026-04-17

### Added in 1.1.0

- Enhanced forest event system with 8 improved events and 2 new unique encounters
  - **Improved events**: Beasts Mirror (mirror reflection duel), Cursed Well (wishing well with gem offerings and duck character), Fey Bargain (fey woman trades with cup game), Guardian Trial (text-input riddle challenge), Hermit Cache (hermit's cabin with search and bluff mechanics), Merchant Gambit (shell game with double-or-nothing), Trickster Sprite (card game with sprite commentary), Twilight Market (magical marketplace with fortune teller and potions)
  - **New events**: Dead Gambler (ghost card shark with backstory and help quest), Chatty Sword (sentient talking sword with personality and pull mechanic)
- Forest event improvements: richer dialog with fantasy flavor, more branching paths, better reward balance, text-input riddles instead of multiple choice
- Updated forest event dispatcher to support 26 random encounters (was 24)

## [1.0.0] - 2026-04-17

### Added in 1.0.0

- Initial public release of LORD.ts as a heavily expanded port, not just a straight carry-over of the SBBS JavaScript version
- Full TypeScript refactor of the original monolithic code into a modular, object-oriented codebase with separate core, storage, door, utility, and IGM packages
- Multiple ways to play and host the game: local CLI play, WebSocket/browser play with RIP support, built-in telnet service, and modern BBS door support for DOOR32.SYS, DOOR.SYS, and DORINFOx.DEF drop files
- New persistence layer centered on SQLite, plus compatibility-oriented DAT storage support and an optional Synchronet lordsrv backend for shared multi-node BBS deployments
- Restored LADY/LDY scripting support using the original LORD 4.08 event files, including a customizable runtime event dispatcher and support for third-party LDY content
- Ported and integrated a large IGM ecosystem with 13 included modules, external-process IGM support, and bundled automation addons such as NPCLord and LrdEvent
- Added modern configuration, deployment, and sysop tooling including environment-based settings, Docker workflows, hot-reload development flow, and the `lordctl` maintenance/admin CLI
- Added an automated Jest-based test suite with unit and integration coverage to support ongoing development and regression protection
