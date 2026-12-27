import type { Condition, DisplayMode, Effect, ModManifest, Scene } from './Contract';

export interface LintWarning {
    readonly location: string;
    readonly message: string;
}

/** Resolve a manifest path such as /scenes/yard to a source location string. */
export type ManifestPathLocator = (manifestPath: string) => string;

const DISPLAY_MODES: readonly DisplayMode[] = ['ansi', 'rip', 'ui'];

function visitCondition(condition: Condition | undefined, visit: (condition: Condition) => void): void {
    if (!condition) return;
    visit(condition);
    if ('all' in condition) {
        for (const child of condition.all) visitCondition(child, visit);
    } else if ('any' in condition) {
        for (const child of condition.any) visitCondition(child, visit);
    } else if ('not' in condition) {
        visitCondition(condition.not, visit);
    }
}

function conditionStamps(condition: Condition | undefined): string[] {
    const stamps: string[] = [];
    visitCondition(condition, child => {
        if ('stamp' in child && !stamps.includes(child.stamp)) stamps.push(child.stamp);
    });
    return stamps;
}

function sceneEntries(manifest: ModManifest): [string, Scene][] {
    return Object.entries(manifest.scenes ?? {});
}

function effectsOf(manifest: ModManifest): Effect[] {
    const effects: Effect[] = [];
    for (const [, scene] of sceneEntries(manifest)) {
        for (const choice of scene.choices) {
            if ('effects' in choice) effects.push(...choice.effects);
        }
    }
    for (const hook of manifest.hooks ?? []) {
        if (hook.kind === 'observe') effects.push(...hook.effects);
    }
    return effects;
}

function conditionsOf(manifest: ModManifest): Condition[] {
    const conditions: Condition[] = [];
    for (const hook of manifest.hooks ?? []) {
        if (hook.when) conditions.push(hook.when);
    }
    for (const command of manifest.commands ?? []) {
        if (command.when) conditions.push(command.when);
    }
    for (const [, scene] of sceneEntries(manifest)) {
        for (const choice of scene.choices) {
            if (choice.when) conditions.push(choice.when);
        }
    }
    for (const entry of manifest.stats ?? []) {
        if (entry.when) conditions.push(entry.when);
    }
    for (const achievement of manifest.achievements ?? []) conditions.push(achievement.when);
    for (const line of manifest.news ?? []) {
        if (line.when) conditions.push(line.when);
    }
    return conditions;
}

function reachableScenes(manifest: ModManifest): Set<string> {
    const scenes = manifest.scenes ?? {};
    const stack: string[] = [];
    for (const hook of manifest.hooks ?? []) {
        if (hook.kind === 'offer') stack.push(hook.offer);
        else if (hook.kind === 'receive') stack.push(hook.scene);
    }
    for (const command of manifest.commands ?? []) stack.push(command.scene);
    const seen = new Set<string>();
    while (stack.length > 0) {
        const id = stack.pop()!;
        if (seen.has(id) || !Object.hasOwn(scenes, id)) continue;
        seen.add(id);
        for (const choice of scenes[id].choices) {
            if ('next' in choice) stack.push(choice.next);
        }
    }
    return seen;
}

function reachableModes(manifest: ModManifest): Map<string, Set<DisplayMode>> {
    const scenes = manifest.scenes ?? {};
    const reachable = new Map<string, Set<DisplayMode>>();
    const add = (id: string, incoming: readonly DisplayMode[]): void => {
        let known = reachable.get(id);
        if (!known) {
            known = new Set<DisplayMode>();
            reachable.set(id, known);
        }
        const added = incoming.filter(mode => !known.has(mode));
        if (added.length === 0) return;
        for (const mode of added) known.add(mode);
        if (!Object.hasOwn(scenes, id)) return;
        for (const choice of scenes[id].choices) {
            if ('next' in choice) add(choice.next, added);
        }
    };
    for (const hook of manifest.hooks ?? []) {
        if (hook.kind === 'offer') add(hook.offer, DISPLAY_MODES);
        else if (hook.kind === 'receive') add(hook.scene, DISPLAY_MODES);
    }
    for (const command of manifest.commands ?? []) add(command.scene, command.modes);
    return reachable;
}

function rewardText(effect: Effect): string {
    if ('give' in effect) return 'item ' + effect.give;
    if ('gold' in effect) return effect.gold + ' gold';
    if ('world' in effect) return 'world counter ' + effect.world;
    return 'a reward';
}

function modeLabel(modes: readonly DisplayMode[]): string {
    return modes.length === 1 ? modes[0] + ' mode' : modes.join(', ') + ' modes';
}

/**
 * Heuristic authoring warnings for a compiled manifest. These never replace
 * validation errors and do not change CLI exit status.
 */
export function lintManifest(manifest: ModManifest, locate: ManifestPathLocator): LintWarning[] {
    const warnings: LintWarning[] = [];
    const add = (manifestPath: string, message: string): void => {
        warnings.push({ location: locate(manifestPath), message });
    };

    const reachable = reachableScenes(manifest);
    for (const [sceneId] of sceneEntries(manifest)) {
        if (!reachable.has(sceneId)) {
            add('/scenes/' + sceneId, 'Orphan scene ' + sceneId
                + ': no offer, receive target, command or NEXT choice reaches it.');
        }
    }

    const setStamps = new Set<string>();
    for (const effect of effectsOf(manifest)) {
        if ('stamp' in effect) setStamps.add(effect.stamp);
        else if ('claim' in effect) setStamps.add(effect.claim);
    }
    for (const [sceneId, scene] of sceneEntries(manifest)) {
        for (const choice of scene.choices) {
            for (const stamp of conditionStamps(choice.when)) {
                if (setStamps.has(stamp)) continue;
                add('/scenes/' + sceneId + '/choices/' + choice.key, 'Choice ' + choice.key
                    + ' in scene ' + sceneId + ' tests stamp ' + stamp
                    + ', which no effect in the package sets.');
            }
        }
    }
    for (const command of manifest.commands ?? []) {
        for (const stamp of conditionStamps(command.when)) {
            if (setStamps.has(stamp)) continue;
            add('/commands/' + command.id, 'Menu command ' + command.id + ' tests stamp ' + stamp
                + ', which no effect in the package sets.');
        }
    }

    const readStates = new Set<string>();
    const readStamps = new Set<string>();
    for (const condition of conditionsOf(manifest)) {
        visitCondition(condition, child => {
            if ('field' in child) readStates.add(child.field);
            else if ('stamp' in child) readStamps.add(child.stamp);
        });
    }
    for (const command of manifest.commands ?? []) {
        if (command.when) continue;
        const scene = manifest.scenes?.[command.scene];
        if (!scene) continue;
        for (const choice of scene.choices) {
            if (!('effects' in choice) || choice.when) continue;
            const reward = choice.effects.find(effect =>
                ('give' in effect && effect.qty > 0)
                || ('gold' in effect && effect.gold > 0)
                || ('world' in effect && effect.by > 0));
            if (!reward) continue;
            const changedStates = new Set<string>();
            const changedStamps = new Set<string>();
            for (const effect of choice.effects) {
                if ('set' in effect) changedStates.add(effect.set);
                else if ('increment' in effect) changedStates.add(effect.increment);
                else if ('stamp' in effect) changedStamps.add(effect.stamp);
                else if ('claim' in effect) changedStamps.add(effect.claim);
            }
            if (Array.from(changedStates).some(state => readStates.has(state))
                || Array.from(changedStamps).some(stamp => readStamps.has(stamp))) continue;
            add('/commands/' + command.id, 'Menu command ' + command.id + ' has no WHEN and opens scene '
                + command.scene + ', whose choice ' + choice.key + ' gives ' + rewardText(reward)
                + ' with no WHEN and changes no state or stamp that any condition reads.');
        }
    }

    const observeTakes = new Set<string>();
    for (const hook of manifest.hooks ?? []) {
        if (hook.kind !== 'observe') continue;
        for (const effect of hook.effects) {
            if ('take' in effect) observeTakes.add(effect.take);
        }
    }
    const takeScenes = new Map<string, Set<string>>();
    for (const [sceneId, scene] of sceneEntries(manifest)) {
        for (const choice of scene.choices) {
            if (!('effects' in choice)) continue;
            for (const effect of choice.effects) {
                if (!('take' in effect)) continue;
                let scenes = takeScenes.get(effect.take);
                if (!scenes) {
                    scenes = new Set<string>();
                    takeScenes.set(effect.take, scenes);
                }
                scenes.add(sceneId);
            }
        }
    }
    const sceneModes = reachableModes(manifest);
    for (const itemId of Object.keys(manifest.items ?? {})) {
        if (observeTakes.has(itemId)) continue;
        const scenes = takeScenes.get(itemId);
        if (!scenes || scenes.size === 0) continue;
        const present = DISPLAY_MODES.filter(mode =>
            Array.from(scenes).some(sceneId => sceneModes.get(sceneId)?.has(mode)));
        const missing = DISPLAY_MODES.filter(mode => !present.includes(mode));
        if (missing.length === 0) continue;
        const reachText = present.length > 0
            ? 'reached only in ' + modeLabel(present)
            : 'not reached in any display mode';
        add('/items/' + itemId, 'Item ' + itemId + ' has no take ending reachable in ' + modeLabel(missing)
            + '; its take effects are in scenes ' + reachText + '.');
    }
    return warnings;
}
