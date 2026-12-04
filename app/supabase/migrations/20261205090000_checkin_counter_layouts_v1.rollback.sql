-- Restore the single-layout model. Base-layout clusters are written back to the
-- legacy group tables so edits made after the cutover survive the rollback;
-- dated layouts are dropped.
begin;
set local lock_timeout = '15s';
set local statement_timeout = '300s';

-- Legacy tables are rewritten only when the base layout's clusters or membership
-- differ from them; otherwise they are left byte-for-byte as they were.
do $$
begin
  if not exists (select 1 from public.operational_checkin_layouts where effective_from is null) then return; end if;
  if not exists (
    (select g.id, g.name, g.bhs, g.sort_order from public.operational_checkin_layout_groups g
       join public.operational_checkin_layouts l on l.id = g.layout_id where l.effective_from is null
     except select id, name, bhs, sort_order from public.operational_checkin_counter_groups)
    union all
    (select id, name, bhs, sort_order from public.operational_checkin_counter_groups
     except select g.id, g.name, g.bhs, g.sort_order from public.operational_checkin_layout_groups g
       join public.operational_checkin_layouts l on l.id = g.layout_id where l.effective_from is null)
    union all
    (select m.group_id, m.counter_id, '', 0 from public.operational_checkin_layout_members m
       join public.operational_checkin_layouts l on l.id = m.layout_id where l.effective_from is null and m.group_id is not null
     except select group_id, counter_id, '', 0 from public.operational_checkin_counter_group_members)
    union all
    (select group_id, counter_id, '', 0 from public.operational_checkin_counter_group_members
     except select m.group_id, m.counter_id, '', 0 from public.operational_checkin_layout_members m
       join public.operational_checkin_layouts l on l.id = m.layout_id where l.effective_from is null and m.group_id is not null)
  ) then return; end if;

  delete from public.operational_checkin_counter_group_members;
  delete from public.operational_checkin_counter_groups;
  insert into public.operational_checkin_counter_groups (id, name, bhs, sort_order, created_at, updated_at)
  select g.id, g.name, g.bhs, g.sort_order, l.updated_at, l.updated_at
  from public.operational_checkin_layout_groups g
  join public.operational_checkin_layouts l on l.id = g.layout_id
  where l.effective_from is null;
  -- Legacy member sort_order is the 0-based position inside the cluster.
  insert into public.operational_checkin_counter_group_members (group_id, counter_id, sort_order)
  select m.group_id, m.counter_id, row_number() over (partition by m.group_id order by m.sort_order, m.counter_id) - 1
  from public.operational_checkin_layout_members m
  join public.operational_checkin_layouts l on l.id = m.layout_id
  where l.effective_from is null and m.group_id is not null;
end;
$$;

drop table public.operational_checkin_layout_members;
drop table public.operational_checkin_layout_groups;
drop table public.operational_checkin_layouts;

notify pgrst, 'reload schema';

commit;
