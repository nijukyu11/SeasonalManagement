begin;
set local lock_timeout='4s';
do $restore$
declare
 r record;
 n integer:=0;
begin
 for r in select function_name, function_definition from reporting.operational_projection_migration_preimages_v1
   where migration_tag='20261212160000' and function_schema='public'
 loop
   if (r.function_name,md5(r.function_definition)) not in (
     ('seasonal_publish_operations_v1','4b530d2a89fa4639d6e37b8417f3a96c'),
     ('commit_seasonal_publish_v1','751ce82be8516114444ffccbf6715def')) then
     raise exception 'Unexpected publish preimage';
   end if;
   execute r.function_definition;
   n:=n+1;
 end loop;
 if n<>2 then raise exception 'Missing seasonal publish preimages'; end if;
end $restore$;
notify pgrst,'reload schema';
commit;
