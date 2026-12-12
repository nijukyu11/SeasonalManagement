begin;
set local lock_timeout='5s';
set local statement_timeout='90s';

-- Keep the ownership migration's shared plan, resource overrides and identity rules.
do $install$
declare
 ops regprocedure := 'public.seasonal_publish_operations_v1(text)';
 preview regprocedure := 'public.preview_seasonal_publish_v1(text,uuid,date)';
 publish regprocedure := 'public.commit_seasonal_publish_v1(text,uuid,text,text,boolean)';
 f text;
 -- Both plans allocate fresh UUIDs for inserts. Compare the new partner by draft,
 -- never by an allocated UUID that changes between preview and commit.
 conflicts text := $query$(
   select coalesce(jsonb_agg(jsonb_build_object(
     'draftId',t.draft_id,'legId',l.leg_id,'flightNumber',l.flight_number,'operationalDate',l.operational_date,
     'oldRoute',l.route,'newRoute',(t.effective_draft).route,'routeChanged',diff.route_changed,
     'oldPartnerId',old.leg_id,'oldPartner',old.flight_number,'oldPartnerDate',old.operational_date,
     'newPartnerId',partner.draft_id,'newPartner',(partner.effective_draft).flight_number,
     'newPartnerDate',partner.operational_date,'partnerChanged',diff.partner_changed
   ) order by t.operational_date,t.draft_id),'[]'::jsonb)
   from pg_temp.preview_targets t
   join public.operational_flight_legs l on l.leg_id=t.leg_id
   left join public.operational_flight_legs old on old.leg_id=l.linked_leg_id
   left join pg_temp.preview_targets partner on partner.target_id=t.effective_linked_leg_id
   cross join lateral (select upper(trim(l.route)) is distinct from upper(trim((t.effective_draft).route)) route_changed,
     l.linked_leg_id is not null and l.linked_leg_id is distinct from t.effective_linked_leg_id partner_changed) diff
   where t.before_state->>'adoptedManual'='true' and (diff.route_changed or diff.partner_changed)
 )$query$;
begin
 insert into reporting.operational_projection_migration_preimages_v1(migration_tag,function_schema,function_name,function_signature,function_definition,function_owner,function_acl)
 select '20261212090000',n.nspname,p.proname,oidvectortypes(p.proargtypes),pg_get_functiondef(p.oid),pg_get_userbyid(p.proowner),p.proacl::text
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.oid in (ops,preview,publish) on conflict do nothing;
 f:=replace(pg_get_functiondef(ops),chr(13),'');
 if md5(f)<>'20aa1e4674fece69e03c164f168cfe97' then raise exception 'Unexpected operations preimage'; end if;
 -- A displaced manual partner must be reciprocal, unambiguous and independently writable.
 f:=replace(f,$old$and nullif(upper(trim(a.route)),'')=upper(trim(d.route)) and a.linked_leg_id is null and a.turnaround_id is null and d.linked_draft_id is null and d.turnaround_id is null$old$,
 $new$and nullif(trim(a.route),'') is not null and nullif(trim(d.route),'') is not null
   and ((a.linked_leg_id is null and a.turnaround_id is null) or exists (
     select 1 from public.operational_flight_legs old where old.status='active' and old.leg_id=a.linked_leg_id and old.linked_leg_id=a.leg_id
       and old.side<>case a.type when 'A' then 'ARR' else 'DEP' end and old.source_type='operational_manual' and old.source_season_id is null
       and old.operational_date>(now() at time zone 'Asia/Ho_Chi_Minh')::date
       and old.operational_date<coalesce((select min(n.effective_start::date) from public.seasons n join public.seasons me on me.id=p_season_id where n.effective_start::date>me.effective_start::date),'infinity'::date)
       and not exists(select 1 from public.operational_day_authority x where x.operational_date=old.operational_date and x.reset_at is null)
       and not exists(select 1 from public.operational_flight_legs incoming where incoming.status='active' and incoming.linked_leg_id=old.leg_id and incoming.leg_id<>a.leg_id)
   ))$new$);
 f:=replace(f,'select d.draft_id, a.leg_id from eligible','select d.draft_id, a.leg_id,a.linked_leg_id from eligible');
 f:=replace(f,'peer.linked_leg_id=a.leg_id)','peer.linked_leg_id=a.leg_id and peer.leg_id is distinct from a.linked_leg_id)');
 f:=replace(f,'select distinct leg_id from proposed where leg_id is not null','select leg_id from proposed where leg_id is not null union select linked_leg_id from adopt where linked_leg_id is not null');
 execute f;

 f:=replace(pg_get_functiondef(preview),chr(13),'');
 if md5(f)<>'864f58e45b824c2927d76bb29bbb5fbe' then raise exception 'Unexpected preview preimage'; end if;
 execute replace(f,'''manualAdoptionCount'',','''adoptionConflicts'','||conflicts||',''manualAdoptionCount'',');

 f:=replace(pg_get_functiondef(publish),chr(13),'');
 if md5(f)<>'1981c5ec3144a64f98904bf46fab880c' then raise exception 'Unexpected commit preimage'; end if;
 f:=replace(f,'p_acknowledge_operational boolean DEFAULT false','p_acknowledge_operational boolean DEFAULT false, p_confirmed_adoptions text[] DEFAULT ''{}''');
 f:=replace(f,$old$if p.status='committed' then$old$,$new$if array(select x->>'draftId' from jsonb_array_elements(p.preview->'adoptionConflicts') x order by 1)
     is distinct from array(select unnest(p_confirmed_adoptions) order by 1) then
   raise exception 'Confirm each route or pairing change before publishing' using errcode='22023';
 end if;
 if p.status='committed' then$new$);
 f:=replace(f,'select operational_date as op_day from pg_temp.commit_operations',$new$select operational_date as op_day from pg_temp.commit_operations
     union select (x->>'oldPartnerDate')::date from jsonb_array_elements(p.preview->'adoptionConflicts') x where x->>'oldPartnerDate' is not null$new$);
 f:=replace(f,'insert into public.seasonal_publish_versions(',
   'if p.preview->''adoptionConflicts'' is distinct from '||replace(conflicts,'preview_targets','commit_targets')||$new$ then
   raise exception 'Adoption preview changed; review again' using errcode='40001';
 end if;
 -- Partners with their own target are relinked by the regular pairing pass.
 with displaced as materialized (
   select o.* from public.operational_flight_legs o
   join pg_temp.commit_targets t on t.leg_id=o.linked_leg_id
   where t.before_state->>'adoptedManual'='true' and o.status='active' and o.source_type='operational_manual'
     and o.source_season_id is null and not exists(select 1 from pg_temp.commit_targets j where j.target_id=o.leg_id)
   for update of o
 ), detached as (
   update public.operational_flight_legs l set linked_leg_id=null,turnaround_id=null,link_type=null,pair_anchor_date=null,updated_at=now(),updated_by=v_actor
   from displaced d where l.leg_id=d.leg_id returning l.*
 )
 insert into public.operational_change_events(actor_id,request_id,target_type,target_id,operational_date,changed_fields,before_state,after_state)
 select v_actor,p.request_id,'operationalPublishLeg',l.leg_id::text,l.operational_date,array['publish'],to_jsonb(d),to_jsonb(l)
 from detached l join displaced d using(leg_id);
 insert into public.seasonal_publish_versions($new$);
 if position('p_confirmed_adoptions text[]' in f)=0 then raise exception 'Unexpected commit parameters'; end if;
 drop function public.commit_seasonal_publish_v1(text,uuid,text,text,boolean);
 execute f;
end $install$;
revoke all on function public.commit_seasonal_publish_v1(text,uuid,text,text,boolean,text[]) from public,anon;
grant execute on function public.commit_seasonal_publish_v1(text,uuid,text,text,boolean,text[]) to authenticated;
notify pgrst,'reload schema';
commit;
