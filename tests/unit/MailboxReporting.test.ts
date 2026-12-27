import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStorage } from '@lordts/storage/SqliteStorage';
import { DatStorage } from '@lordts/storage/DatStorage';

test.each(['sqlite', 'dat'])('%s mailbox summaries and reading order do not consume mail', backend => {
    const dir = mkdtempSync(join(tmpdir(), 'lord-mail-'));
    const storage = backend === 'sqlite' ? new SqliteStorage(':memory:') : new DatStorage(dir);
    try {
        storage.sendMail(0, 'first\n`-000\n`-012');
        storage.sendMail(2, 'unsigned');
        storage.sendMail(0, '`-012\n`-12\nlast');
        const boxes = storage.listMailboxes();
        expect(boxes).toHaveLength(2);
        expect(boxes).toContainEqual(expect.objectContaining({ to_record: 0, lines: 6, senders: [0, 12] }));
        expect(boxes).toContainEqual(expect.objectContaining({ to_record: 2, lines: 1, senders: [] }));
        const page = storage.readMailbox(0, Number.MAX_SAFE_INTEGER, 3);
        expect(page.map(r => r.line)).toEqual(['`-012', '`-12', 'last']);
        expect(storage.readMailbox(0, page[0].id, 3).map(r => r.line)).toEqual(['first', '`-000', '`-012']);
        expect(storage.countAllMail()).toBe(7);
        storage.deleteMail(0);
        expect(storage.listMailboxes()).toHaveLength(1);
    } finally {
        storage.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
