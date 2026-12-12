begin;
set local lock_timeout='5s';
do $restore$
declare f text;
begin
 select function_definition into strict f from reporting.operational_projection_migration_preimages_v1 where migration_tag='20261212100000' and function_name='seasonal_publish_operations_v1';
 if md5(f)<>'9ba7a7e1cddb3564e5b008df9ccbf4cf' then raise exception 'Unexpected adoption preimage'; end if;
 execute f;
end $restore$;
commit;
