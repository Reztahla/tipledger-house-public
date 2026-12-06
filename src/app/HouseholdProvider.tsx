import { ReactNode, createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../db/client';
import {
  OrganizationRepositoryError,
  isJwtIssuedInFuture,
  isOrgManagedHousehold,
  listManagedOrganizations,
  listOrgStaffLedgers,
  type ManagedOrganization,
  type OrgStaffLedger,
} from '../db/organizations';
import { shiftDetail } from '../db/shiftQueries';
import { subscribeHouseholdChanges, type HouseholdChange } from '../db/realtime';
import { TransientState } from '../ui/RouteIllustration';

/* eslint-disable react-refresh/only-export-components */

type Household = {
  householdId: string;
  /** 'manager' when an organization owner or manager is reading the ledger. */
  role: 'owner' | 'editor' | 'manager';
  userId: string;
  /** True when the ledger is open through organization access: nothing in it can be changed. */
  isReadOnlyManager: boolean;
  /** The organization a read-only ledger belongs to; undefined on an editable ledger of one's own. */
  payPeriodScope?: string;
};

type HouseholdMembership = {
  householdId: string;
  role: 'owner' | 'editor';
  /** The organization the ledger belongs to, or null for a personal ledger. */
  organizationId: string | null;
};

type Access = {
  membership: HouseholdMembership | null;
  organizations: ManagedOrganization[];
  /** The user's own ledger belongs to an organization they manage. */
  ownLedgerReadOnly: boolean;
};

type ManagerView = {
  organizations: ManagedOrganization[];
  activeOrganizationId: string;
  staffLedgers: {
    data: OrgStaffLedger[] | undefined;
    isPending: boolean;
    isError: boolean;
  };
  ownHouseholdId: string | null;
  /** The open ledger, or null on the Payday overview. */
  activeHouseholdId: string | null;
  isReadOnlyManager: boolean;
  selectOrganization: (organizationId: string) => void;
  selectOverview: () => void;
  selectLedger: (householdId: string) => void;
};

type Selection = {
  organizationId?: string;
  /** null is the Payday overview; undefined is the default view. */
  householdId?: string | null;
};

type HouseholdProviderProps = {
  children: ReactNode;
  userId: string;
};

class HouseholdAccessError extends Error {}

/**
 * PostgREST answers PGRST303 "JWT issued at future" when it reads a fresh
 * token's issue time as ahead of its own clock, which can trail the auth
 * server's by a second right after sign-in. Only that code with that message
 * is retried: never another PGRST303 (an expired token, a bad claim), and
 * never any other 401 or 403.
 */
const CLOCK_SKEW_RETRIES = 2;
const CLOCK_SKEW_RETRY_DELAY_MS = 1100;

class ClockSkewError extends Error {}

function isClockSkew(error: unknown): boolean {
  return error instanceof ClockSkewError
    || (error instanceof OrganizationRepositoryError
      && isJwtIssuedInFuture({ code: error.code, message: error.serverMessage }));
}

async function retryClockSkew<T>(load: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await load();
    } catch (error) {
      if (attempt >= CLOCK_SKEW_RETRIES || !isClockSkew(error)) {
        throw error;
      }
      await new Promise((resolve) => {
        setTimeout(resolve, CLOCK_SKEW_RETRY_DELAY_MS);
      });
    }
  }
}

const HouseholdContext = createContext<Household | null>(null);
const ManagerViewContext = createContext<ManagerView | null>(null);

const householdQueryKeys = {
  shift: (householdId: string, entityId: string) => [
    ['shifts', householdId],
    ['home-report', householdId],
    ['home-week-due-back', householdId],
    ['analytics', householdId],
    ['payouts', householdId],
    ['planned-shifts', householdId],
    shiftDetail(householdId, entityId),
    ['settings', 'audit', householdId],
  ],
  ledger_transaction: (householdId: string) => [
    ['payouts', householdId],
    ['home-report', householdId],
    ['home-week-due-back', householdId],
    ['analytics', householdId],
    ['shifts', householdId],
    ['shift', householdId],
    ['settings', 'audit', householdId],
  ],
};

async function resolveHousehold(userId: string): Promise<HouseholdMembership> {
  const { data, error } = await supabase
    .from('household_members')
    .select('household_id, role, households(organization_id)')
    .eq('user_id', userId)
    .in('role', ['owner', 'editor'])
    .order('created_at', { ascending: true })
    .limit(2);

  if (error) {
    if (isJwtIssuedInFuture(error)) {
      throw new ClockSkewError('Unable to resolve household access.');
    }
    throw new Error('Unable to resolve household access.');
  }

  if (data.length !== 1) {
    throw new HouseholdAccessError('A signed-in account must have exactly one household membership.');
  }

  const membership = data[0];
  if (membership.role !== 'owner' && membership.role !== 'editor') {
    throw new HouseholdAccessError('The household membership does not grant application access.');
  }

  return {
    householdId: membership.household_id,
    role: membership.role,
    organizationId: membership.households?.organization_id ?? null,
  };
}

// Staff manage no organization, so a failed lookup leaves them on their own
// ledger exactly as before. The server refuses every manager write regardless.
async function resolveAccess(userId: string): Promise<Access> {
  const [organizations, membership] = await Promise.all([
    retryClockSkew(listManagedOrganizations).catch((): ManagedOrganization[] => []),
    retryClockSkew(() => resolveHousehold(userId)).catch((error: unknown) => {
      if (error instanceof HouseholdAccessError) {
        return null;
      }
      throw error;
    }),
  ]);

  if (organizations.length === 0) {
    if (!membership) {
      throw new HouseholdAccessError('A signed-in account must have exactly one household membership.');
    }
    return { membership, organizations, ownLedgerReadOnly: false };
  }

  const ownLedgerReadOnly = membership
    ? await isOrgManagedHousehold(membership.householdId).catch(() => true)
    : false;
  return { membership, organizations, ownLedgerReadOnly };
}

function invalidateAffectedQueries(
  change: HouseholdChange,
  householdId: string,
  invalidateQueries: (filters: { queryKey: readonly string[] }) => Promise<void>,
) {
  const keys = change.entityType === 'shift' ? householdQueryKeys.shift(householdId, change.entityId)
    : change.entityType === 'ledger_transaction' ? householdQueryKeys.ledger_transaction(householdId) : [];
  keys.forEach((queryKey) => {
    void invalidateQueries({ queryKey });
  });
}

export function HouseholdProvider({ children, userId }: HouseholdProviderProps) {
  const queryClient = useQueryClient();
  const [selection, setSelection] = useState<Selection>({});
  const access = useQuery({
    queryKey: ['membership', userId],
    queryFn: () => resolveAccess(userId),
  });

  const membership = access.data?.membership ?? null;
  const organizations = access.data?.organizations;
  const isManager = organizations !== undefined && organizations.length > 0;
  const ownLedgerEditable = membership !== null && !access.data?.ownLedgerReadOnly;
  const activeOrganizationId = isManager
    ? (organizations.find((organization) => organization.id === selection.organizationId) ?? organizations[0]).id
    : undefined;
  const defaultHouseholdId = !isManager || ownLedgerEditable ? membership?.householdId ?? null : null;
  const activeHouseholdId = isManager && selection.householdId !== undefined ? selection.householdId : defaultHouseholdId;
  const viewingOwnLedger = membership !== null && activeHouseholdId === membership.householdId;
  const isReadOnlyManager = isManager && !(viewingOwnLedger && ownLedgerEditable);

  // A manager's own ledger stays with its own organization whichever one is selected.
  const readOnlyOrganizationId = !isReadOnlyManager
    ? undefined
    : viewingOwnLedger
      ? membership.organizationId ?? undefined
      : activeOrganizationId;

  const staffLedgers = useQuery({
    queryKey: ['org-staff-ledgers', activeOrganizationId],
    queryFn: () => listOrgStaffLedgers(activeOrganizationId as string),
    enabled: activeOrganizationId !== undefined,
  });

  // Broadcasts go to a ledger's own members only.
  const subscribedHouseholdId = viewingOwnLedger ? membership.householdId : undefined;
  useEffect(() => {
    if (!subscribedHouseholdId) {
      return;
    }

    return subscribeHouseholdChanges(subscribedHouseholdId, (change) => {
      invalidateAffectedQueries(change, subscribedHouseholdId, queryClient.invalidateQueries.bind(queryClient));
    }, () => {
      void queryClient.refetchQueries({
        type: 'active',
        predicate: ({ queryKey }) => (queryKey[0] === 'settings' ? queryKey[2] : queryKey[1]) === subscribedHouseholdId
          && queryKey[0] !== 'membership',
      });
    });
  }, [subscribedHouseholdId, queryClient]);

  const household = useMemo<Household | null>(() => {
    if (!activeHouseholdId) {
      return null;
    }
    return {
      householdId: activeHouseholdId,
      role: isReadOnlyManager || !membership ? 'manager' : membership.role,
      userId,
      isReadOnlyManager,
      payPeriodScope: readOnlyOrganizationId,
    };
  }, [activeHouseholdId, isReadOnlyManager, membership, readOnlyOrganizationId, userId]);

  const managerView = useMemo<ManagerView | null>(() => {
    if (!organizations || activeOrganizationId === undefined) {
      return null;
    }
    return {
      organizations,
      activeOrganizationId,
      staffLedgers: {
        data: staffLedgers.data,
        isPending: staffLedgers.isPending,
        isError: staffLedgers.isError,
      },
      ownHouseholdId: membership?.householdId ?? null,
      activeHouseholdId,
      isReadOnlyManager,
      selectOrganization: (organizationId) => setSelection({ organizationId, householdId: null }),
      selectOverview: () => setSelection((current) => ({ ...current, householdId: null })),
      selectLedger: (householdId) => setSelection((current) => ({ ...current, householdId })),
    };
  }, [
    organizations,
    activeOrganizationId,
    staffLedgers.data,
    staffLedgers.isPending,
    staffLedgers.isError,
    membership,
    activeHouseholdId,
    isReadOnlyManager,
  ]);

  if (access.isPending) {
    return (
      <main className="auth-gate">
        <TransientState kind="loading">
          <p role="status">Loading your household…</p>
        </TransientState>
      </main>
    );
  }

  if (access.isError) {
    const message = access.error instanceof HouseholdAccessError
      ? 'Access unavailable. Your account is not linked to a TipLedger household.'
      : 'Unable to resolve household access. Please try again.';
    return (
      <main className="auth-gate">
        <TransientState kind="error">
          <p role="alert">{message}</p>
        </TransientState>
      </main>
    );
  }

  return (
    <ManagerViewContext.Provider value={managerView}>
      <HouseholdContext.Provider value={household}>{children}</HouseholdContext.Provider>
    </ManagerViewContext.Provider>
  );
}

export function useHousehold(): Household {
  const household = useContext(HouseholdContext);

  if (!household) {
    throw new Error('useHousehold must be used inside HouseholdProvider.');
  }

  return household;
}

/** The organization switcher's state, or null for staff, who manage no organization. */
export function useManagerView(): ManagerView | null {
  return useContext(ManagerViewContext);
}
