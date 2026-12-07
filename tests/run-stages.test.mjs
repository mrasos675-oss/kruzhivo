import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { newRun,version } from '../server/store.mjs';
import { pipeline } from '../server/engine.mjs';
import { CATALOG,SAMPLE_TEXT,demoAnalysis } from '../server/catalog.mjs';
import { resumeRun,nextStage } from '../server/run-stages.mjs';
import { createRunDispatcher } from '../server/run-dispatch.mjs';
import { createHostedHandler } from '../api/index.mjs';
import { createCloudStore } from '../server/cloud-store.mjs';
import { newSession } from '../server/cloud-security.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { pdf } from './helpers/upload-fixtures.mjs';

import { createReviewWorker } from '../server/review-worker.mjs';
import { createSharedConnection } from '../server/shared-connection.mjs';

function storage(){
 const files=new Map();let rev=0;
 const read=(p)=>files.get(p);
 const putMany=async changes=>{
  for(const {path,options={}} of changes){
   const current=read(path);
   if(options.ifMatch&&options.ifMatch!==current?.etag)throw Object.assign(Error('race'),{name:'BlobPreconditionFailedError'});
   if(options.allowOverwrite===false&&current)throw Object.assign(Error('race'),{name:'BlobAlreadyExistsError'});
  }
  for(const {path,bytes,remove} of changes){
   if(remove)files.delete(path);
   else files.set(path,{bytes,etag:String(++rev)});
  }
 };
 return {
  async get(p){const r=read(p);return r?{statusCode:200,stream:new Blob([r.bytes]).stream()}:null;},
  async head(p){return {etag:read(p)?.etag};},
  async put(p,bytes,options){await putMany([{path:p,bytes,options}]);},
  putMany,
  async list(prefix){return [...files.keys()].filter(path=>path.startsWith(prefix)).sort();},
  async del(p){files.delete(p);},
 };
}

test('Each invocation completes one checkpoint; resuming skips completed stages and preserves the failed attempt',async()=>{
 const v=version(SAMPLE_TEXT),d={id:'doc',runs:[]},r=newRun(d,v,'demo',[],[],'');d.runs.push(r);
 const options={singleStage:true,signal:new AbortController().signal};const persist=async()=>{};
 await pipeline(r,v.text,options,persist);assert.equal(nextStage(r),'reviewer');assert(r.findings.every(f=>!f.review));const findings=structuredClone(r.findings);
 await pipeline(r,v.text,options,persist);assert.equal(nextStage(r),'editor');assert.deepEqual(r.findings.map(f=>f.id),findings.map(f=>f.id));
 r.status='failed';r.stages.editor='failed';const before=JSON.stringify(r),resumed=resumeRun(d,r,v);assert.equal(resumed.resumedFrom,r.id);assert.equal(nextStage(resumed),'editor');assert.equal(JSON.stringify(r),before);
 await pipeline(resumed,v.text,options,async(stage)=>assert.equal(stage,'editor'));assert.equal(nextStage(resumed),undefined);assert.equal(JSON.stringify(r),before);assert.throws(()=>resumeRun(d,{...r,status:'completed'},v));
});

test('Dispatcher forwards cookies only to its configured origin, never follows redirects',async()=>{
 let sent;const request=async(url,options)=>{sent={url,options};return new Response('{}',{status:202});};
 assert.equal(createRunDispatcher({headers:{host:'attacker.example',cookie:'secret'}},{production:'own.example',request}),null);
 const send=createRunDispatcher({headers:{host:'own.example',cookie:'test-session'}},{production:'own.example',request});await send('run');assert.equal(sent.url,'https://own.example/api/runs/run/advance');assert.equal(sent.options.headers.Cookie,'test-session');assert.equal(sent.options.redirect,'error');
});

test('A transient dispatch error retries the same checkpoint',async()=>{
 const bodies=[];
 const request=async (_url,options)=>{
  bodies.push(JSON.parse(options.body));
  return new Response('{}',{status:bodies.length===1?503:202});
 };
 const send=createRunDispatcher({headers:{host:'own.example'}},{production:'own.example',request});
 await send('run','checkpoint');
 assert.deepEqual(bodies,[{dispatchId:'checkpoint'},{dispatchId:'checkpoint'}]);
});

test('Each agent starts on a separate request; failure or stale requests preserve completed checkpoints',async()=>{
 const master=randomBytes(32).toString('base64url'),session=newSession(master),blob=storage(),store=createCloudStore(session.id,master,blob);await store.initialize();
 const connection={provider:'deepseek',protocol:'chat-completions',baseUrl:'https://api.deepseek.com',model:'deepseek-chat',jsonMode:true};await store.setCredential('test-key',connection.model,connection);
 let calls=0,failEditor=true,block,unblock;const pending=[];let origin;
 const fetcher=async(url,opts)=>{calls++;const payload=JSON.parse(JSON.parse(opts.body).messages[1].content);let result;
 if(payload.catalog){await new Promise(resolve=>{unblock=resolve;if(!block)resolve();});result=demoAnalysis(SAMPLE_TEXT);}
 else if(payload.findings?.[0]?.review){if(failEditor)throw Error('simulated interruption');result={edits:payload.findings.map(f=>({findingId:f.id,explanation:'Test',proposal:'Test',meaning:'uncertain',meaningExplanation:'Needs review'}))};}
 else result={reviews:payload.findings.map(f=>({findingId:f.id,verdict:'supported',explanation:'Test',counterarguments:[],evidence:[],checks:{context:'Test',exception:'Test',applicability:'Test',freshness:'Test'},doubts:[]}))};
 return new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]}));};
 const headers=()=>({'Content-Type':'application/json','x-kruzhivo-client':'1',Origin:origin,Cookie:session.cookie.split(';')[0]});
 let dispatches=0;
 const sendStage=(id,dispatchId)=>fetch(base+'/api/runs/'+id+'/advance',{method:'POST',headers:headers(),body:JSON.stringify({dispatchId})});
 const dispatcher=async (id,dispatchId)=>{
  dispatches++;
  const r=await sendStage(id,dispatchId);
  assert.equal(r.status,202);
 };
 const server=http.createServer((req,res)=>createHostedHandler({getMaster:()=>master,getAdminToken:()=>null,authRequired:false,storage:blob,fetcher,getDispatcher:()=>dispatcher,schedule:p=>pending.push(p)})(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;origin=base.replace('http:','https:');
 const post=async(path,body={})=>{const r=await fetch(base+'/api/'+path,{method:'POST',headers:headers(),body:JSON.stringify(body)});const data=await r.json();assert.equal(r.status,202,JSON.stringify(data));return data;};
 try{
 const db=await store.read(),doc=db.documents[2];block=true;const started=await post('documents/'+doc.id+'/runs',{versionId:doc.versions[0].id,mode:'api'});
 while(!unblock)await new Promise(r=>setTimeout(r,5));const queuedId=(await store.read()).documents.find(d=>d.id===doc.id).runs.at(-1).execution.dispatchId;
 await post('runs/'+started.id+'/advance',{dispatchId:queuedId});assert.equal(calls,1);unblock();block=false;
 for(let i=0;i<pending.length;i++)await pending[i];
 const status=async()=>await (await fetch(base+'/api/runs/'+started.id+'/status',{headers:headers()})).json();
 const waiting=await status();
 assert.equal(waiting.status,'running');
 assert.equal(waiting.stages.analyst,'completed');
 assert.ok(waiting.pendingStep);
 assert.equal((await status()).pendingStep,waiting.pendingStep);
 assert.equal(calls,1);
 const stale=await sendStage(started.id,queuedId);
 assert.equal(stale.status,200);await stale.json();
 await post('runs/'+started.id+'/advance',{dispatchId:waiting.pendingStep});
 for(let i=0;i<pending.length;i++)await pending[i];
 const checked=await status();
 assert.equal(checked.stages.reviewer,'completed');
 assert.notEqual(checked.pendingStep,waiting.pendingStep);
 assert.equal(calls,2);
 await post('runs/'+started.id+'/advance',{dispatchId:checked.pendingStep});
 for(let i=0;i<pending.length;i++)await pending[i];
 const failed=(await store.read()).documents.find(d=>d.id===doc.id).runs.at(-1);
 assert.equal(failed.status,'failed');
 assert.equal(failed.stages.analyst,'completed');
 assert.equal(failed.stages.reviewer,'completed');
 assert.equal(failed.stages.editor,'failed');
 assert.equal(dispatches,1);
 assert.equal(calls,3);
 const saved=JSON.stringify(failed);failEditor=false;const resumed=await post('runs/'+failed.id+'/resume');for(let i=0;i<pending.length;i++)await pending[i];
 const runs=(await store.read()).documents.find(d=>d.id===doc.id).runs;assert.equal(JSON.stringify(runs.find(r=>r.id===failed.id)),saved);assert.equal(runs.at(-1).id,resumed.id);assert.equal(runs.at(-1).status,'completed');assert.equal(calls,4);assert.equal(runs.at(-1).resumedFrom,failed.id);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

test('A two-half check uses a fresh invocation for each request and resumes the unsaved half',async()=>{
 const master=randomBytes(32).toString('base64url'),session=newSession(master),memory=storage();
 const store=createCloudStore(session.id,master,memory);
 await store.initialize();
 const model='deepseek/deepseek-v4.1-flash-1017';
 await store.setCredential('test-key',model,{provider:'polza',model});
 const quotes=['Срок определяет комиссия.','Решение принимает руководитель.'];
 const text=quotes.map(quote=>quote+'\n'+'Я'.repeat(78_260)).join('\n');
 const document={id:'two-halves',name:'Тестовый документ',versions:[version(text)],runs:[]};
 await store.change(db=>db.documents.push(document));
 const calls=[],pending=[],dispatchIds=new Set();
 let failSecond=true,origin,base;
 const fetcher=async(_url,options)=>{
  const body=JSON.parse(options.body),input=JSON.parse(body.messages[1].content);
  const half=input.partIndexes[0],quote=quotes[half],finding=input.findings?.[0];
  const stage=input.catalog?'analyst':finding.review?'editor':'reviewer';
  calls.push([stage,half]);
  assert.deepEqual(input.partIndexes,[half]);
  assert.ok(input.document.includes(quote));
  assert.ok(input.document.length < 81_000);
  if(stage!=='analyst')assert.deepEqual(input.findings.map(item=>item.quote),[quote]);
  let result;
  if(stage==='analyst'){
   assert.deepEqual(body.reasoning,{enabled:false});
   if(half===1&&failSecond)throw Error('simulated interruption');
   const factor=CATALOG.factors[half].id;
   result={findings:[{factorId:factor,point:String(half+1),quote,explanation:'Требуется проверка.',basis:[]}],
    coverage:CATALOG.factors.map(f=>({factorId:f.id,status:f.id===factor?'finding':'none',note:'Проверено'})),limitations:[]};
  }else if(stage==='reviewer'){
   result={reviews:[{findingId:finding.id,verdict:'insufficient',explanation:'Требуется сверка.',counterarguments:[],
    evidence:[quote],checks:{context:'Текст',exception:'Текст',applicability:'Текст',freshness:'Текст'},doubts:[]}]};
  }else{
   result={edits:[{findingId:finding.id,explanation:'Требуется сверка.',proposal:null,meaning:'uncertain',meaningExplanation:'Требуется сверка.'}]};
  }
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result)}}]});
 };
 const headers=()=>({'Content-Type':'application/json','x-kruzhivo-client':'1',Origin:origin,Cookie:session.cookie.split(';')[0]});
 const post=async(path,body={})=>{
  const response=await fetch(base+'/api/'+path,{method:'POST',headers:headers(),body:JSON.stringify(body)});
  const data=await response.json();
  assert.equal(response.status,202,JSON.stringify(data));
  return data;
 };
 const advance=async (id,dispatchId)=>{
  assert.ok(dispatchId);
  assert.ok(!dispatchIds.has(dispatchId));
  dispatchIds.add(dispatchId);
  return post('runs/'+id+'/advance',{dispatchId});
 };
 const flush=async()=>{for(const job of pending)await job;pending.length=0;};
 const saved=async()=> (await store.read()).documents.find(d=>d.id===document.id).runs.at(-1);
 const status=async id=>await (await fetch(base+'/api/runs/'+id+'/status',{headers:headers()})).json();
 const server=http.createServer((req,res)=>createHostedHandler({getMaster:()=>master,getAdminToken:()=>null,
  authRequired:false,storage:memory,fetcher,getDispatcher:()=>advance,schedule:promise=>pending.push(promise)})(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 base='http://127.0.0.1:'+server.address().port;origin=base.replace('http:','https:');
 try{
  const first=await post('documents/'+document.id+'/runs',{versionId:document.versions[0].id,mode:'api'});
  await flush();
  assert.deepEqual(calls,[['analyst',0]]);
  assert.equal((await saved()).documentProgress.analyses.length,1);
  await advance(first.id,(await status(first.id)).pendingStep);
  await flush();
  const failed=await saved();
  assert.equal(failed.status,'failed');
  assert.equal(failed.documentProgress.analyses.length,1);
  assert.deepEqual(calls.at(-1),['analyst',1]);
  failSecond=false;
  const resumed=await post('runs/'+first.id+'/resume');
  await flush();
  assert.deepEqual(calls,[['analyst',0],['analyst',1],['analyst',1]]);
  assert.equal((await saved()).stages.analyst,'completed');
  for(const [stage,half] of [['reviewer',0],['reviewer',1],['editor',0],['editor',1]]){
   const count=calls.length;
   await advance(resumed.id,(await status(resumed.id)).pendingStep);
   await flush();
   assert.deepEqual(calls.slice(count),[[stage,half]]);
  }
  const done=await saved();
  assert.equal(done.status,'completed');
  assert.equal(done.documentProgress.processedCharacters,text.length);
  assert.deepEqual(done.findings.map(f=>f.quote),quotes);
  assert.ok(done.findings.every(f=>f.review&&f.editor));
  assert.equal(dispatchIds.size,7);
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});

for(const variant of ['polza','openrouter','openrouter-pdf'])test(`The worker completes a queued ${variant} check without browser requests or duplicate calls`,async()=>{
 const directPdf=variant==='openrouter-pdf',provider=directPdf?'openrouter':variant;
 const master=randomBytes(32).toString('base64url'),token=randomBytes(32).toString('base64url');
 const session=newSession(master),memory=storage(),store=createCloudStore(session.id,master,memory);
 const shared=createSharedConnection(master,memory);
 await store.initialize();
 const model=provider==='openrouter'?'deepseek/deepseek-v4.1-flash':'deepseek/deepseek-v4.1-flash-1017';
 const budget=async url=>{
  assert.equal(url,'https://openrouter.ai/api/v1/key');
  return Response.json({data:{limit:10,limit_reset:'weekly',limit_remaining:9}});
 };
 await shared.set('test-model-key',{provider,model},budget);
 const text=SAMPLE_TEXT+'\n'+'Я'.repeat(directPdf?100:205_000);
 const original=directPdf?pdf(['','']):null;
 const pdfAnnotation={type:'file',file:{name:'scan.pdf',hash:'a'.repeat(64),content:[{type:'text',text}]}};
 await store.change(db=>{db.documents[2].versions[0]=version(text);});
 const calls=[],pending=[];
 let releaseAnalyst,startedAnalyst,providerRefuses=false;
 const analystStarted=new Promise(resolve=>{startedAnalyst=resolve;});
 const waitAnalyst=new Promise(resolve=>{releaseAnalyst=resolve;});
 const workerFetcher=async(url,options)=>{
  assert.equal(options.headers.Authorization,'Bearer test-model-key');
  if(options.method==='GET')return budget(url);
  if(provider==='openrouter'){
   const route=JSON.parse(options.body).provider;
   assert.equal(route.sort,'price');
   assert.equal(route.allow_fallbacks,false);
  }
  if(providerRefuses)return Response.json({message:'private error body'},{status:429});
  const body=JSON.parse(options.body);
  const supplied=body.messages[1].content;
  const input=JSON.parse(directPdf?supplied[0].text:supplied);
  assert.equal(input.document,directPdf?undefined:text);
  if(directPdf){
   assert.deepEqual(Buffer.from(supplied[1].file.file_data.split(',')[1],'base64'),original);
   assert.deepEqual(body.plugins,[{id:'file-parser',pdf:{engine:'mistral-ocr'}}]);
   if(input.catalog)assert.equal(body.messages.length,2);
   else assert.deepEqual(body.messages[2].annotations,[pdfAnnotation]);
  }
  assert.equal(input.partIndexes,undefined);
  assert.equal(input.task,undefined);
  let result;
  if(input.catalog){
   calls.push('analyst');startedAnalyst();await waitAnalyst;result=demoAnalysis(SAMPLE_TEXT);
   if(directPdf){result.pagesRead=[1,2];result.findings=result.findings.map(f=>({...f,page:1}));}
  }else if(input.findings[0].review){
   calls.push('editor');
   result={edits:input.findings.map(f=>({findingId:f.id,explanation:'Сверка',proposal:null,meaning:'uncertain',meaningExplanation:'Сверка'}))};
  }else{
   calls.push('reviewer');
   result={reviews:input.findings.map(f=>({findingId:f.id,verdict:'insufficient',explanation:'Сверка',counterarguments:[],
    evidence:[],checks:{context:'Текст',exception:'Текст',applicability:'Текст',freshness:'Текст'},doubts:[]}))};
  }
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result),
    ...(directPdf&&input.catalog?{annotations:[pdfAnnotation]}:{})}}]});
 };
 const server=http.createServer((req,res)=>createHostedHandler({
  getMaster:()=>master,getAdminToken:()=>token,getWorkerToken:()=>token,authRequired:false,storage:memory,
  fetcher:async()=>assert.fail('Vercel must never call the provider for a background run'),
  getDispatcher:()=>async()=>assert.fail('A background run must never be dispatched by the browser'),
  schedule:promise=>pending.push(promise),
 })(req,res));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+server.address().port,origin=base.replace('http:','https:');
 const headers={'Content-Type':'application/json','x-kruzhivo-client':'1',Origin:origin,Cookie:session.cookie.split(';')[0]};
 const makeWorker=(workerToken)=>createReviewWorker({origin,token:workerToken,fetcher:workerFetcher,
  request:(url,options)=>fetch(base+url.pathname,options),log:()=>{}});
 try{
  await assert.rejects(makeWorker(randomBytes(32).toString('base64url')).ping(),{status:404});
  const post=async(path,payload)=>{
   const response=await fetch(base+'/api/'+path,{method:'POST',headers,body:JSON.stringify(payload)});
   const data=await response.json();
   assert.ok(response.ok,data.error);
   return data;
  };
  let doc=(await store.read()).documents[2];
  if(directPdf){
   const upload=await post('uploads',{fileName:'scan.pdf',size:original.length,sha256:createHash('sha256').update(original).digest('hex')});
   await post('uploads/'+upload.id+'/parts',{index:0,base64:original.toString('base64')});
   const prepared=await post('uploads/'+upload.id+'/finish',{automatic:true,originalOnly:true});
   assert.equal(prepared.textLength,0);
   assert.equal(prepared.scanItems,undefined);
   const added=await post('documents',{name:'Загруженный скан',uploadId:prepared.uploadId,transferMode:'original'});
   doc=(await store.read()).documents.find(d=>d.id===added.id);
  }
  const response=await fetch(base+'/api/documents/'+doc.id+'/runs',{
   method:'POST',headers,body:JSON.stringify({versionId:doc.versions[0].id,mode:'api'}),
  });
  assert.equal(response.status,202);
  const {id}=await response.json();
  const status=async()=>await (await fetch(base+'/api/runs/'+id+'/status',{headers})).json();
  await store.change(db=>{db.documents.find(d=>d.id===doc.id).runs.at(-1).createdAt=new Date(Date.now()-900000).toISOString();});
  const waiting=await status();
  assert.equal(waiting.orchestration,'background-v1');
  assert.equal(waiting.workerQueued,true);
  assert.equal(waiting.pendingStep,null);
  assert.equal(calls.length,0);
  if(provider==='openrouter'){
   const legacy=await fetch(base+'/api/internal/review-worker',{method:'POST',
    headers:{...headers,Authorization:'Bearer '+token},body:JSON.stringify({action:'claim',...(directPdf?{openRouterPricePolicy:'openrouter-price-v1'}:{})})});
   assert.deepEqual(await legacy.json(),{job:null});
  }
  const worker=makeWorker(token);
  const active=worker.tick();
  await Promise.race([analystStarted,active.then(()=>assert.fail('Expected a worker model request'))]);
  assert.equal(await makeWorker(token).tick(),false);
  releaseAnalyst();
  assert.equal(await active,true);
  for(const job of pending)await job;
  assert.deepEqual(calls,['analyst','reviewer','editor']);
  const done=await status();
  assert.equal(done.status,'completed');
  assert.equal(done.run.execution,undefined);
  assert.equal(done.analysisMode,'whole');
  assert.equal(done.documentProgress,null);
  assert.ok(done.run.aiInputs.every(input=>input.documentCharacters===(directPdf?0:text.length)));
  if(directPdf){
   assert.equal(done.run.recognizedPdfText,text);
   assert.equal(done.run.pdfAnnotation,undefined);
   assert.ok(done.run.findings.every(f=>f.page===1&&f.quoteVerification==='visual_review'));
  }
  assert.ok(done.run.findings.every(f=>f.review&&f.editor));
  assert.deepEqual(await memory.list('background-reviews/jobs/'),[]);
  providerRefuses=true;
  const rejected=await fetch(base+'/api/documents/'+doc.id+'/runs',{
   method:'POST',headers,body:JSON.stringify({versionId:doc.versions[0].id,mode:'api'}),
  });
  assert.equal(rejected.status,202);
  const failedId=(await rejected.json()).id;
  assert.equal(await worker.tick(),true);
  const failed=await (await fetch(base+'/api/runs/'+failedId+'/status',{headers})).json();
  assert.equal(failed.status,'failed');
  assert.match(failed.error,/HTTP 429/);
  assert.equal(failed.run.providerDiagnostics.find(item=>item.phase==='headers_received').httpStatus,429);
  assert.equal(JSON.stringify(failed).includes('private error body'),false);
 }finally{
  releaseAnalyst();
  server.closeAllConnections();
  await new Promise(resolve=>server.close(resolve));
 }
});

test('Recovery uses the active stage lease instead of total run age and expires abandoned stages',async()=>{
 const blob=storage(),store=createCloudStore('stage-recovery','x'.repeat(43),blob);await store.initialize();
 let runId;await store.change(db=>{const d=db.documents[2],r=newRun(d,d.versions[0],'demo',[],[],'');r.createdAt=new Date(Date.now()-900000).toISOString();r.execution={token:'stage',expiresAt:Date.now()+60000};r.stages.analyst='completed';r.stages.reviewer='running';d.runs.push(r);runId=r.id;});
 const active=await store.recover();assert.equal(active.documents[2].runs.at(-1).status,'running');
 await store.change(db=>{db.documents[2].runs.at(-1).execution.expiresAt=Date.now()-1;});const expired=await store.recover();const r=expired.documents[2].runs.find(r=>r.id===runId);assert.equal(r.status,'failed');assert.equal(r.stages.analyst,'completed');assert.equal(r.stages.reviewer,'failed');
});
