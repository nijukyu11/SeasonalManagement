begin;
set local lock_timeout='4s';
-- One configured Workflows channel. Stop the old timer before switching RPC contracts.
lock table public.publish_teams_deliveries in access exclusive mode;
do $$ begin
  if exists(select from public.publish_teams_deliveries where status in ('sending','uncertain')) then
    raise exception 'Reconcile in-flight Teams deliveries before upgrading';
  end if;
end $$;
alter table public.publish_teams_deliveries
  drop constraint publish_teams_deliveries_status_check,
  add check(status in ('pending','sending','partial','accepted','failed','uncertain')),
  add column base_version_id uuid references public.seasonal_publish_versions(version_id),
  add column attempt_id uuid, add column lease_until timestamptz,
  add column post_started_at timestamptz, add column next_attempt_at timestamptz,
  add column progress_at timestamptz, add column step text,
  add column next_part_index integer not null default 1,
  add column retry_count integer not null default 0,
  add column parts jsonb, add column resolutions jsonb not null default '[]';
revoke update(status,http_status) on public.publish_teams_deliveries from service_role;
create index publish_teams_active on public.publish_teams_deliveries(queued_at)
  where status in ('sending','partial','uncertain');

-- All callers use the same transaction lock, never across the network. Active work
-- takes precedence even if another transaction commits an older pending timestamp.
create function public.publish_teams_head() returns uuid language sql stable set search_path=pg_catalog as $$
  select d.version_id from public.publish_teams_deliveries d join public.seasonal_publish_versions v using(version_id)
  where d.status in ('sending','partial','uncertain','pending')
  order by d.status='pending',d.queued_at,v.publish_sequence limit 1
$$;
revoke all on function public.publish_teams_head() from public,anon,authenticated,service_role;

create or replace function public.claim_publish_teams() returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  j public.publish_teams_deliveries; t timestamptz := clock_timestamp();
begin
  if not pg_try_advisory_xact_lock(hashtextextended('publish-teams-channel',0)) then return null; end if;
  select * into j from public.publish_teams_deliveries where version_id=public.publish_teams_head() for update;
  if not found or j.status='uncertain' or j.lease_until>t then return null; end if;
  if j.status='sending' and j.post_started_at is not null then
    update public.publish_teams_deliveries set status='uncertain',step='expired_post',lease_until=null where version_id=j.version_id;
    return null;
  end if;
  if exists(select from public.publish_teams_deliveries where next_attempt_at>t) then return null; end if;
  if j.status='pending' then
    select b.version_id into j.base_version_id from public.seasonal_publish_versions v
      join public.seasonal_publish_versions b on b.season_id=v.season_id and b.publish_sequence<v.publish_sequence
      where v.version_id=j.version_id order by b.publish_sequence desc limit 1;
  end if;
  update public.publish_teams_deliveries set status='sending',attempted_at=t,attempt_id=gen_random_uuid(),
    base_version_id=j.base_version_id,lease_until=t+interval '60 seconds',http_status=null,
    step=case when parts is null then 'read' else 'resume' end
    where version_id=j.version_id returning * into j;
  return jsonb_build_object('versionId',j.version_id,'baseVersionId',j.base_version_id,'attemptId',j.attempt_id,
    'partIndex',j.next_part_index,'part',j.parts->(j.next_part_index-1));
end $$;

-- Save the immutable batch and mark the outbound request in one short commit.
create function public.advance_publish_teams(p_version_id uuid,p_attempt_id uuid,p_part_index integer,
  p_action text,p_parts jsonb default null,p_http integer default null,p_retry_seconds integer default null)
returns text language plpgsql security definer set search_path=pg_catalog as $$
declare
  j public.publish_teams_deliveries; t timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('publish-teams-channel',0));
  select * into strict j from public.publish_teams_deliveries where version_id=p_version_id and status='sending'
    and attempt_id=p_attempt_id and next_part_index=p_part_index for update;
  t:=clock_timestamp();
  if j.lease_until<=t then raise exception 'Expired Teams lease'; end if;
  if j.post_started_at is null then
    if p_parts is not null then
      if j.parts is not null or jsonb_typeof(p_parts)<>'array' or jsonb_array_length(p_parts)=0 or
        exists(select from jsonb_array_elements(p_parts) x where jsonb_typeof(x)<>'object') then
        raise exception 'Invalid Teams batch';
      end if;
      j.parts:=p_parts;
    end if;
    if p_action='post' and j.parts is not null and j.lease_until>t+interval '15 seconds' then
      j.post_started_at:=t;
      j.next_attempt_at:=t+interval '15 seconds';
    elsif p_action='pause' then j.status:='partial';
    elsif p_action in ('read_failed','render_failed') and j.parts is null then j.status:='failed';
    else raise exception 'Invalid pre-POST transition'; end if;
  elsif p_action='result' then
    j.http_status:=p_http;
    if p_http between 200 and 299 then
      j.status:=case when p_part_index=jsonb_array_length(j.parts) then 'accepted' else 'partial' end;
      j.next_part_index:=p_part_index+1; j.retry_count:=0; j.progress_at:=t;
    elsif p_http=429 then
      j.next_attempt_at:=t+make_interval(secs=>greatest(15,coalesce(p_retry_seconds,30 << least(j.retry_count,2))));
      j.retry_count:=j.retry_count+1;
      j.status:=case when j.retry_count>3 then 'failed' else 'partial' end;
    elsif p_http between 400 and 499 and p_http<>408 then j.status:='failed';
    else j.status:='uncertain'; end if;
    if j.status<>'uncertain' then j.post_started_at:=null; end if;
  else raise exception 'Teams POST already started'; end if;
  update public.publish_teams_deliveries set status=j.status,step=p_action,http_status=j.http_status,
    post_started_at=j.post_started_at,lease_until=case when j.status='sending' then j.lease_until end,
    next_attempt_at=j.next_attempt_at,retry_count=j.retry_count,progress_at=case when j.status='failed' then t else j.progress_at end,
    next_part_index=j.next_part_index,parts=coalesce(parts,p_parts) where version_id=p_version_id;
  return j.status;
end $$;
revoke all on function public.advance_publish_teams(uuid,uuid,integer,text,jsonb,integer,integer) from public,anon,authenticated;
grant execute on function public.advance_publish_teams(uuid,uuid,integer,text,jsonb,integer,integer) to service_role;

-- Operator-only SQL, not a service-role endpoint. Keep the audit with the delivery.
create function public.resolve_publish_teams_uncertain(p_version_id uuid,p_part_index integer,p_attempt_id uuid,p_decision text,p_reason text)
returns text language plpgsql set search_path=pg_catalog as $$
declare result text;
begin
  if p_decision is null or p_decision not in ('advance','retry','fail') or nullif(btrim(p_reason),'') is null then
    raise exception 'Decision and Workflows evidence required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('publish-teams-channel',0));
  update public.publish_teams_deliveries set
    resolutions=resolutions||jsonb_build_object('actor',session_user,'at',clock_timestamp(),'part',p_part_index,
      'attempt',p_attempt_id,'decision',p_decision,'reason',p_reason),
    status=case when p_decision='fail' then 'failed' when p_decision='advance' and next_part_index=jsonb_array_length(parts) then 'accepted' else 'partial' end,
    next_part_index=next_part_index+(p_decision='advance')::int,step=p_decision,post_started_at=null,
    progress_at=case when p_decision='retry' then progress_at else clock_timestamp() end,
    retry_count=case when p_decision='advance' then 0 else retry_count end
  where version_id=p_version_id and version_id=public.publish_teams_head() and next_part_index=p_part_index
    and attempt_id=p_attempt_id and status='uncertain' returning status into strict result;
  return result;
end $$;
revoke all on function public.resolve_publish_teams_uncertain(uuid,integer,uuid,text,text) from public,anon,authenticated,service_role;

create function public.publish_teams_alert() returns jsonb language sql stable security definer set search_path=pg_catalog as $$
  with head as (
    select d.*,greatest(d.queued_at,d.progress_at,(select max(progress_at) from public.publish_teams_deliveries
      where status in ('accepted','failed'))) as since from public.publish_teams_deliveries d
    where version_id=public.publish_teams_head()
  ), incidents as (
    select version_id,next_part_index,step,since,attempt_id,
      case when status='uncertain' or (post_started_at is not null and lease_until<=now()) then 'uncertain' else 'stalled' end as kind
    from head where status='uncertain' or (post_started_at is not null and lease_until<=now()) or since<=now()-interval '15 minutes'
    union all
    select version_id,next_part_index,step,progress_at,attempt_id,'failed' from public.publish_teams_deliveries
      where status='failed' and progress_at>=now()-interval '15 minutes'
  ) select coalesce(jsonb_agg(jsonb_build_object('versionId',version_id,'partIndex',next_part_index,'step',step,
      'status',kind,'incident',case when kind='stalled' then since::text else attempt_id::text end,
      'waitSeconds',floor(extract(epoch from now()-since))) order by since),'[]') from incidents
$$;
revoke all on function public.publish_teams_alert() from public,anon,authenticated;
grant execute on function public.publish_teams_alert() to service_role;
commit;
