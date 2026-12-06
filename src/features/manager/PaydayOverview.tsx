import { useManagerView } from '../../app/HouseholdProvider';
import type { OrgStaffLedger } from '../../db/organizations';
import { edmontonToday } from '../../domain/edmontonTime';
import { UNPAID_AGING_THRESHOLD_DAYS } from '../../domain/payoutAutoMatch';
import { shiftPlainDate } from '../../domain/weekDueBack';
import { formatMediumDate, formatMoney } from '../../ui/format';
import { Glyph } from '../../ui/Icons';
import { TransientState } from '../../ui/RouteIllustration';
import { useSignOut } from '../settings/useSignOut';

function shiftCount(count: number): string {
  return `${count} unpaid ${count === 1 ? 'shift' : 'shifts'}`;
}

type StaffRowProps = {
  agingCutoff: string;
  ledger: OrgStaffLedger;
  onSelect: (householdId: string) => void;
};

function StaffRow({ agingCutoff, ledger, onSelect }: StaffRowProps) {
  const aged = ledger.oldestUnpaidWorkDate !== null && ledger.oldestUnpaidWorkDate <= agingCutoff;
  const id = (part: string) => `payday-overview-${part}-${ledger.householdId}`;
  const describedBy = [id('balance'), id('count'), ledger.oldestUnpaidWorkDate ? id('oldest') : null, id('payout')]
    .filter(Boolean)
    .join(' ');
  return (
    <li>
      <button
        aria-describedby={describedBy}
        aria-label={`Open ${ledger.displayName}`}
        className="history-row payday-overview__row"
        onClick={() => onSelect(ledger.householdId)}
        type="button"
      >
        <span className="history-row__body">
          <strong>{ledger.displayName}</strong>
          <span className="history-row__meta" id={id('count')}>{shiftCount(ledger.unpaidShiftCount)}</span>
          {ledger.oldestUnpaidWorkDate ? (
            <span className="history-row__meta" id={id('oldest')}>
              Oldest unpaid {formatMediumDate(ledger.oldestUnpaidWorkDate)}
              {aged ? <> <span className="status-tag">{UNPAID_AGING_THRESHOLD_DAYS}d+</span></> : null}
            </span>
          ) : null}
          <span className="history-row__meta" id={id('payout')}>
            {ledger.lastPayoutOn ? `Last payout ${formatMediumDate(ledger.lastPayoutOn)}` : 'No payouts'}
          </span>
        </span>
        <span className="history-row__amount" id={id('balance')}>{formatMoney(ledger.outstandingBalanceCents)}</span>
        <Glyph name="chevron-right" size={16} />
      </button>
    </li>
  );
}

export function PaydayOverview() {
  const view = useManagerView();
  const { signingOut, signOutError, signOut } = useSignOut();
  if (!view) {
    return null;
  }

  // Aged once the oldest unpaid shift is at least the threshold in Edmonton days old.
  const agingCutoff = shiftPlainDate(edmontonToday(), -UNPAID_AGING_THRESHOLD_DAYS);
  const { data, isError, isPending } = view.staffLedgers;

  return (
    <main className="payday-overview">
      <header className="page-header">
        <h1>Payday overview</h1>
      </header>
      {isPending ? (
        <TransientState kind="loading">
          <p role="status">Loading staff ledgers…</p>
        </TransientState>
      ) : null}
      {isError ? (
        <TransientState kind="error">
          <p role="alert">Unable to load staff ledgers. Please refresh.</p>
        </TransientState>
      ) : null}
      {data ? (
        <section aria-label="Staff ledgers" className="card">
          {data.length === 0 ? <p className="empty-copy">No staff ledgers yet.</p> : (
            <ul className="row-list">
              {data.map((ledger) => (
                <StaffRow
                  agingCutoff={agingCutoff}
                  key={ledger.householdId}
                  ledger={ledger}
                  onSelect={view.selectLedger}
                />
              ))}
            </ul>
          )}
        </section>
      ) : null}
      <button className="button-secondary" disabled={signingOut} onClick={() => void signOut()} type="button">
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
      {signOutError ? <p role="alert">{signOutError}</p> : null}
    </main>
  );
}
