begin;
set local lock_timeout='5s';
do $restore$ declare r record; begin
 if (select count(*) from reporting.operational_projection_migration_preimages_v1 where migration_tag='20261212090000')<>3 then raise exception 'Incomplete adoption rollback preimages'; end if;
 drop function public.commit_seasonal_publish_v1(text,uuid,text,text,boolean,text[]);
 for r in select function_definition from reporting.operational_projection_migration_preimages_v1 where migration_tag='20261212090000' loop execute r.function_definition; end loop;
end $restore$;
revoke all on function public.commit_seasonal_publish_v1(text,uuid,text,text,boolean) from public,anon;
grant execute on function public.commit_seasonal_publish_v1(text,uuid,text,text,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
