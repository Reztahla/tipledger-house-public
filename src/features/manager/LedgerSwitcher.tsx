import { useManagerView } from '../../app/HouseholdProvider';

const OVERVIEW = 'overview';

/** Organization owners and managers only: staff get no switcher at all. */
export function LedgerSwitcher() {
  const view = useManagerView();
  if (!view) {
    return null;
  }

  const staffLedgers = view.staffLedgers.data ?? [];
  const ownLedgerListed = staffLedgers.some((ledger) => ledger.householdId === view.ownHouseholdId);
  const activeListed = view.activeHouseholdId === null
    || view.activeHouseholdId === view.ownHouseholdId
    || staffLedgers.some((ledger) => ledger.householdId === view.activeHouseholdId);

  return (
    <div className="ledger-switcher">
      {view.organizations.length > 1 ? (
        <select
          aria-label="Organization"
          onChange={(event) => view.selectOrganization(event.target.value)}
          value={view.activeOrganizationId}
        >
          {view.organizations.map((organization) => (
            <option key={organization.id} value={organization.id}>{organization.name}</option>
          ))}
        </select>
      ) : null}
      <select
        aria-label="Ledger"
        onChange={(event) => {
          if (event.target.value === OVERVIEW) {
            view.selectOverview();
          } else {
            view.selectLedger(event.target.value);
          }
        }}
        value={activeListed ? view.activeHouseholdId ?? OVERVIEW : ''}
      >
        {activeListed ? null : <option disabled value="">Staff ledger</option>}
        <option value={OVERVIEW}>Payday overview</option>
        {view.ownHouseholdId && !ownLedgerListed ? <option value={view.ownHouseholdId}>My ledger</option> : null}
        {staffLedgers.map((ledger) => (
          <option key={ledger.householdId} value={ledger.householdId}>{ledger.displayName}</option>
        ))}
      </select>
      {view.isReadOnlyManager ? <span className="source-tag">Read-only</span> : null}
    </div>
  );
}
