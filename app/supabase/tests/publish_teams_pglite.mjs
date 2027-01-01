import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { renderCards } from '../functions/publish-teams-notify/card.ts';
import { handlePublishTeams } from '../functions/publish-teams-notify/handler.ts';

const db = new PGlite();
const migration = name => readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8');
const summary = '20261230120000_publish_pattern_summary_v1';
const teams = '20270101090000_publish_teams';
const queue = '20270101100000_publish_teams_queue';
const reader = '20270101101000_publish_teams_read';
const calendars = '20270102090000_publish_teams_calendars';
const schema = migration('20260928120000_seasonal_operational_separation_schema');
const table = name => schema.match(new RegExp(`create table if not exists public.${name} \\([\\s\\S]*?\\n\\);`))[0];
try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key, raw_user_meta_data jsonb);
    insert into auth.users values ('00000000-0000-0000-0000-000000000001','{"name":"Điều hành"}');
    create table public.seasonal_flight_drafts(season_id text, draft_id text, primary key(season_id,draft_id));
    create table public.seasons(id text primary key); insert into seasons values ('w');
    ${table('seasonal_publish_versions')}
    alter table seasonal_publish_versions add column publish_sequence bigint generated always as identity, add column publish_kind text default 'release';
    alter table seasonal_publish_versions add column skipped_days jsonb not null default '[]';
    ${table('seasonal_publish_snapshots')}
    ${table('seasonal_publish_diff_entries')}`);
  await db.exec(migration(summary));
  await db.exec(migration(teams));
  await db.exec(migration(queue));
  await db.exec(migration(reader));
  const readerBody = async () => (await db.query("select replace(prosrc,chr(13),'') as body from pg_proc where proname='read_publish_teams'")).rows[0].body;
  const previous = await readerBody();
  await db.exec(migration(calendars));
  const publish = `insert into seasonal_publish_versions(season_id,season_code,version_tag,published_by,published_at,range_start,range_end,snapshot_checksum,added_count,removed_count,modified_count,total_flight_count)
    values ('w','W26',$1,'00000000-0000-0000-0000-000000000001','2026-12-12 03:00Z','2026-10-25','2027-03-27','x',6,6,1,7) returning version_id`;
  const claim = async () => (await db.query('select claim_publish_teams() as job')).rows[0].job;
  await db.exec('begin');
  await db.query(publish, ['W26-10DEC26']);
  await db.exec('rollback');
  assert.equal(await claim(), null);
  const base = (await db.query(publish, ['W26-11DEC26'])).rows[0].version_id;
  const id = (await db.query(publish, ['W26-12DEC26'])).rows[0].version_id;
  const scalar = async (sql, values = []) => Object.values((await db.query(sql, values)).rows[0])[0];
  const read = job => scalar('select read_publish_teams($1,$2,$3)', [job.versionId,job.baseVersionId,job.attemptId]);
  const advance = (job, action, parts = null, http = null, delay = null) => scalar('select advance_publish_teams($1,$2,$3,$4,$5,$6,$7)',
    [job.versionId,job.attemptId,job.partIndex,action,parts && JSON.stringify(parts),http,delay]);
  const resolve = (job, decision) => scalar('select resolve_publish_teams_uncertain($1,$2,$3,$4,$5)',
    [job.versionId,job.partIndex,job.attemptId,decision,'Workflows evidence']);
  const tick = () => db.exec("update publish_teams_deliveries set next_attempt_at=now()-interval '1 second'");
  const expire = () => db.exec("update publish_teams_deliveries set lease_until=now()-interval '1 second' where status='sending'");
  const measure = async label => {
    const t = performance.now();
    const job = await claim();
    const c = performance.now();
    const data = await read(job);
    const r = performance.now();
    const cards = renderCards(data);
    const end = performance.now();
    console.log(label, { claimMs: Math.round(c-t), readMs: Math.round(r-c), bytes: Buffer.byteLength(JSON.stringify(data)),
      throughRenderMs: Math.round(end-t), parts: cards.length });
    assert.ok(c-t < 15000 && end-t < 43000);
    return { job, data, cards };
  };
  await db.query(`insert into seasonal_publish_diff_entries(version_id,base_version_id,season_id,change_type,flight_key,operational_date,side,airline,flight_number,before_state,after_state)
    select $1,$2,'w',case when i=12 then 'modified' when i%2=0 then 'removed' else 'added' end,i::text,
      day,'DEP','VU',num,case when i%2=0 then f||'{"schedule":"19:20"}'::jsonb end,
      case when i%2=1 or i=12 then f||'{"schedule":"19:30"}'::jsonb end
    from generate_series(0,12) i cross join lateral (select date '2027-01-04'+i+i/6 as day, case when i=12 then 'VU123' else 'VU8603' end num) a
    cross join lateral (select jsonb_build_object('draftId',i,'scheduledDate',day,'type','D','airline','VU','flightNumber',num,'status','active') f) b`,[id,base]);
  await db.query(`update seasonal_publish_versions set skipped_days='["2027-01-04","2027-01-05","2027-01-18","2027-01-19","2027-01-20","2027-02-01"]', skipped_day_count=6 where version_id=$1`,[id]);
  await db.query(`update seasonal_publish_diff_entries set before_state=before_state||'{"operationalDate":"2027-01-18"}',
    after_state=after_state||'{"operationalDate":"2027-01-19"}' where version_id=$1 and change_type='modified'`,[id]);
  await db.query(`insert into seasonal_publish_snapshots(version_id,season_id,snapshot_payload,flight_count,checksum)
    select x,'w',jsonb_build_object('flights',jsonb_agg(f)),7,'x' from seasonal_publish_diff_entries
    cross join lateral (values ($1::uuid,before_state),($2::uuid,after_state)) z(x,f) where f is not null group by x`,[base,id]);
  await db.exec('set role service_role');
  const first = await measure('initial');
  assert.equal(first.job.baseVersionId,null);
  assert.deepEqual(first.data.carriers,[{ airline:'VU', designators:2, movements:7 }]);
  assert.deepEqual(first.data.calendar,[]);
  assert.equal(first.data.months[0].before,null);
  await advance(first.job,'post',first.cards);
  assert.equal(await advance(first.job,'result',null,202),'accepted');
  assert.equal(await claim(),null);
  await db.exec('reset role');
  await tick();
  const later = (await db.query(publish,['W26-13DEC26'])).rows[0].version_id;
  const {job,data,cards} = await measure('small');
  assert.equal(job.baseVersionId,base);
  assert.equal(data.calendar.length,14);
  assert.equal('patterns' in data, false);
  assert.equal(data.base.versionTag,'W26-11DEC26');
  await assert.rejects(read({...job,baseVersionId:later}));
  assert.equal(await claim(), null);
  assert.equal(job.versionId, id);
  const [card] = cards;
  const text = card.attachments[0].content.body.map(b => b.text).join('\n');
  assert.equal(data.skippedChangedDays,4);
  assert.match(text,/4 ngày vận hành có thay đổi/);
  assert.match(text, /Đổi ngày khai thác · Giữ 3 chuyến\/tuần/);
  assert.match(text, /T2, T4, T6 → T3, T5, T7/);
  assert.match(text, /19:20 → 19:30/);
  assert.doesNotMatch(text, /VUVU|null/);
  const parts = [card,{part:2},{part:3}];
  await advance(job,'pause',parts);
  await assert.rejects(db.exec(migration(queue+'.rollback')),/Reconcile/);
  await db.exec('rollback');
  let current = await claim();
  assert.deepEqual(current.part,card);
  await assert.rejects(advance(job,'post'));
  await assert.rejects(advance(current,'post',[{other:true}]));
  await expire();
  await assert.rejects(advance(current,'post'),/Expired/);
  current = await claim();
  await advance(current,'post');
  assert.equal(await advance(current,'result',null,200),'partial');
  await tick();
  current = await claim();
  assert.deepEqual(current.part,{part:2});
  await advance(current,'post');
  await expire();
  assert.equal(await claim(),null);
  assert.equal((await scalar('select publish_teams_alert()'))[0].status,'uncertain');
  await db.exec('set role service_role');
  await assert.rejects(resolve(current,'advance'),/permission denied/);
  await db.exec('reset role');
  const competing = await Promise.allSettled([resolve(current,'retry'),resolve(current,'retry')]);
  assert.equal(competing.filter(r=>r.status==='fulfilled').length,1);
  await tick();
  const retry = await claim();
  assert.equal(retry.partIndex,2);
  await advance(retry,'post');
  assert.equal(await advance(retry,'result',null,503),'uncertain');
  await assert.rejects(resolve(current,'advance'));
  assert.equal(await resolve(retry,'advance'),'partial');
  await tick();
  const last = await claim();
  assert.deepEqual(last.part,{part:3});
  await advance(last,'post');
  await advance(last,'result');
  assert.equal(await resolve(last,'advance'),'accepted');
  assert.equal(await scalar('select jsonb_array_length(resolutions) from publish_teams_deliveries where version_id=$1',[id]),3);
  await tick();
  const missing = await claim();
  assert.equal(missing.versionId,later);
  await assert.rejects(read(missing),/snapshot/);
  assert.equal(await advance(missing,'read_failed'),'failed');
  await db.exec('set role authenticated');
  await assert.rejects(read(job),/permission denied/);
  await assert.rejects(claim(),/permission denied/);
  await db.exec('reset role');

  const failId=(await db.query(publish,['W26-14DEC26'])).rows[0].version_id;
  await db.exec("update publish_teams_deliveries set queued_at=now()-interval '20 minutes',progress_at=null");
  assert.equal((await scalar('select publish_teams_alert()'))[0].status,'stalled');
  const failJob=await claim();
  assert.equal(failJob.versionId,failId);
  await advance(failJob,'post',cards);
  await advance(failJob,'result');
  assert.equal(await resolve(failJob,'fail'),'failed');
  await tick();
  await db.query(publish,['W26-15DEC26']);
  for (const [i,delay] of [80,60,120,120].entries()) {
    const j=await claim();
    assert.equal(j.partIndex,1);
    await advance(j,'post',i===0?cards:null);
    assert.equal(await advance(j,'result',null,429,i===0?80:null),i===3?'failed':'partial');
    assert.equal(await claim(),null);
    assert.equal(await scalar('select round(extract(epoch from next_attempt_at-now()))::int from publish_teams_deliveries where version_id=$1',[j.versionId]),delay);
    await tick();
  }
  await db.exec(`insert into seasons values ('large');
    insert into seasonal_publish_versions(season_id,season_code,version_tag,published_by,range_start,range_end,snapshot_checksum,modified_count,total_flight_count)
      select 'large','S27','S27-0'||i||'DEC26','00000000-0000-0000-0000-000000000001','2027-04-01','2027-10-30','big',case when i=1 then 0 else 200 end,4000 from generate_series(1,2) i;
    insert into seasonal_publish_snapshots(version_id,season_id,snapshot_payload,flight_count,checksum)
      select version_id,'large',jsonb_build_object('flights',jsonb_agg(jsonb_build_object('draftId',i,'status','active','type','D',
      'scheduledDate',date '2027-04-01'+i/200,'airline','VN','flightNumber',case when i<200 then 'VN' else '' end||(100+i%200),
      'schedule',case when version_tag='S27-02DEC26' and i<200 then '11:00' else '10:00' end) order by i)),4000,'big'
      from seasonal_publish_versions cross join generate_series(0,3999) i where season_id='large' group by version_id;
    insert into seasonal_publish_diff_entries(version_id,base_version_id,season_id,change_type,flight_key,operational_date,side,airline,flight_number,before_state,after_state)
      select v.version_id,b.version_id,'large','modified',i::text,'2027-04-01','DEP','VN','VN'||(100+i),
      b.snapshot_payload->'flights'->i,v.snapshot_payload->'flights'->i from seasonal_publish_snapshots v cross join seasonal_publish_snapshots b
      cross join generate_series(0,199) i where b.version_id=(select version_id from seasonal_publish_versions where version_tag='S27-01DEC26')
      and v.version_id=(select version_id from seasonal_publish_versions where version_tag='S27-02DEC26');`);
  const initial=await measure('scaled initial');
  assert.equal(initial.data.carriers[0].designators,200);
  await advance(initial.job,'post',initial.cards);
  await advance(initial.job,'result',null,202);
  await tick();
  const large=await measure('scaled update');
  assert.equal(large.data.calendar.length,8000);
  assert.ok(large.cards.length>1);
  assert.ok(large.cards.every(c=>Buffer.byteLength(JSON.stringify(c))<=24576));
  assert.equal(large.cards.flatMap(c=>c.attachments[0].content.body).filter(b=>b.separator).length,200);
  await advance(large.job,'pause',large.cards);
  // Exercise the actual handler with RPCs backed by the migrated database, never a live webhook.
  const original=globalThis.fetch;
  const sent=[];
  let loseResult = false;
  let lastClaim;
  let snapshot;
  globalThis.Deno={env:{get:k=>({SUPABASE_URL:'https://db.invalid',TEAMS_WEBHOOK_URL:'https://workflows.invalid',SUPABASE_SERVICE_ROLE_KEY:'test',PUBLISH_TEAMS_SECRET:'test'})[k]}};
  globalThis.fetch=async (url,init)=>{
    const p=JSON.parse(init.body);
    if(url.endsWith('/claim_publish_teams')) {
      lastClaim = await claim();
      return Response.json(lastClaim);
    }
    if(url.endsWith('/read_publish_teams')) {
      snapshot=await read({versionId:p.p_version_id,baseVersionId:p.p_base_version_id,attemptId:p.p_attempt_id});
      return Response.json(snapshot);
    }
    if (loseResult && p.p_action==='result') return new Response(null,{status:503});
    if(url.endsWith('/advance_publish_teams')) return Response.json(await advance({versionId:p.p_version_id,attemptId:p.p_attempt_id,partIndex:p.p_part_index},p.p_action,p.p_parts,p.p_http,p.p_retry_seconds));
    assert.equal(url,'https://workflows.invalid');
    sent.push(p);
    if(sent.length===1) return new Response(null,{status:429,headers:{'Retry-After':new Date(Date.now()+90000).toUTCString()}});
    if(sent.length===2) return new Response(null,{status:429,headers:{'Retry-After':'75'}});
    if(sent.length!==4) return new Response(null,{status:202});
    throw new Error('transport');
  };
  const invoke=()=>handlePublishTeams(new Request('https://worker.invalid',{method:'POST',headers:{'x-publish-secret':'test'}}));
  try {
    for(const delay of [90,75,15]) {
      assert.equal((await invoke()).status,202);
      assert.deepEqual(sent.at(-1),large.cards[0]);
      assert.ok(Math.abs(await scalar('select extract(epoch from next_attempt_at-now())::float from publish_teams_deliveries where version_id=$1',[large.job.versionId])-delay)<2);
      await tick();
    }
    assert.equal((await (await invoke()).json()).status,'uncertain');
    assert.deepEqual(sent.at(-1),large.cards[1]);
    const uncertain=lastClaim;
    assert.equal((await invoke()).status,204);
    await resolve(uncertain,'fail');
    await tick();
    await db.exec(`insert into seasons values ('pair');
      insert into seasonal_publish_versions(season_id,season_code,version_tag,published_by,range_start,range_end,snapshot_checksum,modified_count,total_flight_count)
        select 'pair','W27','W27-0'||i||'DEC27','00000000-0000-0000-0000-000000000001','2027-12-31','2028-01-01','pair',i-1,2 from generate_series(1,2) i;
      insert into seasonal_publish_snapshots(version_id,season_id,snapshot_payload,flight_count,checksum)
        select version_id,'pair',jsonb_build_object('flights',jsonb_build_array(
          '{"draftId":"a","linkedDraftId":"d","type":"A","status":"active","date":"2027-12-31","airline":"VN","flightNumber":"VN123","schedule":"23:15"}'::jsonb,
          '{"draftId":"d","linkedDraftId":"a","type":"D","status":"active","scheduledDate":"2028-01-01","operationalDate":"2027-12-31","airline":"VN","flightNumber":"VN124"}'::jsonb ||
          jsonb_build_object('schedule',case when modified_count=0 then '00:20' else '00:30' end))),2,'pair'
        from seasonal_publish_versions where season_id='pair';
      insert into seasonal_publish_diff_entries(version_id,base_version_id,season_id,change_type,flight_key,operational_date,side,airline,flight_number,before_state,after_state)
        select v.version_id,b.version_id,'pair','modified','d','2027-12-31','DEP','VN','VN124',
          b.snapshot_payload->'flights'->1,v.snapshot_payload->'flights'->1 from seasonal_publish_snapshots v cross join seasonal_publish_snapshots b
          where b.version_id=(select version_id from seasonal_publish_versions where version_tag='W27-01DEC27')
          and v.version_id=(select version_id from seasonal_publish_versions where version_tag='W27-02DEC27');`);
    await db.exec(`update seasonal_publish_versions set skipped_days='["2028-01-01"]', skipped_day_count=1 where version_tag='W27-02DEC27'`);
    assert.equal((await invoke()).status,200);
    assert.deepEqual(snapshot.months.map(m=>[m.month,m.after]),[['2027-12',1],['2028-01',1]]);
    await tick();
    loseResult=true;
    assert.equal((await invoke()).status,502);
    assert.equal(snapshot.calendar.filter(l=>l.mate==='d' && l.day==='2027-12-31').length,2);
    assert.equal(snapshot.calendar.filter(l=>l.id==='d' && l.day==='2028-01-01').length,2);
    assert.equal(snapshot.skippedChangedDays,0);
    assert.doesNotMatch(JSON.stringify(sent.at(-1)),/do lịch ngày quản lý/);
    assert.match(JSON.stringify(sent.at(-1)),/00:20 \(\+1 ngày\) → 00:30 \(\+1 ngày\) \(\+10 phút\)/);
    const lost=lastClaim;
    await expire();
    assert.equal((await invoke()).status,204);
    assert.equal(await resolve(lost,'advance'),'accepted');
    assert.equal(sent.length,6);
    loseResult=false;
    await tick();
    const broken=(await db.query(publish,['W26-17DEC26'])).rows[0].version_id;
    assert.equal((await invoke()).status,502);
    assert.equal(await scalar('select step from publish_teams_deliveries where version_id=$1',[broken]),'read_failed');
    assert.equal(sent.length,6);
  } finally { globalThis.fetch=original; delete globalThis.Deno; }
  await db.exec("delete from publish_teams_deliveries where resolutions<>'[]' or status='failed'");
  await db.exec(migration(calendars+'.rollback'));
  assert.equal(await readerBody(),previous);
  await db.exec(migration(reader+'.rollback'));
  await db.exec(migration(queue+'.rollback'));
  assert.equal(await scalar('select status from publish_teams_deliveries where version_id=$1',[base]),'accepted');
  await db.query(publish,['W26-16DEC26']);
  assert.equal((await claim()).versionTag,'W26-16DEC26');
  await db.exec(migration(teams+'.rollback'));
  await db.exec(migration(summary+'.rollback'));
} finally {
  await db.close();
}
