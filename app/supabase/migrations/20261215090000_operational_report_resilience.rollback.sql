-- Keep Daily precedence within a scheduled + operational day. Persist the winning leg ID.
-- Rebuild atomically on either direction so two key formats never share a projection.
begin;
set local lock_timeout = '15s';
set local statement_timeout = '300s';
select pg_advisory_xact_lock(hashtext('reporting.operational_canonical_flight_legs'));
do $migration$
declare
  target regprocedure;
  body text;
  original text;
  changed boolean := false;
begin
  target := 'reporting.get_operational_candidate_slice_v1'::regproc;
  original := pg_get_functiondef(target);
  body := original;
  if position($key$|| bounded.operational_date::text || chr(31)$key$ in body) > 0 then
    if position($old$|| bounded.scheduled_date::text || chr(31) || bounded.operational_date::text || chr(31)$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$|| bounded.scheduled_date::text || chr(31) || bounded.operational_date::text || chr(31)$old$, $new$|| bounded.scheduled_date::text || chr(31)$new$);
    execute body;
    changed := true;
  end if;

  target := 'public.get_public_traffic_report_overview_peak_heatmaps_base_v1'::regproc;
  original := pg_get_functiondef(target);
  body := original;
  if position($key$using errcode = '40001'$key$ in body) = 0 then
    if position($old$using errcode = 'P0001'$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$using errcode = 'P0001'$old$, $new$using errcode = '40001'$new$);
    execute body;
    changed := true;
  end if;

  target := 'public.get_public_traffic_report_v2'::regproc;
  original := pg_get_functiondef(target);
  body := original;
  if position($key$v_fallback boolean := false;$key$ in body) > 0 then
    if position($old$using errcode = 'P0001'$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$using errcode = 'P0001'$old$, $new$using errcode = '40001'$new$);
    if position($old$  from (
    select ops_min_date as min_ops_date, ops_max_date as max_ops_date
    from reporting.operational_canonical_flight_legs_state where singleton and v_snapshot_at is not null
    union all
    select * from reporting.get_public_traffic_canonical_bounds_v1() where v_snapshot_at is null
  ) bounds;$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$  from (
    select ops_min_date as min_ops_date, ops_max_date as max_ops_date
    from reporting.operational_canonical_flight_legs_state where singleton and v_snapshot_at is not null
    union all
    select * from reporting.get_public_traffic_canonical_bounds_v1() where v_snapshot_at is null
  ) bounds;$old$, $new$  from reporting.get_public_traffic_canonical_bounds_v1() bounds;$new$);
    if position($old$'source_mode', case when v_fallback then 'snapshot-fallback' else 'live' end,
    'projection_refreshed_at', v_snapshot_at,$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$'source_mode', case when v_fallback then 'snapshot-fallback' else 'live' end,
    'projection_refreshed_at', v_snapshot_at,$old$, $new$'source_mode', 'live',$new$);
    if position($old$      -- Pin all follow-up reads to the committed projection, not the live writer.$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$      -- Pin all follow-up reads to the committed projection, not the live writer.$old$, $new$      select revision into v_curr_op_rev from public.operational_workspace_revision where singleton;$new$);
    if position($old$      select source_operational_revision, refreshed_at
        into v_curr_op_rev, v_snapshot_at
      from reporting.operational_canonical_flight_legs_state where singleton;
      v_fallback := not coalesce(v_is_fresh, false);
      if v_snapshot_at is null or v_curr_op_rev is null or v_proj_source is null then$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$      select source_operational_revision, refreshed_at
        into v_curr_op_rev, v_snapshot_at
      from reporting.operational_canonical_flight_legs_state where singleton;
      v_fallback := not coalesce(v_is_fresh, false);
      if v_snapshot_at is null or v_curr_op_rev is null or v_proj_source is null then$old$, $new$      if not coalesce(v_is_fresh, false) then$new$);
    if position($old$  v_source_watermark bigint;
  v_snapshot_at timestamptz;
  v_fallback boolean := false;$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$  v_source_watermark bigint;
  v_snapshot_at timestamptz;
  v_fallback boolean := false;$old$, $new$  v_source_watermark bigint;$new$);
    execute body;
    changed := true;
  end if;

  target := 'public.get_public_traffic_report_peak_hour_heatmap_v1'::regproc;
  original := pg_get_functiondef(target);
  body := original;
  if position($key$using errcode = '40001'$key$ in body) = 0 then
    if position($old$using errcode = 'P0001'$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$using errcode = 'P0001'$old$, $new$using errcode = '40001'$new$);
    execute body;
    changed := true;
  end if;

  target := 'reporting.get_operational_candidate_slice_dates_v1'::regproc;
  original := pg_get_functiondef(target);
  body := original;
  if position($key$|| bounded.operational_date::text || chr(31)$key$ in body) > 0 then
    if position($old$|| bounded.scheduled_date::text || chr(31) || bounded.operational_date::text || chr(31)$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$|| bounded.scheduled_date::text || chr(31) || bounded.operational_date::text || chr(31)$old$, $new$|| bounded.scheduled_date::text || chr(31)$new$);
    execute body;
    changed := true;
  end if;

  target := 'public.get_public_traffic_html_export_v2'::regproc;
  original := pg_get_functiondef(target);
  body := original;
  if position($key$using errcode = '40001'$key$ in body) = 0 then
    if position($old$using errcode = 'P0001'$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$using errcode = 'P0001'$old$, $new$using errcode = '40001'$new$);
    execute body;
    changed := true;
  end if;

  target := 'reporting.refresh_operational_canonical_legs_internal_v1'::regproc;
  original := pg_get_functiondef(target);
  body := original;
  if position($key$ranked.record_id as business_leg_key,$key$ in body) > 0 then
    if position($old$  if exists (
    select 1 from tmp_inc_legs incoming
    join reporting.operational_canonical_flight_legs stored using (business_leg_key)
    where not (stored.ops_date = any(v_expanded_dates))
  ) then
    raise exception 'Operational leg moved outside claimed dates' using errcode = '23505';
  end if;

  -- Speculative incremental publication subtransaction$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$  if exists (
    select 1 from tmp_inc_legs incoming
    join reporting.operational_canonical_flight_legs stored using (business_leg_key)
    where not (stored.ops_date = any(v_expanded_dates))
  ) then
    raise exception 'Operational leg moved outside claimed dates' using errcode = '23505';
  end if;

  -- Speculative incremental publication subtransaction$old$, $new$  -- Speculative incremental publication subtransaction$new$);
    if position($old$ranked.record_id as business_leg_key,$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$ranked.record_id as business_leg_key,$old$, $new$ranked.business_leg_key,$new$);
    if position($old$  -- Candidate groups are local to one ops day. The writer queues OLD and NEW.
  v_expanded_dates := v_dirty_dates;

$old$ in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, $old$  -- Candidate groups are local to one ops day. The writer queues OLD and NEW.
  v_expanded_dates := v_dirty_dates;

$old$, $new$  select coalesce(array_agg(distinct d), '{}'::date[]) into v_expanded_dates
  from (
    select unnest(v_dirty_dates) as d
    union
    select distinct legs.operational_date as d
    from public.operational_flight_legs legs
    where legs.scheduled_date in (
      select distinct scheduled_date
      from public.operational_flight_legs
      where operational_date = any(v_dirty_dates)
    )
    union
    select distinct proj.ops_date as d
    from reporting.operational_canonical_flight_legs proj
    where proj.scheduled_local_at::date in (
      select distinct scheduled_date
      from public.operational_flight_legs
      where operational_date = any(v_dirty_dates)
    )
  ) expanded;

$new$);
    execute body;
    changed := true;
  end if;

  if changed and exists (select from reporting.operational_canonical_flight_legs_state where singleton) then
    perform reporting.refresh_operational_canonical_legs_v1(true);
    if not coalesce((select is_fresh from reporting.operational_projection_status_v1()), false) then
      raise exception 'Projection changed during migration; retry from a fresh transaction';
    end if;
  end if;
end;
$migration$;
notify pgrst, 'reload schema';
commit;
