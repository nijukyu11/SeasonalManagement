-- Dated check-in counter layouts (terminal expansion from 2027-05-01).
-- A layout owns its clusters (BHS), counter membership, counter type and
-- segment (physical row). The layout in effect at a time is the one with the
-- latest effective_from not after that time; the base layout has no start.
-- operational_checkin_counter_groups stays untouched for installed legacy
-- clients and is seeded once into the base layout below.
begin;
set local lock_timeout = '15s';
set local statement_timeout = '300s';

create table public.operational_checkin_layouts (
  id text primary key,
  name text not null check (btrim(name) <> ''),
  effective_from text check (effective_from ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$'),
  note text,
  created_at bigint not null default 0,
  updated_at bigint not null default 0
);
-- One base layout (NULL start) and at most one layout per start instant.
create unique index operational_checkin_layouts_effective_from_key
  on public.operational_checkin_layouts (coalesce(effective_from, ''));

create table public.operational_checkin_layout_groups (
  layout_id text not null references public.operational_checkin_layouts(id) on delete cascade,
  id text not null,
  name text not null check (btrim(name) <> ''),
  bhs text not null default '',
  sort_order integer not null default 0,
  primary key (layout_id, id)
);

-- counter_id deliberately has no FK: settings saves replace the counter
-- catalog table by delete + insert, like the existing group/lock members.
create table public.operational_checkin_layout_members (
  layout_id text not null references public.operational_checkin_layouts(id) on delete cascade,
  counter_id text not null,
  group_id text,
  counter_type text not null default 'traditional' check (counter_type in ('traditional','sbd','no_belt')),
  segment text,
  sort_order integer not null default 0,
  primary key (layout_id, counter_id),
  foreign key (layout_id, group_id) references public.operational_checkin_layout_groups(layout_id, id)
);

do $$
declare v_table text;
begin
  foreach v_table in array array[
    'operational_checkin_layouts','operational_checkin_layout_groups','operational_checkin_layout_members'
  ] loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('revoke all on public.%I from public, anon', v_table);
    execute format('grant select, insert, update, delete on public.%I to authenticated', v_table);
    execute format('create policy "app operators can read" on public.%I for select to authenticated using (public.is_app_operator())', v_table);
    execute format('create policy "app operators can write" on public.%I for all to authenticated using (public.is_app_operator()) with check (public.is_app_operator())', v_table);
    execute format('create trigger operational_workspace_revision_catalog after insert or update or delete or truncate on public.%I for each statement execute function public.bump_operational_workspace_revision_v1()', v_table);
  end loop;
end;
$$;

-- Seed the base layout from the current catalog: same clusters and BHS, every
-- counter traditional, one segment per cluster.
do $$
declare v_now bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  if not exists (select 1 from public.operational_checkin_counters) then return; end if;
  insert into public.operational_checkin_layouts (id, name, effective_from, note, created_at, updated_at)
  values ('layout-base', 'Hiện tại', null, null, v_now, v_now);
  insert into public.operational_checkin_layout_groups (layout_id, id, name, bhs, sort_order)
  select 'layout-base', g.id, g.name, g.bhs, g.sort_order from public.operational_checkin_counter_groups g;
  insert into public.operational_checkin_layout_members (layout_id, counter_id, group_id, counter_type, segment, sort_order)
  select distinct on (c.id) 'layout-base', c.id, g.id, 'traditional', g.name, c.sort_order
  from public.operational_checkin_counters c
  left join public.operational_checkin_counter_group_members m on m.counter_id = c.id
  left join public.operational_checkin_counter_groups g on g.id = m.group_id
  order by c.id, g.sort_order nulls last, g.id;
end;
$$;

notify pgrst, 'reload schema';

commit;
