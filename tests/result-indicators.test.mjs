import test from 'node:test';
import assert from 'node:assert/strict';
import { resultIndicators } from '../shared/report-format.mjs';
const source = {id:'law',active:true,verified:true,text:'Точная норма'};
const finding = {basis:[{sourceId:'law',quote:'Точная норма'}],review:{verdict:'supported'},editor:{status:'prepared',proposal:'Новая редакция',meaning:'preserved'}};
test('Archived run with eleven observations and completed agents has no grounds or drafts',()=>{
 const run={status:'completed',stages:{analyst:'completed',reviewer:'completed',editor:'completed'},findings:Array.from({length:11},()=>({basis:[],editor:{status:'skipped'}}))};
 assert.deepEqual(resultIndicators(run),{observations:11,legalGrounds:0,readyEdits:0});
});
test('A draft needs verified quoted evidence, supported review and preserved meaning',()=>{
 const run={sources:[source],findings:[structuredClone(finding)]};
 assert.deepEqual(resultIndicators(run),{observations:1,legalGrounds:1,readyEdits:1});
 for(const editor of [{status:'prepared',proposal:' ',meaning:'preserved'},{...finding.editor,requiresLegalReview:true},{...finding.editor,meaning:'uncertain'}])assert.equal(resultIndicators({...run,findings:[{...finding,editor}]}).readyEdits,0);
 for(const patch of [{sources:[]},{sources:[{...source,verified:false}]},{findings:[{...finding,review:{verdict:'contested'}}]},{findings:[{...finding,basis:[{sourceId:'law',quote:'Несуществующая цитата'}]}]}])assert.deepEqual(resultIndicators({...run,...patch}),{observations:1,legalGrounds:0,readyEdits:0});
});

test('Result card separates AI counts from the dated confirmed expert version',async()=>{
 const {readFile}=await import('node:fs/promises');
 const vm=await import('node:vm');
 const source=await readFile(new URL('../public/app.js',import.meta.url),'utf8');
 const run={id:'r',number:1,status:'completed',findings:[]};
 const context={transferTitle:()=>'',state:{expertCases:[{runId:'r',status:'confirmed',receivedConclusions:[{number:2,confirmedAt:'2026-12-05T12:00:00Z'}]}]},locate:()=>({d:{name:'Архив'},r:run,v:{number:1}}),counts:()=>({pending:0}),isArchived:()=>true,resultIndicators,esc:String,head:()=>'',expertVersionNotice:()=>'',documentProgress:()=>'',A:()=>'',expertRequestAction:()=>'',shell:x=>x,documentActionLog:()=>'',modeCaption:()=>'',moscowTime:x=>x};
 vm.createContext(context);
 vm.runInContext(source.slice(source.indexOf('function resultsPage('),source.indexOf('function runningPage(')),context);
 const html=vm.runInContext('resultsPage("r")',context);
 assert.match(html,/Наблюдения по тексту: 0/);
 assert.match(html,/Подтверждённые правовые основания: 0/);
 assert.match(html,/Готовые проекты правок: 0/);
 assert.match(html,/Версия заключения 2 · подтверждено · 2026-12-05/);
});
