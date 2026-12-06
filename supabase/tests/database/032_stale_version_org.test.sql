begin;
select plan(15);

-- Synthetic fixtures: one organization with a staff member, who owns a ledger, and a manager.
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
values
  ('00000000-0000-0000-0000-000000003301', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'stale-staff@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Staff"}'::jsonb),
  ('00000000-0000-0000-0000-000000003302', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'stale-manager@tipledger.test', 'not-used', now(), '{"provider":"email","providers":["email"]}'::jsonb, '{"display_name":"Manager"}'::jsonb);
insert into public.organizations (id, name) values ('00000000-0000-0000-0000-000000003310', 'Synthetic organization');
insert into public.organization_members (organization_id, user_id, role) values
  ('00000000-0000-0000-0000-000000003310', '00000000-0000-0000-0000-000000003301', 'staff'),
  ('00000000-0000-0000-0000-000000003310', '00000000-0000-0000-0000-000000003302', 'manager');
insert into public.households (id, name, organization_id, staff_user_id) values ('00000000-0000-0000-0000-000000003320', 'Staff ledger', '00000000-0000-0000-0000-000000003310', '00000000-0000-0000-0000-000000003301');
insert into public.household_members (household_id, user_id, role) values ('00000000-0000-0000-0000-000000003320', '00000000-0000-0000-0000-000000003301', 'owner');
insert into public.wage_rates (household_id, role, rate_cents_per_hour, effective_from) values ('00000000-0000-0000-0000-000000003320', 'normal', 1000, '2026-01-01');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003301', true);

select lives_ok(
  $$select public.record_ledger_transaction('{"householdId":"00000000-0000-0000-0000-000000003320","effectiveDate":"2026-09-01","kind":"opening","signedAmountCents":0,"reason":"synthetic opening","idempotencyKey":"00000000-0000-0000-0000-000000003401"}'::jsonb);
    select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003320","workDate":"2026-09-02","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003402","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":1000,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb);
    select public.save_shift('{"householdId":"00000000-0000-0000-0000-000000003320","workDate":"2026-09-03","expectedVersion":0,"idempotencyKey":"00000000-0000-0000-0000-000000003403","segments":[{"startMinute":1020,"endMinute":1080,"role":"normal"}],"dueBackCents":2000,"cashCents":0,"deductionCents":0,"deductionReason":null,"note":"synthetic shift"}'::jsonb);
    select public.record_ledger_transaction('{"householdId":"00000000-0000-0000-0000-000000003320","effectiveDate":"2026-09-05","kind":"payout","signedAmountCents":-500,"reason":"synthetic payout","idempotencyKey":"00000000-0000-0000-0000-000000003404"}'::jsonb);
    select public.soft_delete_shift((select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-03'), 1, 'synthetic delete', '00000000-0000-0000-0000-000000003405')$$,
  'staff records an opening balance, two shifts and a payout, then soft-deletes one shift'
);

-- The ledger's own staff member: a stale version is a conflict.
select throws_ok(
  $$select public.save_shift(jsonb_build_object('householdId', '00000000-0000-0000-0000-000000003320', 'shiftId', (select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-02'), 'workDate', '2026-09-02', 'expectedVersion', 9, 'idempotencyKey', '00000000-0000-0000-0000-000000003410', 'segments', jsonb_build_array(jsonb_build_object('startMinute', 1020, 'endMinute', 1080, 'role', 'normal')), 'dueBackCents', 1100, 'cashCents', 0, 'deductionCents', 0, 'deductionReason', null, 'note', 'synthetic stale edit'))$$,
  'PT409', 'shift version is stale',
  'staff gets PT409 from a stale save_shift'
);
select throws_ok(
  $$select public.soft_delete_shift((select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-02'), 9, 'synthetic stale delete', '00000000-0000-0000-0000-000000003411')$$,
  'PT409', 'shift version is stale',
  'staff gets PT409 from a stale soft_delete_shift'
);
select throws_ok(
  $$select public.restore_shift((select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-03'), 1, 'synthetic stale restore', '00000000-0000-0000-0000-000000003412')$$,
  'PT409', 'shift version is stale',
  'staff gets PT409 from a stale restore_shift'
);
select throws_ok(
  $$select public.void_ledger_transaction(jsonb_build_object('householdId', '00000000-0000-0000-0000-000000003320', 'transactionId', (select id from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003320' and kind = 'payout'), 'expectedVersion', 9, 'reason', 'synthetic stale void', 'idempotencyKey', '00000000-0000-0000-0000-000000003413'))$$,
  'PT409', 'ledger transaction version is stale',
  'staff gets PT409 from a stale void_ledger_transaction'
);

-- The organization manager: denied before any version check.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003302', true);
select throws_ok(
  $$select public.save_shift(jsonb_build_object('householdId', '00000000-0000-0000-0000-000000003320', 'shiftId', (select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-02'), 'workDate', '2026-09-02', 'expectedVersion', 9, 'idempotencyKey', '00000000-0000-0000-0000-000000003420', 'segments', jsonb_build_array(jsonb_build_object('startMinute', 1020, 'endMinute', 1080, 'role', 'normal')), 'dueBackCents', 1100, 'cashCents', 0, 'deductionCents', 0, 'deductionReason', null, 'note', 'synthetic stale edit'))$$,
  '42501', 'household editor permission is required',
  'a manager gets 42501, not a version conflict, from a stale save_shift'
);
select throws_ok(
  $$select public.soft_delete_shift((select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-02'), 9, 'synthetic stale delete', '00000000-0000-0000-0000-000000003421')$$,
  '42501', 'household editor permission is required',
  'a manager gets 42501, not a version conflict, from a stale soft_delete_shift'
);
select throws_ok(
  $$select public.restore_shift((select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-03'), 1, 'synthetic stale restore', '00000000-0000-0000-0000-000000003422')$$,
  '42501', 'household editor permission is required',
  'a manager gets 42501, not a version conflict, from a stale restore_shift'
);
select throws_ok(
  $$select public.void_ledger_transaction(jsonb_build_object('householdId', '00000000-0000-0000-0000-000000003320', 'transactionId', (select id from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003320' and kind = 'payout'), 'expectedVersion', 9, 'reason', 'synthetic stale void', 'idempotencyKey', '00000000-0000-0000-0000-000000003423'))$$,
  '42501', 'ledger commands require editor membership in the target household',
  'a manager gets 42501, not a version conflict, from a stale void_ledger_transaction'
);

-- A staff member promoted to manager is denied on their own ledger the same way.
reset role;
update public.organization_members set role = 'manager' where organization_id = '00000000-0000-0000-0000-000000003310' and user_id = '00000000-0000-0000-0000-000000003301';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000003301', true);
select is(public.is_household_editor('00000000-0000-0000-0000-000000003320'), false, 'a promoted staff member is not an editor of their own ledger');
select throws_ok(
  $$select public.save_shift(jsonb_build_object('householdId', '00000000-0000-0000-0000-000000003320', 'shiftId', (select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-02'), 'workDate', '2026-09-02', 'expectedVersion', 9, 'idempotencyKey', '00000000-0000-0000-0000-000000003430', 'segments', jsonb_build_array(jsonb_build_object('startMinute', 1020, 'endMinute', 1080, 'role', 'normal')), 'dueBackCents', 1100, 'cashCents', 0, 'deductionCents', 0, 'deductionReason', null, 'note', 'synthetic stale edit'))$$,
  '42501', 'household editor permission is required',
  'a promoted staff member gets 42501, not a version conflict, from a stale save_shift'
);
select throws_ok(
  $$select public.soft_delete_shift((select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-02'), 9, 'synthetic stale delete', '00000000-0000-0000-0000-000000003431')$$,
  '42501', 'household editor permission is required',
  'a promoted staff member gets 42501, not a version conflict, from a stale soft_delete_shift'
);
select throws_ok(
  $$select public.restore_shift((select id from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and work_date = '2026-09-03'), 1, 'synthetic stale restore', '00000000-0000-0000-0000-000000003432')$$,
  '42501', 'household editor permission is required',
  'a promoted staff member gets 42501, not a version conflict, from a stale restore_shift'
);
select throws_ok(
  $$select public.void_ledger_transaction(jsonb_build_object('householdId', '00000000-0000-0000-0000-000000003320', 'transactionId', (select id from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003320' and kind = 'payout'), 'expectedVersion', 9, 'reason', 'synthetic stale void', 'idempotencyKey', '00000000-0000-0000-0000-000000003433'))$$,
  '42501', 'ledger commands require editor membership in the target household',
  'a promoted staff member gets 42501, not a version conflict, from a stale void_ledger_transaction'
);

reset role;
select is(
  (select jsonb_build_array(
    (select count(*) from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and status = 'active' and version = 1),
    (select count(*) from public.shifts where household_id = '00000000-0000-0000-0000-000000003320' and status = 'deleted' and version = 2),
    (select count(*) from public.ledger_transactions where household_id = '00000000-0000-0000-0000-000000003320' and kind = 'payout' and status = 'active' and version = 1))),
  '[1, 1, 1]'::jsonb,
  'no rejected command changed the ledger'
);

select * from finish();
rollback;
