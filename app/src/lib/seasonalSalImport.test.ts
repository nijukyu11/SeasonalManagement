import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { parseSeasonalSal } from './seasonalSalImport.ts';
const headers=['NBR','AIRLINES','ACTIONCODE','FLT NBR','','PERIOD','','OPR DAY','','AIRCRAF','','STATION','','REQUESTED','','CLEARANCE','','STATION','','SERVICE TYPE'];
const labels=['','','','ARR','DEP','From','To','DOS','OverN','SEATS','TYPE','ORR','PRE','ETA','ETD','ETA','ETD','NEX','DES',''];
const row=[1,'EK','K','081','082','2027-03-27','2027-03-27','0000060',0,388,'77W','DXB','BKK','15:00','16:00','16:30','18:10','BKK','DXB','JL'];
function parse(...data: unknown[][]) {
 const wb=XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([headers,labels,...data]),'Sheet'); return parseSeasonalSal(wb)!;
}
test('clearance across local midnight and IATA boundary, routes and categories',()=>{
 const r=parse(row); const [leg]=r.rows;
 assert.deepEqual([leg.arrFlight,leg.sta,leg.std,leg.arrRoute,leg.depRoute,leg.depFlightCategory],['081','23:30','01:10','BKK','BKK','L']);
 assert.deepEqual(r.seasons,{W26:1,S27:1}); assert.equal(r.dateTo,'2027-03-28');
});
test('skips reversed period, merges exact duplicates and reports both conflicting rows',()=>{
 const bad=row.with(0,16).with(6,'2027-03-26');const copy=row.with(0,2);
 const r=parse(row,bad,copy);assert.equal(r.rows.length,1); assert.match(r.skipped[0],/NBR 16/);assert.match(r.merged[0],/NBR 2/);
 const conflict=parse(row,copy.with(15,'16:45')); assert.equal(conflict.rows.length,0);assert.equal(conflict.skipped.length,2);
});
test('DEP only: explicit OverN plus timezone rolls both limits and operating day',()=>{
 const dep=row.with(3,'').with(15,'').with(8,1).with(19,'J');const result=parse(dep);const [r]=result.rows;
 assert.deepEqual([r.effective,r.discontinue,r.std,r.arrFlight],['2027-03-29','2027-03-29','01:10',null]);assert.deepEqual(r.daysOfWeek,[true,false,false,false,false,false,false]);
});
