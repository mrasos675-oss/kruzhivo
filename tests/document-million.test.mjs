import test from 'node:test';
import assert from 'node:assert/strict';
import { documentLengthError } from '../shared/document-limits.mjs';
import { documentParts, documentHalves, documentPlan, partContext, fitsInputCapacity, assertInputCapacity } from '../server/long-document.mjs';
import { extractDocument } from '../server/document-upload.mjs';
import { zipFiles } from '../server/files.mjs';
import { pipeline } from '../server/engine.mjs';
import { CATALOG, SAMPLE_TEXT, demoAnalysis } from '../server/catalog.mjs';
import { newRun, version } from '../server/store.mjs';
import { resumeRun } from '../server/run-stages.mjs';
import { digest } from '../server/transparency.mjs';
import { normalizeConnection, legacyConnection } from '../server/providers.mjs';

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
test('A linked part may be omitted to fit the request while the primary part remains intact',()=>{
 const text='1. Правило согласно пункту 9.\n2. '+'Б'.repeat(70000)+'\n9. Срок составляет 10 дней.';
 const parts=documentParts(text), documentOverview=[{part:3,summary:'О'.repeat(142000)}];
 const fits=context=>fitsInputCapacity('',{documentOverview,...context});
 assert.equal(fits(partContext(text,parts,[0])),false);
 const limited=partContext(text,parts,[0],fits);
 assert.ok(fits(limited));
 assert.deepEqual(limited.partIndexes,[0]);
 assert.deepEqual(limited.omittedPartIndexes,[2]);
 assert.ok(limited.document.includes(parts[0].text));
 assert.throws(()=>assertInputCapacity('',{documentOverview:[{summary:'О'.repeat(180000)}],...partContext(text,parts,[0],()=>false)}),/превышают бюджет/);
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

test('part summaries are preserved past the former limit and a matching historical reply resumes without a provider call',async()=>{
 const text='А'.repeat(32001), {v,d,run}=fixture(text);
 const summary='я'.repeat(7999)+'я', connection=normalizeConnection(legacyConnection('deepseek-flash'));
 let calls=0;
 const options={singleStage:true,key:'test',connection,signal:AbortSignal.timeout(10000),fetcher:async()=>{
  calls++;return response({summary});
 }};
 const persist=async()=>{};
 await pipeline(run,text,options,persist);
 assert.equal(run.documentProgress.summaries[0].summary,summary);
 const input=run.aiInputs[0];
 assert.doesNotMatch(input.payload.task,/1500/);
 input.payload.task=input.payload.task.replace('Верни краткий фактический обзор в JSON {summary:string}.','Верни JSON {summary:string}, не более 1500 символов.');
 run.aiTrace[0].requestHash=digest({system:input.prompt,payload:input.payload,connection});
 delete run.documentProgress;
 run.status='failed';
 const resumed=resumeRun(d,run,v);
 await pipeline(resumed,text,options,persist);
 assert.equal(calls,1);
 assert.equal(resumed.documentProgress.summaries[0].summary,summary);
 await pipeline(resumed,text,options,persist);
 assert.equal(calls,2);
 const mismatched=resumeRun(d,run,v);
 mismatched.aiTrace[0].requestHash='different';
 await pipeline(mismatched,text,options,persist);
 assert.equal(calls,3);
});

test('Oversized Polza DeepSeek inputs still use parts and omit reasoning for their overviews',async()=>{
 const text='Я'.repeat(370000),{run}=fixture(text);
 const requests=[];
 const options={
  key:'test',connection:normalizeConnection({provider:'polza',model:'deepseek/deepseek-v4.1-flash-1017'}),
  signal:AbortSignal.timeout(10000),fetcher:async(_url,opts)=>{
   const body=JSON.parse(opts.body);
   const payload=JSON.parse(body.messages.at(-1).content);
   requests.push({summary:!!payload.task,reasoning:body.reasoning,stream:body.stream});
   return response(payload.task?{summary:'Краткий обзор.'}:emptyAnalysis());
  },
 };
 await pipeline(run,text,options,async()=>{});
  const parts=documentParts(text).length;
 assert.deepEqual(requests.map(r=>r.reasoning),[
   ...Array.from({length:parts},()=>({enabled:false})), ...Array(parts).fill(undefined),
 ]);
 assert.ok(requests.every(r=>r.summary===!!r.reasoning && r.stream===false));
 assert.equal(run.stages.analyst,'completed');
});

test('Polza DeepSeek analyzes exactly two halves on start or resume before either half was saved',async()=>{
 const text='Я'.repeat(156587),{d,v,run}=fixture(text);
 run.documentProgress=documentPlan(text);
 run.documentProgress.summaries=Array.from({length:4},(_,i)=>({part:i+1,summary:'Ранее сохранённый обзор'}));
 run.documentProgress.completedParts=4;
 run.status='failed';
 const resumedFromOverview = resumeRun(d,run,v);
 const failedWhole = { ...fixture(text).run, status:'failed', analysisMode:'whole', stages:{analyst:'failed',reviewer:'not_started',editor:'not_started'} };
 const resumedFromWhole = resumeRun({ ...d, runs:[failedWhole] },failedWhole,v);
 for(const candidate of [fixture(text).run,resumedFromOverview,resumedFromWhole]){
  const inputs=[];
  const options={
   singleStage:true,key:'test',connection:normalizeConnection({provider:'polza',model:'deepseek/deepseek-v4.1-flash-1017'}),
   signal:AbortSignal.timeout(10000),fetcher:async(_url,opts)=>{
    const body=JSON.parse(opts.body);
    assert.deepEqual(body.reasoning,{enabled:false});
    assert.equal(body.stream,false);
    const payload=JSON.parse(body.messages.at(-1).content);
    assert.equal(payload.task,undefined);
    assert.ok(payload.document.length < 81_000);
    inputs.push(payload.primaryPart);
    return response(emptyAnalysis());
   },
  };
  await pipeline(candidate,text,options,async()=>{});
  assert.equal(candidate.analysisMode,'halves');
  assert.equal(candidate.documentProgress.analyses.length,1);
  assert.equal(candidate.stages.analyst,'running');
  assert.equal(inputs.length,1);
  await pipeline(candidate,text,options,async()=>{});
  assert.equal(candidate.stages.analyst,'completed');
  assert.equal(candidate.documentProgress.phase,'complete');
  assert.equal(candidate.documentProgress.processedCharacters,text.length);
  assert.deepEqual(inputs,documentHalves(text).map(part=>({index:part.index+1,start:part.start,end:part.end})));
 }
 assert.equal(run.documentProgress.summaries.length,4);
});
test('missing or blank summaries never advance the overview, regardless of length',async()=>{
 for(const value of [null,{},' '.repeat(2000)]){
  const text='я'.repeat(32001),{run}=fixture(text);
  await assert.rejects(pipeline(run,text,{singleStage:true,key:'test',model:'deepseek-flash',signal:AbortSignal.timeout(10000),fetcher:async()=>response({summary:value})},async()=>{}),/отсутствует текст обзора/);
  assert.equal(run.documentProgress.summaries.length,0);
 }
});

test('connected consecutive parts preserve boundary quotes without duplicated margins',()=>{
 const text='Я'.repeat(31999)+'АБ'+'Ю'.repeat(31999), parts=documentParts(text);
 const context=partContext(text,parts,[0,1]);
 assert.equal(context.document.split(']\n')[1],text);
 assert.deepEqual(context.partIndexes,[0,1]);
});

test('A full-text continuation uses the matching saved reply and reconciles coverage with verified citations',async()=>{
 const {d,v,run}=fixture(SAMPLE_TEXT);
 const connection=normalizeConnection({provider:'polza',model:'deepseek/deepseek-v4.1-flash-1017'});
 const result=demoAnalysis(SAMPLE_TEXT);
 const factor=result.findings[0].factorId;
 result.coverage.find(row=>row.factorId===factor).status='limited';
 const options={wholeDocument:true,singleStage:true,key:'test',connection,signal:AbortSignal.timeout(10000)};
 run.connection=connection;
 await assert.rejects(pipeline(run,v.text,{...options,fetcher:async()=>response(result)},
  async(_stage,status)=>{if(status==='completed')throw Error('interrupted after saving reply');}),/interrupted/);
 run.limitations=structuredClone(run.aiInputs[0].payload.limitations);
 run.status='failed';
 const next=resumeRun(d,run,v);
 next.reuseAnalystOnly=true;
 next.createdAt=new Date(Date.parse(run.createdAt)+60_000).toISOString();
 const blockedFetch=async()=>assert.fail('The paid Analyst call must not repeat');
 await pipeline(next,v.text,{...options,fetcher:blockedFetch},async()=>{});
 assert.equal(next.stages.analyst,'completed');
 assert.equal(next.coverage.find(row=>row.factorId===factor).status,'finding');
 assert.equal(next.aiInputs.length,run.aiInputs.length);
 const different=resumeRun(d,run,v);
 different.reuseAnalystOnly=true;
 different.aiTrace[0].requestHash='different';
 await assert.rejects(pipeline(different,v.text,{...options,fetcher:blockedFetch},async()=>{}),/сопоставить/);
 let followups=0;
 const partial=async()=>response(++followups===1?{reviews:[]}:{edits:[]});
 await pipeline(next,v.text,{...options,fetcher:partial},async()=>{});
 await pipeline(next,v.text,{...options,fetcher:partial},async()=>{});
 assert.equal(followups,1);
 assert.ok(next.findings.every(f=>f.review.needsManualReview&&f.editor.status==='skipped'));
});
