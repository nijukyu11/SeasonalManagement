begin;
set local lock_timeout = '5s';
create table public.operational_checkin_layout_counters (like public.operational_checkin_counters including defaults including constraints including indexes, check (starts_with(id, 'dated-counter_')));
alter table public.operational_checkin_layout_counters enable row level security;
revoke all on public.operational_checkin_layout_counters from public, anon, authenticated;
grant select, insert, update, delete on public.operational_checkin_layout_counters to authenticated;
create policy layout_catalog_operator on public.operational_checkin_layout_counters for all to authenticated using (public.is_app_operator()) with check (public.is_app_operator());
create trigger operational_workspace_revision_catalog after insert or update or delete or truncate on public.operational_checkin_layout_counters for each statement execute function public.bump_operational_workspace_revision_v1();
create view public.operational_checkin_all_counters with (security_invoker=true) as
select id,label,enabled,sort_order,created_at,updated_at from public.operational_checkin_counters
union all select id,label,enabled,sort_order,created_at,updated_at from public.operational_checkin_layout_counters;
revoke all on public.operational_checkin_all_counters from public, anon, authenticated;
grant select on public.operational_checkin_all_counters to authenticated;
notify pgrst, 'reload schema';
commit;
