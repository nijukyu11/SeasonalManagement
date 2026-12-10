begin;
set local lock_timeout='5s';
do $restore$ declare r record; begin
 if md5(replace(pg_get_functiondef('public.seasonal_publish_operations_v1(text)'::regprocedure),chr(13),''))<>'20aa1e4674fece69e03c164f168cfe97' then raise exception 'Rollback preimage drift: seasonal_publish_operations_v1'; end if;
 if md5(replace(pg_get_functiondef('public.seasonal_publish_effective_targets_v1(text)'::regprocedure),chr(13),''))<>'73ccaea413dc0596698370b74ba48010' then raise exception 'Rollback preimage drift: seasonal_publish_effective_targets_v1'; end if;
 if md5(replace(pg_get_functiondef('public.preview_seasonal_publish_v1(text,uuid,date)'::regprocedure),chr(13),''))<>'864f58e45b824c2927d76bb29bbb5fbe' then raise exception 'Rollback preimage drift: preview_seasonal_publish_v1'; end if;
 if md5(replace(pg_get_functiondef('public.commit_seasonal_publish_v1(text,uuid,text,text,boolean)'::regprocedure),chr(13),''))<>'1981c5ec3144a64f98904bf46fab880c' then raise exception 'Rollback preimage drift: commit_seasonal_publish_v1'; end if;
 if md5(replace(pg_get_functiondef('public.seasonal_publish_scope_fingerprint_v1(text)'::regprocedure),chr(13),''))<>'65f19055ecfba69a53aa7f8728c61e45' then raise exception 'Rollback preimage drift: seasonal_publish_scope_fingerprint_v1'; end if;
 if (select count(*) from reporting.operational_projection_migration_preimages_v1 where migration_tag='20261210090000')<>5 then raise exception 'Incomplete rollback preimages'; end if;
 for r in select function_definition from reporting.operational_projection_migration_preimages_v1 where migration_tag='20261210090000' loop execute r.function_definition; end loop; end $restore$;
notify pgrst,'reload schema';
commit;
