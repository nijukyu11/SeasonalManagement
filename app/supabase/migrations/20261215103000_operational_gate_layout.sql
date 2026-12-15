begin;
set local lock_timeout = '15s';
set local statement_timeout = '300s';

-- Target Gate inventory: 1-3 Remote Gate 1, 4-10 PBB, 16-18 Remote Gate 2.
create temporary table gate_layout_target (
  label text primary key,
  group_slot integer not null,
  gate_number integer not null
) on commit drop;
insert into gate_layout_target values
  ('1', 1, 1), ('2', 1, 2), ('3', 1, 3),
  ('4', 2, 4), ('5', 2, 5), ('6', 2, 6), ('7', 2, 7),
  ('8', 2, 8), ('9', 2, 9), ('10', 2, 10),
  ('16', 3, 16), ('17', 3, 17), ('18', 3, 18);

create temporary table gate_layout_group_target (
  slot integer primary key,
  desired_id text not null,
  name text not null
) on commit drop;
insert into gate_layout_group_target values
  (1, 'GATE_GROUP_1_3', 'Remote Gate 1'),
  (2, 'GATE_GROUP_PBB', 'PBB'),
  (3, 'GATE_GROUP_8_10', 'Remote Gate 2');

-- Add the new gates without touching existing gate rows.
insert into public.operational_gate_resources (id, label, sort_order)
select 'GATE_' || t.label, t.label, t.gate_number
from gate_layout_target t
where not exists (
  select 1 from public.operational_gate_resources r where trim(r.label) = t.label
);

-- Reuse saved group IDs where possible so locks/settings references survive.
create temporary table gate_layout_group_resolved (
  slot integer primary key,
  group_id text not null
) on commit drop;

insert into gate_layout_group_resolved (slot, group_id)
select t.slot, g.id
from gate_layout_group_target t
join lateral (
  select id from public.operational_gate_groups
  where lower(trim(name)) = lower(t.name)
  order by sort_order, id
  limit 1
) g on true;

with unmatched_slots as (
  select t.slot, row_number() over (order by t.slot) rn
  from gate_layout_group_target t
  where not exists (select 1 from gate_layout_group_resolved r where r.slot = t.slot)
),
available_groups as (
  select g.id, row_number() over (order by g.sort_order, g.id) rn
  from public.operational_gate_groups g
  where not exists (select 1 from gate_layout_group_resolved r where r.group_id = g.id)
)
insert into gate_layout_group_resolved (slot, group_id)
select s.slot, a.id
from unmatched_slots s
join available_groups a on a.rn = s.rn;

insert into gate_layout_group_resolved (slot, group_id)
select t.slot, t.desired_id
from gate_layout_group_target t
where not exists (select 1 from gate_layout_group_resolved r where r.slot = t.slot);

update public.operational_gate_groups g
set name = t.name, sort_order = t.slot, updated_at = (extract(epoch from now()) * 1000)::bigint
from gate_layout_group_target t
join gate_layout_group_resolved r on r.slot = t.slot
where g.id = r.group_id;

insert into public.operational_gate_groups (id, name, sort_order)
select r.group_id, t.name, t.slot
from gate_layout_group_target t
join gate_layout_group_resolved r on r.slot = t.slot
where not exists (select 1 from public.operational_gate_groups g where g.id = r.group_id);

delete from public.operational_gate_groups g
where not exists (select 1 from gate_layout_group_resolved r where r.group_id = g.id);

delete from public.operational_gate_group_members;
insert into public.operational_gate_group_members (group_id, gate_id, sort_order)
select r.group_id, res.id, t.gate_number
from gate_layout_target t
join gate_layout_group_resolved r on r.slot = t.group_slot
join public.operational_gate_resources res on trim(res.label) = t.label;

-- Stand-to-gate map: 4 (20,20A), 5 (19), 6 (18), 7 (16,17), 8 (15), 9 (14), 10 (12).
create temporary table gate_layout_stands (
  stand text primary key,
  gate integer not null,
  sort_order integer not null
) on commit drop;
insert into gate_layout_stands values
  ('12', 10, 1), ('14', 9, 2), ('15', 8, 3), ('16', 7, 4), ('17', 7, 5),
  ('18', 6, 6), ('19', 5, 7), ('20', 4, 8), ('20A', 4, 9);

update public.operational_stand_gate_mappings m
set gate = s.gate, sort_order = s.sort_order
from gate_layout_stands s
where m.enabled and upper(trim(m.stand)) = s.stand;

insert into public.operational_stand_gate_mappings (id, stand, gate, sort_order)
select 'STAND_' || s.stand || '_GATE_' || s.gate, s.stand, s.gate, s.sort_order
from gate_layout_stands s
where not exists (
  select 1 from public.operational_stand_gate_mappings m
  where m.enabled and upper(trim(m.stand)) = s.stand
)
on conflict (id) do update
set enabled = true, gate = excluded.gate, sort_order = excluded.sort_order;

notify pgrst, 'reload schema';
commit;
