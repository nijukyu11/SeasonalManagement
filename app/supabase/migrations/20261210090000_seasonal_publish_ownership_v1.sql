begin;
set local lock_timeout='5s';
set local statement_timeout='90s';
insert into reporting.operational_projection_migration_preimages_v1(migration_tag,function_schema,function_name,function_signature,function_definition,function_owner,function_acl)
select '20261210090000',n.nspname,p.proname,oidvectortypes(p.proargtypes),pg_get_functiondef(p.oid),pg_get_userbyid(p.proowner),p.proacl::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace where p.oid in ('public.seasonal_publish_operations_v1(text)'::regprocedure,'public.seasonal_publish_effective_targets_v1(text)'::regprocedure,'public.preview_seasonal_publish_v1(text,uuid,date)'::regprocedure,'public.commit_seasonal_publish_v1(text,uuid,text,text,boolean)'::regprocedure,'public.seasonal_publish_scope_fingerprint_v1(text)'::regprocedure) on conflict do nothing;

do $install$
declare f text:=replace(pg_get_functiondef('public.seasonal_publish_operations_v1(text)'::regprocedure),chr(13),'');
begin
 if md5(f)='20aa1e4674fece69e03c164f168cfe97' then return; end if;
 if md5(f)<>'ad383df4f4b9fd854f200653868b390f' then raise exception 'Unexpected preimage: seasonal_publish_operations_v1'; end if;
 f:=replace(f,$old$select d.draft_id,d.type$old$,$new$select d.route,d.draft_id,d.type$new$);
 f:=replace(f,$old$where d.op_day>$old$,$new$where d.op_day<coalesce((select min(n.effective_start::date) from public.seasons n join public.seasons me on me.id=p_season_id where n.effective_start::date>me.effective_start::date),'infinity'::date) and d.op_day>$new$);
 f:=replace(f,$old$and o.operational_date>(now()$old$,$new$and o.operational_date<coalesce((select min(n.effective_start::date) from public.seasons n join public.seasons me on me.id=p_season_id where n.effective_start::date>me.effective_start::date),'infinity'::date) and o.operational_date>(now()$new$);
 f:=replace(f,$old$l.source_draft_id,l.operational_date,$old$,$new$l.source_draft_id,l.operational_date,l.route,l.linked_leg_id,l.turnaround_id,$new$);
 f:=replace(f,$old$), colliding_drafts as materialized ($old$,$new$), unique_live_keys as materialized (
   select operational_date,type,airline,flight_number from active_operational group by 1,2,3,4 having count(*)=1
 ), adopt as materialized (
   select d.draft_id, a.leg_id from eligible d join active_operational a on a.operational_date=d.op_day and a.type=d.type and a.airline=upper(btrim(d.airline)) and a.flight_number=upper(btrim(d.flight_number))
   join unique_live_keys u on (u.operational_date,u.type,u.airline,u.flight_number)=(a.operational_date,a.type,a.airline,a.flight_number)
   where a.source_type='operational_manual' and a.source_season_id is null and nullif(upper(trim(a.route)),'')=upper(trim(d.route)) and a.linked_leg_id is null and a.turnaround_id is null and d.linked_draft_id is null and d.turnaround_id is null
   and not exists(select 1 from seeds s where s.source_draft_id=d.draft_id)
   and not exists(select 1 from active_operational peer where peer.linked_leg_id=a.leg_id)
 ), colliding_drafts as materialized ($new$);
 f:=replace(f,$old$where not coalesce(ao.source_season_id$old$,$new$where not exists(select 1 from adopt a where a.draft_id=d.draft_id and a.leg_id=ao.leg_id) and not coalesce(ao.source_season_id$new$);
 f:=replace(f,$old$case when s.status='active' then s.leg_id end,s.leg_id,d.op_day$old$,$new$coalesce(case when s.status='active' then s.leg_id end,a.leg_id),coalesce(s.leg_id,a.leg_id),d.op_day$new$);
 f:=replace(f,$old$from eligible d left join seeds s$old$,$new$from eligible d left join adopt a using(draft_id) left join seeds s$new$);
 f:=replace(f,$old$(p.seed_day<=(now()$old$,$new$(p.seed_day>=coalesce((select min(n.effective_start::date) from public.seasons n join public.seasons me on me.id=p_season_id where n.effective_start::date>me.effective_start::date),'infinity'::date) or p.seed_day<=(now()$new$);
 if md5(f)<>'20aa1e4674fece69e03c164f168cfe97' then raise exception 'Unexpected transformed definition: seasonal_publish_operations_v1'; end if;
 execute f;
end $install$;

do $install$
declare f text:=replace(pg_get_functiondef('public.seasonal_publish_effective_targets_v1(text)'::regprocedure),chr(13),'');
begin
 if md5(f)='73ccaea413dc0596698370b74ba48010' then return; end if;
 if md5(f)<>'3e012858dbf7aaedc79b7de7b485b7d6' then raise exception 'Unexpected preimage: seasonal_publish_effective_targets_v1'; end if;
 f:=replace(f,$old$coalesce(ov.fields, '{}'::jsonb)$old$,$new$resources_at_adoption.fields$new$);
 f:=replace(f,$old$left join public.operational_resource_overrides ov on ov.leg_id = a.seed_leg_id$old$,$new$left join public.operational_resource_overrides ov on ov.leg_id = a.seed_leg_id
    cross join lateral (select case when seed.source_type='operational_manual' then jsonb_build_object('pax',seed.pax, 'stand',seed.stand, 'gate',seed.gate, 'carousel',seed.carousel, 'counter_token',seed.counter_token, 'mct',seed.mct, 'fb',seed.fb, 'lb',seed.lb, 'bhs',seed.bhs, 'ghs',seed.ghs, 'check_in_start',seed.check_in_start, 'check_in_end',seed.check_in_end, 'check_in_allocation_mode',seed.check_in_allocation_mode, 'counters',coalesce((select jsonb_agg(to_jsonb(c)-'leg_id' order by counter_group,item_index) from public.operational_leg_counters c where c.leg_id=seed.leg_id),'[]'::jsonb), 'checkin_windows',coalesce((select jsonb_agg(to_jsonb(w)-'leg_id' order by counter_key) from public.operational_leg_checkin_windows w where w.leg_id=seed.leg_id),'[]'::jsonb)) else '{}'::jsonb end || coalesce(ov.fields,'{}'::jsonb) as fields) resources_at_adoption$new$);
 f:=replace(f,$old$when e.initial_change_type = 'added' then 'added'$old$,$new$when e.manual_adoption then 'modified'
      when e.initial_change_type = 'added' then 'added'$new$);
 f:=replace(f,$old$select a.*,$old$,$new$select a.*, coalesce(seed.source_type='operational_manual',false) as manual_adoption,$new$);
 f:=replace(f,$old$when e.initial_change_type = 'added' then false$old$,$new$when e.manual_adoption then true
      when e.initial_change_type = 'added' then false$new$);
 f:=replace(f,$old$(select string_agg(c->>$old$,$new$coalesce(nullif(r.ov_fields->>'counter_token',''),(select string_agg(c->>$new$);
 f:=replace(f,$old$from jsonb_array_elements(r.res_counters) c) as res_counter_token$old$,$new$from jsonb_array_elements(r.res_counters) c)) as res_counter_token$new$);
 f:=replace(f,$old$e.computed_before as before_state$old$,$new$case when e.manual_adoption then e.computed_before || jsonb_build_object('adoptedManual',true) else e.computed_before end as before_state$new$);
 if md5(f)<>'73ccaea413dc0596698370b74ba48010' then raise exception 'Unexpected transformed definition: seasonal_publish_effective_targets_v1'; end if;
 execute f;
end $install$;

do $install$
declare f text:=replace(pg_get_functiondef('public.preview_seasonal_publish_v1(text,uuid,date)'::regprocedure),chr(13),'');
begin
 if md5(f)='864f58e45b824c2927d76bb29bbb5fbe' then return; end if;
 if md5(f)<>'87773ff245a44434655c0812ec0676bd' then raise exception 'Unexpected preimage: preview_seasonal_publish_v1'; end if;
 f:=replace(f,$old$'planningCounts', jsonb_build_object($old$,$new$'manualAdoptionCount',(select count(*) from pg_temp.preview_targets where before_state->>'adoptedManual'='true'),
   'nextSeasonStart',(select min(n.effective_start::date) from public.seasons n join public.seasons me on me.id=p_season_id where n.effective_start::date>me.effective_start::date),
   'nextSeasonSkippedDays',coalesce((select jsonb_agg(day::date order by day) from generate_series(greatest(v_start,v_today+1,coalesce((select min(n.effective_start::date) from public.seasons n join public.seasons me on me.id=p_season_id where n.effective_start::date>me.effective_start::date),'infinity'::date))::timestamp, v_end::timestamp,interval '1 day') day),'[]'::jsonb),
   'planningCounts', jsonb_build_object($new$);
 f:=replace(f,$old$where not exists(select 1 from public.operational_day_authority a where a.operational_date=day::date$old$,$new$where day::date<coalesce((select min(n.effective_start::date) from public.seasons n join public.seasons me on me.id=p_season_id where n.effective_start::date>me.effective_start::date),'infinity'::date) and not exists(select 1 from public.operational_day_authority a where a.operational_date=day::date$new$);
 if md5(f)<>'864f58e45b824c2927d76bb29bbb5fbe' then raise exception 'Unexpected transformed definition: preview_seasonal_publish_v1'; end if;
 execute f;
end $install$;

do $install$
declare f text:=replace(pg_get_functiondef('public.commit_seasonal_publish_v1(text,uuid,text,text,boolean)'::regprocedure),chr(13),'');
begin
 if md5(f)='1981c5ec3144a64f98904bf46fab880c' then return; end if;
 if md5(f)<>'05ec1f2f52c5f880a60bb55435fe8e49' then raise exception 'Unexpected preimage: commit_seasonal_publish_v1'; end if;
 f:=replace(f,$old$(leg_key,operational_date,scheduled_date,scheduled_time,side,airline$old$,$new$(source_type,source_season_id,source_draft_id,leg_key,operational_date,scheduled_date,scheduled_time,side,airline$new$);
 f:=replace(f,$old$(r.leg_key,r.operational_date,r.scheduled_date,r.scheduled_time,r.side,r.airline$old$,$new$(r.source_type,r.source_season_id,r.source_draft_id,r.leg_key,r.operational_date,r.scheduled_date,r.scheduled_time,r.side,r.airline$new$);
 f:=replace(f,$old$where l.leg_id=t.leg_id and l.source_season_id=p_season_id and l.source_type='published_seasonal' and l.status='active'$old$,$new$where l.leg_id=t.leg_id and ((l.source_season_id=p_season_id and l.source_type='published_seasonal') or l.source_type='operational_manual') and l.status='active'$new$);
 f:=replace(f,$old$where t.leg_id is null and t.overrides$old$,$new$where (t.leg_id is null or (t.before_state->>'adoptedManual')::boolean is true) and t.overrides$new$);
 f:=replace(f,$old$perform 1 from public.operational_workspace_revision where singleton for update;$old$,$new$perform 1 from public.operational_workspace_revision where singleton for update;
 lock table public.seasons in share mode;$new$);
 if md5(f)<>'1981c5ec3144a64f98904bf46fab880c' then raise exception 'Unexpected transformed definition: commit_seasonal_publish_v1'; end if;
 execute f;
end $install$;

do $install$
declare f text:=replace(pg_get_functiondef('public.seasonal_publish_scope_fingerprint_v1(text)'::regprocedure),chr(13),'');
begin
 if md5(f)='65f19055ecfba69a53aa7f8728c61e45' then return; end if;
 if md5(f)<>'26e001dc9e96e97d461b837761f32323' then raise exception 'Unexpected preimage: seasonal_publish_scope_fingerprint_v1'; end if;
 f:=replace(f,$old$(now() at time zone 'Asia/Ho_Chi_Minh')::date,$old$,$new$(now() at time zone 'Asia/Ho_Chi_Minh')::date, 'ownership-v1', (select min(n.effective_start::date) from public.seasons n join public.seasons me on me.id=p_season_id where n.effective_start::date>me.effective_start::date), (select revision from public.operational_workspace_revision where singleton),$new$);
 if md5(f)<>'65f19055ecfba69a53aa7f8728c61e45' then raise exception 'Unexpected transformed definition: seasonal_publish_scope_fingerprint_v1'; end if;
 execute f;
end $install$;
notify pgrst,'reload schema';
commit;
