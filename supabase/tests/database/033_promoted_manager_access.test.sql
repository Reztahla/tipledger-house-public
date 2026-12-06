begin;
select plan(47);

-- A staff member promoted to manager or org_owner keeps the household_members row
-- on their own staff ledger. This follows staff A (promoted to manager) and staff B
-- (promoted to org_owner) through staff, promoted, demoted and revoked, using the
-- operator scripts (inlined below, as run by the operator):
-- supabase/tests/config/pilot-scripts.test.ts fails when a block below drifts from
-- its script in anything but the lines marked EDIT.
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000003301', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'promoted-owner@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb),
  ('00000000-0000-0000-0000-000000003302', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'promoted-manager@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb),
  ('00000000-0000-0000-0000-000000003303', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'promoted-staff-a@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb),
  ('00000000-0000-0000-0000-000000003304', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'promoted-staff-b@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb),
  ('00000000-0000-0000-0000-000000003305', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'promoted-staff-c@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb);
-- operator script: provision-organization
do $$
declare
  v_organization_name text := 'Synthetic promoted organization';  -- EDIT
  v_owners jsonb := '[{"email": "promoted-owner@tipledger.test", "name": "Synthetic owner"}]';  -- EDIT
  v_managers jsonb := '[{"email": "promoted-manager@tipledger.test", "name": "Synthetic manager"}]';  -- EDIT
  v_staff jsonb := '[{"email": "promoted-staff-a@tipledger.test", "name": "Synthetic staff a", "normalRateCents": 1000, "supervisorRateCents": 1200, "ratesFrom": "2026-01-01"},{"email": "promoted-staff-b@tipledger.test", "name": "Synthetic staff b", "normalRateCents": 1000, "supervisorRateCents": 1200, "ratesFrom": "2026-01-01"},{"email": "promoted-staff-c@tipledger.test", "name": "Synthetic staff c", "normalRateCents": 1000, "supervisorRateCents": 1200, "ratesFrom": "2026-01-01"}]';  -- EDIT
  v_organization_id uuid;
  v_household_id uuid;
  v_person record;
begin
  if jsonb_typeof(v_owners) <> 'array' or jsonb_typeof(v_managers) <> 'array' or jsonb_typeof(v_staff) <> 'array' then
    raise exception 'Each list must be a JSON array. Nothing was changed.';
  end if;
  if jsonb_array_length(v_owners) = 0 then
    raise exception 'An organization needs at least one owner. Nothing was changed.';
  end if;

  create temporary table provision_people on commit drop as
  select
    listed.role,
    lower(trim(listed.person ->> 'email')) as email,
    trim(listed.person ->> 'name') as name,
    (listed.person ->> 'normalRateCents')::bigint as normal_rate_cents,
    (listed.person ->> 'supervisorRateCents')::bigint as supervisor_rate_cents,
    (listed.person ->> 'ratesFrom')::date as rates_from,
    users.id as user_id
  from (
    select 'org_owner' as role, person from jsonb_array_elements(v_owners) as person
    union all select 'manager', person from jsonb_array_elements(v_managers) as person
    union all select 'staff', person from jsonb_array_elements(v_staff) as person
  ) as listed
  left join auth.users as users on lower(users.email) = lower(trim(listed.person ->> 'email'));

  select person.* into v_person from provision_people as person
  where coalesce(person.email, '') = '' or coalesce(person.name, '') = '' order by person.email limit 1;
  if found then
    raise exception 'Every person needs an email and a name. Nothing was changed.';
  end if;
  select person.email into v_person from provision_people as person
  group by person.email having count(*) > 1 order by person.email limit 1;
  if found then
    raise exception '% is listed more than once. Nothing was changed.', v_person.email;
  end if;
  select person.* into v_person from provision_people as person where person.user_id is null order by person.email limit 1;
  if found then
    raise exception 'No account for %. Invite them first. Nothing was changed.', v_person.email;
  end if;
  select person.* into v_person from provision_people as person
  where exists (select 1 from public.organization_members as member where member.user_id = person.user_id)
    or exists (select 1 from public.household_members as member where member.user_id = person.user_id)
    or exists (select 1 from public.households as household where household.staff_user_id = person.user_id)
  order by person.email limit 1;
  if found then
    raise exception '% already belongs to an organization or has a ledger. Nothing was changed.', v_person.email;
  end if;
  select person.* into v_person from provision_people as person
  where person.role = 'staff'
    and (coalesce(person.normal_rate_cents, 0) <= 0 or coalesce(person.supervisor_rate_cents, 0) <= 0 or person.rates_from is null)
  order by person.email limit 1;
  if found then
    raise exception 'Set both hourly rates in cents and the first shift date for %. Nothing was changed.', v_person.email;
  end if;

  insert into public.organizations (name)
  values (trim(v_organization_name))
  returning id into v_organization_id;

  insert into public.organization_members (organization_id, user_id, role)
  select v_organization_id, person.user_id, person.role
  from provision_people as person;

  update public.profiles as profile
  set display_name = person.name
  from provision_people as person
  where profile.id = person.user_id;

  for v_person in select person.* from provision_people as person where person.role = 'staff' order by person.email loop
    -- organization_id and staff_user_id are what put the ledger in the Payday overview.
    insert into public.households (name, organization_id, staff_user_id)
    values (v_person.name, v_organization_id, v_person.user_id)
    returning id into v_household_id;

    insert into public.household_members (household_id, user_id, role)
    values (v_household_id, v_person.user_id, 'owner');

    -- initialize_wage_rates checks auth.uid(), so it runs as the staff member.
    perform set_config('request.jwt.claims', json_build_object('sub', v_person.user_id, 'role', 'authenticated')::text, true);
    perform public.initialize_wage_rates(jsonb_build_object(
      'householdId', v_household_id,
      'normalRateCentsPerHour', v_person.normal_rate_cents,
      'supervisorRateCentsPerHour', v_person.supervisor_rate_cents,
      'effectiveFrom', v_person.rates_from,
      'idempotencyKey', gen_random_uuid()
    ));
    perform set_config('request.jwt.claims', '', true);
  end loop;

  drop table provision_people;
end
$$;
select set_config('test.org', (select id::text from public.organizations where name = 'Synthetic promoted organization'), false);
select set_config('test.ledger_a', (select id::text from public.households where staff_user_id = '00000000-0000-0000-0000-000000003303'), false);
select set_config('test.ledger_b', (select id::text from public.households where staff_user_id = '00000000-0000-0000-0000-000000003304'), false);
select set_config('test.ledger_c', (select id::text from public.households where staff_user_id = '00000000-0000-0000-0000-000000003305'), false);
-- The provisioning result, read with the script's own verification queries.
select is(
  (select jsonb_agg(jsonb_build_array(member.role, users.email, household.id is not null and ledger_member.user_id is not null,
      (select count(*) from public.wage_rates as rate where rate.household_id = household.id)) order by users.email)
   from public.organization_members as member
   inner join auth.users as users on users.id = member.user_id
   left join public.households as household
     on household.organization_id = member.organization_id and household.staff_user_id = member.user_id
   left join public.household_members as ledger_member
     on ledger_member.household_id = household.id and ledger_member.user_id = member.user_id
   where member.organization_id = current_setting('test.org')::uuid),
  '[["manager", "promoted-manager@tipledger.test", false, 0],
    ["org_owner", "promoted-owner@tipledger.test", false, 0],
    ["staff", "promoted-staff-a@tipledger.test", true, 2],
    ["staff", "promoted-staff-b@tipledger.test", true, 2],
    ["staff", "promoted-staff-c@tipledger.test", true, 2]]'::jsonb,
  'provisioning assigns every role and links one ledger with two wage rates to each staff member'
);
select is(
  (select count(*) from public.households as household
   where household.organization_id = current_setting('test.org')::uuid
     and not exists (select 1 from public.organization_members as member
       where member.organization_id = household.organization_id and member.user_id = household.staff_user_id and member.role = 'staff')),
  0::bigint,
  'every provisioned ledger belongs to a staff member of the organization'
);
select is(
  (select array_agg(profile.display_name order by profile.display_name) from public.profiles as profile
   where profile.id in (select user_id from public.organization_members where organization_id = current_setting('test.org')::uuid)),
  array['Synthetic manager', 'Synthetic owner', 'Synthetic staff a', 'Synthetic staff b', 'Synthetic staff c'],
  'provisioning sets every display name'
);
select throws_ok(
  $run$
do $$
declare
  v_organization_name text := 'Synthetic promoted organization';  -- EDIT
  v_owners jsonb := '[{"email": "promoted-owner@tipledger.test", "name": "Synthetic owner"}]';  -- EDIT
  v_managers jsonb := '[{"email": "promoted-manager@tipledger.test", "name": "Synthetic manager"}]';  -- EDIT
  v_staff jsonb := '[{"email": "promoted-staff-a@tipledger.test", "name": "Synthetic staff a", "normalRateCents": 1000, "supervisorRateCents": 1200, "ratesFrom": "2026-01-01"},{"email": "promoted-staff-b@tipledger.test", "name": "Synthetic staff b", "normalRateCents": 1000, "supervisorRateCents": 1200, "ratesFrom": "2026-01-01"},{"email": "promoted-staff-c@tipledger.test", "name": "Synthetic staff c", "normalRateCents": 1000, "supervisorRateCents": 1200, "ratesFrom": "2026-01-01"}]';  -- EDIT
  v_organization_id uuid;
  v_household_id uuid;
  v_person record;
begin
  if jsonb_typeof(v_owners) <> 'array' or jsonb_typeof(v_managers) <> 'array' or jsonb_typeof(v_staff) <> 'array' then
    raise exception 'Each list must be a JSON array. Nothing was changed.';
  end if;
  if jsonb_array_length(v_owners) = 0 then
    raise exception 'An organization needs at least one owner. Nothing was changed.';
  end if;

  create temporary table provision_people on commit drop as
  select
    listed.role,
    lower(trim(listed.person ->> 'email')) as email,
    trim(listed.person ->> 'name') as name,
    (listed.person ->> 'normalRateCents')::bigint as normal_rate_cents,
    (listed.person ->> 'supervisorRateCents')::bigint as supervisor_rate_cents,
    (listed.person ->> 'ratesFrom')::date as rates_from,
    users.id as user_id
  from (
    select 'org_owner' as role, person from jsonb_array_elements(v_owners) as person
    union all select 'manager', person from jsonb_array_elements(v_managers) as person
    union all select 'staff', person from jsonb_array_elements(v_staff) as person
  ) as listed
  left join auth.users as users on lower(users.email) = lower(trim(listed.person ->> 'email'));

  select person.* into v_person from provision_people as person
  where coalesce(person.email, '') = '' or coalesce(person.name, '') = '' order by person.email limit 1;
  if found then
    raise exception 'Every person needs an email and a name. Nothing was changed.';
  end if;
  select person.email into v_person from provision_people as person
  group by person.email having count(*) > 1 order by person.email limit 1;
  if found then
    raise exception '% is listed more than once. Nothing was changed.', v_person.email;
  end if;
  select person.* into v_person from provision_people as person where person.user_id is null order by person.email limit 1;
  if found then
    raise exception 'No account for %. Invite them first. Nothing was changed.', v_person.email;
  end if;
  select person.* into v_person from provision_people as person
  where exists (select 1 from public.organization_members as member where member.user_id = person.user_id)
    or exists (select 1 from public.household_members as member where member.user_id = person.user_id)
    or exists (select 1 from public.households as household where household.staff_user_id = person.user_id)
  order by person.email limit 1;
  if found then
    raise exception '% already belongs to an organization or has a ledger. Nothing was changed.', v_person.email;
  end if;
  select person.* into v_person from provision_people as person
  where person.role = 'staff'
    and (coalesce(person.normal_rate_cents, 0) <= 0 or coalesce(person.supervisor_rate_cents, 0) <= 0 or person.rates_from is null)
  order by person.email limit 1;
  if found then
    raise exception 'Set both hourly rates in cents and the first shift date for %. Nothing was changed.', v_person.email;
  end if;

  insert into public.organizations (name)
  values (trim(v_organization_name))
  returning id into v_organization_id;

  insert into public.organization_members (organization_id, user_id, role)
  select v_organization_id, person.user_id, person.role
  from provision_people as person;

  update public.profiles as profile
  set display_name = person.name
  from provision_people as person
  where profile.id = person.user_id;

  for v_person in select person.* from provision_people as person where person.role = 'staff' order by person.email loop
    -- organization_id and staff_user_id are what put the ledger in the Payday overview.
    insert into public.households (name, organization_id, staff_user_id)
    values (v_person.name, v_organization_id, v_person.user_id)
    returning id into v_household_id;

    insert into public.household_members (household_id, user_id, role)
    values (v_household_id, v_person.user_id, 'owner');

    -- initialize_wage_rates checks auth.uid(), so it runs as the staff member.
    perform set_config('request.jwt.claims', json_build_object('sub', v_person.user_id, 'role', 'authenticated')::text, true);
    perform public.initialize_wage_rates(jsonb_build_object(
      'householdId', v_household_id,
      'normalRateCentsPerHour', v_person.normal_rate_cents,
      'supervisorRateCentsPerHour', v_person.supervisor_rate_cents,
      'effectiveFrom', v_person.rates_from,
      'idempotencyKey', gen_random_uuid()
    ));
    perform set_config('request.jwt.claims', '', true);
  end loop;

  drop table provision_people;
end
$$;
  $run$,
  'P0001', 'promoted-manager@tipledger.test already belongs to an organization or has a ledger. Nothing was changed.',
  'provisioning the same people twice changes nothing'
);
select is((select count(*) from public.organizations where name = 'Synthetic promoted organization'), 1::bigint, 'the refused run created no second organization');

-- Staff-only rows on each ledger that no RPC in this fixture produces.
insert into public.schedule_sources (household_id, vault_secret_id, url_hint, created_by)
select household.id, gen_random_uuid(), 'synthetic source', household.staff_user_id
from public.households as household where household.organization_id = current_setting('test.org')::uuid;
insert into public.planned_shifts (household_id, source_id, external_uid, starts_at, work_date, start_minute)
select source.household_id, source.id, 'synthetic-uid', now() + interval '1 day', public.edmonton_business_date(now() + interval '1 day'), 1020
from public.schedule_sources as source
where source.household_id in (select id from public.households where organization_id = current_setting('test.org')::uuid);
insert into public.ledger_allocation_rule_households (household_id, reason)
select household.id, 'synthetic adoption' from public.households as household where household.organization_id = current_setting('test.org')::uuid;
insert into public.audit_events (household_id, entity_type, entity_id, action, reason)
select household.id, 'ledger_allocations', household.id, 'reallocate', 'synthetic adoption reason'
from public.households as household where household.organization_id = current_setting('test.org')::uuid;

-- One probe of everything a signed-in person can reach on a ledger. Each value is
-- a row count, a result, or the SQLSTATE the attempt raised.
create schema test_promoted;
grant usage on schema test_promoted to authenticated;
create function test_promoted.attempt(p_sql text) returns text language plpgsql set search_path = '' as $fn$
declare v_value text;
begin
  execute p_sql into v_value;
  return v_value;
exception when others then
  return sqlstate;
end
$fn$;
create function test_promoted.probe(p_ledger uuid, p_work_date date) returns jsonb language plpgsql set search_path = '' as $fn$
declare
  v_today date := (now() at time zone 'America/Edmonton')::date;
  v_probe jsonb := jsonb_build_object('editor', public.is_household_editor(p_ledger));
begin
  -- Writes first, so the reads after them see what a successful write left behind.
  v_probe := v_probe || jsonb_build_object('save_shift', test_promoted.attempt(format($q$select 'ok' from public.save_shift(jsonb_build_object('householdId', %L, 'workDate', %L, 'expectedVersion', 0, 'idempotencyKey', gen_random_uuid(), 'segments', '[{"startMinute":1020,"endMinute":1080,"role":"normal"}]'::jsonb, 'dueBackCents', 1000, 'cashCents', 0, 'deductionCents', 0, 'deductionReason', null, 'note', 'synthetic shift'))$q$, p_ledger, p_work_date)));
  v_probe := v_probe || jsonb_build_object('record_transaction', test_promoted.attempt(format($q$select 'ok' from public.record_ledger_transaction(jsonb_build_object('householdId', %L, 'effectiveDate', %L, 'kind', 'adjustment', 'signedAmountCents', 100, 'reason', 'synthetic adjustment', 'idempotencyKey', gen_random_uuid()))$q$, p_ledger, p_work_date)));
  v_probe := v_probe || jsonb_build_object('create_wage_rate', test_promoted.attempt(format($q$select 'ok' from public.create_wage_rate(jsonb_build_object('householdId', %L, 'role', 'normal', 'rateCentsPerHour', 1100, 'effectiveFrom', %L, 'effectiveTo', null, 'idempotencyKey', gen_random_uuid()))$q$, p_ledger, (date '2999-01-01' + (p_work_date - date '2026-09-01'))::text)));
  v_probe := v_probe || jsonb_build_object('insert_shift', test_promoted.attempt(format($q$insert into public.shifts (household_id, work_date) values (%L, %L) returning 'ok'$q$, p_ledger, p_work_date)));
  v_probe := v_probe || jsonb_build_object('update_household', test_promoted.attempt(format($q$with changed as (update public.households set name = name where id = %L returning 1) select count(*) from changed$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('insert_idempotency', test_promoted.attempt(format($q$insert into public.request_idempotency (household_id, actor_id, operation, idempotency_key) values (%L, (select auth.uid()), 'synthetic', gen_random_uuid()) returning 'ok'$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('delete_planned', test_promoted.attempt(format($q$with gone as (delete from public.planned_shifts where household_id = %L returning 1) select count(*) from gone$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('delete_audit', test_promoted.attempt(format($q$with gone as (delete from public.audit_events where household_id = %L returning 1) select count(*) from gone$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('planned_rows', test_promoted.attempt(format($q$select jsonb_array_length(public.list_planned_shifts(%L, %L, %L))$q$, p_ledger, v_today, v_today + 30)));
  v_probe := v_probe || jsonb_build_object('planned_table', test_promoted.attempt(format($q$select count(*) from public.planned_shifts where household_id = %L$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('feed_connected', test_promoted.attempt(format($q$select public.get_schedule_feed_status(%L) ->> 'connected'$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('schedule_sources', test_promoted.attempt(format($q$select count(*) from public.schedule_sources where household_id = %L$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('rule_households', test_promoted.attempt(format($q$select count(*) from public.ledger_allocation_rule_households where household_id = %L$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('rule_adopted', test_promoted.attempt(format($q$select public.get_payout_allocations(%L) ->> 'ruleAdopted'$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('idempotency_rows', test_promoted.attempt(format($q$select count(*) > 0 from public.request_idempotency where household_id = %L$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('excluded_audit_rows', test_promoted.attempt(format($q$select count(*) from public.audit_events where household_id = %L and entity_type not in ('shift', 'ledger_transaction', 'wage_rate', 'ledger_payout_targets')$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('excluded_audit_rpc', test_promoted.attempt(format($q$select count(*) from jsonb_array_elements(public.list_audit_events(%L, array[]::text[], array[]::text[], 100) -> 'events') as event where event ->> 'entityType' not in ('shift', 'ledger_transaction', 'wage_rate', 'ledger_payout_targets')$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('excluded_audit_filter', test_promoted.attempt(format($q$select jsonb_array_length(public.list_audit_events(%L, array['ledger_allocations'], array[]::text[], 100) -> 'events')$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('manager_audit_rows', test_promoted.attempt(format($q$select count(*) > 0 from public.audit_events where household_id = %L and entity_type in ('shift', 'ledger_transaction', 'wage_rate', 'ledger_payout_targets')$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('shift_rows', test_promoted.attempt(format($q$select count(*) > 0 from public.shifts where household_id = %L$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('home_report', test_promoted.attempt(format($q$select 'ok' from public.get_home_report(%L, '2026-09-01', '2026-09-30', array['normal'])$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('payout_ledger', test_promoted.attempt(format($q$select 'ok' from public.get_payout_ledger(%L)$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('analytics_report', test_promoted.attempt(format($q$select 'ok' from public.get_analytics_report(%L, '2026-09-01', '2026-09-30', array['normal'])$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('calendar_shifts', test_promoted.attempt(format($q$select 'ok' from public.list_calendar_shifts(%L, '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'all', 'all')$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('tax_year_summary', test_promoted.attempt(format($q$select 'ok' from public.get_tax_year_summary(%L, 2026)$q$, p_ledger)));
  v_probe := v_probe || jsonb_build_object('managed_organizations', test_promoted.attempt($q$select count(*) from public.list_managed_organizations()$q$));
  v_probe := v_probe || jsonb_build_object('org_staff_ledgers', test_promoted.attempt(format($q$select count(*) from public.list_org_staff_ledgers(%L)$q$, current_setting('test.org'))));
  return v_probe;
end
$fn$;
-- Each staff member starts their ledger and logs one shift.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select lives_ok(
  format($$select public.record_ledger_transaction(jsonb_build_object('householdId', %1$L, 'effectiveDate', '2026-09-01', 'kind', 'opening', 'signedAmountCents', 0, 'reason', 'synthetic opening', 'idempotencyKey', gen_random_uuid()));
    select public.save_shift(jsonb_build_object('householdId', %1$L, 'workDate', '2026-09-01', 'expectedVersion', 0, 'idempotencyKey', gen_random_uuid(), 'segments', '[{"startMinute":1020,"endMinute":1080,"role":"normal"}]'::jsonb, 'dueBackCents', 1000, 'cashCents', 0, 'deductionCents', 0, 'deductionReason', null, 'note', 'synthetic shift'))$$, current_setting('test.ledger_a')),
  'staff A records an opening balance and a shift'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select lives_ok(
  format($$select public.record_ledger_transaction(jsonb_build_object('householdId', %1$L, 'effectiveDate', '2026-09-01', 'kind', 'opening', 'signedAmountCents', 0, 'reason', 'synthetic opening', 'idempotencyKey', gen_random_uuid()));
    select public.save_shift(jsonb_build_object('householdId', %1$L, 'workDate', '2026-09-01', 'expectedVersion', 0, 'idempotencyKey', gen_random_uuid(), 'segments', '[{"startMinute":1020,"endMinute":1080,"role":"normal"}]'::jsonb, 'dueBackCents', 1000, 'cashCents', 0, 'deductionCents', 0, 'deductionReason', null, 'note', 'synthetic shift'))$$, current_setting('test.ledger_b')),
  'staff B records an opening balance and a shift'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003305', true);
select lives_ok(
  format($$select public.record_ledger_transaction(jsonb_build_object('householdId', %1$L, 'effectiveDate', '2026-09-01', 'kind', 'opening', 'signedAmountCents', 0, 'reason', 'synthetic opening', 'idempotencyKey', gen_random_uuid()));
    select public.save_shift(jsonb_build_object('householdId', %1$L, 'workDate', '2026-09-01', 'expectedVersion', 0, 'idempotencyKey', gen_random_uuid(), 'segments', '[{"startMinute":1020,"endMinute":1080,"role":"normal"}]'::jsonb, 'dueBackCents', 1000, 'cashCents', 0, 'deductionCents', 0, 'deductionReason', null, 'note', 'synthetic shift'))$$, current_setting('test.ledger_c')),
  'staff C records an opening balance and a shift'
);

-- Before promotion: staff A and staff B read and write their own ledgers.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  test_promoted.probe(current_setting('test.ledger_a')::uuid, '2026-09-02'),
  '{"editor": true, "planned_rows": "1", "planned_table": "42501", "feed_connected": "true", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "true", "idempotency_rows": "true", "excluded_audit_rows": "1", "excluded_audit_rpc": "1",
    "excluded_audit_filter": "1", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "ok", "record_transaction": "ok", "create_wage_rate": "ok",
    "insert_shift": "42501", "update_household": "1", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff A, before promotion, reads staff-only data and writes their ledger'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select is(
  test_promoted.probe(current_setting('test.ledger_b')::uuid, '2026-09-02'),
  '{"editor": true, "planned_rows": "1", "planned_table": "42501", "feed_connected": "true", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "true", "idempotency_rows": "true", "excluded_audit_rows": "1", "excluded_audit_rpc": "1",
    "excluded_audit_filter": "1", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "ok", "record_transaction": "ok", "create_wage_rate": "ok",
    "insert_shift": "42501", "update_household": "1", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff B, before promotion, reads staff-only data and writes their ledger'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  test_promoted.probe(current_setting('test.ledger_b')::uuid, '2026-09-03'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "false", "shift_rows": "false",
    "home_report": "42501", "payout_ledger": "42501", "analytics_report": "42501", "calendar_shifts": "42501", "tax_year_summary": "42501",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff A reaches nothing on staff B ledger'
);

-- staff A is promoted to manager and keeps the household_members row.
reset role;
update public.organization_members set role = 'manager' where user_id = '00000000-0000-0000-0000-000000003303';
select is((select count(*) from public.household_members where user_id = '00000000-0000-0000-0000-000000003303' and household_id = current_setting('test.ledger_a')::uuid), 1::bigint, 'staff A promoted to manager keeps the ledger membership row');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  test_promoted.probe(current_setting('test.ledger_a')::uuid, '2026-09-04'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "0",
    "excluded_audit_filter": "0", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "1", "org_staff_ledgers": "3",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff A promoted to manager reads only manager reporting on their own ledger and writes nothing'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  (select jsonb_build_object('member', public.is_household_member(current_setting('test.ledger_a')::uuid), 'editor', public.is_household_editor(current_setting('test.ledger_a')::uuid), 'reader', public.can_read_household(current_setting('test.ledger_a')::uuid))),
  '{"member": true, "editor": false, "reader": true}'::jsonb,
  'staff A promoted to manager is a member and reader of their own ledger, not an editor'
);
select is(
  (select count(*) from public.audit_events where household_id in (select id from public.households) and entity_type not in ('shift', 'ledger_transaction', 'wage_rate', 'ledger_payout_targets')),
  0::bigint,
  'staff A promoted to manager reads no excluded audit category on any ledger'
);
select is(
  (select count(*) from public.request_idempotency),
  0::bigint,
  'staff A promoted to manager reads no idempotency record on any ledger'
);
select throws_ok(
  format($$select public.list_planned_shifts(%L, current_date, current_date + 30)$$, current_setting('test.ledger_a')),
  '42501', 'planned shifts are unavailable',
  'staff A promoted to manager cannot list their former planned shifts'
);
select throws_ok(
  format($$select public.get_schedule_feed_status(%L)$$, current_setting('test.ledger_a')),
  '42501', 'schedule feed is unavailable',
  'staff A promoted to manager cannot read their former schedule feed status'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  test_promoted.probe(current_setting('test.ledger_c')::uuid, '2026-09-05'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "1", "org_staff_ledgers": "3",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff A promoted to manager reads staff C ledger read-only, as any manager does'
);

-- staff A is demoted back to staff.
reset role;
update public.organization_members set role = 'staff' where user_id = '00000000-0000-0000-0000-000000003303';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  test_promoted.probe(current_setting('test.ledger_a')::uuid, '2026-09-06'),
  '{"editor": true, "planned_rows": "1", "planned_table": "42501", "feed_connected": "true", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "true", "idempotency_rows": "true", "excluded_audit_rows": "1", "excluded_audit_rpc": "1",
    "excluded_audit_filter": "1", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "ok", "record_transaction": "ok", "create_wage_rate": "ok",
    "insert_shift": "42501", "update_household": "1", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff A demoted to staff reads staff-only data and writes their ledger again'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  test_promoted.probe(current_setting('test.ledger_c')::uuid, '2026-09-07'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "false", "shift_rows": "false",
    "home_report": "42501", "payout_ledger": "42501", "analytics_report": "42501", "calendar_shifts": "42501", "tax_year_summary": "42501",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff A demoted to staff reaches nothing on staff C ledger'
);

-- staff A is promoted again, then removed with revoke-access.sql.
reset role;
update public.organization_members set role = 'manager' where user_id = '00000000-0000-0000-0000-000000003303';
-- operator script: revoke-access
do $$
declare
  v_email text := 'promoted-staff-a@tipledger.test';  -- EDIT
  v_user_id uuid;
  v_removed integer;
  v_removed_org integer;
begin
  select users.id into v_user_id
  from auth.users as users
  where lower(users.email) = lower(trim(v_email));
  if v_user_id is null then
    raise exception 'No account for %. Nothing was changed.', v_email;
  end if;
  if exists (
    select 1
    from public.household_members as member
    where member.user_id = v_user_id
      and (select count(*) from public.household_members as other where other.household_id = member.household_id) > 1
  ) then
    raise exception '% shares a ledger with someone else. This only removes single-person pilot ledgers. Nothing was changed.', v_email;
  end if;

  delete from public.household_members as member
  where member.user_id = v_user_id;
  get diagnostics v_removed = row_count;

  -- Without this a manager or owner keeps reading every staff ledger in the organization.
  delete from public.organization_members as member
  where member.user_id = v_user_id;
  get diagnostics v_removed_org = row_count;

  if v_removed = 0 and v_removed_org = 0 then
    raise exception '% had no ledger or organization access. Nothing was changed.', v_email;
  end if;
end
$$;
select is(
  (select jsonb_build_object(
    'ledger_memberships', (select count(*) from public.household_members where user_id = '00000000-0000-0000-0000-000000003303'),
    'organization_memberships', (select count(*) from public.organization_members where user_id = '00000000-0000-0000-0000-000000003303'),
    'ledger_kept', (select count(*) from public.households where id = current_setting('test.ledger_a')::uuid),
    'shifts_kept', (select count(*) > 0 from public.shifts where household_id = current_setting('test.ledger_a')::uuid))),
  '{"ledger_memberships": 0, "organization_memberships": 0, "ledger_kept": 1, "shifts_kept": true}'::jsonb,
  'revoking staff A removes both memberships and keeps the ledger and its data'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  test_promoted.probe(current_setting('test.ledger_a')::uuid, '2026-09-08'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "false", "shift_rows": "false",
    "home_report": "42501", "payout_ledger": "42501", "analytics_report": "42501", "calendar_shifts": "42501", "tax_year_summary": "42501",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff A, revoked, reaches nothing on their former ledger'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  test_promoted.probe(current_setting('test.ledger_c')::uuid, '2026-09-09'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "false", "shift_rows": "false",
    "home_report": "42501", "payout_ledger": "42501", "analytics_report": "42501", "calendar_shifts": "42501", "tax_year_summary": "42501",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff A, revoked, reaches nothing on staff C ledger'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003303', true);
select is(
  (select jsonb_build_object('households', (select count(*) from public.households), 'organizations', (select count(*) from public.organizations), 'organization_members', (select count(*) from public.organization_members))),
  '{"households": 0, "organizations": 0, "organization_members": 0}'::jsonb,
  'staff A, revoked, sees no ledger, organization or membership'
);

-- staff B is promoted to org_owner and keeps the household_members row.
reset role;
update public.organization_members set role = 'org_owner' where user_id = '00000000-0000-0000-0000-000000003304';
select is((select count(*) from public.household_members where user_id = '00000000-0000-0000-0000-000000003304' and household_id = current_setting('test.ledger_b')::uuid), 1::bigint, 'staff B promoted to org_owner keeps the ledger membership row');
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select is(
  test_promoted.probe(current_setting('test.ledger_b')::uuid, '2026-09-04'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "0",
    "excluded_audit_filter": "0", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "1", "org_staff_ledgers": "3",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff B promoted to org_owner reads only manager reporting on their own ledger and writes nothing'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select is(
  (select jsonb_build_object('member', public.is_household_member(current_setting('test.ledger_b')::uuid), 'editor', public.is_household_editor(current_setting('test.ledger_b')::uuid), 'reader', public.can_read_household(current_setting('test.ledger_b')::uuid))),
  '{"member": true, "editor": false, "reader": true}'::jsonb,
  'staff B promoted to org_owner is a member and reader of their own ledger, not an editor'
);
select is(
  (select count(*) from public.audit_events where household_id in (select id from public.households) and entity_type not in ('shift', 'ledger_transaction', 'wage_rate', 'ledger_payout_targets')),
  0::bigint,
  'staff B promoted to org_owner reads no excluded audit category on any ledger'
);
select is(
  (select count(*) from public.request_idempotency),
  0::bigint,
  'staff B promoted to org_owner reads no idempotency record on any ledger'
);
select throws_ok(
  format($$select public.list_planned_shifts(%L, current_date, current_date + 30)$$, current_setting('test.ledger_b')),
  '42501', 'planned shifts are unavailable',
  'staff B promoted to org_owner cannot list their former planned shifts'
);
select throws_ok(
  format($$select public.get_schedule_feed_status(%L)$$, current_setting('test.ledger_b')),
  '42501', 'schedule feed is unavailable',
  'staff B promoted to org_owner cannot read their former schedule feed status'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select is(
  test_promoted.probe(current_setting('test.ledger_c')::uuid, '2026-09-05'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "1", "org_staff_ledgers": "3",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff B promoted to org_owner reads staff C ledger read-only, as any org_owner does'
);

-- staff B is demoted back to staff.
reset role;
update public.organization_members set role = 'staff' where user_id = '00000000-0000-0000-0000-000000003304';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select is(
  test_promoted.probe(current_setting('test.ledger_b')::uuid, '2026-09-06'),
  '{"editor": true, "planned_rows": "1", "planned_table": "42501", "feed_connected": "true", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "true", "idempotency_rows": "true", "excluded_audit_rows": "1", "excluded_audit_rpc": "1",
    "excluded_audit_filter": "1", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "ok", "record_transaction": "ok", "create_wage_rate": "ok",
    "insert_shift": "42501", "update_household": "1", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff B demoted to staff reads staff-only data and writes their ledger again'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select is(
  test_promoted.probe(current_setting('test.ledger_c')::uuid, '2026-09-07'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "false", "shift_rows": "false",
    "home_report": "42501", "payout_ledger": "42501", "analytics_report": "42501", "calendar_shifts": "42501", "tax_year_summary": "42501",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff B demoted to staff reaches nothing on staff C ledger'
);

-- staff B is promoted again, then removed with revoke-access.sql.
reset role;
update public.organization_members set role = 'org_owner' where user_id = '00000000-0000-0000-0000-000000003304';
-- operator script: revoke-access
do $$
declare
  v_email text := 'promoted-staff-b@tipledger.test';  -- EDIT
  v_user_id uuid;
  v_removed integer;
  v_removed_org integer;
begin
  select users.id into v_user_id
  from auth.users as users
  where lower(users.email) = lower(trim(v_email));
  if v_user_id is null then
    raise exception 'No account for %. Nothing was changed.', v_email;
  end if;
  if exists (
    select 1
    from public.household_members as member
    where member.user_id = v_user_id
      and (select count(*) from public.household_members as other where other.household_id = member.household_id) > 1
  ) then
    raise exception '% shares a ledger with someone else. This only removes single-person pilot ledgers. Nothing was changed.', v_email;
  end if;

  delete from public.household_members as member
  where member.user_id = v_user_id;
  get diagnostics v_removed = row_count;

  -- Without this a manager or owner keeps reading every staff ledger in the organization.
  delete from public.organization_members as member
  where member.user_id = v_user_id;
  get diagnostics v_removed_org = row_count;

  if v_removed = 0 and v_removed_org = 0 then
    raise exception '% had no ledger or organization access. Nothing was changed.', v_email;
  end if;
end
$$;
select is(
  (select jsonb_build_object(
    'ledger_memberships', (select count(*) from public.household_members where user_id = '00000000-0000-0000-0000-000000003304'),
    'organization_memberships', (select count(*) from public.organization_members where user_id = '00000000-0000-0000-0000-000000003304'),
    'ledger_kept', (select count(*) from public.households where id = current_setting('test.ledger_b')::uuid),
    'shifts_kept', (select count(*) > 0 from public.shifts where household_id = current_setting('test.ledger_b')::uuid))),
  '{"ledger_memberships": 0, "organization_memberships": 0, "ledger_kept": 1, "shifts_kept": true}'::jsonb,
  'revoking staff B removes both memberships and keeps the ledger and its data'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select is(
  test_promoted.probe(current_setting('test.ledger_b')::uuid, '2026-09-08'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "false", "shift_rows": "false",
    "home_report": "42501", "payout_ledger": "42501", "analytics_report": "42501", "calendar_shifts": "42501", "tax_year_summary": "42501",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff B, revoked, reaches nothing on their former ledger'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select is(
  test_promoted.probe(current_setting('test.ledger_c')::uuid, '2026-09-09'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "false", "shift_rows": "false",
    "home_report": "42501", "payout_ledger": "42501", "analytics_report": "42501", "calendar_shifts": "42501", "tax_year_summary": "42501",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff B, revoked, reaches nothing on staff C ledger'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003304', true);
select is(
  (select jsonb_build_object('households', (select count(*) from public.households), 'organizations', (select count(*) from public.organizations), 'organization_members', (select count(*) from public.organization_members))),
  '{"households": 0, "organizations": 0, "organization_members": 0}'::jsonb,
  'staff B, revoked, sees no ledger, organization or membership'
);

-- The manager and owner who were provisioned as such are unaffected throughout.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003302', true);
select is(
  test_promoted.probe(current_setting('test.ledger_c')::uuid, '2026-09-10'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "1", "org_staff_ledgers": "3",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'the provisioned manager still reads staff C ledger read-only'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003301', true);
select is(
  test_promoted.probe(current_setting('test.ledger_a')::uuid, '2026-09-11'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "1", "org_staff_ledgers": "3",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'the provisioned owner still reads the revoked staff A ledger read-only'
);
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003305', true);
select is(
  test_promoted.probe(current_setting('test.ledger_c')::uuid, '2026-09-12'),
  '{"editor": true, "planned_rows": "1", "planned_table": "42501", "feed_connected": "true", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "true", "idempotency_rows": "true", "excluded_audit_rows": "1", "excluded_audit_rpc": "1",
    "excluded_audit_filter": "1", "manager_audit_rows": "true", "shift_rows": "true",
    "home_report": "ok", "payout_ledger": "ok", "analytics_report": "ok", "calendar_shifts": "ok", "tax_year_summary": "ok",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "ok", "record_transaction": "ok", "create_wage_rate": "ok",
    "insert_shift": "42501", "update_household": "1", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'staff C still reads staff-only data and writes their ledger'
);
reset role;
-- operator script: revoke-access
do $$
declare
  v_email text := 'promoted-manager@tipledger.test';  -- EDIT
  v_user_id uuid;
  v_removed integer;
  v_removed_org integer;
begin
  select users.id into v_user_id
  from auth.users as users
  where lower(users.email) = lower(trim(v_email));
  if v_user_id is null then
    raise exception 'No account for %. Nothing was changed.', v_email;
  end if;
  if exists (
    select 1
    from public.household_members as member
    where member.user_id = v_user_id
      and (select count(*) from public.household_members as other where other.household_id = member.household_id) > 1
  ) then
    raise exception '% shares a ledger with someone else. This only removes single-person pilot ledgers. Nothing was changed.', v_email;
  end if;

  delete from public.household_members as member
  where member.user_id = v_user_id;
  get diagnostics v_removed = row_count;

  -- Without this a manager or owner keeps reading every staff ledger in the organization.
  delete from public.organization_members as member
  where member.user_id = v_user_id;
  get diagnostics v_removed_org = row_count;

  if v_removed = 0 and v_removed_org = 0 then
    raise exception '% had no ledger or organization access. Nothing was changed.', v_email;
  end if;
end
$$;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003302', true);
select is(
  test_promoted.probe(current_setting('test.ledger_c')::uuid, '2026-09-13'),
  '{"editor": false, "planned_rows": "42501", "planned_table": "42501", "feed_connected": "42501", "schedule_sources": "42501",
    "rule_households": "42501", "rule_adopted": "42501", "idempotency_rows": "false", "excluded_audit_rows": "0", "excluded_audit_rpc": "42501",
    "excluded_audit_filter": "42501", "manager_audit_rows": "false", "shift_rows": "false",
    "home_report": "42501", "payout_ledger": "42501", "analytics_report": "42501", "calendar_shifts": "42501", "tax_year_summary": "42501",
    "managed_organizations": "0", "org_staff_ledgers": "42501",
    "save_shift": "42501", "record_transaction": "42501", "create_wage_rate": "42501",
    "insert_shift": "42501", "update_household": "0", "insert_idempotency": "42501", "delete_planned": "42501", "delete_audit": "42501"}'::jsonb,
  'the provisioned manager, revoked, reaches nothing'
);

-- Structure: nothing staff-only is left on is_household_member.
reset role;
select is(
  (select array_agg(tablename || ': ' || policyname order by tablename, policyname) from pg_policies
   where schemaname = 'public' and tablename in ('audit_events', 'request_idempotency', 'planned_shifts', 'schedule_sources', 'ledger_allocation_rule_households')
     and coalesce(qual, '') || coalesce(with_check, '') like '%is_household_member%'),
  null::text[],
  'no policy on a staff-only table authorizes on is_household_member'
);
select is(
  (select array_agg(p.proname order by p.proname) from pg_proc as p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('list_planned_shifts', 'get_schedule_feed_status', 'get_payout_allocations')
     and (p.prosrc not like '%is_household_editor(p_household_id)%' or p.prosrc like '%is_household_member%'
       or not p.prosecdef or p.proconfig is null or not ('search_path=""' = any(p.proconfig)))),
  null::name[],
  'staff-only read RPCs authorize on is_household_editor as SECURITY DEFINER with an empty search_path'
);
select is(
  (select array_agg(relation || ': ' || privilege order by relation, privilege) from (
    select relation, privilege from unnest(array['planned_shifts', 'schedule_sources', 'ledger_allocation_rule_households']) as relation
    cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) as privilege
    where has_table_privilege('authenticated', 'public.' || relation, privilege) or has_table_privilege('anon', 'public.' || relation, privilege)
    union all
    select 'request_idempotency', privilege from unnest(array['INSERT', 'UPDATE', 'DELETE']) as privilege
    where has_table_privilege('authenticated', 'public.request_idempotency', privilege) or has_table_privilege('anon', 'public.request_idempotency', privilege)
  ) as granted),
  null::text[],
  'browser roles hold no privilege on staff-only tables beyond SELECT on request_idempotency'
);
select is(
  (select array_agg(p.proname order by p.proname) from pg_proc as p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('list_planned_shifts', 'get_schedule_feed_status', 'get_payout_allocations', 'list_audit_events')
     and (has_function_privilege('anon', p.oid, 'execute') or not has_function_privilege('authenticated', p.oid, 'execute'))),
  null::name[],
  'the replaced RPCs are executable by authenticated only'
);

select * from finish();
rollback;
