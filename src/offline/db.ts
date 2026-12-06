import Dexie, { type Table } from 'dexie';

export type StoredDraftRecord = {
  key: string;
  version: number;
  draft: unknown;
  updatedAt: number;
};

/**
 * Records kept beside an edit draft in the same table. The draft record keeps
 * the four fields above, which is all a previous build's parser accepts.
 */
type StoredCompanionRecord = StoredDraftRecord & {
  /** Metadata record: shift version the draft was made against. */
  baseVersion?: number;
  /** Metadata record: `updatedAt` revision of the draft `baseVersion` describes. */
  revision?: number;
  /** Metadata record: the draft still holds values the user has not chosen over a newer saved version. */
  unresolvedConflict?: true;
  /** Accepted-version record: the newest shift version saved from this browser. */
  acceptedVersion?: number;
};

/** Keys of the records kept beside one shift's edit draft. */
export type DraftVersionGuard = {
  acceptedKey: string;
  metaKey: string;
};

export type GuardedDraftRecords = {
  record: unknown;
  meta: unknown;
  accepted: unknown;
};

export type DraftRecordStorage = {
  /**
   * Deletes `key`. When `expectedUpdatedAt` is provided, deletes atomically
   * only if the stored record still has that exact monotonic `updatedAt`
   * revision. Returns `false` when a newer revision was preserved. The
   * metadata record under `metaKey` is deleted with the draft.
   */
  clear(key: string, expectedUpdatedAt?: number, metaKey?: string): Promise<boolean | void>;
  load(key: string): Promise<unknown>;
  /** Reads a draft, its metadata and its accepted version in one read-only transaction. */
  loadGuarded(key: string, guard: DraftVersionGuard): Promise<GuardedDraftRecords>;
  /**
   * Persists `record` with a strictly monotonic per-key `updatedAt` inside a
   * single transaction and returns the committed `updatedAt` revision.
   * With a `guard`, the same transaction stores `baseVersion` in the metadata
   * record; when the accepted version is newer than `baseVersion`, nothing is
   * written and `false` is returned.
   */
  save(record: StoredDraftRecord, guard?: DraftVersionGuard & { baseVersion?: number; unresolvedConflict?: boolean }): Promise<number | false | void>;
  /**
   * In one transaction, raises the accepted version to at least `version` and
   * deletes the draft under `draftKey`, with its metadata, if it was made
   * against an older shift version.
   */
  acceptVersion(guard: DraftVersionGuard, draftKey: string, version: number): Promise<void>;
};

class TipLedgerOfflineDatabase extends Dexie {
  drafts!: Table<StoredCompanionRecord, string>;

  constructor() {
    super(DATABASE_NAME);
    this.version(1).stores({ drafts: '&key, updatedAt' });
  }
}

const DATABASE_NAME = 'tipledger-offline';
const CLEAR_ATTEMPTS = 2;
/** Monotonic high-water mark stored in the v1 drafts table so deleting a draft never lets a clock rollback reuse its revision. */
export const DRAFT_CLOCK_KEY = 'tipledger:draft-clock:v1';

let database: TipLedgerOfflineDatabase | undefined;

function openDatabase(): TipLedgerOfflineDatabase {
  database ??= new TipLedgerOfflineDatabase();
  return database;
}

export class DraftCleanupError extends Error {
  constructor(cause: unknown) {
    super('draft_cleanup_failed', { cause });
    this.name = 'DraftCleanupError';
  }
}

export type DraftCleanupOptions = {
  /**
   * Asked before each destructive step. Returning false stops a cleanup that a
   * newer session has overtaken, so it can't erase that session's drafts.
   */
  shouldProceed?: () => boolean;
};

function supportsIndexedDb(): boolean {
  try {
    return typeof globalThis.indexedDB !== 'undefined';
  } catch {
    return false;
  }
}

/**
 * Erases every stored draft: clears the table, retries once, then falls back
 * to deleting the database. Resolves 'cleared' once nothing is left and
 * 'superseded' if `shouldProceed` stopped it; rejects with DraftCleanupError
 * when the browser would not erase the drafts.
 */
export async function clearAllDraftRecords(options: DraftCleanupOptions = {}): Promise<'cleared' | 'superseded'> {
  if (!supportsIndexedDb()) {
    return 'cleared';
  }
  const shouldProceed = options.shouldProceed ?? (() => true);

  for (let attempt = 0; attempt < CLEAR_ATTEMPTS; attempt += 1) {
    if (!shouldProceed()) {
      return 'superseded';
    }
    try {
      await openDatabase().drafts.clear();
      return 'cleared';
    } catch {
      // Retried, then handed to the fallback below.
    }
  }

  if (!shouldProceed()) {
    return 'superseded';
  }
  try {
    database?.close();
    database = undefined;
    await Dexie.delete(DATABASE_NAME);
    return 'cleared';
  } catch (error) {
    throw new DraftCleanupError(error);
  }
}

/**
 * Deletes the stored drafts whose key `shouldDelete` accepts and keeps the
 * rest, retrying once. Rejects with DraftCleanupError when the browser would
 * not list or delete them.
 */
export async function deleteDraftRecordsWhere(
  shouldDelete: (key: string) => boolean,
  options: DraftCleanupOptions = {},
): Promise<'cleared' | 'superseded'> {
  if (!supportsIndexedDb()) {
    return 'cleared';
  }
  const shouldProceed = options.shouldProceed ?? (() => true);

  let failure: unknown;
  for (let attempt = 0; attempt < CLEAR_ATTEMPTS; attempt += 1) {
    if (!shouldProceed()) {
      return 'superseded';
    }
    try {
      const drafts = openDatabase().drafts;
      const keys = (await drafts.toCollection().primaryKeys()).filter(shouldDelete);
      if (!shouldProceed()) {
        return 'superseded';
      }
      await drafts.bulkDelete(keys);
      return 'cleared';
    } catch (error) {
      failure = error;
    }
  }
  throw new DraftCleanupError(failure);
}

export function getDraftRecordStorage(): DraftRecordStorage | undefined {
  if (!supportsIndexedDb()) {
    return undefined;
  }

  try {
    openDatabase();
    // Reopened on use: the cleanup fallback may have deleted the database.
    return {
      clear: async (key, expectedUpdatedAt, metaKey) => {
        const db = openDatabase();
        return db.transaction('rw', db.drafts, async () => {
          const existing = await db.drafts.get(key);
          if (!existing) {
            if (metaKey !== undefined) await db.drafts.delete(metaKey);
            return true;
          }
          if (expectedUpdatedAt !== undefined && existing.updatedAt !== expectedUpdatedAt) {
            return false;
          }
          const clock = await db.drafts.get(DRAFT_CLOCK_KEY);
          if (existing.updatedAt > (clock?.updatedAt ?? -1)) {
            await db.drafts.put({ key: DRAFT_CLOCK_KEY, version: 1, draft: null, updatedAt: existing.updatedAt });
          }
          await db.drafts.delete(key);
          if (metaKey !== undefined) await db.drafts.delete(metaKey);
          return true;
        });
      },
      load: async (key) => openDatabase().drafts.get(key),
      loadGuarded: async (key, guard) => {
        const db = openDatabase();
        return db.transaction('r', db.drafts, async () => ({
          record: await db.drafts.get(key),
          meta: await db.drafts.get(guard.metaKey),
          accepted: await db.drafts.get(guard.acceptedKey),
        }));
      },
      save: async (record, guard) => {
        const db = openDatabase();
        return db.transaction('rw', db.drafts, async () => {
          if (guard?.baseVersion !== undefined) {
            const accepted = await db.drafts.get(guard.acceptedKey);
            if (guard.baseVersion < (accepted?.acceptedVersion ?? -1)) {
              return false;
            }
          }
          const existing = await db.drafts.get(record.key);
          const clock = await db.drafts.get(DRAFT_CLOCK_KEY);
          const updatedAt = Math.max(
            record.updatedAt,
            (existing?.updatedAt ?? -1) + 1,
            (clock?.updatedAt ?? -1) + 1,
          );
          await db.drafts.put({ key: DRAFT_CLOCK_KEY, version: 1, draft: null, updatedAt });
          await db.drafts.put({ key: record.key, version: record.version, draft: record.draft, updatedAt });
          if (guard?.baseVersion !== undefined) {
            await db.drafts.put({ key: guard.metaKey, version: 1, draft: null, updatedAt: 0, baseVersion: guard.baseVersion, revision: updatedAt, ...(guard.unresolvedConflict ? { unresolvedConflict: true as const } : {}) });
          } else if (guard) {
            await db.drafts.delete(guard.metaKey);
          }
          return updatedAt;
        });
      },
      acceptVersion: async (guard, draftKey, version) => {
        const db = openDatabase();
        await db.transaction('rw', db.drafts, async () => {
          const accepted = await db.drafts.get(guard.acceptedKey);
          const acceptedVersion = Math.max(version, accepted?.acceptedVersion ?? -1);
          if (acceptedVersion !== accepted?.acceptedVersion) {
            await db.drafts.put({ key: guard.acceptedKey, version: 1, draft: null, updatedAt: 0, acceptedVersion });
          }
          const existing = await db.drafts.get(draftKey);
          const meta = await db.drafts.get(guard.metaKey);
          if (!existing) {
            if (meta) await db.drafts.delete(guard.metaKey);
            return;
          }
          // Metadata of another revision says nothing about this draft.
          const baseVersion = meta?.revision === existing.updatedAt ? meta.baseVersion : undefined;
          if (baseVersion === undefined || baseVersion >= acceptedVersion) {
            return;
          }
          const clock = await db.drafts.get(DRAFT_CLOCK_KEY);
          if (existing.updatedAt > (clock?.updatedAt ?? -1)) {
            await db.drafts.put({ key: DRAFT_CLOCK_KEY, version: 1, draft: null, updatedAt: existing.updatedAt });
          }
          await db.drafts.delete(draftKey);
          await db.drafts.delete(guard.metaKey);
        });
      },
    };
  } catch {
    return undefined;
  }
}
