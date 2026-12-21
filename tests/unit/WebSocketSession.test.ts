import { WebSocketSession } from '@lordts/core/net/WebSocketSession';

describe('WebSocketSession', () => {
    test('accepts input up to the configured buffer limit', async () => {
        const session = new WebSocketSession();

        session.deliverKeys('AB');

        await expect(session.getkey()).resolves.toBe('A');
        await expect(session.getkey()).resolves.toBe('B');
    });

    test('closes the session when buffered input exceeds the safety limit', async () => {
        const session = new WebSocketSession();
        const overflowHandler = jest.fn<void, [string]>();

        session.setInputOverflowHandler(overflowHandler);
        session.deliverKeys('A'.repeat(4096));
        session.deliverKeys('B');

        expect(overflowHandler).toHaveBeenCalledWith(expect.stringContaining('input buffer exceeded'));
        await expect(session.getkey()).resolves.toBe('CONNECTION_CLOSED');
    });

    test('getstr can suppress typed input echo for the modern UI field', async () => {
        const session = new WebSocketSession();
        let output = '';
        session.setOutputHandler(data => { output += data; });

        session.deliverKeys('Hero\r');

        await expect(session.getstr({ len: 20, crlf: false, echo: false })).resolves.toBe('Hero');
        expect(output).toBe('');
    });

    test('getstr echoes typed input by default', async () => {
        const session = new WebSocketSession();
        let output = '';
        session.setOutputHandler(data => { output += data; });

        session.deliverKeys('Hero\r');

        await expect(session.getstr({ len: 20, crlf: false })).resolves.toBe('Hero');
        expect(output).toBe('Hero');
    });
});

    test('stats recompute only after new input and skip unchanged payloads', async () => {
        const session = new WebSocketSession();
        const send = jest.fn<void, [Record<string, unknown>]>();
        let hp = 10;
        session.setStatsHandler(stats => send(stats as unknown as Record<string, unknown>));
        session.setStatsProvider(() => ({ name: 'Hero', hp }) as never);

        await session.waitkey(0);
        expect(send).toHaveBeenCalledTimes(1);

        // Repeated idle polling with no new input skips both provider and send.
        await session.waitkey(0);
        expect(send).toHaveBeenCalledTimes(1);

        session.deliverKeys('A');
        hp = 5;
        await session.waitkey(0);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0]).toEqual({ name: 'Hero', hp: 5 });

        session.deliverKeys('B');
        await session.waitkey(0);
        expect(send).toHaveBeenCalledTimes(2);
    });

    test('stats skip unchanged payloads while refreshing after new input', async () => {
        const session = new WebSocketSession();
        const provider = jest.fn(() => ({ name: 'Hero' }) as never);
        const send = jest.fn();
        session.setStatsProvider(provider);
        session.setStatsHandler(send);

        await session.waitkey(0);
        expect(provider).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledTimes(1);

        session.deliverKeys('\r');
        await session.waitkey(0);
        expect(provider).toHaveBeenCalledTimes(2);
        expect(send).toHaveBeenCalledTimes(1);
    });
