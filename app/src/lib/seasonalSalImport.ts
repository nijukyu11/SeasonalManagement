import * as XLSX from 'xlsx';
import { normalizeSeasonalDate, normalizeSeasonalTime } from './seasonalSourceRowValidation.ts';
import { cleanFlightNumber } from './parser.ts';
import { getIataSeasonForOperationalDate } from './iataSeason.ts';
import type { ParsedRow } from './types.ts';

const DAY = 86400000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const text = (v: unknown) => String(v ?? '').trim().toUpperCase();

export function parseSeasonalSal(workbook: XLSX.WorkBook) {
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return null;
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', blankrows: true, range: 0 });
  const groups = (grid[0] ?? []).map(text);
  if (!groups.includes('ACTIONCODE') && !groups.includes('FLT NBR')) return null;
  let group = '';
  const headers = groups.map((name, i) => {
    if (name) group = name;
    return [group, text(grid[1]?.[i])].filter(Boolean).join('/');
  });
  const fields = ['NBR','AIRLINES','ACTIONCODE','FLT NBR/ARR','FLT NBR/DEP','PERIOD/FROM','PERIOD/TO','OPR DAY/DOS','OPR DAY/OVERN','AIRCRAF/TYPE','STATION/PRE','STATION/NEX','CLEARANCE/ETA','CLEARANCE/ETD','SERVICE TYPE'];
  const cols = fields.map(key => {
    const index = headers.indexOf(key);
    if (index < 0 || headers.lastIndexOf(key) !== index) throw new Error(`Cột SAL thiếu hoặc trùng: ${key}`);
    return index;
  });
  const date1904 = workbook.Workbook?.WBProps?.date1904 === true;
  const skipped: string[] = [], merged: string[] = [];
  const accepted: {row: ParsedRow; label: string; dates: number[]; arrOffset: number; depOffset: number}[] = [];
  const signatures = new Map<string,string>();
  const slots = new Map<string,{index:number; signature:string}>();
  const conflicts = new Map<number,string>();
  let sourceCount = 0;
  for (let i=2; i<grid.length; i++) {
    const cells = grid[i];
    if (!cells?.some(v => text(v))) continue;
    sourceCount++;
    const [nbr,airline,action,arr,dep,from,to,dos,overn,aircraft,pre,nex,eta,etd,service] = cols.map(c => cells[c]);
    const a = text(arr), d = text(dep), al = text(airline), svc = text(service);
    const label = `Dòng ${i+1} · NBR ${text(nbr)} · ${[a,d].filter(Boolean).map(n => al+n).join('/')}`;
    const start = normalizeSeasonalDate(from,date1904), end = normalizeSeasonalDate(to,date1904);
    const mask = text(dos).padStart(7,'0');
    const ov = Number(overn);
    const ta = normalizeSeasonalTime(eta), td = normalizeSeasonalTime(etd);
    let reason = '';
    if (!start || !end || start > end) reason = 'PERIOD From/To không hợp lệ hoặc đảo ngược';
    else if (!/^([01])([02])([03])([04])([05])([06])([07])$/.test(mask) || mask==='0000000') reason = 'DOS không hợp lệ';
    else if (text(action)!=='K') reason = `ACTIONCODE chưa hỗ trợ: ${text(action)}`;
    else if (!al || !text(aircraft) || (!a && !d) || (a && (!ta || !text(pre))) || (d && (!td || !text(nex)))) reason = 'Thiếu hãng, loại tàu, số hiệu, CLEARANCE hoặc sân bay PRE/NEX';
    else if (!/^[01]$/.test(text(overn)) || (svc && svc.length !== Number(Boolean(a))+Number(Boolean(d)))) reason = 'OverN hoặc SERVICE TYPE không hợp lệ';
    if (reason || !start || !end) { skipped.push(`${label}: ${reason}`); continue; }
    const localTime = (t: string | null) => t ? `${String((Number(t.slice(0,2))+7)%24).padStart(2,'0')}${t.slice(2)}` : null;
    const sta = a ? localTime(ta) : null, std = d ? localTime(td) : null;
    const arrOffset = Number(Boolean(ta && ta >= '17:00')), depOffset = ov + Number(Boolean(td && td >= '17:00'));
    // A paired canonical row advances DEP once iff its local clock precedes STA.
    // Explicit next-day pairs with later clocks are represented by linked rows below.
    const delta = depOffset-arrOffset;
    if (sta && std && (delta < 0 || delta > 1 || (delta===0 && std < sta))) { skipped.push(`${label}: ngày đến/đi không nhất quán`); continue; }
    const offset = a ? arrOffset : depOffset;
    const startMs = Date.parse(start), endMs = Date.parse(end);
    const dates: number[] = [];
    for (let t=startMs;t<=endMs;t+=DAY) if (mask[(new Date(t).getUTCDay()+6)%7]!=='0') dates.push(t);
    if (!dates.length) { skipped.push(`${label}: PERIOD × DOS không có ngày bay`); continue; }
    const row: ParsedRow = {rowIndex:i+1,effective:iso(startMs+offset*DAY),discontinue:iso(endMs+offset*DAY),daysOfWeek:Array.from({length:7},(_,k)=>mask[(k-offset+7)%7]!=='0'),airline:al,aircraft:text(aircraft),sta,std,arrFlight:a||null,arrRoute:a?text(pre):null,depFlight:d||null,depRoute:d?text(nex):null,arrFlightCategory:a?svc[0]||null:null,depFlightCategory:d?svc[a?1:0]||null:null,arrFlightType:null,depFlightType:null,arrCodeShares:null,depCodeShares:null,arrIntDomInd:null,depIntDomInd:null};
    const signature = JSON.stringify({...row,rowIndex:0,delta});
    const prior = signatures.get(signature);
    if (prior) { merged.push(`${label}: trùng ${prior}`); continue; }
    signatures.set(signature,label);
    const index=accepted.length;
    accepted.push({row,label,dates,arrOffset,depOffset});
    for (const [side,num,shift,time,route,category] of [['A',a,arrOffset,sta,row.arrRoute,row.arrFlightCategory],['D',d,depOffset,std,row.depRoute,row.depFlightCategory]] as const) {
      if (!num) continue;
      const prefix=`${side}|${al}|${cleanFlightNumber(al,num)?.flightNumber}|`;
      const detail=JSON.stringify([time,route,row.aircraft,category,a,d,delta]);
      for (const day of dates) {
        const key=prefix+(day+shift*DAY);
        const other=slots.get(key);
        if (!other) slots.set(key,{index,signature:detail});
        else if (other.signature!==detail) { conflicts.set(index,accepted[other.index].label); conflicts.set(other.index,label); }
      }
    }
  }
  const rows: ParsedRow[] = [], seasons: Record<string,number> = {};
  const seasonByDay = new Map<number,string>();
  const counted=new Set<string>();
  let min=Infinity,max=-Infinity;
  for (const [idx,{row,label,dates,arrOffset,depOffset}] of accepted.entries()) {
    if (conflicts.has(idx)) { skipped.push(`${label}: xung đột với ${conflicts.get(idx)}`); continue; }
    if (row.sta && row.std && depOffset-arrOffset===1 && row.std>=row.sta) {
      rows.push({...row,depFlight:null,depRoute:null,depFlightCategory:null,std:null}, {...row,rowIndex:grid.length+row.rowIndex,arrFlight:null,arrRoute:null,arrFlightCategory:null,sta:null,effective:iso(Date.parse(row.effective)+DAY),discontinue:iso(Date.parse(row.discontinue)+DAY),daysOfWeek:[row.daysOfWeek[6],...row.daysOfWeek.slice(0,6)],overnightLinkRowIndex:row.rowIndex,linkType:'overnight'});
    } else rows.push(row);
    for (const [number,offset,side] of [[row.arrFlight,arrOffset,'A'],[row.depFlight,depOffset,'D']] as const) {
      if (!number) continue;
      for (const day of dates) {
        const local=day+offset*DAY, key=`${local}|${side}|${row.airline}|${number}`;
        if (counted.has(key)) continue;
        counted.add(key);
        const season=seasonByDay.get(local) ?? getIataSeasonForOperationalDate(iso(local)).code;
        seasonByDay.set(local,season); seasons[season]=(seasons[season]??0)+1;
        min=Math.min(min,local); max=Math.max(max,local);
      }
    }
  }
  return {rows,skipped,merged,seasons,sourceCount,dateFrom:Number.isFinite(min)?iso(min):'',dateTo:Number.isFinite(max)?iso(max):''};
}
