-- Organizations: a restaurant groups its staff ledgers. Each staff member
-- keeps a private ledger (a household) that carries the organization it
-- belongs to and the staff account it is for. An org_owner or manager reads
-- every staff ledger in the organization and writes none of them: this
-- migration adds SELECT policies and read RPCs only, every mutating RPC still
-- requires is_household_editor, and no table write is granted.

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(trim(name)) between 1 and 120),
  currency text not null default 'CAD' check (currency = 'CAD'),
  timezone text not null default 'America/Edmonton' check (timezone = 'America/Edmonton'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.organization_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('org_owner', 'manager', 'staff')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, user_id)
);

create index organization_members_user_organization_idx
  on public.organization_members (user_id, organization_id);

create trigger set_organizations_updated_at before update on public.organizations for each row execute function public.set_updated_at();
create trigger set_organization_members_updated_at before update on public.organization_members for each row execute function public.set_updated_at();

alter table public.households
  add column organization_id uuid references public.organizations (id) on delete restrict,
  add column staff_user_id uuid references auth.users (id) on delete restrict,
  add constraint households_org_staff_pair check (
    (organization_id is null and staff_user_id is null)
    or (organization_id is not null and staff_user_id is not null)
  );

create unique index households_one_ledger_per_staff
  on public.households (organization_id, staff_user_id)
  where organization_id is not null and staff_user_id is not null;

create index households_organization_idx
  on public.households (organization_id)
  where organization_id is not null;

-- Organizations and memberships are provisioned by operator SQL only. The
-- browser reads them and never writes them.
revoke all on table public.organizations, public.organization_members from public, anon, authenticated;
grant select on table public.organizations, public.organization_members to authenticated;

-- These three kept INSERT and UPDATE from the core schema with no write policy.
-- Every write goes through a definer RPC or the service role, so a browser
-- write is now refused outright instead of matching no row.
revoke insert, update, delete on table public.audit_events, public.source_entries, public.import_runs from authenticated;

-- The policies below call these, so authenticated executes them, as it does
-- is_household_member and is_household_editor.
create function public.is_org_manager(p_organization_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.organization_members as membership
    where membership.organization_id = p_organization_id
      and membership.user_id = auth.uid()
      and membership.role in ('org_owner', 'manager')
  );
$$;

create function public.is_org_manager_for_household(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.households as household
    inner join public.organization_members as membership
      on membership.organization_id = household.organization_id
    where household.id = p_household_id
      and membership.user_id = auth.uid()
      and membership.role in ('org_owner', 'manager')
  );
$$;

create function public.can_read_household(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_household_member(p_household_id)
    or public.is_org_manager_for_household(p_household_id);
$$;

revoke all on function public.is_org_manager(uuid) from public, anon;
revoke all on function public.is_org_manager_for_household(uuid) from public, anon;
revoke all on function public.can_read_household(uuid) from public, anon;
grant execute on function public.is_org_manager(uuid) to authenticated;
grant execute on function public.is_org_manager_for_household(uuid) to authenticated;
grant execute on function public.can_read_household(uuid) to authenticated;

-- An organization owner or manager never edits a ledger in that organization,
-- including their own if a staff member is promoted. Ledgers outside any
-- organization are unaffected.
create or replace function public.is_household_editor(p_household_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.household_members as membership
    where membership.household_id = p_household_id
      and membership.user_id = auth.uid()
      and membership.role in ('owner', 'editor')
  ) and not public.is_org_manager_for_household(p_household_id);
$$;

alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;

create policy "organization members select own memberships" on public.organization_members
  for select to authenticated using (user_id = (select auth.uid()) or public.is_org_manager(organization_id));

create policy "organization members select organizations" on public.organizations
  for select to authenticated using (
    exists (
      select 1
      from public.organization_members as membership
      where membership.organization_id = organizations.id
        and membership.user_id = (select auth.uid())
    )
  );

create policy "organization managers select member profiles" on public.profiles
  for select to authenticated using (
    exists (
      select 1
      from public.organization_members as membership
      where membership.user_id = profiles.id
        and public.is_org_manager(membership.organization_id)
    )
  );

-- Manager read access to the staff ledgers of their organization. Managers
-- get no policy on schedule_sources, planned_shifts,
-- ledger_allocation_rule_households or request_idempotency.
create policy "organization managers select households" on public.households
  for select to authenticated using (public.is_org_manager(organization_id));
create policy "organization managers select household members" on public.household_members
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select wage rates" on public.wage_rates
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select shifts" on public.shifts
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select work segments" on public.work_segments
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select shift tips" on public.shift_tips
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select shift deductions" on public.shift_deductions
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select ledger transactions" on public.ledger_transactions
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select ledger allocations" on public.ledger_allocations
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select payout targets" on public.ledger_payout_targets
  for select to authenticated using (public.is_org_manager_for_household(household_id));
-- Managers read the audit trail of what they can already read. Anything else
-- (allocation-rule adoption under 'ledger_allocations', and any entity type
-- added later) stays with the ledger's own members.
create policy "organization managers select audit events" on public.audit_events
  for select to authenticated using (
    entity_type in ('shift', 'ledger_transaction', 'wage_rate', 'ledger_payout_targets')
    and public.is_org_manager_for_household(household_id)
  );
create policy "organization managers select source documents" on public.source_documents
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select source entries" on public.source_entries
  for select to authenticated using (public.is_org_manager_for_household(household_id));
create policy "organization managers select import runs" on public.import_runs
  for select to authenticated using (public.is_org_manager_for_household(household_id));

create function public.list_managed_organizations()
returns table (id uuid, name text, currency text, timezone text, role text)
language sql
stable
security definer
set search_path = ''
as $$
  select organization.id, organization.name, organization.currency, organization.timezone, membership.role
  from public.organization_members as membership
  inner join public.organizations as organization
    on organization.id = membership.organization_id
  where membership.user_id = auth.uid()
    and membership.role in ('org_owner', 'manager')
  order by organization.name, organization.id;
$$;

-- One row per staff ledger in the organization. The balance is the one
-- get_home_report and get_payout_ledger show, and a shift is unpaid on the
-- same test list_calendar_shifts_page uses for 'outstanding': an active
-- accrual its allocations do not cover. Each aggregate is one grouped scan
-- over the organization's ledgers, not a query per ledger.
create function public.list_org_staff_ledgers(p_organization_id uuid)
returns table (
  household_id uuid,
  household_name text,
  staff_user_id uuid,
  staff_display_name text,
  outstanding_balance_cents bigint,
  unpaid_shift_count integer,
  oldest_unpaid_work_date date,
  last_payout_on date,
  last_shift_work_date date
)
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '5s'
as $$
begin
  if p_organization_id is null
    or auth.uid() is null
    or not public.is_org_manager(p_organization_id) then
    raise exception using errcode = '42501', message = 'organization staff ledgers are unavailable';
  end if;

  return query
  with org_ledgers as (
    select household.id, household.name, household.staff_user_id, household.ledger_started_on
    from public.households as household
    where household.organization_id = p_organization_id
  ),
  ledger_totals as (
    select
      ledger.id as household_id,
      coalesce(sum(transaction.signed_amount_cents), 0) as balance_cents,
      max(transaction.effective_on) filter (where transaction.kind = 'payout') as last_payout_on
    from org_ledgers as ledger
    inner join public.ledger_transactions as transaction
      on transaction.household_id = ledger.id
      and transaction.status = 'active'
      and transaction.kind <> 'legacy_settlement'
      and transaction.effective_on >= ledger.ledger_started_on
    group by ledger.id
  ),
  accrual_allocations as (
    select allocation.accrual_transaction_id, sum(allocation.amount_cents) as allocated_cents
    from public.ledger_allocations as allocation
    where allocation.household_id in (select ledger.id from org_ledgers as ledger)
    group by allocation.accrual_transaction_id
  ),
  unpaid_shifts as (
    select
      ledger.id as household_id,
      count(distinct shift.id)::integer as unpaid_shift_count,
      min(shift.work_date) as oldest_unpaid_work_date
    from org_ledgers as ledger
    inner join public.ledger_transactions as accrual
      on accrual.household_id = ledger.id
      and accrual.kind = 'accrual'
      and accrual.status = 'active'
      and (ledger.ledger_started_on is null or accrual.effective_on >= ledger.ledger_started_on)
    inner join public.shifts as shift
      on shift.id = accrual.shift_id
      and shift.household_id = accrual.household_id
    left join accrual_allocations as allocation_total
      on allocation_total.accrual_transaction_id = accrual.id
    where coalesce(allocation_total.allocated_cents, 0) < accrual.signed_amount_cents
    group by ledger.id
  ),
  last_shifts as (
    select shift.household_id, max(shift.work_date) as last_shift_work_date
    from public.shifts as shift
    where shift.household_id in (select ledger.id from org_ledgers as ledger)
      and shift.status = 'active'
    group by shift.household_id
  )
  select
    ledger.id,
    ledger.name,
    ledger.staff_user_id,
    profile.display_name,
    coalesce(totals.balance_cents, 0)::bigint,
    coalesce(unpaid.unpaid_shift_count, 0),
    unpaid.oldest_unpaid_work_date,
    totals.last_payout_on,
    last_shift.last_shift_work_date
  from org_ledgers as ledger
  left join public.profiles as profile on profile.id = ledger.staff_user_id
  left join ledger_totals as totals on totals.household_id = ledger.id
  left join unpaid_shifts as unpaid on unpaid.household_id = ledger.id
  left join last_shifts as last_shift on last_shift.household_id = ledger.id
  order by profile.display_name, ledger.name, ledger.id;
end;
$$;

revoke all on function public.list_managed_organizations() from public, anon;
revoke all on function public.list_org_staff_ledgers(uuid) from public, anon;
grant execute on function public.list_managed_organizations() to authenticated;
grant execute on function public.list_org_staff_ledgers(uuid) to authenticated;

-- The reporting RPCs authorize on can_read_household, so an organization
-- manager reads a staff ledger through them. Each body below is otherwise the
-- latest definition unchanged. list_calendar_shifts has no check of its own:
-- it delegates to list_calendar_shifts_page, so it is not redefined.
-- list_planned_shifts stays on is_household_member.

create or replace function public.get_home_report(
  p_household_id uuid,
  p_start_date date,
  p_end_date date,
  p_roles text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_duration_minutes numeric;
  v_normal_minutes numeric;
  v_supervisor_minutes numeric;
  v_gross_wage_cents numeric;
  v_deduction_cents numeric;
  v_net_wage_cents numeric;
  v_due_back_cents numeric;
  v_cash_cents numeric;
  v_total_tip_cents numeric;
  v_gross_earnings_cents numeric;
  v_net_recorded_earnings_cents numeric;
  v_shift_count numeric;
  v_outstanding_balance_cents numeric;
  v_tips_per_hour_cents numeric;
  v_gross_per_hour_cents numeric;
  v_recent_shift jsonb;
  v_rolling_earnings jsonb;
begin
  if p_household_id is null
    or p_start_date is null
    or p_end_date is null
    or p_roles is null
    or p_start_date > p_end_date
    or cardinality(p_roles) > 2
    or exists (select 1 from unnest(p_roles) as role where role not in ('normal', 'supervisor'))
    or cardinality(p_roles) <> (select count(distinct role) from unnest(p_roles) as role) then
    raise exception using errcode = '22023', message = 'home report query is invalid';
  end if;

  if auth.uid() is null or not public.can_read_household(p_household_id) then
    raise exception using errcode = '42501', message = 'home report is unavailable';
  end if;

  with full_by_shift as (
    select
      shift.id,
      shift.work_date,
      shift.created_at,
      coalesce(sum(segment.duration_minutes::numeric) filter (where segment.role = 'normal'), 0) as normal_minutes,
      coalesce(sum(segment.duration_minutes::numeric) filter (where segment.role = 'supervisor'), 0) as supervisor_minutes,
      coalesce(sum(segment.duration_minutes::numeric * segment.rate_cents_per_hour::numeric) filter (where segment.role = 'normal'), 0) as normal_wage_numerator,
      sum(segment.duration_minutes::numeric) as full_minutes,
      sum(segment.duration_minutes::numeric * segment.rate_cents_per_hour::numeric) as full_wage_numerator,
      case when count(distinct segment.role) = 1 then min(segment.role) else 'split' end as role_kind,
      coalesce(tips.due_back_cents, 0)::numeric as full_due_back_cents,
      coalesce(tips.cash_cents, 0)::numeric as full_cash_cents,
      coalesce(deductions.deduction_cents, 0)::numeric as full_deduction_cents
    from public.shifts as shift
    inner join public.work_segments as segment
      on segment.shift_id = shift.id
      and segment.household_id = shift.household_id
    left join public.shift_tips as tips
      on tips.shift_id = shift.id
      and tips.household_id = shift.household_id
    left join lateral (
      select coalesce(sum(deduction.amount_cents), 0) as deduction_cents
      from public.shift_deductions as deduction
      where deduction.shift_id = shift.id
        and deduction.household_id = shift.household_id
    ) as deductions on true
    where shift.household_id = p_household_id
      and shift.status = 'active'
      and shift.work_date between p_start_date and p_end_date
    group by
      shift.id,
      shift.work_date,
      shift.created_at,
      tips.due_back_cents,
      tips.cash_cents,
      deductions.deduction_cents
  ), canonical_allocations as (
    select
      full_shift.*,
      floor((full_wage_numerator + 30) / 60) as full_gross_wage_cents,
      case when full_wage_numerator = 0 then 0 else floor(
        (
          floor((full_wage_numerator + 30) / 60) * normal_wage_numerator * 2
          + full_wage_numerator
        ) / (full_wage_numerator * 2)
      ) end as normal_gross_wage_cents,
      case when full_minutes = 0 then 0 else floor(
        (full_due_back_cents * normal_minutes * 2 + full_minutes)
        / (full_minutes * 2)
      ) end as normal_due_back_cents,
      case when full_minutes = 0 then 0 else floor(
        (full_cash_cents * normal_minutes * 2 + full_minutes)
        / (full_minutes * 2)
      ) end as normal_cash_cents,
      case when full_minutes = 0 then 0 else floor(
        (full_deduction_cents * normal_minutes * 2 + full_minutes)
        / (full_minutes * 2)
      ) end as normal_deduction_cents
    from full_by_shift as full_shift
  ), role_filtered_shifts as (
    select
      allocation.*,
      case
        when cardinality(p_roles) in (0, 2) then full_minutes
        when p_roles[1] = 'normal' then normal_minutes
        else supervisor_minutes
      end as selected_minutes,
      case
        when cardinality(p_roles) in (0, 2) then normal_minutes
        when p_roles[1] = 'normal' then normal_minutes
        else 0
      end as selected_normal_minutes,
      case
        when cardinality(p_roles) in (0, 2) then supervisor_minutes
        when p_roles[1] = 'supervisor' then supervisor_minutes
        else 0
      end as selected_supervisor_minutes,
      case
        when cardinality(p_roles) in (0, 2) then full_gross_wage_cents
        when p_roles[1] = 'normal' then normal_gross_wage_cents
        else full_gross_wage_cents - normal_gross_wage_cents
      end as gross_wage_cents,
      case
        when cardinality(p_roles) in (0, 2) then full_due_back_cents
        when p_roles[1] = 'normal' then normal_due_back_cents
        else full_due_back_cents - normal_due_back_cents
      end as due_back_cents,
      case
        when cardinality(p_roles) in (0, 2) then full_cash_cents
        when p_roles[1] = 'normal' then normal_cash_cents
        else full_cash_cents - normal_cash_cents
      end as cash_cents,
      case
        when cardinality(p_roles) in (0, 2) then full_deduction_cents
        when p_roles[1] = 'normal' then normal_deduction_cents
        else full_deduction_cents - normal_deduction_cents
      end as deduction_cents
    from canonical_allocations as allocation
    where cardinality(p_roles) in (0, 2)
      or (cardinality(p_roles) = 1 and p_roles[1] = 'normal' and normal_minutes > 0)
      or (cardinality(p_roles) = 1 and p_roles[1] = 'supervisor' and supervisor_minutes > 0)
  ), allocated_shifts as (
    select
      allocated.*,
      gross_wage_cents - deduction_cents as net_wage_cents,
      due_back_cents + cash_cents as total_tip_cents,
      gross_wage_cents + due_back_cents + cash_cents as gross_earnings_cents,
      gross_wage_cents - deduction_cents + due_back_cents + cash_cents as net_recorded_earnings_cents,
      full_gross_wage_cents - full_deduction_cents + full_due_back_cents + full_cash_cents as full_net_recorded_earnings_cents
    from role_filtered_shifts as allocated
  ), aggregates as (
    select
      coalesce(sum(selected_minutes), 0) as duration_minutes,
      coalesce(sum(selected_normal_minutes), 0) as normal_minutes,
      coalesce(sum(selected_supervisor_minutes), 0) as supervisor_minutes,
      coalesce(sum(gross_wage_cents), 0) as gross_wage_cents,
      coalesce(sum(deduction_cents), 0) as deduction_cents,
      coalesce(sum(net_wage_cents), 0) as net_wage_cents,
      coalesce(sum(due_back_cents), 0) as due_back_cents,
      coalesce(sum(cash_cents), 0) as cash_cents,
      coalesce(sum(total_tip_cents), 0) as total_tip_cents,
      coalesce(sum(gross_earnings_cents), 0) as gross_earnings_cents,
      coalesce(sum(net_recorded_earnings_cents), 0) as net_recorded_earnings_cents,
      count(*)::numeric as shift_count
    from allocated_shifts
  ), live_ledger as (
    select coalesce(sum(transaction.signed_amount_cents), 0)::numeric as outstanding_balance_cents
    from public.households as household
    left join public.ledger_transactions as transaction
      on transaction.household_id = household.id
      and transaction.status = 'active'
      and transaction.kind <> 'legacy_settlement'
      and household.ledger_started_on is not null
      and transaction.effective_on >= household.ledger_started_on
    where household.id = p_household_id
  ), latest_shift as (
    select jsonb_build_object(
      'id', id,
      'workDate', work_date,
      'roleKind', role_kind,
      'durationMinutes', full_minutes::bigint,
      'grossWageCents', full_gross_wage_cents::bigint,
      'totalTipCents', (full_due_back_cents + full_cash_cents)::bigint,
      'netRecordedEarningsCents', full_net_recorded_earnings_cents::bigint
    ) as value
    from allocated_shifts
    order by work_date desc, created_at desc, id desc
    limit 1
  ), daily_earnings as (
    select work_date, sum(net_recorded_earnings_cents) as net_recorded_earnings_cents
    from allocated_shifts
    group by work_date
  ), rolling_candidates as (
    select *
    from daily_earnings
    order by work_date desc
    limit 7
  ), rolling as (
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'date', work_date,
          'netRecordedEarningsCents', net_recorded_earnings_cents::bigint
        )
        order by work_date
      ),
      '[]'::jsonb
    ) as value
    from rolling_candidates
  )
  select
    aggregates.duration_minutes,
    aggregates.normal_minutes,
    aggregates.supervisor_minutes,
    aggregates.gross_wage_cents,
    aggregates.deduction_cents,
    aggregates.net_wage_cents,
    aggregates.due_back_cents,
    aggregates.cash_cents,
    aggregates.total_tip_cents,
    aggregates.gross_earnings_cents,
    aggregates.net_recorded_earnings_cents,
    aggregates.shift_count,
    live_ledger.outstanding_balance_cents,
    coalesce((select value from latest_shift), 'null'::jsonb),
    rolling.value
  into
    v_duration_minutes,
    v_normal_minutes,
    v_supervisor_minutes,
    v_gross_wage_cents,
    v_deduction_cents,
    v_net_wage_cents,
    v_due_back_cents,
    v_cash_cents,
    v_total_tip_cents,
    v_gross_earnings_cents,
    v_net_recorded_earnings_cents,
    v_shift_count,
    v_outstanding_balance_cents,
    v_recent_shift,
    v_rolling_earnings
  from aggregates
  cross join live_ledger
  cross join rolling;

  if v_duration_minutes not between 0 and 9007199254740991
    or v_normal_minutes not between 0 and 9007199254740991
    or v_supervisor_minutes not between 0 and 9007199254740991
    or v_gross_wage_cents not between -9007199254740991 and 9007199254740991
    or v_deduction_cents not between 0 and 9007199254740991
    or v_net_wage_cents not between -9007199254740991 and 9007199254740991
    or v_due_back_cents not between 0 and 9007199254740991
    or v_cash_cents not between 0 and 9007199254740991
    or v_total_tip_cents not between 0 and 9007199254740991
    or v_gross_earnings_cents not between -9007199254740991 and 9007199254740991
    or v_net_recorded_earnings_cents not between -9007199254740991 and 9007199254740991
    or v_shift_count not between 0 and 9007199254740991
    or v_outstanding_balance_cents not between -9007199254740991 and 9007199254740991 then
    raise exception using errcode = '22023', message = 'home report values exceed the safe integer range';
  end if;

  v_tips_per_hour_cents := case
    when v_duration_minutes = 0 then null
    else floor((v_total_tip_cents * 60 * 2 + v_duration_minutes) / (v_duration_minutes * 2))
  end;
  v_gross_per_hour_cents := case
    when v_duration_minutes = 0 then null
    else floor((v_gross_earnings_cents * 60 * 2 + v_duration_minutes) / (v_duration_minutes * 2))
  end;

  if coalesce(
    v_tips_per_hour_cents < 0 or v_tips_per_hour_cents > 9007199254740991,
    false
  ) or coalesce(
    v_gross_per_hour_cents < 0 or v_gross_per_hour_cents > 9007199254740991,
    false
  ) then
    raise exception using errcode = '22023', message = 'home report ratios exceed the safe integer range';
  end if;

  return jsonb_build_object(
    'durationMinutes', v_duration_minutes::bigint,
    'normalMinutes', v_normal_minutes::bigint,
    'supervisorMinutes', v_supervisor_minutes::bigint,
    'grossWageCents', v_gross_wage_cents::bigint,
    'deductionCents', v_deduction_cents::bigint,
    'netWageCents', v_net_wage_cents::bigint,
    'dueBackCents', v_due_back_cents::bigint,
    'cashCents', v_cash_cents::bigint,
    'totalTipCents', v_total_tip_cents::bigint,
    'grossEarningsCents', v_gross_earnings_cents::bigint,
    'netRecordedEarningsCents', v_net_recorded_earnings_cents::bigint,
    'shiftCount', v_shift_count::bigint,
    'tipsPerHourCents', v_tips_per_hour_cents::bigint,
    'grossPerHourCents', v_gross_per_hour_cents::bigint,
    'outstandingBalanceCents', v_outstanding_balance_cents::bigint,
    'recentShift', v_recent_shift,
    'rollingEarnings', v_rolling_earnings
  );
end;
$$;

revoke all on function public.get_home_report(uuid, date, date, text[]) from public, anon;
grant execute on function public.get_home_report(uuid, date, date, text[]) to authenticated;

create or replace function public.get_payout_ledger(p_household_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_balance_cents numeric;
  v_accrued_due_back_cents numeric;
  v_transactions jsonb;
  v_historical_evidence jsonb;
  v_ledger_started_on date;
begin
  if p_household_id is null
    or auth.uid() is null
    or not public.can_read_household(p_household_id) then
    raise exception using errcode = '42501', message = 'payout ledger is unavailable';
  end if;

  select household.ledger_started_on
  into v_ledger_started_on
  from public.households as household
  where household.id = p_household_id;

  select coalesce(sum(transaction.signed_amount_cents), 0)
  into v_balance_cents
  from public.ledger_transactions as transaction
  where transaction.household_id = p_household_id
    and transaction.status = 'active'
    and transaction.kind <> 'legacy_settlement'
    and transaction.effective_on >= v_ledger_started_on;

  select coalesce(sum(transaction.signed_amount_cents), 0)
  into v_accrued_due_back_cents
  from public.ledger_transactions as transaction
  where transaction.household_id = p_household_id
    and transaction.status = 'active'
    and transaction.kind = 'accrual'
    and transaction.effective_on >= v_ledger_started_on;

  if v_balance_cents not between -9007199254740991 and 9007199254740991
    or v_accrued_due_back_cents not between 0 and 9007199254740991 then
    raise exception using errcode = '22023', message = 'payout ledger amounts exceed the safe integer range';
  end if;

  if exists (
    select 1
    from (
      select sum(transaction.signed_amount_cents) over (
        order by transaction.effective_on, transaction.created_at, transaction.id
        rows between unbounded preceding and current row
      ) as running_balance_cents
      from public.ledger_transactions as transaction
      where transaction.household_id = p_household_id
        and transaction.status = 'active'
        and transaction.kind <> 'legacy_settlement'
        and transaction.effective_on >= v_ledger_started_on
    ) as running
    where running.running_balance_cents not between -9007199254740991 and 9007199254740991
  ) then
    raise exception using errcode = '22023', message = 'payout ledger amounts exceed the safe integer range';
  end if;

  with ordered_transactions as (
    select
      transaction.*,
      sum(transaction.signed_amount_cents) over (
        order by transaction.effective_on, transaction.created_at, transaction.id
        rows between unbounded preceding and current row
      ) as running_balance_cents
    from public.ledger_transactions as transaction
    where transaction.household_id = p_household_id
      and transaction.status = 'active'
      and transaction.kind <> 'legacy_settlement'
      and transaction.effective_on >= v_ledger_started_on
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', transaction.id,
      'householdId', transaction.household_id,
      'effectiveDate', transaction.effective_on,
      'kind', transaction.kind,
      'signedAmountCents', transaction.signed_amount_cents,
      'reason', coalesce(transaction.reason, ''),
      'createdBy', transaction.created_by,
      'createdAt', transaction.created_at,
      'runningBalanceCents', transaction.running_balance_cents::bigint,
      'allocations', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', allocation.id,
            'amountCents', allocation.amount_cents,
            'accrualTransactionId', accrual.id,
            'accrualEffectiveDate', accrual.effective_on
          )
          order by accrual.effective_on, accrual.created_at, accrual.id, allocation.id
        )
        from public.ledger_allocations as allocation
        inner join public.ledger_transactions as accrual
          on accrual.id = allocation.accrual_transaction_id
          and accrual.household_id = allocation.household_id
        where allocation.household_id = p_household_id
          and allocation.payout_transaction_id = transaction.id
      ), '[]'::jsonb)
    )
    order by transaction.effective_on, transaction.created_at, transaction.id
  ), '[]'::jsonb)
  into v_transactions
  from ordered_transactions as transaction;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'recordedCents', (evidence.value ->> 'recordedCents')::bigint,
      'sourceFile', evidence.value ->> 'sourceFile',
      'line', (evidence.value ->> 'line')::integer,
      'text', evidence.value ->> 'text'
    )
    order by run.applied_at, run.id, (evidence.value ->> 'sourceFile'), (evidence.value ->> 'line')::integer
  ), '[]'::jsonb)
  into v_historical_evidence
  from public.import_runs as run
  cross join lateral pg_catalog.jsonb_array_elements(
    case
      when pg_catalog.jsonb_typeof(run.reconciliation -> 'recordedSummaryEvidence') = 'array'
        then run.reconciliation -> 'recordedSummaryEvidence'
      else '[]'::jsonb
    end
  ) as evidence(value)
  where run.household_id = p_household_id
    and run.status = 'applied'
    and evidence.value ->> 'kind' = 'prior_period_adjustment'
    and evidence.value ->> 'comparisonStatus' = 'adjustment_evidence'
    and pg_catalog.jsonb_typeof(evidence.value -> 'recordedCents') = 'number'
    and evidence.value ->> 'recordedCents' ~ '^-?[0-9]+$'
    and (evidence.value ->> 'recordedCents')::numeric between -9007199254740991 and 9007199254740991
    and pg_catalog.jsonb_typeof(evidence.value -> 'sourceFile') = 'string'
    and length(trim(evidence.value ->> 'sourceFile')) > 0
    and pg_catalog.jsonb_typeof(evidence.value -> 'line') = 'number'
    and evidence.value ->> 'line' ~ '^[0-9]+$'
    and (evidence.value ->> 'line')::numeric between 1 and 2147483647
    and pg_catalog.jsonb_typeof(evidence.value -> 'text') = 'string'
    and length(trim(evidence.value ->> 'text')) > 0;

  return jsonb_build_object(
    'ledgerStarted', v_ledger_started_on is not null,
    'ledgerStartedOn', v_ledger_started_on,
    'accruedDueBackCents', v_accrued_due_back_cents::bigint,
    'balanceCents', v_balance_cents::bigint,
    'transactions', v_transactions,
    'historicalEvidence', v_historical_evidence
  );
end;
$$;

revoke all on function public.get_payout_ledger(uuid) from public, anon;
grant execute on function public.get_payout_ledger(uuid) to authenticated;

create or replace function public.get_analytics_report(
  p_household_id uuid,
  p_start_date date,
  p_end_date date,
  p_roles text[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_report jsonb;
begin
  if p_household_id is null
    or p_start_date is null
    or p_end_date is null
    or p_roles is null
    or p_start_date > p_end_date
    or cardinality(p_roles) > 2
    or exists (select 1 from unnest(p_roles) as role where role not in ('normal', 'supervisor'))
    or cardinality(p_roles) <> (select count(distinct role) from unnest(p_roles) as role) then
    raise exception using errcode = '22023', message = 'analytics report query is invalid';
  end if;

  if auth.uid() is null or not public.can_read_household(p_household_id) then
    raise exception using errcode = '42501', message = 'analytics report is unavailable';
  end if;

  with full_by_shift as (
    select
      shift.id,
      shift.work_date,
      coalesce(sum(segment.duration_minutes::numeric) filter (where segment.role = 'normal'), 0) as normal_minutes,
      coalesce(sum(segment.duration_minutes::numeric) filter (where segment.role = 'supervisor'), 0) as supervisor_minutes,
      coalesce(sum(segment.duration_minutes::numeric * segment.rate_cents_per_hour::numeric) filter (where segment.role = 'normal'), 0) as normal_wage_numerator,
      sum(segment.duration_minutes::numeric) as full_minutes,
      sum(segment.duration_minutes::numeric * segment.rate_cents_per_hour::numeric) as full_wage_numerator,
      case when count(distinct segment.role) = 1 then min(segment.role) else 'split' end as role_kind,
      coalesce(tips.due_back_cents, 0)::numeric as full_due_back_cents,
      coalesce(tips.cash_cents, 0)::numeric as full_cash_cents,
      coalesce(deductions.deduction_cents, 0)::numeric as full_deduction_cents
    from public.shifts as shift
    inner join public.work_segments as segment
      on segment.shift_id = shift.id
      and segment.household_id = shift.household_id
    left join public.shift_tips as tips
      on tips.shift_id = shift.id
      and tips.household_id = shift.household_id
    left join lateral (
      select coalesce(sum(deduction.amount_cents), 0) as deduction_cents
      from public.shift_deductions as deduction
      where deduction.shift_id = shift.id
        and deduction.household_id = shift.household_id
    ) as deductions on true
    where shift.household_id = p_household_id
      and shift.status = 'active'
      and shift.work_date between p_start_date and p_end_date
    group by
      shift.id,
      shift.work_date,
      tips.due_back_cents,
      tips.cash_cents,
      deductions.deduction_cents
  ), canonical_allocations as (
    select
      full_shift.*,
      floor((full_wage_numerator + 30) / 60) as full_gross_wage_cents,
      case when full_wage_numerator = 0 then 0 else floor(
        (
          floor((full_wage_numerator + 30) / 60) * normal_wage_numerator * 2
          + full_wage_numerator
        ) / (full_wage_numerator * 2)
      ) end as normal_gross_wage_cents,
      case when full_minutes = 0 then 0 else floor(
        (full_due_back_cents * normal_minutes * 2 + full_minutes)
        / (full_minutes * 2)
      ) end as normal_due_back_cents,
      case when full_minutes = 0 then 0 else floor(
        (full_cash_cents * normal_minutes * 2 + full_minutes)
        / (full_minutes * 2)
      ) end as normal_cash_cents,
      case when full_minutes = 0 then 0 else floor(
        (full_deduction_cents * normal_minutes * 2 + full_minutes)
        / (full_minutes * 2)
      ) end as normal_deduction_cents
    from full_by_shift as full_shift
  ), role_filtered_shifts as (
    select
      allocation.*,
      case
        when cardinality(p_roles) in (0, 2) then full_minutes
        when p_roles[1] = 'normal' then normal_minutes
        else supervisor_minutes
      end as selected_minutes,
      case
        when cardinality(p_roles) in (0, 2) then normal_minutes
        when p_roles[1] = 'normal' then normal_minutes
        else 0
      end as selected_normal_minutes,
      case
        when cardinality(p_roles) in (0, 2) then supervisor_minutes
        when p_roles[1] = 'supervisor' then supervisor_minutes
        else 0
      end as selected_supervisor_minutes,
      case
        when cardinality(p_roles) in (0, 2) then full_gross_wage_cents
        when p_roles[1] = 'normal' then normal_gross_wage_cents
        else full_gross_wage_cents - normal_gross_wage_cents
      end as gross_wage_cents,
      case
        when cardinality(p_roles) in (0, 2) then full_due_back_cents
        when p_roles[1] = 'normal' then normal_due_back_cents
        else full_due_back_cents - normal_due_back_cents
      end as due_back_cents,
      case
        when cardinality(p_roles) in (0, 2) then full_cash_cents
        when p_roles[1] = 'normal' then normal_cash_cents
        else full_cash_cents - normal_cash_cents
      end as cash_cents,
      case
        when cardinality(p_roles) in (0, 2) then full_deduction_cents
        when p_roles[1] = 'normal' then normal_deduction_cents
        else full_deduction_cents - normal_deduction_cents
      end as deduction_cents
    from canonical_allocations as allocation
    where cardinality(p_roles) in (0, 2)
      or (cardinality(p_roles) = 1 and p_roles[1] = 'normal' and normal_minutes > 0)
      or (cardinality(p_roles) = 1 and p_roles[1] = 'supervisor' and supervisor_minutes > 0)
  ), allocated_shifts as (
    select
      allocated.*,
      gross_wage_cents - deduction_cents + due_back_cents + cash_cents as net_recorded_earnings_cents,
      due_back_cents + cash_cents as total_tip_cents
    from role_filtered_shifts as allocated
  ), monthly_points as (
    select
      to_char(work_date, 'YYYY-MM') as month,
      sum(gross_wage_cents) as gross_wage_cents,
      sum(due_back_cents) as due_back_cents,
      sum(cash_cents) as cash_cents
    from allocated_shifts
    group by to_char(work_date, 'YYYY-MM')
  ), role_hours_points as (
    select 'normal'::text as role, coalesce(sum(selected_normal_minutes), 0) as minutes
    from allocated_shifts
    union all
    select 'supervisor'::text as role, coalesce(sum(selected_supervisor_minutes), 0) as minutes
    from allocated_shifts
  ), daily_earnings as (
    select work_date, sum(net_recorded_earnings_cents) as net_recorded_earnings_cents
    from allocated_shifts
    group by work_date
  ), cumulative_points as (
    select
      work_date,
      sum(net_recorded_earnings_cents) over (
        order by work_date
        rows between unbounded preceding and current row
      ) as cumulative_earnings_cents
    from daily_earnings
  ), weekday_points as (
    select
      extract(isodow from work_date)::integer as weekday,
      round(sum(net_recorded_earnings_cents) / count(*)::numeric) as average_earnings_cents,
      case
        when sum(selected_minutes) = 0 then 0
        else round(sum(total_tip_cents) * 60 / sum(selected_minutes))
      end as tips_per_hour_cents
    from allocated_shifts
    group by extract(isodow from work_date)
  ), ledger_daily as (
    select
      transaction.effective_on as date,
      sum(transaction.signed_amount_cents::numeric) as signed_amount_cents,
      coalesce(sum(transaction.signed_amount_cents::numeric) filter (where transaction.kind = 'accrual'), 0) as accrued_cents,
      coalesce(-sum(transaction.signed_amount_cents::numeric) filter (where transaction.kind = 'payout'), 0) as paid_cents,
      coalesce(-sum(transaction.signed_amount_cents::numeric) filter (
        where transaction.kind = 'adjustment' and transaction.signed_amount_cents < 0
      ), 0) as credit_cents
    from public.households as household
    inner join public.ledger_transactions as transaction
      on transaction.household_id = household.id
      and transaction.status = 'active'
      and transaction.kind <> 'legacy_settlement'
      and household.ledger_started_on is not null
      and transaction.effective_on >= household.ledger_started_on
    where household.id = p_household_id
    group by transaction.effective_on
  ), payout_points as (
    select
      date,
      accrued_cents,
      paid_cents,
      credit_cents,
      sum(signed_amount_cents) over (
        order by date
        rows between unbounded preceding and current row
      ) as balance_cents
    from ledger_daily
  ), safe_values as (
    select selected_minutes as value from allocated_shifts
    union all select gross_wage_cents from allocated_shifts
    union all select deduction_cents from allocated_shifts
    union all select due_back_cents from allocated_shifts
    union all select cash_cents from allocated_shifts
    union all select total_tip_cents from allocated_shifts
    union all select net_recorded_earnings_cents from allocated_shifts
    union all select gross_wage_cents from monthly_points
    union all select due_back_cents from monthly_points
    union all select cash_cents from monthly_points
    union all select minutes from role_hours_points
    union all select net_recorded_earnings_cents from daily_earnings
    union all select cumulative_earnings_cents from cumulative_points
    union all select average_earnings_cents from weekday_points
    union all select tips_per_hour_cents from weekday_points
    union all select signed_amount_cents from ledger_daily
    union all select accrued_cents from payout_points
    union all select paid_cents from payout_points
    union all select credit_cents from payout_points
    union all select balance_cents from payout_points
  ), preflight as (
    select count(public.require_analytics_safe_integer(value)) as checked_count
    from safe_values
  ), monthly as (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'month', month,
        'grossWageCents', gross_wage_cents::bigint,
        'dueBackCents', due_back_cents::bigint,
        'cashCents', cash_cents::bigint
      ) order by month
    ), '[]'::jsonb) as value
    from monthly_points
  ), role_hours as (
    select coalesce(jsonb_agg(
      jsonb_build_object('role', role, 'minutes', minutes::bigint)
      order by case role when 'normal' then 1 else 2 end
    ), '[]'::jsonb) as value
    from role_hours_points
  ), cumulative as (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'date', work_date,
        'netRecordedEarningsCents', cumulative_earnings_cents::bigint
      ) order by work_date
    ), '[]'::jsonb) as value
    from cumulative_points
  ), weekday_averages as (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'weekday', weekday,
        'averageEarningsCents', average_earnings_cents::bigint,
        'tipsPerHourCents', tips_per_hour_cents::bigint
      ) order by weekday
    ), '[]'::jsonb) as value
    from weekday_points
  ), payout_status as (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'date', date,
        'accruedCents', accrued_cents::bigint,
        'paidCents', paid_cents::bigint,
        'creditCents', credit_cents::bigint,
        'balanceCents', balance_cents::bigint
      ) order by date
    ), '[]'::jsonb) as value
    from payout_points
    where date between p_start_date and p_end_date
  ), contributors as (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', id,
        'workDate', work_date,
        'roleKind', role_kind,
        'selectedMinutes', selected_minutes::bigint,
        'grossWageCents', gross_wage_cents::bigint,
        'deductionCents', deduction_cents::bigint,
        'dueBackCents', due_back_cents::bigint,
        'cashCents', cash_cents::bigint,
        'totalTipCents', total_tip_cents::bigint,
        'netRecordedEarningsCents', net_recorded_earnings_cents::bigint
      ) order by work_date, id
    ), '[]'::jsonb) as value
    from allocated_shifts
  )
  select jsonb_build_object(
    'summary', public.get_home_report(p_household_id, p_start_date, p_end_date, p_roles),
    'monthlyEarnings', monthly.value,
    'hoursByRole', role_hours.value,
    'cumulativeEarnings', cumulative.value,
    'bestDays', weekday_averages.value,
    'payoutStatus', payout_status.value,
    'contributingShifts', contributors.value,
    'firstActiveWorkDate', (
      select min(shift.work_date)
      from public.shifts as shift
      where shift.household_id = p_household_id
        and shift.status = 'active'
    )
  )
  into v_report
  from monthly
  cross join role_hours
  cross join cumulative
  cross join weekday_averages
  cross join payout_status
  cross join contributors
  cross join preflight
  where preflight.checked_count >= 0;

  return v_report;
end;
$$;

revoke all on function public.get_analytics_report(uuid, date, date, text[]) from public, anon;
grant execute on function public.get_analytics_report(uuid, date, date, text[]) to authenticated;

create or replace function public.list_calendar_shifts_page(
  p_household_id uuid,
  p_start_date date,
  p_end_date date,
  p_statuses text[],
  p_roles text[],
  p_payout_state text,
  p_provenance text,
  p_limit integer default 100,
  p_cursor_work_date date default null,
  p_cursor_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set statement_timeout = '5s'
as $$
declare
  c_min_date constant date := date '1900-01-01';
  c_max_date constant date := date '9999-12-31';
  c_max_span_days constant integer := 365; -- 366 inclusive calendar days
  c_max_limit constant integer := 100;
  v_ledger_started_on date;
  v_result jsonb;
begin
  if p_household_id is null
    or p_start_date is null
    or p_end_date is null
    or p_statuses is null
    or p_roles is null then
    raise exception using errcode = '22023', message = 'calendar query is invalid';
  end if;

  if not pg_catalog.isfinite(p_start_date)
    or not pg_catalog.isfinite(p_end_date)
    or p_start_date < c_min_date
    or p_start_date > c_max_date
    or p_end_date < c_min_date
    or p_end_date > c_max_date then
    raise exception using errcode = '22023', message = 'calendar date range is invalid';
  end if;

  if p_start_date > p_end_date then
    raise exception using errcode = '22023', message = 'start date must be on or before end date';
  end if;

  if (p_end_date - p_start_date) > c_max_span_days then
    raise exception using errcode = '22023', message = 'calendar date range cannot exceed 366 days';
  end if;

  if p_limit is null or p_limit < 1 or p_limit > c_max_limit then
    raise exception using errcode = '22023', message = 'calendar page limit is invalid';
  end if;

  if (p_cursor_work_date is null) <> (p_cursor_id is null) then
    raise exception using errcode = '22023', message = 'calendar cursor is invalid';
  end if;

  if p_cursor_work_date is not null and (
    not pg_catalog.isfinite(p_cursor_work_date)
    or p_cursor_work_date < c_min_date
    or p_cursor_work_date > c_max_date
  ) then
    raise exception using errcode = '22023', message = 'calendar cursor is invalid';
  end if;

  if cardinality(p_statuses) = 0
    or exists (select 1 from unnest(p_statuses) as status where status not in ('active', 'deleted')) then
    raise exception using errcode = '22023', message = 'calendar statuses are invalid';
  end if;

  if exists (select 1 from unnest(p_roles) as role where role not in ('normal', 'supervisor')) then
    raise exception using errcode = '22023', message = 'calendar roles are invalid';
  end if;

  if p_payout_state not in ('all', 'outstanding', 'settled')
    or p_provenance not in ('all', 'manual', 'imported', 'corrected') then
    raise exception using errcode = '22023', message = 'calendar filters are invalid';
  end if;

  if auth.uid() is null or not public.can_read_household(p_household_id) then
    raise exception using errcode = '42501', message = 'not permitted to read calendar shifts';
  end if;

  select household.ledger_started_on
  into v_ledger_started_on
  from public.households as household
  where household.id = p_household_id;

  with candidate_shifts as (
    select
      shift.id,
      shift.household_id,
      shift.work_date,
      shift.version,
      shift.status,
      shift.note,
      shift.created_by,
      shift.created_at,
      shift.updated_at,
      row_number() over (order by shift.work_date desc, shift.id desc) as page_position
    from public.shifts as shift
    where shift.household_id = p_household_id
      and shift.work_date between p_start_date and p_end_date
      and shift.status = any(p_statuses)
      and (
        p_cursor_work_date is null
        or shift.work_date < p_cursor_work_date
        or (shift.work_date = p_cursor_work_date and shift.id < p_cursor_id)
      )
      and (
        cardinality(p_roles) = 0
        or exists (
          select 1
          from public.work_segments as segment
          where segment.household_id = p_household_id
            and segment.shift_id = shift.id
            and segment.role = any(p_roles)
        )
      )
      and (
        p_provenance = 'all'
        or (
          p_provenance = 'manual'
          and not exists (
            select 1
            from public.source_entries as entry
            where entry.household_id = p_household_id
              and entry.linked_entity_type = 'shift'
              and entry.linked_entity_id = shift.id
          )
        )
        or (
          p_provenance = 'corrected'
          and exists (
            select 1
            from public.source_entries as entry
            where entry.household_id = p_household_id
              and entry.linked_entity_type = 'shift'
              and entry.linked_entity_id = shift.id
              and pg_catalog.jsonb_typeof(entry.correction -> 'corrections') = 'array'
              and pg_catalog.jsonb_array_length(entry.correction -> 'corrections') > 0
          )
        )
        or (
          p_provenance = 'imported'
          and exists (
            select 1
            from public.source_entries as entry
            where entry.household_id = p_household_id
              and entry.linked_entity_type = 'shift'
              and entry.linked_entity_id = shift.id
          )
          and not exists (
            select 1
            from public.source_entries as entry
            where entry.household_id = p_household_id
              and entry.linked_entity_type = 'shift'
              and entry.linked_entity_id = shift.id
              and pg_catalog.jsonb_typeof(entry.correction -> 'corrections') = 'array'
              and pg_catalog.jsonb_array_length(entry.correction -> 'corrections') > 0
          )
        )
      )
      and (
        p_payout_state = 'all'
        or (
          p_payout_state = 'outstanding'
          and exists (
            select 1
            from public.ledger_transactions as accrual
            where accrual.household_id = p_household_id
              and accrual.shift_id = shift.id
              and accrual.kind = 'accrual'
              and accrual.status = 'active'
              and (v_ledger_started_on is null or accrual.effective_on >= v_ledger_started_on)
              and coalesce((
                select sum(allocation.amount_cents)
                from public.ledger_allocations as allocation
                where allocation.household_id = p_household_id
                  and allocation.accrual_transaction_id = accrual.id
              ), 0) < accrual.signed_amount_cents
          )
        )
        or (
          p_payout_state = 'settled'
          and not exists (
            select 1
            from public.ledger_transactions as accrual
            where accrual.household_id = p_household_id
              and accrual.shift_id = shift.id
              and accrual.kind = 'accrual'
              and accrual.status = 'active'
              and (v_ledger_started_on is null or accrual.effective_on >= v_ledger_started_on)
              and coalesce((
                select sum(allocation.amount_cents)
                from public.ledger_allocations as allocation
                where allocation.household_id = p_household_id
                  and allocation.accrual_transaction_id = accrual.id
              ), 0) < accrual.signed_amount_cents
          )
        )
      )
    order by shift.work_date desc, shift.id desc
    limit p_limit + 1
  ),
  page_shifts as (
    select *
    from candidate_shifts
    where page_position <= p_limit
  ),
  segment_agg as (
    select
      segment.shift_id,
      coalesce(sum(segment.duration_minutes), 0)::bigint as duration_minutes,
      coalesce(sum(segment.duration_minutes::numeric * segment.rate_cents_per_hour::numeric), 0) as wage_numerator,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id', segment.id,
            'startMinute', segment.start_minute,
            'endMinute', segment.end_minute,
            'durationMinutes', segment.duration_minutes,
            'role', segment.role,
            'rateCentsPerHour', segment.rate_cents_per_hour
          )
          order by segment.start_minute, segment.end_minute, segment.id
        ),
        '[]'::jsonb
      ) as segments,
      case
        when count(distinct segment.role) = 1 then min(segment.role)
        else 'split'
      end as role_kind,
      coalesce(jsonb_agg(distinct segment.role order by segment.role), '[]'::jsonb) as roles
    from public.work_segments as segment
    where segment.household_id = p_household_id
      and segment.shift_id in (select id from page_shifts)
    group by segment.shift_id
  ),
  tip_rows as (
    select
      tips.shift_id,
      tips.due_back_cents,
      tips.cash_cents
    from public.shift_tips as tips
    where tips.household_id = p_household_id
      and tips.shift_id in (select id from page_shifts)
  ),
  deduction_agg as (
    select
      deduction.shift_id,
      coalesce(sum(deduction.amount_cents), 0)::bigint as deduction_cents,
      min(deduction.reason) as deduction_reason
    from public.shift_deductions as deduction
    where deduction.household_id = p_household_id
      and deduction.shift_id in (select id from page_shifts)
    group by deduction.shift_id
  ),
  source_agg as (
    select
      entry.linked_entity_id as shift_id,
      (array_agg(entry.id order by entry.line_start, entry.line_end, entry.id))[1] as source_entry_id,
      count(*)::integer as source_entry_count,
      coalesce(bool_or(
        pg_catalog.jsonb_typeof(entry.correction -> 'corrections') = 'array'
        and pg_catalog.jsonb_array_length(entry.correction -> 'corrections') > 0
      ), false) as corrected
    from public.source_entries as entry
    where entry.household_id = p_household_id
      and entry.linked_entity_type = 'shift'
      and entry.linked_entity_id in (select id from page_shifts)
    group by entry.linked_entity_id
  ),
  audit_agg as (
    select
      event.entity_id as shift_id,
      count(*)::integer as audit_event_count
    from public.audit_events as event
    where event.household_id = p_household_id
      and event.entity_type = 'shift'
      and event.entity_id in (select id from page_shifts)
    group by event.entity_id
  ),
  page_accruals as (
    select
      accrual.id,
      accrual.shift_id,
      accrual.signed_amount_cents
    from public.ledger_transactions as accrual
    where accrual.household_id = p_household_id
      and accrual.shift_id in (select id from page_shifts)
      and accrual.kind = 'accrual'
      and accrual.status = 'active'
      and (v_ledger_started_on is null or accrual.effective_on >= v_ledger_started_on)
  ),
  accrual_allocations as (
    select
      allocation.accrual_transaction_id,
      coalesce(sum(allocation.amount_cents), 0)::bigint as allocated_cents
    from public.ledger_allocations as allocation
    where allocation.household_id = p_household_id
      and allocation.accrual_transaction_id in (select id from page_accruals)
    group by allocation.accrual_transaction_id
  ),
  outstanding_shifts as (
    select distinct accrual.shift_id
    from page_accruals as accrual
    left join accrual_allocations as allocation_total
      on allocation_total.accrual_transaction_id = accrual.id
    where coalesce(allocation_total.allocated_cents, 0) < accrual.signed_amount_cents
  ),
  rendered as (
    select
      ps.work_date,
      ps.id,
      jsonb_build_object(
        'id', ps.id,
        'householdId', ps.household_id,
        'workDate', ps.work_date,
        'version', ps.version,
        'status', ps.status,
        'note', ps.note,
        'segments', coalesce(seg.segments, '[]'::jsonb),
        'dueBackCents', coalesce(tip.due_back_cents, 0)::bigint,
        'cashCents', coalesce(tip.cash_cents, 0)::bigint,
        'deductionCents', coalesce(ded.deduction_cents, 0)::bigint,
        'deductionReason', ded.deduction_reason,
        'durationMinutes', coalesce(seg.duration_minutes, 0)::bigint,
        'grossWageCents', calc.gross_wage_cents,
        'netWageCents', calc.gross_wage_cents - coalesce(ded.deduction_cents, 0)::bigint,
        'totalTipCents', coalesce(tip.due_back_cents, 0)::bigint + coalesce(tip.cash_cents, 0)::bigint,
        'grossEarningsCents', calc.gross_wage_cents + coalesce(tip.due_back_cents, 0)::bigint + coalesce(tip.cash_cents, 0)::bigint,
        'netRecordedEarningsCents', calc.gross_wage_cents - coalesce(ded.deduction_cents, 0)::bigint + coalesce(tip.due_back_cents, 0)::bigint + coalesce(tip.cash_cents, 0)::bigint,
        'createdBy', ps.created_by,
        'createdAt', ps.created_at,
        'updatedAt', ps.updated_at,
        'sourceEntryId', src.source_entry_id,
        'sourceEntryCount', coalesce(src.source_entry_count, 0)::integer,
        'auditEventCount', coalesce(aud.audit_event_count, 0)::integer,
        'roleKind', coalesce(seg.role_kind, 'split'),
        'roles', coalesce(seg.roles, '[]'::jsonb),
        'corrected', coalesce(src.corrected, false),
        'provenance', case
          when coalesce(src.source_entry_count, 0) = 0 then 'manual'
          when coalesce(src.corrected, false) then 'corrected'
          else 'imported'
        end,
        'payoutState', case
          when out_shift.shift_id is not null then 'outstanding'
          else 'settled'
        end
      ) as snapshot
    from page_shifts as ps
    left join segment_agg as seg on seg.shift_id = ps.id
    left join tip_rows as tip on tip.shift_id = ps.id
    left join deduction_agg as ded on ded.shift_id = ps.id
    left join source_agg as src on src.shift_id = ps.id
    left join audit_agg as aud on aud.shift_id = ps.id
    left join outstanding_shifts as out_shift on out_shift.shift_id = ps.id
    cross join lateral (
      select case
        when coalesce(seg.wage_numerator, 0) >= 0 then floor((coalesce(seg.wage_numerator, 0) + 30) / 60)::bigint
        else -floor((abs(coalesce(seg.wage_numerator, 0)) + 30) / 60)::bigint
      end as gross_wage_cents
    ) as calc
  )
  select jsonb_build_object(
    'shifts', coalesce(
      (select jsonb_agg(r.snapshot order by r.work_date desc, r.id desc) from rendered as r),
      '[]'::jsonb
    ),
    'nextCursor', case
      when exists (select 1 from candidate_shifts where page_position > p_limit) then (
        select jsonb_build_object('workDate', ps.work_date, 'id', ps.id)
        from page_shifts as ps
        where ps.page_position = p_limit
      )
      else 'null'::jsonb
    end,
    'hasMore', exists (select 1 from candidate_shifts where page_position > p_limit)
  )
  into v_result;

  return v_result;
end;
$$;

revoke all on function public.list_calendar_shifts_page(uuid, date, date, text[], text[], text, text, integer, date, uuid) from public, anon;
grant execute on function public.list_calendar_shifts_page(uuid, date, date, text[], text[], text, text, integer, date, uuid) to authenticated;

create or replace function public.get_tax_year_summary(
  p_household_id uuid,
  p_year integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start_date date;
  v_end_date date;
  v_report jsonb;
begin
  if p_household_id is null
    or p_year is null
    or p_year < 1
    or p_year > 9999 then
    raise exception using errcode = '22023', message = 'tax year summary query is invalid';
  end if;

  if auth.uid() is null or not public.can_read_household(p_household_id) then
    raise exception using errcode = '42501', message = 'tax year summary is unavailable';
  end if;

  v_start_date := make_date(p_year, 1, 1);
  v_end_date := make_date(p_year, 12, 31);

  with calendar_months as (
    select
      to_char(make_date(p_year, month_num, 1), 'YYYY-MM') as month,
      month_num
    from generate_series(1, 12) as month_num
  ), full_by_shift as (
    select
      shift.id,
      shift.work_date,
      coalesce(sum(segment.duration_minutes::numeric) filter (where segment.role = 'normal'), 0) as normal_minutes,
      coalesce(sum(segment.duration_minutes::numeric) filter (where segment.role = 'supervisor'), 0) as supervisor_minutes,
      coalesce(sum(segment.duration_minutes::numeric * segment.rate_cents_per_hour::numeric) filter (where segment.role = 'normal'), 0) as normal_wage_numerator,
      sum(segment.duration_minutes::numeric) as full_minutes,
      sum(segment.duration_minutes::numeric * segment.rate_cents_per_hour::numeric) as full_wage_numerator,
      coalesce(tips.due_back_cents, 0)::numeric as due_back_accrued_cents,
      coalesce(tips.cash_cents, 0)::numeric as cash_tips_cents,
      coalesce(deductions.deduction_cents, 0)::numeric as deductions_cents
    from public.shifts as shift
    inner join public.work_segments as segment
      on segment.shift_id = shift.id
      and segment.household_id = shift.household_id
    left join public.shift_tips as tips
      on tips.shift_id = shift.id
      and tips.household_id = shift.household_id
    left join lateral (
      select coalesce(sum(deduction.amount_cents), 0) as deduction_cents
      from public.shift_deductions as deduction
      where deduction.shift_id = shift.id
        and deduction.household_id = shift.household_id
    ) as deductions on true
    where shift.household_id = p_household_id
      and shift.status = 'active'
      and shift.work_date between v_start_date and v_end_date
    group by
      shift.id,
      shift.work_date,
      tips.due_back_cents,
      tips.cash_cents,
      deductions.deduction_cents
  ), shift_allocations as (
    select
      to_char(full_shift.work_date, 'YYYY-MM') as month,
      full_shift.normal_minutes,
      full_shift.supervisor_minutes,
      full_shift.full_minutes as total_minutes,
      floor((full_shift.full_wage_numerator + 30) / 60) as total_gross_wage_cents,
      case when full_shift.full_wage_numerator = 0 then 0 else floor(
        (
          floor((full_shift.full_wage_numerator + 30) / 60) * full_shift.normal_wage_numerator * 2
          + full_shift.full_wage_numerator
        ) / (full_shift.full_wage_numerator * 2)
      ) end as normal_gross_wage_cents,
      full_shift.cash_tips_cents,
      full_shift.due_back_accrued_cents,
      full_shift.deductions_cents
    from full_by_shift as full_shift
  ), shift_monthly as (
    select
      month,
      sum(normal_minutes) as normal_minutes,
      sum(supervisor_minutes) as supervisor_minutes,
      sum(total_minutes) as total_minutes,
      sum(normal_gross_wage_cents) as normal_gross_wage_cents,
      sum(total_gross_wage_cents - normal_gross_wage_cents) as supervisor_gross_wage_cents,
      sum(total_gross_wage_cents) as total_gross_wage_cents,
      sum(cash_tips_cents) as cash_tips_cents,
      sum(due_back_accrued_cents) as due_back_accrued_cents,
      sum(deductions_cents) as deductions_cents
    from shift_allocations
    group by month
  ), active_ledger as (
    select
      transaction.id,
      transaction.effective_on,
      transaction.kind,
      transaction.signed_amount_cents::numeric as signed_amount_cents,
      transaction.reason,
      transaction.created_at
    from public.households as household
    inner join public.ledger_transactions as transaction
      on transaction.household_id = household.id
      and transaction.status = 'active'
      and transaction.kind <> 'legacy_settlement'
      and household.ledger_started_on is not null
      and transaction.effective_on >= household.ledger_started_on
    where household.id = p_household_id
  ), ledger_monthly as (
    select
      to_char(effective_on, 'YYYY-MM') as month,
      coalesce(-sum(signed_amount_cents) filter (where kind = 'payout'), 0) as payouts_received_cents,
      coalesce(sum(signed_amount_cents) filter (where kind = 'adjustment'), 0) as adjustments_cents
    from active_ledger
    where effective_on between v_start_date and v_end_date
    group by to_char(effective_on, 'YYYY-MM')
  ), monthly_rows as (
    select
      cm.month,
      coalesce(sm.normal_minutes, 0) as normal_minutes,
      coalesce(sm.supervisor_minutes, 0) as supervisor_minutes,
      coalesce(sm.total_minutes, 0) as total_minutes,
      coalesce(sm.normal_gross_wage_cents, 0) as normal_gross_wage_cents,
      coalesce(sm.supervisor_gross_wage_cents, 0) as supervisor_gross_wage_cents,
      coalesce(sm.total_gross_wage_cents, 0) as total_gross_wage_cents,
      coalesce(sm.cash_tips_cents, 0) as cash_tips_cents,
      coalesce(sm.due_back_accrued_cents, 0) as due_back_accrued_cents,
      coalesce(sm.deductions_cents, 0) as deductions_cents,
      coalesce(lm.payouts_received_cents, 0) as payouts_received_cents,
      coalesce(lm.adjustments_cents, 0) as adjustments_cents
    from calendar_months as cm
    left join shift_monthly as sm on sm.month = cm.month
    left join ledger_monthly as lm on lm.month = cm.month
  ), annual_totals as (
    select
      coalesce(sum(normal_minutes), 0) as normal_minutes,
      coalesce(sum(supervisor_minutes), 0) as supervisor_minutes,
      coalesce(sum(total_minutes), 0) as total_minutes,
      coalesce(sum(normal_gross_wage_cents), 0) as normal_gross_wage_cents,
      coalesce(sum(supervisor_gross_wage_cents), 0) as supervisor_gross_wage_cents,
      coalesce(sum(total_gross_wage_cents), 0) as total_gross_wage_cents,
      coalesce(sum(cash_tips_cents), 0) as cash_tips_cents,
      coalesce(sum(due_back_accrued_cents), 0) as due_back_accrued_cents,
      coalesce(sum(deductions_cents), 0) as deductions_cents,
      coalesce(sum(payouts_received_cents), 0) as payouts_received_cents,
      coalesce(sum(adjustments_cents), 0) as adjustments_cents,
      (
        select coalesce(sum(al.signed_amount_cents), 0)
        from active_ledger as al
        where al.effective_on <= v_end_date
      ) as year_end_balance_cents
    from monthly_rows
  ), payout_event_rows as (
    select
      id,
      effective_on,
      kind,
      case when kind = 'payout' then -signed_amount_cents else signed_amount_cents end as amount_cents,
      reason as note,
      created_at
    from active_ledger
    where effective_on between v_start_date and v_end_date
      and kind in ('payout', 'adjustment')
  ), safe_values as (
    select normal_minutes as value from monthly_rows
    union all select supervisor_minutes from monthly_rows
    union all select total_minutes from monthly_rows
    union all select normal_gross_wage_cents from monthly_rows
    union all select supervisor_gross_wage_cents from monthly_rows
    union all select total_gross_wage_cents from monthly_rows
    union all select cash_tips_cents from monthly_rows
    union all select due_back_accrued_cents from monthly_rows
    union all select deductions_cents from monthly_rows
    union all select payouts_received_cents from monthly_rows
    union all select adjustments_cents from monthly_rows
    union all select normal_minutes from annual_totals
    union all select supervisor_minutes from annual_totals
    union all select total_minutes from annual_totals
    union all select normal_gross_wage_cents from annual_totals
    union all select supervisor_gross_wage_cents from annual_totals
    union all select total_gross_wage_cents from annual_totals
    union all select cash_tips_cents from annual_totals
    union all select due_back_accrued_cents from annual_totals
    union all select deductions_cents from annual_totals
    union all select payouts_received_cents from annual_totals
    union all select adjustments_cents from annual_totals
    union all select year_end_balance_cents from annual_totals
    union all select amount_cents from payout_event_rows
  ), preflight as (
    select count(public.require_analytics_safe_integer(value)) as checked_count
    from safe_values
  ), months_json as (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'month', month,
        'normalMinutes', normal_minutes::bigint,
        'supervisorMinutes', supervisor_minutes::bigint,
        'totalMinutes', total_minutes::bigint,
        'normalGrossWageCents', normal_gross_wage_cents::bigint,
        'supervisorGrossWageCents', supervisor_gross_wage_cents::bigint,
        'totalGrossWageCents', total_gross_wage_cents::bigint,
        'cashTipsCents', cash_tips_cents::bigint,
        'dueBackAccruedCents', due_back_accrued_cents::bigint,
        'deductionsCents', deductions_cents::bigint,
        'payoutsReceivedCents', payouts_received_cents::bigint,
        'adjustmentsCents', adjustments_cents::bigint
      ) order by month
    ), '[]'::jsonb) as value
    from monthly_rows
  ), payout_events_json as (
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'effectiveOn', effective_on,
        'kind', kind,
        'amountCents', amount_cents::bigint,
        'note', note
      ) order by effective_on, created_at, id
    ), '[]'::jsonb) as value
    from payout_event_rows
  )
  select jsonb_build_object(
    'year', p_year,
    'months', months_json.value,
    'annual', jsonb_build_object(
      'normalMinutes', annual_totals.normal_minutes::bigint,
      'supervisorMinutes', annual_totals.supervisor_minutes::bigint,
      'totalMinutes', annual_totals.total_minutes::bigint,
      'normalGrossWageCents', annual_totals.normal_gross_wage_cents::bigint,
      'supervisorGrossWageCents', annual_totals.supervisor_gross_wage_cents::bigint,
      'totalGrossWageCents', annual_totals.total_gross_wage_cents::bigint,
      'cashTipsCents', annual_totals.cash_tips_cents::bigint,
      'dueBackAccruedCents', annual_totals.due_back_accrued_cents::bigint,
      'deductionsCents', annual_totals.deductions_cents::bigint,
      'payoutsReceivedCents', annual_totals.payouts_received_cents::bigint,
      'adjustmentsCents', annual_totals.adjustments_cents::bigint,
      'yearEndBalanceCents', annual_totals.year_end_balance_cents::bigint
    ),
    'payoutEvents', payout_events_json.value,
    'firstActiveWorkDate', (
      select min(shift.work_date)
      from public.shifts as shift
      where shift.household_id = p_household_id
        and shift.status = 'active'
    ),
    'firstLedgerDate', (
      select min(al.effective_on)
      from active_ledger as al
    )
  )
  into v_report
  from months_json
  cross join annual_totals
  cross join payout_events_json
  cross join preflight
  where preflight.checked_count >= 0;

  return v_report;
end;
$$;

revoke all on function public.get_tax_year_summary(uuid, integer) from public, anon;
grant execute on function public.get_tax_year_summary(uuid, integer) to authenticated;
