begin;

-- Counter identity is its label, not its position: two users can append at the same index.
create function public.merge_operational_allocation_v1(p_field text, p_base jsonb, p_desired jsonb, p_current jsonb)
returns jsonb language sql immutable set search_path=pg_catalog as $$
  with items as (
    select src, item, pos, case when p_field='counters' then upper(item->>'counter_value') else item->>'counter_key' end as key
    from (values (1,p_base),(2,p_desired),(3,p_current)) s(src,items)
    cross join lateral jsonb_array_elements(items) with ordinality a(item,pos)
  ), changed as (
    select key from items where src in (1,2) group by key
    having count(*)=1 or (p_field='checkin_windows' and count(distinct item)>1)
  ), merged as (
    select i.* from items i left join changed c using(key)
    where (src=3 and c.key is null) or (src=2 and c.key is not null)
  ), ordered as (
    select case when p_field='counters' then item || jsonb_build_object('item_index',
      row_number() over(partition by item->>'counter_group' order by src desc,pos)-1) else item end as item,
      key,src,pos from merged
  )
  select coalesce(jsonb_agg(item order by item->>'counter_group',src desc,pos),'[]'::jsonb) from ordered
$$;
revoke all on function public.merge_operational_allocation_v1(text,jsonb,jsonb,jsonb) from public,anon,authenticated;

-- Check the final allocation in the same transaction, including a change of STD.
-- Times are local wall times, as in the Gate and Check-in timelines.
create function public.validate_operational_allocation_v1(p_after jsonb,p_fields text[])
returns void language plpgsql set search_path=pg_catalog,public as $$
declare
  std timestamp := (p_after->>'scheduled_date')::date + (p_after->>'scheduled_time')::time;
  locked text;
  slot record;
  opens timestamp;
  closes timestamp;
begin
  if p_after->>'status'<>'active' then return; end if;
  if p_fields && array['gate','scheduled_date','scheduled_time'] and p_after->>'gate' is not null then
    select l.name into locked from public.operational_gate_locks l
      join public.operational_gate_lock_members m on m.lock_id=l.id
      join public.operational_gate_resources g on g.id=m.gate_id
      where l.enabled and ltrim(trim(g.label),'0')=p_after->>'gate'
        and l.start_time::timestamp<std and l.end_time::timestamp>std-interval '45 minutes' limit 1;
    if found then raise exception 'Gate đang bị khóa: %',locked using errcode='PT409'; end if;
  end if;
  if not (p_fields && array['counters','checkin_windows','check_in_start','check_in_end','check_in_allocation_mode','scheduled_date','scheduled_time']) then return; end if;
  for slot in
    select c.counter_value as label, coalesce(w.window_start,p_after->>'check_in_start') as start_at,
           coalesce(w.window_end,p_after->>'check_in_end') as end_at
    from jsonb_to_recordset(p_after->'counters') c(counter_value text)
    left join jsonb_to_recordset(p_after->'checkin_windows') w(counter_key text,window_start text,window_end text)
      on p_after->>'check_in_allocation_mode'='broken' and w.counter_key in (c.counter_value,'N:'||c.counter_value,'S:'||upper(c.counter_value))
  loop
    opens:=case when slot.start_at is null then std-interval '180 minutes'
      when slot.start_at ~ '^\d{1,2}:' then std::date+slot.start_at::time else slot.start_at::timestamp end;
    closes:=case when slot.end_at is null then std-interval '50 minutes'
      when slot.end_at ~ '^\d{1,2}:' then std::date+slot.end_at::time else slot.end_at::timestamp end;
    if opens>closes and slot.start_at ~ '^\d{1,2}:' then opens:=opens-interval '1 day'; end if;
    if opens>=closes then raise exception 'Giờ đóng quầy phải sau giờ mở quầy.' using errcode='22023'; end if;
    select l.name into locked from public.operational_checkin_counter_locks l
      join public.operational_checkin_counter_lock_members m on m.lock_id=l.id
      join public.operational_checkin_all_counters c on c.id=m.counter_id
      where l.enabled and upper(ltrim(trim(c.label),'0'))=upper(ltrim(slot.label,'0'))
        and l.start_time::timestamp<closes and l.end_time::timestamp>opens limit 1;
    if found then raise exception 'Quầy % đang bị khóa: %',slot.label,locked using errcode='PT409'; end if;
  end loop;
end $$;
revoke all on function public.validate_operational_allocation_v1(jsonb,text[]) from public,anon,authenticated;

create function public.apply_operational_edits_v1(
  p_request_id uuid, p_expected_revision bigint, p_changes jsonb, p_schedule boolean, p_retry boolean
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public set statement_timeout='10s' as $$
declare
  actor uuid:=auth.uid();
  original jsonb:=jsonb_build_object('revision',p_expected_revision::text,'changes',p_changes,'schedule',p_schedule);
  receipt public.operational_mutation_receipts%rowtype;
  rev bigint;
  change jsonb; patch jsonb; expected jsonb; cur jsonb; field text; leg uuid;
  changes jsonb:='[]'; v_result jsonb; inverse jsonb:='[]';
  event public.operational_change_events%rowtype;
  source_seq bigint;
  strict_batch boolean;
begin
  if actor is null or public.app_operator_has_permission('daily.write') is not true then
    raise exception 'Missing required permission: daily.write' using errcode='42501';
  end if;
  if p_request_id is null or p_expected_revision is null or p_schedule is null or p_retry is null
     or jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes) not between 1 and 100 then
    raise exception 'Request ID, revision, flags and 1-100 changes are required' using errcode='22023';
  end if;
  -- Same lock order as import/publish and strict v1. Retry is not part of request identity.
  select revision into strict rev from public.operational_workspace_revision where singleton for update;
  select * into receipt from public.operational_mutation_receipts where actor_id=actor and request_id=p_request_id;
  if found then
    if receipt.request_payload=original or (p_retry and receipt.request_payload=original-'schedule') then return receipt.result; end if;
    raise exception 'Request ID reused with different payload' using errcode='22023';
  end if;
  select exists(select from jsonb_array_elements(p_changes) c where c->'patch' ?|
    array['status','deletion_reason','linked_leg_id','turnaround_id','link_type','pair_anchor_date']) into strict_batch;
  if strict_batch then
    -- Never rebase deletes, cancellations or either half of a pairing batch.
    rev:=p_expected_revision;
    changes:=p_changes;
  else
    for change in select value from jsonb_array_elements(p_changes) loop
      leg:=(change->>'legId')::uuid; patch:=change->'patch'; expected:=change->'expected';
      if jsonb_typeof(patch) is distinct from 'object' or jsonb_typeof(expected) is distinct from 'object'
         or coalesce(change->>'counterIntent','replace') not in ('delta','replace') then
        raise exception 'Invalid patch, preimage or counter intent' using errcode='22023';
      end if;
      select to_jsonb(l)||jsonb_build_object(
        'counters',coalesce((select jsonb_agg(to_jsonb(c)-'leg_id' order by counter_group,item_index)
          from public.operational_leg_counters c where c.leg_id=leg),'[]'::jsonb),
        'checkin_windows',coalesce((select jsonb_agg(to_jsonb(w)-'leg_id' order by counter_key)
          from public.operational_leg_checkin_windows w where w.leg_id=leg),'[]'::jsonb))
        into cur from public.operational_flight_legs l where l.leg_id=leg and l.status='active';
      if not found then raise exception 'Chuyến bay đã bị xóa, hủy hoặc thay thế. Hãy tải lại lịch.' using errcode='P0002'; end if;
      if change ? 'undoOf' then
        select e.server_seq into source_seq from public.operational_change_events e
          join public.operational_mutation_receipts r using(actor_id,request_id)
          where e.actor_id=actor and e.request_id=(change->>'undoOf')::uuid and e.target_id=leg::text
            and r.result->'undoChanges'=p_changes;
        if not found then raise exception 'Không tìm thấy thao tác gốc để hoàn tác.' using errcode='22023'; end if;
        if exists(select from public.operational_change_events e where e.target_id=leg::text and e.server_seq>source_seq
          and e.changed_fields && array(select jsonb_object_keys(patch))) then
          raise exception 'Không thể hoàn tác vì dữ liệu đã được sửa tiếp.' using errcode='PT409';
        end if;
      end if;
      for field in select jsonb_object_keys(patch) loop
        if not (expected ? field) then raise exception 'Missing preimage: %',field using errcode='22023'; end if;
        if (p_retry or change ? 'undoOf') and cur->field is distinct from expected->field then
          raise exception 'Dữ liệu % đã thay đổi (hiện tại: %). Hãy kiểm tra và sửa lại nếu vẫn muốn thay thế.',field,cur->field using errcode='PT409';
        end if;
        if change->>'counterIntent'='delta' and field in ('counters','checkin_windows') then
          patch:=jsonb_set(patch,array[field],public.merge_operational_allocation_v1(field,expected->field,patch->field,cur->field));
        end if;
      end loop;
      -- A replaced/removed counter may no longer own an individual window.
      if patch ? 'counters' or patch ? 'checkin_windows' then
        select coalesce(jsonb_agg(w order by w->>'counter_key'),'[]'::jsonb) into expected
          from jsonb_array_elements(coalesce(patch->'checkin_windows',cur->'checkin_windows')) w
          where exists(select from jsonb_array_elements(coalesce(patch->'counters',cur->'counters')) c
            where upper(c->>'counter_value')=regexp_replace(upper(w->>'counter_key'),'^[NS]:',''));
        if patch ? 'checkin_windows' or expected<>cur->'checkin_windows' then patch:=patch||jsonb_build_object('checkin_windows',expected); end if;
      end if;
      changes:=changes||jsonb_build_object('legId',leg,'patch',patch,'expected',cur);
    end loop;
  end if;
  v_result:=case when p_schedule then public.apply_operational_flight_schedule_changes_v1(p_request_id,rev,changes)
    else public.apply_operational_resource_changes_v1(p_request_id,rev,changes) end;
  -- Use the canonical audit rows, not the client snapshot, for inverses. The
  -- underlying receipt, history and notifications roll back together on failure.
  for event in select e.* from public.operational_change_events e
    where e.actor_id=actor and e.request_id=p_request_id order by e.server_seq loop
    perform public.validate_operational_allocation_v1(event.after_state,event.changed_fields);
    if not strict_batch and not (p_changes->0 ? 'undoOf') then
      select jsonb_object_agg(k,event.before_state->k),jsonb_object_agg(k,event.after_state->k)
        into patch,expected from unnest(event.changed_fields) k;
      inverse:=inverse||jsonb_build_object('legId',event.target_id,'patch',patch,'expected',expected,'undoOf',p_request_id);
    end if;
  end loop;
  v_result:=v_result||jsonb_build_object('undoChanges',inverse);
  update public.operational_mutation_receipts set request_payload=original,result=v_result
    where actor_id=actor and request_id=p_request_id;
  return v_result;
end $$;
revoke all on function public.apply_operational_edits_v1(uuid,bigint,jsonb,boolean,boolean) from public,anon;
grant execute on function public.apply_operational_edits_v1(uuid,bigint,jsonb,boolean,boolean) to authenticated;
notify pgrst, 'reload schema';
commit;
