begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
lock table public.operational_checkin_counters, public.operational_checkin_layouts, public.operational_checkin_layout_groups, public.operational_checkin_layout_members, public.operational_checkin_layout_counters in share row exclusive mode;
do $$
declare lid constant text := 'layout-expansion-20270501'; ts bigint := (extract(epoch from now())*1000)::bigint;
begin
  if (select count(*) from public.operational_checkin_all_counters) <> 61 or
    (select count(distinct c.label) from public.operational_checkin_counters c join public.operational_checkin_layout_members m on m.counter_id=c.id and m.layout_id='layout-base' where c.enabled and m.counter_type='traditional' and (c.label in (select n::text from generate_series(1,54) n) or c.label ~ '^M[1-7]$')) <> 61 then raise exception 'Base catalog changed'; end if;
  insert into public.operational_checkin_layout_counters(id,label,enabled,sort_order,created_at,updated_at)
  select 'dated-counter_'||n,n::text,true,n,ts,ts from generate_series(55,86) n;
  insert into public.operational_checkin_layouts(id,name,effective_from,created_at,updated_at) values(lid,'Sau mở rộng','2027-05-01T05:00',ts,ts);
  insert into public.operational_checkin_layout_groups(layout_id,id,name,bhs,sort_order) select lid,g,g,g,i from unnest(array['CT01','CT02','CT03']) with ordinality t(g,i);
  insert into public.operational_checkin_layout_members(layout_id,counter_id,group_id,counter_type,segment,sort_order)
  select lid,c.id,case when n<=27 then 'CT01' when n<=54 then 'CT02' else 'CT03' end,
    case when n between 22 and 25 or n between 30 and 33 or n between 55 and 58 then 'sbd' when n between 26 and 29 then 'no_belt' else 'traditional' end,
    case when n<=21 then 'A-1' when n<=27 then 'A-2' when n<=33 then 'B-2' when n<=54 then 'B-1' when n<=58 then 'C-2' else 'C-1' end,n
  from generate_series(1,86) n join public.operational_checkin_all_counters c on c.label=n::text;
  insert into public.operational_checkin_layout_members(layout_id,counter_id,group_id,counter_type,segment,sort_order)
  select lid,m.counter_id,m.group_id,m.counter_type,m.segment,m.sort_order from public.operational_checkin_layout_members m join public.operational_checkin_counters c on c.id=m.counter_id where m.layout_id='layout-base' and c.label ~ '^M[1-7]$';
  if (select count(*) from public.operational_checkin_layout_members where layout_id=lid) <> 93 then raise exception 'Incomplete expansion layout'; end if;
end $$;
commit;
