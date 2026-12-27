import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { loadSettings } from '@lordts/util/Settings';
import {
    HOOKS, MENU_HOOKS, type DisplayMode, type HookId, type MenuHookId, type ModConfig,
} from './Contract';
import { compileConfig } from './Validate';
import {
    checkLadyFile, explainHook, explainMenu, loadRegistry, loadRelease, readModConfig, resolveModPath, writeModConfig,
    type ModRegistry,
} from './Registry';

const MODES: readonly DisplayMode[] = ['ansi', 'rip', 'ui'];

const ENABLE_USAGE = 'mods enable <path> [--yes]';
const DISABLE_USAGE = 'mods disable <path> [--yes]';
const EXPLAIN_USAGE = 'mods explain <' + HOOKS.join('|') + '> [--mode ansi|rip|ui] '
    + 'or mods explain --menu <menu> [--mode ansi|rip|ui]';

interface ExplainRequest {
    hook?: HookId;
    menu?: MenuHookId;
    mode: DisplayMode;
}

function parseExplain(args: string[]): ExplainRequest {
    const rest = args.slice(1);
    let mode: DisplayMode = 'ansi';
    let sawMode = false;
    for (let index = 0; index < rest.length;) {
        if (rest[index] !== '--mode') {
            index += 1;
            continue;
        }
        if (sawMode || index + 1 >= rest.length) throw new Error('Use ' + EXPLAIN_USAGE);
        const value = rest[index + 1];
        if (!MODES.includes(value as DisplayMode)) throw new Error('Use ' + EXPLAIN_USAGE);
        mode = value as DisplayMode;
        sawMode = true;
        rest.splice(index, 2);
    }
    if (rest[0] === '--menu') {
        if (rest.length !== 2) throw new Error('Use ' + EXPLAIN_USAGE);
        const menu = rest[1];
        if (!MENU_HOOKS.includes(menu as MenuHookId)) {
            throw new Error('Unknown menu ' + menu + '. Valid menus: ' + MENU_HOOKS.join(', ') + '.');
        }
        return { menu: menu as MenuHookId, mode };
    }
    if (rest.length === 1 && HOOKS.includes(rest[0] as HookId)) {
        return { hook: rest[0] as HookId, mode };
    }
    throw new Error('Use ' + EXPLAIN_USAGE);
}

function sameEntry(projectRoot: string, a: string, b: string): boolean {
    return resolveModPath(projectRoot, a) === resolveModPath(projectRoot, b);
}

function warningLines(warnings: readonly string[] | undefined): string[] {
    return (warnings ?? []).map(warning => 'Warning: ' + warning);
}

function enableMod(projectRoot: string, dataDir: string, config: ModConfig, args: string[]): string[] {
    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { yes: { type: 'boolean' } },
    });
    const [entryPath] = positionals;
    if (positionals.length !== 1 || !entryPath) throw new Error('Use ' + ENABLE_USAGE);
    const existing = config.mods.find(mod => sameEntry(projectRoot, mod.path, entryPath));
    if (existing) return [existing.path + ' is already configured.'];
    const release = loadRelease(projectRoot, { path: entryPath });
    const selection = { path: entryPath };
    const candidate = compileConfig('mods.json', JSON.stringify({ ...config, mods: [...config.mods, selection] }));
    const registry = loadRegistry(projectRoot, candidate);
    const label = release.id + '@' + release.manifest.version + ' from ' + release.path;
    const details = [
        'Grants: ' + (release.manifest.grants.join(', ') || 'none'),
        ...registry.mods.flatMap(mod => mod.artworkWarnings ?? []).map(warning => 'Warning: ' + warning),
    ];
    if (!values.yes) {
        return ['Would enable ' + label + '.', ...details, 'Add --yes to apply.'];
    }

    writeModConfig(dataDir, config, candidate);
    return ['Enabled ' + label + ' in mods.json.', ...details,
        'Restart the game server to load the updated allowlist.'];
}

function disableMod(projectRoot: string, dataDir: string, config: ModConfig, args: string[]): string[] {
    const { values, positionals } = parseArgs({
        args, allowPositionals: true, options: { yes: { type: 'boolean' } },
    });
    const [entryPath] = positionals;
    if (positionals.length !== 1 || !entryPath) throw new Error('Use ' + DISABLE_USAGE);
    const selected = config.mods.find(mod => mod.path === entryPath || sameEntry(projectRoot, mod.path, entryPath));
    if (!selected) return [entryPath + ' is already disabled.'];

    if (!values.yes) return ['Would disable ' + selected.path + '. Player mod data will be retained.', 'Add --yes to apply.'];

    const candidate = { ...config, mods: config.mods.filter(mod => mod !== selected) };
    writeModConfig(dataDir, config, candidate);
    return ['Disabled ' + selected.path + ' in mods.json. Player mod data was retained.',
        'Restart the game server to load the updated allowlist.'];
}

function listMod(config: ModConfig, projectRoot: string): string[] {
    const lines = config.mods.map(entry => {
        try {
            const release = loadRelease(projectRoot, entry);
            const warnings = [...(release.artworkWarnings ?? []), ...(release.lintWarnings ?? [])];
            return entry.path + ' configured, ' + release.id + '@' + release.manifest.version
                + ', state v' + release.manifest.stateVersion
                + ', Grants: ' + (release.manifest.grants.join(', ') || 'none')
                + (warnings.length ? '\n' + warningLines(warnings).join('\n') : '');
        } catch (error) {
            return entry.path + ' invalid: ' + (error instanceof Error ? error.message : String(error));
        }
    });
    return lines.length ? lines : ['No mods configured.'];
}

function checkFile(projectRoot: string, option: string): string[] {
    const { manifest, warnings } = checkLadyFile(path.resolve(projectRoot, option));
    return [...warningLines(warnings),
        'Validated Lady 2.0 source ' + manifest.id + '@' + manifest.version + '.',
        'Grants: ' + (manifest.grants.join(', ') || 'none')];
}

function registryWarnings(registry: ModRegistry): string[] {
    return registry.mods.flatMap(mod => [
        ...(mod.artworkWarnings ?? []),
        ...(mod.lintWarnings ?? []),
    ]).map(warning => 'Warning: ' + warning);
}

export function runModCommand(projectRoot: string, args: string[]): string[] {
    const [command = 'list', hook, option] = args;
    if (command === 'check' && hook === '--file' && args.length === 3) {
        return checkFile(projectRoot, option);
    }
    const explain = command === 'explain' ? parseExplain(args) : undefined;
    if (!explain && command !== 'enable' && command !== 'disable'
        && !((command === 'list' || command === 'check') && args.length <= 1)) {
        throw new Error('Use mods list, mods check [--file PATH], ' + EXPLAIN_USAGE + ', '
            + ENABLE_USAGE + ', or ' + DISABLE_USAGE);
    }

    const dataDir = path.join(projectRoot, 'data');
    const settings = loadSettings(dataDir);
    const runtimeDir = path.resolve(projectRoot, settings.runtime_dir ?? 'runtime');
    const config = readModConfig(dataDir);
    const editing = command === 'enable' || command === 'disable';
    const status = [
        'Runtime directory ' + runtimeDir,
        'Allowlist ' + path.join(dataDir, 'mods.json'),
        'LORD_MODS_ENABLED is ' + (settings.mods_enabled === true ? 'on' : 'off') + '.' + (editing ? '' : ' Static inspection only.'),
    ];
    if (command === 'enable') return [...status, ...enableMod(projectRoot, dataDir, config, args.slice(1))];
    if (command === 'disable') return [...status, ...disableMod(projectRoot, dataDir, config, args.slice(1))];
    if (command === 'list') return [...status, ...listMod(config, projectRoot)];

    const registry = loadRegistry(projectRoot, config);
    const warnings = registryWarnings(registry);
    if (explain) {
        if (explain.menu) return [...status, ...warnings, ...explainMenu(registry, explain.menu, explain.mode)];
        return [...status, ...warnings, ...explainHook(registry, explain.hook as HookId, explain.mode)];
    }
    return [...status, ...warnings, 'Validated ' + registry.mods.length + ' configured release(s).'];
}
