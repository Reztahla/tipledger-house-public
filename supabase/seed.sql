-- Synthetic local data only. Refuse to run on a database that already has
-- households, such as production, whatever applies this file.
do $$
begin
  if exists (select 1 from public.households) then
    raise exception 'seed.sql is synthetic and runs only on an empty local database';
  end if;
end
$$;

insert into auth.users (
  id,
  instance_id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  confirmation_token,
  recovery_token,
  email_change_token_new,
  email_change,
  email_change_token_current,
  phone_change,
  phone_change_token,
  reauthentication_token,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at
)
values
  (
    '00000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'owner@tipledger.test',
    'not-used',
    now(),
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"display_name":"TipLedger Owner"}'::jsonb,
    now(),
    now()
  ),
  (
    '00000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'editor@tipledger.test',
    'not-used',
    now(),
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    '{"provider":"email","providers":["email"]}'::jsonb,
    '{"display_name":"TipLedger Editor"}'::jsonb,
    now(),
    now()
  );

-- These are local-only invited test identities. Keeping the matching identity
-- rows lets GoTrue issue the same email OTP flow that the browser uses in
-- production; no password, service-role credential, or client bypass exists.
insert into auth.identities (
  provider_id,
  user_id,
  identity_data,
  provider,
  last_sign_in_at,
  created_at,
  updated_at
)
values
  (
    '00000000-0000-0000-0000-000000000001',
    '00000000-0000-0000-0000-000000000001',
    '{"sub":"00000000-0000-0000-0000-000000000001","email":"owner@tipledger.test","email_verified":true,"phone_verified":false}'::jsonb,
    'email',
    now(),
    now(),
    now()
  ),
  (
    '00000000-0000-0000-0000-000000000002',
    '00000000-0000-0000-0000-000000000002',
    '{"sub":"00000000-0000-0000-0000-000000000002","email":"editor@tipledger.test","email_verified":true,"phone_verified":false}'::jsonb,
    'email',
    now(),
    now(),
    now()
  );

insert into public.households (id, name)
values ('00000000-0000-0000-0000-000000000100', 'TipLedger test household');

insert into public.household_members (id, household_id, user_id, role)
values
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000100', '00000000-0000-0000-0000-000000000001', 'owner'),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000100', '00000000-0000-0000-0000-000000000002', 'editor');

insert into public.wage_rates (id, household_id, role, rate_cents_per_hour, effective_from)
values
  ('00000000-0000-0000-0000-000000000103', '00000000-0000-0000-0000-000000000100', 'normal', 1000, '2026-01-01'),
  ('00000000-0000-0000-0000-000000000104', '00000000-0000-0000-0000-000000000100', 'supervisor', 1200, '2026-01-01');

-- Two synthetic organizations for e2e/manager-readonly.spec.ts. Organization A
-- has a manager and two staff ledgers, organization B one staff ledger. The
-- identities sign in with the same local email OTP flow. One block, because
-- the seed is sent as a single batch and its temporary table must exist first.
do $$
declare
  v_person record;
begin
  create temporary table seed_org_people (id uuid, email text, display_name text, organization_id uuid, role text, household_id uuid) on commit drop;
  insert into seed_org_people values
    ('00000000-0000-0000-0000-000000000201', 'manager-a@tipledger.test', 'Manager A', '00000000-0000-0000-0000-000000000210', 'manager', null),
    ('00000000-0000-0000-0000-000000000202', 'staff-a1@tipledger.test', 'Staff A1', '00000000-0000-0000-0000-000000000210', 'staff', '00000000-0000-0000-0000-000000000221'),
    ('00000000-0000-0000-0000-000000000203', 'staff-a2@tipledger.test', 'Staff A2', '00000000-0000-0000-0000-000000000210', 'staff', '00000000-0000-0000-0000-000000000222'),
    ('00000000-0000-0000-0000-000000000204', 'staff-b1@tipledger.test', 'Staff B1', '00000000-0000-0000-0000-000000000211', 'staff', '00000000-0000-0000-0000-000000000223');

  insert into auth.users (
    id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
    confirmation_token, recovery_token, email_change_token_new, email_change,
    email_change_token_current, phone_change, phone_change_token, reauthentication_token,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at
  )
  select
    person.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', person.email, 'not-used', now(),
    '', '', '', '', '', '', '', '',
    '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('display_name', person.display_name), now(), now()
  from seed_org_people as person;

  insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  select person.id::text, person.id,
    jsonb_build_object('sub', person.id, 'email', person.email, 'email_verified', true, 'phone_verified', false),
    'email', now(), now(), now()
  from seed_org_people as person;

  insert into public.organizations (id, name)
  values
    ('00000000-0000-0000-0000-000000000210', 'Synthetic Org A'),
    ('00000000-0000-0000-0000-000000000211', 'Synthetic Org B');

  insert into public.organization_members (organization_id, user_id, role)
  select person.organization_id, person.id, person.role from seed_org_people as person;

  update public.profiles as profile
  set display_name = person.display_name
  from seed_org_people as person
  where profile.id = person.id;

  insert into public.households (id, name, organization_id, staff_user_id)
  select person.household_id, person.display_name, person.organization_id, person.id
  from seed_org_people as person where person.role = 'staff';

  insert into public.household_members (household_id, user_id, role)
  select person.household_id, person.id, 'owner' from seed_org_people as person where person.role = 'staff';

  insert into public.wage_rates (household_id, role, rate_cents_per_hour, effective_from)
  select person.household_id, rate.role, rate.cents, '2026-01-01'
  from seed_org_people as person
  cross join (values ('normal', 1000), ('supervisor', 1200)) as rate (role, cents)
  where person.role = 'staff';

  -- Each staff member starts their ledger and logs one shift through the audited
  -- RPCs, as themselves for this transaction only.
  for v_person in select * from seed_org_people as person where person.role = 'staff' order by person.email loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_person.id, 'role', 'authenticated')::text, true);
    perform public.record_ledger_transaction(jsonb_build_object(
      'householdId', v_person.household_id, 'effectiveDate', '2026-08-01', 'kind', 'opening',
      'signedAmountCents', 0, 'reason', 'synthetic opening', 'idempotencyKey', gen_random_uuid()
    ));
    perform public.save_shift(jsonb_build_object(
      'householdId', v_person.household_id, 'workDate', '2026-08-04', 'expectedVersion', 0,
      'idempotencyKey', gen_random_uuid(),
      'segments', '[{"startMinute":1020,"endMinute":1260,"role":"normal"}]'::jsonb,
      'dueBackCents', 2500, 'cashCents', 0, 'deductionCents', 0, 'deductionReason', null, 'note', 'synthetic shift'
    ));
    perform set_config('request.jwt.claims', '', true);
  end loop;
end
$$;
