import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createCloudStore } from './cloud-store.mjs';
import { createSharedConnection } from './shared-connection.mjs';
import { validAdminToken } from './cloud-security.mjs';
import { sameDestination } from './providers.mjs';
import { finishInterrupted, locate } from './index.mjs';
import { nextStage, stages } from './run-stages.mjs';
import { fail } from './files.mjs';
import { backgroundJobPath, backgroundJobPrefix, workerChunkBytes, workerLeaseMs, workerProviderMs, openRouterPricePolicy, openRouterPdfPolicy } from './background-review.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const patchFields=new Set(['aiPolicy','aiTrace','aiInputs','documentProgress','analysisMode','findings','provisionGraph','coverage','limitations','pdfAnnotation']);
const pendingError='Запуск больше не принадлежит этому обработчику.';
const checkpointPrefix=(runId)=>'background-reviews/checkpoints/'+runId+'/';
const checkpointPath=(runId, checkpoint, index)=>checkpointPrefix(runId)+checkpoint+'/'+index;
const maxChunks=256;

function object(value) {
  return value!==null&&typeof value==='object'&&!Array.isArray(value);
}

function failureMessage(failure,timedOut) {
  switch(failure?.kind){
    case 'provider_http':{
      const status=failure.status;
      if(!Number.isInteger(status)||status<400||status>599)break;
      if(status===401)return 'Провайдер отклонил API-ключ.';
      if(status===402)return 'Провайдер сообщил о недостатке средств или лимите расходов.';
      if(status===413)return 'Провайдер отклонил запрос из-за размера документа.';
      if(status===429)return 'Провайдер вернул HTTP 429. Достигнут лимит запросов.';
      return 'Провайдер модели вернул HTTP '+status+'.';
    }
    case 'network': return 'Обработчику на Mac не удалось получить HTTP-ответ провайдера модели.';
    case 'openrouter_budget':
      if(failure.status===402)return 'Недельный лимит OpenRouter исчерпан.';
      if(failure.status===401)return 'OpenRouter отклонил API-ключ.';
      if(failure.status===400)return 'Настройте недельный лимит ключа OpenRouter до $10.';
      return 'Не удалось проверить недельный лимит OpenRouter. Повторите позже.';
    case 'invalid_response': return 'Провайдер ответил, но приложение не смогло принять результат модели.';
    case 'storage': return 'Обработчику не удалось прочитать или сохранить промежуточный результат на сайте.';
    case 'timeout': return 'Истекло время ожидания ответа модели. Можно продолжить проверку.';
  }
  return timedOut===true?'Истекло время ожидания ответа модели. Можно продолжить проверку.':
    'Фоновая проверка прервана. Можно продолжить с сохранённого этапа.';
}

function safeDiagnostics(items) {
  if(!Array.isArray(items))return [];
  return items.slice(-100).filter(row=>object(row)&&stages.includes(row.stage)&&
    /^[a-z_]{1,48}$/.test(row.phase||'')).map(row=>{
    const item={stage:row.stage,phase:row.phase};
    for(const key of ['attempt','elapsedMs','httpStatus'])if(Number.isSafeInteger(row[key]))item[key]=row[key];
    if(typeof row.at==='string'&&Number.isFinite(Date.parse(row.at)))item.at=new Date(row.at).toISOString();
    if(/^[A-Z_]{1,50}$/.test(row.code||''))item.code=row.code;
    if(/^[A-Za-z0-9._:-]{1,200}$/.test(row.providerRequestId||''))item.providerRequestId=row.providerRequestId;
    return item;
  });
}

async function workerBody(req) {
  let body=req.body;
  if(body===undefined){
    const chunks=[];
    let size=0;
    for await(const chunk of req){
      size+=chunk.length;
      if(size>workerChunkBytes*2)throw fail('Слишком большой запрос.',413);
      chunks.push(chunk);
    }
    body=Buffer.concat(chunks);
  }
  try{
    if(Buffer.isBuffer(body)||typeof body==='string')body=JSON.parse(body.toString());
    if(!object(body)||Buffer.byteLength(JSON.stringify(body))>workerChunkBytes*2)throw Error();
    return body;
  }catch{throw fail('Некорректный запрос обработчика.',400);}
}

function send(res,data) {
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store'});
  return res.end(JSON.stringify(data));
}

export async function reviewWorkerApi(req,res,{token,master,storage,history,schedule}) {
  const authorization=req.headers.authorization;
  if(req.method!=='POST'||!authorization?.startsWith('Bearer ')||!validAdminToken(authorization.slice(7),token)){
    throw fail('Обработчик недоступен.',404);
  }
  const input=await workerBody(req);
  if(input.action==='ping')return send(res,{ready:true});
  if(!storage?.putMany||!storage?.list)throw fail('Хранилище фоновых задач недоступно.',503);
  const shared=createSharedConnection(master,storage);

  async function getJob(runId) {
    if(typeof runId!=='string'||!uuid.test(runId))throw fail('Неизвестный запуск.',404);
    const item=await storage.get(backgroundJobPath(runId));
    if(!item)return null;
    const job=await new Response(item.stream).json();
    const store=createCloudStore(job.workspace,master,storage);
    return {job,store,runId};
  }

  async function connectionFor({job,store},run) {
    const current=job.credential.shared?await shared.read():await store.credential();
    if(!current.key||current.revision!==job.credential.revision||
      !sameDestination(run.connection,current.connection)||run.model!==current.connection.model){
      throw fail('Подключение отключено или заменено. Проверьте настройки API.',401);
    }
    return current;
  }

  async function archive(runId, entry, store) {
    if(!history)return;
    const {d,r,v}=entry;
    await history.record(runId,'submitted',{
      document:{id:d.id,name:d.name,kind:d.kind,version:v},
      originalBase64:v.original&&r.documentTransfer?.recognition!=='openrouter'?(await store.originals.read(v)).toString('base64'):null,
      submittedAt:r.createdAt,
    });
    const {pdfAnnotation,...archivedRun}=r;
    if(r.status!=='running')await history.record(runId,'result',{documentId:d.id,versionId:v.id,run:archivedRun});
    await history.flush(runId);
  }

  async function clean({job,store,runId},entry) {
    if(job.credential.shared&&entry.r.permit)await shared.release(entry.r.permit);
    await archive(runId,entry,store);
    const chunks=await storage.list(checkpointPrefix(runId));
    await storage.putMany([backgroundJobPath(runId),...chunks].map(path=>({path,remove:true})));
  }

  function assertLease(r,lease) {
    if(!uuid.test(lease||'')||r.orchestration!=='background-v1'||r.status!=='running'||
      r.execution?.token!==lease||r.execution.expiresAt<=Date.now())throw fail(pendingError,409);
  }

  async function claim(supportsOpenRouterPricing,supportsOpenRouterPdf) {
    for(const path of await storage.list(backgroundJobPrefix)){
      const handle=await getJob(path.slice(backgroundJobPrefix.length,-5));
      if(!handle)continue;
      const {job,store,runId}=handle;
      const db=await store.recover();
      const exists=db.documents.some(doc=>doc.runs.some(run=>run.id===runId));
      if(!exists){
        await storage.del(backgroundJobPath(runId));
        continue;
      }
      const entry=locate(db,runId);
      if(entry.r.status!=='running'){
        if(schedule)schedule(clean(handle,entry).catch(()=>console.error('kruzhivo: worker archive deferred')));
        continue;
      }
      if(entry.r.orchestration!=='background-v1'||entry.r.execution?.token!==null)continue;
      if(entry.r.connection?.provider==='openrouter'&&!supportsOpenRouterPricing)continue;
      if(entry.r.documentTransfer?.recognition==='openrouter'&&!supportsOpenRouterPdf)continue;
      const lease=randomUUID();
      const expiresAt=Date.now()+workerLeaseMs;
      const acquired=await store.change(db=>{
        const {r}=locate(db,runId);
        if(r.orchestration!=='background-v1'||r.status!=='running'||r.execution?.token!==null)return false;
        r.execution={token:lease,expiresAt};
        return true;
      });
      if(!acquired)continue;
      try{
        const credential=await connectionFor(handle,entry.r);
        if(job.credential.shared&&entry.r.permit)await shared.touch(entry.r.permit,credential.revision,expiresAt);
      }catch(error){
        await store.change(db=>{
          const {r}=locate(db,runId);
          if(r.status==='running'&&r.execution?.token===lease){
            finishInterrupted(r,'failed',error.status===401?error.message:'Не удалось запустить фоновую проверку.');
          }
        });
        continue;
      }
      return {runId,lease};
    }
    return null;
  }

  if(input.action==='claim')return send(res,{job:await claim(input.openRouterPricePolicy===openRouterPricePolicy,input.openRouterPdfPolicy===openRouterPdfPolicy)});
  const handle=await getJob(input.runId);
  if(!handle){
    if(input.action==='finish')return send(res,{ok:true});
    throw fail('Задача не найдена.',404);
  }
  const {job,store,runId}=handle;
  const entry=locate(await store.read(),runId);

  if(input.action==='finish'){
    if(entry.r.execution?.token!==input.lease)throw fail(pendingError,409);
    if(entry.r.status==='running'){
      await store.change(db=>{
        const {r}=locate(db,runId);
        if(r.execution?.token!==input.lease)throw fail(pendingError,409);
        if(r.status!=='running')return;
        r.providerDiagnostics=safeDiagnostics(input.diagnostics);
        if(input.success===true&&!nextStage(r)){
          r.status='completed';
          r.finishedAt=new Date().toISOString();
        }else{
          finishInterrupted(r,'failed',failureMessage(input.failure,input.timedOut));
        }
      });
    }
    const terminal=locate(await store.read(),runId);
    if(schedule)schedule(clean(handle,terminal).catch(()=>console.error('kruzhivo: worker archive deferred')));
    else await clean(handle,terminal);
    return send(res,{ok:true});
  }

  assertLease(entry.r,input.lease);
  const credential=await connectionFor(handle,entry.r);
  const isOriginal=entry.r.documentTransfer?.recognition==='openrouter';
  if(input.action==='pdf-original'){
    if(!isOriginal||entry.v.original?.sha256!==entry.r.documentTransfer.sha256)throw fail('Исходный PDF недоступен для этой задачи.',404);
    const bytes=await store.originals.read(entry.v);
    async function* chunks(){for(let offset=0;offset<bytes.length;offset+=workerChunkBytes)yield bytes.subarray(offset,offset+workerChunkBytes);}
    res.writeHead(200,{'Content-Type':'application/pdf','Cache-Control':'private, no-store'});
    return await pipeline(Readable.from(chunks()),res);
  }
  if(input.action==='snapshot'){
    if(!Number.isSafeInteger(input.offset)||input.offset<0)throw fail('Некорректный диапазон.',400);
    const pdf=isOriginal&&{fileName:entry.v.original.fileName,size:entry.v.original.size,sha256:entry.v.original.sha256,pages:entry.v.original.pdfPages};
    const bytes=Buffer.from(JSON.stringify({run:entry.r,text:entry.v.text,key:credential.key,...(pdf&&{pdf})}));
    if(input.offset>=bytes.length)throw fail('Некорректный диапазон.',400);
    const next=Math.min(input.offset+workerChunkBytes,bytes.length);
    return send(res,{chunk:bytes.subarray(input.offset,next).toString('base64'),next:next<bytes.length?next:null});
  }
  if(input.action==='status')return send(res,{ok:true});

  let update=input.update;
  if(input.action==='fragment'||input.action==='checkpoint'){
    if(!uuid.test(input.checkpoint||''))
      throw fail('Некорректная часть промежуточного результата.',400);
    if(input.action==='fragment'){
      if(!Number.isInteger(input.index)||input.index<0||input.index>=maxChunks)
        throw fail('Некорректный номер части.',400);
      if(typeof input.chunk!=='string'||input.chunk.length>Math.ceil(workerChunkBytes/3)*4)throw fail('Слишком большая часть.',413);
      await storage.put(checkpointPath(runId,input.checkpoint,input.index),Buffer.from(input.chunk,'base64'),{allowOverwrite:true,ttlDays:1});
      return send(res,{ok:true});
    }
    if(!Number.isInteger(input.count)||input.count<1||input.count>maxChunks)throw fail('Не указано число частей.',400);
    const fragments=Array.from({length:input.count},(_,i)=>checkpointPath(runId,input.checkpoint,i));
    const pieces=[];
    for(const path of fragments){
      const item=await storage.get(path);
      if(!item)throw fail('Промежуточный результат получен не полностью.',409);
      pieces.push(Buffer.from(await new Response(item.stream).arrayBuffer()));
    }
    try{update=JSON.parse(Buffer.concat(pieces).toString('utf8'));}catch{throw fail('Некорректный промежуточный результат.',400);}
  }else if(input.action!=='patch'){
    throw fail('Неизвестное действие обработчика.',400);
  }

  if(!object(update)||!stages.includes(update.stage)||!['running','completed','skipped'].includes(update.status)||
    !object(update.patch)||Object.keys(update.patch).some(key=>!patchFields.has(key))||
    ('pdfAnnotation' in update.patch && (!isOriginal||update.stage!=='analyst'))){
    throw fail('Некорректное обновление этапа.',400);
  }
  const extend=entry.r.execution.expiresAt-Date.now()<workerProviderMs+60_000;
  const until=Date.now()+workerLeaseMs;
  if(extend&&job.credential.shared&&entry.r.permit)await shared.touch(entry.r.permit,credential.revision,until);
  await store.change(db=>{
    const {r}=locate(db,runId);
    assertLease(r,input.lease);
    Object.assign(r,update.patch);
    r.stages[update.stage]=update.status;
    r.stageTimes ||= {};
    r.stageTimes[update.stage] ||= {};
    const field=update.status==='running'?'startedAt':'finishedAt';
    r.stageTimes[update.stage][field]||=new Date().toISOString();
    if(extend)r.execution.expiresAt=until;
  });
  // Keep fragments until terminal cleanup so a lost HTTP acknowledgment can be retried.
  return send(res,{ok:true});
}
