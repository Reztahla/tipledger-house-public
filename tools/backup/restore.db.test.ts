import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { MONEY_RECONCILED_SQL } from './restore';

// Runs against the local Supabase database only, inside a transaction that is
// always rolled back. Skipped when the local stack is not running.
const CONTAINER = 'supabase_db_tipledger-house';
const HOUSEHOLD = '00000000-0000-0000-0000-00000000b001';

function psql(sql: string) {
  return spawnSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-At', '-q'], {
    input: sql,
    encoding: 'utf8',
  });
}

const localDatabase = psql('select 1;').status === 0;

function reconciled(startedOn: string | null, openings: string[]): string[] {
  const started = startedOn ? `'${startedOn}'` : 'null';
  const rows = openings.map((effectiveOn) => `insert into public.ledger_transactions (household_id, kind, effective_on, signed_amount_cents, reason)
      values ('${HOUSEHOLD}', 'opening', '${effectiveOn}', 10000, 'Synthetic opening');`).join('\n');
  const result = psql(`begin;
    select ${MONEY_RECONCILED_SQL};
    insert into public.households (id, name, ledger_started_on) values ('${HOUSEHOLD}', 'Synthetic restore ledger', ${started});
    ${rows}
    select ${MONEY_RECONCILED_SQL};
    rollback;`);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim().split('\n');
}

describe.skipIf(!localDatabase)('restored opening balances (local PostgreSQL)', () => {
  it('accepts a started ledger with one opening dated at its start', () => {
    expect(reconciled('2026-08-03', ['2026-08-03'])).toEqual(['t', 't']);
  });

  it('accepts a ledger that has not started and has no opening', () => {
    expect(reconciled(null, [])).toEqual(['t', 't']);
  });

  it('rejects a started ledger whose opening balance is missing', () => {
    expect(reconciled('2026-08-03', [])).toEqual(['t', 'f']);
  });

  it('rejects an opening balance dated before the ledger start', () => {
    expect(reconciled('2026-08-03', ['2026-08-02'])).toEqual(['t', 'f']);
  });

  it('rejects an opening balance dated after the ledger start', () => {
    expect(reconciled('2026-08-03', ['2026-08-04'])).toEqual(['t', 'f']);
  });

  it('rejects an opening balance on a ledger that has not started', () => {
    expect(reconciled(null, ['2026-08-03'])).toEqual(['t', 'f']);
  });
});
