begin;
set local lock_timeout = '15s';
create table public.publish_teams_deliveries (
  version_id uuid primary key references public.seasonal_publish_versions(version_id),
  queued_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending','sending','accepted','failed','uncertain')),
  attempted_at timestamptz,
  http_status integer
);
alter table public.publish_teams_deliveries enable row level security;
revoke all on public.publish_teams_deliveries from public, anon, authenticated, service_role;
grant select, update(status,http_status) on public.publish_teams_deliveries to service_role;
create index publish_teams_pending on public.publish_teams_deliveries(queued_at) where status='pending';

create function public.enqueue_publish_teams() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  insert into public.publish_teams_deliveries(version_id) values(new.version_id);
  return new;
end;
$$;
revoke all on function public.enqueue_publish_teams() from public, anon, authenticated;
create trigger enqueue_publish_teams after insert on public.seasonal_publish_versions
  for each row execute function public.enqueue_publish_teams();

-- Build the summary in the claim transaction: a query error leaves the job pending.
create function public.claim_publish_teams() returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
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
revoke all on function public.claim_publish_teams() from public, anon, authenticated;
grant execute on function public.claim_publish_teams() to service_role;
commit;
