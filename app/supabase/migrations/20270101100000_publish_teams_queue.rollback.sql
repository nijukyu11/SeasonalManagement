begin;
set local lock_timeout='4s';
lock table public.publish_teams_deliveries in access exclusive mode;
do $$ begin
  if exists(select from public.publish_teams_deliveries where status in ('sending','uncertain','partial')
    or resolutions<>'[]' or next_attempt_at>now() or (parts is not null and status='failed')) then
    raise exception 'Reconcile Teams work and preserve audit history before rollback';
  end if;
end $$;
drop function public.publish_teams_alert();
drop function public.resolve_publish_teams_uncertain(uuid,integer,uuid,text,text);
drop function public.advance_publish_teams(uuid,uuid,integer,text,jsonb,integer,integer);
drop function public.publish_teams_head();
alter table public.publish_teams_deliveries
  drop constraint publish_teams_deliveries_status_check,
  add check (status in ('pending','sending','accepted','failed','uncertain')),
  drop column base_version_id, drop column attempt_id, drop column lease_until,
  drop column post_started_at, drop column next_attempt_at, drop column progress_at,
  drop column step, drop column next_part_index, drop column retry_count, drop column parts, drop column resolutions;
drop index public.publish_teams_active;
grant update(status,http_status) on public.publish_teams_deliveries to service_role;
create or replace function public.claim_publish_teams() returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  job record;
begin
  select d.version_id, v.version_tag into job from public.publish_teams_deliveries d
    join public.seasonal_publish_versions v using(version_id)
    where d.status='pending' order by d.queued_at, v.publish_sequence limit 1 for update of d skip locked;
  if not found then return null; end if;
  update public.publish_teams_deliveries set status='sending', attempted_at=now(), http_status=null where version_id=job.version_id;
  return public.get_publish_pattern_summary(job.version_tag, job.version_id);
end;
$$;
commit;
