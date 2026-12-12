begin;
set local lock_timeout='3s';
set local statement_timeout='15s';

create or replace function public.get_seasonal_schedule_changes_v1(
  p_version_id uuid default null, p_season_id text default null,
  p_base_version_id uuid default null, p_expected_epoch text default null,
  p_expected_revision bigint default null
) returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, public as $$
declare
  target public.seasonal_publish_versions%rowtype;
  base public.seasonal_publish_versions%rowtype;
  workspace public.seasonal_draft_workspace%rowtype;
  season text := p_season_id;
  prior jsonb := '{}'::jsonb;
  current_plan jsonb;
  committed_id uuid;
  result jsonb;
begin
  if auth.uid() is null or public.app_operator_has_permission('seasonal.read') is not true then
    raise exception 'seasonal.read permission required' using errcode='42501';
  end if;
  if num_nonnulls(p_season_id,p_version_id) <> 1 then
    raise exception 'Expected either version or draft season' using errcode='22023';
  end if;
  if p_version_id is not null then
    select * into strict target from public.seasonal_publish_versions where version_id=p_version_id;
    season := target.season_id;
    select snapshot_payload into strict current_plan from public.seasonal_publish_snapshots where version_id=p_version_id;
  else
    select * into strict workspace from public.seasonal_draft_workspace where season_id=season;
    if workspace.epoch::text <> nullif(btrim(p_expected_epoch),'') or workspace.revision <> p_expected_revision then
      raise exception 'snapshot_changed: draft epoch or revision conflict' using errcode='40001';
    end if;
  end if;
  if p_base_version_id is not null then
    select * into strict base from public.seasonal_publish_versions where version_id=p_base_version_id;
    if base.season_id <> season then
      raise exception 'Cannot compare versions across different seasons' using errcode='22023';
    end if;
  else
    select * into base from public.seasonal_publish_versions
      where season_id=season and (p_version_id is null or publish_sequence < target.publish_sequence)
      order by publish_sequence desc limit 1;
  end if;
  result := jsonb_build_object(
    'baseVersion',case when base.version_id is not null then jsonb_build_object('versionId',base.version_id,
      'versionTag',base.version_tag,'publishedAt',base.published_at,'notes',base.publish_notes) end,
    'version',jsonb_build_object('versionId',coalesce(target.version_id::text,'draft'),
      'versionTag',coalesce(target.version_tag,'Bản nháp'),'publishedAt',target.published_at,'notes',target.publish_notes,
      'epoch',workspace.epoch,'revision',workspace.revision::text));
  if p_version_id is null then
    -- A matching committed workspace is also a valid source when comparing
    -- the draft to an older base. Keep the draft metadata in either case.
    select v.version_id into committed_id
    from public.seasonal_publish_previews p
    join public.seasonal_publish_versions v on v.season_id=p.season_id
      and p.result->>'versionId'=v.version_id::text and p.draft_checksum=v.snapshot_checksum
    where p.season_id=season and p.status='committed'
      and p.draft_epoch=workspace.epoch and p.draft_revision=workspace.revision
    order by (v.version_id=base.version_id) desc, v.publish_sequence desc limit 1;
    if committed_id=base.version_id then
      return result || jsonb_build_object('schedule','[]'::jsonb);
    elsif committed_id is not null then
      select snapshot_payload into current_plan from public.seasonal_publish_snapshots
      where version_id=committed_id;
    end if;
    if current_plan is null then
      -- seasonal_planning_diff_v1 consumes only active flights on both sides.
      -- Filter before serialization. Prior active IDs absent here remain removals.
      select jsonb_build_object('flights',coalesce(jsonb_agg(
        public.seasonal_draft_planning_state_v1(d)), '[]'::jsonb)) into current_plan
      from public.seasonal_flight_drafts d where d.season_id=season and d.status='active';
    end if;
  end if;
  if base.version_id is not null then
    select snapshot_payload into strict prior from public.seasonal_publish_snapshots where version_id=base.version_id;
  end if;

  with legs as materialized (
    select change_type kind, before_state b, after_state a,
      coalesce(after_state,before_state) f,
      coalesce(after_state->>'scheduledDate',after_state->>'date',before_state->>'scheduledDate',before_state->>'date')::date as day,
      changed_fields fields
    from public.seasonal_planning_diff_v1(prior,current_plan)
    where change_type in ('added','removed','modified','unchanged')
  ), changed_keys as materialized (
    -- An occurrence ID cannot identify other dates. Retain candidate calendars
    -- for either side; the client separates route/time, aircraft and pairing.
    select distinct jsonb_build_array(s->'airline',s->'flightNumber',s->'type') as key
    from legs cross join lateral (values (b),(a)) sides(s)
    where kind <> 'unchanged' and s is not null
  ), linked as (
    -- Require reciprocal links on every applicable side of the comparison.
    select l.*, r.f mate, r.day mate_day, r.b mate_before, r.a mate_after, r.fields mate_fields
    from legs l left join legs r on r.kind=l.kind and r.f->>'draftId'=l.f->>'linkedDraftId'
      and l.f->>'draftId'=r.f->>'linkedDraftId' and l.f->>'type'<>r.f->>'type'
      and (l.b is null or (l.b->>'draftId'=r.b->>'linkedDraftId' and r.b->>'draftId'=l.b->>'linkedDraftId'
        and l.b->>'type'=l.f->>'type' and r.b->>'type'=r.f->>'type'))
      and case when l.f->>'type'='A' then r.day-l.day else l.day-r.day end between 0 and 1
  ), units as (
    select kind,day,jsonb_agg(jsonb_build_object(
      'before', case when b0 is not null then jsonb_strip_nulls(b0 - ignored) end,
      'after', case when a0 is not null then jsonb_strip_nulls(a0 - ignored) end,
      'offset', d-day,
      'shift', coalesce(a0->>'scheduledDate',a0->>'date')::date-coalesce(b0->>'scheduledDate',b0->>'date')::date,
      'opsShift', (a0->>'operationalDate')::date-(b0->>'operationalDate')::date,
      'linkChanged', 'linkedDraftId'=any(changes)
    ) order by pos) legs
    from linked cross join lateral (values (1,b,a,day,fields),(2,mate_before,mate_after,mate_day,mate_fields)) v(pos,b0,a0,d,changes)
    cross join (select array['draftId','linkedDraftId','turnaroundId','flightSeriesId','date','scheduledDate','operationalDate',
      'dayOfWeek','pairAnchorDate','sourceRowIndex','linkedSourceRowIndex','sourceImportBatchId','sourceImportStagingRowIndex',
      'sourceFileHash','supersedesDraftId','action','status','sourceSide','sourceKind','rawFlightNumber'] ignored) k
    -- Filter only after pairing: never turn the surviving half into a single.
    where (mate is null or f->>'type'='A') and d is not null
      and (kind <> 'unchanged' or
        jsonb_build_array(f->'airline',f->'flightNumber',f->'type') in (select key from changed_keys))
    group by kind,day,f->>'draftId'
  ), groups as (
    select kind,legs,array_agg(day order by day) dates from units group by kind,legs
  )
  select result || jsonb_build_object('schedule',coalesce(jsonb_agg(to_jsonb(g)),'[]'::jsonb)) into result from groups g;
  return result;
end;
$$;
notify pgrst, 'reload schema';
commit;
