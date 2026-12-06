-- A staff member promoted to manager or org_owner keeps the household_members
-- row on their own staff ledger. is_household_editor already refuses them, so
-- they could not write, but everything still authorized on is_household_member
-- kept answering: planned shifts, the schedule feed status, the audit
-- categories managers are excluded from, allocation-rule adoption and
-- idempotency records.
--
-- Audit of every use of is_household_member (policies and SECURITY DEFINER
-- RPCs) and what this migration does with it:
--
--   Staff-only, now is_household_editor:
--     audit_events          "household members select audit events" policy
--     request_idempotency   "household members select request idempotency" policy
--     list_planned_shifts, get_schedule_feed_status, get_payout_allocations
--       (get_payout_allocations reports allocation-rule adoption)
--     list_audit_events     editors read every category; an organization
--       manager holding a membership row reads only the categories the manager
--       SELECT policy allows; anyone else is refused
--   Staff-only tables with no browser access at all, re-asserted here:
--     planned_shifts, schedule_sources, ledger_allocation_rule_households
--   Left on is_household_member, because an organization manager already
--   reads the same rows through the manager SELECT policies:
--     households, household_members, wage_rates, shifts, work_segments,
--     shift_tips, shift_deductions, ledger_transactions, ledger_allocations,
--     ledger_payout_targets, source_documents, source_entries, import_runs,
--     list_household_members, list_wage_rates, get_calendar_shift,
--     get_canonical_export_dataset, and the realtime household broadcast
--     policy (it carries only an entity type, id and version of a shift or
--     ledger transaction).
--   Unchanged reporting reads on can_read_household: get_home_report,
--     get_payout_ledger, get_analytics_report, list_calendar_shifts(_page),
--     get_tax_year_summary.

alter policy "household members select audit events" on public.audit_events
  using (public.is_household_editor(household_id));

alter policy "household members select request idempotency" on public.request_idempotency
  using (public.is_household_editor(household_id));

-- The browser never writes idempotency records: begin_idempotent_command and
-- complete_idempotent_command do, as definer functions.
revoke insert, update, delete, truncate, references, trigger on table public.request_idempotency from public, anon, authenticated;

revoke all on table public.planned_shifts, public.schedule_sources, public.ledger_allocation_rule_households
  from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.list_planned_shifts(p_household_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c_history_days constant integer := 35;
  v_result jsonb;
begin
  if p_household_id is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 120 then
    raise exception using errcode = '22023', message = 'planned shift query is invalid';
  end if;
  if auth.uid() is null or not public.is_household_editor(p_household_id) then
    raise exception using errcode = '42501', message = 'planned shifts are unavailable';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', planned.id,
    'workDate', planned.work_date,
    'startMinute', planned.start_minute,
    'endMinute', planned.end_minute,
    'startsAt', planned.starts_at,
    'endsAt', planned.ends_at,
    'hasLoggedShift', public.planned_shift_is_logged(planned)
  ) order by planned.starts_at, planned.id), '[]'::jsonb)
  into v_result
  from public.planned_shifts as planned
  where planned.household_id = p_household_id
    and planned.status = 'scheduled'
    and planned.work_date between p_from and p_to
    and planned.work_date >= public.edmonton_business_date(pg_catalog.now()) - c_history_days;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_schedule_feed_status(p_household_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_source public.schedule_sources%rowtype;
begin
  if p_household_id is null or auth.uid() is null or not public.is_household_editor(p_household_id) then
    raise exception using errcode = '42501', message = 'schedule feed is unavailable';
  end if;

  select * into v_source
  from public.schedule_sources as source
  where source.household_id = p_household_id;

  if not found then
    return jsonb_build_object('connected', false);
  end if;
  return public.schedule_feed_status_json(v_source);
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_payout_allocations(p_household_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_started date;
  v_targets jsonb;
  v_result jsonb;
begin
  if p_household_id is null
    or auth.uid() is null
    or not public.is_household_editor(p_household_id) then
    raise exception using errcode = '42501', message = 'payout allocations are unavailable';
  end if;

  select household.ledger_started_on
  into v_started
  from public.households as household
  where household.id = p_household_id;

  v_targets := public.household_payout_targets(p_household_id);

  with allocations as (
    select allocation.payout_transaction_id, allocation.accrual_transaction_id, allocation.amount_cents
    from public.ledger_allocations as allocation
    where allocation.household_id = p_household_id
  ),
  payouts as (
    select
      payout.id,
      payout.effective_on,
      payout.created_at,
      -payout.signed_amount_cents as amount_cents,
      coalesce((select sum(allocation.amount_cents) from allocations as allocation where allocation.payout_transaction_id = payout.id), 0)::bigint as applied_cents
    from public.ledger_transactions as payout
    where payout.household_id = p_household_id
      and payout.kind = 'payout'
      and payout.status = 'active'
      and v_started is not null
      and payout.effective_on >= v_started
  ),
  claims as (
    select
      claim.id,
      claim.kind,
      claim.shift_id,
      claim.effective_on,
      claim.created_at,
      claim.signed_amount_cents as amount_cents,
      coalesce((select sum(allocation.amount_cents) from allocations as allocation where allocation.accrual_transaction_id = claim.id), 0)::bigint as paid_cents
    from public.ledger_transactions as claim
    where claim.household_id = p_household_id
      and claim.status = 'active'
      and claim.signed_amount_cents > 0
      and v_started is not null
      and (claim.kind = 'opening' or (claim.kind = 'accrual' and claim.effective_on >= v_started))
  )
  select jsonb_build_object(
    'ruleAdopted', public.household_uses_allocation_rule(p_household_id),
    'unappliedCreditCents', coalesce((select sum(payout.amount_cents - payout.applied_cents) from payouts as payout), 0)::bigint,
    'payouts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'transactionId', payout.id,
        'effectiveDate', payout.effective_on,
        'amountCents', payout.amount_cents,
        'appliedCents', payout.applied_cents,
        'target', v_targets -> payout.id::text
      ) order by payout.effective_on, payout.created_at, payout.id)
      from payouts as payout
    ), '[]'::jsonb),
    'claims', coalesce((
      select jsonb_agg(jsonb_build_object(
        'transactionId', claim.id,
        'kind', claim.kind,
        'shiftId', claim.shift_id,
        'effectiveDate', claim.effective_on,
        'amountCents', claim.amount_cents,
        'paidCents', claim.paid_cents
      ) order by claim.kind = 'opening' desc, claim.effective_on, claim.created_at, claim.id)
      from claims as claim
    ), '[]'::jsonb)
  )
  into v_result;

  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION public.list_audit_events(p_household_id uuid, p_entity_types text[], p_operations text[], p_limit integer, p_cursor_created_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_cursor_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_result jsonb;
  v_is_editor boolean;
begin
  if p_household_id is null
    or p_entity_types is null
    or p_operations is null
    or p_limit is null
    or p_limit < 1
    or p_limit > 100
    or ((p_cursor_created_at is null) <> (p_cursor_id is null)) then
    raise exception using errcode = '22023', message = 'audit query is invalid';
  end if;

  if auth.uid() is null or not public.is_household_member(p_household_id) then
    raise exception using errcode = '42501', message = 'settings are unavailable';
  end if;
  v_is_editor := public.is_household_editor(p_household_id);
  if not v_is_editor and not public.is_org_manager_for_household(p_household_id) then
    raise exception using errcode = '42501', message = 'settings are unavailable';
  end if;

  with selected as (
    select
      audit.*,
      row_number() over (order by audit.created_at desc, audit.id desc) as page_position
    from public.audit_events as audit
    where audit.household_id = p_household_id
      and (v_is_editor or audit.entity_type in ('shift', 'ledger_transaction', 'wage_rate', 'ledger_payout_targets'))
      and (cardinality(p_entity_types) = 0 or audit.entity_type = any(p_entity_types))
      and (cardinality(p_operations) = 0 or audit.action = any(p_operations))
      and (
        p_cursor_created_at is null
        or audit.created_at < p_cursor_created_at
        or (audit.created_at = p_cursor_created_at and audit.id < p_cursor_id)
      )
    order by audit.created_at desc, audit.id desc
    limit p_limit + 1
  ), rendered as (
    select
      selected.*,
      jsonb_build_object(
        'id', selected.id,
        'entityType', selected.entity_type,
        'entityId', selected.entity_id,
        'operation', selected.action,
        'beforeState', selected.before_state,
        'afterState', selected.after_state,
        'actor', case
          when profile.id is null then null
          else jsonb_build_object('id', profile.id, 'displayName', profile.display_name)
        end,
        'createdAt', selected.created_at,
        'reason', selected.reason
      ) as event_json
    from selected
    left join public.profiles as profile on profile.id = selected.actor_id
  )
  select jsonb_build_object(
    'events', coalesce(
      jsonb_agg(event_json order by created_at desc, id desc) filter (where page_position <= p_limit),
      '[]'::jsonb
    ),
    'nextCursor', case when count(*) > p_limit then
      (jsonb_agg(jsonb_build_object('createdAt', created_at, 'id', id) order by page_position)
        filter (where page_position = p_limit)) -> 0
      else 'null'::jsonb
    end,
    'hasMore', count(*) > p_limit
  )
  into v_result
  from rendered;

  return v_result;
end;
$function$;

revoke all on function public.list_planned_shifts(uuid, date, date) from public, anon;
revoke all on function public.get_schedule_feed_status(uuid) from public, anon;
revoke all on function public.get_payout_allocations(uuid) from public, anon;
revoke all on function public.list_audit_events(uuid, text[], text[], integer, timestamptz, uuid) from public, anon;
grant execute on function public.list_planned_shifts(uuid, date, date) to authenticated;
grant execute on function public.get_schedule_feed_status(uuid) to authenticated;
grant execute on function public.get_payout_allocations(uuid) to authenticated;
grant execute on function public.list_audit_events(uuid, text[], text[], integer, timestamptz, uuid) to authenticated;
