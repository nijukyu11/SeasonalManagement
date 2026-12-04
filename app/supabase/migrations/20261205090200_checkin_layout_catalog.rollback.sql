begin;
set local lock_timeout = '5s';
do $$ begin
  if exists (select 1 from public.operational_checkin_layout_counters) then raise exception 'Remove dated counter data before reverting the catalog'; end if;
end $$;
drop view public.operational_checkin_all_counters;
drop table public.operational_checkin_layout_counters;
notify pgrst, 'reload schema';
commit;
