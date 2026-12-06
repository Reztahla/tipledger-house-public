import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  signOut: vi.fn(),
  listWageRates: vi.fn(),
  listHouseholdMembers: vi.fn(),
  listAuditEvents: vi.fn(),
  getCanonicalExportDataset: vi.fn(),
  scheduleSync: vi.fn(),
}));

vi.mock('../../app/HouseholdProvider', () => ({
  useHousehold: () => ({
    householdId: '00000000-0000-0000-0000-000000000100',
    role: 'manager',
    userId: '00000000-0000-0000-0000-000000000009',
    isReadOnlyManager: true,
  }),
}));
vi.mock('../../db/client', () => ({ supabase: { auth: { signOut: mocks.signOut } } }));
vi.mock('../../offline/db', () => ({ clearAllDraftRecords: vi.fn() }));
vi.mock('../../db/settings', () => ({
  getCanonicalExportDataset: mocks.getCanonicalExportDataset,
  listAuditEvents: mocks.listAuditEvents,
  listHouseholdMembers: mocks.listHouseholdMembers,
  listWageRates: mocks.listWageRates,
}));
vi.mock('../schedule/ScheduleSyncSection', () => ({
  ScheduleSyncSection: () => {
    mocks.scheduleSync();
    return <h3>7shifts schedule</h3>;
  },
}));
vi.mock('./ThemeSection', () => ({ ThemeSection: () => null }));
vi.mock('./TaxFilingPack', () => ({ TaxFilingPack: () => <h3>Tax filing pack</h3> }));

import { MorePage } from './MorePage';

describe('MorePage for a read-only manager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps reports and sign-out while hiding schedule sync, wage rates, and member-only reads', () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MorePage />
      </QueryClientProvider>,
    );

    expect([...container.querySelectorAll('main > details summary > h2')].map((heading) => heading.textContent)).toEqual([
      'Taxes & exports', 'Appearance', 'Account',
    ]);
    expect(screen.getByRole('heading', { name: 'Tax filing pack' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: '7shifts schedule' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add wage rate' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download CSV' })).not.toBeInTheDocument();
    expect(mocks.scheduleSync).not.toHaveBeenCalled();
    expect(mocks.listWageRates).not.toHaveBeenCalled();
    expect(mocks.listHouseholdMembers).not.toHaveBeenCalled();
    expect(mocks.listAuditEvents).not.toHaveBeenCalled();
  });
});
