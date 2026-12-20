import * as fs from 'fs';
import * as path from 'path';
import type {
    ModuleAmountHint,
    ModuleHintChoice,
    ModuleHints,
    ModulePromptHint,
} from '@lordts/core/GameEvents';

export const MODULE_HINTS_FILE = 'hints.json';

const MAX_FILE_BYTES = 64 * 1024;
const MAX_TITLE = 80;
const MAX_PARAGRAPH = 480;
const MAX_PROMPTS = 32;
const MAX_CHOICES = 16;
const MAX_FIELD = 80;
const SAFE_PORTRAIT = /^\/?img\/[A-Za-z0-9_./-]+\.(png|jpe?g|webp)$/i;
const SAFE_PROMPT_ID = /^[A-Za-z0-9_-]{1,48}$/;

function cleanText(value: unknown, max: number): string | undefined {
    if (typeof value !== 'string') return undefined;
    let text = '';
    for (const ch of value.replace(/\r\n?/g, '\n')) {
        const code = ch.charCodeAt(0);
        if (code === 127 || (code < 32 && code !== 10 && code !== 9)) continue;
        text += ch;
    }
    text = text.trim();
    if (!text || text.length > max) return undefined;
    return text;
}

function cleanLine(value: unknown, max: number): string | undefined {
    const text = cleanText(value, max);
    if (!text || text.includes('\n')) return undefined;
    return text;
}

function validPortrait(value: unknown): string | undefined {
    if (typeof value !== 'string' || value.length > 120) return undefined;
    if (!SAFE_PORTRAIT.test(value) || value.includes('..')) return undefined;
    return value.startsWith('/') ? value.slice(1) : value;
}

function validKey(value: unknown): string | undefined {
    if (typeof value !== 'string' || value.length === 0 || value.length > 16) return undefined;
    if (value === '\r') return value;
    for (const ch of value) {
        const code = ch.charCodeAt(0);
        if (code < 32 || code === 127) return undefined;
    }
    return value;
}

function validateChoices(value: unknown): ModuleHintChoice[] | null {
    if (!Array.isArray(value) || value.length === 0 || value.length > MAX_CHOICES) return null;
    const seen = new Set<string>();
    const choices: ModuleHintChoice[] = [];
    for (const item of value) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const record = item as Record<string, unknown>;
        const key = validKey(record.key);
        const label = cleanLine(record.label, MAX_FIELD);
        if (!key || !label || seen.has(key)) return null;
        seen.add(key);
        choices.push({ key, label });
    }
    return choices;
}

function validateAmount(value: unknown): ModuleAmountHint | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const amount: ModuleAmountHint = {};
    if (record.label !== undefined) {
        const label = cleanLine(record.label, MAX_FIELD);
        if (!label) return null;
        amount.label = label;
    }
    if (record.placeholder !== undefined) {
        const placeholder = cleanLine(record.placeholder, MAX_FIELD);
        if (!placeholder) return null;
        amount.placeholder = placeholder;
    }
    if (record.help !== undefined) {
        const help = cleanLine(record.help, 160);
        if (!help) return null;
        amount.help = help;
    }
    if (!amount.label && !amount.placeholder && !amount.help) return null;
    return amount;
}

function validatePromptHint(value: unknown): ModulePromptHint | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    const hint: ModulePromptHint = {};
    if (record.paragraph !== undefined) {
        const paragraph = cleanText(record.paragraph, MAX_PARAGRAPH);
        if (!paragraph) return null;
        hint.paragraph = paragraph;
    }
    if (record.choices !== undefined) {
        const choices = validateChoices(record.choices);
        if (!choices) return null;
        hint.choices = choices;
    }
    if (record.amount !== undefined) {
        const amount = validateAmount(record.amount);
        if (!amount) return null;
        hint.amount = amount;
    }
    if (!hint.paragraph && !hint.choices && !hint.amount) return null;
    return hint;
}

/**
 * Validate a declarative module hint manifest. Hints are pure data: strings,
 * allowlisted local image paths and bounded lists. Unknown fields are ignored;
 * any malformed known field rejects the whole manifest so the client falls
 * back to plain Game text controls.
 */
export function validateModuleHints(value: unknown): ModuleHints | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    if (record.version !== 1) return undefined;

    const hints: ModuleHints = { version: 1 };
    if (record.title !== undefined) {
        const title = cleanLine(record.title, MAX_TITLE);
        if (!title) return undefined;
        hints.title = title;
    }
    if (record.portrait !== undefined) {
        const portrait = validPortrait(record.portrait);
        if (!portrait) return undefined;
        hints.portrait = portrait;
    }
    if (record.paragraph !== undefined) {
        const paragraph = cleanText(record.paragraph, MAX_PARAGRAPH);
        if (!paragraph) return undefined;
        hints.paragraph = paragraph;
    }
    if (record.prompts !== undefined) {
        if (!record.prompts || typeof record.prompts !== 'object' || Array.isArray(record.prompts)) return undefined;
        const entries = Object.entries(record.prompts as Record<string, unknown>);
        if (entries.length > MAX_PROMPTS) return undefined;
        const prompts: Record<string, ModulePromptHint> = {};
        for (const [promptId, raw] of entries) {
            if (!SAFE_PROMPT_ID.test(promptId)) return undefined;
            if (promptId === '__proto__' || promptId === 'constructor' || promptId === 'prototype') return undefined;
            const hint = validatePromptHint(raw);
            if (!hint) return undefined;
            prompts[promptId] = hint;
        }
        if (entries.length > 0) hints.prompts = prompts;
    }
    return hints;
}

/** Read optional `<module dir>/hints.json`; missing or invalid files are ignored. */
export function loadModuleHints(modulePath: string): ModuleHints | undefined {
    if (!modulePath) return undefined;
    const hintsPath = path.join(path.dirname(modulePath), MODULE_HINTS_FILE);
    try {
        const stat = fs.statSync(hintsPath);
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return undefined;
        const parsed: unknown = JSON.parse(fs.readFileSync(hintsPath, 'utf8'));
        return validateModuleHints(parsed);
    } catch (_error) {
        return undefined;
    }
}
