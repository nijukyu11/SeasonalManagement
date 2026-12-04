import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import { parseSeasonalSal } from '../../src/lib/seasonalSalImport.ts';
import { buildM0Fixture, seasonalRow } from './seasonal_operational_separation_fixture.mjs';

const {db,asWriter}=await buildM0Fixture();
try {
 await asWriter();
 const rpc=async(name,params,args)=>(await db.query(`select public.${name}(${params}) r`,args)).rows[0].r;
 const stage=async(rows,opts={})=>rpc('stage_seasonal_draft_import_v1','$1::jsonb',[JSON.stringify({requestId:randomUUID(),checksum:randomUUID(),seasonCode:'S27',expectedRevision:'0',sourceRows:rows,...opts})]);
 const commit=p=>rpc('commit_seasonal_draft_import_v1','$1::uuid,$2',[p.batchId,p.previewHash]);
 const seed=seasonalRow({rowIndex:1,effective:'2027-04-01',discontinue:'2027-04-01',arrFlight:'999',arrRoute:'TPE',sta:'12:00'});
 const initial=await commit(await stage([seed]));
 const window=()=>rpc('get_seasonal_draft_window_v1','$1',[initial.seasonId]);
 const before=await window();
 const opts={importMode:'partial',seasonId:initial.seasonId,expectedEpoch:before.epoch,expectedRevision:String(before.revision)};
 let source=[{...seed,arrFlight:'888'}];
 let expectedCount=1;
 if(process.argv[2]) {
  const r=parseSeasonalSal(XLSX.read(await readFile(process.argv[2]),{type:'buffer'}));
  assert.ok(r.skipped.some(s=>s.includes('NBR 16'))); assert.ok(r.merged.length>=2);source=r.rows;
  expectedCount=Object.values(r.seasons).reduce((a,b)=>a+b,0);
  console.log(JSON.stringify({source:r.sourceCount,accepted:source.length,skipped:r.skipped,merged:r.merged,seasons:r.seasons,dateFrom:r.dateFrom,dateTo:r.dateTo}));
 }
 console.time('stage');
 const preview=await stage(source,opts);
 console.timeEnd('stage');
 assert.equal(preview.counts.generatedOccurrenceCount,expectedCount);
 assert.equal(preview.status,'validated',JSON.stringify(preview.diagnostics));assert.equal(preview.preview.strategy,'partial');assert.equal(preview.counts.removeImportedCount,0);assert.equal(preview.counts.preservedOutsideScopeCount,1);
 console.time('commit');
 const receipt=await commit(preview); assert.equal(receipt.status,'committed');
 console.timeEnd('commit');
 const actual=await db.query("select count(*)::int n from public.seasonal_flight_drafts where source_import_batch_id=$1 and status='active'",[preview.batchId]);
 assert.equal(actual.rows[0].n,expectedCount);
 assert.deepEqual((await commit(preview)).result,receipt.result);
 const prior=before.drafts[0];const saved=(await db.query('select to_jsonb(d) r from public.seasonal_flight_drafts d where draft_id=$1',[prior.draft_id])).rows[0].r;
 assert.equal(saved.status,'active'); assert.equal(saved.schedule,prior.schedule);assert.equal(saved.updated_at,prior.updated_at);
 console.log('Partial import committed; omitted leg unchanged.',receipt.result.counts);
} finally { await db.close(); }
