import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as nodemailer from 'nodemailer';
import { sendGameOverNotification } from '@lordts/core/net/AdminNotify';

jest.mock('nodemailer', () => ({
    createTransport: jest.fn(),
}));

const SMTP_KEYS = [
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_SECURE',
    'SMTP_USER',
    'SMTP_PASS',
    'SMTP_FROM',
    'SMTP_TO',
    'CONTACT_TO',
];

describe('sendGameOverNotification', () => {
    const originalEnv: Record<string, string | undefined> = {};
    let tmpDir: string;
    let flagPath: string;
    let sendMail: jest.Mock;
    let createTransport: jest.Mock;

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lord-admin-notify-'));
        flagPath = path.join(tmpDir, 'gameover_notified');
        for (const key of SMTP_KEYS) {
            originalEnv[key] = process.env[key];
            delete process.env[key];
        }
        sendMail = jest.fn().mockResolvedValue(undefined);
        createTransport = nodemailer.createTransport as jest.Mock;
        createTransport.mockReset();
        createTransport.mockReturnValue({ sendMail });
    });

    afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        for (const key of SMTP_KEYS) {
            if (originalEnv[key] === undefined) delete process.env[key];
            else process.env[key] = originalEnv[key];
        }
        jest.restoreAllMocks();
    });

    function configureSmtp(): void {
        process.env.SMTP_HOST = 'smtp.example.com';
        process.env.SMTP_PORT = '465';
        process.env.SMTP_SECURE = 'true';
        process.env.SMTP_USER = 'lord@example.com';
        process.env.SMTP_PASS = 'secret';
        process.env.SMTP_FROM = 'lord@example.com';
    }

    test('falls back to CONTACT_TO and writes the flag after a successful send', async () => {
        configureSmtp();
        process.env.CONTACT_TO = 'admin@example.com';

        await expect(sendGameOverNotification('Hero', flagPath)).resolves.toBe(true);

        expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({
            host: 'smtp.example.com',
            port: 465,
            secure: true,
        }));
        expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
            from: 'lord@example.com',
            to: 'admin@example.com',
            subject: 'LORD: Game Over - Reset Required',
        }));
        expect(fs.existsSync(flagPath)).toBe(true);

        await expect(sendGameOverNotification('Hero', flagPath)).resolves.toBe(false);
        expect(sendMail).toHaveBeenCalledTimes(1);
    });

    test('prefers SMTP_TO over CONTACT_TO', async () => {
        configureSmtp();
        process.env.SMTP_TO = 'ops@example.com';
        process.env.CONTACT_TO = 'admin@example.com';

        await sendGameOverNotification('Hero', flagPath);

        expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({
            to: 'ops@example.com',
        }));
    });

    test('does not write the flag when SMTP is not fully configured', async () => {
        configureSmtp();
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        await expect(sendGameOverNotification('Hero', flagPath)).resolves.toBe(false);

        expect(createTransport).not.toHaveBeenCalled();
        expect(fs.existsSync(flagPath)).toBe(false);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('SMTP is not fully configured'));

        process.env.SMTP_TO = 'admin@example.com';
        await expect(sendGameOverNotification('Hero', flagPath)).resolves.toBe(true);
        expect(sendMail).toHaveBeenCalledTimes(1);
    });

    test('does not write the flag when sending fails so a later attempt can retry', async () => {
        configureSmtp();
        process.env.SMTP_TO = 'admin@example.com';
        sendMail.mockRejectedValueOnce(new Error('SMTP timeout'));
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(sendGameOverNotification('Hero', flagPath)).resolves.toBe(false);

        expect(fs.existsSync(flagPath)).toBe(false);
        expect(error).toHaveBeenCalledWith(
            '[AdminNotify] Failed to send game-over email:',
            'SMTP timeout',
        );

        await expect(sendGameOverNotification('Hero', flagPath)).resolves.toBe(true);
        expect(sendMail).toHaveBeenCalledTimes(2);
    });
});
