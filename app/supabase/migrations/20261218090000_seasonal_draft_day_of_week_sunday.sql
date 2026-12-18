-- Fix draft day_of_week contract: JS getUTCDay() uses 0=Sunday..6=Saturday,
-- while apply_seasonal_draft_changes_v1 used Postgres ISODOW (Sunday=7).
-- Also repair existing drafts and normalize historical published-snapshot reads
-- without mutating immutable published snapshot payloads/checksums.
begin;
set local lock_timeout = '15s';
set local statement_timeout = '300s';

CREATE OR REPLACE FUNCTION public.apply_seasonal_draft_changes_v1(p_season_id text, p_request_id uuid, p_expected_revision bigint, p_changes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
 SET statement_timeout TO '15s'
AS $function$
declare
  v_actor uuid:=auth.uid(); v_revision bigint; v_change jsonb; v_patch jsonb; v_field text; v_id text;
  v_old public.seasonal_flight_drafts%rowtype; v_new public.seasonal_flight_drafts%rowtype;
  v_receipt public.seasonal_draft_mutation_receipts%rowtype;
  v_request jsonb:=jsonb_build_object('seasonId',p_season_id,'revision',p_expected_revision::text,'changes',p_changes);
  v_before jsonb; v_after jsonb; v_events jsonb; v_result jsonb; v_seq bigint; v_start_seq bigint; v_new_row boolean;
  v_ids text[]; v_pair_ids text[]:='{}'; v_time time; v_date date; v_invalid boolean;
  v_allowed text[]:=array['type','airline','flight_number','raw_flight_number','request_status_code','route','schedule','aircraft','category',
    'code_shares','int_dom_ind','pax','gate','stand','carousel','mct','fb','lb','bhs','ghs','date','scheduled_date','scheduled_time',
    'flight_series_id','day_of_week','linked_draft_id','turnaround_id','link_type','pair_anchor_date',
    'status','deletion_reason','counters','checkin_windows','check_in_start','check_in_end','check_in_allocation_mode'];
begin
  if v_actor is null or (public.app_operator_has_permission('seasonal.write') or public.app_operator_has_permission('detailed.write')) is not true then
    raise exception 'Planning write permission is required' using errcode='42501';
  end if;
  if p_request_id is null or p_expected_revision is null or jsonb_typeof(p_changes) is distinct from 'array'
    or jsonb_array_length(p_changes) not between 1 and 10000 then raise exception 'Request, revision and 1-10000 changes are required' using errcode='22023'; end if;
  perform 1 from public.seasons where id=p_season_id for update;
  if not found then raise exception 'Season not found' using errcode='P0002'; end if;
  insert into public.seasonal_draft_workspace(season_id) values(p_season_id) on conflict do nothing;
  select revision into strict v_revision from public.seasonal_draft_workspace where season_id=p_season_id for update;
  select * into v_receipt from public.seasonal_draft_mutation_receipts where actor_id=v_actor and request_id=p_request_id;
  if found then
    if v_receipt.request_payload is distinct from v_request then raise exception 'Request ID reused with different payload' using errcode='22023'; end if;
    return v_receipt.result;
  end if;
  if v_revision<>p_expected_revision then raise exception 'Draft revision changed' using errcode='40001'; end if;
  select array_agg(x->>'draftId') into v_ids from jsonb_array_elements(p_changes) x;
  if exists(select 1 from unnest(v_ids) id group by id having count(*)>1) or array_position(v_ids,null) is not null
    or exists(select 1 from unnest(v_ids) id where btrim(id)='') then raise exception 'Draft IDs must be present and distinct' using errcode='22023'; end if;
  select coalesce(max(server_seq),0) into v_start_seq from public.seasonal_draft_events where season_id=p_season_id;
  for v_change in select x from jsonb_array_elements(p_changes) x order by x->>'draftId' loop
    v_id:=v_change->>'draftId'; v_patch:=v_change->'patch';
    if jsonb_typeof(v_patch) is distinct from 'object' or v_patch='{}' then raise exception 'Nonempty patch required' using errcode='22023'; end if;
    select * into v_old from public.seasonal_flight_drafts where draft_id=v_id for update;
    v_new_row:=not found;
    if not v_new_row and v_old.season_id<>p_season_id then raise exception 'Draft belongs to another season' using errcode='42501'; end if;
    if v_new_row then
      if v_change->'expected' is distinct from 'null'::jsonb then raise exception 'New draft requires null preimage' using errcode='40001'; end if;
      insert into public.seasonal_flight_drafts(draft_id,season_id,type,source_kind,source_side,action,updated_by)
        values(v_id,p_season_id,coalesce(v_patch->>'type','A'),'manual',case v_patch->>'type' when 'D' then 'DEP' else 'ARR' end,'added',v_actor)
        returning * into v_old;
      v_before:=null;
    else
      if jsonb_typeof(v_change->'expected') is distinct from 'object' then raise exception 'Field preimage required' using errcode='22023'; end if;
      v_before:=to_jsonb(v_old);
    end if;
    for v_field in select jsonb_object_keys(v_patch) loop
      if not(v_field=any(v_allowed)) then raise exception 'Unsupported draft field: %',v_field using errcode='22023'; end if;
      if not v_new_row and (not(v_change->'expected' ? v_field) or v_change->'expected'->v_field is distinct from v_before->v_field) then
        raise exception 'Draft field preimage changed: %',v_field using errcode='40001';
      end if;
    end loop;
    v_new:=jsonb_populate_record(v_old,v_patch);
    if v_new_row or v_patch ?| array['date','scheduled_date','schedule','scheduled_time'] then
      v_date:=coalesce(nullif(case when v_patch ? 'scheduled_date' then v_new.scheduled_date when v_patch ? 'date' then v_new.date else v_new.scheduled_date end,''),nullif(v_new.date,''))::date;
      v_time:=coalesce(nullif(case when v_patch ? 'schedule' then v_new.schedule when v_patch ? 'scheduled_time' then v_new.scheduled_time else v_new.schedule end,''),nullif(v_new.scheduled_time,''))::time;
      if v_date is null or not isfinite(v_date) or v_time is null then raise exception 'Scheduled date and time required' using errcode='22023'; end if;
      if v_patch ?& array['schedule','scheduled_time'] and v_new.schedule is distinct from v_new.scheduled_time then
        raise exception 'Conflicting scheduled times' using errcode='22023'; end if;
      if v_patch ?& array['date','scheduled_date'] and v_new.date is distinct from v_new.scheduled_date then
        raise exception 'Conflicting scheduled dates' using errcode='22023'; end if;
      v_new.date:=v_date::text; v_new.scheduled_date:=v_date::text;
      v_new.schedule:=to_char(v_time,'HH24:MI'); v_new.scheduled_time:=v_new.schedule;
      v_new.operational_date:=public.seasonal_operational_date_v2(v_date,v_time)::text;
      v_new.day_of_week:=extract(dow from v_date)::integer;
    end if;
    v_new.airline:=upper(btrim(v_new.airline)); v_new.flight_number:=upper(btrim(v_new.flight_number));
    if v_new.airline='' or v_new.flight_number='' or btrim(v_new.route)='' then raise exception 'Flight identity and route required' using errcode='22023'; end if;
    if v_new.gate<=0 or v_new.carousel<=0 then raise exception 'Gate/carousel must be positive' using errcode='22023'; end if;
    if jsonb_typeof(v_new.counters) is distinct from 'array' or jsonb_typeof(v_new.checkin_windows) is distinct from 'array' then
      raise exception 'Allocation children must be arrays' using errcode='22023'; end if;
    if v_patch ? 'counters' then
      select coalesce(jsonb_agg(to_jsonb(c) order by counter_group,item_index),'[]'::jsonb),
        coalesce(bool_or(counter_group is null or item_index is null or item_index<0 or counter_value is null),false)
          or count(*)<>count(distinct(counter_group,item_index))
        into v_new.counters,v_invalid
        from jsonb_to_recordset(v_new.counters) c(counter_group text,item_index integer,counter_value text);
      if v_invalid then raise exception 'Invalid counters' using errcode='22023'; end if;
    end if;
    if v_patch ? 'checkin_windows' then
      select coalesce(jsonb_agg(to_jsonb(w) order by counter_key),'[]'::jsonb),
        coalesce(bool_or(counter_key is null or window_start is null or window_end is null),false) or count(*)<>count(distinct counter_key)
        into v_new.checkin_windows,v_invalid
        from jsonb_to_recordset(v_new.checkin_windows) w(counter_key text,window_start text,window_end text);
      if v_invalid then raise exception 'Invalid check-in windows' using errcode='22023'; end if;
    end if;
    v_new.source_side:=case v_new.type when 'A' then 'ARR' else 'DEP' end;
    v_new.action:=case when v_new.status='deleted' then 'deleted' when v_old.action='added' then 'added' else 'modified' end;
    if v_new.status='active' then v_new.deletion_reason:=null; end if;
    if v_new.status='deleted' then
      v_new.linked_draft_id:=null; v_new.turnaround_id:=null; v_new.link_type:=null; v_new.pair_anchor_date:=null;
    end if;
    if v_patch ?| array['linked_draft_id','turnaround_id','link_type','pair_anchor_date','status','type'] then
      v_new.link_id:=coalesce(v_new.turnaround_id,v_id);
      v_new.linked_source_row_index:=null;
      v_pair_ids:=array_append(array_append(v_pair_ids,v_id),v_old.linked_draft_id);
    end if;
    update public.seasonal_flight_drafts set type=v_new.type,airline=v_new.airline,flight_number=v_new.flight_number,
      raw_flight_number=v_new.raw_flight_number,request_status_code=v_new.request_status_code,route=v_new.route,schedule=v_new.schedule,
      aircraft=v_new.aircraft,category=v_new.category,code_shares=v_new.code_shares,int_dom_ind=v_new.int_dom_ind,pax=v_new.pax,
      gate=v_new.gate,stand=v_new.stand,carousel=v_new.carousel,mct=v_new.mct,fb=v_new.fb,lb=v_new.lb,bhs=v_new.bhs,ghs=v_new.ghs,
      date=v_new.date,scheduled_date=v_new.scheduled_date,scheduled_time=v_new.scheduled_time,operational_date=v_new.operational_date,
      flight_series_id=v_new.flight_series_id,day_of_week=v_new.day_of_week,source_side=v_new.source_side,
      linked_draft_id=v_new.linked_draft_id,turnaround_id=v_new.turnaround_id,link_type=v_new.link_type,pair_anchor_date=v_new.pair_anchor_date,
      link_id=v_new.link_id,linked_source_row_index=v_new.linked_source_row_index,
      status=v_new.status,action=v_new.action,deletion_reason=v_new.deletion_reason,counters=v_new.counters,checkin_windows=v_new.checkin_windows,
      check_in_start=v_new.check_in_start,check_in_end=v_new.check_in_end,check_in_allocation_mode=v_new.check_in_allocation_mode,
      lifecycle_changed_at=case when v_old.status is distinct from v_new.status then now() else lifecycle_changed_at end,
      lifecycle_changed_by=case when v_old.status is distinct from v_new.status then v_actor else lifecycle_changed_by end,
      updated_at=now(),updated_by=v_actor where draft_id=v_id returning to_jsonb(seasonal_flight_drafts.*) into v_after;
    -- Shared sequence for native draft writers; backfill is disabled once they write.
    v_seq:=nextval('public.seasonal_draft_event_seq');
    insert into public.seasonal_draft_events(season_id,client_id,op_id,actor_user_id,server_seq,target_id,changed_fields,before_state,after_state)
      values(p_season_id,'draft-v1:'||v_actor::text,p_request_id::text||':'||v_id,v_actor,v_seq,v_id,
        array(select jsonb_object_keys(v_patch)),v_before,v_after);
  end loop;
  -- Deleting one half also clears its survivor. Defer until all explicit patches
  -- pass their original preimages; a survivor may itself occur in this batch.
  for v_old in select * from public.seasonal_flight_drafts d
    where d.season_id=p_season_id and d.status='active' and d.linked_draft_id in(
      select draft_id from public.seasonal_flight_drafts where draft_id=any(v_ids) and status='deleted'
    ) order by draft_id for update
  loop
    update public.seasonal_flight_drafts set linked_draft_id=null,turnaround_id=null,link_type=null,pair_anchor_date=null,
      link_id=draft_id,linked_source_row_index=null,
      action=case when action='added' then action else 'modified' end,updated_at=now(),updated_by=v_actor
      where draft_id=v_old.draft_id returning to_jsonb(seasonal_flight_drafts.*) into v_after;
    v_seq:=nextval('public.seasonal_draft_event_seq');
    insert into public.seasonal_draft_events(season_id,client_id,op_id,actor_user_id,server_seq,target_id,changed_fields,before_state,after_state)
      values(p_season_id,'draft-v1:'||v_actor::text,p_request_id::text||':'||v_old.draft_id||':unlink',v_actor,v_seq,v_old.draft_id,
        array['linked_draft_id','turnaround_id','link_type','pair_anchor_date','link_id','linked_source_row_index'],to_jsonb(v_old),v_after);
  end loop;
  if exists(select 1 from public.seasonal_flight_drafts d left join public.seasonal_flight_drafts other on other.draft_id=d.linked_draft_id
    where d.draft_id=any(v_pair_ids) and (
      (d.linked_draft_id is null and (d.turnaround_id is not null or d.link_type is not null or d.pair_anchor_date is not null))
      or (d.linked_draft_id is not null and (d.status<>'active' or other.status is distinct from 'active'
        or other.season_id is distinct from d.season_id or other.linked_draft_id is distinct from d.draft_id
        or other.type=d.type or d.turnaround_id is null or other.turnaround_id is distinct from d.turnaround_id
        or d.link_type is null or other.link_type is distinct from d.link_type or d.pair_anchor_date is null or other.pair_anchor_date is distinct from d.pair_anchor_date))
    )) then raise exception 'Draft pairing must be reciprocal, active and within the season' using errcode='22023'; end if;
  select revision into v_revision from public.seasonal_draft_workspace where season_id=p_season_id;
  -- Aggregate once; appending full JSON rows in the loop makes a seasonal group quadratic.
  select coalesce(jsonb_agg(jsonb_build_object('draftId',target_id,'serverSeq',server_seq::text,'after',after_state) order by server_seq),'[]')
    into v_events from public.seasonal_draft_events where season_id=p_season_id and server_seq>v_start_seq;
  v_result:=jsonb_build_object('status','committed','requestId',p_request_id,'revision',v_revision::text,'events',v_events);
  insert into public.seasonal_draft_mutation_receipts(actor_id,request_id,season_id,request_payload,result) values(v_actor,p_request_id,p_season_id,v_request,v_result);
  return v_result;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.seasonal_published_flight_to_draft_json_v1(f jsonb, p_season_id text)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  select jsonb_build_object(
    'draft_id', coalesce(f->>'draftId', f->>'draft_id'),
    'season_id', p_season_id,
    'link_id', coalesce(f->>'linkId', f->>'link_id', f->>'turnaroundId', f->>'turnaround_id', ''),
    'type', f->>'type',
    'airline', coalesce(f->>'airline', ''),
    'flight_number', coalesce(f->>'flightNumber', f->>'flight_number', ''),
    'raw_flight_number', coalesce(f->>'rawFlightNumber', f->>'raw_flight_number', ''),
    'request_status_code', coalesce(f->>'requestStatusCode', f->>'request_status_code'),
    'route', coalesce(f->>'route', ''),
    'schedule', coalesce(f->>'schedule', ''),
    'aircraft', coalesce(f->>'aircraft', ''),
    'category', coalesce(f->>'category', ''),
    'code_shares', coalesce(f->>'codeShares', f->>'code_shares'),
    'int_dom_ind', coalesce(f->>'intDomInd', f->>'int_dom_ind'),
    'pax', case when f->>'pax' is not null and btrim(f->>'pax') <> '' then (f->>'pax')::integer else null end,
    'gate', case when f->>'gate' is not null and btrim(f->>'gate') <> '' then (f->>'gate')::integer else null end,
    'stand', nullif(btrim(coalesce(f->>'stand', '')), ''),
    'carousel', case when f->>'carousel' is not null and btrim(f->>'carousel') <> '' then (f->>'carousel')::integer else null end,
    'mct', coalesce(f->>'mct', null),
    'fb', coalesce(f->>'fb', null),
    'lb', coalesce(f->>'lb', null),
    'bhs', coalesce(f->>'bhs', null),
    'ghs', coalesce(f->>'ghs', null),
    'date', coalesce(f->>'date', ''),
    'scheduled_date', coalesce(f->>'scheduledDate', f->>'scheduled_date'),
    'scheduled_time', coalesce(f->>'scheduledTime', f->>'scheduled_time'),
    'operational_date', coalesce(f->>'operationalDate', f->>'operational_date'),
    'iata_season_code', coalesce(f->>'iataSeasonCode', f->>'iata_season_code'),
    'flight_series_id', coalesce(f->>'flightSeriesId', f->>'flight_series_id'),
    'day_of_week', (coalesce((f->>'dayOfWeek')::integer, (f->>'day_of_week')::integer, 0) % 7)
  ) || jsonb_build_object(
    'action', case when coalesce(f->>'status', 'active') = 'deleted' then 'deleted' else coalesce(f->>'action', null) end,
    'source_row_index', coalesce((f->>'sourceRowIndex')::integer, (f->>'source_row_index')::integer, 0),
    'linked_source_row_index', case when f->>'linkedSourceRowIndex' is not null and btrim(f->>'linkedSourceRowIndex') <> '' then (f->>'linkedSourceRowIndex')::integer
                                    when f->>'linked_source_row_index' is not null and btrim(f->>'linked_source_row_index') <> '' then (f->>'linked_source_row_index')::integer else null end,
    'link_type', coalesce(f->>'linkType', f->>'link_type'),
    'pair_anchor_date', coalesce(f->>'pairAnchorDate', f->>'pair_anchor_date'),
    'linked_draft_id', coalesce(f->>'linkedDraftId', f->>'linked_draft_id'),
    'turnaround_id', coalesce(f->>'turnaroundId', f->>'turnaround_id'),
    'source_kind', coalesce(f->>'sourceKind', f->>'source_kind', 'imported'),
    'source_side', coalesce(f->>'sourceSide', f->>'source_side', case coalesce(f->>'type', 'A') when 'A' then 'ARR' else 'DEP' end),
    'status', coalesce(f->>'status', 'active'),
    'deletion_reason', case when coalesce(f->>'status', 'active') = 'deleted' then coalesce(f->>'deletionReason', f->>'deletion_reason', 'restored_as_deleted') else null end,
    'source_import_batch_id', case when f->>'sourceImportBatchId' is not null and btrim(f->>'sourceImportBatchId') <> '' then (f->>'sourceImportBatchId')::uuid
                                   when f->>'source_import_batch_id' is not null and btrim(f->>'source_import_batch_id') <> '' then (f->>'source_import_batch_id')::uuid else null end,
    'source_import_staging_row_index', case when f->>'sourceImportStagingRowIndex' is not null and btrim(f->>'sourceImportStagingRowIndex') <> '' then (f->>'sourceImportStagingRowIndex')::integer
                                           when f->>'source_import_staging_row_index' is not null and btrim(f->>'source_import_staging_row_index') <> '' then (f->>'source_import_staging_row_index')::integer else null end,
    'source_file_hash', coalesce(f->>'sourceFileHash', f->>'source_file_hash'),
    'supersedes_draft_id', coalesce(f->>'supersedesDraftId', f->>'supersedes_draft_id'),
    'counters', coalesce(f->'counters', '[]'::jsonb),
    'checkin_windows', coalesce(f->'checkinWindows', f->'checkin_windows', '[]'::jsonb),
    'check_in_start', coalesce(f->>'checkInStart', f->>'check_in_start'),
    'check_in_end', coalesce(f->>'checkInEnd', f->>'check_in_end'),
    'check_in_allocation_mode', coalesce(f->>'checkInAllocationMode', f->>'check_in_allocation_mode')
  );
$function$
;

CREATE OR REPLACE FUNCTION public.seasonal_planning_diff_v1(p_before jsonb, p_after jsonb)
 RETURNS TABLE(change_type text, flight_key text, source_draft_id text, operational_date date, side text, airline text, flight_number text, before_state jsonb, after_state jsonb, changed_fields text[])
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 with old_rows as (
   select f->>'draftId' id,f->>'supersedesDraftId' supersedes_id,f->>'schedule' schedule,
     coalesce(nullif(f->>'operationalDate',''),public.seasonal_operational_date_v2(
       coalesce(nullif(f->>'scheduledDate',''),f->>'date')::date,coalesce(nullif(f->>'schedule',''),f->>'scheduledTime')::time)::text)::date op_date,
     case f->>'type' when 'A' then 'ARR' else 'DEP' end side,
     f->>'airline' airline,f->>'flightNumber' flight_number,
     concat_ws(chr(31),f->>'type',
       coalesce(nullif(f->>'operationalDate',''),public.seasonal_operational_date_v2(
         coalesce(nullif(f->>'scheduledDate',''),f->>'date')::date,coalesce(nullif(f->>'schedule',''),f->>'scheduledTime')::time)::text),
       upper(btrim(f->>'airline')),upper(btrim(f->>'flightNumber'))) k,
     f
   from jsonb_array_elements(coalesce(p_before->'flights','[]')) f where f->>'status'='active'
 ), new_rows as (
   select f->>'draftId' id,f->>'supersedesDraftId' supersedes_id,f->>'schedule' schedule,
     coalesce(nullif(f->>'operationalDate',''),public.seasonal_operational_date_v2(
       coalesce(nullif(f->>'scheduledDate',''),f->>'date')::date,coalesce(nullif(f->>'schedule',''),f->>'scheduledTime')::time)::text)::date op_date,
     case f->>'type' when 'A' then 'ARR' else 'DEP' end side,
     f->>'airline' airline,f->>'flightNumber' flight_number,
     concat_ws(chr(31),f->>'type',
       coalesce(nullif(f->>'operationalDate',''),public.seasonal_operational_date_v2(
         coalesce(nullif(f->>'scheduledDate',''),f->>'date')::date,coalesce(nullif(f->>'schedule',''),f->>'scheduledTime')::time)::text),
       upper(btrim(f->>'airline')),upper(btrim(f->>'flightNumber'))) k,
     f
   from jsonb_array_elements(coalesce(p_after->'flights','[]')) f where f->>'status'='active'
 ), id_matches as materialized (
   select o.id old_id,n.id new_id,
     coalesce(n.id,o.id) draft_id,coalesce(n.op_date,o.op_date) op_date,
     coalesce(n.side,o.side) side,coalesce(n.airline,o.airline) airline,
     coalesce(n.flight_number,o.flight_number) flight_number,coalesce(n.k,o.k) flight_key,
     o.k old_k,n.k new_k,o.f old_f,n.f new_f,
     o.supersedes_id old_supersedes_id,n.supersedes_id new_supersedes_id,
     o.schedule old_schedule,n.schedule new_schedule
   from old_rows o full outer join new_rows n on o.id=n.id
 ), old_unmatched as (
   select old_id id,old_k k,op_date,side,airline,flight_number,old_f f,old_supersedes_id supersedes_id,old_schedule schedule
   from id_matches where new_id is null
 ), new_unmatched as (
   select new_id id,new_k k,op_date,side,airline,flight_number,new_f f,new_supersedes_id supersedes_id,new_schedule schedule
   from id_matches where old_id is null
 ), lineage_candidates as (
   select o.id old_id,n.id new_id,count(*) over(partition by o.id) old_count,count(*) over(partition by n.id) new_count
   from old_unmatched o join new_unmatched n on n.supersedes_id=o.id
 ), lineage_pairs as (
   select old_id,new_id from lineage_candidates where old_count=1 and new_count=1
 ), lineage_conflicts as (
   select old_id,new_id from lineage_candidates where old_count<>1 or new_count<>1
 ), old_without_lineage as (
   select * from old_unmatched where id not in(select old_id from lineage_pairs)
     and id not in(select old_id from lineage_conflicts)
 ), new_without_lineage as (
   select * from new_unmatched where id not in(select new_id from lineage_pairs)
     and id not in(select new_id from lineage_conflicts)
 ), key_candidates as (
   select o.id old_id,n.id new_id,count(*) over(partition by o.id) old_count,count(*) over(partition by n.id) new_count
   from old_without_lineage o join new_without_lineage n using(k)
 ), key_pairs as (
   select old_id,new_id from key_candidates where old_count=1 and new_count=1
 ), old_without_key as (
   select * from old_without_lineage where id not in(select old_id from key_pairs)
 ), new_without_key as (
   select * from new_without_lineage where id not in(select new_id from key_pairs)
 ), time_candidates as (
   select o.id old_id,n.id new_id,count(*) over(partition by o.id) old_count,count(*) over(partition by n.id) new_count
   from old_without_key o join new_without_key n on n.k=o.k and n.schedule=o.schedule
 ), time_pairs as (
   select old_id,new_id from time_candidates where old_count=1 and new_count=1
 ), rematch_pairs as (
   select old_id,new_id from lineage_pairs union all select old_id,new_id from key_pairs union all select old_id,new_id from time_pairs
 ), old_left as (
   select * from old_unmatched where id not in(select old_id from rematch_pairs)
 ), new_left as (
   select * from new_unmatched where id not in(select new_id from rematch_pairs)
 ), ambiguous_keys as (
   select k from old_left intersect select k from new_left
 ), combined as (
   select draft_id,op_date,side,airline,flight_number,flight_key,old_f before_,new_f after_,false ambiguous
   from id_matches where old_id is not null and new_id is not null
   union all
   select n.id,n.op_date,n.side,n.airline,n.flight_number,n.k,o.f,n.f,false
   from rematch_pairs p join old_unmatched o on o.id=p.old_id join new_unmatched n on n.id=p.new_id
   union all
   select o.id,o.op_date,o.side,o.airline,o.flight_number,o.k,o.f,null,
     o.k in(select k from ambiguous_keys) or o.id in(select old_id from lineage_conflicts)
   from old_left o
   union all
   select n.id,n.op_date,n.side,n.airline,n.flight_number,n.k,null,n.f,
     n.k in(select k from ambiguous_keys) or n.id in(select new_id from lineage_conflicts)
   from new_left n
 ), semantic as (
   select draft_id,op_date,side,airline,flight_number,flight_key,before_,after_,ambiguous,
     case when ambiguous then 'ambiguous' when before_ is null then 'added' when after_ is null then 'removed'
       when before_=after_ then 'unchanged'
       when (before_-array['draftId','sourceRowIndex','linkedSourceRowIndex','sourceImportBatchId','sourceImportStagingRowIndex','sourceFileHash','supersedesDraftId','action','status','dayOfWeek'])
            is distinct from
            (after_-array['draftId','sourceRowIndex','linkedSourceRowIndex','sourceImportBatchId','sourceImportStagingRowIndex','sourceFileHash','supersedesDraftId','action','status','dayOfWeek'])
       then 'modified' else 'unchanged' end change_type,
     case when before_ is not null and after_ is not null and before_=after_ then null
       else before_-array['draftId','sourceRowIndex','linkedSourceRowIndex','sourceImportBatchId','sourceImportStagingRowIndex','sourceFileHash','supersedesDraftId','action','status','dayOfWeek'] end before_semantic,
     case when before_ is not null and after_ is not null and before_=after_ then null
       else after_-array['draftId','sourceRowIndex','linkedSourceRowIndex','sourceImportBatchId','sourceImportStagingRowIndex','sourceFileHash','supersedesDraftId','action','status','dayOfWeek'] end after_semantic
   from combined
 )
 select change_type,flight_key,draft_id,op_date,side,airline,flight_number,before_,after_,
   case when change_type in('modified','added','removed','ambiguous') then
     array(select key from jsonb_object_keys(coalesce(before_semantic,'{}')||coalesce(after_semantic,'{}')) key
       where before_semantic->key is distinct from after_semantic->key order by key)
   else array[]::text[] end
 from semantic
$function$
;

-- Repair existing drafts whose day_of_week violates the 0..6 JS contract.
-- Keep an exact pre-repair snapshot so rollback can restore only changed rows.
create table if not exists public.seasonal_day_of_week_repair_20261218 (
  draft_id text primary key,
  season_id text not null,
  repaired_date text not null,
  old_day_of_week integer not null,
  new_day_of_week integer not null
);
revoke all on public.seasonal_day_of_week_repair_20261218 from public, anon, authenticated;

insert into public.seasonal_day_of_week_repair_20261218(draft_id, season_id, repaired_date, old_day_of_week, new_day_of_week)
select d.draft_id, d.season_id, d.date, d.day_of_week, extract(dow from d.date::date)::integer
from public.seasonal_flight_drafts d
where d.date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  and d.day_of_week is distinct from extract(dow from d.date::date)::integer
on conflict (draft_id) do nothing;

update public.seasonal_flight_drafts d
set day_of_week = extract(dow from d.date::date)::integer
where d.date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  and d.day_of_week is distinct from extract(dow from d.date::date)::integer;

do $$
begin
  if exists (
    select 1 from public.seasonal_flight_drafts d
    where d.date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      and d.day_of_week is distinct from extract(dow from d.date::date)::integer
  ) then
    raise exception 'seasonal_flight_drafts day_of_week repair incomplete';
  end if;
end $$;

notify pgrst, 'reload schema';
commit;
