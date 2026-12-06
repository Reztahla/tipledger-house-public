import { expect, test, type Page, type Request, type Response } from '@playwright/test';
import { setFixedDate, signInWithLocalOtp } from './support/localAuth';

// Seeded in supabase/seed.sql: organization A has a manager and two staff
// ledgers, organization B has one staff ledger.
const MANAGER_A = 'manager-a@tipledger.test';
const STAFF_B1 = 'staff-b1@tipledger.test';
const ORG_A_STAFF = ['Staff A1', 'Staff A2'];
const ORG_B_STAFF = 'Staff B1';
const STAFF_A1_LEDGER = '00000000-0000-0000-0000-000000000221';
const STAFF_B1_LEDGER = '00000000-0000-0000-0000-000000000223';

async function expectNoOrgB(page: Page): Promise<void> {
  await expect(page.getByText(ORG_B_STAFF)).toHaveCount(0);
  await expect(page.getByText('Synthetic Org B')).toHaveCount(0);
}

async function expectNoMutationControls(page: Page): Promise<void> {
  await expect(page.getByRole('button', {
    name: /add|save|edit|delete|restore|record|connect|sync|import|download|invite|remove|void|adopt/i,
  })).toHaveCount(0);
  // Report filters (dates and role checkboxes) are the only inputs a manager gets.
  await expect(page.locator('main input:not([type="date"]):not([type="radio"]):not([type="checkbox"]), main textarea')).toHaveCount(0);
}

const BOOTSTRAP_PATHS = ['/rest/v1/household_members', '/rest/v1/rpc/list_managed_organizations'];
const UNAUTHORIZED_CONSOLE_ERROR = 'Failed to load resource: the server responded with a status of 401 (Unauthorized)';

/**
 * Right after OTP sign-in the local PostgREST clock can trail the auth
 * server's by a second, so a bootstrap read may answer 401 PGRST303 "JWT
 * issued at future" once before the app's retry succeeds. Chromium logs each
 * such response as a console error. This records every 401 and tells that one
 * case apart from any other.
 */
function trackUnauthorized(page: Page) {
  const responses: Promise<{ path: string; status: number; clockSkew: boolean }>[] = [];
  page.on('response', (response: Response) => {
    const path = new URL(response.url()).pathname;
    const status = response.status();
    if (status !== 401 && !(status === 200 && BOOTSTRAP_PATHS.includes(path))) {
      return;
    }
    responses.push((async () => {
      if (status !== 401 || !BOOTSTRAP_PATHS.includes(path)) {
        return { path, status, clockSkew: false };
      }
      const body = await response.json().catch(() => null) as { code?: unknown; message?: unknown } | null;
      return {
        path,
        status,
        clockSkew: body?.code === 'PGRST303' && typeof body.message === 'string' && /JWT issued at future/i.test(body.message),
      };
    })());
  });
  return {
    /** The console errors a recovered clock-skew 401 accounts for; fails on any other 401. */
    async expectedConsoleErrors(): Promise<string[]> {
      const seen = await Promise.all(responses);
      const unauthorized = seen.filter((response) => response.status === 401);
      expect(unauthorized.filter((response) => !response.clockSkew)).toEqual([]);
      for (const response of unauthorized) {
        const index = seen.indexOf(response);
        const recovered = seen.slice(index + 1).some((later) => later.path === response.path && later.status === 200);
        expect(recovered, `${response.path} recovered with a 200 after its clock-skew 401`).toBe(true);
      }
      // At most the app's two bounded retries per bootstrap endpoint.
      expect(unauthorized.length).toBeLessThanOrEqual(2 * BOOTSTRAP_PATHS.length);
      return unauthorized.map(() => UNAUTHORIZED_CONSOLE_ERROR);
    },
  };
}

test('an organization manager sees only their own roster and reads staff ledgers without writing', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });
  const unauthorized = trackUnauthorized(page);
  let apiRequest: Request | undefined;
  page.on('request', (request) => {
    if (request.url().includes('/rest/v1/rpc/') && request.headers().authorization) {
      apiRequest = request;
    }
  });

  await setFixedDate(page);
  await signInWithLocalOtp(page, MANAGER_A, 'Payday overview');

  const roster = page.getByRole('region', { name: 'Staff ledgers' });
  await expect(roster.getByRole('button')).toHaveCount(ORG_A_STAFF.length);
  for (const name of ORG_A_STAFF) {
    await expect(roster.getByRole('button', { name: `Open ${name}` })).toBeVisible();
  }
  await expectNoOrgB(page);

  const switcher = page.getByLabel('Ledger');
  await expect(switcher.locator('option')).toHaveText(['Payday overview', ...ORG_A_STAFF]);
  await expect(page.getByLabel('Organization')).toHaveCount(0);

  await roster.getByRole('button', { name: 'Open Staff A1' }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  await expect(page.getByText('Read-only', { exact: true })).toBeVisible();
  await expect(switcher).toHaveValue(STAFF_A1_LEDGER);
  await expectNoMutationControls(page);
  await expectNoOrgB(page);

  await page.getByRole('link', { name: 'Calendar' }).click();
  await expect(page.getByRole('heading', { name: 'Calendar', exact: true })).toBeVisible();
  // The seeded shift is listed, and a manager gets no way into its details.
  await expect(page.getByRole('button', { name: /^August 4, 2026, Total tips/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^View shift on/ })).toHaveCount(0);
  await expectNoMutationControls(page);

  await page.getByRole('link', { name: 'Payouts' }).click();
  await expect(page.getByRole('heading', { name: 'Payouts', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ledger activity' }).getByText('Opening balance')).toBeVisible();
  await expectNoMutationControls(page);

  await page.getByRole('link', { name: 'Analytics' }).click();
  await expect(page.getByRole('heading', { name: 'Analytics', exact: true })).toBeVisible();
  await expectNoOrgB(page);

  // The manager's own session, sent straight to the API, is refused every write
  // and every read of organization B.
  expect(apiRequest, 'the app made an authenticated API request').toBeDefined();
  const headers = {
    apikey: apiRequest!.headers().apikey,
    authorization: apiRequest!.headers().authorization,
    'content-type': 'application/json',
  };
  const api = new URL(apiRequest!.url()).origin;
  const shift = (householdId: string) => ({
    p_command: {
      householdId,
      workDate: '2026-08-05',
      expectedVersion: 0,
      idempotencyKey: crypto.randomUUID(),
      segments: [{ startMinute: 1020, endMinute: 1080, role: 'normal' }],
      dueBackCents: 100,
      cashCents: 0,
      deductionCents: 0,
      deductionReason: null,
      note: 'synthetic shift',
    },
  });
  const refused = async (path: string, data: unknown) => {
    const response = await page.request.post(`${api}/rest/v1/${path}`, { headers, data });
    return { status: response.status(), code: (await response.json() as { code?: string }).code };
  };
  expect(await refused('rpc/save_shift', shift(STAFF_A1_LEDGER))).toEqual({ status: 403, code: '42501' });
  expect(await refused('rpc/save_shift', shift(STAFF_B1_LEDGER))).toEqual({ status: 403, code: '42501' });
  expect(await refused('rpc/record_ledger_transaction', {
    p_command: {
      householdId: STAFF_A1_LEDGER,
      effectiveDate: '2026-08-05',
      kind: 'payout',
      signedAmountCents: -100,
      reason: 'synthetic payout',
      idempotencyKey: crypto.randomUUID(),
    },
  })).toEqual({ status: 403, code: '42501' });
  expect(await refused('shifts', { household_id: STAFF_A1_LEDGER, work_date: '2026-08-05' })).toEqual({ status: 403, code: '42501' });
  expect(await refused('rpc/list_planned_shifts', {
    p_household_id: STAFF_A1_LEDGER, p_from: '2026-08-01', p_to: '2026-08-31',
  })).toEqual({ status: 403, code: '42501' });
  expect(await refused('rpc/get_payout_ledger', { p_household_id: STAFF_B1_LEDGER })).toEqual({ status: 403, code: '42501' });

  const households = await page.request.get(`${api}/rest/v1/households?select=id`, { headers });
  expect((await households.json() as { id: string }[]).map((row) => row.id).sort()).toEqual([
    STAFF_A1_LEDGER,
    '00000000-0000-0000-0000-000000000222',
  ]);

  await switcher.selectOption('Payday overview');
  await expect(page.getByRole('heading', { name: 'Payday overview' })).toBeVisible();
  await expect(roster.getByRole('button')).toHaveCount(ORG_A_STAFF.length);
  await expectNoOrgB(page);
  expect(consoleErrors).toEqual(await unauthorized.expectedConsoleErrors());
});

test('organization B staff sign in to their own ledger and no manager view', async ({ page }) => {
  await signInWithLocalOtp(page, STAFF_B1);
  await expect(page.getByLabel('Ledger')).toHaveCount(0);
  await expect(page.getByText('Read-only', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /add shift/i })).toBeVisible();
});
