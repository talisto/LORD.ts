import * as fs from 'node:fs';
import * as path from 'node:path';
import { compileLadySource } from '../lady/v2/Compile';
import { createHash, randomUUID } from 'node:crypto';
import { compileConfig, MAX_TEXT_BYTES, resolveSettings } from './Validate';
import { lintManifest } from './Lint';
import { parseAnsiSceneArt, parseRipSceneArt, type AnsiSceneArt } from './ScenePresentation';
import {
    DEFAULT_MAX_GOLD_GIVEN_PER_DAY, effectsText, hookEntry,
    type DisplayMode, type HookId, type MenuHookId, type ModConfig, type ModManifest, type ModScalar,
    type ModSelection, type RipPanel,
} from './Contract';

export interface ModRelease {
    readonly id: string;
    readonly path: string;
    readonly manifest: ModManifest;
    artwork?: ReadonlyMap<string, ModArtwork>;
    artworkWarnings?: readonly string[];
    lintWarnings?: readonly string[];
    terminalArtwork?: ReadonlyMap<string, TerminalArtwork>;
}

function lintWarningsFor(compiled: ReturnType<typeof compileLadySource>): string[] {
    return lintManifest(compiled.manifest, manifestPath => compiled.location(manifestPath))
        .map(warning => warning.location + ': ' + warning.message);
}

export interface ModArtwork {
    readonly alt: string;
    readonly id: string;
    readonly bytes: Buffer;
}

interface TerminalArtwork {
    ansi?: { id: string; image: AnsiSceneArt };
    rip?: { id: string; image: readonly string[]; panel: RipPanel };
}

export interface SelectedMod extends ModRelease {
    settings: Readonly<Record<string, ModScalar>>;
}

export interface ModRegistry {
    readonly policy: Readonly<Required<NonNullable<ModConfig['policy']>>>;
    readonly mods: readonly SelectedMod[];
}

const RESERVED_KEYS = {
    'forest.menu': 'ABDHJLMPRSTVQ123',
    'town.menu': 'ACDFHIKLMOPQRSTVWXY1234',
    'inn.menu': 'CDFGHMRTVWYQ12',
    'darkcloak.menu': 'CDEGQRTWY',
    'bank.menu': 'DQRTW1234',
    'healers.menu': 'CHQR123',
    'training.menu': 'AQRV',
    'weapons.menu': 'BLQRSY',
    'armour.menu': 'BLQRSVY',
    'other.menu': 'Q0123456789',
};

/** Resolve a data/mods.json entry path. Relative paths are relative to the game root. */
export function resolveModPath(projectRoot: string, entryPath: string): string {
    return path.isAbsolute(entryPath) ? path.normalize(entryPath) : path.resolve(projectRoot, entryPath);
}

function ladyFile(projectRoot: string, entryPath: string): string {
    const file = resolveModPath(projectRoot, entryPath);
    if (!/\.ldy2$/i.test(file)) throw new Error(file + ': Expected a .ldy2 file');
    let stat: fs.Stats;
    try {
        stat = fs.lstatSync(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(file + ': File not found', { cause: error });
        throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(file + ': Expected a regular file');
    return file;
}

/** Follow the configured root, then require real files and directories below it. */
function childPath(root: string, parts: string[], kind: 'directory' | 'file'): string {
    let resolved = fs.realpathSync(root);
    for (const [index, part] of parts.entries()) {
        if (!part || part === '.' || part === '..' || /[/\\]/.test(part)) {
            throw new Error('Invalid mod path component ' + JSON.stringify(part));
        }
        resolved = path.join(resolved, part);
        const stat = fs.lstatSync(resolved);
        const file = kind === 'file' && index === parts.length - 1;
        if (stat.isSymbolicLink() || !(file ? stat.isFile() : stat.isDirectory())) {
            throw new Error(resolved + ': Expected a regular ' + (file ? 'file' : 'directory'));
        }
    }
    return resolved;
}

function readLimited(file: string, maxBytes: number): Buffer {
    const fd = fs.openSync(file, 'r');
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > maxBytes) throw new Error(file + ': Invalid file or size limit exceeded');
        const buffer = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
            const count = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
            if (count === 0) break;
            offset += count;
        }
        if (offset !== stat.size) throw new Error(file + ': File changed while being read');
        return buffer.subarray(0, offset);
    } finally {
        fs.closeSync(fd);
    }
}

export function readModConfig(dataDir: string): ModConfig {
    const source = path.join(dataDir, 'mods.json');
    let input: string;
    try {
        input = readLimited(childPath(dataDir, ['mods.json'], 'file'), MAX_TEXT_BYTES).toString('utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { format: 1, mods: [] };
        throw error;
    }
    return compileConfig(source, input);
}

const LOCK_STALE_MS = 60_000;

function lockFailure(error: unknown, lockPath: string): Error {
    const message = error instanceof Error ? error.message : String(error);
    return new Error(message + '. If no other edit is running, remove the stale lock file ' + lockPath,
        { cause: error });
}

/** Replace the allowlist only if it still matches the version used for validation. */
export function writeModConfig(dataDir: string, previous: ModConfig, next: ModConfig): void {
    fs.mkdirSync(dataDir, { recursive: true });
    const directory = childPath(dataDir, [], 'directory');
    const lockPath = path.join(directory, '.mods.lock');
    const temp = path.join(directory, '.mods-' + randomUUID() + '.tmp');
    const target = path.join(directory, 'mods.json');
    let fd: number;
    try {
        fd = fs.openSync(lockPath, 'wx');
    } catch (openError) {
        if ((openError as NodeJS.ErrnoException).code !== 'EEXIST') throw openError;
        const lockStat = fs.statSync(lockPath, { throwIfNoEntry: false });
        if (!lockStat || Date.now() - lockStat.mtimeMs <= LOCK_STALE_MS) {
            throw lockFailure(openError, lockPath);
        }
        fs.rmSync(lockPath, { force: true });
        try {
            fd = fs.openSync(lockPath, 'wx');
        } catch (retryError) {
            throw lockFailure(retryError, lockPath);
        }
    }
    try {
        if (JSON.stringify(readModConfig(dataDir)) !== JSON.stringify(previous)) {
            throw new Error(target + ': The allowlist changed. Review it and retry the command.');
        }
        const mode = fs.statSync(target, { throwIfNoEntry: false })?.mode ?? 0o600;
        fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode });
        fs.renameSync(temp, target);
    } finally {
        fs.rmSync(temp, { force: true });
        fs.closeSync(fd);
        fs.unlinkSync(lockPath);
    }
}

const MAX_ARTWORK_BYTES = 1024 * 1024;
const MAX_RELEASE_ARTWORK_BYTES = 4 * MAX_ARTWORK_BYTES;
const MAX_REALM_ARTWORK_BYTES = 16 * MAX_ARTWORK_BYTES;

function loadArtwork(directory: string, manifest: ModManifest): Pick<ModRelease, 'artwork' | 'artworkWarnings'> {
    const artwork = new Map<string, ModArtwork>();
    const files = new Map<string, Omit<ModArtwork, 'alt'> | null>();
    const warnings: string[] = [];
    let total = 0;
    for (const [sceneId, scene] of Object.entries(manifest.scenes ?? {})) {
        if (!scene.artwork?.file || scene.artwork.alt === undefined) continue;
        const { file, alt } = scene.artwork;
        if (!files.has(file)) {
            try {
                const asset = childPath(directory, file.split('/'), 'file');
                const bytes = readLimited(asset, MAX_ARTWORK_BYTES);
                if (bytes.length < 16 || bytes.toString('ascii', 0, 4) !== 'RIFF'
                    || bytes.toString('ascii', 8, 12) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== bytes.length) {
                    throw new Error('Invalid WebP image');
                }
                if (total + bytes.length > MAX_RELEASE_ARTWORK_BYTES) throw new Error('Release artwork exceeds 4 MiB');
                total += bytes.length;
                files.set(file, { id: createHash('sha256').update(bytes).digest('hex'), bytes });
            } catch (error) {
                files.set(file, null);
                warnings.push(manifest.id + '/' + file + ': ' + (error instanceof Error ? error.message : String(error)));
            }
        }
        const image = files.get(file);
        if (image) artwork.set(sceneId, { ...image, alt });
    }
    return { artwork, artworkWarnings: warnings };
}

function loadTerminalArtwork(directory: string, manifest: ModManifest): Pick<ModRelease, 'terminalArtwork' | 'artworkWarnings'> {
    const terminalArtwork = new Map<string, TerminalArtwork>();
    const warnings: string[] = [];
    const ansi = new Map<string, TerminalArtwork['ansi']>();
    const rip = new Map<string, TerminalArtwork['rip']>();
    function loadImage<T>(file: string | undefined, cache: Map<string, { id: string; image: T } | undefined>,
        parse: (bytes: Buffer) => T, variant = ''): { id: string; image: T } | undefined {
        if (!file) return undefined;
        const key = variant ? file + '\0' + variant : file;
        if (!cache.has(key)) {
            try {
                const bytes = readLimited(childPath(directory, file.split('/'), 'file'), 16 * 1024);
                cache.set(key, { id: createHash('sha256').update(bytes).digest('hex'), image: parse(bytes) });
            } catch (error) {
                cache.set(key, undefined);
                warnings.push(manifest.id + '/' + file + ': ' + (error instanceof Error ? error.message : String(error)));
            }
        }
        return cache.get(key);
    }

    for (const [sceneId, scene] of Object.entries(manifest.scenes ?? {})) {
        const panel = scene.artwork?.ripPanel ?? 'default';
        const ansiImage = loadImage(scene.artwork?.ansi, ansi, parseAnsiSceneArt);
        const ripImage = loadImage(scene.artwork?.rip, rip, bytes => parseRipSceneArt(bytes, panel), panel);
        if (ansiImage || ripImage) {
            terminalArtwork.set(sceneId, {
                ...(ansiImage ? { ansi: ansiImage } : {}),
                ...(ripImage ? { rip: { ...ripImage, panel } } : {}),
            });
        }
    }
    return { terminalArtwork, artworkWarnings: warnings };
}

/** Validate a standalone source and its assets without requiring an installed release. */
export function checkLadyFile(filename: string): { manifest: ModManifest; warnings: string[] } {
    const file = ladyFile(process.cwd(), filename);
    const directory = path.dirname(file);
    const compiled = compileLadySource(file, readLimited(file, MAX_TEXT_BYTES));
    const manifest = compiled.manifest;
    return { manifest, warnings: [
        ...(loadArtwork(directory, manifest).artworkWarnings ?? []),
        ...(loadTerminalArtwork(directory, manifest).artworkWarnings ?? []),
        ...lintWarningsFor(compiled),
    ] };
}

export function loadRelease(projectRoot: string, selected: ModSelection): ModRelease {
    const file = ladyFile(projectRoot, selected.path);
    const compiled = compileLadySource(file, readLimited(file, MAX_TEXT_BYTES));
    const manifest = compiled.manifest;
    const directory = path.dirname(file);
    const modern = loadArtwork(directory, manifest);
    const terminal = loadTerminalArtwork(directory, manifest);
    const artwork = {
        ...modern, ...terminal, artworkWarnings: [...(modern.artworkWarnings ?? []), ...(terminal.artworkWarnings ?? [])],
    };
    return { id: manifest.id, path: file, manifest, ...artwork, lintWarnings: lintWarningsFor(compiled) };
}

function givingGoldBinding(manifest: ModManifest): string | undefined {
    for (const hook of manifest.hooks ?? []) {
        if (hook.kind === 'observe' && hook.effects.some(effect => 'gold' in effect && effect.gold > 0)) {
            return manifest.id + '/' + hook.id;
        }
    }
    for (const [sceneId, scene] of Object.entries(manifest.scenes ?? {})) {
        for (const choice of scene.choices) {
            if ('effects' in choice && choice.effects.some(effect => 'gold' in effect && effect.gold > 0)) {
                return manifest.id + '/' + sceneId + '/' + choice.key;
            }
        }
    }
    return undefined;
}

export function loadRegistry(projectRoot: string, config: ModConfig): ModRegistry {
    const bindings = new Map<string, string>();
    const paths = new Set<string>();
    const ids = new Map<string, string>();
    const landmarkCounts = new Map<string, number>();
    let hookCount = 0;
    let artworkBytes = 0;
    const maxGoldGivenPerDay = config.policy?.maxGoldGivenPerDay ?? DEFAULT_MAX_GOLD_GIVEN_PER_DAY;
    const mods = config.mods.map(selected => {
        const release = loadRelease(projectRoot, selected);
        const { manifest, path: file } = release;
        if (paths.has(file)) throw new Error(file + ': Selected more than once in mods.json');
        paths.add(file);
        const previousPath = ids.get(manifest.id);
        if (previousPath) throw new Error(manifest.id + ': Selected more than once (' + previousPath + ' and ' + file + ')');
        ids.set(manifest.id, file);
        const location = manifest.id + '@' + manifest.version;
        const settings = resolveSettings(manifest, selected, location);
        if (maxGoldGivenPerDay === 0) {
            const binding = givingGoldBinding(manifest);
            if (binding) {
                throw new Error(location + ': ' + binding + ' gives gold, but maxGoldGivenPerDay is 0');
            }
        }
        hookCount += manifest.hooks?.length ?? 0;
        if (hookCount > 256) throw new Error('Selected mods exceed 256 automatic hook bindings');

        for (const command of manifest.commands ?? []) {
            if (RESERVED_KEYS[command.on].includes(command.key)) {
                throw new Error(location + ': Stock key ' + command.key + ' is reserved at ' + command.on);
            }
            if (command.modes.includes('rip') && command.on !== 'forest.menu') {
                throw new Error(location + ': ' + command.on + ' has no RIP text menu for additional keys');
            }
            if (command.landmark) {
                const count = (landmarkCounts.get(command.on) ?? 0) + 1;
                landmarkCounts.set(command.on, count);
                if (count > 8) {
                    throw new Error(location + ': More than eight landmark commands are declared on ' + command.on);
                }
            }
            for (const mode of command.modes) {
                const key = command.on + '/' + mode + '/' + command.key;
                const previous = bindings.get(key);
                if (previous) throw new Error(key + ': ' + location + '/' + command.id + ' conflicts with ' + previous);
                bindings.set(key, location + '/' + command.id);
            }
        }
        const images = new Set(Array.from(release.artwork?.values() ?? [], image => image.bytes));
        const releaseBytes = Array.from(images).reduce((sum, bytes) => sum + bytes.length, 0);
        if (artworkBytes + releaseBytes > MAX_REALM_ARTWORK_BYTES) {
            return Object.freeze({ ...release, settings, artwork: undefined, artworkWarnings: [
                ...(release.artworkWarnings ?? []), location + ': Artwork limit of 16 MiB exceeded',
            ] });
        }
        artworkBytes += releaseBytes;
        return Object.freeze({ ...release, settings });
    });

    return Object.freeze({
        policy: Object.freeze({
            maxAutomaticOffersPerDay: config.policy?.maxAutomaticOffersPerDay ?? 2,
            automaticOffers: config.policy?.automaticOffers ?? true,
            maxGoldGivenPerDay,
        }),
        mods: Object.freeze(mods),
    });
}

export function explainMenu(registry: ModRegistry, menu: MenuHookId, mode: DisplayMode): string[] {
    const lines = [
        'Menu command preview for ' + menu + ' in ' + mode,
        'RIP commands are only accepted on forest.menu; the other menus are painted stock screens.',
        'Only commands whose MODES include ' + mode + ' are listed, in binding ID order.',
    ];
    if (registry.mods.length === 0) {
        lines.push('No mods configured.');
        return lines;
    }
    for (const mod of registry.mods) {
        const commands = (mod.manifest.commands ?? [])
            .filter(command => command.on === menu && command.modes.includes(mode))
            .sort((a, b) => {
                const left = mod.id + '/' + a.id;
                const right = mod.id + '/' + b.id;
                return left < right ? -1 : left > right ? 1 : 0;
            });
        lines.push('Mod ' + mod.id + ':');
        if (commands.length === 0) {
            lines.push('  No commands on ' + menu + ' in ' + mode + '.');
            continue;
        }
        for (const command of commands) {
            const parts = [
                mod.id + '/' + command.id + ' -> key ' + command.key,
                'label ' + JSON.stringify(command.label),
                'modes ' + command.modes.join(', '),
            ];
            if (command.landmark) {
                const { x, y, w, h } = command.landmark;
                parts.push('landmark ' + [x, y, w, h].join(','));
            }
            parts.push(command.when ? 'when ' + JSON.stringify(command.when) : 'no WHEN condition');
            parts.push(command.destination ? 'destination' : 'not a destination');
            lines.push('  ' + parts.join(', '));
        }
    }
    return lines;
}

export function explainHook(registry: ModRegistry, hook: HookId, mode: DisplayMode): string[] {
    const lines = [
        'Automatic hook preview for ' + hook + ' in ' + mode,
        'Automatic offers are ' + (registry.policy.automaticOffers ? 'on' : 'off')
            + ', with up to ' + registry.policy.maxAutomaticOffersPerDay + ' per day.',
        'Gold given is limited to ' + registry.policy.maxGoldGivenPerDay
            + ' per character per day (maxGoldGivenPerDay).',
        'Eligible bindings are considered in ID order and compete for the available offer by weight.',
    ];
    const offers: [string, string][] = [];
    for (const mod of registry.mods) {
        for (const binding of mod.manifest.hooks ?? []) {
            if (binding.on !== hook) continue;
            const id = mod.id + '/' + binding.id;
            const criteria = binding.when ? ', when ' + JSON.stringify(binding.when) : ', no package filter';
            const limit = binding.limit ? ', up to ' + binding.limit.perCharacterDay + ' per character per day' : '';
            const filter = binding.place === undefined ? ''
                : ', ' + (hookEntry(binding.on)?.boundary === 'leave' ? 'to ' : 'from ') + binding.place;
            if (binding.kind === 'observe') {
                offers.push([id, id + ' -> observe ' + effectsText(binding.effects) + criteria + filter + limit]);
                continue;
            }
            const sceneId = binding.kind === 'offer' ? binding.offer : binding.scene;
            const scene = mod.manifest.scenes?.[sceneId];
            const keys = scene?.choices.map(choice => choice.key).sort().join('');
            const art = mod.terminalArtwork?.get(sceneId);
            const display = mode === 'rip'
                ? art?.rip ? 'custom RIP panel' : keys === 'NY' ? 'W5' : 'W1'
                : mode === 'ansi' && art?.ansi ? 'ANSI artwork and text' : 'text prompt';
            if (binding.kind === 'receive') {
                offers.push([id, id + ' -> receive scene ' + sceneId + ', weight ' + (binding.weight ?? 1)
                    + ', ' + display + criteria + filter + limit + ', requires a beacon from another player']);
                continue;
            }
            const chance = binding.chancePercent ?? 100;
            const percent = typeof chance === 'number' ? chance : Number(mod.settings[chance.setting]);
            offers.push([id, id + ' -> scene ' + sceneId + ', ' + percent + '%, weight ' + (binding.weight ?? 1)
                + ', ' + display + criteria + filter + limit]);
        }
    }
    for (const [, description] of offers.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) lines.push(description);
    if (!offers.length) lines.push('No configured bindings for this hook.');
    return lines;
}
