begin;
set local lock_timeout = '15s';
set local statement_timeout = '300s';

do $indexed_sunday_rollback$
declare
  fn regprocedure;
  def text;
  new_export constant text := 'case when sf.draft_payload->>''day_of_week'' = ''7'' and extract(dow from coalesce(nullif(sf.draft_payload->>''scheduled_date'', ''''), nullif(sf.draft_payload->>''date'', ''''))::date) = 0 then jsonb_set(sf.draft_payload, ''{day_of_week}'', ''0''::jsonb) else sf.draft_payload end - array[''draft_id'', ''counters'', ''checkin_windows'']';
  old_export constant text := 'sf.draft_payload - array[''draft_id'', ''counters'', ''checkin_windows'']';
  new_restore constant text := '    case when sf.draft_payload->>''day_of_week'' = ''7'' and extract(dow from coalesce(nullif(sf.draft_payload->>''scheduled_date'', ''''), nullif(sf.draft_payload->>''date'', ''''))::date) = 0 then jsonb_set(sf.draft_payload, ''{day_of_week}'', ''0''::jsonb) else sf.draft_payload end' || E'\n' || '  ) d' || E'\n' || '  where sf.version_id = p_version_id;';
  old_restore constant text := '    sf.draft_payload' || E'\n' || '  ) d' || E'\n' || '  where sf.version_id = p_version_id;';
begin
  fn := 'public.get_seasonal_published_export_snapshot_v1(uuid)'::regprocedure;
  def := pg_get_functiondef(fn);
  if position(old_export in def) > 0 then
    null;
  elsif position(new_export in def) > 0 then
    execute replace(def, new_export, old_export);
  else
    raise exception 'Unexpected indexed Sunday export rollback anchor';
  end if;

  fn := 'public.restore_seasonal_published_draft_v1(text, uuid, uuid, bigint, uuid)'::regprocedure;
  def := pg_get_functiondef(fn);
  if position(old_restore in def) > 0 then
    null;
  elsif position(new_restore in def) > 0 then
    execute replace(def, new_restore, old_restore);
  else
    raise exception 'Unexpected indexed Sunday restore rollback anchor';
  end if;
end
$indexed_sunday_rollback$;

notify pgrst, 'reload schema';
commit;
