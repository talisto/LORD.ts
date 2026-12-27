# Authoring LORD gameplay mods

Write adventures as Lady 2.0 packages using a `.ldy2` source file. By convention, name the entry file after the package ID (for example `example.wayside-shrine.ldy2`); the loader accepts any single `.ldy2` file in the release directory. Lady 2.0 is the only adventure authoring format.

Gameplay mods can offer scenes after a Forest victory, on returning from the Forest to Town, when entering or interacting in the Red Dragon Inn, DarkCloak Tavern, Ye Olde Bank, the Healers' Hut, Turgon's Warrior Training, King Arthur's Weapons, Abdul's Armour and the Other Places crossroads, after a Violet or Seth Able marriage, and through conditional menu commands. Scenes read choices and update persistent per-character state, items, and stamps in the game's SQLite database. Mods can declare scored achievements, custom enemies using LORD's combat rules, and read-only character stats lines.

This README is the single authoritative authoring reference. It covers the Lady 2.0 syntax, directives, conditions, effects, targets, complete examples, packaging, allowlists and runtime behavior. The other authoritative files are:

- [Validate.ts](../src/core/mods/Validate.ts), [Registry.ts](../src/core/mods/Registry.ts), [ModHost.ts](../src/core/mods/ModHost.ts), and [ModCommands.ts](../src/core/mods/ModCommands.ts): validation and runtime behavior.
- [manifest.schema.json](../src/core/mods/manifest.schema.json): limits for the compiled manifest produced by the Lady 2.0 compiler.
- [ModStore.ts](../src/storage/ModStore.ts): SQLite persistence.
- [The Silver Hart's Oath](town.silver-hart/1.0.0/town.silver-hart.ldy2): bundled reference adventure.
- [mods.example.json](../data/mods.example.json): committed example allowlist. Copy it to `data/mods.json`, which is local to each checkout and gitignored.

## What works today

| Feature | Current runtime behavior |
| --- | --- |
| Package validation | Fully validated by `mods check`, `mods explain`, and server startup, including registry-wide conflicts and limits. `mods list` loads each configured release on its own and reports per-entry errors without cross-package checks. |
| Authoring warnings | `mods list`, `mods check`, and `mods check --file` print heuristic warnings for orphan scenes, stamps tested but never set, repeatable rewards, and item endings missing a display mode. Warnings never change the exit status. |
| Allowlist and settings | Loaded from `data/mods.json` at startup. Unknown settings, values outside bounds, unknown properties, and duplicate selections are rejected. Grants are derived by the compiler from package usage. |
| Offer hooks | A hook runs on one of the boundaries under [Hooks](#hooks): the Town arrivals and departures, the Forest boundaries, the Red Dragon Inn and DarkCloak Tavern interactions, the Bank, Healers, Turgon's training, King Arthur's Weapons and Abdul's Armour boundaries, and the `player.login` and `player.married` facts. Conditions can test mod state (including integer ranges), settings, mod items, stamps, shared world counters, first claims, outstanding beacons, player stats and facts, player class, marriage status, and the persisted game day. Enter and leave hooks accept a `FROM` or `TO` place filter. Observe-only hooks never prompt. |
| Observe bindings | A silent hook binding runs effect lines with `DO` instead of offering a scene. Observe bindings run before offers for the same event, count events without consuming offer quota, honor `WHEN`, `FROM`/`TO`, and `LIMIT`, and skip the entire binding when any effect fails. |
| Scenes | Conditional choices, Back, revisitable destinations, text substitutions, random `@any` lines, `@sound` cues, and opt-in boss battles work. Structured clients receive a `mod_scene` view for every scene prompt, with or without artwork, carrying heading, lines, visible choices, default key, optional artwork and optional sound. |
| State, items, and stamps | Boolean/integer state, bounded item stacks, per-mod pack budget of four non-token stacks within a realm total of eight, and unique stamps persist per character and mod. `TOKEN` items never count against pack capacity. Stamp conditions can read awarded stamps; stamps cannot be removed. |
| Shared world and news | `@world` counters and first claims are realm-wide, atomic with the player's mod row, and reset with the round. `@news` lines are projected at display time into today's daily news for every player without storing them. |
| Beacons | `@beacon "note"` leaves one outstanding note per mod per sender for another player to find. A `RECEIVE <scene>` target offers the scene to a different account and character slot while a beacon at most three game days old is outstanding, competing by weight with ordinary offers and accepting no `CHANCE` clause. Declining keeps the beacon; committing a `DO` or `ASK` choice consumes it in the same transaction. Receive scenes can use `{sender}` and `{note}`, and `&beacon` tests whether the current character has an outstanding beacon for the mod. |
| Player stats contributions | `@stats` adds read-only text lines and carried-item rows to character stats output in ANSI, RIP, Telnet, and structured prompt views. They appear in a compact Journal section with story items labeled separately from ordinary possessions. Pack capacity is enforced by the runtime but slot usage is not shown in character stats. |
| Achievements | Up to `64` achievements per mod declare a name, optional description, positive score, and unlock condition. Character stats, character prompt views, and `player_stats` updates show the earned/locked task list and total score. Earned achievements include their description; locked achievements show only their name, status, and points until earned. |
| Settings | Typed defaults overridden by the allowlist. Settings can be boolean, bounded integer, or bounded number values. A hook's chance can read a numeric setting, and conditions can compare any declared setting with `&config.<id>`. |
| Menu commands | Validated reserved keys, mode restrictions, key collisions, and optional `AT x y w h` landmarks on the painted `town.menu`, `forest.menu` and `darkcloak.menu` scenes. Eligible scene commands appear and dispatch on `town.menu`, `forest.menu`, `inn.menu`, `darkcloak.menu`, `bank.menu`, `healers.menu`, `training.menu`, `weapons.menu`, `armour.menu`, and `other.menu`; ANSI/Telnet print each entry, structured prompt clients receive the same `key` and `label`, and menu prompts carry a top-level `landmarks` array for eligible commands that declared one. A matched command that cannot open prints one explanation line and consumes the key. |
| Item endgame validation | Every declared item, including a `TOKEN` item, must be consumed by a `@takeitem` effect somewhere in the package or declare a `KEEPSAKE` reason. Check reachability manually for each branch. |
| RIP panels | Packaged RIP artwork is always used when present, with engine-generated buttons. The default panel keeps the original layout; `@rip "art/file.rip" PANEL tall` adds a taller artwork area with buttons and the text window below it. Scenes without RIP artwork fall back to the stock W1/W5 windows. |
| Storage | SQLite only. Other storage backends log a warning and disable gameplay mods. |

## Quick start: build a working mod

This tutorial builds a complete local mod named `The Wayside Shrine`. It demonstrates settings, state, items, stamps, conditions, offer hooks, multi-scene choices, all effect types, chance, daily limits, and safe default declines.

### 1. Create the package directory

The default runtime directory is `lord-ts/runtime`. By convention, place local packages under `runtime/mods/packages/<id>/<version>/`, though `mods.json` can point to any `.ldy2` file:

```text
lord-ts/runtime/mods/packages/example.wayside-shrine/1.0.0/example.wayside-shrine.ldy2
```

Bundled mods already live under `lord-ts/mods/<id>/<version>/`. Local packages conventionally live under `lord-ts/runtime/mods/packages/<id>/<version>/`.

### 2. Write `example.wayside-shrine.ldy2`

Copy this complete script:

```ldy
@verreq 500
@#INSTALL
@eventname "The Wayside Shrine"
@authid example.wayside-shrine
@version 1.0.0
@stateversion 1

@setting shrineChancePercent NUMBER 50 MIN 0 MAX 100
@state found BOOLEAN FALSE
@state blessed BOOLEAN FALSE
@state favor INTEGER 0 MIN 0 MAX 2
@item charm "Mossy shrine charm" STACK 1
@stamps shrine-found charm-blessed

@target FOREST.VICTORY find-shrine OFFER SHRINE CHANCE &config.shrineChancePercent LIMIT 1 WEIGHT 1 WHEN (NOT &quest.found = TRUE AND &item.charm < 1 AND CANCARRY(charm))
@target TOWN.ENTER return-shrine OFFER RETURN LIMIT 1 WHEN (&item.charm >= 1 AND &quest.found = TRUE AND NOT &quest.blessed = TRUE)

@#SHRINE
@display
A moss-covered shrine stands among the ferns.
A wooden charm hangs from its crooked post.
@enddisplay
@menu DEFAULT L
  @option R "Rest at the shrine" NEXT REST
  @option L "Leave the shrine" EXIT
@endmenu

@#REST
@display
The forest quiets around the old stones.
Someone left a small charm, worn smooth by rain.
@enddisplay
@menu DEFAULT P
  @option T "Take the charm" DO
    @giveitem charm 1
    @set &quest.found TO TRUE
    @increment &quest.favor BY 1
    @stamp shrine-found
    @result "You take the mossy charm. Its warmth lingers in your palm."
  @end
  @option P "Leave an offering and go" EXIT
@endmenu

@#RETURN
@display
The mossy charm grows warm at the edge of Town.
The old shrine's blessing is ready to be claimed.
@enddisplay
@menu DEFAULT W
  @option C "Claim the blessing" DO
    @takeitem charm 1
    @set &quest.blessed TO TRUE
    @increment &quest.favor BY 1
    @stamp charm-blessed
    @result "The charm crumbles into green light. You feel favored by the forest."
  @end
  @option W "Walk on" EXIT
@endmenu
```

What this script uses:

- `find-shrine` fires after an ordinary Forest victory while the character has not found the shrine, does not already carry `charm`, and can add a new stack without exceeding the mod budget of four stacks or the realm total of eight.
- The compiler derives the `scene`, `state.self`, and `items.self` grants from the package's scenes, state declarations, and items.
- `shrineChancePercent` is a number setting bounded from `0` through `100`. The default is `50` (50%), and fractional values such as `12.5` are accepted.
- `find-shrine` offers the `shrine` scene once per character per game day. `return-shrine` fires on returning from the Forest to Town when the character carries the charm, found the shrine, and is not yet blessed.
- `shrine` uses a `NEXT` transition to `rest`. The effect choice in `rest` gives the charm, sets boolean state, increments bounded integer state, awards a stamp, and displays a result. The end choices decline safely and are the default choices.
- `return` consumes the charm, sets `blessed`, increments `favor` to its maximum of `2`, awards a second stamp, and displays a result. Once `blessed` and `found` are true, neither hook is eligible for that character again.

### 3. Add the release to the allowlist

The allowlist is `lord-ts/data/mods.json`. It is not committed: copy `data/mods.example.json` to `data/mods.json` first. If the file already has other mods, add this object to its `mods` array instead of replacing unrelated entries.

```json
{
  "format": 1,
  "policy": {
    "maxAutomaticOffersPerDay": 2,
    "automaticOffers": true,
    "maxGoldGivenPerDay": 10000
  },
  "mods": [
    {
      "path": "runtime/mods/packages/example.wayside-shrine/1.0.0/example.wayside-shrine.ldy2",
      "settings": {"shrineChancePercent": 100}
    }
  ]
}
```

`path` points to the `.ldy2` file. Relative paths resolve from the game root (`lord-ts/`), and absolute paths are accepted. The identity and version come from the source's `@authid` and `@version` declarations; folder names do not need to match. Grants are not listed here; the compiler derives them from the package source.

The policy fields are optional; the values shown are the runtime defaults. The `shrineChancePercent` override makes the first test deterministic: `100` percent means every eligible chance roll passes. Remove the override, or set it from `0` through `100`, for normal play. A missing `mods.json` means an empty selection and default policy.

### 4. Validate before enabling

Run from `lord-ts/`:

```sh
npm run lordctl -- mods check --file runtime/mods/packages/example.wayside-shrine/1.0.0/example.wayside-shrine.ldy2
npm run lordctl -- mods check
npm run lordctl -- mods list
npm run lordctl -- mods explain forest.victory --mode ansi
npm run lordctl -- mods explain town.enter --mode rip
```

The inspection commands validate configured packages even when `LORD_MODS_ENABLED` is off, and they do not create runtime directories.

`mods check` should report `Validated 1 configured release(s).` `mods explain` lists each candidate offer hook with its resolved percentage chance, weight, prompt style, condition, and per-day limit.

### 5. Enable and play

The feature switch is `mods_enabled`, default `false` in `lord-ts/data/settings.json`. Enable it for the game process with the environment variable `LORD_MODS_ENABLED=true` (for example in `lord-ts/.env`).

Restart the game server after changing the allowlist, an adventure source, or the enable switch. New sessions use the selected registry. An invalid configured allowlist logs a warning and keeps mods disabled until fixed and restarted.

Then play with a fresh or reset character:

1. Enter the Forest with `F`, then look for a fight with `L`. Win an ordinary monster fight and pass its normal Continue prompt. When the chance roll passes, the shrine scene appears after the victory.
2. In `shrine`, press `R` to move to `rest` or `L` (or Enter) to decline. In `rest`, press `T` to take the charm and see the result, then press Enter at the Continue prompt. Press `P` or Enter to leave without changing state.
3. Return to Town from the Forest menu with `R`. With the charm and `found` in hand, the return scene appears. Press `C` to claim the blessing and press Enter to continue, or `W` or Enter to walk on and keep the charm for a later day.
4. After claiming the blessing, `blessed` is true, `favor` is `2`, the charm is consumed, both stamps are recorded, and the story no longer offers itself to that character. Declining the first scene, the rest scene, or the return scene still consumes that hook's daily reservation and the game's daily offer allowance, so that boundary can try again on a later game day.

The pack budgets are four non-token stacks per mod and eight non-token stacks across all selected mods for a character. Token stacks count toward neither limit. The charm occupies one normal stack until claimed. If the mod already has four non-token stacks or the realm total has reached eight, `CANCARRY(charm)` is false and `find-shrine` does not become eligible.

### 6. Iterate safely

- Update the `path` in `mods.json` if you move the `.ldy2` file. `@version` identifies the release and `@stateversion` governs saved progress.
- Edit the source, run `mods check`, and restart the server to test.
- Changing only scenes, labels, hooks, or effects can keep `@stateversion` at `1`.
- If you change persisted state fields, items, or stamps incompatibly, increment `@stateversion`. The current runtime has no migration engine: saved package progress whose saved state version does not match the manifest is ignored, and such a character cannot start or commit that package's offers until its progress is reset or a compatible package is restored.

## Package layout, loading, and allowlist

### Files and loading rules

`mods.json` entries point directly to `.ldy2` files. The conventional package locations are:

```text
mods/<id>/<version>/<id>.ldy2                     # bundled convention
<runtimeDir>/mods/packages/<id>/<version>/<id>.ldy2 # local convention
data/mods.json                                    # local allowlist (gitignored)
data/mods.example.json                            # committed example allowlist
```

Loading rules:

- Each `mods.json` entry requires a `path` to a `.ldy2` file. Relative paths resolve from the game root (`lord-ts/`); absolute paths are used as-is.
- The path must be a regular file (symbolic links are rejected) and the source must start with `@verreq 500` and `@#INSTALL`. See the [Lady 2.0 language summary](#lady-20-language-summary).
- `@authid` and `@version` come from the source; folder names do not need to match them.
- A source or allowlist maxes out at 256 KiB.
- Assets resolve relative to the `.ldy2` file's directory and cannot escape it or follow symlinks.
- Duplicate paths, or two selected files with the same `@authid`, are rejected.
- Allowlists reject unknown properties. Optional properties may be omitted; required properties must be present.
- Only selected entries load. Installing a package folder does not auto-enable it.

### Allowlist reference

`mods.json`:

```json
{
  "format": 1,
  "policy": {
    "maxAutomaticOffersPerDay": 2,
    "automaticOffers": true,
    "maxGoldGivenPerDay": 10000
  },
  "mods": []
}
```

Top-level fields:

| Field | Required | Constraints | Meaning |
| --- | --- | --- | --- |
| `format` | Yes | Must be `1` | Allowlist format version. |
| `policy` | No | Object with only the three fields below | Installation-wide automatic offer and gold settings. Omitted values use the defaults shown above. |
| `mods` | Yes | Array of `0` through `64` release selections | Complete set of selected releases for this game. |

`policy` fields:

| Field | Type and bounds | Default | Meaning |
| --- | --- | --- | --- |
| `maxAutomaticOffersPerDay` | Integer `0` through `100` | `2` | Maximum automatic hook offers selected per character per persisted game day across all selected mods. `0` disables automatic offers. |
| `automaticOffers` | Boolean | `true` | Switch for automatic offer selection on hook events. When `false`, no automatic offer is ever selected, but observe bindings still apply. Unknown keys, including the old `maxAutomaticOffersPerHookEvent` name, are rejected. |
| `maxGoldGivenPerDay` | Integer `0` through `1000000` | `10000` | Maximum gold given to a character by mod effects per persisted game day across all selected mods. Taking gold does not restore this budget. `0` rejects any selected mod that contains a giving gold effect at registry load, naming the mod and the binding. |

Each `mods` entry:

| Field | Required | Constraints | Meaning |
| --- | --- | --- | --- |
| `path` | Yes | 1 through 4096 characters, no control characters | Relative path from the game root (`lord-ts/`) or absolute path to a `.ldy2` file. |
| `settings` | No | Up to `128` keys; values are booleans or numbers | Overrides declared settings. A value must match the declared field type and bounds: booleans for boolean fields, integers for integer fields, and finite numbers for number fields. Unknown keys and values outside the declared type or bounds are rejected. Omitted settings use manifest defaults. |

If `mods.json` does not exist, the runtime uses `{ "format": 1, "mods": [] }` and default policy. Malformed allowlist JSON, an invalid policy value, a duplicate path, duplicate `@authid` selections, or a failed selected file rejects the mod registry and logs a warning.

### Grants

The compiler derives the capabilities a package uses and stores the stable ordered list in the compiled manifest's `grants` field. There is no separate grant list in the allowlist and no grant directive in the source.

| Grant | Derived when the package uses... | Runtime meaning |
| --- | --- | --- |
| `scene` | Any scene exists, or an offer hook or menu command references a scene | Narrative scenes and their choice prompts. |
| `menu` | Any menu command declaration | Menu command descriptors. |
| `state.self` | Any state field or stamp is declared, or any state or stamp condition or effect is used | This mod's per-character state and stamps for the current character only. |
| `combat` | Enemy definitions or a `@battle` choice | Confirmed fights using Forest combat and death rules. |
| `items.self` | Any item is declared, or any item condition, `CANCARRY`, stats item row, or give/take effect is used | This mod's per-character items for the current character only. |
| `world` | Any world counter or news line is declared, or any claim or beacon effect, `&world`, `&claimed` or `&beacon` condition, or `{holder:<stamp>}` token is used | This mod's realm-wide counters, first claims, and beacons, shared by all players and reset with the round. |

A package with no state, items, stamps, hooks, commands, scenes, stats, world counters, news, or beacons derives no grants. Each mod has its own local item, scene, state, world counter, claim, and beacon namespace; mods cannot read or modify another mod's state, items, stamps, counters, claims, or beacons.

## Lady 2.0 language summary

This section and the sections that follow are the complete syntax reference. The compiled definition keeps these limits:

| Area | Limits and rules |
| --- | --- |
| Identity | `@authid` is a lowercase dot-separated package ID up to 96 characters. `@version` is exact `MAJOR.MINOR.PATCH`. `@stateversion` is an integer from `1` through `2147483647`. `@eventname` is 1 through 200 characters with no control characters or backtick. |
| Settings and state | Up to `128` each. IDs match `^[a-z][a-zA-Z0-9_-]*$` for settings and `^[a-z][a-z0-9_-]*$` for state. Boolean fields use `TRUE` or `FALSE`; integer fields require bounds. Settings also accept number fields. |
| Items | Up to `128`, IDs match `^[a-z][a-z0-9_-]*$`. Stacks are `1` through `3`. Append `TOKEN` to make an item that never counts against pack capacity; it is still limited by its own stack maximum. Every item must be consumed by a `@takeitem` somewhere or declare `KEEPSAKE "reason"` (a token may also be a keepsake). Pack capacity is four non-token stacks per mod and eight non-token stacks across the realm. |
| Stamps | Up to `128` unique IDs. Stamps are permanent and cannot be removed. |
| World counters | Up to `32` declarations of `@world <id> MIN n MAX n`. Bounds are 32-bit integers; the default value is `MIN`. Counters are shared by all players and reset with the round. |
| First claims | `@claim <stamp>` records the first claimant of the round for a declared stamp. `&claimed.<stamp>` reads the claim and `{holder:<stamp>}` renders the claimant name. |
| News | Up to `64` lines of `@news "text" [WHEN expr]` per mod. Text is `1` through `200` characters before substitution and may use only `{day}` and `{holder:<stamp>}`. Conditions may use only `&world.*`, `&claimed.*`, `&day` and `&config.*`. |
| Stats | Up to `64` entries. Each is `@stats ITEM id` or `@stats "text"`, optionally guarded with `WHEN`. |
| Achievements | Up to `64`. Each has a unique ID, name, optional description, score from `1` through `1000`, and a required `WHEN` condition. |
| Enemies | Up to `32`, each with name, weapon, HP, strength, and death text. Names and weapons are at most 32 characters. HP and strength are fixed integers from `1` through `32000` or player-relative expressions evaluated at fight time. |
| Scenes | Up to `128`, at most `12` display lines (a heading divider counts as one) and `8` choices per scene. Display text is limited to 200 characters per line; substitutions render at most 260 characters. Optional `@sound` selects one cue from `coin`, `confirm`, `heal`, `hit`, `miss`, `victory`, `defeat`. See [Scenes and choices](#scenes-and-choices). |
| Hooks and commands | Up to `64` each, up to `256` hooks across selected mods. Hook and command IDs share one unique namespace within a package. |
| Paths | Forward `NEXT` links cannot form cycles. The longest scene path is `8` nodes. Every scene needs an unconditional `EXIT` default. |
| Artwork | WebP illustrations use `@art "art/file.webp" ALT "text"`. ANSI and RIP use `@ansi` and `@rip`; `@rip` also accepts `PANEL tall`. Files stay under `art/` in the release directory with lowercase names. See [artwork rules](#artwork). |

### Conditions

Conditions combine with `NOT`, `AND`, `OR`, and parentheses. They can test:

- Mod state: `&quest.field = value`, `&quest.field <> value`, and integer ranges `&quest.field >= n`, `&quest.field <= n`, `&quest.field > n`, and `&quest.field < n`. Range comparisons on boolean state are compile errors.
- Settings: `&config.setting` with the same operators as integer state, or `= TRUE` and `= FALSE` for boolean settings. The setting must be declared; the allowlist's resolved value is used.
- Permanent stamps: `&stamp.id` or `NOT &stamp.id`.
- Shared world counters: `&world.id = n`, `&world.id <> n`, and integer ranges `&world.id >= n`, `&world.id <= n`, `&world.id > n`, and `&world.id < n`. A missing counter row reads as the declared minimum.
- First claims: `&claimed.stamp` is true when any player has claimed the stamp this round.
- Beacons: `&beacon` is true when the current character has an outstanding beacon for this mod, created within the last three game days. Outside a beacon check it is false; it is not allowed in shared news conditions.
- Carried items: `&item.id >= 1`, `&item.id < 1`, and `CANCARRY(id)`. `CANCARRY` is true when the item's own stack is below its maximum and, for a new non-token stack, the mod and realm budgets allow another stack. For a token item it is true whenever its own stack is not full, regardless of the pack.
- Player stats: `&player.level >= 3`, `&player.level <= 8`, `&player.exp <= 5000`, and similar comparisons for level, experience, HP, maximum HP, strength, defense, charisma, gold, bank, gems, kids, dragon kills, Forest fights, PvP fights, PvP score, the three skill counters, and the daily class-level uses `&player.levelw`, `&player.levelm`, and `&player.levelt`.
- Player class: `&player.class = "death-knight"`, `"mystical"`, or `"thief"`.
- Player facts: `&player.sex = "M"` or `"F"`, and boolean tests `&player.horse = TRUE`, `&player.amulet = TRUE`, and `&player.fairy = TRUE` (`FALSE` is also accepted).
- Marriage: `&player.married = TRUE` or `FALSE`. This covers both player and NPC marriages.
- Game day: `&day >= n`, `&day <= n`, and `&day = n`. The value is the persisted world day (`state.days`), not wall-clock time.

An absent `WHEN` means always eligible. Achievement conditions are required.

### Effects and commits

Each `DO` choice contains one to sixteen effects, a final `@result`, and `@end`:

| Effect | Behavior |
| --- | --- |
| `@giveitem id qty` | Adds up to the declared stack limit. Requires `items.self`. |
| `@takeitem id qty` | Removes carried items. Requires `items.self`. |
| `@set &quest.field TO value` | Assigns a declared state field. Requires `state.self`. |
| `@increment &quest.field BY n` | Adds a signed integer while keeping the result within the field bounds. Requires `state.self`. |
| `@stamp id` | Awards a unique stamp listed in `@stamps`. Requires `state.self`. |
| `@givegold n` | Adds player gold. `n` is an integer from `1` through `100000`. |
| `@takegold n` | Removes player gold. `n` is an integer from `1` through `100000`. |
| `@letter "Subject" "Body"` | Delivers a letter to the player's existing mailbox after a successful commit. Subject is `1` through `80` characters; body is `1` through `600` characters. Both accept substitution tokens but reject backticks and control characters. |
| `@addworld id BY n` | Adds a signed integer to a declared world counter. The result must stay within the declared `MIN` and `MAX` or the whole batch fails with no partial write. Requires `world`. |
| `@claim stamp` | Records the first claimant of the round for a declared stamp (mod id, stamp, sanitized display name, game day) and adds the local stamp to the player. When already claimed, the effect does nothing and the batch still succeeds. |
| `@beacon "note"` | Leaves one outstanding beacon for this mod from the current character. The note is `1` through `200` characters, rejects backticks and control characters, and accepts substitution tokens rendered with the sender's context when the beacon is created. The stored note is a literal value: `{note}` never rescans it for tokens or treats it as markup. A new beacon from the same sender replaces any earlier beacon for the same mod. Beacons expire after three game days and reset with the round. Requires `world`. |

The compiler verifies item existence, declarations, grants, field types, value bounds, stamp declarations, world counter declarations and bounds, beacon note lengths, plain text and tokens, news conditions and tokens, gold ranges from `1` through `100000`, letter lengths, letter plain text and substitution tokens, and that give/take quantities do not exceed item stack limits.

### Shared world counters, first claims, beacons and news

`@world <id> MIN n MAX n` declares a realm-wide integer counter shared by every player and keyed by the mod id. A missing row reads as the declared minimum. `@addworld <id> BY n` changes it inside the same immediate SQLite transaction that saves the player's mod row, so two sessions contributing at once both count and any failed effect batch writes nothing. Up to `32` counters are allowed per mod.

`@claim <stamp>` records the first claimant of the round in `mod_claims` with the mod id, stamp, sanitized display name and game day, then adds the local stamp. Later claims are no-ops and their batch still succeeds. `&claimed.<stamp>` tests whether the stamp has a claimant, and `{holder:<stamp>}` renders the claimant name or an empty string.

`@news "text" [WHEN expr]` declares up to `64` shared daily news lines per mod, with text up to `200` characters before substitution. News conditions may use only `&world.*`, `&claimed.*`, `&day` and `&config.*`; player-specific references (`&quest`, `&stamp`, `&item`, `&player`, `CANCARRY`) are compile errors. News text may use only `{day}` and `{holder:<stamp>}`; `{name}` and the pronoun tokens are compile errors because every player reads the same line. Matching lines are appended after the stock entries when today's daily news is displayed at login, in Town and in the taverns. They are rendered at display time and never written to the game log. Paging is unchanged when no line matches, and no mod database read occurs when no selected mod declares news. With mods off the daily news is unchanged.

`@beacon "note"` leaves one outstanding note per mod per sender. A beacon stores the mod id, sender character slot, sender account name, sender sanitized display name, the note text rendered with the sender's context at creation, and the creation game day. Beacon notes and letter subjects and bodies must be plain text: backticks and control characters are compile errors with a source location. A second beacon from the same player for the same mod replaces the first. A beacon is outstanding for eligibility while it is at most three game days old; older rows are ignored and may be pruned lazily. `&beacon` tests whether the current character has an outstanding beacon for the mod, so a stats line can report a waiting parcel. Receive scenes can read `{sender}` (the sender's sanitized display name) and `{note}` (the stored note text); outside receive scenes both tokens render as empty strings. Beacon notes accept the normal substitution tokens and are rendered with the sender's context when created. The stored note is a literal value: rendering `{note}` never rescans it for substitution tokens and never treats it as LORD markup, so a note created from escaped braces reaches the receiver as literal brace text.

A receive target, `@target <hook> <id> RECEIVE <scene> [LIMIT n] [WEIGHT n] [FROM p | TO p] [WHEN expr]`, competes for automatic offers exactly like an `offer` binding by weight and offers the named scene only while the mod has an outstanding beacon from a different player, meaning both a different account name and a different character slot. It accepts no `CHANCE` clause and is rejected on observe-only hooks. Eligibility considers beacons at most three game days old, oldest first. Declining or exiting the scene leaves the beacon outstanding for someone else. When the receiver commits a `DO` or `ASK` choice, the beacon is consumed in the same SQLite transaction as the commit and the effects go to the receiver only; if the beacon is already gone at commit time the whole commit fails with the normal commit failure text and nothing is written.

`mod_world`, `mod_claims`, and `mod_beacons` live in the runtime SQLite database next to `mod_actors`. `mod_beacons` has columns `mod_id`, `sender_slot`, `sender_account`, `sender_name`, `note`, and `day`, keyed by `(mod_id, sender_slot)`. Round reset clears all three shared tables together with per-character mod rows. Retiring a single character clears only that character's `mod_actors` row and leaves realm-wide counters, claims, and beacons intact.

At play time, choosing an effects choice validates everything atomically inside one SQLite transaction: the pending offer must still be valid, the package state version must still match, every effect must succeed, and the final pack must stay within four non-token stacks for the mod and eight non-token stacks across the realm. Token stacks count toward neither number. If any check fails, no state, item, stamp, gold, or letter from that choice is saved. Instead the scene prints `The opportunity has passed.` and shows the Continue prompt.

Gold effects use the live in-memory player gold as their base, because the live object can hold gold that the saved row does not have yet. The host computes one new value from that live gold plus the net delta of all gold effects in the batch. A taking batch fails when the live gold is less than the total taken, or when the final value would fall below zero. A giving batch fails when the day's total given for the character would exceed `maxGoldGivenPerDay`, or when the final value would exceed `2000000000`. On success, the players row `$.gold` and the mod row are written together in the same immediate transaction; the live in-memory player gold is updated only after that commit, so a later stock save writes the same number. One economy event (`gold_gained` or `gold_lost`) is emitted after a commit that changed gold, with the net amount and `{ "source": "mod" }` details. Observe bindings use the same gold rules.

Letters are delivered after a successful commit through the existing mail system, from the game's system sender, using the player's normal mailbox and next normal mail check. Delivery writes the mailbox without prompting. Substitution tokens are expanded at delivery time with the player's name, sex, game day, and declared claim holders (`{holder:<stamp>}`); a letter sent by a receive scene also gets the beacon's sender (`{sender}`) and stored note (`{note}`). Rendered values are capped at the authored subject and body limits. A server crash between the commit and delivery can lose the letter; delivery itself is not part of the transaction.

Observe bindings use the same effect directives and validation. They apply all effects to a fresh draft; if any effect fails, including increment bounds, pack budgets, insufficient gold, or the daily gold budget, the whole binding is skipped with no partial write.

### Text substitutions and random lines

Authored text may include these tokens:

| Token | Renders as |
| --- | --- |
| `{name}` | The player's display name, trimmed, stripped of backticks, braces and control characters, and capped at `30` characters. |
| `{he}`, `{him}`, `{his}` | `he`, `him`, or `his` for male characters; `she`, `her`, or `her` for female characters. |
| `{He}`, `{Him}`, `{His}` | Capitalized forms of the pronouns. |
| `{day}` | The persisted game day number. |
| `{holder:<stamp>}` | The sanitized display name of the first claimant of the declared stamp this round, or an empty string when unclaimed. |
| `{sender}` | In a receive scene, the beacon sender's sanitized display name. Renders as an empty string outside a receive scene. |
| `{note}` | In a receive scene, the stored beacon note text. Renders as an empty string outside a receive scene. |

Tokens may appear in the package title, scene headings, scene body lines, choice labels, result text, stats text lines, item names, achievement names and descriptions, command labels, enemy text, artwork alt text, letter subjects and bodies, beacon notes, and news lines. Beacon notes are rendered with the sender's context when the beacon is created. News lines are the exception for player tokens: they may use only `{day}` and `{holder:<stamp>}` because every player reads the same line. The compiler validates every brace token: an unknown token such as `{nome}`, an undeclared holder stamp, or an unclosed `{` is a compile error with a source location. Write `{{` for a literal `{`. Substitution happens at render time after the display name, sender, holder, and beacon note values are sanitized for LORD markup and control characters, so a substituted value never introduces LORD color codes, ANSI escapes, or new tokens. A stored beacon note is a literal value: tokens in a beacon note are rendered once at creation, and when `{note}` renders on receive the value is never rescanned for tokens and never treated as markup, so a note containing `{{name}}` at creation arrives as literal brace text. Authored lines keep the `200` character limit. If replacement would push a rendered line past `260` characters, substituted values are truncated before authored text. Letters use their own rendered limits: `80` characters for the subject and `600` for the body.

A scene body line may choose one of two to eight quoted variants when displayed:

```ldy
@any "He says {his} path is clear." | "The elder nods toward {name}." | "A pelt is laid at {name}'s feet."
```

`@any` is accepted wherever `@writeln` and `@divider` are accepted. Each variant follows `@writeln` color rules and is limited to `200` characters. The host draws one variant with the mod RNG for each scene display; a later redraw may draw again.

### Scenes and choices

The compiled scene model accepts a bold gold heading, up to `12` display lines (a heading divider counts as one), up to `8` choices, a safe default, optional per-mode artwork, and an optional `@sound` cue. Choice forms:

| Form | Lady 2.0 | Behavior |
| --- | --- | --- |
| End | `EXIT` | Ends the scene quietly. No result text, no Continue prompt, no state change, and no commit. |
| Back | `BACK` | Pops one room or exits if already at the entrance. |
| Next | `NEXT scene` | Moves directly to another scene without a result or Continue prompt. The target must exist. |
| Effects and result | `DO ... @result "text" @end` | Applies all effects atomically and saves the character's package, then prints `result` and a Continue prompt. If the commit fails, prints `The opportunity has passed.` instead. |
| Question and effects | `ASK "question" [NUMBER] [MATCH "answer" ...] [STORE &quest.field] DO ... @result "text" [@fail "text"] @end` | Lists like a choice and asks for an answer before committing the effects atomically. See [Questions](#questions). |
| Boss effects | `DO` with `@battle enemy` | Requires victory before committing the effects. See [Add a boss](#3-add-a-boss). |

Choice constraints and graph rules:

- End, back, and next choices cannot also apply effects.
- A `NEXT` target must name a scene in the same package. The scene graph must be acyclic.
- The longest path from any scene, counting the starting scene as one node, is limited to `8` nodes. For example, a scene may transition through at most seven `NEXT` choices before reaching a terminal choice.
- Every scene is validated, even an unreferenced one. Unknown next targets, cycles, paths over eight nodes, duplicate choice keys, and a `default` that is not an unconditional `EXIT` choice are compile errors.
- An `ASK` choice cannot be the menu default and cannot contain `@battle`. `@fail` is allowed only in an `ASK` choice, after `@result`.

### Questions

An `ASK` choice asks the player for an answer before applying its effects:

```ldy
@option C "Claim the reward" ASK "What beast did you hunt, {name}?" MATCH "wolf" "wolves" DO
  @stamp done
  @result "{name} receives {his} reward from the village elder."
  @fail "The elder shakes his head. That is not what fell in the forest."
@end
```

Grammar:

```text
@option <key> "label" ASK "<question>" [NUMBER] [MATCH "<answer>" ...] [STORE &quest.<integer field>] DO [WHEN <expr>]
  <one to sixteen effect lines, the same directives DO blocks accept>
  @result "text"
  [@fail "text"]
@end
```

- Text mode (no `NUMBER`): the player answers with a line of text. One to eight `MATCH` strings are required. After trimming and ignoring case, the answer must equal one of them. `STORE` is not allowed.
- Number mode (`NUMBER`): the player answers with a whole number. `MATCH` strings must be integers and match by value. `STORE &quest.<field>` writes the answer into a declared integer state field; an answer outside that field's declared minimum or maximum counts as a wrong answer. `NUMBER` requires at least one of `MATCH` or `STORE`, and both may be combined (the answer must match `MATCH` and fit the field bounds).
- `@fail "text"` is optional, only allowed inside `ASK`, and defaults to `That is not the answer.`
- Substitution tokens apply to the question, the result, and the fail text.
- `ASK` options are listed like ordinary choices and are hidden when their `WHEN` is false. The option cannot be the menu default, and `@battle` is not allowed in it.

Runtime behavior:

- Selecting an `ASK` choice rechecks `WHEN`, then prints the substituted question and reads the answer. The prompt is emitted with id `mod_question`, no button options, and input mode `line` or `number`. ANSI prints the question first; RIP shows the stock `W1` text window before the question; Modern emits the same prompt before reading input. If `WHEN` is false when selected, the scene redraws with the option hidden and nothing is applied.
- An empty answer cancels: the same scene is redrawn with no effects, no result, and no fail text.
- A wrong answer prints the substituted fail text, waits for Continue with the existing `mod_result` flow, then redraws the same scene. No effects are applied and the reservation is kept.
- A right answer applies the stored field (if any) as a `set` before the other effects in the same atomic commit as a `DO` choice, prints the substituted result and Continue, then follows the same exit, back, or destination behavior as a `DO` choice. If the commit fails, it prints `The opportunity has passed.` and Continue as a `DO` choice does.
- When mods are disabled, nothing changes.

When an `EXIT` choice is selected, the scene closes immediately. When an effects choice is selected, the result appears followed by a modal Continue prompt whose key is carriage return (`\r`); other keys do not dismiss it unless the client sends Continue. `mod_choice` is emitted for the choice list with options containing only `key` and `label`; `mod_result` is emitted for the Continue prompt.

Structured prompt-view clients receive a `mod_scene` view on every scene prompt, with or without artwork. The view data carries `phase` (`mod_choice` or `mod_result`), the substituted mod `title`, optional substituted `heading`, optional `artwork` (`id` and `alt`), `lines`, optional `choices`, optional `defaultKey`, and optional `sound`. Each line is a substituted plain string, a `{ spans }` object using the scene color names and optional `bold`, or `{ divider: true }`; a heading contributes one divider line, and an `@any` line contributes the variant chosen for that display. `choices` appears only in `mod_choice` and lists the choices visible to the player with substituted labels. `defaultKey` appears only in `mod_choice`. In `mod_result`, `lines` holds the single result line and `choices` is absent. Text is capped at `260` characters after substitution. ANSI, RIP and Telnet output stays unchanged, and the Modern UI keeps its Show game text fallback.

A scene may declare `@sound coin` next to its other scene directives. The allowed names are `coin`, `confirm`, `heal`, `hit`, `miss`, `victory` and `defeat`. Structured clients receive the cue in the `mod_scene` view; terminal output does not play audio.

### Artwork

Store assets under `art/` beside the release entry file. Use lowercase filenames with letters, digits, hyphens or underscores. A scene can reuse any file from the same release.

| Mode | Directive | Authoring rules |
| --- | --- | --- |
| Structured clients | `@art "art/file.webp" ALT "text"` | WebP and descriptive alt text. Up to 1 MiB each, 4 MiB per release, and 16 MiB per installation. Images are public assets. Clients that support scene artwork can offer a way to hide the illustration while keeping the game text available. |
| ANSI | `@ansi "art/file.ans"` | Static ASCII header, up to 78 columns and 24 rows. It accepts SGR codes for reset, bold, normal intensity, and standard or bright foreground colors. LORD translates these into its own palette. The run shows the art only when the terminal has at least the art's row count plus `8` spare rows and the art's width plus `2` spare columns; short or narrow terminals fall back to text. |
| RIP | `@rip "art/file.rip"` | ASCII drawing commands in the top 640 x 104 pixels. Use `!|` lines with `c` for colors, `S01` for solid fill, `L`, `R`, `B` and `C` for primitives, or `@` for short ASCII captions. Coordinates use two base-36 digits. Up to 128 lines with 120 characters per line. LORD adds the text window and clickable buttons for the active choices. |
| RIP tall | `@rip "art/file.rip" PANEL tall` | Same drawing commands with a 640 x 196 pixel artwork area (fourteen 14-pixel text rows). The default panel output is unchanged when `PANEL tall` is omitted. Drawing bounds are validated against the declared panel height. |

RIP panel pixel budget on the 640 x 350 screen (25 rows of 14 pixels):

- Default panel: artwork occupies y `0` through `103`, the frame covers y `105` through `307`, the text window is 74 columns by 24 rows at 8 x 8 pixels, and the buttons sit below the frame.
- Tall panel: artwork occupies rows `0` through `13` (y `0` through `195`); clickable buttons sit below the artwork in rows `14` and `15` (drawn y `196` through `221`); the frame covers y `222` through `349`; the text window uses rows `16` through `24` (y `224` through `349`, 9 rows of 14 pixels, 74 columns wide). All content stays inside the 25 text rows of the screen.

Each terminal artwork file can be up to 16 KiB. Packaged RIP artwork is always used when present; without it, scenes fall back to the stock RIP panel. A missing or invalid asset produces an artwork warning in `mods check`. The mod can still play through the text layout or stock RIP panel.

## Hooks

Hooks are declared in three forms. Offer bindings use `@target <BOUNDARY> <id> OFFER <scene>` plus optional `CHANCE`, `LIMIT`, `WEIGHT`, `FROM` or `TO`, and `WHEN` clauses in that order. Receive bindings use `@target <BOUNDARY> <id> RECEIVE <scene>` plus optional `LIMIT`, `WEIGHT`, `FROM` or `TO`, and `WHEN` clauses in that order; they accept no `CHANCE`. Observe bindings use `@target <BOUNDARY> <id> DO [LIMIT n] [FROM p | TO p] [WHEN expr]`, followed by one to sixteen effect lines (`@stamp`, `@giveitem`, `@takeitem`, `@set &quest.field TO value`, `@increment &quest.field BY n`, `@givegold n`, `@takegold n`, `@letter "Subject" "Body"`, `@addworld id BY n`, `@claim stamp`, or `@beacon "note"`) and `@end`. Hooks and commands share one ID namespace inside a package, so their IDs must be unique across both. Across all selected mods, at most `256` hooks are allowed.

| Field | Required | Constraints | Meaning |
| --- | --- | --- | --- |
| ID | Yes | `localId` | Unique binding ID within the package (shared namespace with commands). Bindings are keyed as `<mod id>/<hook id>`. |
| Boundary | Yes | One of the hooks in the table below | Automatic trigger boundary. |
| `WHEN` | No | One condition | Package eligibility filter for the current character. Absent means no package filter. |
| `CHANCE` | No | Offer bindings only. Number `0` through `100`, or `&config.<setting>` | Percentage chance of passing the hook's roll. Omitted means `100` (always passes). Fractions are accepted, down to `0.0001%` roll resolution. A setting reference must name a declared `INTEGER` or `NUMBER` setting bounded from `0` through `100`. The resolved allowlist value is used. Each eligible candidate rolls independently: `threshold = Math.round(percent * 10000)` and the roll passes when `draw(1000000) < threshold`. `0` never passes and `100` always passes. |
| `LIMIT` | No | Integer `1` through `100` | Maximum offers selected for an offer or receive binding, or successful applications for an observe binding, per character per persisted game day. Omitted means no per-binding daily limit; the policy's `maxAutomaticOffersPerDay` still applies to offers only. |
| `WEIGHT` | No | Offer and receive bindings only. Integer `1` through `1000` | Relative weight during selection among candidates that passed conditions and chance. Defaults to `1`. |
| `FROM` / `TO` | No | One place: `login`, `town`, `forest`, `inn`, `darkcloak`, `bank`, `healers`, `training`, `weapons`, `armour`, `other`, or `slaughter` | Place filter. `FROM` is accepted only on enter hooks and names where the player came from; `TO` is accepted only on leave hooks and names where the player is headed. A binding without a filter matches every arrival. `FROM` on a hook that is not an enter boundary, `TO` on a hook that is not a leave boundary, both clauses together, or an unknown place is a validation error. |
| `OFFER` | Offer bindings only | Scene ID in this package | Offers the named scene. |
| `RECEIVE` | Receive bindings only | Scene ID in this package | Offers the named scene while this mod has an outstanding beacon from a different account name and character slot, at most three game days old. Competes by weight with offers and consumes the beacon on a committed effect choice. Rejected on observe-only hooks and accepts no `CHANCE`. |
| `DO ... @end` | Observe bindings only | One to sixteen effect lines using the same effects as choice `DO` blocks | Applies effects silently when the hook event occurs. `@battle`, `@result`, and an empty block are compile errors. |

Offer and receive bindings use the derived `scene` grant, and their scene must exist. Observe bindings use the derived grants from their effects (`state.self`, `items.self`, or `world` for beacons) and do not reference a scene; gold and letter effects derive no additional grant. Every hook counts toward a package's `64` hook maximum and the `256` hook maximum across selected mods.

Observe bindings run before offers at the same hook event inside one SQLite transaction, in stable `<mod id>/<binding id>` order. Each binding evaluates `WHEN` against progress as updated by earlier bindings in that event, applies every effect to a fresh draft, and commits only when all effects fit their bounds, the pack budgets, and the gold rules. A failed binding writes nothing, including gold and undelivered letters. `LIMIT` counts only successful applications per character per day. Observe bindings never prompt, never increment the offer count, and never consume the daily offer quota. They can target any catalogue hook, including observe-only hooks.

The catalogue below is the full hook list. Offer bindings are rejected on hooks marked `No` in the Can prompt column; observe bindings still run on them.

| Hook | Fires when | Can prompt |
| --- | --- | --- |
| `town.enter` | The Town menu becomes playable after arriving from a child location (Forest, Inn, Bank, Healers, Training, Weapons, Armour, Other Places, online battle) or logging in. Accepts `FROM`. | Yes |
| `town.leave` | The player chooses a Town menu key that leaves Town (Forest, Inn, Bank, Healers, Training, Weapons, Armour, Other Places, online battle). Accepts `TO`. | Yes |
| `forest.enter` | The Forest menu becomes playable after arriving from Town or returning from the Healers' Hut or the DarkCloak Tavern. Accepts `FROM`. | Yes |
| `forest.leave` | The player chooses Return, Quit, or Enter to go back to Town. Accepts `TO`. | Yes |
| `forest.victory` | After an ordinary Forest monster fight won by the player, before the Forest menu resumes. | Yes |
| `forest.fled` | After an ordinary Forest fight ends with the player alive and the monster still standing. | Yes |
| `forest.event` | After any weird Forest event finished and the player is alive. | Yes |
| `inn.enter` | The Red Dragon Inn menu becomes playable, including waking there. Accepts `FROM` (`login` when waking at the inn). | Yes |
| `inn.leave` | The player chooses Return or Quit at the inn menu (not room rental, which ends the visit). Accepts `TO`. | Yes |
| `inn.bartender` | After talking to the Red Dragon Inn bartender returns to the inn menu. | Yes |
| `inn.bard` | After Hear Seth Able returns to the inn menu. | Yes |
| `inn.converse` | After the Red Dragon Inn bar conversation returns to the inn menu. | Yes |
| `inn.violet` | After the Flirt option returns to the inn menu. | Yes |
| `darkcloak.enter` | The DarkCloak Tavern menu becomes playable after arriving from the Forest. Accepts `FROM`. | Yes |
| `darkcloak.leave` | The player chooses Return at the tavern menu. Accepts `TO`. | Yes |
| `darkcloak.bartender` | After the DarkCloak Tavern bar conversation returns to the tavern menu. | Yes |
| `darkcloak.chance` | After talking to Chance returns to the tavern menu. | Yes |
| `darkcloak.oldman` | After visiting the old man returns to the tavern menu. | Yes |
| `darkcloak.gamble` | After a gamble game is actually played (a positive wager and a finished game) and control returns to the tavern menu. | Yes |
| `bank.enter` | The Ye Olde Bank menu becomes playable after arriving from Town. Accepts `FROM`. | Yes |
| `bank.leave` | The player leaves the bank loop (Return, Quit or Enter). Accepts `TO`. | Yes |
| `bank.deposit` | After a deposit commits and control returns to the bank menu. | Yes |
| `bank.withdraw` | After a withdrawal commits and control returns to the bank menu. | Yes |
| `bank.transfer` | After a transfer commits and control returns to the bank menu. | Yes |
| `healers.enter` | The Healers' Hut is entered from Town or the Forest, including the full-health message. Accepts `FROM`. | Yes |
| `healers.leave` | The player leaves the Healers' Hut. Accepts `TO`. | Yes |
| `healers.healed` | After paid healing (Heal All or Heal Some) heals hit points and charges gold. | Yes |
| `training.enter` | Turgon's Warrior Training is entered from Town. Accepts `FROM`. | Yes |
| `training.leave` | The player leaves Turgon's Warrior Training (Return, Enter or the level 12+ screen). Accepts `TO`. | Yes |
| `training.turgon` | After an Attack Master session returns to the Turgon's menu (not after a refused repeat). | Yes |
| `training.promoted` | After a training session raised the player's level, offered before `training.turgon`. | Yes |
| `weapons.enter` | King Arthur's Weapons is entered from Town. Accepts `FROM`. | Yes |
| `weapons.leave` | The player leaves King Arthur's Weapons (Return, Quit or Enter). Accepts `TO`. | Yes |
| `weapons.purchase` | After a committed weapon purchase returns to the shop menu. | Yes |
| `weapons.sell` | After a committed weapon sale returns to the shop menu. | Yes |
| `armour.enter` | Abdul's Armour is entered from Town. Accepts `FROM`. | Yes |
| `armour.leave` | The player leaves Abdul's Armour (Return, Quit or Enter). Accepts `TO`. | Yes |
| `armour.purchase` | After a committed armour purchase returns to the shop menu. | Yes |
| `armour.sell` | After a committed armour sale returns to the shop menu. | Yes |
| `player.login` | The first playable Town prompt of a session, after login. | Yes |
| `player.married` | After a Violet or Seth Able marriage completes and control returns to a safe menu. Player-to-player marriages do not fire it. | Yes |
| `character.died` | Any character death. | No |
| `dragon.slain` | The Red Dragon is killed, after the victory reset, dragon kill count, and round winner state are recorded. | No |
| `mail.received` | A new letter is noticed. | No |
| `pvp.victory` | Winning an online battle. | No |
| `pvp.defeat` | Losing an online battle. | No |

Boundary notes:

- Enter and leave hooks fire only when the player is alive. With mods disabled nothing fires at all: no prompts, saves, random draws, or table reads.
- Observe-only hooks never prompt. Offer bindings on them are rejected by validation. `character.died` and `pvp.defeat` observe bindings can record state while the character is dead, and `dragon.slain` can record state after the round has been won.
- `player.married` fires for the Violet and Seth Able NPC marriages only. Player-to-player proposals are accepted and confirmed inside mail handling without a single safe completion point at a menu prompt, so those marriages do not fire the hook; `&player.married` still reports their state.
- Normal play calls mod hooks at these boundaries. The god console's `event forest look` path runs the Forest encounter directly and reaches only the hooks inside the encounter (`forest.victory`, `forest.fled`, `forest.event`). In a local CLI god session, use `event list mod`, `event mod <hook>`, or `event mod <mod-id>/<hook-id>` as described under [Testing mod offers with god mode](#testing-mod-offers-with-god-mode).

## Commands

Commands are optional menu entries contributed by mods. Eligible commands appear in ANSI/Telnet menus and structured prompt clients and dispatch the named scene when selected.

Declare one with `@target <MENU> <id> <KEY> "Label"` followed by either `SCENE <scene>` or `DESTINATION <scene>`, then `MODES <modes> [AT <x> <y> <w> <h>] [WHEN <condition>]`. `DESTINATION` replaces the `SCENE` keyword to revisit the entrance after each action. `AT` follows `MODES` and precedes `WHEN`. See [Hooks](#hooks) and [Commands](#commands).

| Field | Required | Constraints | Meaning |
| --- | --- | --- | --- |
| ID | Yes | `localId` | Unique binding ID across hooks and commands in the package. |
| Menu | Yes | `TOWN.MENU`, `FOREST.MENU`, `INN.MENU`, `DARKCLOAK.MENU`, `BANK.MENU`, `HEALERS.MENU`, `TRAINING.MENU`, `WEAPONS.MENU`, `ARMOUR.MENU`, or `OTHER.MENU` | Target menu. |
| Label | Yes | Display text | Display label. |
| Key | Yes | One uppercase `A-Z` or digit `0-9` | Additional command key. |
| Modes | Yes | One or more of `ansi`, `rip`, `ui` | Display modes where this command appears. `ui` refers to structured prompt-view mode and `ansi` covers ANSI/Telnet menus. |
| `AT x y w h` | No | Four percentages from `0` through `100` with at most one decimal; `w` and `h` above zero; the rectangle stays inside `0` through `100` on both axes; accepted only on `TOWN.MENU`, `FOREST.MENU`, and `DARKCLOAK.MENU` | Optional landmark rectangle on the painted Town, Forest or tavern scene. Landmarks on other menus are compile errors with a source location. |
| `WHEN` | No | One condition | Eligibility condition evaluated before showing the entry and again before dispatch. |
| `DESTINATION` | No | Keyword in place of `SCENE` | Return to this scene after an action until the player leaves. |
| Scene | Yes | Scene ID in this package | Scene opened when selected, written after `SCENE` or `DESTINATION`. |

Commands derive both the `scene` and `menu` grants, and the referenced scene must exist.

Runtime behavior:

- Eligible commands are appended to the menu's prompt options in stable `<mod id>/<command id>` order. ANSI and Telnet menus print each eligible entry as `(KEY) Label`; structured prompt clients receive the same `key` and `label` in the prompt options and render their normal controls. When eligible commands on a menu declared `AT`, the prompt event also carries a top-level `landmarks` array of at most eight entries `{ key, x, y, w, h }`, in option order. A prompt with no landmark commands has no `landmarks` property and its option objects remain only `key` and `label` (plus any existing label fields). The runtime keeps a defensive eight-entry cap, and registry load rejects selected mods that declare more than eight landmark commands on one menu.
- A `WHEN` condition can depend on a mod item, state field, stamp, player stat/class/marriage, or nested combination. Before rendering, ineligible commands are omitted. At selection, the condition and saved state version are rechecked inside the transaction before the scene opens.
- Selecting a command opens its scene with the same atomic pending-token rules as automatic offers. Scene effects consume or change state/items/stamps through the normal commit path. Commands do not consume automatic offer limits; use a state or item condition to hide repeatable rewards or to require an item for an endgame use.
- If the key matches a command but the scene cannot open, the host prints one explanation line and consumes the key so the menu repaints without running stock handling. An active pending visit prints `An earlier story is still open. It clears at the new day.`, a won round prints `The story waits for the new round.`, and a saved state version mismatch prints `This story cannot continue with your saved progress.` Each line begins with LORD color code `` `8 ``. A command whose `WHEN` condition is false still returns to normal handling.
- A pending token records its reservation time. A token older than thirty minutes, or one saved without a timestamp, is treated as expired: it no longer blocks a new automatic offer or menu command and it can no longer commit scene effects. The server disconnects idle sessions after fifteen minutes, so a token that old cannot belong to a live scene.
- `TOWN.MENU`, `INN.MENU`, `DARKCLOAK.MENU`, `BANK.MENU`, `HEALERS.MENU`, `TRAINING.MENU`, `WEAPONS.MENU`, `ARMOUR.MENU`, and `OTHER.MENU` reject `rip` command declarations because those menus are painted stock screens. `FOREST.MENU` accepts `rip`, prints eligible command lines in its text prompt, and reads their key input.
- `OTHER.MENU` commands are listed after the IGM entries on the Other Places crossroads. The stock crossroads reads digits to select IGMs and `Q` to quit, so `other.menu` reserves every digit and `Q`; use letter keys for mod commands.

Validation rules for menu bindings:

- Stock keys are reserved and cannot be used by a command on the matching menu, even if a stock option is conditional or not currently shown. The reserved keys are:
  - `forest.menu`: `ABDHJLMPRSTVQ123`
  - `town.menu`: `ACDFHIKLMOPQRSTVWXY1234`
  - `inn.menu`: `CDFGHMRTVWYQ12`
  - `darkcloak.menu`: `CDEGQRTWY`
  - `bank.menu`: `DQRTW1234`
  - `healers.menu`: `CHQR123`
  - `training.menu`: `AQRV`
  - `weapons.menu`: `BLQRSY`
  - `armour.menu`: `BLQRSVY`
  - `other.menu`: `Q0123456789`
- Two commands on the same menu using the same key in any overlapping mode are rejected, including within one package or across two selected mods. The error names both bindings. A key may be reused on a different menu or in disjoint modes for the same menu, provided it is not reserved.
- A command may include `rip` in its modes only on `FOREST.MENU`.
- `AT` landmarks are accepted only on `TOWN.MENU`, `FOREST.MENU`, and `DARKCLOAK.MENU`; other menus have no painted scene for landmarks and reject `AT` with a source location.
- Across selected mods, one menu may declare at most eight landmark commands at registry load; the ninth is rejected. The runtime also caps the prompt payload at eight entries.
- A package can hold up to `64` hooks and up to `64` commands, but hook and command IDs share one namespace.

Example command using the tutorial's `SHRINE` scene (the compiler derives the `menu` grant automatically):

```ldy
@target TOWN.MENU wayside-shrine J "Wayside Shrine" SCENE SHRINE MODES ansi,ui WHEN NOT &quest.found = TRUE
```

This is enough for a small destination. Omit `WHEN` for a permanent entry, use a free key (`J` and `U` conflict with Silver Hart on `town.menu`, and `C` conflicts on `forest.menu`), and connect rooms with `NEXT`. Each visit follows an acyclic path of up to eight scenes. Here, ending a scene or applying effects returns to the caller. Use `DESTINATION` instead of `SCENE` to revisit the entrance after an action. A shrine can exchange a charm for a stamp, and a mod can charge or award gold with `@takegold` and `@givegold`; a mod still cannot equip a stock weapon. For a route available in RIP, offer the same scene on a suitable hook such as `inn.enter` with the same eligibility checks.

## Build a revisitable destination

See [The Silver Hart's Oath](town.silver-hart/1.0.0/town.silver-hart.ldy2) for the bundled playable package. This section walks through the parts of a revisitable destination: a menu command that returns to its home scene, conditional choices, and a confirmed boss fight.

Enable the game setting `mods_enabled`, then run these commands from the game folder. A package's derived `combat` grant permits real Forest fights with normal death penalties.

```bash
npm run lordctl -- mods enable mods/town.silver-hart/1.0.0/town.silver-hart.ldy2 --yes
npm run lordctl -- mods check
```

Restart the game process. The bundled Silver Hart package uses automatic hooks on Forest victories and Town arrivals, a Town arrival receive target for beacons, an Inn arrival offer, and Town and Forest destination menu commands; see [Bundled reference: The Silver Hart's Oath](#bundled-reference-the-silver-harts-oath) for its entrances. A destination declared on a menu command, as below, needs no roll or god command.

### 1. Give the location an entrance

Use these targets inside a package that defines `YARD` as a scene. The compiler derives the `scene` and `menu` grants for commands. Each command uses a free key on its own menu.

```ldy
@target TOWN.MENU shrine E "Enter the old shrine" DESTINATION YARD MODES ansi,ui
@target FOREST.MENU shrine-path E "Enter the shrine from the forest trail" DESTINATION YARD MODES ansi,ui,rip
```

- `DESTINATION <scene>` makes the command's scene the home screen. After an action and Continue, the host returns there and recalculates the available choices. With `SCENE <scene>`, the same action returns to the calling game menu.
- Use `NEXT` to enter a room and `BACK` to return one room. Back at the entrance leaves the visit. `EXIT` always exits to the caller, even from a nested room. Provide an unconditional `EXIT` choice as every scene's default.
- Navigation lasts for one visit. Completed actions persist in SQLite. After leaving, disconnecting, or changing clients, the next visit starts at the entrance with the saved progress. Use stamps or state to remember which doors are open. No additional location IDs or painted RIP menus are required.
- Gate repeatable actions on their own choices. A command's `WHEN` controls admission only. Commands bypass daily offer limits.

### 2. Show choices that fit the character

The following scene fragment uses the declared stamps `open` and `lock` and requires `state.self`. Other choices can read any [condition](#conditions), including item quantities, marriage, or nested combinations.

```ldy
@#GATE
@display
A rusted lock bars the gate into the yard.
@enddisplay
@menu DEFAULT Q
  @option P "Pick the lock" DO WHEN &player.class = "thief" AND NOT &stamp.open
    @stamp open
    @stamp lock
    @result "Three little clicks. The lock turns."
  @end
  @option B "Back to the yard" BACK
  @option Q "Leave the shrine" EXIT
@endmenu
```

The host filters before printing text, building RIP buttons, and sending structured options. A hidden key cannot select its action. Each navigation or action rechecks eligibility against current progress. Keep one path open to characters who lack a particular skill, item, or free pack slot.

### 3. Add a boss

Enemy definitions and `@battle` choices derive the `combat` grant automatically. Define up to 32 enemies keyed by local ID. All five fields are required. The name and weapon are plain text up to 32 characters each. The death line follows normal combat rules for a powerful killing blow.

HP and strength accept either fixed integers from 1 through 32000 or linear expressions against one numeric player stat:

```ldy
@hp 8 * &player.level + 24
@strength 0.5 * &player.str + 2
@strength &player.def + 4
```

The allowed form is `[coefficient *] &player.<stat> [+/- offset]` or `&player.<stat> [* coefficient] [+/- offset]`. Coefficients are numbers from `0` through `1000`; offsets are numbers from `-32000` through `32000`. Supported stats are the numeric player fields listed under [conditions](#conditions): `level`, `exp`, `hp`, `hp_max`, `str`, `def`, `cha`, `gold`, `bank`, `gem`, `kids`, `drag_kills`, `forest_fights`, `pvp_fights`, `pvp`, `skillw`, `skillm`, `skillt`, `levelw`, `levelm`, and `levelt`.

Expressions are evaluated when the player chooses to fight, rounded to the nearest integer, and clamped from `1` through `32000`. Fixed values are useful for a deliberately pinned encounter; relative values keep repeatable or random enemies fair across player levels. This example scales a gate warden with player level, preserving 32 HP and 12 strength at level 1:

```ldy
@enemy warden
  @name "The gate warden"
  @weapon "Iron staff"
  @hp 8 * &player.level + 24
  @strength 3 * &player.level + 9
  @death "The warden crumples beside the gate, the iron staff clattering to the ground."
@end
```

Add `@battle warden` as the first line inside a `DO` choice. This example assumes the `open` and `fight` stamps are declared.

```ldy
@option F "Fight the warden for the key" DO WHEN NOT &stamp.open
  @battle warden
  @stamp open
  @stamp fight
  @result "You take the key ring from the warden and unlock the gate."
@end
```

The game shows enemy stats and asks for confirmation. Enter declines and returns to the choices. An attempt requires positive HP and a remaining Forest fight. The host checks conditions and previews all effects, including pack capacity, before combat. One Forest fight is spent on entry, even on escape. Combat uses the normal attacks, class skills, running, and Forest death rules. Losing can cost all carried gold and 10% of experience. A retry starts with a fresh opponent.

Only victory commits the listed effects and prints the success result. The host rechecks the pending visit and applies the effects to fresh progress. A requirement for one remaining fight is evaluated before the attempt, so spending the last fight does not invalidate victory. Combat costs and damage are real player changes, separate from the package transaction. They survive a failed quest commit. Quest enemies grant no stock kill bonus, gold, or XP and do not trigger `forest.victory`.

### Playtest the destination

Walk the destination from each declared entrance in every display mode you support. Thieves can try the lock at the gate, and any class can challenge the gate warden. Once the gate is open, finish the scene and leave. Check that guarded choices reflect saved progress, that repeatable rewards stay behind their conditions, and that every item ends with a `@takeitem` or a `KEEPSAKE` reason.

## Runtime behavior

### Enabling and loading

Gameplay mods require both:

1. `mods_enabled` true for the process, for example through `LORD_MODS_ENABLED=true`, and
2. a valid allowlist with selected releases.

When enabled, each game context lazily opens the mod host for its runtime storage. If storage is not SQLite, the host logs a warning and returns no host. If a selected package or allowlist fails validation, startup logs a configuration warning and gameplay mods stay disabled for that runtime. Restart the process after fixing files or settings so new sessions load the new registry.

An executable command, an automatic offer or observe binding, stats, achievements, or a news declaration can each activate the mod host. Unselecting a mod or disabling the feature does not itself erase saved mod rows; character retirement and round-reset cleanup still remove their rows when the mod table exists.

### Hook events, observes, and offer selection

At an eligible boundary, the host processes the event as follows:

1. The player must be alive, active, and not an NPC. The player's persisted record and world state are rechecked inside the SQLite transaction. Observe-only `character.died` and `pvp.defeat` bindings can record while the character is dead, and `dragon.slain` can record after the round has been won; offers never use those exemptions. If the saved day is ahead of the current game day, the runtime treats it as an error and skips the transaction.
2. If the persisted game day advanced since the character's saved mod actor state, daily state resets before any binding: `offered` becomes `0`, per-hook day counts become empty, `goldGiven` becomes `0`, and pending offer becomes `null`. Packages (state, items, stamps) remain.
3. Observe bindings on the hook run first, in stable `<mod id>/<binding id>` order. Each binding is skipped without writing when its place filter does not match, its per-character day count has reached `LIMIT`, its mod's saved state version differs, or its `WHEN` condition is false. Each eligible binding applies its effects to a fresh draft; if any effect fails, including increment bounds, the pack budgets, insufficient gold, or the daily gold budget, that whole binding is skipped. Successful bindings update the actor before later bindings are evaluated, and a binding with `LIMIT` increments its per-character day count. Observe bindings never increment `offered`, never consume offer quota, and never prompt.
4. If the policy has `automaticOffers` at `false`, there is no offer hook for that event, `offered` has already reached `maxAutomaticOffersPerDay`, or an offer is pending, no offer occurs. A pending token older than thirty minutes, or one saved without a timestamp, counts as absent and can be replaced. Any successful observe bindings still persist.
5. Otherwise, offer candidates are all offer and receive hooks on this boundary. A candidate is skipped when:
   - its mod's saved package exists with a different state version,
   - its binding's per-character day count has reached `LIMIT`, or
   - its `WHEN` condition is false.
   A receive binding is also skipped unless its mod has an outstanding beacon at most three game days old from a different account name and character slot; when several are outstanding, the oldest eligible beacon is offered.
6. Candidates are sorted by `<mod id>/<hook id>`. Player conditions read the live player record, resolved settings, persisted world day, and package progress inside this transaction. Each candidate rolls its resolved chance independently at fixed `0.0001%` resolution: `draw(1000000) < Math.round(percent * 10000)`. A failed condition or chance roll consumes no reservation, no daily count, and no item/state, and the next candidate is still checked.
7. Passing candidates compete by weight (default `1`). The runtime draws an integer from `0` to total weight minus one and selects in sorted order. When `automaticOffers` is true, at most one offer is selected per hook event.
8. Selection reserves the offer atomically before showing the scene: the character's `pending` token and `pendingAt` reservation time are set, global `offered` increments by one, and the hook's per-day count increments by one. These counts remain consumed even if the player declines, presses the default key, transitions scenes, or a later effects commit fails.
9. The scene runs. A `NEXT` choice shows another scene without a new reservation. An `EXIT` choice closes the scene with no result or Continue prompt and leaves a receive beacon outstanding. An effects choice commits state, items, stamps, gold, and mod progress atomically, consumes a receive beacon in the same transaction, commits letters to the mailbox after success, then prints its result and Continue prompt; if a receive beacon is already gone at commit time the whole commit fails, printing `The opportunity has passed.` and Continue with no state, gold, or letter change. In all cases the pending token and timestamp are cleared in a `finally` step if the token still matches. In a RIP session, packaged RIP artwork is shown when present; scenes without it use the stock `W1` or `W5` panels.

Because chance misses happen before reservation, a missed chance neither uses an offer slot nor increments the daily limit. Because reservation happens before play, a declined offer does consume both the daily offer allowance and the binding's per-character day count. With the default policy of `automaticOffers` true and `maxAutomaticOffersPerDay` set to `2`, a character can receive at most two automatic offers per game day and at most one on each victory or Town return. Setting `automaticOffers` to `false` suppresses automatic offers while leaving observe bindings active.

### Daily limits and time

Daily limits use the persisted game day in the world state (`state.days`), not wall-clock midnight. There is no background daily job; rollover is reconciled lazily on the next mod transaction. Packages persist across days; reservation counters, per-binding daily counts for offers and observes, daily gold given (`goldGiven`), pending offers, and their timestamps reset when the game day advances. A pending token older than thirty minutes is also treated as expired within the same day. A backward day change causes an error and skips that mod transaction. Use normal day advancement or `lordctl day advance` to test a later day.

### Prompt display modes

The runtime supports three session display styles:

- ANSI/classic: clears the screen, prints scene text lines, then prints each choice as `(KEY) Label` except in a two-choice scene whose keys are exactly `Y` and `N`. Those yes/no prompts skip the manual label lines. Choices and results wait for keys with echo disabled; the `default` key responds to Enter or any non-choice key.
- RIP: with the custom policy and a valid drawing, displays the artwork and builds clickable buttons for the current keys. The result draws a fresh panel with one Continue button. Without custom artwork, an exact Y/N prompt uses W5 and other scenes and results use W1.
- Structured prompt mode (`ui` in command declarations and CLI inspection; the session's internal mode is `modern`): sends choices as prompt options with prompt ID `mod_choice` and sends the result Continue prompt with ID `mod_result`. It does not manually print `(KEY) Label` lines; the client presents the options, and the Continue prompt uses the client's standard prompt handling. Scene and result text still print through normal output lines, and the `mod_scene` view carries the structured heading, lines, choices, default key, optional artwork and optional sound cue. Prompts on the painted Town, Forest and DarkCloak menus carry top-level `landmarks` for eligible commands that declared `AT`.

The inspection command uses the declared keys before filtering choices for a specific player. For `mods explain --mode rip`, a scene with packaged RIP art reports `custom RIP panel`; without it, the prediction is `W5` for a two-choice `Y`/`N` scene and `W1` otherwise. ANSI and `ui` report a text prompt. `mods explain --menu <menu> --mode <mode>` similarly filters commands to those whose declared `MODES` include the selected display mode.

### Persistence, day rollover, and versioning

Gameplay mod data lives in the runtime SQLite database in the `mod_actors` table, created lazily when a mod host opens. The table stores one JSON document per character slot with:

- `packages`: saved progress per mod ID, each containing `version` (the package's state version at save time), `state`, positive `items` quantities, and a unique `stamps` list.
- `day`, `offered`, `counts`, `goldGiven`, `pending`, and `pendingAt`: per-character daily bookkeeping that prevents duplicate or stale offers and enforces `maxGoldGivenPerDay`. `pendingAt` records the unix millisecond reservation time next to `pending`. Older saved rows without `goldGiven` read as `0`.

Shared realm rows live beside it: `mod_world` (`mod_id`, `world_id`, `value`) stores bounded world counters, `mod_claims` (`mod_id`, `stamp`, `holder`, `day`) stores the first claim of each stamp for the round, and `mod_beacons` (`mod_id`, `sender_slot`, `sender_account`, `sender_name`, `note`, `day`) stores one outstanding beacon per mod and sender slot. All three tables are system tables and are cleared on round reset. Character retirement and deletion clear only the character's `mod_actors` row, not shared counters, claims, or beacons.

Behavior over a character's lifetime:

- State defaults are merged over missing saved state on read. Positive item quantities and stamps are kept per mod.
- Renaming a character's display `name` preserves mod progress because the storage key is the character slot. Retiring or deleting the character clears its mod row: setting `name` to empty or `X`, changing `real_name`, deleting the player record, resetting the character, and round reset all remove their mod progress. Round reset does this atomically with the stock reset.
- A saved package with a different state version from the current package is ignored: `progressFor` returns no progress, so that mod's hooks cannot be offered and any pending effects commit fails. The old saved row is not migrated or deleted automatically. There is no runtime migration engine; restore the compatible package, reset the character, or design a future migration explicitly.
- A pending offer is invalidated by resetting the character, day rollover, retirement, deletion, a newer offer token, or expiry after thirty minutes without a timestamp or with an old timestamp. A stale scene's effects commit then fails with `The opportunity has passed.` and writes no package changes. Active visits clear the token and timestamp when they close.
- Unselecting a mod or turning the feature off does not erase its saved package rows. Selecting a compatible release with the same ID and matching state version can read that saved progress again. A different release version string is fine if `@stateversion` still matches; the saved package stores the state version, not the release version.

### Current limits and unimplemented areas

- Automatic offer, receive, and observe hooks run on the boundaries listed under [Hooks](#hooks).
- Scene commands dispatch on `town.menu`, `forest.menu`, `inn.menu`, `darkcloak.menu`, `bank.menu`, `healers.menu`, `training.menu`, `weapons.menu`, `armour.menu`, and `other.menu`.
- Available persistent values are booleans, bounded 32-bit integers, item quantities, stamps, direct gold changes, letters in the existing mailbox, realm-wide bounded world counters, first claims, and outstanding beacons. There are no strings, lists, or other direct stat effects. Combat can change the player through normal battle rules. Achievements are derived from those values and are not stored separately.
- Items are internal mod items only, limited to stacks `1` through `3`, four non-token stacks per mod, and eight non-token stacks across selected mods. `TOKEN` items never count against either budget. Every item needs a `@takeitem` effect or a `KEEPSAKE` reason. Stamps can be read by conditions and cannot be removed.
- RIP scenes use packaged RIP artwork when present and fall back to stock W1/W5 windows otherwise.
- Non-SQLite storage does not support gameplay mods.

## Inspecting mods with lordctl

Run from `lord-ts/`:

```sh
npm run lordctl -- mods list
npm run lordctl -- mods check
npm run lordctl -- mods explain forest.victory --mode rip
npm run lordctl -- mods explain town.enter --mode ansi
npm run lordctl -- mods explain --menu forest.menu --mode rip
```

Commands read the allowlist from `lord-ts/data/mods.json` and resolve the runtime directory from settings and `LORD_RUNTIME_DIR`, just like the game server. The default runtime directory is `lord-ts/runtime`.

What each command does:

- `mods list`: loads each configured `mods.json` entry on its own and prints its configured path, `@authid@version`, state version, `Grants: ...` derived from the manifest, and any artwork or authoring warnings. Invalid entries show their error without preventing other entries from being listed. It does not run registry-wide checks such as command key conflicts or the eight-landmark limit; use `mods check` for those.
- `mods check --file path/to/<package-id>.ldy2` validates one Lady 2.0 source and its assets offline, prints any authoring warnings, and prints its derived `Grants: ...` line. Run `mods check` after installation to include conflicts with other packages.
- `mods check`: compiles the allowlist, loads and compiles every selected file, validates derived grants, settings overrides, reserved keys, command collisions, scenes, conditions, effects, item endgame/keepsake rules, achievement declarations, and hook structure, prints any authoring warnings, and prints `Validated N configured release(s).` It fails with an error for an invalid entry.
- `mods explain <hook> [--mode ansi|rip|ui]`: loads the same validated registry and prints the configured offer limits and `maxGoldGivenPerDay` plus each offer, receive, and observe binding on that boundary, sorted by `<mod id>/<hook id>`. `hook` is any automatic target such as `forest.victory`, `town.enter`, `inn.enter`, or `darkcloak.chance`. Offer lines show the target scene, resolved chance as a percentage (for example `25%` or `12.5%`), weight, RIP panel or text prompt style, the `WHEN` condition JSON, any place filter, and any per-day limit. Receive lines show `receive scene`, the scene, weight, prompt style, condition, filter, limit, and that a beacon from another player is required. Observe lines show `observe` and the effect summary plus the same condition, filter, and limit details. The default mode is `ansi`. It is a static preview: it does not draw random values, inspect a player, or execute hooks.
- `mods explain --menu <menu> [--mode ansi|rip|ui]`: loads the same validated registry and lists each selected mod's menu commands on that menu whose `MODES` include the selected display mode, sorted by binding ID. `menu` is one of `forest.menu`, `town.menu`, `inn.menu`, `darkcloak.menu`, `bank.menu`, `healers.menu`, `training.menu`, `weapons.menu`, `armour.menu`, or `other.menu`; an unknown menu is rejected with the valid list. Each line shows the `<mod id>/<command id>` binding ID, key, label, declared display modes, `AT` landmark rectangle when declared, a summary of the `WHEN` condition, and whether it is a destination. The output states that RIP commands are only accepted on `forest.menu`. The default mode is `ansi`.
- `mods list`, `mods check`, and `mods explain` print whether `LORD_MODS_ENABLED` is on or off but still inspect files when it is off. They do not create runtime directories.

### Authoring warnings

`mods list`, `mods check`, and `mods check --file` print heuristic authoring warnings as `Warning: <location>: <message>` lines. Each location names the `.ldy2` source file, line, and column when available. Warnings never change the exit status and do not replace validation errors. They are heuristics, so each can be a false positive; use them as review prompts.

- Orphan scene: a scene that no offer hook, receive target, menu command, or reachable `NEXT` choice reaches.
- Permanent hide: a choice or menu command whose `WHEN` tests a stamp that no effect in the package ever sets. `@stamp` and `@claim` count as setting a stamp.
- Repeatable reward: a menu command with no `WHEN` whose scene has an unconditional `DO` or `ASK` choice that gives an item, gives gold, or adds a world counter, and that choice changes no state or stamp that any condition in the package reads. Add a `WHEN` guard or record and test a state field or stamp.
- Single-mode ending: an item whose only take effects sit in scenes reachable only through menu commands whose `MODES` do not cover every display mode, so players in a missing mode cannot consume it. An item also taken by an observe binding, or reachable from an offer or receive binding, is not reported.

### Enable or disable a package

From `lord-ts/`, list configured mods and preview an enable.

```sh
npm run lordctl -- mods list
npm run lordctl -- mods enable mods/town.silver-hart/1.0.0/town.silver-hart.ldy2
```

Pass the path to the `.ldy2` file, either relative to the game root (`lord-ts/`) or absolute. The preview resolves the file, shows the identity, its derived `Grants: ...` line, and any artwork warnings. Add `--yes` to validate and save the entry in `mods.json`.

```sh
npm run lordctl -- mods enable mods/town.silver-hart/1.0.0/town.silver-hart.ldy2 --yes
npm run lordctl -- mods check
```

To remove a package from the allowlist, preview the disable and then apply it with the same path.

```sh
npm run lordctl -- mods disable mods/town.silver-hart/1.0.0/town.silver-hart.ldy2
npm run lordctl -- mods disable mods/town.silver-hart/1.0.0/town.silver-hart.ldy2 --yes
```

Disabling retains the installed files and each character's saved mod progress. It removes that entry and its settings overrides from `mods.json`. If you enable it again, the package starts with its default settings until you add overrides; its grants are derived from the mod source again. Other selections and the policy are preserved. Restart the game server after applying either change. The `mods_enabled` switch is set separately.

### Testing mod offers with god mode

The god console is for development and testing only. In local CLI mode press `/` at an in-game prompt. For web and Telnet sessions, set `LORD_GOD_MODE=true` and type `/` at an in-game key prompt to open it. Never enable this switch on a public server.

- `event list mod` or `event mod list` lists configured offer, receive, and observe bindings with their boundary, kind, target scene or effect summary, offer chance and weight when applicable, and per-character daily limit. Receive bindings appear with kind `receive`. It also prints a line pointing to `event list mod commands`.
- `event list mod commands` lists every configured menu command as `<mod id>/<command id>` with its menu, key, label, display modes, target scene, and destination or landmark details when declared.
- `event mod <hook> [from <place>]` runs the normal event pipeline for that boundary: observe bindings first, then automatic offers and receive offers, including package conditions, chance rolls, per-binding limits, beacon eligibility, and policy offer caps. Any target from the hook list works, for example `forest.victory`, `town.enter`, `inn.enter`, or `darkcloak.enter`. For an enter or leave hook, `from <place>` (or `to <place>`, accepted as an alias) passes the origin or destination place through to the offer roll so bindings with `FROM` or `TO` filters can be tested. Without it the roll passes no origin or destination, matching normal play for an unfiltered boundary.
- `event mod command <mod-id>/<command-id>` opens a configured menu command through normal command dispatch without pressing its menu key. A unique bare `<command-id>` is also accepted. It checks the current display mode and the same eligibility rules as normal dispatch, including the command's `WHEN` condition, pending visits, saved state version, and round state, then runs the normal command transaction and scene. It reports unknown or ambiguous command IDs and ineligible commands clearly.
- `event mod <mod-id>/<binding-id>` forces that specific offer, receive, or observe binding immediately. A unique bare `<binding-id>` is also accepted. Forcing skips conditions, chance rolls, per-binding limits, and policy offer caps and consumes no offer quota or daily counts. For an observe binding, it applies the effects once immediately without opening a scene. For a receive binding, forcing still requires an outstanding beacon from another player and reports an error when none is available. Offer and receive scene effects still commit atomically through the pending token. It reports an error instead of opening when another mod offer is pending, the player or world state is unavailable, or the package's saved state version differs.

Restart the game server after changing packages, allowlists, or settings so the runtime reloads its registry.

## Bundled reference: The Silver Hart's Oath

The bundled package at [town.silver-hart/1.0.0/town.silver-hart.ldy2](town.silver-hart/1.0.0/town.silver-hart.ldy2) is the showcase Lady 2.0 adventure. Its allowlist sample is [mods.example.json](../data/mods.example.json). It demonstrates the install directives, settings, typed state, normal, keepsake and token items, stamps, achievements, a scaled enemy, shared world counters and news, offer, observe and receive hooks, origin and destination filters, menu commands with landmarks and destinations, ASK text and number questions, a boss battle, gold give and take, a letter, a beacon, substitutions, random lines, sound cues, and WebP, ANSI and tall RIP artwork.

### Package summary

- ID `town.silver-hart`, version `1.0.0`, state version `1`, title `The Silver Hart's Oath`, authored by `The Silver Hart Keepers`.
- Derived grants: `scene`, `menu`, `state.self`, `items.self`, `combat`, `world`.
- Settings:
  - `discoveryChancePercent` is a `NUMBER` defaulting to `25` (25%) and bounded `0` through `100`; it drives `find-knight`.
  - `wellVigil` is a `BOOLEAN` defaulting to `TRUE`; when `FALSE` the carved well riddle option in the `well` scene is hidden.
- State: booleans `sworn`, `resolved`, `epilogue`, `oath_complete`; integers `honor` (`0` through `2`), `forest_wins` (`0` through `100`), and `pledge` (`0` through `6`).
- Items:
  - `dispatch` (`Sealed dispatch`, stack `1`, normal stack item). Handed to Vell, burned, or kept and later delivered to the ranger's son.
  - `pin` (`Silver Hart pin`, stack `1`, `KEEPSAKE "Worn after the oath is fulfilled"`). Kept after the `oath` scene fastens it.
  - `charm` (`Traveler's silver charm`, stack `1`, `TOKEN KEEPSAKE "A token of the Silver Hart's favor"`). A token received from another player's beacon; it never counts against pack capacity.
- Stamps: `oath-sworn`, `oathkeeper`, `paid-oath`, `kept-dispatch`, `burned-dispatch`, `friend-of-the-hart`, `hart-remembers`, `oath-complete`, `lamp-lighter`, `well-keeper`, `well-riddle`, `traveler-met`, `stag-felled`, `camp-friend`, `thief-cache`, `well-pledge`, and `bard-song`.
- Enemy: `hollow-stag` (`The Hollow Stag`, `Thorned antlers`, HP `6 * &player.level + 18`, strength `1 * &player.level + 5`, so 24 HP and 6 strength at level 1).
- Shared world: `lamps` with `MIN 0 MAX 6`. Lighting a well lantern adds `1`.
- Shared news:
  - `Lanterns burn at the Town well for the Silver Hart.` when `&world.lamps >= 1 AND &day >= 1`.
  - `The Silver Hart's Well Keeper is {holder:well-keeper}.` when `&claimed.well-keeper`.
- Hooks:
  - `find-knight` on `forest.victory`: not sworn, not resolved, no dispatch carried, `CANCARRY(dispatch)`; chance `&config.discoveryChancePercent`; one offer per day; weight `2`; offers `knight`.
  - `tally-wins` on `forest.victory` (observe): increments `forest_wins` by `1` while it is below `100`. It runs before `find-knight` and never consumes offer quota.
  - `meet-vell` on `town.enter` with `FROM FOREST`: carries dispatch and not resolved; one offer per day; offers `vell`.
  - `hart-gift` on `town.enter`: resolved, not epilogue, `honor` equals `2`, `CANCARRY(pin)`; one offer per day; offers `pin`.
  - `wear-pin` on `town.enter`: carries a pin and `oath_complete` is false; one offer per day; offers `oath`.
  - `confess` on `town.enter`: resolved and still carrying the dispatch; one offer per day; offers `confession`.
  - `hart-nod` on `town.enter`: resolved, not epilogue, neither item carried, `honor` is `0` or `1`; one offer per day; offers `nod`.
  - `receive-charm` on `town.enter` (`RECEIVE TRAVELER`): one per day, weight `2`, `WHEN (&item.charm < 1 AND NOT &beacon)`. It is only offered while another player has an outstanding beacon from this mod; declining leaves the beacon.
  - `well-blessing` on `town.leave` (observe) with `TO FOREST`: `LIMIT 1`, `WHEN &stamp.lamp-lighter`; gives `5` gold once per character per day when leaving Town for the Forest.
  - `bard-song` on `inn.enter`: `LIMIT 1`, `WHEN (&stamp.lamp-lighter AND NOT &stamp.bard-song AND &day >= 1)`; offers `song`.
- Commands:
  - `finish-oath` on `town.menu`, label `Wear the Silver Hart pin`, key `J`, modes `ansi` and `ui`, `WHEN (&item.pin >= 1 AND NOT &quest.oath_complete = TRUE)`; opens `oath` with `SCENE`.
  - `well-lantern` on `town.menu`, label `Tend the Silver Hart's well`, key `U`, modes `ansi` and `ui`, `DESTINATION WELL`, landmark `AT 76 44 16 24`.
  - `forest-camp` on `forest.menu`, label `Visit the ranger's camp`, key `C`, modes `ansi`, `ui` and `rip`, `DESTINATION CAMP`, landmark `AT 60 34 16 24`.
- Stats contribution: carried-item rows for `dispatch`, `pin` and `charm`; guarded text lines for `oath_complete`, `forest_wins >= 1`, `pledge >= 1`, stamp `well-keeper`, stamp `bard-song`, and `&beacon`; plus the pack usage line for non-token items. The token `charm` is excluded from the pack usage count.
- Achievements: `Oath Sworn` (5 points, stamp `oath-sworn`), `Keeper of the Oath` (10, stamp `oathkeeper`), `Friend of the Hart` (20, `oath_complete` true), `Warden of the Wood` (10, `forest_wins >= 2`), `Lamplit Oath` (10, stamp `lamp-lighter` and `world.lamps >= 1`), `Keeper of the Well` (15, stamp `well-keeper`), `The Hollow Stag` (15, stamp `stag-felled`), `Traveler's Charm` (10, stamp `traveler-met`), `Friend of the Camp` (10, stamp `camp-friend`), and `Ballad of the Hart` (5, stamp `bard-song`). Total score is `110`.
- Scenes:
  - `knight`: `P` promises delivery, gives dispatch, sets `sworn`, and stamps `oath-sworn`; `T` takes dispatch silently and sets `sworn` without the stamp; `L` leaves him. Default `L`.
  - `vell`: `H` hands over dispatch, sets `resolved`, adds `2` honor, stamps `oathkeeper`; `A` goes to `bargain` with `NEXT`; `R` goes to `read` with `NEXT`; `W` walks away. Default `W`.
  - `bargain`: `P` trades dispatch for the pin, sets `resolved`, adds `1` honor, stamps `paid-oath`; `G` hands over for nothing, sets `resolved`, adds `2` honor, stamps `oathkeeper`; `B` uses `BACK` to return to `vell`; `W` keeps dispatch. Default `W`.
  - `read`: `H` presses the seal shut and hands over dispatch, sets `resolved`, adds `2` honor, stamps `oathkeeper`; `B` burns dispatch, sets `resolved`, adds `1` honor, stamps `burned-dispatch`; `K` keeps dispatch, sets `resolved`, stamps `kept-dispatch`; `R` uses `BACK` to return to `vell`; `W` steps back. Default `W`.
  - `pin`: `A` accepts the Silver Hart pin, gives it, sets `epilogue`, stamps `friend-of-the-hart`; `D` declines. Default `D`.
  - `oath`: `O` fastens the pin and keeps it, sets `epilogue` and `oath_complete`, stamps `oath-complete`, and sends the substituted letter `The Oath Is Kept for {name}` to the player's mailbox; `N` keeps the pin for later. Default `N`.
  - `confession`: `G` gives the dispatch letter to the ranger's son, completing the oath and stamping `hart-remembers`; `W` or Enter leaves it for later. Default `W`.
  - `nod`: `N` returns the nod, sets `epilogue` and `oath_complete`, stamps `hart-remembers`; `W` walks on. Default `W`.
  - `well`: `L` lights a lantern for `3` gold when `&world.lamps < 6` and the player has `3` gold, adding `1` to `lamps` and stamping `lamp-lighter`; `C` claims the Well Keeper's cup with `@claim well-keeper` when unclaimed and at least one lantern burns; `R` asks the text question `What do the Silver Harts guard above all?` matching `oath` or `the oath`, stamping `well-riddle` and giving `10` gold, with its own `@fail` text; `B` leaves the charm beacon when `NOT &beacon`; `W` exits. Default `W`.
  - `traveler`: receive scene using `{sender}` and `{note}`; `T` takes the charm token when `CANCARRY(charm)` and stamps `traveler-met`; `L` leaves the beacon for someone else. Default `L`.
  - `camp`: `F` fights `hollow-stag` when not `stag-felled` and a Forest fight remains, stamping `stag-felled` and giving `25` gold on victory; `N` asks a `NUMBER` question with `MATCH "8"`, stamping `camp-friend` and giving `10` gold; `P` asks a `NUMBER` question with `STORE &quest.pledge`, stamping `well-pledge`; `T` searches the hollow tree only for a `thief` when not `thief-cache`, giving `15` gold and stamping `thief-cache`; `L` exits the destination. Default `L`.
  - `song`: `L` listens and stamps `bard-song`; `B` buys the bard a round for `3` gold when not yet stamped; `D` drinks in silence. Default `D`.
  - Major scenes use WebP illustrations (`art/forest.webp` or `art/well.webp`), headings, colored lines, dividers, colored `@writeln` lines, random `@any` lines, and `@sound` cues. In ANSI and RIP the scenes use ordinary text prompts and the stock panels.

### Play the Silver Hart example

Enable the `mods_enabled` setting (for example with `LORD_MODS_ENABLED=true`) and select the bundled release by copying `data/mods.example.json` to `data/mods.json`. Restart the game process so new sessions use the selected registry. The example allowlist uses a `25` percent chance; set `discoveryChancePercent` to `100` in the allowlist setting override for a guaranteed first eligible victory each day. The `wellVigil` setting defaults to `TRUE`.

Main story route:

1. Enter the Forest with `F` and look for a fight with `L`. Win an ordinary monster battle and finish its usual Continue prompt; the observe binding counts the victory in `forest_wins` before `knight` is offered. In `knight`, press `P` to promise delivery (sets `sworn`, gives `dispatch`, stamps `oath-sworn`), `T` to take it silently (gives `dispatch`, sets `sworn`), or `L`/Enter to leave.
2. Return to Town with `R` from the Forest menu. Because `meet-vell` uses `FROM FOREST`, Vell waits on a Forest return: press `H` to hand over the dispatch, `A` to enter `bargain`, `R` to enter `read`, or `W`/Enter to walk away. In `bargain`, `P` trades the dispatch for the pin and `G` hands it over for nothing; `B` returns to Vell with `BACK`; `W` keeps the dispatch. In `read`, `H` hands over the dispatch, `B` burns it, `K` keeps it, `R` returns to Vell with `BACK`, and `W` steps back.
3. The ranger and Vell normally use both daily offers. On a later game day, make another Forest trip and return to Town. A free handover earns the pin offer (`hart-gift`); accept with `A` or decline with `D`. A paid bargain already gave you the pin.
4. Carrying a pin? Accept the `wear-pin` offer on a Town arrival and press `O` to fasten it and complete the oath; the pin stays as a keepsake and the oath letter is delivered to your mailbox. Press `N`/Enter to wait. On ANSI and structured prompt clients the Town shortcut `J` opens `oath` directly and bypasses the automatic offer budget; press `O` then Enter.
5. Kept the dispatch after reading it? On a later day press `G` in `confession` to give it to the ranger's son, or `W`/Enter to wait. Burned the dispatch? Press `N` in `nod` to return the nod, or `W`/Enter to walk on.

Well and side routes:

6. In Town press `U` to enter `well` (the command has a Town landmark and returns to `well` after actions). Press `R` to answer the riddle; type `oath` (or `the oath`) and Enter for `10` gold, or type a wrong word to see the fail text and redraw (an empty line redraws with no effect). Press `L` to spend `3` gold and light a lantern while fewer than `6` burn, pressing Enter after the result. Press `C` after at least one lantern burns to claim the Well Keeper's cup with `@claim`, pressing Enter after the result. Press `B` to leave the charm beacon while you have no outstanding beacon, pressing Enter after the result. Press `W` to leave the well.
7. After lighting a lantern, leave Town for the Forest with `F` to receive the `well-blessing` observe effect (`5` gold once per day, `TO FOREST`). While a beacon from this mod is outstanding, your stats show the waiting-charm line. Enter the Red Dragon Inn with `I` after lighting a lantern to receive the `bard-song` offer: `L` listens, `B` buys a round for `3` gold, and `D`/Enter drinks in silence.
8. To receive another player's charm, have a different account and character slot light a lantern and press `B` at the well, or create a beacon with god mode or test code. A different player entering Town with no charm and no own beacon is offered `traveler`; `T` takes the `charm` token and stamps `traveler-met`, and `L` or Enter leaves the beacon outstanding for someone else.
9. In the Forest press `C` to enter `camp` (the command has a Forest landmark, supports all three display modes, and returns to `camp` after actions). `F` challenges the Hollow Stag after a `Y` confirmation; Enter or `N` stands down. Winning costs one Forest fight, stamps `stag-felled`, and gives `25` gold; losing or escaping leaves the fight unclaimed. `N` answers the number riddle with `8` for `10` gold and stamp `camp-friend`; a wrong number shows the fail text. `P` stores a pledge from `0` through `6` into `pledge`; an out-of-range answer fails, and once a positive pledge is stored the option hides. `T` searches the hollow tree only for a `thief` class character, giving `15` gold once. `L` exits to the Forest menu, and `R` returns to Town.

Check character stats for the carried-item rows, the pack usage line, the guarded story lines, and up to `110` achievement points. Daily news in Town adds the lantern line after one lantern burns and the Well Keeper line after the claim. ANSI shows the well's ANSI header when the terminal has room for its rows plus `8` and columns plus `2`; RIP shows the custom tall panel for `well` and stock `W1` windows for other scenes; structured clients receive WebP illustrations, headings, lines, choices, default keys and sound cues.

### Check every ending

The compiler checks that each ordinary item, including a token, has a `@takeitem` somewhere or a `KEEPSAKE` reason. It cannot prove that players can reach that choice. Play every branch, including declining a reward, filling the mod and realm pack budgets, changing display modes, and returning after the daily limit resets. Check the actual item map at completion. Give any required menu action a second route through an automatic offer if the menu is unavailable in RIP. Reserve `KEEPSAKE` for an intentional lasting benefit and document what it does.
