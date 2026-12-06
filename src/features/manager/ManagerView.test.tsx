import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type MembershipRow = { household_id: string; role: string; households?: { organization_id: string | null } };

const membershipQuery = vi.hoisted(() => ({
  select: vi.fn(),
  eq: vi.fn(),
  in: vi.fn(),
  order: vi.fn(),
  limit: vi.fn(),
}));
const supabase = vi.hoisted(() => ({ auth: { signOut: vi.fn() }, from: vi.fn(), rpc: vi.fn() }));
const realtime = vi.hoisted(() => ({ subscribeHouseholdChanges: vi.fn() }));

vi.mock('../../db/client', () => ({ supabase }));
vi.mock('../../db/realtime', () => realtime);
vi.mock('../../offline/ConnectionBanner', () => ({ ConnectionBanner: () => null }));
vi.mock('../../offline/db', () => ({ clearAllDraftRecords: vi.fn() }));
vi.mock('../../app/routes', async () => {
  const { useHousehold } = await import('../../app/HouseholdProvider');
  const { PeriodPicker } = await import('../analytics/PeriodPicker');
  return {
    AppRoutes: () => {
      const household = useHousehold();
      return (
        <>
          <output>{`${household.householdId}:${household.role}:${household.isReadOnlyManager}`}</output>
          <PeriodPicker
            anchorScope={household.payPeriodScope}
            onEndDateChange={vi.fn()}
            onPresetChange={vi.fn()}
            onStartDateChange={vi.fn()}
            preset="month"
            value={{ startDate: '2026-11-01', endDate: '2026-11-30' }}
          />
        </>
      );
    },
  };
});

import { AppShell } from '../../app/AppShell';
import { HouseholdProvider } from '../../app/HouseholdProvider';

const userId = '00000000-0000-0000-0000-000000000001';
const ownHouseholdId = '00000000-0000-0000-0000-000000000100';
const staffAId = '00000000-0000-0000-0000-000000000110';
const staffBId = '00000000-0000-0000-0000-000000000120';
const organizationId = '00000000-0000-0000-0000-000000000900';
const secondOrganizationId = '00000000-0000-0000-0000-000000000901';

function organization(id: string, name: string, role = 'manager') {
  return { id, name, currency: 'CAD', timezone: 'America/Edmonton', role };
}

function ledgerRow(overrides: Record<string, unknown>) {
  return {
    household_id: staffAId,
    household_name: 'Synthetic Ledger A',
    staff_user_id: '00000000-0000-0000-0000-000000000011',
    staff_display_name: 'Synthetic Staff A',
    outstanding_balance_cents: 12_345,
    unpaid_shift_count: 3,
    oldest_unpaid_work_date: '2026-11-13',
    last_payout_on: '2026-11-06',
    last_shift_work_date: '2026-11-20',
    ...overrides,
  };
}

let memberships: MembershipRow[];
let organizations: ReturnType<typeof organization>[];
let ledgersByOrganization: Record<string, unknown[]>;
let ownLedgerManaged: boolean;

function renderShell() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <HouseholdProvider userId={userId}>
          <AppShell />
        </HouseholdProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('manager read-only view', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => store.clear(),
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() { return store.size; },
    });
    vi.clearAllMocks();
    // Noon on November 27, 2026 in Edmonton.
    vi.useFakeTimers({ now: new Date('2026-11-27T18:00:00.000Z'), toFake: ['Date'] });
    memberships = [];
    organizations = [organization(organizationId, 'Synthetic Bistro')];
    ledgersByOrganization = {
      [organizationId]: [
        ledgerRow({}),
        ledgerRow({
          household_id: staffBId,
          household_name: 'Synthetic Ledger B',
          staff_display_name: null,
          outstanding_balance_cents: 5,
          unpaid_shift_count: 1,
          oldest_unpaid_work_date: '2026-11-14',
          last_payout_on: null,
        }),
      ],
    };
    ownLedgerManaged = false;
    membershipQuery.select.mockReturnValue(membershipQuery);
    membershipQuery.eq.mockReturnValue(membershipQuery);
    membershipQuery.in.mockReturnValue(membershipQuery);
    membershipQuery.order.mockReturnValue(membershipQuery);
    membershipQuery.limit.mockImplementation(() => Promise.resolve({ data: memberships, error: null }));
    supabase.from.mockReturnValue(membershipQuery);
    supabase.rpc.mockImplementation((name: string, args?: { p_organization_id?: string }) => {
      if (name === 'list_managed_organizations') {
        return Promise.resolve({ data: organizations, error: null });
      }
      if (name === 'list_org_staff_ledgers') {
        return Promise.resolve({ data: ledgersByOrganization[args?.p_organization_id ?? ''] ?? [], error: null });
      }
      if (name === 'is_org_manager_for_household') {
        return Promise.resolve({ data: ownLedgerManaged, error: null });
      }
      return Promise.resolve({ data: null, error: { code: '42501', message: 'refused' } });
    });
    realtime.subscribeHouseholdChanges.mockReturnValue(vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('gives staff their own ledger with no organization chrome', async () => {
    organizations = [];
    memberships = [{ household_id: ownHouseholdId, role: 'owner' }];
    renderShell();

    expect(await screen.findByText(`${ownHouseholdId}:owner:false`)).toBeVisible();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText('Read-only')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Payday overview' })).not.toBeInTheDocument();
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith('list_managed_organizations');
    expect(realtime.subscribeHouseholdChanges).toHaveBeenCalledWith(ownHouseholdId, expect.any(Function), expect.any(Function));
  });

  it('keeps staff on their ledger when the organization lookup fails', async () => {
    organizations = [];
    memberships = [{ household_id: ownHouseholdId, role: 'editor' }];
    supabase.rpc.mockRejectedValue(new Error('network'));
    renderShell();

    expect(await screen.findByText(`${ownHouseholdId}:editor:false`)).toBeVisible();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('opens a manager with no ledger of their own on the Payday overview', async () => {
    renderShell();

    expect(await screen.findByRole('heading', { name: 'Payday overview' })).toBeVisible();
    expect(screen.getByText('Read-only')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Ledger' })).toHaveValue('overview');
    expect(screen.queryByRole('combobox', { name: 'Organization' })).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Primary' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible();

    const rowA = await screen.findByRole('button', { name: 'Open Synthetic Staff A' });
    expect(within(rowA).getByText('$123.45')).toBeVisible();
    expect(within(rowA).getByText('3 unpaid shifts')).toBeVisible();
    expect(within(rowA).getByText(/Oldest unpaid Nov 13, 2026/)).toBeVisible();
    expect(within(rowA).getByText('14d+')).toBeVisible();
    expect(within(rowA).getByText('Last payout Nov 6, 2026')).toBeVisible();
    expect(rowA).toHaveAccessibleName('Open Synthetic Staff A');
    expect(rowA).toHaveAccessibleDescription('$123.45 3 unpaid shifts Oldest unpaid Nov 13, 2026 14d+ Last payout Nov 6, 2026');

    // No display name: the ledger's name. Thirteen days old: no badge.
    const rowB = screen.getByRole('button', { name: 'Open Synthetic Ledger B' });
    expect(within(rowB).getByText('$0.05')).toBeVisible();
    expect(within(rowB).getByText('1 unpaid shift')).toBeVisible();
    expect(within(rowB).queryByText('14d+')).not.toBeInTheDocument();
    expect(within(rowB).getByText('No payouts')).toBeVisible();
    expect(rowB).toHaveAccessibleDescription('$0.05 1 unpaid shift Oldest unpaid Nov 14, 2026 No payouts');
    expect(realtime.subscribeHouseholdChanges).not.toHaveBeenCalled();
  });

  it('opens a staff ledger read-only from its overview row and returns through the switcher', async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(await screen.findByRole('button', { name: 'Open Synthetic Staff A' }));

    expect(screen.getByText(`${staffAId}:manager:true`)).toBeVisible();
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    expect(screen.getByText('Read-only')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Ledger' })).toHaveValue(staffAId);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Ledger' }), 'Synthetic Ledger B');
    expect(screen.getByText(`${staffBId}:manager:true`)).toBeVisible();

    await user.selectOptions(screen.getByRole('combobox', { name: 'Ledger' }), 'Payday overview');
    expect(screen.getByRole('heading', { name: 'Payday overview' })).toBeVisible();
    expect(realtime.subscribeHouseholdChanges).not.toHaveBeenCalled();
  });

  it('shows an empty state when the organization has no staff ledgers', async () => {
    ledgersByOrganization = {};
    renderShell();

    expect(await screen.findByText('No staff ledgers yet.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Open / })).not.toBeInTheDocument();
  });

  it('reports a refused staff ledger list', async () => {
    supabase.rpc.mockImplementation((name: string) => Promise.resolve(
      name === 'list_managed_organizations'
        ? { data: organizations, error: null }
        : { data: null, error: { code: '42501', message: 'refused' } },
    ));
    renderShell();

    expect(await screen.findByRole('alert')).toHaveTextContent('Unable to load staff ledgers. Please refresh.');
  });

  it('keeps a manager editing their own ledger and read-only on staff ledgers', async () => {
    const user = userEvent.setup();
    memberships = [{ household_id: ownHouseholdId, role: 'owner' }];
    renderShell();

    expect(await screen.findByText(`${ownHouseholdId}:owner:false`)).toBeVisible();
    expect(screen.queryByText('Read-only')).not.toBeInTheDocument();
    const ledger = screen.getByRole('combobox', { name: 'Ledger' });
    expect(ledger).toHaveValue(ownHouseholdId);
    expect(within(ledger).getByRole('option', { name: 'My ledger' })).toBeInTheDocument();

    await within(ledger).findByRole('option', { name: 'Synthetic Staff A' });
    await user.selectOptions(ledger, 'Synthetic Staff A');
    expect(screen.getByText(`${staffAId}:manager:true`)).toBeVisible();
    expect(screen.getByText('Read-only')).toBeVisible();

    await user.selectOptions(ledger, 'My ledger');
    expect(screen.getByText(`${ownHouseholdId}:owner:false`)).toBeVisible();
    expect(screen.queryByText('Read-only')).not.toBeInTheDocument();
  });

  it('treats a manager\'s own ledger as read-only when it belongs to an organization they manage', async () => {
    const user = userEvent.setup();
    memberships = [{ household_id: ownHouseholdId, role: 'owner' }];
    ownLedgerManaged = true;
    renderShell();

    expect(await screen.findByRole('heading', { name: 'Payday overview' })).toBeVisible();
    await user.selectOptions(screen.getByRole('combobox', { name: 'Ledger' }), 'My ledger');
    expect(screen.getByText(`${ownHouseholdId}:manager:true`)).toBeVisible();
    expect(screen.getByText('Read-only')).toBeVisible();
  });

  it('switches organizations back to that organization\'s Payday overview', async () => {
    const user = userEvent.setup();
    organizations = [
      organization(organizationId, 'Synthetic Bistro', 'org_owner'),
      organization(secondOrganizationId, 'Synthetic Cafe'),
    ];
    ledgersByOrganization[secondOrganizationId] = [
      ledgerRow({ household_id: staffBId, staff_display_name: 'Synthetic Staff C' }),
    ];
    renderShell();

    await user.click(await screen.findByRole('button', { name: 'Open Synthetic Staff A' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Organization' }), 'Synthetic Cafe');

    expect(screen.getByRole('heading', { name: 'Payday overview' })).toBeVisible();
    expect(await screen.findByRole('button', { name: 'Open Synthetic Staff C' })).toBeVisible();
    expect(supabase.rpc).toHaveBeenCalledWith('list_org_staff_ledgers', { p_organization_id: secondOrganizationId });
  });

  it('keeps each organization\'s pay-period anchor to itself and leaves a staff ledger\'s own anchor alone', async () => {
    const user = userEvent.setup();
    localStorage.setItem('tipledger.payPeriodAnchor', '2026-08-03');
    organizations = [
      organization(organizationId, 'Synthetic Bistro', 'org_owner'),
      organization(secondOrganizationId, 'Synthetic Cafe'),
    ];
    ledgersByOrganization[secondOrganizationId] = [
      ledgerRow({ household_id: staffBId, staff_display_name: 'Synthetic Staff C' }),
    ];
    renderShell();

    await user.click(await screen.findByRole('button', { name: 'Open Synthetic Staff A' }));
    // The unscoped anchor belongs to whoever uses their own ledger on this device.
    expect(screen.getByLabelText('Pay period anchor')).toHaveValue('2025-07-28');
    fireEvent.change(screen.getByLabelText('Pay period anchor'), { target: { value: '2026-11-02' } });
    expect(screen.getByLabelText('Pay period anchor')).toHaveValue('2026-11-02');

    await user.selectOptions(screen.getByRole('combobox', { name: 'Organization' }), 'Synthetic Cafe');
    await user.click(await screen.findByRole('button', { name: 'Open Synthetic Staff C' }));
    expect(screen.getByLabelText('Pay period anchor')).toHaveValue('2025-07-28');
    fireEvent.change(screen.getByLabelText('Pay period anchor'), { target: { value: '2026-11-09' } });

    await user.selectOptions(screen.getByRole('combobox', { name: 'Organization' }), 'Synthetic Bistro');
    await user.click(await screen.findByRole('button', { name: 'Open Synthetic Staff A' }));
    expect(screen.getByLabelText('Pay period anchor')).toHaveValue('2026-11-02');

    expect(localStorage.getItem('tipledger.payPeriodAnchor')).toBe('2026-08-03');
    expect(localStorage.getItem(`tipledger.payPeriodAnchor.${organizationId}`)).toBe('2026-11-02');
    expect(localStorage.getItem(`tipledger.payPeriodAnchor.${secondOrganizationId}`)).toBe('2026-11-09');
  });

  it('keeps a promoted manager\'s own read-only ledger on its own organization\'s pay-period anchor', async () => {
    const user = userEvent.setup();
    localStorage.setItem('tipledger.payPeriodAnchor', '2026-08-03');
    localStorage.setItem(`tipledger.payPeriodAnchor.${organizationId}`, '2026-11-02');
    localStorage.setItem(`tipledger.payPeriodAnchor.${secondOrganizationId}`, '2026-11-09');
    memberships = [{ household_id: ownHouseholdId, role: 'owner', households: { organization_id: organizationId } }];
    ownLedgerManaged = true;
    organizations = [
      organization(organizationId, 'Synthetic Bistro'),
      organization(secondOrganizationId, 'Synthetic Cafe'),
    ];
    ledgersByOrganization[organizationId] = [ledgerRow({ household_id: ownHouseholdId, staff_display_name: 'Synthetic Manager' })];
    ledgersByOrganization[secondOrganizationId] = [];
    renderShell();

    await user.click(await screen.findByRole('button', { name: 'Open Synthetic Manager' }));
    expect(screen.getByText(`${ownHouseholdId}:manager:true`)).toBeVisible();
    expect(screen.getByLabelText('Pay period anchor')).toHaveValue('2026-11-02');

    // My ledger opened while another organization is selected still belongs to its own.
    await user.selectOptions(screen.getByRole('combobox', { name: 'Organization' }), 'Synthetic Cafe');
    await screen.findByText('No staff ledgers yet.');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Ledger' }), 'My ledger');
    expect(screen.getByLabelText('Pay period anchor')).toHaveValue('2026-11-02');
  });

  it('never asks for schedule data in any manager view', async () => {
    const user = userEvent.setup();
    renderShell();
    await user.click(await screen.findByRole('button', { name: 'Open Synthetic Staff A' }));

    const called = supabase.rpc.mock.calls.map(([name]) => name as string);
    expect(called).not.toContain('list_planned_shifts');
    expect(called).not.toContain('get_schedule_feed_status');
    expect(called).not.toContain('get_payout_allocations');
    expect(supabase.from.mock.calls.map(([table]) => table as string)).toEqual(['household_members']);
  });
});
