begin;
-- The worker reads complete calendars. Do not also compute the old diff-only grouping.
do $migration$
declare
  fn regprocedure := 'public.read_publish_teams(uuid,uuid,uuid)';
  original text := pg_get_functiondef(fn);
  patched text;
begin
  patched := regexp_replace(original, $re$,\s*'patterns',case when initial then '\[\]'::jsonb else public\.get_publish_pattern_summary\(v\.version_tag,v\.version_id\)->'patterns' end$re$, '');
  if patched=original then raise exception 'Unexpected Teams reader contract'; end if;
  execute patched;
end $migration$;
commit;
