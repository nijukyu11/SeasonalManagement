-- Phase 1: run with psql -X -v ON_ERROR_STOP=1. No worker calls or writes.
begin isolation level repeatable read read only;
set local statement_timeout = '60s';
set local lock_timeout = '2s';
select current_setting('transaction_read_only') as read_only,
       to_regclass('supabase_migrations.schema_migrations') as migration_ledger,
       to_regclass('public.seasonal_publish_snapshots') as snapshots;
select 'select version from supabase_migrations.schema_migrations order by version desc limit 20'
where to_regclass('supabase_migrations.schema_migrations') is not null
\gexec
select p.oid::regprocedure as signature, md5(pg_get_functiondef(p.oid)) as definition_md5
from pg_proc p where p.pronamespace='public'::regnamespace and p.proname in
 ('seasonal_draft_planning_state_v1','seasonal_planning_diff_v1','get_seasonal_schedule_changes_v1',
  'commit_seasonal_publish_v1','get_publish_pattern_summary','claim_publish_teams') order by 1;

-- Never pick the latest version at extraction time. Reject ambiguous tags and conflicting bases.
with wanted(tag) as (values ('W26-12DEC26'),('S27-29DEC26.4'),('S27-04DEC26')),
targets as materialized (
 select w.tag, v.version_id as target, b.version_id as prior, count(v.version_id) over(partition by w.tag) as matches,
        v.added_count+v.removed_count+v.modified_count as expected_changes
 from wanted w left join public.seasonal_publish_versions v on v.version_tag=w.tag
 left join lateral (select version_id from public.seasonal_publish_versions
    where season_id=v.season_id and publish_sequence<v.publish_sequence order by publish_sequence desc limit 1) b on true
), cases as materialized (
 select t.*, case when matches<>1 then 'missing/ambiguous tag'
   when (prior is null)<>(tag='S27-04DEC26') then 'unexpected publication order'
   when exists(select from public.seasonal_publish_diff_entries d where d.version_id=target
               and d.base_version_id is distinct from prior) then 'conflicting diff base'
   when prior is not null and expected_changes<>(select count(*) from public.seasonal_publish_diff_entries d
               where d.version_id=target) then 'incomplete diff' end as issue from targets t
), versions as materialized (
 select c.tag, c.prior is null as initial, x.phase, v.version_id, v.version_tag, v.publish_sequence,
        v.range_start, v.range_end, v.total_flight_count, v.skipped_day_count, v.snapshot_checksum
 from cases c cross join lateral (values ('before',c.prior),('after',c.target)) x(phase,id)
 join public.seasonal_publish_versions v on v.version_id=x.id where c.issue is null
), legs as materialized (
 select v.tag,v.phase,v.initial, f->>'draftId' as id, f->>'linkedDraftId' as mate,
        coalesce(nullif(f->>'scheduledDate',''),f->>'date')::date as day,
        nullif(f->>'operationalDate','')::date as op_day, f->>'type' as side,
        upper(btrim(f->>'airline')) as airline, upper(btrim(f->>'flightNumber')) as number,
        f->>'route' as route, coalesce(nullif(f->>'schedule',''),f->>'scheduledTime') as clock,
        f->>'aircraft' as aircraft
 from versions v join public.seasonal_publish_snapshots s using(version_id)
 cross join lateral jsonb_array_elements(s.snapshot_payload->'flights') f where f->>'status'='active'
), checks as materialized (
 select v.*, case when s.version_id is null then 'missing snapshot'
   when s.checksum<>v.snapshot_checksum or jsonb_typeof(s.snapshot_payload->'flights') is distinct from 'array' then 'snapshot mismatch'
   when v.total_flight_count<>s.flight_count or n.active<>v.total_flight_count or n.ids<>n.active
     or n.dated<>n.active then 'invalid active rows' end as issue
 from versions v left join public.seasonal_publish_snapshots s using(version_id)
 cross join lateral (select count(*) as active,count(distinct id) as ids,count(day) as dated from legs l
                     where l.tag=v.tag and l.phase=v.phase) n
), keys as (
 select distinct c.tag,upper(btrim(f->>'airline')) as airline,upper(btrim(f->>'flightNumber')) as number,f->>'type' as side
 from cases c join public.seasonal_publish_diff_entries d on d.version_id=c.target
 cross join lateral (values (d.before_state),(d.after_state)) states(f)
 where c.issue is null and c.prior is not null and f is not null
), selected as materialized (
 select l.* from legs l join keys k using(tag,airline,number,side)
 union
 select * from legs where tag='W26-12DEC26' and airline='VU' and number in ('8603','8604','VU8603','VU8604')
), evidence as (
 select l.tag,l.phase,l.airline,l.number,l.side,l.day,l.op_day,l.clock,l.route,l.aircraft,
        case when l.mate is null then 'single' when m.id is null then 'unverified' else 'reciprocal' end as link,
        m.airline as mate_airline,m.number as mate_number,m.day as mate_day,m.clock as mate_clock,m.route as mate_route
 from selected l left join legs m on m.tag=l.tag and m.phase=l.phase and m.id=l.mate and m.mate=l.id and m.side<>l.side
), months as (
 select tag,phase,to_char(day,'YYYY-MM') as month,count(*) as movements from legs group by 1,2,3
), carriers as (
 select tag,airline,count(distinct (number,side)) as designators,count(*) as movements
 from legs where initial group by 1,2
), output as (
 select tag,'error' as kind,jsonb_build_object('issue',issue) as data from cases where issue is not null
 union all select tag,'version',to_jsonb(c)-'version_id'-'snapshot_checksum' from checks c
 union all select tag,'month',to_jsonb(m) from months m
 union all select tag,'carrier',to_jsonb(a) from carriers a
 union all select tag,'leg',to_jsonb(e) from evidence e
)
select kind,data from output o where kind in ('error','version') or not exists
 (select from checks c where c.tag=o.tag and c.issue is not null)
order by o.tag,kind,data->>'phase',data->>'month',data->>'number',data->>'day',data;
rollback;
