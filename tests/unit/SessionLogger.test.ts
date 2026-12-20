import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { GameEvents } from '@lordts/core/GameEvents';
import { buildSessionLogFilename, buildSessionLogPath, SessionLogger } from '@lordts/core/net/SessionLogger';

describe('SessionLogger', () => {
    let tmpDir: string;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-session-logger-'));
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    test('keeps readable filenames for ordinary usernames', () => {
        expect(buildSessionLogFilename('Spork')).toBe('Spork.log');
    });

    test('prompt diagnostics keep options but omit view data', async () => {
        const runtimeDir = path.join(tmpDir, 'runtime');
        const events = new GameEvents({ mode: 'modern', viewsEnabled: true });
        const logger = new SessionLogger(runtimeDir, 'Spork', events, 'debug');
        events.emitPrompt('bank_menu', [{ key: 'D', label: 'Deposit' }], 'key', undefined, {
            kind: 'bank',
            complete: false,
            data: { phase: 'bank_menu', hand: 600, bank: 2550 },
        });
        events.emitSocial('mail_received', { lines: 1, text: ['private mail text'] });
        logger.close();
        await new Promise(resolve => setTimeout(resolve, 30));

        const log = fs.readFileSync(buildSessionLogPath(runtimeDir, 'Spork'), 'utf8');
        expect(log).toContain('[PROMPT] bank_menu');
        expect(log).toContain('opts=[D:Deposit]');
        expect(log).not.toContain('2550');
        expect(log).not.toContain('"hand"');
        expect(log).not.toContain('"view"');
        expect(log).toContain('[SOCIAL] mail_received');
        expect(log).not.toContain('private mail text');
    });

    test('sanitizes traversal-like usernames before creating log files', () => {
        const runtimeDir = path.join(tmpDir, 'runtime');
        const logDir = path.join(runtimeDir, 'logs');
        const expectedFilename = buildSessionLogFilename('../../index.php');
        const expectedPath = buildSessionLogPath(runtimeDir, '../../index.php');

        expect(path.dirname(expectedPath)).toBe(logDir);
        expect(expectedPath.startsWith(logDir + path.sep)).toBe(true);
        expect(expectedFilename).toMatch(/\.log$/);
        expect(expectedFilename).toContain('index.php');
        expect(expectedFilename).toContain('_');
    });
});