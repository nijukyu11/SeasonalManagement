begin;
drop trigger if exists enqueue_publish_teams on public.seasonal_publish_versions;
drop function if exists public.enqueue_publish_teams();
drop function if exists public.claim_publish_teams();
drop table if exists public.publish_teams_deliveries;
commit;
