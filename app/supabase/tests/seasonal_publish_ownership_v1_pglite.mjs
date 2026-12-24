import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { openM0FixtureDb, seedM0OperatorsAndSeasons, seasonalRow } from './seasonal_operational_separation_fixture.mjs';
const ctx = await openM0FixtureDb();
const { db, asAdmin, asWriter } = ctx;
const first = async (q, args = []) => (await db.query(q, args)).rows[0];
try {
  await seedM0OperatorsAndSeasons(ctx);
  const { d1, d2 } = await first("select (current_date+400)::text d1,(current_date+401)::text d2");
  await asWriter();
  const req = randomUUID();
  const staged = (await first('select public.stage_seasonal_draft_import_v1($1) j',[JSON.stringify({requestId:req,checksum:req,seasonCode:'W99',expectedRevision:'0',fileName:'adopt.xlsx',sourceRows:[seasonalRow({rowIndex:1,effective:d1,discontinue:d2,arrFlight:'701',arrRoute:'TPE',sta:'12:55'})]})])).j;
  const season = (await first('select public.commit_seasonal_draft_import_v1($1,$2) j',[staged.batchId,staged.previewHash])).j.seasonId;
  await asAdmin();
  await db.query("insert into public.seasons(id,season_code,name,file_name,uploaded_at,effective_start,effective_end,total_legs,total_source_rows,data_version) values('ownership-next','S00','next','',0,$1,$1,0,0,0)",[d2]);
  const manual = (await first("insert into public.operational_flight_legs(leg_key,operational_date,scheduled_date,scheduled_time,side,airline,flight_number,source_type,route,gate,pax,counter_token) values ('A'||chr(31)||$1::date::text||chr(31)||'JX'||chr(31)||'JX701',$1,$1,'11:55','ARR','JX','JX701','operational_manual','TPE',9,42,'C8') returning leg_id",[d1])).leg_id;
  await db.query("insert into public.operational_leg_counters values ($1,'T1',0,'C8')",[manual]);
  const preview = async () => (await first('select public.preview_seasonal_publish_v1($1,$2) j',[season,randomUUID()])).j;
  const publish = async (p,ack) => (await first('select public.commit_seasonal_publish_v1($1,$2,$3,null,$4) j',[season,p.previewId,p.previewHash,ack])).j;
  const confirm = async (p,ids) => (await first('select public.commit_seasonal_publish_v1($1,$2,$3,null,true,$4::text[]) j',[season,p.previewId,p.previewHash,ids])).j;
  for (const mode of ['route','partner','both','compatible','overnight']) {
    await db.exec('begin');
    const routeChanged = mode==='route' || mode==='both';
    const partnerChanged = mode==='partner' || mode==='both';
    if (routeChanged) await db.query("update public.operational_flight_legs set route='KIX' where leg_id=$1",[manual]);
    let peer;
    if (partnerChanged || mode==='compatible') {
      peer = (await first(`insert into public.operational_flight_legs(leg_key,operational_date,scheduled_date,scheduled_time,side,airline,flight_number,source_type,route)
        values ('D'||chr(31)||$1::date::text||chr(31)||'JX'||chr(31)||'JX702',$1,$1,'14:00','DEP','JX','JX702','operational_manual','TPE') returning leg_id`,[d1])).leg_id;
      await db.query(`update public.operational_flight_legs set linked_leg_id=case when leg_id=$1 then $2::uuid else $1 end,
        turnaround_id='pair',link_type='sameday',pair_anchor_date=$3 where leg_id in ($1,$2)`,[manual,peer,d1]);
    }
    const newPartner = mode==='compatible' ? 'JX702' : 'JX703';
    if (mode!=='route') {
      const {draft_id:arrival}=await first("select draft_id from public.seasonal_flight_drafts where season_id=$1 and date=$2",[season,d1]);
      const pair={turnaround_id:'plan-pair',link_type:mode==='overnight'?'overnight':'sameday',pair_anchor_date:d1};
      await db.query(`update public.seasonal_flight_drafts set linked_draft_id='paired-dep',turnaround_id='plan-pair',link_type=$3,pair_anchor_date=$4
        where season_id=$1 and draft_id=$2`,[season,arrival,pair.link_type,d1]);
      await db.query(`insert into public.seasonal_flight_drafts select (jsonb_populate_record(f,$3::jsonb)).*
        from public.seasonal_flight_drafts f where season_id=$1 and draft_id=$2`,[season,arrival,JSON.stringify({...pair,
        draft_id:'paired-dep',type:'D',flight_number:newPartner,linked_draft_id:arrival,scheduled_date:mode==='overnight'?d2:d1,
        date:mode==='overnight'?d2:d1,operational_date:d1,schedule:mode==='overnight'?'00:20':'14:00'})]);
    }
    await asWriter();
    const candidate=await preview();
    assert.equal(candidate.status,'ready',JSON.stringify(candidate.preview.diagnostics));
    if (routeChanged || partnerChanged) {
      const [change]=candidate.preview.adoptionConflicts;
      assert.equal(change.routeChanged,routeChanged);
      assert.equal(change.partnerChanged,partnerChanged);
      if (peer) {
        assert.equal(change.oldPartner,'JX702');
        assert.equal(change.newPartner,'JX703');
      }
      for (const ids of [[],['wrong']]) {
        await db.exec('savepoint denial');
        await assert.rejects(()=>ids.length ? confirm(candidate,ids) : publish(candidate,true),e=>e.code==='22023');
        await db.exec('rollback to denial');
      }
      assert.equal((await confirm(candidate,[change.draftId])).status,'committed');
    } else {
      assert.deepEqual(candidate.preview.adoptionConflicts,[]);
      assert.equal((await publish(candidate,true)).status,'committed');
    }
    await asAdmin();
    const partner=await first('select leg_id,linked_leg_id from public.operational_flight_legs where source_season_id=$1 and flight_number=$2',[season,newPartner]);
    if (mode!=='route') assert.equal(partner.linked_leg_id,manual);
    if (mode==='compatible') assert.equal(partner.leg_id,peer);
    assert.deepEqual(await first('select route,source_type,gate,linked_leg_id from public.operational_flight_legs where leg_id=$1',[manual]),
      {route:'TPE',source_type:'published_seasonal',gate:9,linked_leg_id:partner?.leg_id??null});
    if (partnerChanged) assert.deepEqual(await first('select source_type,linked_leg_id,turnaround_id from public.operational_flight_legs where leg_id=$1',[peer]),
      {source_type:'operational_manual',linked_leg_id:null,turnaround_id:null});
    await db.exec('rollback');
  }
  // A preview cannot silently overwrite an allocation changed after it was reviewed.
  await db.exec('begin');
  await asWriter();
  const beforeEdit = await preview();
  await first('select public.apply_operational_edits_v1($1,0,$2,false,false)', [randomUUID(),
    JSON.stringify([{legId:manual,expected:{gate:9},patch:{gate:8}}])]);
  await db.exec('savepoint changed');
  await assert.rejects(() => publish(beforeEdit,true), {code:'PT409'});
  await db.exec('rollback to changed');
  assert.equal((await publish(await preview(),true)).status,'committed');
  await asAdmin();
  assert.equal((await first('select gate from public.operational_flight_legs where leg_id=$1',[manual])).gate,8);
  await db.exec('rollback');
  await asWriter();
  const p = await preview();
  assert.deepEqual(p.preview.adoptionConflicts,[]);
  assert.equal(p.status,'ready'); assert.equal(p.preview.manualAdoptionCount,1); assert.deepEqual(p.preview.nextSeasonSkippedDays,[d2]); assert.equal(p.preview.operationalCounts.write,1);
  await assert.rejects(()=>publish(p,false),e=>e.code==='PT409');
  assert.equal((await publish(p,true)).status,'committed');
  await asAdmin();
  assert.deepEqual(await first('select scheduled_time::text,gate,pax,counter_token,source_type,source_season_id from public.operational_flight_legs where leg_id=$1',[manual]),{scheduled_time:'12:55:00',gate:9,pax:42,counter_token:'C8',source_type:'published_seasonal',source_season_id:season});
  assert.equal((await first('select count(*)::int n from public.operational_leg_counters where leg_id=$1',[manual])).n,1);
  await asWriter(); const repeat = await preview(); assert.equal(repeat.preview.publishKind,'noop'); assert.equal(repeat.preview.manualAdoptionCount,0);
  console.log('Manual adoption, acknowledgement, resource persistence, season cutoff and repeat noop passed');
} finally { await db.close(); }
