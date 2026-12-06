import { BottomNav } from './BottomNav';
import { useManagerView } from './HouseholdProvider';
import { ConnectionBanner } from '../offline/ConnectionBanner';
import { LedgerSwitcher } from '../features/manager/LedgerSwitcher';
import { PaydayOverview } from '../features/manager/PaydayOverview';
import { AppRoutes } from './routes';

export function AppShell() {
  const managerView = useManagerView();
  const onOverview = managerView !== null && managerView.activeHouseholdId === null;

  return (
    <div className="app-shell">
      <ConnectionBanner />
      <LedgerSwitcher />
      {onOverview ? <PaydayOverview /> : (
        <>
          {/* Keyed so no page state carries from one ledger to the next. */}
          <AppRoutes key={managerView?.activeHouseholdId ?? 'own'} />
          <BottomNav />
        </>
      )}
    </div>
  );
}
