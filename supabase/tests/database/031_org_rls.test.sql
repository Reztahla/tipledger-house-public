begin;
select plan(134);

-- Synthetic fixtures: organization A has staff A, staff B and manager A;
-- organization B has staff C and manager B. Each staff member owns one ledger.
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000003101', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'org-staff-a@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Staff A"}'::jsonb),
  ('00000000-0000-0000-0000-000000003102', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'org-staff-b@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Staff B"}'::jsonb),
  ('00000000-0000-0000-0000-000000003103', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'org-manager-a@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Manager A"}'::jsonb),
  ('00000000-0000-0000-0000-000000003104', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'org-manager-b@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Manager B"}'::jsonb),
  ('00000000-0000-0000-0000-000000003105', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'org-staff-c@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Staff C"}'::jsonb);
insert into public.organizations (id, name) values
  ('00000000-0000-0000-0000-000000003110', 'Synthetic organization A'),
  ('00000000-0000-0000-0000-000000003111', 'Synthetic organization B');
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003101', 'staff'),
  ('00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003102', 'staff'),
  ('00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003103', 'manager'),
  ('00000000-0000-0000-0000-000000003111', '00000000-0000-0000-0000-000000003105', 'staff'),
  ('00000000-0000-0000-0000-000000003111', '00000000-0000-0000-0000-000000003104', 'org_owner');
insert into public.households (id, name, organization_id, staff_user_id) values
  ('00000000-0000-0000-0000-000000003120', 'Staff A ledger', '00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003101'),
  ('00000000-0000-0000-0000-000000003121', 'Staff B ledger', '00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003102'),
  ('00000000-0000-0000-0000-000000003122', 'Staff C ledger', '00000000-0000-0000-0000-000000003111', '00000000-0000-0000-0000-000000003105');
insert into public.household_members (household_id, user_id, role) values
  ('00000000-0000-0000-0000-000000003120', '00000000-0000-0000-0000-000000003101', 'owner'),
  ('00000000-0000-0000-0000-000000003121', '00000000-0000-0000-0000-000000003102', 'owner'),
  ('00000000-0000-0000-0000-000000003122', '00000000-0000-0000-0000-000000003105', 'owner');
insert into public.wage_rates (household_id, role, rate_cents_per_hour, effective_from) values
  ('00000000-0000-0000-0000-000000003120', 'normal', 1000, '2026-01-01'),
  ('00000000-0000-0000-0000-000000003121', 'normal', 1000, '2026-01-01'),
  ('00000000-0000-0000-0000-000000003122', 'normal', 1000, '2026-01-01');
insert into public.source_documents (id, household_id, filename) values ('00000000-0000-0000-0000-000000003130', '00000000-0000-0000-0000-000000003120', 'synthetic.txt');
insert into public.source_entries (household_id, source_document_id, line_start, line_end, original_text, parse_status)
values ('00000000-0000-0000-0000-000000003120', '00000000-0000-0000-0000-000000003130', 1, 1, 'synthetic entry', 'pending');
insert into public.import_runs (household_id, report_sha256, status, applied_at) values ('00000000-0000-0000-0000-000000003120', 'synthetic-report', 'applied', now());
insert into public.schedule_sources (id, household_id, vault_secret_id, url_hint, created_by)
values ('00000000-0000-0000-0000-000000003131', '00000000-0000-0000-0000-000000003120', '00000000-0000-0000-0000-000000003132', 'synthetic source', '00000000-0000-0000-0000-000000003101');
insert into public.planned_shifts (household_id, source_id, external_uid, starts_at, work_date, start_minute)
values ('00000000-0000-0000-0000-000000003120', '00000000-0000-0000-0000-000000003131', 'synthetic-uid', '2026-11-10T23:00:00Z', '2026-11-10', 1020);
insert into public.ledger_allocation_rule_households (household_id, reason) values ('00000000-0000-0000-0000-000000003120', 'synthetic adoption');


-- Staff A writes their own ledger.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003101', true);

select lives_ok(
  $$select public.record_ledger_transaction('{"householdId":"00000000-0000-0000-0000-000000003120","effectiveDate":"2026-09-01","kind":"opening","signedAmountCents":0,"reason":"synthetic opening","idempotencyKey":"00000000-0000-0000-0000-000000003201"}'::jsonb);
    select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003120","workDate":"2026-09-02","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003202","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":1000,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb);
    select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003120","workDate":"2026-09-03","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003203","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":2000,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb);
    select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003120","workDate":"2026-09-04","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003204","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":1500,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb);
    select public.record_ledger_transaction('{"householdId":"00000000-0000-0000-0000-000000003120","effectiveDate":"2026-09-05","kind":"payout","signedAmountCents":-1000,"reason":"synthetic payout","idempotencyKey":"00000000-0000-0000-0000-000000003205"}'::jsonb)$$,
  'staff A records an opening balance, three shifts and a payout'
);

-- Rows no RPC in this fixture produces, so every manager-readable table holds one.
reset role;
insert into public.shift_deductions (household_id, shift_id, amount_cents, reason)
select '00000000-0000-0000-0000-000000003120', id, 0, 'synthetic deduction' from public.shifts where household_id = '00000000-0000-0000-0000-000000003120' and work_date = '2026-09-02';
insert into public.ledger_payout_targets (household_id, payout_transaction_id, shift_id)
select '00000000-0000-0000-0000-000000003120', (select id from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003120' and kind = 'payout'), id
from public.shifts where household_id = '00000000-0000-0000-0000-000000003120' and work_date = '2026-09-02';
insert into public.audit_events (household_id, entity_type, entity_id, action, reason)
values ('00000000-0000-0000-0000-000000003120', 'ledger_allocations', '00000000-0000-0000-0000-000000003120', 'reallocate', 'synthetic adoption reason');

-- Staff B writes their own ledger.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003102', true);

select lives_ok(
  $$select public.record_ledger_transaction('{"householdId":"00000000-0000-0000-0000-000000003121","effectiveDate":"2026-09-08","kind":"opening","signedAmountCents":0,"reason":"synthetic opening","idempotencyKey":"00000000-0000-0000-0000-000000003206"}'::jsonb);
    select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003121","workDate":"2026-09-10","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003207","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":700,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb)$$,
  'staff B records an opening balance and one shift'
);

-- Staff C, in organization B, writes their own ledger.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003105', true);

select lives_ok(
  $$select public.record_ledger_transaction('{"householdId":"00000000-0000-0000-0000-000000003122","effectiveDate":"2026-09-08","kind":"opening","signedAmountCents":0,"reason":"synthetic opening","idempotencyKey":"00000000-0000-0000-0000-000000003208"}'::jsonb);
    select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003122","workDate":"2026-09-11","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003209","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":900,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb)$$,
  'staff C records an opening balance and one shift'
);

-- Staff A against staff B: same organization, separate ledgers.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003101', true);

select set_config('test.shift_a', (select id::text from public.shifts where household_id = '00000000-0000-0000-0000-000000003120' and work_date = '2026-09-02'), true);
select set_config('test.payout_a', (select id::text from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003120' and kind = 'payout'), true);
select is(
  (select count(*) from public.households where true),
  1::bigint,
  'staff A sees only their own ledger'
);
select is(
  (select count(*) from public.shifts where household_id = '00000000-0000-0000-0000-000000003120'),
  3::bigint,
  'staff A reads their own shifts'
);
select is(
  (select array_agg(relation.table_name order by relation.table_name) from (
    select 'household_members' as table_name where exists (select 1 from public.household_members where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'wage_rates' where exists (select 1 from public.wage_rates where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'shifts' where exists (select 1 from public.shifts where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'work_segments' where exists (select 1 from public.work_segments where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'shift_tips' where exists (select 1 from public.shift_tips where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'shift_deductions' where exists (select 1 from public.shift_deductions where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'ledger_transactions' where exists (select 1 from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'ledger_allocations' where exists (select 1 from public.ledger_allocations where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'ledger_payout_targets' where exists (select 1 from public.ledger_payout_targets where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'audit_events' where exists (select 1 from public.audit_events where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'source_documents' where exists (select 1 from public.source_documents where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'source_entries' where exists (select 1 from public.source_entries where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'import_runs' where exists (select 1 from public.import_runs where household_id = '00000000-0000-0000-0000-000000003121')
  ) as relation),
  null::text[],
  'staff A reads no row of staff B in any ledger table'
);
select is(
  (select reason from public.audit_events where household_id = '00000000-0000-0000-0000-000000003120' and entity_type = 'ledger_allocations'),
  'synthetic adoption reason',
  'staff A still reads their own allocation-rule adoption audit event'
);
select is(
  (select count(*) from public.organizations where true),
  1::bigint,
  'staff A sees their organization'
);
select is(
  (select count(*) from public.organization_members where true),
  1::bigint,
  'staff A sees only their own organization membership'
);
select is(
  (select count(*) from public.profiles where true),
  1::bigint,
  'staff A sees only their own profile'
);
select is(
  (select public.is_org_manager('00000000-0000-0000-0000-000000003110') or public.can_read_household('00000000-0000-0000-0000-000000003121')),
  false,
  'staff A is not an organization manager and cannot read staff B'
);
select is(
  (select count(*) from public.list_managed_organizations()),
  0::bigint,
  'staff A manages no organization'
);
select throws_ok(
  $$select * from public.list_org_staff_ledgers('00000000-0000-0000-0000-000000003110')$$,
  '42501', 'organization staff ledgers are unavailable',
  'staff A cannot list the organization staff ledgers'
);
select throws_ok(
  $$select public.get_home_report('00000000-0000-0000-0000-000000003121', '2026-09-01', '2026-09-30', array['normal'])$$,
  '42501', null,
  'staff A cannot call get_home_report on staff B'
);
select throws_ok(
  $$select public.get_payout_ledger('00000000-0000-0000-0000-000000003121')$$,
  '42501', null,
  'staff A cannot call get_payout_ledger on staff B'
);
select throws_ok(
  $$select public.get_analytics_report('00000000-0000-0000-0000-000000003121', '2026-09-01', '2026-09-30', array['normal'])$$,
  '42501', null,
  'staff A cannot call get_analytics_report on staff B'
);
select throws_ok(
  $$select public.list_calendar_shifts('00000000-0000-0000-0000-000000003121', '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'all', 'all')$$,
  '42501', null,
  'staff A cannot call list_calendar_shifts on staff B'
);
select throws_ok(
  $$select public.list_calendar_shifts_page('00000000-0000-0000-0000-000000003121', '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'all', 'all')$$,
  '42501', null,
  'staff A cannot call list_calendar_shifts_page on staff B'
);
select throws_ok(
  $$select public.get_tax_year_summary('00000000-0000-0000-0000-000000003121', 2026)$$,
  '42501', null,
  'staff A cannot call get_tax_year_summary on staff B'
);
select throws_ok(
  $$select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003121","workDate":"2026-09-20","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003210","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":100,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb)$$,
  '42501', 'household editor permission is required',
  'staff A cannot save a shift on staff B'
);
select throws_ok(
  $$select public.record_ledger_transaction('{"householdId":"00000000-0000-0000-0000-000000003121","effectiveDate":"2026-09-21","kind":"payout","signedAmountCents":-1,"reason":"synthetic payout","idempotencyKey":"00000000-0000-0000-0000-000000003211"}'::jsonb)$$,
  '42501', 'ledger commands require editor membership in the target household',
  'staff A cannot record a transaction on staff B'
);
select lives_ok(
  $$select public.list_planned_shifts('00000000-0000-0000-0000-000000003120', '2026-11-01', '2026-11-30')$$,
  'staff A still lists their own planned shifts'
);
select lives_ok(
  $$select public.get_home_report('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['normal'])$$,
  'staff A still reads their own home report'
);

-- Manager A reads every staff ledger in organization A.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003103', true);

select is(
  (select array_agg(name order by name) from public.households),
  array['Staff A ledger', 'Staff B ledger'],
  'manager A sees exactly the organization A ledgers'
);
select is(
  (select array_agg(relation.table_name order by relation.table_name) from (
    select 'household_members' as table_name where exists (select 1 from public.household_members where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'wage_rates' where exists (select 1 from public.wage_rates where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'shifts' where exists (select 1 from public.shifts where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'work_segments' where exists (select 1 from public.work_segments where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'shift_tips' where exists (select 1 from public.shift_tips where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'shift_deductions' where exists (select 1 from public.shift_deductions where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'ledger_transactions' where exists (select 1 from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'ledger_allocations' where exists (select 1 from public.ledger_allocations where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'ledger_payout_targets' where exists (select 1 from public.ledger_payout_targets where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'audit_events' where exists (select 1 from public.audit_events where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'source_documents' where exists (select 1 from public.source_documents where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'source_entries' where exists (select 1 from public.source_entries where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'import_runs' where exists (select 1 from public.import_runs where household_id = '00000000-0000-0000-0000-000000003120')
  ) as relation),
  array['audit_events', 'household_members', 'import_runs', 'ledger_allocations', 'ledger_payout_targets', 'ledger_transactions', 'shift_deductions', 'shift_tips', 'shifts', 'source_documents', 'source_entries', 'wage_rates', 'work_segments'],
  'manager A reads staff A in every ledger table that holds rows'
);
select is(
  (select array_agg(relation.table_name order by relation.table_name) from (
    select 'household_members' as table_name where exists (select 1 from public.household_members where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'wage_rates' where exists (select 1 from public.wage_rates where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'shifts' where exists (select 1 from public.shifts where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'work_segments' where exists (select 1 from public.work_segments where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'shift_tips' where exists (select 1 from public.shift_tips where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'shift_deductions' where exists (select 1 from public.shift_deductions where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'ledger_transactions' where exists (select 1 from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'ledger_allocations' where exists (select 1 from public.ledger_allocations where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'ledger_payout_targets' where exists (select 1 from public.ledger_payout_targets where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'audit_events' where exists (select 1 from public.audit_events where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'source_documents' where exists (select 1 from public.source_documents where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'source_entries' where exists (select 1 from public.source_entries where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'import_runs' where exists (select 1 from public.import_runs where household_id = '00000000-0000-0000-0000-000000003121')
  ) as relation),
  array['audit_events', 'household_members', 'ledger_transactions', 'shift_tips', 'shifts', 'wage_rates', 'work_segments'],
  'manager A reads staff B in every ledger table that holds rows'
);
select is(
  (select count(*) from public.shifts where true),
  4::bigint,
  'manager A reads the four organization A shifts'
);
select is(
  (select count(*) from public.ledger_allocations where household_id = '00000000-0000-0000-0000-000000003120'),
  1::bigint,
  'manager A reads staff A payout allocations'
);
select is(
  (select count(*) from public.audit_events where household_id = '00000000-0000-0000-0000-000000003120' and entity_type = 'ledger_allocations'),
  0::bigint,
  'manager A cannot read the allocation-rule adoption audit event'
);
select is(
  (select array_agg(distinct entity_type order by entity_type) from public.audit_events where household_id = '00000000-0000-0000-0000-000000003120'),
  array['ledger_transaction', 'shift'],
  'manager A reads the shift and ledger transaction audit events'
);
select ok(
  exists (select 1 from public.audit_events as event inner join public.ledger_transactions as transaction on transaction.id = event.entity_id where transaction.kind = 'payout' and event.household_id = '00000000-0000-0000-0000-000000003120'),
  'manager A reads the staff A payout audit event'
);
select is(
  (select count(*) from public.organizations where true),
  1::bigint,
  'manager A sees organization A only'
);
select is(
  (select count(*) from public.organization_members where true),
  3::bigint,
  'manager A sees the three organization A memberships'
);
select is(
  (select array_agg(display_name order by display_name) from public.profiles),
  array['Manager A', 'Staff A', 'Staff B'],
  'manager A reads the profiles of organization A members only'
);
select lives_ok(
  $$select public.get_home_report('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['normal'])$$,
  'manager A calls get_home_report on staff A'
);
select lives_ok(
  $$select public.get_payout_ledger('00000000-0000-0000-0000-000000003120')$$,
  'manager A calls get_payout_ledger on staff A'
);
select lives_ok(
  $$select public.get_analytics_report('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['normal'])$$,
  'manager A calls get_analytics_report on staff A'
);
select lives_ok(
  $$select public.list_calendar_shifts('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'all', 'all')$$,
  'manager A calls list_calendar_shifts on staff A'
);
select lives_ok(
  $$select public.list_calendar_shifts_page('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'all', 'all')$$,
  'manager A calls list_calendar_shifts_page on staff A'
);
select lives_ok(
  $$select public.get_tax_year_summary('00000000-0000-0000-0000-000000003120', 2026)$$,
  'manager A calls get_tax_year_summary on staff A'
);
select lives_ok(
  $$select public.get_home_report('00000000-0000-0000-0000-000000003121', '2026-09-01', '2026-09-30', array['normal'])$$,
  'manager A calls get_home_report on staff B'
);
select lives_ok(
  $$select public.get_payout_ledger('00000000-0000-0000-0000-000000003121')$$,
  'manager A calls get_payout_ledger on staff B'
);
select lives_ok(
  $$select public.get_analytics_report('00000000-0000-0000-0000-000000003121', '2026-09-01', '2026-09-30', array['normal'])$$,
  'manager A calls get_analytics_report on staff B'
);
select lives_ok(
  $$select public.list_calendar_shifts('00000000-0000-0000-0000-000000003121', '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'all', 'all')$$,
  'manager A calls list_calendar_shifts on staff B'
);
select lives_ok(
  $$select public.list_calendar_shifts_page('00000000-0000-0000-0000-000000003121', '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'all', 'all')$$,
  'manager A calls list_calendar_shifts_page on staff B'
);
select lives_ok(
  $$select public.get_tax_year_summary('00000000-0000-0000-0000-000000003121', 2026)$$,
  'manager A calls get_tax_year_summary on staff B'
);
select is(
  (select (public.get_payout_ledger('00000000-0000-0000-0000-000000003120') ->> 'balanceCents')::bigint),
  3500::bigint,
  'manager A reads the staff A balance staff A sees'
);
select is(
  (select jsonb_array_length(public.list_calendar_shifts('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'outstanding', 'all'))),
  2,
  'manager A reads the two unpaid staff A shifts'
);
select is(
  (select jsonb_agg(to_jsonb(organization)) from public.list_managed_organizations() as organization),
  '[{"id": "00000000-0000-0000-0000-000000003110", "name": "Synthetic organization A", "currency": "CAD", "timezone": "America/Edmonton", "role": "manager"}]'::jsonb,
  'manager A lists organization A with their role'
);
select is(
  (select jsonb_agg(to_jsonb(ledger)) from public.list_org_staff_ledgers('00000000-0000-0000-0000-000000003110') as ledger),
  '[
    {"household_id": "00000000-0000-0000-0000-000000003120", "household_name": "Staff A ledger", "staff_user_id": "00000000-0000-0000-0000-000000003101", "staff_display_name": "Staff A", "outstanding_balance_cents": 3500, "unpaid_shift_count": 2, "oldest_unpaid_work_date": "2026-09-03", "last_payout_on": "2026-09-05", "last_shift_work_date": "2026-09-04"},
    {"household_id": "00000000-0000-0000-0000-000000003121", "household_name": "Staff B ledger", "staff_user_id": "00000000-0000-0000-0000-000000003102", "staff_display_name": "Staff B", "outstanding_balance_cents": 700, "unpaid_shift_count": 1, "oldest_unpaid_work_date": "2026-09-10", "last_payout_on": null, "last_shift_work_date": "2026-09-10"}
  ]'::jsonb,
  'manager A lists each staff ledger with its balance, unpaid shifts and dates'
);

-- Manager A writes nothing.
select throws_ok(
  $$insert into public.organizations (name) values ('Forged organization')$$,
  '42501', 'permission denied for table organizations',
  'manager A cannot insert an organization'
);
select throws_ok(
  $$update public.organizations set name = 'Renamed' where id = '00000000-0000-0000-0000-000000003110'$$,
  '42501', 'permission denied for table organizations',
  'manager A cannot update an organization'
);
select throws_ok(
  $$delete from public.organizations where id = '00000000-0000-0000-0000-000000003110'$$,
  '42501', 'permission denied for table organizations',
  'manager A cannot delete an organization'
);
select throws_ok(
  $$insert into public.organization_members (organization_id, user_id, role) values ('00000000-0000-0000-0000-000000003111', '00000000-0000-0000-0000-000000003103', 'org_owner')$$,
  '42501', 'permission denied for table organization_members',
  'manager A cannot join another organization'
);
select throws_ok(
  $$update public.organization_members set role = 'org_owner' where user_id = '00000000-0000-0000-0000-000000003103'$$,
  '42501', 'permission denied for table organization_members',
  'manager A cannot promote themselves'
);
select throws_ok(
  $$delete from public.organization_members where user_id = '00000000-0000-0000-0000-000000003101'$$,
  '42501', 'permission denied for table organization_members',
  'manager A cannot remove a member'
);
select throws_ok(
  $$update public.households set organization_id = null, staff_user_id = null where id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table households',
  'manager A cannot detach a staff ledger'
);
select throws_ok(
  $$insert into public.households (name, organization_id, staff_user_id) values ('Forged ledger', '00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003103')$$,
  '42501', null,
  'manager A cannot insert a ledger'
);
select throws_ok(
  $$update public.household_members set role = 'viewer' where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table household_members',
  'manager A cannot update staff A household members'
);
select throws_ok(
  $$update public.wage_rates set rate_cents_per_hour = 1 where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table wage_rates',
  'manager A cannot update staff A wage rates'
);
select throws_ok(
  $$update public.shifts set note = 'forged' where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table shifts',
  'manager A cannot update staff A shifts'
);
select throws_ok(
  $$update public.work_segments set rate_cents_per_hour = 1 where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table work_segments',
  'manager A cannot update staff A work segments'
);
select throws_ok(
  $$update public.shift_tips set due_back_cents = 1 where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table shift_tips',
  'manager A cannot update staff A shift tips'
);
select throws_ok(
  $$update public.shift_deductions set amount_cents = 1 where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table shift_deductions',
  'manager A cannot update staff A shift deductions'
);
select throws_ok(
  $$update public.ledger_transactions set signed_amount_cents = 1 where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table ledger_transactions',
  'manager A cannot update staff A ledger transactions'
);
select throws_ok(
  $$update public.ledger_allocations set amount_cents = 1 where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table ledger_allocations',
  'manager A cannot update staff A ledger allocations'
);
select throws_ok(
  $$update public.ledger_payout_targets set household_id = household_id where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table ledger_payout_targets',
  'manager A cannot update staff A ledger payout targets'
);
select throws_ok(
  $$update public.source_documents set filename = 'forged.txt' where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table source_documents',
  'manager A cannot update staff A source documents'
);
select throws_ok(
  $$delete from public.shifts where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table shifts',
  'manager A cannot delete staff A shifts'
);
select throws_ok(
  $$delete from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table ledger_transactions',
  'manager A cannot delete staff A ledger transactions'
);
select throws_ok(
  $$insert into public.audit_events (household_id, entity_type, entity_id, action) values ('00000000-0000-0000-0000-000000003120', 'shift', '00000000-0000-0000-0000-000000003140', 'forged')$$,
  '42501', 'permission denied for table audit_events',
  'manager A cannot insert staff A audit events'
);
select throws_ok(
  $$update public.audit_events set action = 'forged' where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table audit_events',
  'manager A cannot update staff A audit events'
);
select throws_ok(
  $$delete from public.audit_events where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table audit_events',
  'manager A cannot delete staff A audit events'
);
select throws_ok(
  $$insert into public.source_entries (household_id, source_document_id, line_start, line_end, original_text, parse_status) values ('00000000-0000-0000-0000-000000003120', '00000000-0000-0000-0000-000000003130', 2, 2, 'forged', 'pending')$$,
  '42501', 'permission denied for table source_entries',
  'manager A cannot insert staff A source entries'
);
select throws_ok(
  $$update public.source_entries set parse_status = 'applied' where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table source_entries',
  'manager A cannot update staff A source entries'
);
select throws_ok(
  $$delete from public.source_entries where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table source_entries',
  'manager A cannot delete staff A source entries'
);
select throws_ok(
  $$insert into public.import_runs (household_id, report_sha256, status) values ('00000000-0000-0000-0000-000000003120', 'forged-report', 'failed')$$,
  '42501', 'permission denied for table import_runs',
  'manager A cannot insert staff A import runs'
);
select throws_ok(
  $$update public.import_runs set status = 'failed' where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table import_runs',
  'manager A cannot update staff A import runs'
);
select throws_ok(
  $$delete from public.import_runs where household_id = '00000000-0000-0000-0000-000000003120'$$,
  '42501', 'permission denied for table import_runs',
  'manager A cannot delete staff A import runs'
);
select throws_ok(
  $$select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003120","workDate":"2026-09-20","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003212","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":100,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb)$$,
  '42501', 'household editor permission is required',
  'manager A cannot call save_shift on staff A'
);
select throws_ok(
  $$select public.record_ledger_transaction('{"householdId":"00000000-0000-0000-0000-000000003120","effectiveDate":"2026-09-21","kind":"payout","signedAmountCents":-1,"reason":"synthetic payout","idempotencyKey":"00000000-0000-0000-0000-000000003213"}'::jsonb)$$,
  '42501', 'ledger commands require editor membership in the target household',
  'manager A cannot call record_ledger_transaction on staff A'
);
select throws_ok(
  $$select public.void_ledger_transaction(jsonb_build_object('householdId', '00000000-0000-0000-0000-000000003120', 'transactionId', (current_setting('test.payout_a')::uuid), 'expectedVersion', 1, 'reason', 'synthetic void', 'idempotencyKey', '00000000-0000-0000-0000-000000003214'))$$,
  '42501', 'ledger commands require editor membership in the target household',
  'manager A cannot call void_ledger_transaction on staff A'
);
select throws_ok(
  $$select public.soft_delete_shift((current_setting('test.shift_a')::uuid), 1, 'synthetic delete', '00000000-0000-0000-0000-000000003215')$$,
  '42501', 'household editor permission is required',
  'manager A cannot call soft_delete_shift on staff A'
);
select throws_ok(
  $$select public.restore_shift((current_setting('test.shift_a')::uuid), 1, 'synthetic restore', '00000000-0000-0000-0000-000000003216')$$,
  '42501', 'household editor permission is required',
  'manager A cannot call restore_shift on staff A'
);
select throws_ok(
  $$select public.set_payout_targets((current_setting('test.payout_a')::uuid), '{"fromDate": "2026-09-02", "toDate": "2026-09-02"}'::jsonb, 'synthetic target')$$,
  '42501', 'permission denied for function set_payout_targets',
  'manager A cannot call set_payout_targets on staff A'
);
select throws_ok(
  $$select public.create_wage_rate('{"householdId":"00000000-0000-0000-0000-000000003120","role":"normal","rateCentsPerHour":1100,"effectiveFrom":"2999-01-01","effectiveTo":null,"idempotencyKey":"00000000-0000-0000-0000-000000003217"}'::jsonb)$$,
  '42501', 'wage-rate changes require editor membership in the target household',
  'manager A cannot call create_wage_rate on staff A'
);

-- What a manager never sees: schedule feeds, planned shifts, allocation-rule
-- adoption and idempotency records.
select throws_ok(
  $$select count(*) from public.schedule_sources$$,
  '42501', 'permission denied for table schedule_sources',
  'manager A cannot select schedule sources'
);
select throws_ok(
  $$select count(*) from public.planned_shifts$$,
  '42501', 'permission denied for table planned_shifts',
  'manager A cannot select planned shifts'
);
select throws_ok(
  $$select count(*) from public.ledger_allocation_rule_households$$,
  '42501', 'permission denied for table ledger_allocation_rule_households',
  'manager A cannot select ledger allocation rule households'
);
select is(
  (select count(*) from public.request_idempotency where true),
  0::bigint,
  'manager A sees no idempotency record'
);
select throws_ok(
  $$select public.list_planned_shifts('00000000-0000-0000-0000-000000003120', '2026-11-01', '2026-11-30')$$,
  '42501', 'planned shifts are unavailable',
  'manager A cannot list staff A planned shifts'
);
select throws_ok(
  $$select public.get_schedule_feed_status('00000000-0000-0000-0000-000000003120')$$,
  '42501', null,
  'manager A cannot read staff A schedule feed status'
);
select is(
  (select public.can_read_household('00000000-0000-0000-0000-000000003122')),
  false,
  'manager A cannot read an organization B ledger'
);

-- Manager B owns organization B and sees nothing of organization A.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003104', true);

select is(
  (select array_agg(name order by name) from public.households),
  array['Staff C ledger'],
  'manager B sees only the organization B ledger'
);
select is(
  (select array_agg(relation.table_name order by relation.table_name) from (
    select 'household_members' as table_name where exists (select 1 from public.household_members where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'wage_rates' where exists (select 1 from public.wage_rates where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'shifts' where exists (select 1 from public.shifts where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'work_segments' where exists (select 1 from public.work_segments where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'shift_tips' where exists (select 1 from public.shift_tips where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'shift_deductions' where exists (select 1 from public.shift_deductions where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'ledger_transactions' where exists (select 1 from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'ledger_allocations' where exists (select 1 from public.ledger_allocations where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'ledger_payout_targets' where exists (select 1 from public.ledger_payout_targets where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'audit_events' where exists (select 1 from public.audit_events where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'source_documents' where exists (select 1 from public.source_documents where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'source_entries' where exists (select 1 from public.source_entries where household_id = '00000000-0000-0000-0000-000000003120')
    union all select 'import_runs' where exists (select 1 from public.import_runs where household_id = '00000000-0000-0000-0000-000000003120')
  ) as relation),
  null::text[],
  'manager B reads no staff A row in any ledger table'
);
select is(
  (select array_agg(relation.table_name order by relation.table_name) from (
    select 'household_members' as table_name where exists (select 1 from public.household_members where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'wage_rates' where exists (select 1 from public.wage_rates where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'shifts' where exists (select 1 from public.shifts where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'work_segments' where exists (select 1 from public.work_segments where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'shift_tips' where exists (select 1 from public.shift_tips where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'shift_deductions' where exists (select 1 from public.shift_deductions where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'ledger_transactions' where exists (select 1 from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'ledger_allocations' where exists (select 1 from public.ledger_allocations where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'ledger_payout_targets' where exists (select 1 from public.ledger_payout_targets where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'audit_events' where exists (select 1 from public.audit_events where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'source_documents' where exists (select 1 from public.source_documents where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'source_entries' where exists (select 1 from public.source_entries where household_id = '00000000-0000-0000-0000-000000003121')
    union all select 'import_runs' where exists (select 1 from public.import_runs where household_id = '00000000-0000-0000-0000-000000003121')
  ) as relation),
  null::text[],
  'manager B reads no staff B row in any ledger table'
);
select is(
  (select count(*) from public.shifts where true),
  1::bigint,
  'manager B reads the organization B shift'
);
select is(
  (select count(*) from public.organizations where id = '00000000-0000-0000-0000-000000003110'),
  0::bigint,
  'manager B does not see organization A'
);
select is(
  (select count(*) from public.organization_members where organization_id = '00000000-0000-0000-0000-000000003110'),
  0::bigint,
  'manager B sees no organization A membership'
);
select is(
  (select array_agg(display_name order by display_name) from public.profiles),
  array['Manager B', 'Staff C'],
  'manager B reads the profiles of organization B members only'
);
select is(
  (select array_agg(role) from public.list_managed_organizations()),
  array['org_owner'],
  'manager B lists organization B as its owner'
);
select is(
  (select jsonb_agg(jsonb_build_array(household_id, outstanding_balance_cents, unpaid_shift_count)) from public.list_org_staff_ledgers('00000000-0000-0000-0000-000000003111')),
  '[["00000000-0000-0000-0000-000000003122", 900, 1]]'::jsonb,
  'manager B lists the organization B staff ledger'
);
select throws_ok(
  $$select * from public.list_org_staff_ledgers('00000000-0000-0000-0000-000000003110')$$,
  '42501', 'organization staff ledgers are unavailable',
  'manager B cannot list organization A staff ledgers'
);
select throws_ok(
  $$select public.get_home_report('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['normal'])$$,
  '42501', null,
  'manager B cannot call get_home_report on staff A'
);
select throws_ok(
  $$select public.get_payout_ledger('00000000-0000-0000-0000-000000003120')$$,
  '42501', null,
  'manager B cannot call get_payout_ledger on staff A'
);
select throws_ok(
  $$select public.get_analytics_report('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['normal'])$$,
  '42501', null,
  'manager B cannot call get_analytics_report on staff A'
);
select throws_ok(
  $$select public.list_calendar_shifts('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'all', 'all')$$,
  '42501', null,
  'manager B cannot call list_calendar_shifts on staff A'
);
select throws_ok(
  $$select public.list_calendar_shifts_page('00000000-0000-0000-0000-000000003120', '2026-09-01', '2026-09-30', array['active'], array[]::text[], 'all', 'all')$$,
  '42501', null,
  'manager B cannot call list_calendar_shifts_page on staff A'
);
select throws_ok(
  $$select public.get_tax_year_summary('00000000-0000-0000-0000-000000003120', 2026)$$,
  '42501', null,
  'manager B cannot call get_tax_year_summary on staff A'
);
select throws_ok(
  $$select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003120","workDate":"2026-09-20","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003218","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":100,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb)$$,
  '42501', 'household editor permission is required',
  'manager B cannot save a shift on staff A'
);

-- A staff member promoted to manager becomes read-only on their own ledger.
reset role;
update public.organization_members set role = 'manager' where organization_id = '00000000-0000-0000-0000-000000003110' and user_id = '00000000-0000-0000-0000-000000003102';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003102', true);
select is(
  (select jsonb_build_array(public.is_household_editor('00000000-0000-0000-0000-000000003121'), public.is_household_member('00000000-0000-0000-0000-000000003121'), public.can_read_household('00000000-0000-0000-0000-000000003121'))),
  '[false, true, true]'::jsonb,
  'a promoted staff member loses is_household_editor and keeps read access'
);
select throws_ok(
  $$select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003121","workDate":"2026-09-22","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003290","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":100,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb)$$,
  '42501', 'household editor permission is required',
  'a promoted staff member cannot save a shift on their own ledger'
);
select throws_ok(
  $$select public.record_ledger_transaction('{"householdId":"00000000-0000-0000-0000-000000003121","effectiveDate":"2026-09-22","kind":"payout","signedAmountCents":-1,"reason":"synthetic payout","idempotencyKey":"00000000-0000-0000-0000-000000003291"}'::jsonb)$$,
  '42501', 'ledger commands require editor membership in the target household',
  'a promoted staff member cannot record a transaction on their own ledger'
);
select lives_ok(
  $$select public.get_payout_ledger('00000000-0000-0000-0000-000000003121')$$,
  'a promoted staff member still reads their own ledger'
);
reset role;
update public.organization_members set role = 'staff' where organization_id = '00000000-0000-0000-0000-000000003110' and user_id = '00000000-0000-0000-0000-000000003102';
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true);
select is(
  (select public.is_household_editor('00000000-0000-0000-0000-000000000100')),
  (select exists (select 1 from public.household_members where household_id = '00000000-0000-0000-0000-000000000100' and user_id = '00000000-0000-0000-0000-000000000002' and role in ('owner', 'editor'))),
  'a ledger outside any organization keeps its editor check'
);

-- Nothing a manager attempted changed a row.
select is(
  (select jsonb_build_array((select count(*) from public.shifts where household_id = '00000000-0000-0000-0000-000000003120' and status = 'active'), (select count(*) from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003120' and status = 'active'), (select count(*) from public.wage_rates where household_id = '00000000-0000-0000-0000-000000003120'), (select count(*) from public.organization_members where organization_id in ('00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003111')))),
  '[3, 5, 1, 5]'::jsonb,
  'the staff A ledger and the memberships are unchanged'
);

-- Grants, policies and helper configuration.
select is_empty(
  $$
    select browser_role.role_name || ' ' || relation.table_name || ' ' || privilege.privilege_name
    from unnest(array['anon', 'authenticated']) as browser_role(role_name)
    cross join unnest(array['organizations', 'organization_members']) as relation(table_name)
    cross join unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger', 'maintain']) as privilege(privilege_name)
    where has_table_privilege(browser_role.role_name, 'public.' || relation.table_name, privilege.privilege_name)
      and not (browser_role.role_name = 'authenticated' and privilege.privilege_name = 'select')
  $$,
  'browser roles hold only authenticated select on the organization tables'
);
select ok(
  (select bool_and(relrowsecurity) from pg_class where oid in ('public.organizations'::regclass, 'public.organization_members'::regclass)),
  'the organization tables have RLS enabled'
);
select is_empty(
  $$
    select tablename || ' ' || policyname
    from pg_policies
    where schemaname = 'public'
      and (policyname like 'organization %' or tablename in ('organizations', 'organization_members'))
      and cmd <> 'SELECT'
  $$,
  'every organization policy is select-only'
);
select is_empty(
  $$
    select tablename || ' ' || policyname
    from pg_policies
    where schemaname = 'public'
      and tablename in ('schedule_sources', 'planned_shifts', 'ledger_allocation_rule_households', 'request_idempotency')
      and policyname <> 'household members select request idempotency'
  $$,
  'the private tables carry no organization manager policy'
);
select is_empty(
  $$
    select routine.oid::regprocedure::text
    from pg_proc as routine
    where routine.oid in (
        'public.is_org_manager(uuid)'::regprocedure,
        'public.is_org_manager_for_household(uuid)'::regprocedure,
        'public.can_read_household(uuid)'::regprocedure,
        'public.list_managed_organizations()'::regprocedure,
        'public.list_org_staff_ledgers(uuid)'::regprocedure
      )
      and not (
        routine.prosecdef
        and routine.proconfig @> array['search_path=""']::text[]
        and has_function_privilege('authenticated', routine.oid, 'execute')
        and not has_function_privilege('anon', routine.oid, 'execute')
      )
  $$,
  'the organization functions are security definer with an empty search_path, for authenticated only'
);
select is_empty(
  $$
    select routine.oid::regprocedure::text
    from pg_proc as routine
    where routine.pronamespace = 'public'::regnamespace
      and routine.proname in ('save_shift', 'soft_delete_shift', 'restore_shift', 'record_ledger_transaction', 'void_ledger_transaction',
        'create_wage_rate', 'set_schedule_feed', 'remove_schedule_feed', 'list_planned_shifts', 'get_schedule_feed_status')
      and (pg_get_functiondef(routine.oid) like '%can_read_household%' or pg_get_functiondef(routine.oid) like '%is_org_manager%')
  $$,
  'no mutating or staff-only RPC authorizes an organization manager'
);

-- Schema constraints.
select throws_ok(
  $$insert into public.organizations (name) values ('   ')$$,
  '23514', null,
  'an organization name cannot be blank'
);
select throws_ok(
  $$insert into public.organizations (name) values (repeat('n', 121))$$,
  '23514', null,
  'an organization name cannot exceed 120 characters'
);
select lives_ok(
  $$insert into public.organizations (name) values (repeat('n', 120))$$,
  'an organization name may be 120 characters'
);
select throws_ok(
  $$insert into public.organizations (name, currency) values ('Synthetic organization', 'USD')$$,
  '23514', null,
  'an organization uses CAD'
);
select throws_ok(
  $$insert into public.organization_members (organization_id, user_id, role) values ('00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003105', 'owner')$$,
  '23514', null,
  'an organization role is org_owner, manager or staff'
);
select throws_ok(
  $$insert into public.organization_members (organization_id, user_id, role) values ('00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003101', 'manager')$$,
  '23505', null,
  'an account has one membership per organization'
);
select throws_ok(
  $$insert into public.households (name, organization_id) values ('Half-linked ledger', '00000000-0000-0000-0000-000000003110')$$,
  '23514', null,
  'a ledger cannot carry an organization without a staff account'
);
select throws_ok(
  $$insert into public.households (name, staff_user_id) values ('Half-linked ledger', '00000000-0000-0000-0000-000000003101')$$,
  '23514', null,
  'a ledger cannot carry a staff account without an organization'
);
select throws_ok(
  $$insert into public.households (name, organization_id, staff_user_id) values ('Second ledger', '00000000-0000-0000-0000-000000003110', '00000000-0000-0000-0000-000000003101')$$,
  '23505', null,
  'a staff account has one ledger per organization'
);
select lives_ok(
  $$insert into public.households (name, organization_id, staff_user_id) values ('Staff A ledger elsewhere', '00000000-0000-0000-0000-000000003111', '00000000-0000-0000-0000-000000003101')$$,
  'the same account may hold a ledger in another organization'
);
select lives_ok(
  $$insert into public.households (name) values ('Unattached ledger'), ('Another unattached ledger')$$,
  'ledgers outside any organization remain valid'
);
select throws_ok(
  $$delete from public.organizations where id = '00000000-0000-0000-0000-000000003110'$$,
  '23503', null,
  'an organization with staff ledgers cannot be deleted'
);

select * from finish();
rollback;
