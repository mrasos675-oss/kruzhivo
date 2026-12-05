import test from 'node:test';
import assert from 'node:assert/strict';
import { caseActivity, documentActivity, sortDocumentsByActivity } from '../shared/freshness.mjs';
import { expertList } from '../public/cabinets.js';
import { createExpertReview } from '../server/expert-review.mjs';
const at = day => `2026-12-${String(day).padStart(2,'0')}T12:00:00Z`;
const document = (id, day) => ({id,name:id,createdAt:at(1),versions:[],runs:[{id:id+'-run',createdAt:at(day),status:'failed'}]});
test('Transfer and confirmed conclusion outrank an older error, including search subsets', () => {
 const old=document('Переданное',1), error=document('Ошибка',4), done=document('Готовое',2);
 const cases=[{runId:old.runs[0].id,createdAt:at(5)}, {runId:done.runs[0].id,createdAt:at(2),confirmedAt:at(6)}];
 const docs=[error,old,done], before=structuredClone(docs);
 assert.deepEqual(sortDocumentsByActivity(docs,cases).map(d=>d.id),['Готовое','Переданное','Ошибка']);
 assert.deepEqual(sortDocumentsByActivity(docs.filter(d=>d.id!=='Готовое'),cases).map(d=>d.id),['Переданное','Ошибка']);
 old.viewedAt=at(9);assert.equal(documentActivity(old,cases),Date.parse(at(5)));delete old.viewedAt;
 assert.deepEqual(docs,before);
});
test('All runs, saved decisions, versions and completion dates count; invalid dates are ignored',()=>{
 const d=document('doc',1);d.runs.unshift({createdAt:at(2),finishedAt:at(7),findings:[{decision:{savedAt:at(8)}}]});d.versions=[{createdAt:'invalid'},{createdAt:at(3)}];
 assert.equal(documentActivity(d),Date.parse(at(8)));
 assert.equal(caseActivity({createdAt:'invalid',startedAt:at(4),messages:[{at:at(5)}],conclusions:[{savedAt:at(6)}]}),Date.parse(at(6)));
});
test('Expert status filters preserve freshness order',()=>{
 const html=expertList([{id:'old',name:'Old',createdAt:at(1),activityAt:at(6),status:'confirmed'},{id:'new',name:'New',createdAt:at(4),status:'confirmed'}],'confirmed');
 assert.ok(html.indexOf('>Old<')<html.indexOf('>New<'));
});
test('List exposes latest saved event and reads never modify it',async()=>{
 const c={id:'case',ownerId:'owner',createdAt:at(1),document:{name:'Doc'},run:{id:'run'},messages:[],conclusions:[{status:'confirmed',confirmedAt:at(6)}]};
 const db={expertCases:[c]},store={read:async()=>structuredClone(db)};
 const review=createExpertReview(store,'owner'),before=structuredClone(db);
 const first=await review.list();await review.get(c.id);
 assert.equal(first[0].activityAt,at(6).replace('Z','.000Z'));assert.deepEqual(await review.list(),first);assert.deepEqual(db,before);
});
