import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type PostgrestResult = { data: unknown; error: { code: string; message: string } | null };

const membershipQuery = vi.hoisted(() => ({
  select: vi.fn(),
  eq: vi.fn(),
  in: vi.fn(),
  order: vi.fn(),
  limit: vi.fn(),
}));
const supabase = vi.hoisted(() => ({ auth: { signOut: vi.fn() }, from: vi.fn(), rpc: vi.fn() }));
const realtime = vi.hoisted(() => ({ subscribeHouseholdChanges: vi.fn() }));

vi.mock('../db/client', () => ({ supabase }));
vi.mock('../db/realtime', () => realtime);
vi.mock('../offline/ConnectionBanner', () => ({ ConnectionBanner: () => null }));
vi.mock('../offline/db', () => ({ clearAllDraftRecords: vi.fn() }));
vi.mock('./routes', () => ({ AppRoutes: () => null }));

import { AppShell } from './AppShell';
import { HouseholdProvider } from './HouseholdProvider';

const userId = '00000000-0000-0000-0000-000000000001';
const organizationId = '00000000-0000-0000-0000-000000000900';
const RETRY_DELAY_MS = 1100;
const FLUSH_MS = 20;

const CLOCK_SKEW: PostgrestResult = { data: null, error: { code: 'PGRST303', message: 'JWT issued at future' } };
const NO_MEMBERSHIP: PostgrestResult = { data: [], error: null };
const ORGANIZATIONS: PostgrestResult = {
  data: [{ id: organizationId, name: 'Synthetic Bistro', currency: 'CAD', timezone: 'America/Edmonton', role: 'manager' }],
  error: null,
};

let membershipResults: PostgrestResult[];
let organizationResults: PostgrestResult[];

// Each call takes the next queued result; the last one repeats.
function next(results: PostgrestResult[]): PostgrestResult {
  return results.length > 1 ? results.shift() as PostgrestResult : results[0];
}

function organizationCalls(): number {
  return supabase.rpc.mock.calls.filter(([name]) => name === 'list_managed_organizations').length;
}

async function renderProvider() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <HouseholdProvider userId={userId}>
          <AppShell />
        </HouseholdProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await settle(0);
}

async function settle(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  // Lets the query client's deferred notifications and the roster query land.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(FLUSH_MS);
  });
}

describe('household access bootstrap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    membershipResults = [NO_MEMBERSHIP];
    organizationResults = [ORGANIZATIONS];
    membershipQuery.select.mockReturnValue(membershipQuery);
    membershipQuery.eq.mockReturnValue(membershipQuery);
    membershipQuery.in.mockReturnValue(membershipQuery);
    membershipQuery.order.mockReturnValue(membershipQuery);
    membershipQuery.limit.mockImplementation(() => Promise.resolve(next(membershipResults)));
    supabase.from.mockReturnValue(membershipQuery);
    supabase.rpc.mockImplementation((name: string) => Promise.resolve(
      name === 'list_managed_organizations' ? next(organizationResults) : { data: [], error: null },
    ));
    realtime.subscribeHouseholdChanges.mockReturnValue(vi.fn());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('retries a PGRST303 membership lookup once and lands on the Payday overview', async () => {
    membershipResults = [CLOCK_SKEW, NO_MEMBERSHIP];
    await renderProvider();

    expect(screen.getByRole('status')).toHaveTextContent('Loading your household…');
    await settle(RETRY_DELAY_MS - 2 * FLUSH_MS - 1);
    expect(membershipQuery.limit).toHaveBeenCalledTimes(1);

    await settle(1);
    expect(screen.getByRole('heading', { name: 'Payday overview' })).toBeVisible();
    expect(membershipQuery.limit).toHaveBeenCalledTimes(2);
    expect(organizationCalls()).toBe(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('retries PGRST303 on both lookups up to twice each', async () => {
    membershipResults = [CLOCK_SKEW, CLOCK_SKEW, NO_MEMBERSHIP];
    organizationResults = [CLOCK_SKEW, CLOCK_SKEW, ORGANIZATIONS];
    await renderProvider();

    await settle(RETRY_DELAY_MS);
    expect(screen.getByRole('status')).toHaveTextContent('Loading your household…');
    await settle(RETRY_DELAY_MS);

    expect(screen.getByRole('heading', { name: 'Payday overview' })).toBeVisible();
    expect(membershipQuery.limit).toHaveBeenCalledTimes(3);
    expect(organizationCalls()).toBe(3);
  });

  it('gives up after two retries when PGRST303 persists', async () => {
    membershipResults = [CLOCK_SKEW];
    await renderProvider();

    await settle(RETRY_DELAY_MS * 2);
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to resolve household access. Please try again.');
    expect(membershipQuery.limit).toHaveBeenCalledTimes(3);

    await settle(RETRY_DELAY_MS * 5);
    expect(membershipQuery.limit).toHaveBeenCalledTimes(3);
  });

  it.each([
    'JWT expired',
    'JWT not yet valid',
    'JWT not in audience',
    'JWT issued at claim must be a number',
  ])('fails at once on a PGRST303 that is not clock skew (%s), with no retry', async (message) => {
    membershipResults = [{ data: null, error: { code: 'PGRST303', message } }, NO_MEMBERSHIP];
    organizationResults = [{ data: null, error: { code: 'PGRST303', message } }, ORGANIZATIONS];
    const timers = vi.spyOn(globalThis, 'setTimeout');
    await renderProvider();

    expect(screen.getByRole('alert')).toHaveTextContent('Unable to resolve household access. Please try again.');
    expect(timers.mock.calls.filter(([, delay]) => delay === RETRY_DELAY_MS)).toEqual([]);
    await settle(RETRY_DELAY_MS * 5);
    expect(membershipQuery.limit).toHaveBeenCalledTimes(1);
    expect(organizationCalls()).toBe(1);
    expect(screen.queryByRole('heading', { name: 'Payday overview' })).not.toBeInTheDocument();
  });

  it('does not retry the clock-skew message under another error code', async () => {
    membershipResults = [{ data: null, error: { code: 'PGRST301', message: 'JWT issued at future' } }, NO_MEMBERSHIP];
    organizationResults = [{ data: null, error: { code: 'PGRST301', message: 'JWT issued at future' } }, ORGANIZATIONS];
    await renderProvider();

    expect(screen.getByRole('alert')).toHaveTextContent('Unable to resolve household access. Please try again.');
    await settle(RETRY_DELAY_MS * 5);
    expect(membershipQuery.limit).toHaveBeenCalledTimes(1);
    expect(organizationCalls()).toBe(1);
  });

  it.each([
    ['an invalid token (401)', 'PGRST301'],
    ['an expired or revoked session (401)', 'PGRST302'],
    ['a refused read (403)', '42501'],
  ])('fails at once on %s, with no retry', async (_name, code) => {
    membershipResults = [{ data: null, error: { code, message: 'refused' } }];
    organizationResults = [{ data: null, error: { code, message: 'refused' } }];
    await renderProvider();

    expect(screen.getByRole('alert')).toHaveTextContent('Unable to resolve household access. Please try again.');
    await settle(RETRY_DELAY_MS * 5);
    expect(membershipQuery.limit).toHaveBeenCalledTimes(1);
    expect(organizationCalls()).toBe(1);
    expect(screen.queryByRole('heading', { name: 'Payday overview' })).not.toBeInTheDocument();
  });
});
