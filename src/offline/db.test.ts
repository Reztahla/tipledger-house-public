import { beforeEach, describe, expect, it, vi } from 'vitest';

const dexie = vi.hoisted(() => ({
  clear: vi.fn(),
  put: vi.fn(),
  get: vi.fn(),
  del: vi.fn(),
  transaction: vi.fn(),
  primaryKeys: vi.fn(),
  bulkDelete: vi.fn(),
  close: vi.fn(),
  deleteDatabase: vi.fn(),
  opened: 0,
}));

vi.mock('dexie', () => {
  class FakeDexie {
    static delete = dexie.deleteDatabase;
    drafts: unknown;
    constructor(public name: string) {
      dexie.opened += 1;
    }
    // Like Dexie, the table appears once the schema is declared.
    version() {
      return {
        stores: () => {
          this.drafts = {
            clear: dexie.clear,
            put: dexie.put,
            get: dexie.get,
            delete: dexie.del,
            toCollection: () => ({ primaryKeys: dexie.primaryKeys }),
            bulkDelete: dexie.bulkDelete,
          };
        },
      };
    }
    transaction = dexie.transaction;
    close = dexie.close;
  }
  return { default: FakeDexie };
});

async function loadDb() {
  vi.resetModules();
  return import('./db');
}

describe('clearAllDraftRecords', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dexie.opened = 0;
    dexie.clear.mockResolvedValue(undefined);
    dexie.put.mockResolvedValue(undefined);
    dexie.get.mockResolvedValue(undefined);
    dexie.del.mockResolvedValue(undefined);
    dexie.transaction.mockImplementation(async (_mode: string, _table: unknown, callback: () => Promise<unknown>) => callback());
    dexie.deleteDatabase.mockResolvedValue(undefined);
    vi.stubGlobal('indexedDB', {});
  });

  it('clears the drafts table', async () => {
    const { clearAllDraftRecords } = await loadDb();
    await expect(clearAllDraftRecords()).resolves.toBe('cleared');
    expect(dexie.clear).toHaveBeenCalledOnce();
    expect(dexie.deleteDatabase).not.toHaveBeenCalled();
  });

  it('has nothing to erase where IndexedDB does not exist', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const { clearAllDraftRecords } = await loadDb();
    await expect(clearAllDraftRecords()).resolves.toBe('cleared');
    expect(dexie.opened).toBe(0);
  });

  it('retries a failed clear once before reporting success', async () => {
    dexie.clear.mockRejectedValueOnce(new Error('transaction aborted'));
    const { clearAllDraftRecords } = await loadDb();
    await expect(clearAllDraftRecords()).resolves.toBe('cleared');
    expect(dexie.clear).toHaveBeenCalledTimes(2);
    expect(dexie.deleteDatabase).not.toHaveBeenCalled();
  });

  it('falls back to deleting the database, which later saves reopen', async () => {
    dexie.clear.mockRejectedValue(new Error('transaction aborted'));
    const { clearAllDraftRecords, getDraftRecordStorage } = await loadDb();
    const storage = getDraftRecordStorage();
    await expect(clearAllDraftRecords()).resolves.toBe('cleared');
    expect(dexie.clear).toHaveBeenCalledTimes(2);
    expect(dexie.close).toHaveBeenCalledOnce();
    expect(dexie.deleteDatabase).toHaveBeenCalledExactlyOnceWith('tipledger-offline');

    const opened = dexie.opened;
    await storage!.save({ key: 'synthetic', version: 1, draft: {}, updatedAt: 0 });
    expect(dexie.opened).toBe(opened + 1);
    expect(dexie.put).toHaveBeenCalledWith({ key: 'synthetic', version: 1, draft: {}, updatedAt: 0 });
  });

  it('rejects when neither the clear nor the delete worked', async () => {
    dexie.clear.mockRejectedValue(new Error('transaction aborted'));
    dexie.deleteDatabase.mockRejectedValue(new Error('blocked'));
    const { clearAllDraftRecords, DraftCleanupError } = await loadDb();
    await expect(clearAllDraftRecords()).rejects.toBeInstanceOf(DraftCleanupError);
  });

  it('erases nothing once it has been superseded', async () => {
    const { clearAllDraftRecords } = await loadDb();
    await expect(clearAllDraftRecords({ shouldProceed: () => false })).resolves.toBe('superseded');
    expect(dexie.clear).not.toHaveBeenCalled();
    expect(dexie.deleteDatabase).not.toHaveBeenCalled();
  });

  it.each([
    ['retry', 1, 1],
    ['database delete', 2, 2],
  ])('stops before the %s when a newer session starts during a slow cleanup', async (_step, allowedChecks, clears) => {
    dexie.clear.mockRejectedValue(new Error('transaction aborted'));
    let checks = 0;
    const { clearAllDraftRecords } = await loadDb();
    await expect(clearAllDraftRecords({
      shouldProceed: () => {
        checks += 1;
        return checks <= allowedChecks;
      },
    })).resolves.toBe('superseded');
    expect(dexie.clear).toHaveBeenCalledTimes(clears);
    expect(dexie.deleteDatabase).not.toHaveBeenCalled();
  });

  describe('deleteDraftRecordsWhere', () => {
    const isForeign = (key: string) => key.startsWith('other:');

    beforeEach(() => {
      dexie.primaryKeys.mockResolvedValue(['mine:1', 'other:1', 'other:2']);
      dexie.bulkDelete.mockResolvedValue(undefined);
    });

    it('deletes only the matching records and never clears the table or the database', async () => {
      const { deleteDraftRecordsWhere } = await loadDb();
      await expect(deleteDraftRecordsWhere(isForeign)).resolves.toBe('cleared');
      expect(dexie.bulkDelete).toHaveBeenCalledExactlyOnceWith(['other:1', 'other:2']);
      expect(dexie.clear).not.toHaveBeenCalled();
      expect(dexie.deleteDatabase).not.toHaveBeenCalled();
    });

    it('retries once, then rejects without touching the records it should keep', async () => {
      dexie.bulkDelete.mockRejectedValueOnce(new Error('transaction aborted'));
      const { deleteDraftRecordsWhere, DraftCleanupError } = await loadDb();
      await expect(deleteDraftRecordsWhere(isForeign)).resolves.toBe('cleared');
      expect(dexie.bulkDelete).toHaveBeenCalledTimes(2);

      dexie.primaryKeys.mockRejectedValue(new Error('unreadable'));
      await expect(deleteDraftRecordsWhere(isForeign)).rejects.toBeInstanceOf(DraftCleanupError);
      expect(dexie.clear).not.toHaveBeenCalled();
      expect(dexie.deleteDatabase).not.toHaveBeenCalled();
    });

    it('deletes nothing once a newer session has started', async () => {
      let checks = 0;
      const { deleteDraftRecordsWhere } = await loadDb();
      await expect(deleteDraftRecordsWhere(isForeign, {
        shouldProceed: () => (checks += 1) <= 1,
      })).resolves.toBe('superseded');
      expect(dexie.bulkDelete).not.toHaveBeenCalled();
    });
  });

  describe('getDraftRecordStorage monotonic save and revision-checked clear', () => {
    it('preserves a high-water mark across save, clear, and recreate with the same timestamp so the old revision cannot clear the replacement', async () => {
      const rows = new Map<string, { key: string; version: number; draft: unknown; updatedAt: number }>();
      dexie.get.mockImplementation(async (key: string) => rows.get(key));
      dexie.put.mockImplementation(async (record: { key: string; version: number; draft: unknown; updatedAt: number }) => {
        rows.set(record.key, record);
      });
      dexie.del.mockImplementation(async (key: string) => {
        rows.delete(key);
      });

      const { DRAFT_CLOCK_KEY, getDraftRecordStorage } = await loadDb();
      const storage = getDraftRecordStorage()!;

      const firstRevision = await storage.save({ key: 'k', version: 1, draft: { note: 'first' }, updatedAt: 1000 });
      expect(firstRevision).toBe(1000);
      expect(Object.keys(rows.get('k')!).sort()).toEqual(['draft', 'key', 'updatedAt', 'version']);

      await expect(storage.clear('k', firstRevision as number)).resolves.toBe(true);
      expect(rows.has('k')).toBe(false);
      expect(rows.get(DRAFT_CLOCK_KEY)?.updatedAt).toBe(1000);

      // Clock repeats 1000 (or moves backward): recreated draft must still get a strictly higher revision.
      const replacementRevision = await storage.save({ key: 'k', version: 1, draft: { note: 'replacement' }, updatedAt: 1000 });
      expect(replacementRevision).toBe(1001);

      // A stale tab still holding `firstRevision` (1000) cannot delete the replacement draft.
      await expect(storage.clear('k', firstRevision as number)).resolves.toBe(false);
      expect(rows.get('k')).toEqual({ key: 'k', version: 1, draft: { note: 'replacement' }, updatedAt: 1001 });

      // The matching replacement revision clears normally.
      await expect(storage.clear('k', replacementRevision as number)).resolves.toBe(true);
      expect(rows.has('k')).toBe(false);
    });

    it('records the high-water mark when clearing a legacy draft written before the clock key existed', async () => {
      const rows = new Map<string, { key: string; version: number; draft: unknown; updatedAt: number }>();
      rows.set('k', { key: 'k', version: 1, draft: { note: 'legacy' }, updatedAt: 2000 });
      dexie.get.mockImplementation(async (key: string) => rows.get(key));
      dexie.put.mockImplementation(async (record: { key: string; version: number; draft: unknown; updatedAt: number }) => {
        rows.set(record.key, record);
      });
      dexie.del.mockImplementation(async (key: string) => {
        rows.delete(key);
      });

      const { getDraftRecordStorage } = await loadDb();
      const storage = getDraftRecordStorage()!;

      await expect(storage.clear('k', 2000)).resolves.toBe(true);
      const nextRevision = await storage.save({ key: 'k', version: 1, draft: { note: 'new' }, updatedAt: 2000 });
      expect(nextRevision).toBe(2001);
      await expect(storage.clear('k', 2000)).resolves.toBe(false);
      expect(rows.get('k')?.draft).toEqual({ note: 'new' });
    });

    describe('version guard', () => {
      type Row = { key: string; version: number; draft: unknown; updatedAt: number; baseVersion?: number; revision?: number; acceptedVersion?: number };
      const guard = { acceptedKey: 'accepted', metaKey: 'meta' };
      let rows: Map<string, Row>;

      beforeEach(() => {
        rows = new Map();
        dexie.get.mockImplementation(async (key: string) => rows.get(key));
        dexie.put.mockImplementation(async (record: Row) => {
          rows.set(record.key, record);
        });
        dexie.del.mockImplementation(async (key: string) => {
          rows.delete(key);
        });
      });

      it('rejects a draft made against an older version than the accepted one and deletes the one already stored', async () => {
        const { DRAFT_CLOCK_KEY, getDraftRecordStorage } = await loadDb();
        const storage = getDraftRecordStorage()!;

        await expect(storage.save({ key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 }, { ...guard, baseVersion: 4 })).resolves.toBe(1000);
        const transactions = dexie.transaction.mock.calls.length;
        await storage.acceptVersion(guard, 'k', 6);
        expect(dexie.transaction).toHaveBeenCalledTimes(transactions + 1);
        expect(rows.has('k')).toBe(false);
        expect(rows.has('meta')).toBe(false);
        expect(rows.get('accepted')).toMatchObject({ acceptedVersion: 6 });
        expect(rows.get(DRAFT_CLOCK_KEY)?.updatedAt).toBe(1000);

        await expect(storage.save({ key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 }, { ...guard, baseVersion: 5 })).resolves.toBe(false);
        expect(rows.has('k')).toBe(false);
        expect(rows.has('meta')).toBe(false);

        await expect(storage.save({ key: 'k', version: 1, draft: { cash: '45.00' }, updatedAt: 1000 }, { ...guard, baseVersion: 6 })).resolves.toBe(1001);
        await storage.acceptVersion(guard, 'k', 5);
        expect(rows.get('accepted')).toMatchObject({ acceptedVersion: 6 });
        expect(rows.get('k')).toMatchObject({ draft: { cash: '45.00' } });
        expect(rows.get('meta')).toMatchObject({ baseVersion: 6, revision: 1001 });
      });

      it('keeps the draft record at its four v1 fields and writes the base version to the metadata record in the same transaction', async () => {
        const { getDraftRecordStorage } = await loadDb();
        const storage = getDraftRecordStorage()!;

        await storage.save({ key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 }, { ...guard, baseVersion: 4 });
        expect(dexie.transaction).toHaveBeenCalledOnce();
        expect(rows.get('k')).toEqual({ key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 });
        expect(rows.get('meta')).toMatchObject({ key: 'meta', baseVersion: 4, revision: 1000 });

        await expect(storage.clear('k', 999, 'meta')).resolves.toBe(false);
        expect(rows.has('meta')).toBe(true);
        await expect(storage.clear('k', 1000, 'meta')).resolves.toBe(true);
        expect(dexie.transaction).toHaveBeenCalledTimes(3);
        expect(rows.has('k')).toBe(false);
        expect(rows.has('meta')).toBe(false);
      });

      it('writes the unresolved mark to the metadata record in the draft’s transaction and drops it on the next resolved write', async () => {
        const { getDraftRecordStorage } = await loadDb();
        const storage = getDraftRecordStorage()!;
        await storage.acceptVersion(guard, 'k', 5);
        dexie.transaction.mockClear();

        await expect(storage.save({ key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 }, { ...guard, baseVersion: 4, unresolvedConflict: true })).resolves.toBe(false);
        await expect(storage.save({ key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 }, { ...guard, baseVersion: 5, unresolvedConflict: true })).resolves.toBe(1000);
        expect(dexie.transaction).toHaveBeenCalledTimes(2);
        expect(rows.get('k')).toEqual({ key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 });
        expect(rows.get('meta')).toEqual({ key: 'meta', version: 1, draft: null, updatedAt: 0, baseVersion: 5, revision: 1000, unresolvedConflict: true });

        await expect(storage.save({ key: 'k', version: 1, draft: { cash: '30.00' }, updatedAt: 1000 }, { ...guard, baseVersion: 5, unresolvedConflict: false })).resolves.toBe(1001);
        expect(rows.get('meta')).toEqual({ key: 'meta', version: 1, draft: null, updatedAt: 0, baseVersion: 5, revision: 1001 });
      });

      it('leaves a draft whose metadata belongs to another revision, or that has none, to the revision-checked clear', async () => {
        const { getDraftRecordStorage } = await loadDb();
        const storage = getDraftRecordStorage()!;

        await storage.save({ key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 }, { ...guard, baseVersion: 4 });
        // A previous build rewrote the draft without touching the metadata record.
        rows.set('k', { key: 'k', version: 1, draft: { cash: '45.00' }, updatedAt: 1001 });
        await storage.acceptVersion(guard, 'k', 6);
        expect(rows.get('k')).toMatchObject({ draft: { cash: '45.00' } });

        rows.delete('meta');
        await storage.acceptVersion(guard, 'k', 7);
        expect(rows.get('k')).toMatchObject({ draft: { cash: '45.00' } });

        // Saving without a base version drops metadata left by an earlier draft.
        rows.set('meta', { key: 'meta', version: 1, draft: null, updatedAt: 0, baseVersion: 4, revision: 1000 });
        await storage.save({ key: 'k', version: 1, draft: {}, updatedAt: 1000 }, guard);
        expect(rows.has('meta')).toBe(false);
      });

      it('reads a draft, its metadata and its accepted version inside one read-only transaction', async () => {
        const { getDraftRecordStorage } = await loadDb();
        const storage = getDraftRecordStorage()!;
        await storage.save({ key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 }, { ...guard, baseVersion: 4 });
        await storage.acceptVersion({ acceptedKey: 'accepted', metaKey: 'other-meta' }, 'other', 6);
        dexie.transaction.mockClear();
        dexie.get.mockClear();
        let open = false;
        const readsInside: boolean[] = [];
        dexie.transaction.mockImplementation(async (_mode: string, _table: unknown, callback: () => Promise<unknown>) => {
          open = true;
          try {
            return await callback();
          } finally {
            open = false;
          }
        });
        dexie.get.mockImplementation(async (key: string) => {
          readsInside.push(open);
          return rows.get(key);
        });

        await expect(storage.loadGuarded('k', guard)).resolves.toEqual({
          record: { key: 'k', version: 1, draft: { cash: '50.00' }, updatedAt: 1000 },
          meta: expect.objectContaining({ baseVersion: 4, revision: 1000 }),
          accepted: expect.objectContaining({ acceptedVersion: 6 }),
        });
        expect(dexie.transaction).toHaveBeenCalledOnce();
        expect(dexie.transaction.mock.calls[0][0]).toBe('r');
        expect(readsInside).toEqual([true, true, true]);
      });
    });
  });
});
