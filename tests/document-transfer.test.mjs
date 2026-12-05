import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { originalSupport } from '../public/document-transfer.js';
import { providerRequest, normalizeConnection, requestProvider } from '../server/providers.mjs';
import { createApp } from '../server/index.mjs';
import { zipFiles } from '../server/files.mjs';
import { CATALOG } from '../server/catalog.mjs';
import { resumeRun } from '../server/run-stages.mjs';

const connection = normalizeConnection({ provider:'openai',model:'gpt-4.1' });
const original = {fileName:'table.pdf',mediaType:'application/pdf',base64:Buffer.from('%PDF-test').toString('base64')};
test('original bytes use provider file blocks; text mode has no file block',()=>{
 for(const c of [connection,normalizeConnection({provider:'anthropic',model:'claude-sonnet-4-5'}),normalizeConnection({provider:'gemini',model:'gemini-2.5-pro'}),normalizeConnection({provider:'polza',model:'google/gemini-2.5-flash-lite'})]){
  const request=providerRequest(c,'test-key','Return JSON',{document:'text'},{original});
  assert(JSON.stringify(request.body).includes(original.base64));
  assert(!JSON.stringify(providerRequest(c,'test-key','Return JSON',{document:'text'}).body).includes(original.base64));
  if(c.protocol==='responses')assert.equal(request.body.input[0].content[1].type,'input_file');
  if(c.protocol==='anthropic')assert.equal(request.body.messages[0].content[1].type,'document');
  if(c.protocol==='gemini')assert.equal(request.body.contents[0].parts[1].inlineData.mimeType,'application/pdf');
  if(c.provider==='polza')assert.equal(request.body.messages[1].content[1].type,'file');
 }
 for(const model of ['deepseek-chat','unknown-model','gpt-4.1-realtime'])assert.equal(originalSupport({...connection,model},'table.pdf').supported,false);
 assert.equal(originalSupport({...connection,provider:'custom'},'table.pdf').supported,false);
 assert.equal(originalSupport(normalizeConnection({provider:'anthropic',model:'claude-sonnet-4-5'}),'table.docx').supported,false);
 assert.throws(()=>providerRequest({...connection,model:'unknown-model'},'key','JSON',{}, {original}),/не подтверждена/);
});

test('same synthetic table: original/text modes reach all agents, preserve quote/point, manifest and resume',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'kruzhivo-transfer-')),captured=[];
 const quote='Заявитель подаёт заявление.',point='1.1';
 const bytes=zipFiles({'word/document.xml':`<w:document><w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>${point}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>${quote}</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`});
 const fetcher=async(url,opts)=>{
  assert.equal(url,'https://api.openai.com/v1/responses');
  const body=JSON.parse(opts.body),payload=JSON.parse(typeof body.input==='string'?body.input:body.input[0].content[0].text);captured.push({body,payload});
  let result;
  if(payload.catalog)result={findings:[{factorId:CATALOG.factors[0].id,point,quote,explanation:'Тест транспорта, не правовой вывод.',basis:[]}],coverage:CATALOG.factors.map((f,i)=>({factorId:f.id,status:i===0?'finding':'limited',note:'Тест'})),limitations:[]};
  else if(payload.findings[0].review)result={edits:payload.findings.map(f=>({findingId:f.id,proposal:'',meaning:'uncertain',meaningExplanation:'Тест',explanation:'Нужна ручная проверка.'}))};
  else result={reviews:payload.findings.map(f=>({findingId:f.id,verdict:'insufficient',explanation:'Тест',counterarguments:[],evidence:[quote],checks:{context:'Тест',exception:'Тест',applicability:'Тест',freshness:'Тест'},doubts:[]}))};
  return Response.json({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(result)}]}]});
 };
 const app=await createApp({dataDir:dir,initialKey:'fake-test-key',initialConnection:connection,fetcher});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
 const post=async(path,b,expected=201)=>{const response=await fetch(base+'/api/'+path,{method:'POST',headers:{Origin:base,'x-kruzhivo-client':'1','Content-Type':'application/json'},body:JSON.stringify(b)}),data=await response.json();assert.equal(response.status,expected,JSON.stringify(data));return data;};
 try{
 const prepared=await post('extract',{fileName:'table.docx',base64:bytes.toString('base64')},200);
 const doc=await post('documents',{name:'Синтетический НПА с таблицей',uploadId:prepared.uploadId,transferMode:'original'});
 const db=await (await fetch(base+'/api/bootstrap')).json(),v=db.documents.find(d=>d.id===doc.id).versions[0];assert.equal(v.transferMode,'original');
 for(const mode of ['original','text']){
  const start=captured.length,{id}=await post(`documents/${doc.id}/runs`,{versionId:v.id,mode:'api',transferMode:mode},202);
  let run;
  for(let i=0;i<200;i++){const state=await (await fetch(base+'/api/bootstrap')).json();run=state.documents.find(d=>d.id===doc.id).runs.find(r=>r.id===id);if(run.status!=='running')break;await new Promise(r=>setTimeout(r,10));}
  assert.equal(run.status,'completed',run.error);assert.equal(run.findings[0].quote,quote);assert.equal(run.findings[0].point,point);assert.equal(run.coverage.length,12);assert.equal(run.documentTransfer.mode,mode);
  const calls=captured.slice(start);assert.equal(calls.length,3);
  for(const {body,payload} of calls){assert.equal(Array.isArray(body.input),mode==='original');if(mode==='original'){assert.equal(body.input[0].content[1].file_data.split(',')[1],bytes.toString('base64'));assert.equal(payload.documentTransfer.mode,'original');}assert(payload.document.includes(quote));}
  const manifest=await (await fetch(base+`/api/runs/${id}/manifest.json`)).json();assert.equal(manifest.documentTransfer.mode,mode);assert(!JSON.stringify(manifest).includes(bytes.toString('base64')));
  const previous={...run,status:'failed',stages:{...run.stages,editor:'failed'}},d={id:doc.id,runs:[previous]};assert.deepEqual(resumeRun(d,previous,v).documentTransfer,run.documentTransfer);
 }
 await post(`documents/${doc.id}/runs`,{versionId:v.id,mode:'api',transferMode:'invalid'},400);
 await post('documents',{name:'Без оригинала',text:quote,transferMode:'original'},400);
 await post('settings',{connection:{provider:'openai',model:'unknown-model'}},200);
 const count=captured.length;await post(`documents/${doc.id}/runs`,{versionId:v.id,mode:'api',transferMode:'original'},400);assert.equal(captured.length,count);
 }finally{await app.close();await rm(dir,{recursive:true,force:true});}
});

test('provider rejection of an original is explicit and never retries as text',async()=>{
 let calls=0;
 await assert.rejects(requestProvider(connection,'test-key','JSON',{document:'text'},{original,fetcher:async()=>{calls++;return Response.json({error:'unsupported file'},{status:400});}}),/отклонил оригинал/);
 assert.equal(calls,1);
});
