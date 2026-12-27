import Ajv, { type ValidateFunction } from 'ajv';
import schema from './manifest.schema.json';
import {
    GRANTS, MAX_BEACON_NOTE, MAX_GOLD_EFFECT, MAX_LETTER_BODY, MAX_LETTER_SUBJECT,
    PLAYER_CLASSES, PLAYER_FLAGS, PLAYER_STATS, hookEntry,
} from './Contract';
import type {
    Condition, Effect, Grant, ModAsk, ModConfig, ModLandmark, ModManifest, ModScalar, ModSelection, ModSettingField,
} from './Contract';
import { displaySceneLine } from './ScenePresentation';
import { usesHolderToken, validateSubstitutions } from './Substitute';

const ID = schema.$id;
export const MAX_TEXT_BYTES = 256 * 1024;
const ajv = new Ajv({ ownProperties: true, strictRequired: false });
const validateManifest = ajv.compile<ModManifest>(schema);
const validateConfig = ajv.compile<ModConfig>({ $ref: ID + '#/definitions/config' });

export class ManifestError extends Error {
    constructor(readonly location: string, readonly reason: string) {
        super(location + ': ' + reason);
    }
}

function fail(location: string, message: string): never {
    throw new ManifestError(location, message);
}

function validateText(manifest: ModManifest, text: string, location: string, allowPlayerTokens = true): void {
    const issue = validateSubstitutions(text, {
        allowPlayerTokens,
        stamps: manifest.stamps ?? [],
        label: allowPlayerTokens ? 'Mod' : 'News',
    });
    if (issue) fail(location, issue);
}

/** Plain authored text cannot carry LORD color codes or control characters. */
function validatePlainText(text: string, location: string): void {
    // eslint-disable-next-line no-control-regex
    if (/[`\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) {
        fail(location, 'Text must not contain backticks or control characters');
    }
}

/** JSON.parse checks syntax. This pass preserves enough structure to catch duplicate keys. */
function parseJson(source: string, input: string): unknown {
    if (Buffer.byteLength(input) > MAX_TEXT_BYTES) fail(source, 'JSON exceeds 256 KiB');

    let value: unknown;
    try {
        value = JSON.parse(input) as unknown;
    } catch (error) {
        fail(source, error instanceof Error ? error.message : 'Invalid JSON');
    }

    const stack: (Set<string> | null)[] = [];
    const tokens = /"(?:[^"\\]|\\[\s\S])*"|[{}[\]]/g;
    for (const match of input.matchAll(tokens)) {
        const token = match[0];
        if (token === '{' || token === '[') {
            stack.push(token === '{' ? new Set() : null);
            if (stack.length > 40) fail(source, 'JSON nesting exceeds 40 levels');
        } else if (token === '}' || token === ']') {
            stack.pop();
        } else if (stack.at(-1) && /^\s*:/.test(input.slice(match.index + token.length))) {
            const key = JSON.parse(token) as string;
            const keys = stack.at(-1);
            if (keys?.has(key)) fail(source, 'Duplicate JSON property ' + JSON.stringify(key));
            keys?.add(key);
        }
    }
    return value;
}

function decode<T>(validate: ValidateFunction<T>, source: string, parsed: unknown): T {
    if (!validate(parsed)) {
        // A oneOf failure can include several mismatched alternatives.
        const errors = validate.errors ?? [];
        const best = errors.reduce<typeof errors[number] | undefined>(
            (current, error) => !current || error.instancePath.length >= current.instancePath.length ? error : current,
            undefined,
        );
        const extra = best?.keyword === 'additionalProperties'
            ? ' (' + String(best.params.additionalProperty) + ')' : '';
        fail(source + (best?.instancePath ?? ''), (best?.message ?? 'Invalid JSON document') + extra);
    }
    return parsed;
}

function hasValue(field: ModSettingField, value: ModScalar): boolean {
    if (field.type === 'boolean') return typeof value === 'boolean';
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    if (field.type === 'integer' && !Number.isInteger(value)) return false;
    return value >= field.min && value <= field.max;
}

function own<T>(record: Record<string, T> | undefined, key: string): T | undefined {
    return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

function conditionGrants(condition: Condition, used: Set<Grant>): void {
    if ('all' in condition) {
        for (const child of condition.all) conditionGrants(child, used);
    } else if ('any' in condition) {
        for (const child of condition.any) conditionGrants(child, used);
    } else if ('not' in condition) {
        conditionGrants(condition.not, used);
    } else if ('field' in condition || 'stamp' in condition) {
        used.add('state.self');
    } else if ('world' in condition || 'claimed' in condition || 'beacon' in condition) {
        used.add('world');
    } else if ('item' in condition || 'canCarry' in condition) {
        used.add('items.self');
    }
}

function effectGrants(effect: Effect, used: Set<Grant>): void {
    if ('give' in effect || 'take' in effect) used.add('items.self');
    else if ('set' in effect || 'increment' in effect || 'stamp' in effect) used.add('state.self');
    else if ('world' in effect || 'claim' in effect || 'beacon' in effect) used.add('world');
}

function containsHolderToken(value: unknown): boolean {
    if (typeof value === 'string') return usesHolderToken(value);
    if (Array.isArray(value)) return value.some(containsHolderToken);
    if (value !== null && typeof value === 'object') {
        return Object.values(value as Record<string, unknown>).some(containsHolderToken);
    }
    return false;
}

/** Derive the capability grants from declarations and references in stable order. */
function deriveGrants(manifest: ModManifest): Grant[] {
    const used = new Set<Grant>();
    if (Object.keys(manifest.scenes ?? {}).length > 0) used.add('scene');
    if (Object.keys(manifest.state ?? {}).length > 0 || (manifest.stamps?.length ?? 0) > 0) used.add('state.self');
    if (Object.keys(manifest.world ?? {}).length > 0 || (manifest.news?.length ?? 0) > 0
        || containsHolderToken(manifest)) used.add('world');
    if (Object.keys(manifest.items ?? {}).length > 0) used.add('items.self');
    if (Object.keys(manifest.enemies ?? {}).length > 0) used.add('combat');
    for (const entry of manifest.stats ?? []) {
        if (entry.when) conditionGrants(entry.when, used);
        if ('item' in entry) used.add('items.self');
    }
    for (const line of manifest.news ?? []) {
        if (line.when) conditionGrants(line.when, used);
    }
    for (const achievement of manifest.achievements ?? []) conditionGrants(achievement.when, used);
    for (const hook of manifest.hooks ?? []) {
        if (hook.kind === 'offer' || hook.kind === 'receive') used.add('scene');
        if (hook.when) conditionGrants(hook.when, used);
        if (hook.kind === 'observe') for (const effect of hook.effects) effectGrants(effect, used);
    }
    for (const command of manifest.commands ?? []) {
        used.add('scene');
        used.add('menu');
        if (command.when) conditionGrants(command.when, used);
    }
    for (const scene of Object.values(manifest.scenes ?? {})) {
        for (const choice of scene.choices) {
            if (choice.when) conditionGrants(choice.when, used);
            if ('fight' in choice && choice.fight) used.add('combat');
            if ('effects' in choice) for (const effect of choice.effects) effectGrants(effect, used);
        }
    }
    return GRANTS.filter(grant => used.has(grant));
}

function validatePlayerCondition(condition: Condition, location: string): void {
    const raw = condition as unknown as Record<string, unknown>;
    const subject = raw.player;
    if (subject === 'class') {
        if ('min' in raw || 'max' in raw || !('eq' in raw)) {
            fail(location, 'Player class condition requires only eq');
        }
        if (typeof raw.eq !== 'string' || !(PLAYER_CLASSES as readonly string[]).includes(raw.eq)) {
            fail(location, 'Unknown player class');
        }
        return;
    }
    if (subject === 'married' || subject === 'sex'
        || (typeof subject === 'string' && (PLAYER_FLAGS as readonly string[]).includes(subject))) {
        if ('min' in raw || 'max' in raw || !('eq' in raw)) {
            fail(location, 'Player ' + subject + ' condition requires only eq');
        }
        if (subject === 'sex') {
            if (raw.eq !== 'M' && raw.eq !== 'F') fail(location, 'Unknown player sex');
        } else if (typeof raw.eq !== 'boolean') {
            fail(location, 'Player ' + subject + ' condition requires a boolean eq');
        }
        return;
    }
    if (typeof subject !== 'string' || !(PLAYER_STATS as readonly string[]).includes(subject)) {
        fail(location, 'Unknown player stat');
    }
    if ('eq' in raw) fail(location, 'Player stat condition uses min or max, not eq');
    const hasMin = 'min' in raw;
    const hasMax = 'max' in raw;
    if (!hasMin && !hasMax) fail(location, 'Player stat condition requires min or max');
    const min = raw.min;
    const max = raw.max;
    if (hasMin && (typeof min !== 'number' || !Number.isInteger(min))) {
        fail(location, 'Player stat min must be an integer');
    }
    if (hasMax && (typeof max !== 'number' || !Number.isInteger(max))) {
        fail(location, 'Player stat max must be an integer');
    }
    if (hasMin && hasMax && typeof min === 'number' && typeof max === 'number' && min > max) {
        fail(location, 'Player stat minimum exceeds maximum');
    }
}

function validateCondition(
    manifest: ModManifest, condition: Condition, location: string, depth = 1, sharedOnly = false,
): void {
    if (depth > 8) fail(location, 'Condition tree exceeds eight levels');
    if (sharedOnly && !('all' in condition || 'any' in condition || 'not' in condition
        || 'world' in condition || 'claimed' in condition || 'day' in condition || 'setting' in condition)) {
        fail(location, 'News conditions cannot use player-specific references '
            + '(only &world, &claimed, &day and &config are allowed)');
    }
    if ('all' in condition || 'any' in condition) {
        for (const child of 'all' in condition ? condition.all : condition.any) {
            validateCondition(manifest, child, location, depth + 1, sharedOnly);
        }
    } else if ('not' in condition) {
        validateCondition(manifest, condition.not, location, depth + 1, sharedOnly);
    } else if ('world' in condition) {
        const counter = own(manifest.world, condition.world);
        if (!counter) fail(location, 'Unknown world counter ' + condition.world);
        if ('eq' in condition) {
            if (!hasValue(counter, condition.eq)) {
                fail(location, 'Invalid comparison with &world.' + condition.world);
            }
        } else {
            const bound = 'gte' in condition ? condition.gte
                : 'lte' in condition ? condition.lte
                    : 'gt' in condition ? condition.gt : condition.lt;
            if (!Number.isInteger(bound)) fail(location, 'World comparison bound must be an integer');
        }
    } else if ('claimed' in condition) {
        if (!manifest.stamps?.includes(condition.claimed)) fail(location, 'Unknown stamp ' + condition.claimed);
    } else if ('beacon' in condition) {
        // A beacon condition checks the current character's own beacon for this mod.
    } else if ('field' in condition) {
        const field = own(manifest.state, condition.field);
        if (!field) fail(location, 'Invalid comparison with ' + condition.field);
        if ('eq' in condition) {
            if (!hasValue(field, condition.eq)) fail(location, 'Invalid comparison with ' + condition.field);
        } else {
            if (field.type !== 'integer') {
                fail(location, 'Range comparison requires an integer state field (' + condition.field + ' is boolean)');
            }
            const bound = 'gte' in condition ? condition.gte
                : 'lte' in condition ? condition.lte
                    : 'gt' in condition ? condition.gt : condition.lt;
            if (!Number.isInteger(bound)) fail(location, 'State comparison bound must be an integer');
        }
    } else if ('setting' in condition) {
        const field = own(manifest.settings, condition.setting);
        if (!field) fail(location, 'Unknown setting ' + condition.setting);
        if ('eq' in condition) {
            if (!hasValue(field, condition.eq)) {
                fail(location, 'Invalid comparison with &config.' + condition.setting);
            }
        } else {
            if (field.type === 'boolean') {
                fail(location, 'Range comparison requires a numeric setting (&config.'
                    + condition.setting + ' is boolean)');
            }
            const bound = 'gte' in condition ? condition.gte
                : 'lte' in condition ? condition.lte
                    : 'gt' in condition ? condition.gt : condition.lt;
            if (!Number.isFinite(bound) || (field.type === 'integer' && !Number.isInteger(bound))) {
                fail(location, 'Setting comparison bound must be a valid number');
            }
        }
    } else if ('day' in condition) {
        const { min, max } = condition.day;
        if (min === undefined && max === undefined) fail(location, 'Day condition requires min or max');
        if (min !== undefined && !Number.isInteger(min)) fail(location, 'Day bound must be an integer');
        if (max !== undefined && !Number.isInteger(max)) fail(location, 'Day bound must be an integer');
        if (min !== undefined && max !== undefined && min > max) {
            fail(location, 'Day minimum exceeds maximum');
        }
    } else if ('stamp' in condition) {
        if (!manifest.stamps?.includes(condition.stamp)) fail(location, 'Unknown stamp ' + condition.stamp);
    } else if ('player' in condition) {
        validatePlayerCondition(condition, location);
    } else {
        const item = 'item' in condition ? condition.item : condition.canCarry;
        if (!own(manifest.items, item)) fail(location, 'Unknown item ' + item);
    }
}

function validateEffect(manifest: ModManifest, effect: Effect, location: string): void {
    if ('give' in effect || 'take' in effect) {
        const id = 'give' in effect ? effect.give : effect.take;
        const item = own(manifest.items, id);
        if (!item || effect.qty > item.stack) fail(location, 'Invalid quantity or unknown item ' + id);
    } else if ('gold' in effect) {
        const amount = effect.gold;
        if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > MAX_GOLD_EFFECT) {
            fail(location, 'Gold amount must be an integer from 1 through ' + MAX_GOLD_EFFECT);
        }
    } else if ('letter' in effect) {
        const subjectLength = Array.from(effect.letter.subject).length;
        const bodyLength = Array.from(effect.letter.body).length;
        if (subjectLength < 1 || subjectLength > MAX_LETTER_SUBJECT) {
            fail(location + '/letter/subject',
                'Letter subject must be 1 through ' + MAX_LETTER_SUBJECT + ' characters');
        }
        if (bodyLength < 1 || bodyLength > MAX_LETTER_BODY) {
            fail(location + '/letter/body',
                'Letter body must be 1 through ' + MAX_LETTER_BODY + ' characters');
        }
        validatePlainText(effect.letter.subject, location + '/letter/subject');
        validatePlainText(effect.letter.body, location + '/letter/body');
        validateText(manifest, effect.letter.subject, location + '/letter/subject');
        validateText(manifest, effect.letter.body, location + '/letter/body');
    } else if ('stamp' in effect) {
        if (!manifest.stamps?.includes(effect.stamp)) fail(location, 'Unknown stamp ' + effect.stamp);
    } else if ('world' in effect) {
        if (!own(manifest.world, effect.world)) fail(location, 'Unknown world counter ' + effect.world);
        if (!Number.isInteger(effect.by)) fail(location, 'World change must be an integer');
    } else if ('claim' in effect) {
        if (!manifest.stamps?.includes(effect.claim)) fail(location, 'Unknown stamp ' + effect.claim);
    } else if ('beacon' in effect) {
        const noteLength = Array.from(effect.beacon).length;
        if (noteLength < 1 || noteLength > MAX_BEACON_NOTE) {
            fail(location + '/beacon', 'Beacon note must be 1 through ' + MAX_BEACON_NOTE + ' characters');
        }
        validatePlainText(effect.beacon, location + '/beacon');
        validateText(manifest, effect.beacon, location + '/beacon');
    } else if ('increment' in effect) {
        if (own(manifest.state, effect.increment)?.type !== 'integer') {
            fail(location, 'Increment requires an integer state field');
        }
    } else {
        const field = own(manifest.state, effect.set);
        if (!field || !hasValue(field, effect.value)) fail(location, 'Invalid assignment to ' + effect.set);
    }
}

function validateAsk(manifest: ModManifest, ask: ModAsk, location: string): void {
    validateText(manifest, ask.question, location + '/question');
    if (ask.fail !== undefined) validateText(manifest, ask.fail, location + '/fail');
    const match = ask.match ?? [];
    if (match.length > 8) fail(location + '/match', 'MATCH accepts at most eight answers');
    if (ask.number) {
        if (match.length === 0 && ask.store === undefined) {
            fail(location, 'A NUMBER question requires MATCH or STORE');
        }
        for (const answer of match) {
            if (!/^-?\d+$/.test(answer)) {
                fail(location + '/match', 'MATCH answers must be integers for a NUMBER question');
            }
        }
        if (ask.store !== undefined) {
            const field = own(manifest.state, ask.store);
            if (!field || field.type !== 'integer') {
                fail(location + '/store', 'STORE requires a declared integer state field');
            }
        }
    } else {
        if (ask.store !== undefined) fail(location + '/store', 'STORE requires NUMBER');
        if (match.length === 0) fail(location + '/match', 'A text question requires at least one MATCH answer');
    }
}

const LANDMARK_MENUS = ['town.menu', 'forest.menu', 'darkcloak.menu'] as const;

function validateLandmark(menu: string, landmark: ModLandmark, location: string): void {
    if (!(LANDMARK_MENUS as readonly string[]).includes(menu)) {
        fail(location, 'Landmarks require a painted menu (town.menu, forest.menu or darkcloak.menu)');
    }
    for (const value of [landmark.x, landmark.y, landmark.w, landmark.h]) {
        if (!Number.isFinite(value) || Math.abs(value * 10 - Math.round(value * 10)) > 1e-9) {
            fail(location, 'Landmark coordinates allow at most one decimal');
        }
        if (value < 0 || value > 100) fail(location, 'Landmark coordinates must be from 0 through 100');
    }
    if (landmark.w <= 0 || landmark.h <= 0) fail(location, 'Landmark width and height must be above zero');
    if (Math.round(landmark.x * 10) + Math.round(landmark.w * 10) > 1000
        || Math.round(landmark.y * 10) + Math.round(landmark.h * 10) > 1000) {
        fail(location, 'Landmark rectangle must lie inside 0 through 100');
    }
}

function validateScenes(manifest: ModManifest, source: string): Set<string> {
    const scenes = manifest.scenes ?? {};
    const lengths = new Map<string, number>();
    const visiting = new Set<string>();
    const taken = new Set<string>();

    function visit(id: string): number {
        const location = source + '/scenes/' + id;
        const scene = own(scenes, id);
        if (!scene) fail(location, 'Unknown scene ' + id);
        if (visiting.has(id)) fail(location, 'Scene cycle');
        const cached = lengths.get(id);
        if (cached !== undefined) return cached;

        visiting.add(id);
        if (scene.text.length + (scene.heading !== undefined ? 1 : 0) > 12) {
            fail(location + (scene.heading !== undefined ? '/heading' : ''),
                'Scene heading and text exceed twelve lines');
        }
        if (scene.heading !== undefined) validateText(manifest, scene.heading, location + '/heading');
        if (scene.artwork?.alt !== undefined) validateText(manifest, scene.artwork.alt, location + '/artwork/alt');
        for (const [index, line] of scene.text.entries()) {
            const lineLocation = location + '/text/' + index;
            if (typeof line === 'string') {
                validateText(manifest, line, lineLocation);
            } else if ('spans' in line) {
                if (line.spans.reduce((length, span) => length + [...span.text].length, 0) > 200) {
                    fail(lineLocation, 'Formatted line exceeds 200 characters');
                }
                for (const span of line.spans) validateText(manifest, span.text, lineLocation);
            } else if ('any' in line) {
                for (const variant of line.any) {
                    validateText(manifest, variant, lineLocation);
                    try {
                        displaySceneLine(variant);
                    } catch (error) {
                        fail(lineLocation, error instanceof Error ? error.message : 'Invalid display line');
                    }
                }
            }
        }
        const keys = new Set<string>();
        let remaining = 0;
        for (const choice of scene.choices) {
            const choiceLocation = location + '/choices/' + choice.key;
            if (keys.has(choice.key)) fail(choiceLocation, 'Duplicate key');
            keys.add(choice.key);
            validateText(manifest, choice.label, choiceLocation);
            if (choice.when) validateCondition(manifest, choice.when, choiceLocation + '/when');
            if ('fight' in choice && choice.fight) {
                if ('ask' in choice && choice.ask) {
                    fail(choiceLocation + '/fight', '@battle is not allowed in an ASK option');
                }
                if (!own(manifest.enemies, choice.fight)) fail(choiceLocation + '/fight', 'Unknown enemy ' + choice.fight);
            }
            if ('next' in choice) {
                if (!own(scenes, choice.next)) fail(choiceLocation, 'Unknown scene ' + choice.next);
                remaining = Math.max(remaining, visit(choice.next));
            } else if ('effects' in choice) {
                validateText(manifest, choice.result, choiceLocation + '/result');
                if (choice.ask) validateAsk(manifest, choice.ask, choiceLocation + '/ask');
                for (const effect of choice.effects) {
                    validateEffect(manifest, effect, choiceLocation);
                    if ('take' in effect) taken.add(effect.take);
                }
            }
        }
        const defaultChoice = scene.choices.find(choice => choice.key === scene.default);
        if (!defaultChoice || defaultChoice.when || !('end' in defaultChoice)) {
            if (defaultChoice && 'ask' in defaultChoice) {
                fail(location + '/default', 'An ASK option cannot be the menu default');
            }
            fail(location + '/default', 'Default must end without effects and be unconditional');
        }
        visiting.delete(id);
        const length = remaining + 1;
        if (length > 8) fail(location, 'Scene path exceeds eight nodes');
        lengths.set(id, length);
        return length;
    }

    for (const id of Object.keys(scenes)) visit(id);
    return taken;
}

/** Compiled Lady 2.0 definitions must pass all shape and reference checks. */
export function validateDefinition(source: string, definition: unknown): ModManifest {
    const manifest = decode(validateManifest, source, definition);
    for (const section of ['state', 'settings'] as const) {
        for (const [id, field] of Object.entries(manifest[section] ?? {})) {
            const location = source + '/' + section + '/' + id;
            if (field.type !== 'boolean') {
                if (!Number.isFinite(field.min) || !Number.isFinite(field.max) || !Number.isFinite(field.default)) {
                    fail(location, 'Field bounds must be finite numbers');
                }
                if (field.min > field.max) fail(location, 'Field minimum exceeds maximum');
            }
            if (!hasValue(field, field.default)) fail(location, 'Default outside field bounds');
        }
    }
    for (const [id, counter] of Object.entries(manifest.world ?? {})) {
        const location = source + '/world/' + id;
        if (counter.type !== 'integer' || !Number.isInteger(counter.min)
            || !Number.isInteger(counter.max) || !Number.isInteger(counter.default)) {
            fail(location, 'World bounds must be integers');
        }
        if (counter.min > counter.max) fail(location, 'World minimum exceeds maximum');
        if (counter.default < counter.min || counter.default > counter.max) {
            fail(location, 'World default outside bounds');
        }
    }
    validateText(manifest, manifest.title, source + '/title');
    for (const [id, item] of Object.entries(manifest.items ?? {})) {
        validateText(manifest, item.name, source + '/items/' + id);
        if (item.keepsake !== undefined) validateText(manifest, item.keepsake, source + '/items/' + id);
    }
    for (const [index, achievement] of (manifest.achievements ?? []).entries()) {
        validateText(manifest, achievement.name, source + '/achievements/' + index);
        if (achievement.description !== undefined) {
            validateText(manifest, achievement.description, source + '/achievements/' + index);
        }
    }
    for (const [index, entry] of (manifest.stats ?? []).entries()) {
        if ('text' in entry) validateText(manifest, entry.text, source + '/stats/' + index);
    }
    for (const [index, line] of (manifest.news ?? []).entries()) {
        const location = source + '/news/' + index;
        validateText(manifest, line.text, location, false);
        if (line.when) validateCondition(manifest, line.when, location + '/when', 1, true);
    }
    for (const command of manifest.commands ?? []) {
        validateText(manifest, command.label, source + '/commands/' + command.id);
    }
    for (const [id, enemy] of Object.entries(manifest.enemies ?? {})) {
        validateText(manifest, enemy.name, source + '/enemies/' + id + '/name');
        validateText(manifest, enemy.weapon, source + '/enemies/' + id + '/weapon');
        validateText(manifest, enemy.death, source + '/enemies/' + id + '/death');
    }
    const taken = validateScenes(manifest, source);
    const ids = new Set<string>();
    for (const binding of manifest.hooks ?? []) {
        const location = source + '/hooks/' + binding.id;
        if (ids.has(binding.id)) fail(location, 'Duplicate binding ID');
        ids.add(binding.id);
        const entry = hookEntry(binding.on);
        if ((binding.kind === 'offer' || binding.kind === 'receive') && entry?.observeOnly) {
            fail(location, 'Hook ' + binding.on + ' is observe only and cannot '
                + (binding.kind === 'offer' ? 'offer scenes' : 'receive beacons'));
        }
        if (binding.place !== undefined && entry && !entry.boundary) {
            fail(location, 'Hook ' + binding.on + ' does not accept an origin or destination filter');
        }
        if (binding.when) validateCondition(manifest, binding.when, location);
        if (binding.kind === 'offer') {
            if (!own(manifest.scenes, binding.offer)) fail(location, 'Unknown scene ' + binding.offer);
            if (typeof binding.chancePercent === 'object') {
                const field = own(manifest.settings, binding.chancePercent.setting);
                if (!field || (field.type !== 'integer' && field.type !== 'number')
                    || field.min < 0 || field.max > 100) {
                    fail(location, 'Chance setting must be a number bounded from 0 through 100');
                }
            }
        } else if (binding.kind === 'receive') {
            if (!own(manifest.scenes, binding.scene)) fail(location, 'Unknown scene ' + binding.scene);
        } else {
            for (const effect of binding.effects) {
                validateEffect(manifest, effect, location);
                if ('take' in effect) taken.add(effect.take);
            }
        }
    }
    for (const binding of manifest.commands ?? []) {
        const location = source + '/commands/' + binding.id;
        if (ids.has(binding.id)) fail(location, 'Duplicate binding ID');
        ids.add(binding.id);
        if (binding.when) validateCondition(manifest, binding.when, location);
        if (binding.landmark) validateLandmark(binding.on, binding.landmark, location + '/landmark');
        if (!own(manifest.scenes, binding.scene)) fail(location, 'Unknown scene ' + binding.scene);
    }
    for (const [id, item] of Object.entries(manifest.items ?? {})) {
        if (!taken.has(id) && !item.keepsake) {
            fail(source + '/items/' + id, 'Item ' + id + ' needs a take effect or keepsake reason');
        }
    }
    const achievementIds = new Set<string>();
    for (const [index, achievement] of (manifest.achievements ?? []).entries()) {
        const location = source + '/achievements/' + index;
        if (achievementIds.has(achievement.id)) fail(location, 'Duplicate achievement ID');
        achievementIds.add(achievement.id);
        validateCondition(manifest, achievement.when, location);
    }
    for (const [index, entry] of (manifest.stats ?? []).entries()) {
        const location = source + '/stats/' + index;
        if (entry.when) validateCondition(manifest, entry.when, location);
        if ('item' in entry && !own(manifest.items, entry.item)) fail(location, 'Unknown item ' + entry.item);
    }
    manifest.grants = deriveGrants(manifest);
    return freezeJson(manifest);
}

function freezeJson<T>(value: T): T {
    if (value !== null && typeof value === 'object') {
        for (const child of Object.values(value as Record<string, unknown>)) freezeJson(child);
        Object.freeze(value);
    }
    return value;
}

export function compileConfig(source: string, input: string): ModConfig {
    const config = decode(validateConfig, source, parseJson(source, input));
    const paths = new Set<string>();
    for (const entry of config.mods) {
        if (paths.has(entry.path)) fail(source, 'Multiple selections for ' + JSON.stringify(entry.path));
        paths.add(entry.path);
    }
    return freezeJson(config);
}

export function resolveSettings(
    manifest: ModManifest, selected: ModSelection, source: string,
): Readonly<Record<string, ModScalar>> {
    const resolved = Object.fromEntries(Object.entries(manifest.settings ?? {}).map(([key, field]) => [key, field.default]));
    for (const [key, value] of Object.entries(selected.settings ?? {})) {
        const field = own(manifest.settings, key);
        if (!field || !hasValue(field, value)) fail(source + '/settings/' + key, 'Unknown setting or value outside bounds');
        resolved[key] = value;
    }
    return Object.freeze(resolved);
}
