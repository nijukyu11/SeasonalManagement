begin;
set local lock_timeout='4s';
set local statement_timeout='15s';
do $install$
declare
 ops regprocedure := 'public.seasonal_publish_operations_v1(text)';
 publish regprocedure := 'public.commit_seasonal_publish_v1(text,uuid,text,text,boolean,text[])';
 f text := pg_get_functiondef(ops);
 g text := pg_get_functiondef(publish);
 first_pos integer;
 last_pos integer;
begin
 if position('hashed_retirement_v1' in f)>0 and position('changed_pairs_v1' in g)>0 then return; end if;
 if md5(f)<>'4b530d2a89fa4639d6e37b8417f3a96c' or md5(g)<>'751ce82be8516114444ffccbf6715def' then
   raise exception 'Unexpected seasonal publish definitions';
 end if;
 insert into reporting.operational_projection_migration_preimages_v1(migration_tag,function_schema,function_name,function_signature,function_definition,function_owner,function_acl)
 select '20261212160000','public',proname,oidvectortypes(proargtypes),pg_get_functiondef(oid),pg_get_userbyid(proowner),proacl::text
 from pg_proc where oid in (ops,publish) on conflict do nothing;

 -- Both branches need exactly the same retirement set. Avoid two nested
 -- anti-joins against a severely underestimated eligible draft CTE.
 first_pos:=position('from owned o where o.status=''active'' and o.operational_date<' in f);
 last_pos:=position('), writable as materialized' in f);
 f:=overlay(f placing $sql$from owned o join retiring_legs r on r.leg_id=o.leg_id
 $sql$ from first_pos for last_pos-first_pos);
 f:=replace(f,'not exists(select 1 from eligible d where d.draft_id=o.source_draft_id)',
 $sql$/* hashed_retirement_v1 */ (o.source_draft_id is null or o.source_draft_id not in
       (select d.draft_id from eligible d where d.draft_id is not null))$sql$);
 -- Keep version stamping for all legs. Avoid a second heap write and
 -- per-row reporting triggers when the full pairing tuple already matches.
 g:=replace(g,$sql$where l.leg_id=t.target_id and t.operation='upsert';$sql$,
 $sql$where l.leg_id=t.target_id and t.operation='upsert'
   /* changed_pairs_v1 */ and (l.linked_leg_id,l.turnaround_id,l.link_type,l.pair_anchor_date)
   is distinct from (t.effective_linked_leg_id,t.effective_turnaround_id,t.effective_link_type,t.effective_pair_anchor_date);$sql$);
 if position('hashed_retirement_v1' in f)=0 or position('changed_pairs_v1' in g)=0 then raise exception 'Missing publish patch anchor'; end if;
 execute f;
 execute g;
end $install$;
notify pgrst,'reload schema';
commit;
