import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { analyzePublish } from '../functions/_shared/publishScheduleAnalysis.ts';
import { renderCards } from '../functions/publish-teams-notify/card.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/publish_teams_phase1.json', import.meta.url)));
const shift = (d,n) => new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
const dates = Array.from({length:56},(_,i)=>shift('2027-01-04',i));
const text = cards => cards.flatMap(c=>c.attachments[0].content.body.map(b=>b.text)).join('\n');
function leg(day, number='VN123', side='A', extra={}) {
  const airline=number.slice(0,2);
  return {day,number,airline,side,id:number+day,k:`${airline}:${number.slice(2)}:${side}`,route:'HAN',schedule:'08:00',aircraft:'320',...extra};
}
function pair(day, gap=0, dep='VN124') {
  const a=leg(day), d=leg(shift(day,gap),dep,'D',{operationalDate:day,id:dep+day,schedule:gap?'00:30':'09:00'});
  a.mate=d.id; d.mate=a.id;
  return [a,d];
}
function summary(before,after) {
  const old=new Map(before.map(l=>[l.id,l])), next=new Map(after.map(l=>[l.id,l]));
  const changes=[];
  for(const id of new Set([...old.keys(),...next.keys()])) {
    const a=old.get(id), b=next.get(id);
    if(JSON.stringify(a)===JSON.stringify(b)) continue;
    changes.push({kind:!a?'added':!b?'removed':'modified',beforeId:a?.id??null,afterId:b?.id??null,attributes:null});
  }
  const calendar=[...before.map(l=>({...l,current_plan:false})),...after.map(l=>({...l,current_plan:true}))];
  const months=new Map();
  for(const l of calendar) {
    const month=l.day.slice(0,7);
    if(!months.has(month)) months.set(month,{month,before:0,after:0});
    months.get(month)[l.current_plan?'after':'before']++;
  }
  return {firstPublish:false,base:{versionTag:'W26-old'},versionTag:'W26-new',publishedAt:'2026-12-01T00:00:00Z',
    publishNotes:'Đã duyệt https://example.org',skippedChangedDays:0,months:[...months.values()],carriers:[],changes,calendar};
}
function production(tag) {
  const target=fixture.versions.find(v=>v.version===tag);
  const base=fixture.versions.find(v=>v.version===fixture.expected[tag].base);
  const byPhase={before:[],after:[]};
  for(const row of fixture.calendars.filter(c=>c.tag===tag)) {
    for(const [month,days] of Object.entries(row.days)) for(const d of days) {
      const day=`${month}-${String(d).padStart(2,'0')}`;
      const op=shift(day,row.op_offset);
      byPhase[row.phase].push(leg(day,row.number,row.side,{id:row.number+op,operationalDate:op,
        mate:row.mate_number?row.mate_number+op:null,route:row.route,schedule:row.clock,aircraft:row.aircraft}));
    }
  }
  const result=summary(byPhase.before,byPhase.after);
  if(tag==='W26-12DEC26') for(const e of fixture.WE202ChangesByOperationalDate) {
    const change=result.changes.find(c=>c.beforeId==='WE202'+e.day);
    (change.attributes??={})[e.field]=[e.before,e.after];
  }
  return {...result,versionTag:tag,base:base?{versionTag:base.version}:null,firstPublish:!base,total:target.total,
    carriers:base?[]:fixture.initialCarriers,rangeStart:target.range[0],rangeEnd:target.range[1],
    months:Object.entries(target.months).map(([month,after])=>({month,after,before:base?.months[month]??null}))};
}

test('phase 1: all 1062 planned movements and independently aggregated monthly totals',()=>{
  const winter=production('W26-12DEC26'), summer=production('S27-29DEC26.4');
  assert.equal(winter.calendar.length+summer.calendar.length,1062);
  for(const s of [winter,summer]) {
    const report=analyzePublish(s);
    assert.deepEqual(new Set(report.items.flatMap(i=>i.changes)),new Set(s.changes));
    assert.equal(report.items.flatMap(i=>i.changes).length,s.changes.length);
    const actual={};
    for(const item of report.items) for(const [month,n] of item.monthly) actual[month]=(actual[month]??0)+n;
    assert.deepEqual(Object.fromEntries(Object.entries(actual).filter(([,n])=>n)),fixture.expected[s.versionTag].monthlyDelta);
  }
  const w=analyzePublish(winter);
  assert.equal(w.items.length,5);
  assert.equal(w.affected,7);
  assert.deepEqual(w.items.filter(i=>i.pair).map(i=>i.delta),[12,0]);
  const content=text(renderCards(winter));
  assert.match(content,/MR693\/694 · UBN–DAD–UBN/);
  assert.match(content,/00:20 \(\+1 ngày\)/);
  assert.match(content,/WE201\/202/);
  assert.match(content,/01\/03\/2027 – 03\/03\/2027, 05\/03\/2027, 07\/03\/2027 – 27\/03\/2027 · WE202/);
  for (const day of ['04','06']) assert.ok(content.includes(`${day}/03/2027 · WE202 · Giờ đi 23:00`));
  assert.match(content,/22:35 → 00:45 \(\+1 ngày\) \(\+130 phút\)/);
  assert.match(content,/CT02/);
  assert.match(content,/39, 40, 41, 42, 43, 44/);
  assert.equal(content.match(/Đổi ngày khai thác · Giữ 3 chuyến\/tuần/g).length,2);
  assert.doesNotMatch(content,/VU860[34]\/|https?:|\[object Object\]|null|undefined/);
  for(const item of w.items.filter(i=>i.title.startsWith('VU86'))) assert.equal(item.delta,-1);
  assert.doesNotMatch(content,/do lịch ngày quản lý/);
  assert.match(content,/2 cặp chuyến và 3 chuyến đơn thay đổi/);
  const s=text(renderCards(summer));
  assert.match(s,/^Cập nhật lịch bay · S27-29DEC26\.4 · So với S27-29DEC26\.3\n/);
  assert.match(s,/28\/03\/2027 – 30\/10\/2027 · Tăng tần suất 6 → 7 chuyến\/tuần/);
  assert.match(s,/19:20 → 19:30 \(\+10 phút\)/);
  assert.match(s,/19:20 → 20:00 \(\+40 phút\)/);
  assert.match(s,/T6 · Lịch mới: 9G364 đi 19:30/);
  assert.match(s,/\+31 lượt/);
  const initial=text(renderCards(production('S27-04DEC26')));
  assert.match(initial,/^Công bố lịch bay · S27-04DEC26\n/);
  assert.match(initial,/39.965 lượt · 221 số hiệu theo chiều · 42 hãng/);
  assert.doesNotMatch(initial,/→|9G364|ảnh hưởng/);
  for(const c of fixture.initialCarriers) assert.ok(initial.includes(`${c.airline}: ${c.designators} số hiệu`));
});

test('two-week swap, simultaneous time and aircraft changes; no fabricated short recurrence',()=>{
  const days=dates.slice(0,14).filter((_,i)=>[0,2,4].includes(i%7));
  const s=summary(days.map(d=>leg(d)),days.map(d=>leg(shift(d,1),'VN123','A',{schedule:'08:30',aircraft:'321'})));
  const report=text(renderCards(s));
  assert.match(report,/04\/01\/2027 – 16\/01\/2027 · Đổi ngày khai thác/);
  assert.match(report,/08:00 → 08:30.*320 → 321/);
  assert.doesNotMatch(report,/Bỏ lượt|Bổ sung lượt/);
  assert.doesNotMatch(text(renderCards(summary([leg(dates[6])],[leg(dates[7])]))),/tuần|tần suất/);
  assert.throws(()=>analyzePublish({...s,months:[{month:'2027-01',before:7,after:6}]}),/reconciliation/);
});

test('weekly phases respect stable months, repeated daily slots, exceptions and boundaries',()=>{
  const daily=dates.slice(0,28).map(d=>leg(d));
  const show=(a,b)=>text(renderCards(summary(a,b)));
  assert.match(show(daily,daily.filter((_,i)=>i%7!==6)),/Giảm tần suất 7 → 6/);
  assert.match(show(daily.slice(0,14),daily),/Kéo dài/);
  assert.match(show(daily,daily.slice(0,14)),/Kết thúc khai thác sớm/);
  assert.match(show(daily,daily.slice(7)),/Lùi ngày bắt đầu khai thác/);
  assert.match(show(daily.slice(7),daily),/Khai thác sớm hơn/);
  assert.match(show(daily,daily.filter((_,i)=>i!==10&&i!==11)),/Không khai thác các ngày cụ thể/);
  assert.doesNotMatch(show(daily,daily.filter((_,i)=>![10,11,12].includes(i))),/Không khai thác các ngày cụ thể/);
  assert.doesNotMatch(show(daily,daily.filter((_,i)=>![10,17].includes(i))),/Không khai thác các ngày cụ thể/);
  const variant=daily.map((l,i)=>i===14?{...l,schedule:'08:15'}:i===17?{...l,aircraft:'321'}:l);
  const single=show(daily,variant);
  assert.match(single,/18\/01\/2027.*08:15/);assert.match(single,/21\/01\/2027.*321/);
  assert.doesNotMatch(single,/tần suất|Đổi ngày/);
  const three=dates.filter((_,i)=>[0,2,4].includes(i%7)).map(d=>leg(d));
  const increased=dates.filter((_,i)=>i<28?i%7<5:[0,2,4].includes(i%7)).map(d=>leg(d));
  assert.match(show(three,increased),/04\/01\/2027 – 29\/01\/2027 · Tăng tần suất 3 → 5/);
  const twice=three.flatMap(l=>[l,{...l,id:l.id+'b',schedule:'17:00'}]);
  assert.match(show([],twice),/2 lượt\/ngày.*6 chuyến\/tuần/);
  assert.match(show([],twice.filter(l=>!l.id.endsWith('b')||new Date(l.day).getUTCDay()!==5)),/T6 \(1 lượt\).*5 chuyến\/tuần/);
});

test('pairs anchor on arrival, keep real months, reject one-way links, de-duplicate partner swap',()=>{
  const a=dates.slice(0,28).filter((_,i)=>[0,2,4].includes(i%7)).flatMap(d=>pair(d,1));
  const b=dates.slice(0,28).filter((_,i)=>i%7<5).flatMap(d=>pair(d,1));
  const content=text(renderCards(summary(a,b)));
  assert.match(content,/VN123\/124.*\n\+8 cặp \(\+16 lượt\)/);
  assert.match(content,/3 → 5 cặp\/tuần/);
  assert.match(content,/Theo ngày đến/);
  const swap=dates.slice(0,28).filter((_,i)=>[1,3,5].includes(i%7)).flatMap(d=>pair(d,1));
  assert.match(text(renderCards(summary(a,swap))),/T2, T4, T6 → T3, T5, T7/);
  const ny=summary([],pair('2026-12-31',1));
  assert.deepEqual([...analyzePublish(ny).items[0].monthly],[['2026-12',1],['2027-01',1]]);
  ny.calendar[1].mate=null;
  assert.equal(analyzePublish(ny).items.length,2);
  const old=pair(dates[0]);
  const next=[old[0],{...old[1],schedule:'09:15'}];
  assert.equal(analyzePublish(summary(old,next)).affected,1);
  const newPair=pair(dates[0],0,'VN126');
  const changed=summary([...old,{...newPair[1],mate:null}],[...newPair,{...next[1],mate:null}]);
  const result=analyzePublish(changed);
  assert.equal(result.items.length,1);
  const message=text(renderCards(changed));
  assert.equal(message.match(/Đổi liên kết cặp/g).length,1);
  assert.match(message,/VN123\/124.*→ VN123\/126/);
  assert.equal(message.match(/09:00 → 09:15/g).length,1);
});

test('7/20 items and an oversized single flight survive byte-based pagination',()=>{
  for(const count of [7,20]) {
    const s=summary([],Array.from({length:count},(_,i)=>leg(dates[0],`VN${100+i}`)));
    const cards=renderCards(s);
    assert.equal(cards.length,1);
    assert.equal(cards[0].attachments[0].content.body.filter(b=>b.separator).length,count);
  }
  const many=Array.from({length:360},(_,i)=>leg(shift(dates[0],i)));
  const s=summary(many,many.map(l=>({...l,schedule:'09:00'})));
  for(const [i,c] of s.changes.entries()) c.attributes={gate:['A',`Cửa-${1000+i}`]};
  const pages=renderCards(s);
  assert.ok(pages.length>=3);
  assert.equal(text(pages).match(/Ghi chú:/g).length,1);
  assert.equal(text(pages).match(/tiếp theo/g).length,pages.length-1);
  assert.deepEqual(text(pages).match(/Cửa-\d+/g),many.map((_,i)=>`Cửa-${1000+i}`));
  for(const [i,p] of pages.entries()) {
    assert.ok(Buffer.byteLength(JSON.stringify(p))<=24576);
    assert.ok(text([p]).includes(`Phần ${i+1}/${pages.length}`));
  }
});

test('monthly facts retain cross-year transfers, omit balanced changes and show shared aircraft once',()=>{
  const a=leg('2026-12-31');
  const b={...a,day:'2027-01-01'};
  const body=renderCards(summary([a],[b]))[0].attachments[0].content.body;
  assert.deepEqual(body.find(row=>row.type==='FactSet').facts,[
    {title:'12/2026',value:'1 → 0 lượt (-1)'}, {title:'01/2027',value:'0 → 1 lượt (+1)'},
  ]);
  assert.match(body.map(row=>row.text).join(' '),/Chuyển ngày bay 31\/12\/2026 → 01\/01\/2027/);
  const balanced=renderCards(summary([a],[leg(a.day,'VN456')]));
  assert.equal(balanced[0].attachments[0].content.body.some(row=>row.type==='FactSet'),false);
  assert.match(text(balanced),/2 chuyến đơn thay đổi/);
  const old=pair(dates[0]);
  const updated=old.map(l=>({...l,aircraft:'321'}));
  assert.equal(text(renderCards(summary(old,updated))).match(/320 → 321/g).length,1);
});

test('twenty flights preserve every individual date and attribute over three cards',()=>{
  const before=Array.from({length:20},(_,i)=>dates.slice(0,18).map(d=>leg(d,`VN${100+i}`))).flat();
  const data=summary(before,before.map(l=>({...l,schedule:'08:30'})));
  data.changes.forEach((c,i)=>{c.attributes={gate:['A',`B${i}`]};});
  const cards=renderCards(data);
  assert.equal(cards.length,3);
  const rows=cards.flatMap(c=>c.attachments[0].content.body);
  assert.equal(rows.filter(b=>b.separator).length,20);
  assert.deepEqual(rows.filter(b=>b.text?.includes('Cửa:')).map(b=>b.text),before.map((l,i)=>
    `${l.day.split('-').reverse().join('/')} · ${l.number} · Giờ đến 08:00 → 08:30 (+30 phút) · Cửa: A → B${i}`));
  assert.equal(rows.filter(b=>b.text?.startsWith('Ghi chú:')).length,1);
  for (const card of cards) assert.ok(Buffer.byteLength(JSON.stringify(card))<=24576);
});

test('added and removed services show each shared calendar once and retain different hours',()=>{
  const flights=[0,4,8].map(i=>leg(dates[i]));
  const added=text(renderCards(summary([],flights)));
  assert.equal(added.match(/Tháng 01\/2027: 04, 08, 12/g)?.length,1);
  assert.match(added,/Giờ đến 08:00/);
  const pairs=[0,7,14].flatMap(i=>pair(dates[i]));
  const removed=text(renderCards(summary(pairs,[])));
  assert.equal(removed.match(/04\/01\/2027 – 18\/01\/2027/g)?.length,1);
  assert.match(removed,/VN123 đến 08:00 · VN124 đi 09:00 · Tàu bay: 320/);
  assert.equal(removed.match(/320/g).length,1);
  const different=text(renderCards(summary([],pairs.map(l=>l.side==='D'?{...l,aircraft:'321'}:l))));
  assert.match(different,/VN123 đến 08:00 · Tàu 320\nVN124 đi 09:00 · Tàu 321/);
  flights[1].schedule='10:30';
  const split=text(renderCards(summary([],flights)));
  assert.match(split,/04\/01\/2027, 12\/01\/2027\nGiờ đến 08:00/);
  assert.match(split,/08\/01\/2027\nGiờ đến 10:30/);
});

test('3–5 day intervals preserve actual dates across years and reject holes or duplicate days',()=>{
  for(const step of [3,4,5]) {
    const flights=[0,1,2,3].map(i=>leg(shift('2026-12-30',i*step)));
    for(const data of [summary([],flights),summary(flights,[])]) {
      const body=text(renderCards(data));
      assert.ok(body.includes(`${step} ngày/chuyến`));
      assert.match(body,/Tháng 12\/2026: 30/);
      assert.ok(body.includes('Tháng 01/2027: '+flights.slice(1).map(l=>l.day.slice(8)).join(', ')));
    }
  }
  for(const offsets of [[0,4],[0,4,12],[0,4,8,8],[0,4,8,13],[0,7,14]]) {
    const flights=offsets.map((i,j)=>leg(dates[i],'VN123','A',{id:String(j)}));
    assert.doesNotMatch(text(renderCards(summary([],flights))),/ngày\/chuyến/);
  }
  const overnight=[0,4,8].flatMap(i=>pair(dates[i],1));
  const card=text(renderCards(summary([],overnight)));
  assert.match(card,/4 ngày\/cặp/);
  assert.equal(card.match(/Tháng 01\/2027: 04, 08, 12/g)?.length,1);
  assert.match(card,/\+6 lượt/);
});

test('mid-season gap requires surrounding weekly service and no surviving flight inside',()=>{
  const services=[9,11,13,16,18,20,23,25,27].map(d=>`2027-02-${String(d).padStart(2,'0')}`);
  services.push('2027-03-02','2027-03-04','2027-03-06');
  const old=services.flatMap(d=>pair(d));
  const retained=old.filter(l=>l.day<'2027-02-16'||l.day>'2027-02-27');
  const card=text(renderCards(summary(old,retained)));
  assert.match(card,/1 cặp chuyến thay đổi/);
  assert.match(card,/VN123\/124.*\nTạm ngừng khai thác · -6 cặp \(-12 lượt\)/);
  assert.match(card,/Tháng 02\/2027: 16, 18, 20, 23, 25, 27/);
  assert.match(card,/Khai thác trở lại từ 02\/03\/2027 · T3, T5, T7 · 3 cặp\/tuần/);
  assert.equal(card.match(/-12 lượt/g).length,1);
  const restored=text(renderCards(summary(retained,old)));
  assert.match(restored,/Khôi phục khai thác · \+6 cặp \(\+12 lượt\)/);
  assert.doesNotMatch(restored,/Khai thác trở lại từ/);
  const extra=['2027-02-15','2027-02-17','2027-02-22','2027-02-24'].flatMap(d=>pair(d));
  const added=text(renderCards(summary(retained,[...retained,...extra])));
  assert.match(added,/Bổ sung khai thác theo giai đoạn · \+4 cặp \(\+8 lượt\)/);
  assert.doesNotMatch(added,/Khôi phục/);
  assert.doesNotMatch(card,/Bỏ lượt|Ngừng khai thác|Giảm tần suất/);
  for(const next of [retained.slice(0,6),[...retained,...pair('2027-02-20')]]) {
    assert.doesNotMatch(text(renderCards(summary(old,next))),/Tạm ngừng|Khai thác trở lại/);
  }
});
