begin;
set local lock_timeout = '15s';

-- Tags are unique per season only. Workers always supply the version UUID.
create or replace function public.get_publish_pattern_summary(p_version_tag text, p_version_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, public as $$
declare
  v public.seasonal_publish_versions%rowtype;
  patterns jsonb;
  first_publish boolean;
begin
  select * into strict v from public.seasonal_publish_versions
    where version_tag = p_version_tag and (p_version_id is null or version_id = p_version_id);
  select not exists (select from public.seasonal_publish_versions
    where season_id = v.season_id and publish_sequence < v.publish_sequence) into first_publish;

  if not first_publish then
    with diff as (
      select airline, flight_number, side, change_type, operational_date,
        coalesce(after_state->>'route', before_state->>'route') as route,
        (array['Mon','Tue','Wed','Thu','Fri','Sat','Sun'])[extract(isodow from operational_date)::int] as dow,
        left(coalesce(nullif(before_state->>'schedule',''),before_state->>'scheduled_time'),5) as old_time,
        left(coalesce(nullif(after_state->>'schedule',''),after_state->>'scheduled_time'),5) as new_time
      from public.seasonal_publish_diff_entries where version_id = v.version_id
    ), grouped as (
      select airline, flight_number, side, route,
        count(*) filter (where change_type='added') as added,
        count(*) filter (where change_type='removed') as removed,
        count(*) filter (where change_type='modified') as modified,
        string_agg(distinct dow, ',') filter (where change_type='removed') as old_days,
        string_agg(distinct dow, ',') filter (where change_type='added') as new_days,
        string_agg(distinct old_time || ' → ' || new_time, ', ') filter (where change_type='modified' and old_time <> new_time) as times,
        min(operational_date) filter (where change_type='added') as a1,
        max(operational_date) filter (where change_type='added') as a2,
        min(operational_date) filter (where change_type='removed') as r1,
        max(operational_date) filter (where change_type='removed') as r2,
        min(operational_date) filter (where change_type='modified') as m1,
        max(operational_date) filter (where change_type='modified') as m2
      from diff group by airline, flight_number, side, route
    )
    select jsonb_agg(jsonb_build_object(
      'flight', case when starts_with(flight_number, airline) then flight_number else airline || flight_number end,
      'side', side, 'route', route,
      'pattern', case when added>0 and removed>0 then 'FREQ_CHANGE' when modified>0 then 'MODIFIED'
                      when added>0 then 'NEW' else 'REMOVED' end,
      'addedDays', added, 'removedDays', removed, 'modifiedDays', modified,
      'oldDayPattern', old_days, 'newDayPattern', new_days, 'timeChange', times,
      'newDateRange', to_char(a1,'DD/MM/YYYY') || ' – ' || to_char(a2,'DD/MM/YYYY'),
      'oldDateRange', to_char(r1,'DD/MM/YYYY') || ' – ' || to_char(r2,'DD/MM/YYYY'),
      'modifiedDateRange', to_char(m1,'DD/MM/YYYY') || ' – ' || to_char(m2,'DD/MM/YYYY')
    ) order by (added>0 and removed>0) desc, (added+removed+modified) desc, airline, flight_number, side, route)
    into patterns from grouped;
  end if;

  return jsonb_build_object(
    'versionTag', v.version_tag, 'seasonCode', v.season_code, 'seasonId', v.season_id, 'versionId', v.version_id,
    'publishSequence', v.publish_sequence, 'publishKind', v.publish_kind, 'firstPublish', first_publish,
    'publishedAt', v.published_at, 'publishedBy', v.published_by, 'publishNotes', v.publish_notes,
    'publisherName', (select coalesce(raw_user_meta_data->>'name',raw_user_meta_data->>'full_name') from auth.users where id=v.published_by),
    'rangeStart', v.range_start, 'rangeEnd', v.range_end,
    'counts', jsonb_build_object('total', v.total_flight_count, 'added', v.added_count, 'modified', v.modified_count,
      'removed', v.removed_count, 'unchanged', v.unchanged_count, 'skippedDays', v.skipped_day_count),
    'patterns', coalesce(patterns,'[]'::jsonb));
end;
$$;
revoke all on function public.get_publish_pattern_summary(text,uuid) from public, anon, authenticated;
grant execute on function public.get_publish_pattern_summary(text,uuid) to service_role;
commit;
