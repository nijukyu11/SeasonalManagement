begin;
set local lock_timeout='4s';
-- Preserve leading zeros and suffixes. Remove at most one matching airline prefix.
create function public.publish_teams_key(f jsonb) returns text language sql immutable parallel safe set search_path=pg_catalog as $$
  select carrier||':'||case when starts_with(num,carrier) then substr(num,length(carrier)+1) else num end||':'||(f->>'type')
  from (select upper(btrim(f->>'airline')) carrier,regexp_replace(upper(f->>'flightNumber'),'[[:space:]]','','g') num) n
$$;
revoke all on function public.publish_teams_key(jsonb) from public,anon,authenticated,service_role;

create function public.read_publish_teams(p_version_id uuid,p_base_version_id uuid,p_attempt_id uuid)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  v public.seasonal_publish_versions; b public.seasonal_publish_versions;
  result jsonb; initial boolean := p_base_version_id is null;
begin
  select s.* into strict v from public.seasonal_publish_versions s join public.publish_teams_deliveries d using(version_id)
    where s.version_id=p_version_id and d.attempt_id=p_attempt_id and d.status='sending' and d.lease_until>now()
      and d.base_version_id is not distinct from p_base_version_id and d.parts is null;
  select * into b from public.seasonal_publish_versions where season_id=v.season_id and publish_sequence<v.publish_sequence
    order by publish_sequence desc limit 1;
  if b.version_id is distinct from p_base_version_id or exists(
    select from public.seasonal_publish_diff_entries where version_id=v.version_id and base_version_id is distinct from b.version_id
  ) then raise exception 'Conflicting Teams base version'; end if;
  if exists(
    select from public.seasonal_publish_versions x left join public.seasonal_publish_snapshots s using(version_id)
    where x.version_id in (b.version_id,v.version_id) and (s.version_id is null or s.checksum<>x.snapshot_checksum
      or s.flight_count<>x.total_flight_count or jsonb_typeof(s.snapshot_payload->'flights') is distinct from 'array')
  ) then raise exception 'Missing or inconsistent Teams snapshot'; end if;

  -- A single MVCC view: aggregate before filtering. Only the affected calendars
  -- and their linked occurrences cross the RPC boundary, never the full plans.
  with changes as materialized (
    select change_type,changed_fields,before_state,after_state from public.seasonal_publish_diff_entries
    where not initial and version_id=v.version_id
  ), keys as (
    select distinct public.publish_teams_key(f) as k from changes
    cross join lateral (values(before_state),(after_state)) states(f) where f is not null
  ), legs as materialized (
    select s.version_id=v.version_id as current_plan,coalesce(nullif(f->>'scheduledDate',''),f->>'date')::date as day,
      public.publish_teams_key(f) k, upper(btrim(f->>'airline')) airline,
      case when not initial then f->>'draftId' end id,case when not initial then f->>'linkedDraftId' end mate,
      case when not initial then f end state
    from public.seasonal_publish_snapshots s cross join lateral jsonb_array_elements(s.snapshot_payload->'flights') f
    where s.version_id in (v.version_id,b.version_id) and f->>'status'='active'
  ), selected as materialized (
    select current_plan,id,mate from legs join keys using(k)
  ), relevant as (
    select current_plan,id from selected union select current_plan,mate from selected where mate is not null
  ), months as (
    select to_char(day,'YYYY-MM') as month,case when not initial then count(*) filter(where not current_plan) end as before,
      count(*) filter(where current_plan) as after from legs group by 1
  ), carriers as (
    select airline,count(distinct k) designators,count(*) movements from legs where initial group by airline
  ), calendar as (
    select current_plan,id,mate,k,day,state->>'flightNumber' as number,airline,state->>'type' as side,
      state->>'operationalDate' as "operationalDate",state->>'route' as route,state->>'aircraft' as aircraft,
      coalesce(nullif(state->>'schedule',''),state->>'scheduledTime') as schedule,
      state->>'linkType' as "linkType",state->>'pairAnchorDate' as "pairAnchorDate",state->>'category' as category
    from legs join relevant using(current_plan,id)
  ) select jsonb_build_object(
    'months',coalesce((select jsonb_agg(m order by month) from months m),'[]'),
    'carriers',coalesce((select jsonb_agg(c order by airline) from carriers c),'[]'),
    'calendar',coalesce((select jsonb_agg(c order by current_plan,k,day,id) from calendar c),'[]'),
    'changes',coalesce((select jsonb_agg(jsonb_build_object('kind',change_type,'fields',changed_fields,
      'beforeId',before_state->>'draftId','afterId',after_state->>'draftId',
      'attributes',case when change_type='modified' then (select jsonb_object_agg(field,jsonb_build_array(before_state->field,after_state->field))
        from unnest(changed_fields) field where field=any(array['bhs','checkInAllocationMode','checkInStart','checkInEnd','counters',
          'checkinWindows','gate','stand','carousel','pax','codeShares','ghs','requestStatusCode','intDomInd','mct','fb','lb'])) end)
      order by before_state->>'draftId',after_state->>'draftId') from changes),'[]'),
    'valid',(select count(*) filter(where current_plan)=v.total_flight_count and count(*) filter(where not current_plan)=coalesce(b.total_flight_count,0)
      and count(day)=count(*) and count(k)=count(*) and (initial or count(id)=count(*)) from legs)
  ) into result;
  if not (result->>'valid')::boolean or (not initial and jsonb_array_length(result->'changes')<>v.added_count+v.modified_count+v.removed_count) then
    raise exception 'Incomplete Teams comparison';
  end if;
  return (result-'valid') || jsonb_build_object('versionId',v.version_id,'versionTag',v.version_tag,'firstPublish',initial,
    'publishedAt',v.published_at,'publishNotes',v.publish_notes,'rangeStart',v.range_start,'rangeEnd',v.range_end,
    'total',v.total_flight_count,
    -- Use the authority snapshot at publication, not today's ownership or the scheduled month.
    'skippedChangedDays',case when v.skipped_days = '[]'::jsonb then 0 else (
      select count(distinct op.day) from public.seasonal_publish_diff_entries d
      cross join lateral (values (d.before_state),(d.after_state)) as states(f)
      cross join lateral (select coalesce(nullif(f->>'operationalDate',''),to_char(d.operational_date,'YYYY-MM-DD')) as day) op
      where d.version_id=v.version_id and f is not null and v.skipped_days ? op.day
    ) end,
    'base',case when not initial then jsonb_build_object('versionId',b.version_id,'versionTag',b.version_tag,
      'publishedAt',b.published_at,'rangeStart',b.range_start,'rangeEnd',b.range_end,'total',b.total_flight_count) end,
    'publisherName',(select coalesce(raw_user_meta_data->>'name',raw_user_meta_data->>'full_name') from auth.users where id=v.published_by),
    'patterns',case when initial then '[]'::jsonb else public.get_publish_pattern_summary(v.version_tag,v.version_id)->'patterns' end);
end $$;
revoke all on function public.read_publish_teams(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_publish_teams(uuid,uuid,uuid) to service_role;
commit;
