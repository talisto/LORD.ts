import { PLAYER_CLASSES, PLAYER_FLAGS, PLAYER_STATS, type Condition } from '../../mods/Contract';
import type { Line } from './Source';

/** A condition always consumes the final clause. No executable expressions. */
export function condition(line: Line): Condition {
    function either(depth: number): Condition {
        const any = [both(depth)];
        while (line.accept('OR')) any.push(both(depth));
        return any.length === 1 ? any[0] : { any };
    }

    function both(depth: number): Condition {
        const all = [term(depth)];
        while (line.accept('AND')) all.push(term(depth));
        return all.length === 1 ? all[0] : { all };
    }

    function term(depth: number): Condition {
        if (depth > 16) line.fail('Expression nesting too deep', line.column);
        if (line.accept('NOT')) return { not: term(depth + 1) };
        if (line.accept('(')) {
            const group = either(depth + 1);
            line.expect(')');
            return group;
        }
        if (line.accept('CANCARRY')) {
            line.expect('(');
            const canCarry = line.word();
            line.expect(')');
            return { canCarry };
        }
        const column = line.column;
        const ref = line.word();
        if (ref.toLowerCase() === '&day') {
            if (line.accept('>=')) return { day: { min: line.numeric() } };
            if (line.accept('<=')) return { day: { max: line.numeric() } };
            line.expect('=');
            const value = line.numeric();
            return { day: { min: value, max: value } };
        }
        if (ref.toLowerCase() === '&beacon') return { beacon: true };
        const [scope, id, ...extra] = ref.split('.');
        if (!id || extra.length) line.fail('Invalid reference ' + ref, column);
        switch (scope.toLowerCase()) {
            case '&stamp': return { stamp: id };
            case '&item':
                if (line.accept('>=')) return { item: id, countGte: line.numeric() };
                line.expect('<');
                return { item: id, countLt: line.numeric() };
            case '&claimed': return { claimed: id };
            case '&world': {
                if (line.accept('>=')) return { world: id, gte: line.numeric() };
                if (line.accept('<=')) return { world: id, lte: line.numeric() };
                if (line.accept('>')) return { world: id, gt: line.numeric() };
                if (line.accept('<')) return { world: id, lt: line.numeric() };
                if (line.accept('<>')) {
                    const check = { world: id, eq: line.scalar() };
                    return { not: check };
                }
                line.expect('=');
                return { world: id, eq: line.scalar() };
            }
            case '&quest': {
                const field = id;
                if (line.accept('>=')) return { field, gte: line.numeric() };
                if (line.accept('<=')) return { field, lte: line.numeric() };
                if (line.accept('>')) return { field, gt: line.numeric() };
                if (line.accept('<')) return { field, lt: line.numeric() };
                if (line.accept('<>')) {
                    const check = { field, eq: line.scalar() };
                    return { not: check };
                }
                line.expect('=');
                return { field, eq: line.scalar() };
            }
            case '&config': {
                if (line.accept('>=')) return { setting: id, gte: line.numeric() };
                if (line.accept('<=')) return { setting: id, lte: line.numeric() };
                if (line.accept('>')) return { setting: id, gt: line.numeric() };
                if (line.accept('<')) return { setting: id, lt: line.numeric() };
                if (line.accept('<>')) {
                    const check = { setting: id, eq: line.scalar() };
                    return { not: check };
                }
                line.expect('=');
                return { setting: id, eq: line.scalar() };
            }
            case '&player': {
                if (id === 'class') {
                    line.expect('=');
                    const value = line.text();
                    const eq = PLAYER_CLASSES.find(c => c === value);
                    if (!eq) return line.fail('Unknown player class ' + value);
                    return { player: 'class', eq };
                }
                if (id === 'married') {
                    line.expect('=');
                    if (line.accept('TRUE')) return { player: 'married', eq: true };
                    line.expect('FALSE');
                    return { player: 'married', eq: false };
                }
                if (id === 'sex') {
                    line.expect('=');
                    const value = line.text();
                    if (value !== 'M' && value !== 'F') return line.fail('Unknown player sex ' + value);
                    return { player: 'sex', eq: value };
                }
                const flag = PLAYER_FLAGS.find(candidate => candidate === id);
                if (flag) {
                    line.expect('=');
                    if (line.accept('TRUE')) return { player: flag, eq: true };
                    line.expect('FALSE');
                    return { player: flag, eq: false };
                }
                const player = PLAYER_STATS.find(stat => stat === id);
                if (!player) return line.fail('Unknown player stat ' + id, column);
                if (line.accept('>=')) return { player, min: line.numeric() };
                if (line.accept('<=')) return { player, max: line.numeric() };
                line.expect('=');
                const value = line.numeric();
                return { player, min: value, max: value };
            }
            default: return line.fail('Unknown reference ' + ref, column);
        }
    }

    const parsed = either(0);
    line.finish();
    return parsed;
}
