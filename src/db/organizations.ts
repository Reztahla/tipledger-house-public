import { z } from 'zod';
import { supabase } from './client';

export type ManagedOrganization = {
  id: string;
  name: string;
  role: 'org_owner' | 'manager';
};

export type OrgStaffLedger = {
  householdId: string;
  /** The staff member's display name, or the ledger's name when they have none. */
  displayName: string;
  outstandingBalanceCents: number;
  unpaidShiftCount: number;
  oldestUnpaidWorkDate: string | null;
  lastPayoutOn: string | null;
};

export class OrganizationRepositoryError extends Error {
  constructor(
    public readonly kind: 'rejected' | 'unknown',
    message: string,
    /** The PostgREST or PostgreSQL error code, when the server gave one. */
    public readonly code?: string,
    /** The server's own error message, kept for classification and never shown. */
    public readonly serverMessage?: string,
  ) {
    super(message);
    this.name = 'OrganizationRepositoryError';
  }
}

/**
 * PostgREST uses PGRST303 for every failed JWT claim check: an expired token,
 * a bad audience, a token not yet valid. Only "JWT issued at future" is the
 * clock trailing the auth server's right after sign-in.
 */
export function isJwtIssuedInFuture(error: { code?: unknown; message?: unknown }): boolean {
  return error.code === 'PGRST303' && typeof error.message === 'string' && /\bJWT issued at future\b/i.test(error.message);
}

const UUID_SCHEMA = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const ISO_DATE_SCHEMA = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const SAFE_INTEGER_SCHEMA = z.number().refine(Number.isSafeInteger, 'Expected a safe integer');

const ORGANIZATION_SCHEMA = z.object({
  id: UUID_SCHEMA,
  name: z.string().min(1),
  role: z.enum(['org_owner', 'manager']),
}).transform(({ id, name, role }): ManagedOrganization => ({ id, name, role }));

const STAFF_LEDGER_SCHEMA = z.object({
  household_id: UUID_SCHEMA,
  household_name: z.string(),
  staff_display_name: z.string().nullable(),
  outstanding_balance_cents: SAFE_INTEGER_SCHEMA,
  unpaid_shift_count: SAFE_INTEGER_SCHEMA.min(0),
  oldest_unpaid_work_date: ISO_DATE_SCHEMA.nullable(),
  last_payout_on: ISO_DATE_SCHEMA.nullable(),
}).transform((row): OrgStaffLedger => ({
  householdId: row.household_id,
  displayName: row.staff_display_name?.trim() || row.household_name,
  outstandingBalanceCents: row.outstanding_balance_cents,
  unpaidShiftCount: row.unpaid_shift_count,
  oldestUnpaidWorkDate: row.oldest_unpaid_work_date,
  lastPayoutOn: row.last_payout_on,
}));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseResult<T>(result: unknown, schema: z.ZodType<T>, message: string): T {
  if (!isRecord(result) || result.error !== null) {
    const code = isRecord(result) && isRecord(result.error) && typeof result.error.code === 'string' ? result.error.code : undefined;
    const serverMessage = isRecord(result) && isRecord(result.error) && typeof result.error.message === 'string' ? result.error.message : undefined;
    throw new OrganizationRepositoryError(code === undefined ? 'unknown' : 'rejected', message, code, serverMessage);
  }
  const parsed = schema.safeParse(result.data);
  if (!parsed.success) {
    throw new OrganizationRepositoryError('unknown', message);
  }
  return parsed.data;
}

/** The organizations the signed-in user owns or manages. Empty for staff. */
export async function listManagedOrganizations(): Promise<ManagedOrganization[]> {
  const message = 'Unable to load organizations.';
  let result: unknown;
  try {
    result = await supabase.rpc('list_managed_organizations');
  } catch {
    throw new OrganizationRepositoryError('unknown', message);
  }
  return parseResult(result, z.array(ORGANIZATION_SCHEMA), message);
}

export async function listOrgStaffLedgers(organizationId: string): Promise<OrgStaffLedger[]> {
  const message = 'Unable to load staff ledgers.';
  let result: unknown;
  try {
    result = await supabase.rpc('list_org_staff_ledgers', { p_organization_id: organizationId });
  } catch {
    throw new OrganizationRepositoryError('unknown', message);
  }
  return parseResult(result, z.array(STAFF_LEDGER_SCHEMA), message);
}

/** Whether the signed-in user manages the organization this ledger belongs to, which makes it read-only for them. */
export async function isOrgManagedHousehold(householdId: string): Promise<boolean> {
  const message = 'Unable to resolve ledger access.';
  let result: unknown;
  try {
    result = await supabase.rpc('is_org_manager_for_household', { p_household_id: householdId });
  } catch {
    throw new OrganizationRepositoryError('unknown', message);
  }
  return parseResult(result, z.boolean(), message);
}
