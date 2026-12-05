import test from 'node:test';
import assert from 'node:assert/strict';
import {pathFor,tokenFor} from '../public/portal-router.js';
import {recentActions} from '../public/dashboard.js';
test('Recent actions use saved dates, exclude samples, escape names and link to results',()=>{
 const db={documents:[{id:'sample',sample:true,name:'Hidden',createdAt:'2026-11-20'}, {id:'doc',name:'<Документ>',createdAt:'2026-11-01',versions:[],runs:[{id:'run',createdAt:'2026-11-02',finishedAt:'2026-11-03',status:'completed',findings:[{decision:{savedAt:'2026-11-04'}}]}]}]};
 const html=recentActions(db);assert.ok(!html.includes('Hidden'));assert.ok(html.includes('&lt;Документ&gt;'));assert.ok(html.includes('href="#results/run"'));assert.ok(html.indexOf('Сохранено решение')<html.indexOf('Проверка завершена'));assert.equal((html.match(/<li>/g)||[]).length,2);assert.doesNotMatch(html,/Проверка запущена|Документ загружен/);
 assert.match(recentActions({documents:[]}),/Здесь появятся/);
});
test('Received conclusions link to immutable versions once and only for the owning document',()=>{
 const db={documents:[{id:'doc',name:'Документ',runs:[{id:'run'}]}]};
 const c={id:'case',role:'official',runId:'run',receivedConclusions:[{number:1,confirmedAt:'2026-12-05T10:49:26Z'}]};
 const html=recentActions(db,[c,c,{...c,id:'foreign',runId:'other'},{...c,id:'expert',role:'expert'}]);
 assert.equal((html.match(/Получено заключение эксперта/g)||[]).length,1);
 assert.match(html,/href="#expert-case\/case\/conclusion-1"/);
 assert.equal(recentActions(structuredClone(db),[structuredClone(c)]),html);
 assert.doesNotMatch(recentActions(db,[{...c,receivedConclusions:[]}]),/Получено заключение/);
});

test('Received-version URL survives navigation and reload',()=>{const token='expert-case/case/conclusion-1';assert.equal(pathFor(token),'/expert/review/case/conclusion-1');assert.equal(tokenFor(pathFor(token)),token);});
