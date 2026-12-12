begin;
set local lock_timeout='5s';
set local statement_timeout='30s';
do $install$
declare
 fn regprocedure := 'public.seasonal_publish_operations_v1(text)';
 f text := pg_get_functiondef(fn);
begin
 if position('manual_matches as materialized' in f)>0 then return; end if;
 if md5(f)<>'9ba7a7e1cddb3564e5b008df9ccbf4cf' then raise exception 'Unexpected adoption plan'; end if;
 insert into reporting.operational_projection_migration_preimages_v1(migration_tag,function_schema,function_name,function_signature,function_definition,function_owner,function_acl)
 select '20261212100000','public',proname,oidvectortypes(proargtypes),f,pg_get_userbyid(proowner),proacl::text from pg_proc where oid=fn on conflict do nothing;
 -- Match all active sources first. Count before filtering manual candidates so
 -- a second live leg of any source still disqualifies the entire draft.
 f:=overlay(f placing $sql$manual_matches as materialized (
   select d.draft_id, a.*, count(*) over(partition by d.draft_id) live_count
   from eligible d join active_operational a on a.operational_date=d.op_day and a.type=d.type
     and a.airline=upper(btrim(d.airline)) and a.flight_number=upper(btrim(d.flight_number))
   where nullif(trim(d.route),'') is not null
 ), adopt as materialized (
   select a.draft_id,a.leg_id,a.linked_leg_id from manual_matches a
   where a.live_count=1 and a.source_type='operational_manual' and a.source_season_id is null
     and nullif(trim(a.route),'') is not null
   $sql$ from position('unique_live_keys as materialized' in f)
   for position('and ((a.linked_leg_id is null' in f)-position('unique_live_keys as materialized' in f));
 f:=replace(f,'not exists(select 1 from seeds s where s.source_draft_id=d.draft_id)','not exists(select 1 from seeds s where s.source_draft_id=a.draft_id)');
 f:=replace(f,'from active_operational peer where peer.linked_leg_id=a.leg_id','from public.operational_flight_legs peer where peer.status=''active'' and peer.linked_leg_id=a.leg_id');
 execute f;
end $install$;
commit;
