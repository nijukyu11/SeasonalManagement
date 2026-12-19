begin;
set local lock_timeout = '15s';
set local statement_timeout = '300s';

-- PostgREST retries 40001. An expired preview or stale preimage cannot succeed on replay.
-- Leave engine serialization failures, receipt lookup and error messages alone.
do $seasonal_conflicts$
declare
  target record;
  fn regprocedure;
  def text;
  patched text;
begin
  for target in select * from (values
    ('public.apply_seasonal_draft_changes_v1(text,uuid,bigint,jsonb)', 3),
    ('public.cancel_seasonal_draft_import_v1(uuid)', 1),
    ('public.commit_seasonal_draft_import_v1(uuid,text)', 6),
    ('public.commit_seasonal_publish_v1(text,uuid,text,text,boolean,text[])', 5),
    ('public.get_detailed_scoped_records_v1(text,text[],boolean,text)', 2),
    ('public.get_seasonal_draft_changes_page_v1(text,uuid,text,text,integer,text,text,date,date,text,text,text,bigint)', 2),
    ('public.get_seasonal_schedule_changes_v1(uuid,text,uuid,text,bigint)', 1),
    ('public.preview_daily_authority_reset_v1(text,date[],integer)', 1),
    ('public.reset_daily_authority_v1(uuid,text,date[],integer,text,text)', 5),
    ('public.restore_seasonal_published_draft_v1(text,uuid,uuid,bigint,uuid)', 1),
    ('public.resume_seasonal_import_v2(uuid,integer)', 1),
    ('public.save_canonical_season_modification_v1(text,jsonb)', 3),
    ('public.stage_seasonal_draft_import_v1(jsonb)', 1)
  ) as guards(signature, expected) loop
    fn := target.signature::regprocedure;
    def := pg_get_functiondef(fn);
    if regexp_count(def, $re$errcode\s*=\s*'PT409'$re$) = target.expected and position('40001' in def) = 0 then
      continue;
    end if;
    if regexp_count(def, $re$errcode\s*=\s*'40001'$re$) <> target.expected or position('PT409' in def) > 0 then
      raise exception 'Unexpected business conflict guards in %', fn;
    end if;
    patched := regexp_replace(def, $re$(errcode\s*=\s*)'40001'$re$, $new$\1'PT409'$new$, 'g');
    execute patched;
    if pg_get_functiondef(fn) <> patched or position('40001' in patched) > 0 then
      raise exception 'Failed to update conflict guards in %', fn;
    end if;
  end loop;
end
$seasonal_conflicts$;

notify pgrst, 'reload schema';
commit;
