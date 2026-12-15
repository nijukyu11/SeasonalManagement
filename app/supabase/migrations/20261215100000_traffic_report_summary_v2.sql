-- Preserve the existing RPC, ownership and grants; fail closed on unexpected source.
begin;
set local lock_timeout = '10s';
do $migration$
declare
  target regprocedure := 'public.get_public_traffic_report_v2'::regproc;
  body text := pg_get_functiondef(target);
begin
  if position('comparison_dimensions as (' in body) > 0 then return; end if;
  body := replace(body, $old$if p_payload_scope not in ('full', 'timeline', 'dimensions') then$old$, $new$if p_payload_scope not in ('full', 'summary', 'timeline', 'dimensions', 'version')
     and p_payload_scope !~ '^regular:([0-9]|1[0-9]|2[0-3])$' then$new$);
  body := replace(body, $old$  select bounds.min_ops_date, bounds.max_ops_date$old$, $new$  if p_payload_scope = 'version' then
    return jsonb_build_object('contract_version', p_contract_version,
      'source_watermark', v_source_watermark, 'data_version', v_data_version,
      'source_mode', case when v_fallback then 'snapshot-fallback' else 'live' end,
      'projection_refreshed_at', v_snapshot_at, 'business_date', v_latest_completed + 1);
  end if;
  select bounds.min_ops_date, bounds.max_ops_date$new$);
  body := replace(body, $old$  with aircraft_map as materialized ($old$, $new$  with covered_days as materialized (
    select distinct d::date as ops_date
    from reporting.public_traffic_coverage c
    cross join lateral generate_series(greatest(c.from_date, v_scan_from),
      least(c.to_date, v_scan_to), interval '1 day') d
    where c.status = 'complete' and c.to_date >= v_scan_from and c.from_date <= v_scan_to
  ), aircraft_map as materialized ($new$);
  body := replace(body, $old$          and exists (
            select 1
            from reporting.public_traffic_coverage accepted_coverage
            where accepted_coverage.status = 'complete'
              and legs.ops_date between accepted_coverage.from_date and accepted_coverage.to_date
          )$old$, $new$          and covered.ops_date is not null$new$);
  body := replace(body, $old$    from reporting.canonical_flight_legs legs$old$, $new$    from reporting.canonical_flight_legs legs
    left join covered_days covered on covered.ops_date = legs.ops_date$new$);
  body := replace(body, $old$    where legs.ops_date between v_scan_from and v_scan_to$old$, $new$    where (legs.ops_date between v_from_date and v_to_date
       or legs.ops_date between v_comparison_from and v_comparison_to)
      and (p_payload_scope not like 'regular:%' or
        (case when p_time_basis = 'utc' then (legs.local_minutes + 1020) % 1440 else legs.local_minutes end) / 60
          = nullif(split_part(p_payload_scope, ':', 2), '')::integer)$new$);
  body := replace(body, $old$    where p_payload_scope in ('full', 'timeline')$old$, $new$    where p_payload_scope in ('full', 'summary', 'timeline')$new$);
  body := replace(body, $old$  ), dimension_grouped as (
    select dimensions.dimension, dimensions.label,
      count(*)::integer as flights,
      count(*) filter (where rows.type = 'A')::integer as arrivals,
      count(*) filter (where rows.type = 'D')::integer as departures,
      case when count(*) filter (where rows.is_due and rows.pax is not null) > 0
        then sum(rows.pax) filter (where rows.is_due and rows.pax is not null)::bigint end as reported_pax,
      count(*) filter (where rows.is_due and rows.pax is not null)::integer as reported_legs,
      count(*) filter (where rows.is_due)::integer as due_legs,
      count(*) filter (where rows.is_due and rows.pax is null)::integer as missing_due_legs,
      count(*) filter (where rows.is_due and rows.pax = 0)::integer as true_zero_reported_legs
    from current_rows rows
    cross join lateral (values
      ('airline'::text, rows.airline),
      ('route'::text, rows.route),
      ('country'::text, rows.country),
      ('aircraft_group'::text, rows.aircraft_group),
      ('flight_category'::text, rows.flight_category)
    ) dimensions(dimension, label)
    where p_payload_scope in ('full', 'dimensions')
    group by dimensions.dimension, dimensions.label
  ), dimension_totals as (
    select dimension, sum(flights)::numeric as flights,
      sum(reported_pax) filter (where reported_pax is not null)::numeric as reported_pax
    from dimension_grouped group by dimension
  ), dimension_rows as (
    select grouped.*,
      grouped.flights::numeric / nullif(totals.flights, 0) as flight_share,
      grouped.reported_pax::numeric / nullif(totals.reported_pax, 0) as pax_share,
      row_number() over (partition by grouped.dimension order by grouped.flights desc, grouped.label) as row_rank
    from dimension_grouped grouped join dimension_totals totals using (dimension)$old$, $new$  ), dimension_grouped as (
    select rows.is_comparison, dimensions.dimension, dimensions.label,
      count(*)::integer as flights,
      count(*) filter (where rows.type = 'A')::integer as arrivals,
      count(*) filter (where rows.type = 'D')::integer as departures,
      case when count(*) filter (where rows.is_due and rows.pax is not null) > 0
        then sum(rows.pax) filter (where rows.is_due and rows.pax is not null)::bigint end as reported_pax,
      count(*) filter (where rows.is_due and rows.pax is not null)::integer as reported_legs,
      count(*) filter (where rows.is_due)::integer as due_legs,
      count(*) filter (where rows.is_due and rows.pax is null)::integer as missing_due_legs,
      count(*) filter (where rows.is_due and rows.pax = 0)::integer as true_zero_reported_legs
    from (
      select false as is_comparison, current_rows.* from current_rows
      union all
      select true, comparison_rows.* from comparison_rows where p_payload_scope = 'summary'
    ) rows
    cross join lateral (values
      ('airline'::text, rows.airline),
      ('route'::text, rows.route),
      ('country'::text, rows.country),
      ('aircraft_group'::text, rows.aircraft_group),
      ('flight_category'::text, rows.flight_category)
    ) dimensions(dimension, label)
    where p_payload_scope in ('full', 'summary', 'dimensions')
      and (not rows.is_comparison or dimensions.dimension in ('airline','route','country'))
    group by rows.is_comparison, dimensions.dimension, dimensions.label
  ), dimension_totals as (
    select is_comparison, dimension, sum(flights)::numeric as flights,
      sum(reported_pax) filter (where reported_pax is not null)::numeric as reported_pax
    from dimension_grouped group by is_comparison, dimension
  ), ranked_dimensions as (
    select grouped.*,
      grouped.flights::numeric / nullif(totals.flights, 0) as flight_share,
      grouped.reported_pax::numeric / nullif(totals.reported_pax, 0) as pax_share,
      row_number() over (partition by grouped.is_comparison, grouped.dimension order by grouped.flights desc, grouped.label) as row_rank
    from dimension_grouped grouped join dimension_totals totals using (is_comparison, dimension)
  ), dimension_rows as (
    select * from ranked_dimensions where not is_comparison
  ), comparison_dimensions as (
    select dimension, jsonb_agg((to_jsonb(d) - 'is_comparison' - 'row_rank') || jsonb_build_object(
      'key', lower(label), 'status', case when due_legs = 0 then 'future'
        when missing_due_legs > 0 then 'partial' else 'complete' end) order by row_rank) as items
    from ranked_dimensions d where is_comparison and row_rank <= 732 group by dimension$new$);
  body := replace(body, $old$    'dimensions', jsonb_build_object($old$, $new$    'comparison_dimensions', coalesce((select jsonb_object_agg(dimension, items) from comparison_dimensions), '{}'::jsonb),
    'dimensions_truncated', exists(select from ranked_dimensions where dimension in ('airline','route','country') and row_rank > 732),
    'dimensions', jsonb_build_object($new$);
  body := replace(body, $old$    where p_payload_scope = 'full'
      and flight_number <> ''$old$, $new$    where (p_payload_scope in ('full') or p_payload_scope like 'regular:%')
      and flight_number <> ''$new$);
  body := replace(body, $old$where p_payload_scope = 'full'$old$, $new$where p_payload_scope in ('full', 'summary')$new$);
  execute body;
  if position('comparison_dimensions as (' in pg_get_functiondef(target)) = 0 then raise exception 'Unexpected traffic v2 definition'; end if;
end;
$migration$;
notify pgrst, 'reload schema';
commit;
