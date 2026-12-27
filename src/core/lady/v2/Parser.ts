import {
    MAX_BEACON_NOTE, MAX_GOLD_EFFECT, MAX_LETTER_BODY, MAX_LETTER_SUBJECT, MAX_NEWS_LINES, MAX_NEWS_TEXT,
    MAX_WORLD_COUNTERS, PLACES, PLAYER_STATS, RIP_PANELS, SCENE_SOUNDS,
    hookEntry, type Effect, type ModLandmark, type SceneLine,
} from '../../mods/Contract';
import { displaySceneLine } from '../../mods/ScenePresentation';
import { condition } from './Conditions';
import { Line } from './Source';

type Fields = Record<string, unknown>;

function displayText(line: Line, text: string): SceneLine {
    try {
        return displaySceneLine(text);
    } catch (error) {
        return line.fail(error instanceof Error ? error.message : 'Invalid display line');
    }
}

function guard(line: Line): Fields {
    return line.accept('WHEN') ? { when: condition(line) } : {};
}

function variable(line: Line): string {
    const field = line.word();
    if (!/^&quest\.[a-z][a-z0-9_-]*$/.test(field)) line.fail('Only &quest fields can be assigned');
    return field.slice(7);
}

/** Plain authored letter and beacon text cannot carry LORD color codes or control characters. */
function plainText(line: Line, text: string, column: number): void {
    // eslint-disable-next-line no-control-regex
    if (/[`\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text)) {
        line.fail('Text must not contain backticks or control characters', column);
    }
}

function effect(line: Line): Effect {
    switch (line.word().toLowerCase()) {
        case '@stamp': return { stamp: line.word() };
        case '@giveitem': return { give: line.word(), qty: line.numeric() };
        case '@takeitem': return { take: line.word(), qty: line.numeric() };
        case '@set': {
            const set = variable(line);
            line.expect('TO');
            return { set, value: line.scalar() };
        }
        case '@increment': {
            const increment = variable(line);
            line.expect('BY');
            return { increment, by: line.numeric() };
        }
        case '@givegold':
        case '@takegold': {
            const take = line.name === '@takegold';
            const column = line.column;
            const amount = line.numeric();
            if (!Number.isInteger(amount) || amount < 1 || amount > MAX_GOLD_EFFECT) {
                return line.fail('Gold amount must be an integer from 1 through ' + MAX_GOLD_EFFECT, column);
            }
            return { gold: take ? -amount : amount };
        }
        case '@letter': {
            const subjectColumn = line.column;
            const subject = line.text();
            const bodyColumn = line.column;
            const body = line.text();
            const subjectLength = Array.from(subject).length;
            const bodyLength = Array.from(body).length;
            if (subjectLength < 1 || subjectLength > MAX_LETTER_SUBJECT) {
                return line.fail('Letter subject must be 1 through ' + MAX_LETTER_SUBJECT + ' characters', subjectColumn);
            }
            if (bodyLength < 1 || bodyLength > MAX_LETTER_BODY) {
                return line.fail('Letter body must be 1 through ' + MAX_LETTER_BODY + ' characters', bodyColumn);
            }
            plainText(line, subject, subjectColumn);
            plainText(line, body, bodyColumn);
            return { letter: { subject, body } };
        }
        case '@addworld': {
            const world = line.word();
            line.expect('BY');
            const byColumn = line.column;
            const by = line.numeric();
            if (!Number.isInteger(by)) return line.fail('World change must be an integer', byColumn);
            return { world, by };
        }
        case '@claim': return { claim: line.word() };
        case '@beacon': {
            const column = line.column;
            const note = line.text();
            const length = Array.from(note).length;
            if (length < 1 || length > MAX_BEACON_NOTE) {
                return line.fail('Beacon note must be 1 through ' + MAX_BEACON_NOTE + ' characters', column);
            }
            plainText(line, note, column);
            return { beacon: note };
        }
        default: return line.fail('Expected an effect or @result, found ' + line.name);
    }
}

function enemyStat(line: Line): number | { stat: string; multiplier: number; offset: number } {
    if (line.quoted || !line.peek()) line.fail('Expected an enemy stat or expression');

    function statRef(): string {
        const column = line.column;
        const ref = line.word();
        const [scope, stat, ...extra] = ref.split('.');
        if (scope.toLowerCase() !== '&player' || !stat || extra.length) line.fail('Expected &player.<stat>', column);
        if (!(PLAYER_STATS as readonly string[]).includes(stat)) line.fail('Unknown player stat ' + stat, column);
        return stat;
    }

    function offset(): number {
        if (line.accept('+')) return line.numeric();
        if (line.accept('-')) return -line.numeric();
        return 0;
    }

    if (line.peek()!.startsWith('&player.')) {
        const stat = statRef();
        const multiplier = line.accept('*') ? line.numeric() : 1;
        return { stat, multiplier, offset: offset() };
    }
    const value = line.numeric();
    if (!line.accept('*')) return value;
    const stat = statRef();
    return { stat, multiplier: value, offset: offset() };
}

/** Builds untrusted API 1 data. The shared manifest validator owns types and limits. */
export class Parser {
    private index = 0;
    private readonly locations = new Map<string, Line>();
    private readonly definition: Fields = { api: 1 };
    private readonly ids = new Set<string>();

    constructor(private lines: Line[]) {}

    private peek(): string { return this.lines[this.index]?.name ?? ''; }

    private take(name?: string): Line {
        const line = this.lines[this.index++];
        if (!line) return this.lines[this.lines.length - 1].fail('Unexpected end of file, expected ' + (name ?? 'directive'));
        if (name) line.expect(name);
        return line;
    }

    private singleton(line: Line, path: string): void {
        if (this.locations.has(path)) line.fail('Duplicate ' + path);
        this.locations.set(path, line);
    }

    location(path: string): Line {
        while (!this.locations.has(path) && path) path = path.slice(0, Math.max(0, path.lastIndexOf('/')));
        return this.locations.get(path) ?? this.lines[0];
    }

    parse(): Fields {
        const version = this.take('@verreq');
        version.expect('500');
        version.finish();
        const install = this.take('@#INSTALL');
        install.finish();
        this.locations.set('', install);
        const scenes: Record<string, Fields> = {};
        while (this.index < this.lines.length && !this.peek().startsWith('@#')) this.declaration(this.take());
        for (const field of ['title', 'id', 'version', 'stateVersion']) {
            if (!Object.hasOwn(this.definition, field)) install.fail('Missing install field ' + field);
        }
        while (this.index < this.lines.length) {
            const line = this.take();
            const id = line.word().slice(2).toLowerCase();
            if (!line.name.startsWith('@#') || id === 'install') line.fail('Expected a new scene section');
            line.finish();
            this.singleton(line, '/scenes/' + id);
            if (!/^[a-z][a-z0-9_-]*$/.test(id)) line.fail('Invalid scene ID ' + id);
            scenes[id] = this.scene('/scenes/' + id);
        }
        if (Object.keys(scenes).length) this.definition.scenes = scenes;
        return this.definition;
    }

    private append(field: string, value: unknown, line: Line): void {
        const list = (this.definition[field] ??= []) as unknown[];
        this.locations.set('/' + field + '/' + list.length, line);
        list.push(value);
    }

    private declare(field: string, id: string, value: Fields, line: Line): void {
        this.singleton(line, '/' + field + '/' + id);
        const entries = (this.definition[field] ??= {}) as Fields;
        if (!/^[a-z][a-zA-Z0-9_-]*$/.test(id)) line.fail('Invalid identifier ' + id);
        entries[id] = value;
    }

    private declaration(line: Line): void {
        const directive = line.word().toLowerCase();
        const meta = (field: string, value: unknown): void => {
            this.singleton(line, '/' + field);
            this.definition[field] = value;
        };
        switch (directive) {
            case '@eventname': meta('title', line.text()); break;
            case '@authid': meta('id', line.word()); break;
            case '@version': meta('version', line.word()); break;
            case '@stateversion': meta('stateVersion', line.numeric()); break;
            case '@author': this.singleton(line, '/author'); line.text(); break;
            case '@requires':
                line.fail('Grants are derived automatically; remove @requires');
                break;
            case '@stamps':
                do { this.append('stamps', line.word(), line); } while (line.more);
                break;
            case '@state':
            case '@setting': {
                const id = line.word();
                const type = line.word().toLowerCase();
                const field: Fields = { type, default: line.scalar() };
                if (type !== 'boolean') {
                    line.expect('MIN');
                    field.min = line.numeric();
                    line.expect('MAX');
                    field.max = line.numeric();
                }
                this.declare(directive === '@state' ? 'state' : 'settings', id, field, line);
                break;
            }
            case '@world': {
                if (Object.keys((this.definition.world as Fields | undefined) ?? {}).length >= MAX_WORLD_COUNTERS) {
                    line.fail('World allows at most ' + MAX_WORLD_COUNTERS + ' counters');
                }
                const id = line.word();
                if (!/^[a-z][a-z0-9_-]*$/.test(id)) line.fail('Invalid identifier ' + id);
                line.expect('MIN');
                const min = line.numeric();
                line.expect('MAX');
                const max = line.numeric();
                if (!Number.isInteger(min) || !Number.isInteger(max)) {
                    line.fail('World bounds must be integers');
                }
                this.declare('world', id, { type: 'integer', default: min, min, max }, line);
                break;
            }
            case '@news': {
                const news = (this.definition.news ??= []) as unknown[];
                if (news.length >= MAX_NEWS_LINES) line.fail('News allows at most ' + MAX_NEWS_LINES + ' lines');
                const column = line.column;
                const text = line.text();
                const length = Array.from(text).length;
                if (length < 1 || length > MAX_NEWS_TEXT) {
                    line.fail('News text must be 1 through ' + MAX_NEWS_TEXT + ' characters', column);
                }
                this.append('news', { text, ...guard(line) }, line);
                break;
            }
            case '@item': {
                const id = line.word();
                const name = line.text();
                line.expect('STACK');
                const stack = line.numeric();
                const extra: Fields = {};
                while (line.more) {
                    if (line.accept('TOKEN')) {
                        if (Object.hasOwn(extra, 'token')) line.fail('Duplicate TOKEN');
                        extra.token = true;
                    } else if (line.accept('KEEPSAKE')) {
                        if (Object.hasOwn(extra, 'keepsake')) line.fail('Duplicate KEEPSAKE');
                        extra.keepsake = line.text();
                    } else {
                        line.fail('Unexpected argument', line.column);
                    }
                }
                this.declare('items', id, { name, stack, ...extra }, line);
                break;
            }
            case '@stats': {
                const entry = line.accept('ITEM') ? { item: line.word() } : { text: line.text() };
                this.append('stats', { ...entry, ...guard(line) }, line);
                break;
            }
            case '@achievement': {
                const id = line.word();
                const score = line.numeric();
                const name = line.text();
                const description = line.quoted ? { description: line.text() } : {};
                line.expect('WHEN');
                this.append('achievements', { id, score, name, ...description, when: condition(line) }, line);
                break;
            }
            case '@enemy': this.enemy(line); break;
            case '@target': this.target(line); break;
            default: line.fail('Unknown install directive ' + directive);
        }
        line.finish();
    }

    private enemy(line: Line): void {
        const id = line.word();
        line.finish();
        const fields: Fields = {};
        while (this.peek() !== '@end') {
            const child = this.take();
            const name = child.word().slice(1).toLowerCase();
            if (!['name', 'weapon', 'hp', 'strength', 'death'].includes(name)) child.fail('Unexpected enemy field ' + name);
            const key = name === 'strength' ? 'str' : name;
            this.singleton(child, '/enemies/' + id + '/' + key);
            fields[key] = key === 'hp' || key === 'str' ? enemyStat(child) : child.text();
            child.finish();
        }
        this.take('@end').finish();
        this.declare('enemies', id, fields, line);
    }

    private target(line: Line): void {
        const on = line.word().toLowerCase();
        const id = line.word();
        if (this.ids.has(id)) line.fail('Duplicate binding ID ' + id);
        this.ids.add(id);
        if (line.accept('DO')) {
            const hook: Fields = { id, on, kind: 'observe' };
            if (line.accept('LIMIT')) hook.limit = { perCharacterDay: line.numeric() };
            const place = this.originFilter(line, on);
            if (place !== undefined) hook.place = place;
            Object.assign(hook, guard(line));
            line.finish();
            const effects: Effect[] = [];
            const hookIndex = ((this.definition.hooks as unknown[] | undefined)?.length) ?? 0;
            while (this.peek() !== '@end') {
                if (!this.peek()) this.lines[this.lines.length - 1].fail('Expected @end to close the observe block');
                const step = this.take();
                if (step.name === '@battle' || step.name === '@result') {
                    step.fail(step.name + ' is not allowed inside an observe block');
                }
                if (effects.length >= 16) step.fail('Observe block allows at most sixteen effects');
                this.locations.set('/hooks/' + hookIndex + '/effects/' + effects.length, step);
                effects.push(effect(step));
                step.finish();
            }
            const end = this.take('@end');
            if (!effects.length) end.fail('Observe block requires at least one effect');
            end.finish();
            hook.effects = effects;
            this.locations.set('/hooks/' + id, line);
            this.append('hooks', hook, line);
            return;
        }
        if (line.accept('OFFER')) {
            const entry = hookEntry(on);
            if (entry?.observeOnly) line.fail('Hook ' + on + ' is observe only and cannot offer scenes');
            const offer = line.word().toLowerCase();
            const hook: Fields = { id, on, kind: 'offer', offer };
            if (line.accept('CHANCE')) {
                const chance = line.word();
                if (chance.startsWith('&config.')) hook.chancePercent = { setting: chance.slice(8) };
                else if (/^\d+(?:\.\d+)?$/.test(chance)) hook.chancePercent = Number(chance);
                else line.fail('Expected a percentage or &config setting');
            }
            if (line.accept('LIMIT')) hook.limit = { perCharacterDay: line.numeric() };
            if (line.accept('WEIGHT')) hook.weight = line.numeric();
            const place = this.originFilter(line, on);
            if (place !== undefined) hook.place = place;
            this.locations.set('/hooks/' + id, line);
            this.append('hooks', { ...hook, ...guard(line) }, line);
        } else if (line.accept('RECEIVE')) {
            const entry = hookEntry(on);
            if (entry?.observeOnly) line.fail('Hook ' + on + ' is observe only and cannot receive beacons');
            const scene = line.word().toLowerCase();
            const hook: Fields = { id, on, kind: 'receive', scene };
            const chanceColumn = line.column;
            if (line.accept('CHANCE')) line.fail('RECEIVE does not accept CHANCE', chanceColumn);
            if (line.accept('LIMIT')) hook.limit = { perCharacterDay: line.numeric() };
            if (line.accept('WEIGHT')) hook.weight = line.numeric();
            const place = this.originFilter(line, on);
            if (place !== undefined) hook.place = place;
            this.locations.set('/hooks/' + id, line);
            this.append('hooks', { ...hook, ...guard(line) }, line);
        } else {
            const key = line.word();
            const label = line.text();
            const destination = line.accept('DESTINATION');
            if (!destination) line.expect('SCENE');
            const scene = line.word().toLowerCase();
            line.expect('MODES');
            const modes: string[] = [];
            do { modes.push(line.word().toLowerCase()); } while (line.accept(','));
            const landmark = line.accept('AT') ? this.commandLandmark(line) : undefined;
            this.locations.set('/commands/' + id, line);
            this.append('commands', {
                id, on, key, label, scene, modes,
                ...(destination ? { destination } : {}),
                ...(landmark ? { landmark } : {}),
                ...guard(line),
            }, line);
        }
    }

    private landmarkNumber(line: Line, column: number, positive: boolean): number {
        const token = line.word();
        if (!/^\d+(?:\.\d)?$/.test(token)) {
            line.fail('Landmark coordinates allow at most one decimal', column);
        }
        const value = Number(token);
        if (value > 100) line.fail('Landmark coordinates must be from 0 through 100', column);
        if (positive && value <= 0) line.fail('Landmark width and height must be above zero', column);
        return value;
    }

    /** AT x y w h after MODES: percentages of the painted scene. */
    private commandLandmark(line: Line): ModLandmark {
        const xColumn = line.column;
        const x = this.landmarkNumber(line, xColumn, false);
        const yColumn = line.column;
        const y = this.landmarkNumber(line, yColumn, false);
        const wColumn = line.column;
        const w = this.landmarkNumber(line, wColumn, true);
        const h = this.landmarkNumber(line, line.column, true);
        if (Math.round(x * 10) + Math.round(w * 10) > 1000) {
            line.fail('Landmark rectangle must lie inside 0 through 100', xColumn);
        }
        if (Math.round(y * 10) + Math.round(h * 10) > 1000) {
            line.fail('Landmark rectangle must lie inside 0 through 100', yColumn);
        }
        return { x, y, w, h };
    }

    /** FROM place on an enter hook and TO place on a leave hook, after WEIGHT and before WHEN. */
    private originFilter(line: Line, on: string): string | undefined {
        const fromColumn = line.column;
        if (line.accept('FROM')) return this.filteredPlace(line, on, 'enter', fromColumn);
        const toColumn = line.column;
        if (line.accept('TO')) return this.filteredPlace(line, on, 'leave', toColumn);
        return undefined;
    }

    private filteredPlace(line: Line, on: string, boundary: 'enter' | 'leave', keywordColumn: number): string {
        const entry = hookEntry(on);
        if (entry && entry.boundary !== boundary) {
            line.fail(boundary === 'enter'
                ? 'FROM filters an enter hook such as town.enter'
                : 'TO filters a leave hook such as town.leave', keywordColumn);
        }
        const placeColumn = line.column;
        const place = line.word().toLowerCase();
        if (!(PLACES as readonly string[]).includes(place)) line.fail('Unknown place ' + place, placeColumn);
        const otherColumn = line.column;
        if (line.accept(boundary === 'enter' ? 'TO' : 'FROM')) {
            line.fail('A target accepts either FROM or TO, not both', otherColumn);
        }
        return place;
    }

    private scene(path: string): Fields {
        const text: SceneLine[] = [];
        const scene: Fields = { text };
        const artwork: Fields = {};
        while (this.peek() !== '@menu') {
            const line = this.take();
            if (line.display) {
                this.locations.set(path + '/text/' + text.length, line);
                text.push(displayText(line, line.raw));
                continue;
            }
            const directive = line.word().toLowerCase();
            switch (directive) {
                case '@display':
                case '@enddisplay': break;
                case '@heading':
                    this.singleton(line, path + '/heading');
                    scene.heading = line.text();
                    break;
                case '@divider':
                case '@writeln':
                    this.locations.set(path + '/text/' + text.length, line);
                    text.push(directive === '@divider' ? { divider: true } : displayText(line, line.text()));
                    break;
                case '@any': {
                    this.locations.set(path + '/text/' + text.length, line);
                    const variants: string[] = [];
                    do {
                        const variant = line.text();
                        displayText(line, variant);
                        variants.push(variant);
                    } while (line.accept('|'));
                    if (variants.length < 2 || variants.length > 8) {
                        line.fail('@any requires two to eight quoted variants');
                    }
                    text.push({ any: variants });
                    break;
                }
                case '@art':
                case '@ansi':
                case '@rip': {
                    const field = directive === '@art' ? 'file' : directive.slice(1);
                    this.singleton(line, path + '/artwork/' + field);
                    artwork[field] = line.text();
                    if (field === 'file') {
                        line.expect('ALT');
                        artwork.alt = line.text();
                        this.locations.set(path + '/artwork/alt', line);
                    }
                    if (field === 'rip' && line.accept('PANEL')) {
                        const panelColumn = line.column;
                        const panel = line.word().toLowerCase();
                        if (!(RIP_PANELS as readonly string[]).includes(panel)) {
                            line.fail('Unknown RIP panel ' + panel, panelColumn);
                        }
                        artwork.ripPanel = panel;
                    }
                    scene.artwork = artwork;
                    break;
                }
                case '@sound': {
                    this.singleton(line, path + '/sound');
                    const soundColumn = line.column;
                    const sound = line.word().toLowerCase();
                    if (!(SCENE_SOUNDS as readonly string[]).includes(sound)) {
                        line.fail('Unknown sound ' + sound, soundColumn);
                    }
                    scene.sound = sound;
                    break;
                }
                default: line.fail('Expected scene content or @menu, found ' + directive);
            }
            line.finish();
        }
        const menu = this.take('@menu');
        menu.expect('DEFAULT');
        this.locations.set(path + '/default', menu);
        scene.default = menu.word();
        menu.finish();
        const choices: Fields[] = [];
        while (this.peek() === '@option') {
            const line = this.take('@option');
            const key = line.word();
            const label = line.text();
            const action = line.word().toUpperCase();
            const choice: Fields = { key, label };
            const location = path + '/choices/' + choices.length;
            this.locations.set(location, line);
            if (!/^[A-Z0-9]$/.test(key) || choices.some(choice => choice.key === key)) line.fail('Invalid or duplicate choice key ' + key);
            if (!/^\d$/.test(key)) this.locations.set(path + '/choices/' + key, line);
            let ask: Fields | undefined;
            if (action === 'NEXT') choice.next = line.word().toLowerCase();
            else if (action === 'EXIT') choice.end = true;
            else if (action === 'BACK') choice.back = true;
            else if (action === 'DO') { /* effects are read below */ }
            else if (action === 'ASK') {
                ask = { question: line.text() };
                this.locations.set(path + '/choices/' + key + '/ask/question', line);
                if (line.accept('NUMBER')) ask.number = true;
                const matches: string[] = [];
                while (line.accept('MATCH')) {
                    matches.push(line.text());
                    while (line.quoted) matches.push(line.text());
                }
                if (matches.length > 8) line.fail('MATCH accepts at most eight answers');
                if (matches.length) ask.match = matches;
                if (line.accept('STORE')) {
                    ask.store = variable(line);
                    this.locations.set(path + '/choices/' + key + '/ask/store', line);
                }
                line.expect('DO');
                choice.ask = ask;
                this.locations.set(path + '/choices/' + key + '/ask', line);
            } else line.fail('Unknown option action ' + action);
            Object.assign(choice, guard(line));
            line.finish();
            if (action === 'DO') {
                if (this.peek() === '@battle') {
                    const battle = this.take('@battle');
                    this.locations.set(path + '/choices/' + key + '/fight', battle);
                    choice.fight = battle.word();
                    battle.finish();
                }
                const effects: Effect[] = [];
                while (this.peek() !== '@result') {
                    if (!this.peek()) this.lines[this.lines.length - 1].fail('Expected @result to close the option');
                    const step = this.take();
                    if (step.name === '@fail') step.fail('@fail is only allowed in an ASK option');
                    this.locations.set(location + '/effects/' + effects.length, step);
                    effects.push(effect(step));
                    step.finish();
                }
                choice.effects = effects;
                const result = this.take('@result');
                this.locations.set(location + '/result', result);
                this.locations.set(path + '/choices/' + key + '/result', result);
                choice.result = result.text();
                result.finish();
                if (this.peek() === '@fail') this.take('@fail').fail('@fail is only allowed in an ASK option');
                this.take('@end').finish();
            } else if (action === 'ASK') {
                const effects: Effect[] = [];
                while (this.peek() !== '@result') {
                    if (!this.peek()) this.lines[this.lines.length - 1].fail('Expected @result to close the ask option');
                    const step = this.take();
                    if (step.name === '@battle') step.fail('@battle is not allowed in an ASK option');
                    if (step.name === '@fail') step.fail('@fail must follow @result');
                    if (effects.length >= 16) step.fail('Ask option allows at most sixteen effects');
                    this.locations.set(location + '/effects/' + effects.length, step);
                    effects.push(effect(step));
                    step.finish();
                }
                const result = this.take('@result');
                if (!effects.length) result.fail('Ask option requires at least one effect');
                this.locations.set(location + '/result', result);
                this.locations.set(path + '/choices/' + key + '/result', result);
                choice.effects = effects;
                choice.result = result.text();
                result.finish();
                if (this.peek() === '@battle') this.take('@battle').fail('@battle is not allowed in an ASK option');
                if (this.peek() === '@fail') {
                    const failure = this.take('@fail');
                    this.locations.set(location + '/ask/fail', failure);
                    this.locations.set(path + '/choices/' + key + '/ask/fail', failure);
                    ask!.fail = failure.text();
                    failure.finish();
                    if (this.peek() === '@fail') this.take('@fail').fail('Duplicate @fail');
                }
                this.take('@end').finish();
            }
            choices.push(choice);
        }
        if (this.peek() === '@fail') this.take('@fail').fail('@fail is only allowed in an ASK option');
        this.take('@endmenu').finish();
        scene.choices = choices;
        return scene;
    }
}
