import { ManifestError, validateDefinition } from '../../mods/Validate';
import type { ModManifest } from '../../mods/Contract';
import { Parser } from './Parser';
import { scan } from './Source';

export interface CompiledLady {
    readonly manifest: ModManifest;
    /** Resolve a manifest path such as /scenes/yard to a source location. */
    location(manifestPath: string): string;
}

export function compileLadySource(source: string, input: string | Buffer): CompiledLady {
    const lines = scan(source, input);
    if (!lines.length) throw new Error(source + ':1:1: Expected @verreq 500');
    const parser = new Parser(lines);
    const definition = parser.parse();
    const location = (manifestPath: string): string => parser.location(manifestPath).location();
    try {
        return { manifest: validateDefinition(source, definition), location };
    } catch (error) {
        if (!(error instanceof ManifestError)) throw error;
        const path = error.location.slice(source.length);
        return parser.location(path).fail(error.reason + (path ? ' (' + path + ')' : ''));
    }
}

export function compileLady(source: string, input: string | Buffer): ModManifest {
    return compileLadySource(source, input).manifest;
}
