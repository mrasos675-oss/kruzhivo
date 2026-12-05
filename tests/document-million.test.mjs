import test from 'node:test';
import assert from 'node:assert/strict';
import { documentLengthError } from '../shared/document-limits.mjs';
import { documentParts, partContext, assertInputCapacity } from '../server/long-document.mjs';
import { extractDocument } from '../server/document-upload.mjs';
import { zipFiles } from '../server/files.mjs';
import { pipeline } from '../server/engine.mjs';
import { CATALOG } from '../server/catalog.mjs';
import { newRun, version } from '../server/store.mjs';
import { resumeRun } from '../server/run-stages.mjs';

for (const length of [80001,1000000,1000001]) test(`text and DOCX boundary ${length}, no truncation`,async()=>{
 const text='Я'.repeat(length);
 assert.equal(Boolean(documentLengthError(text)),length>1000000);
 const bytes=zipFiles({'word/document.xml':`<w:p>${text}</w:p>`});
 if(length>1000000)await assert.rejects(extractDocument(bytes,'test.docx'),/1 000 000.*не обрезан/);
 else assert.equal(await extractDocument(bytes,'test.docx'),text);
});
test('parts reconstruct every character, including surrogate pairs at boundaries',()=>{
 const text='я'.repeat(31999)+'😀'+'б'.repeat(968000);
 const parts=documentParts(text);assert.equal(parts.map(p=>p.text).join(''),text);
 for(const part of parts)assert(!/[\uD800-\uDBFF]$/u.test(part.text));
});
test('explicit distant references bring exact target and incoming text',()=>{
 const text='1. Правило согласно пункту 9.\n2. '+ 'Б'.repeat(70000)+'\n9. Срок составляет 10 дней.';
 const parts=documentParts(text),first=partContext(text,parts,[0]),last=partContext(text,parts,[parts.length-1]);
 assert.match(first.document,/Срок составляет 10 дней/);assert.match(last.document,/Правило согласно пункту 9/);
 assert.throws(()=>assertInputCapacity('',{document:'x'.repeat(180001)}),/не обрезан/);
});
const emptyAnalysis=()=>({findings:[],coverage:CATALOG.factors.map(f=>({factorId:f.id,status:'none',note:'Проверено'})),limitations:[]});
const response=payload=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(payload)}}]}));
function fixture(text){const v=version(text),d={id:'doc',runs:[]},run=newRun(d,v,'api',[],[],'deepseek-flash');d.runs.push(run);return {v,d,run};}
test('one million characters are read twice, durable single-request dispatch, no silent skipped parts',async()=>{
 const text='Документ\n'+'Я'.repeat(999991),{run}=fixture(text);let calls=0;
 const fetcher=async (_url,opts)=>{calls++;const b=JSON.parse(opts.body),payload=JSON.parse(b.messages.at(-1).content);return response(payload.task?{summary:'Обзор: правила документа.'}:emptyAnalysis());};
 for(let tick=0;run.stages.analyst!=='completed'&&tick<70;tick++){
  const before=calls;await pipeline(run,text,{singleStage:true,key:'test',model:'deepseek-flash',fetcher,signal:AbortSignal.timeout(10000)},async()=>{});
  assert.equal(calls-before,1);
 }
 assert.equal(run.stages.analyst,'completed');assert.equal(run.documentProgress.processedCharacters,1000000);
 assert.equal(run.documentProgress.analyses.length,32);assert.equal(calls,64);
 assert.equal(run.documentProgress.phase,'complete');
 const inputs=run.aiInputs.filter(i=>i.payload.primaryPart);assert.equal(inputs.length,32);
 assert.equal(inputs.map(i=>text.slice(i.payload.primaryPart.start,i.payload.primaryPart.end)).join(''),text);
});
test('failed middle part resumes from saved progress and never claims complete early',async()=>{
 const text='А'.repeat(80001),{run,d,v}=fixture(text);let fail=false;
 const fetcher=async()=>{if(fail)throw Error('interrupted');return response({summary:'Обзор'});};
 const opts={singleStage:true,key:'test',model:'deepseek-flash',fetcher,signal:AbortSignal.timeout(10000)};
 await pipeline(run,text,opts,async()=>{});assert.equal(run.documentProgress.completedParts,1);
 fail=true;await assert.rejects(pipeline(run,text,opts,async()=>{}));assert.notEqual(run.stages.analyst,'completed');
 run.status='failed';const resumed=resumeRun(d,run,v);fail=false;
 await pipeline(resumed,text,opts,async()=>{});assert.equal(resumed.documentProgress.summaries.length,2);
 assert.equal(resumed.documentProgress.processedCharacters,64000);
});

test('large-document review and edit checkpoint one finding at a time after a cold read',async()=>{
 const text='Альфа\n'+'Я'.repeat(65000)+'\nОмега';let {run}=fixture(text);let stored=structuredClone(run),calls=0;
 const fetcher=async (_url,opts)=>{
  calls++;const p=JSON.parse(JSON.parse(opts.body).messages.at(-1).content);let output;
  if(p.task)output={summary:'Альфа и Омега регулируют разные условия.'};
  else if(p.primaryPart){output=emptyAnalysis();const quote=p.primaryPart.index===1?'Альфа':p.primaryPart.index===3?'Омега':null;if(quote){output.findings=[{factorId:'F01',point:String(p.primaryPart.index),quote,explanation:'Нужна сверка',basis:[]}];output.coverage[0].status='finding';}}
  else if(p.findings[0].review)output={edits:p.findings.map(f=>({findingId:f.id,proposal:null,explanation:'Недостаточно данных',meaning:'uncertain',meaningExplanation:'Нужна сверка'}))};
  else output={reviews:p.findings.map(f=>({findingId:f.id,verdict:'insufficient',explanation:'Нет источников',evidence:[f.quote],counterarguments:[],checks:{context:'Проверено',exception:'Проверено',applicability:'Не установлена',freshness:'Не установлена'},doubts:[]}))};
  if(p.findings)for(const f of p.findings)assert(p.document.includes(f.quote));
  return response(output);
 };
 for(let tick=0;run.stages.editor!=='completed'&&tick<20;tick++){
  const before=calls;await pipeline(run,text,{singleStage:true,key:'test',model:'deepseek-flash',fetcher,signal:AbortSignal.timeout(10000)},async(stage,status,patch)=>{Object.assign(stored,structuredClone(patch));stored.stages[stage]=status;});
  assert.equal(calls-before,1);run=structuredClone(stored);
 }
 assert.equal(run.findings.length,2);assert(run.findings.every(f=>f.review&&f.editor));assert.equal(run.stages.editor,'completed');assert.equal(calls,10);
});
