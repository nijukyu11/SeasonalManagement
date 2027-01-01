begin;
do $migration$
declare
  fn regprocedure := 'public.read_publish_teams(uuid,uuid,uuid)';
  original text := pg_get_functiondef(fn);
  marker text := 'from auth.users where id=v.published_by))';
begin
  if position(marker in original)=0 then raise exception 'Unexpected Teams reader contract'; end if;
  execute replace(original,marker,$body$from auth.users where id=v.published_by),
    'patterns',case when initial then '[]'::jsonb else public.get_publish_pattern_summary(v.version_tag,v.version_id)->'patterns' end)$body$);
end $migration$;
commit;
