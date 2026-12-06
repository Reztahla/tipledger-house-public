import { beforeEach, describe, expect, it, vi } from 'vitest';

const supabase = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock('./client', () => ({ supabase }));

import {
  OrganizationRepositoryError,
  isOrgManagedHousehold,
  listManagedOrganizations,
  listOrgStaffLedgers,
} from './organizations';

const organizationId = '00000000-0000-0000-0000-000000000900';
const householdId = '00000000-0000-0000-0000-000000000100';
const ledgerRow = {
  household_id: householdId,
  household_name: 'Synthetic Ledger A',
  staff_user_id: '00000000-0000-0000-0000-000000000001',
  staff_display_name: 'Synthetic Staff A',
  outstanding_balance_cents: 12_345,
  unpaid_shift_count: 3,
  oldest_unpaid_work_date: '2026-11-02',
  last_payout_on: '2026-11-13',
  last_shift_work_date: '2026-11-20',
};

describe('organizations repository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists the organizations the caller owns or manages', async () => {
    supabase.rpc.mockResolvedValue({
      data: [{ id: organizationId, name: 'Synthetic Bistro', currency: 'CAD', timezone: 'America/Edmonton', role: 'manager' }],
      error: null,
    });

    await expect(listManagedOrganizations()).resolves.toEqual([
      { id: organizationId, name: 'Synthetic Bistro', role: 'manager' },
    ]);
    expect(supabase.rpc).toHaveBeenCalledWith('list_managed_organizations');
  });

  it('returns no organizations for staff', async () => {
    supabase.rpc.mockResolvedValue({ data: [], error: null });
    await expect(listManagedOrganizations()).resolves.toEqual([]);
  });

  it('rejects an organization role that grants no manager access', async () => {
    supabase.rpc.mockResolvedValue({
      data: [{ id: organizationId, name: 'Synthetic Bistro', currency: 'CAD', timezone: 'America/Edmonton', role: 'staff' }],
      error: null,
    });
    await expect(listManagedOrganizations()).rejects.toMatchObject({ kind: 'unknown' });
  });

  it('maps staff ledger rows to integer cents and plain dates', async () => {
    supabase.rpc.mockResolvedValue({ data: [ledgerRow], error: null });

    await expect(listOrgStaffLedgers(organizationId)).resolves.toEqual([{
      householdId,
      displayName: 'Synthetic Staff A',
      outstandingBalanceCents: 12_345,
      unpaidShiftCount: 3,
      oldestUnpaidWorkDate: '2026-11-02',
      lastPayoutOn: '2026-11-13',
    }]);
    expect(supabase.rpc).toHaveBeenCalledWith('list_org_staff_ledgers', { p_organization_id: organizationId });
  });

  it('falls back to the ledger name and keeps empty dates null', async () => {
    supabase.rpc.mockResolvedValue({
      data: [{
        ...ledgerRow,
        staff_display_name: null,
        outstanding_balance_cents: 0,
        unpaid_shift_count: 0,
        oldest_unpaid_work_date: null,
        last_payout_on: null,
        last_shift_work_date: null,
      }],
      error: null,
    });

    await expect(listOrgStaffLedgers(organizationId)).resolves.toEqual([{
      householdId,
      displayName: 'Synthetic Ledger A',
      outstandingBalanceCents: 0,
      unpaidShiftCount: 0,
      oldestUnpaidWorkDate: null,
      lastPayoutOn: null,
    }]);
  });

  it('refuses a balance that is not integer cents', async () => {
    supabase.rpc.mockResolvedValue({ data: [{ ...ledgerRow, outstanding_balance_cents: 123.45 }], error: null });
    await expect(listOrgStaffLedgers(organizationId)).rejects.toBeInstanceOf(OrganizationRepositoryError);
  });

  it('reports a 42501 refusal as rejected and a transport failure as unknown', async () => {
    supabase.rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'organization staff ledgers are unavailable' } });
    await expect(listOrgStaffLedgers(organizationId)).rejects.toMatchObject({ kind: 'rejected' });

    supabase.rpc.mockRejectedValue(new Error('network'));
    await expect(listOrgStaffLedgers(organizationId)).rejects.toMatchObject({ kind: 'unknown' });
    await expect(listManagedOrganizations()).rejects.toMatchObject({ kind: 'unknown' });
  });

  it('asks whether the caller manages the organization a ledger belongs to', async () => {
    supabase.rpc.mockResolvedValue({ data: true, error: null });
    await expect(isOrgManagedHousehold(householdId)).resolves.toBe(true);
    expect(supabase.rpc).toHaveBeenCalledWith('is_org_manager_for_household', { p_household_id: householdId });
  });
});
