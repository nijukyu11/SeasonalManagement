begin;
set local lock_timeout = '15s';
set local statement_timeout = '300s';

-- PostgREST 14 retries 40001. A stale revision or field cannot succeed on replay.
do $operational_conflicts$
declare
  fn regprocedure;
  def text;
  updated text;
  old_revision constant text := $old$'Operational snapshot changed'$old$;
  new_revision constant text := $new$'Lịch vận hành đã thay đổi. Yêu cầu chưa được lưu. Hãy tải lại lịch và thực hiện lại thay đổi.'$new$;
  old_field text;
  new_field constant text := $new$'Thông tin chuyến bay đã thay đổi. Yêu cầu chưa được lưu. Hãy tải lại lịch và kiểm tra trước khi sửa tiếp.'$new$;
  is_create boolean;
begin
  foreach fn in array array[
    'public.apply_operational_resource_changes_v1(uuid,bigint,jsonb)'::regprocedure,
    'public.apply_operational_flight_schedule_changes_v1(uuid,bigint,jsonb)'::regprocedure,
    'public.create_operational_flight_legs_v1(uuid,bigint,jsonb)'::regprocedure
  ] loop
    def := pg_get_functiondef(fn);
    is_create := fn = 'public.create_operational_flight_legs_v1(uuid,bigint,jsonb)'::regprocedure;
    old_field := $old$'Operational field preimage changed: %',$old$ ||
      case when fn = 'public.apply_operational_resource_changes_v1(uuid,bigint,jsonb)'::regprocedure
        then 'v_field' else ' v_field' end;
    if position(new_revision in def) > 0 and position('40001' in def) = 0
       and (is_create or position(new_field in def) > 0) then
      continue;
    end if;
    if position(old_revision in def) = 0 or (not is_create and position(old_field in def) = 0)
       or regexp_count(def, '40001') <> (case when is_create then 1 else 2 end)
       or position('PT409' in def) > 0 then
      raise exception 'Unexpected conflict guards in %', fn;
    end if;
    updated := replace(def, old_revision, new_revision);
    updated := replace(updated, old_field, new_field);
    updated := replace(updated, '''40001''', '''PT409''');
    execute updated;
    if pg_get_functiondef(fn) <> updated or position('40001' in updated) > 0 then
      raise exception 'Failed to update conflict guards in %', fn;
    end if;
  end loop;
end
$operational_conflicts$;

notify pgrst, 'reload schema';
commit;
