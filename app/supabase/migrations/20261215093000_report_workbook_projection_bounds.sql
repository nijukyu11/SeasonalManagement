-- Avoid global scans and duplicate filter aggregation for each workbook period.
begin;
set local lock_timeout = '10s';
do $patch$
declare
  target regprocedure;
  body text;
  crlf boolean;
  old_fragment text;
  new_fragment text;
begin
  target := 'public.get_public_traffic_report_overview_canonical_base_v1'::regproc;
  body := pg_get_functiondef(target);
  crlf := position(chr(13) in body) > 0;
  body := replace(body, chr(13), '');
  old_fragment := $old$  select min(ops_date), max(ops_date), max(snapshot_refreshed_at), max(snapshot_source_watermark)
    into v_min_date, v_max_date, v_data_as_of, v_watermark
  from reporting.public_traffic_effective_gate_v1;
$old$;
  new_fragment := $new$  if reporting.is_operational_reader_cutover_active_v1() then
    select ops_min_date, ops_max_date, refreshed_at, source_watermark + source_operational_revision
      into v_min_date, v_max_date, v_data_as_of, v_watermark
    from reporting.operational_canonical_flight_legs_state where singleton;
  else
  select min(ops_date), max(ops_date), max(snapshot_refreshed_at), max(snapshot_source_watermark)
    into v_min_date, v_max_date, v_data_as_of, v_watermark
  from reporting.public_traffic_effective_gate_v1;
  end if;
$new$;
  if position(new_fragment in body) = 0 then
    if position(old_fragment in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, old_fragment, new_fragment);
  end if;
  old_fragment := $old$  select jsonb_build_object(
    'airline', coalesce((select jsonb_agg(label order by label) from (
      select airline as label from reporting.public_traffic_effective_gate_v1 where airline <> '' group by airline having count(*) >= 3 order by airline limit 250
    ) options), '[]'::jsonb),
    'route', coalesce((select jsonb_agg(label order by label) from (
      select route as label from reporting.public_traffic_effective_gate_v1 where route <> '' group by route having count(*) >= 3 order by route limit 250
    ) options), '[]'::jsonb),
    'country', coalesce((select jsonb_agg(label order by label) from (
      select country as label from reporting.public_traffic_effective_gate_v1 where country <> '' group by country having count(*) >= 3 order by country limit 250
    ) options), '[]'::jsonb)
  ) into v_filter_options;$old$;
  new_fragment := $new$  -- The public wrapper supplies unsuppressed options.
  v_filter_options := '{}'::jsonb;$new$;
  if position(new_fragment in body) = 0 then
    if position(old_fragment in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, old_fragment, new_fragment);
  end if;
  if crlf then body := replace(body, chr(10), chr(13)||chr(10)); end if;
  execute body;

  target := 'public.get_public_traffic_report_overview_peak_heatmaps_base_v1'::regproc;
  body := pg_get_functiondef(target);
  crlf := position(chr(13) in body) > 0;
  body := replace(body, chr(13), '');
  old_fragment := $old$  select jsonb_build_object(
    'airline', coalesce((select jsonb_agg(label order by label) from (
      select distinct airline as label from reporting.public_traffic_effective_gate_v1 where airline <> '' order by airline limit 250
    ) options), '[]'::jsonb),
    'route', coalesce((select jsonb_agg(label order by label) from (
      select distinct route as label from reporting.public_traffic_effective_gate_v1 where route <> '' order by route limit 250
    ) options), '[]'::jsonb),
    'country', coalesce((select jsonb_agg(label order by label) from (
      select distinct country as label from reporting.public_traffic_effective_gate_v1 where country <> '' order by country limit 250
    ) options), '[]'::jsonb)
  ) into v_filter_options;$old$;
  new_fragment := $new$  if reporting.is_operational_reader_cutover_active_v1() then
    with labels as materialized (
      select distinct legs.airline, legs.route, coalesce(nullif(btrim(c.country), ''), 'Unknown') as country
      from reporting.canonical_flight_legs legs
      left join public.operational_route_countries c on upper(c.route) = upper(legs.route)
    )
  select jsonb_build_object(
    'airline', coalesce((select jsonb_agg(label order by label) from (
      select distinct airline as label from labels where airline <> '' order by airline limit 250
    ) options), '[]'::jsonb),
    'route', coalesce((select jsonb_agg(label order by label) from (
      select distinct route as label from labels where route <> '' order by route limit 250
    ) options), '[]'::jsonb),
    'country', coalesce((select jsonb_agg(label order by label) from (
      select distinct country as label from labels where country <> '' order by country limit 250
    ) options), '[]'::jsonb)
  ) into v_filter_options;
  else
  select jsonb_build_object(
    'airline', coalesce((select jsonb_agg(label order by label) from (
      select distinct airline as label from reporting.public_traffic_effective_gate_v1 where airline <> '' order by airline limit 250
    ) options), '[]'::jsonb),
    'route', coalesce((select jsonb_agg(label order by label) from (
      select distinct route as label from reporting.public_traffic_effective_gate_v1 where route <> '' order by route limit 250
    ) options), '[]'::jsonb),
    'country', coalesce((select jsonb_agg(label order by label) from (
      select distinct country as label from reporting.public_traffic_effective_gate_v1 where country <> '' order by country limit 250
    ) options), '[]'::jsonb)
  ) into v_filter_options;
  end if;$new$;
  if position(new_fragment in body) = 0 then
    if position(old_fragment in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, old_fragment, new_fragment);
  end if;
  if crlf then body := replace(body, chr(10), chr(13)||chr(10)); end if;
  execute body;

  target := 'reporting.get_traffic_report_kpis'::regproc;
  body := pg_get_functiondef(target);
  crlf := position(chr(13) in body) > 0;
  body := replace(body, chr(13), '');
  old_fragment := $old$  select min(ops_date) as min_date, max(ops_date) as max_date
  from reporting.public_traffic_effective_gate_v1$old$;
  new_fragment := $new$  select ops_min_date as min_date, ops_max_date as max_date from reporting.operational_canonical_flight_legs_state where singleton and reporting.is_operational_reader_cutover_active_v1()
  union all
  select min(ops_date) as min_date, max(ops_date) as max_date
  from reporting.public_traffic_effective_gate_v1 where not reporting.is_operational_reader_cutover_active_v1() having not reporting.is_operational_reader_cutover_active_v1()$new$;
  if position(new_fragment in body) = 0 then
    if position(old_fragment in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, old_fragment, new_fragment);
  end if;
  old_fragment := $old$  select coalesce(max(snapshot_quarantined_candidate_count), 0)::integer as candidates
  from reporting.public_traffic_effective_gate_v1$old$;
  new_fragment := $new$  select coalesce(sum(candidate_count), 0)::integer as candidates from reporting.canonical_flight_legs_quarantine where reporting.is_operational_reader_cutover_active_v1() having reporting.is_operational_reader_cutover_active_v1()
  union all
  select coalesce(max(snapshot_quarantined_candidate_count), 0)::integer as candidates
  from reporting.public_traffic_effective_gate_v1 where not reporting.is_operational_reader_cutover_active_v1() having not reporting.is_operational_reader_cutover_active_v1()$new$;
  if position(new_fragment in body) = 0 then
    if position(old_fragment in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, old_fragment, new_fragment);
  end if;
  if crlf then body := replace(body, chr(10), chr(13)||chr(10)); end if;
  execute body;

  target := 'reporting.get_traffic_report_timeline_v2'::regproc;
  body := pg_get_functiondef(target);
  crlf := position(chr(13) in body) > 0;
  body := replace(body, chr(13), '');
  old_fragment := $old$  where operations.ops_date between page.page_from and page.page_to$old$;
  new_fragment := $new$  where operations.ops_date between page.page_from and page.page_to
    and operations.ops_date between p_from_date and p_to_date$new$;
  if position(new_fragment in body) = 0 then
    if position(old_fragment in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, old_fragment, new_fragment);
  end if;
  if crlf then body := replace(body, chr(10), chr(13)||chr(10)); end if;
  execute body;

  target := 'public.get_public_traffic_report_dimension_v2'::regproc;
  body := pg_get_functiondef(target);
  crlf := position(chr(13) in body) > 0;
  body := replace(body, chr(13), '');
  old_fragment := $old$  select max(snapshot_refreshed_at) into v_snapshot_as_of
  from reporting.public_traffic_effective_gate_v1;$old$;
  new_fragment := $new$  if reporting.is_operational_reader_cutover_active_v1() then
    select refreshed_at into v_snapshot_as_of from reporting.operational_canonical_flight_legs_state where singleton;
  else
  select max(snapshot_refreshed_at) into v_snapshot_as_of
  from reporting.public_traffic_effective_gate_v1;
  end if;$new$;
  if position(new_fragment in body) = 0 then
    if position(old_fragment in body) = 0 then raise exception 'Unexpected definition: %', target; end if;
    body := replace(body, old_fragment, new_fragment);
  end if;
  if crlf then body := replace(body, chr(10), chr(13)||chr(10)); end if;
  execute body;

end;
$patch$;
commit;
