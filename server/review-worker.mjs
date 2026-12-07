import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pipeline } from './engine.mjs';
import { nextStage } from './run-stages.mjs';
import { workerChunkBytes, workerProviderMs, openRouterPricePolicy, openRouterPdfPolicy } from './background-review.mjs';
import { fetchWorkerProvider } from './polza-worker-network.mjs';

export function createReviewWorker({origin,token,request=fetch,fetcher=fetchWorkerProvider,log=console.error}) {
  const url=new URL('/api/internal/review-worker',origin);
  if(url.protocol!=='https:'||url.username||url.password||typeof token!=='string'||token.length<43)
    throw Error('Укажите HTTPS-адрес сайта и ключ обработчика.');

  async function send(action,fields={},retry=true) {
    const body=JSON.stringify({action,...fields});
    const headers={'Content-Type':'application/json','x-kruzhivo-client':'1',Origin:url.origin,Authorization:'Bearer '+token};
    for(let attempt=0;;attempt++){
      try{
        const response=await request(url,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(90_000)});
        if(response.ok)return action==='pdf-original'?Buffer.from(await response.arrayBuffer()):await response.json();
        await response.body?.cancel();
        throw Object.assign(Error('Запрос обработчика завершился ошибкой.'),{status:response.status});
      }catch(error){
        if(!retry||attempt===2||(error.status&&![429,500,502,503,504].includes(error.status))){
          throw Object.assign(Error('Не удалось выполнить запрос к сайту.'),{workerApi:true,status:error.status});
        }
        await sleep(1000*(attempt+1));
      }
    }
  }

  async function readSnapshot(job) {
    const buffers=[];
    let offset=0;
    do{
      const data=await send('snapshot',{...job,offset});
      const chunk=Buffer.from(data.chunk,'base64');
      if(!chunk.length||chunk.length>workerChunkBytes||data.next!==null&&data.next!==offset+chunk.length)
        throw Error('Получена неполная задача.');
      buffers.push(chunk);
      offset=data.next;
    }while(offset!==null);
    return JSON.parse(Buffer.concat(buffers).toString('utf8'));
  }

  async function persist(job,stage,status,patch) {
    const update={stage,status,patch};
    const bytes=Buffer.from(JSON.stringify(update));
    if(bytes.length<=workerChunkBytes)return send('patch',{...job,update});
    const checkpoint=randomUUID();
    let count=0;
    for(let offset=0;offset<bytes.length;offset+=workerChunkBytes){
      const chunk=bytes.subarray(offset,offset+workerChunkBytes).toString('base64');
      await send('fragment',{...job,checkpoint,index:count++,chunk});
    }
    await send('checkpoint',{...job,checkpoint,count});
  }

  async function tick(stopping) {
    const {job}=await send('claim',{openRouterPricePolicy,openRouterPdfPolicy},false);
    if(!job)return false;
    const controller=new AbortController();
    const signal=stopping?AbortSignal.any([controller.signal,stopping]):controller.signal;
    let checking=false;
    const watcher=setInterval(async()=>{
      if(checking||signal.aborted)return;
      checking=true;
      try{await send('status',job,false);}
      catch(error){if([401,403,404,409].includes(error.status))controller.abort();}
      finally{checking=false;}
    },30_000);
    const diagnostics=[];
    let success=false,failure;
    try{
      const {run,text,key,pdf}=await readSnapshot(job);
      let original;
      if(pdf){
        const bytes=await send('pdf-original',job);
        if(bytes.length!==pdf.size||createHash('sha256').update(bytes).digest('hex')!==pdf.sha256)
          throw Object.assign(Error('Исходный PDF не прошёл проверку целостности.'),{workerApi:true});
        original={fileName:pdf.fileName,mediaType:'application/pdf',pages:pdf.pages,base64:bytes.toString('base64')};
      }
      while(nextStage(run)){
        signal.throwIfAborted();
        await pipeline(run,text,{
          signal,singleStage:true,wholeDocument:true,key,connection:run.connection,fetcher,providerTimeoutMs:workerProviderMs,original,
          onAttempt(stage,event){
            if(event.phase!=='text_fragment')diagnostics.push({stage,...event});
            if(diagnostics.length>100)diagnostics.shift();
          },
        },(stage,status,patch)=>persist(job,stage,status,patch));
      }
      success=true;
    }catch(error){
      const last=diagnostics.at(-1);
      const response=diagnostics.findLast(row=>row.phase==='headers_received');
      if(error.workerApi)failure={kind:'storage'};
      else if(last?.phase==='budget_check_failed')failure={kind:'openrouter_budget',status:last.httpStatus};
      else if(error.name==='TimeoutError'||last?.code==='TIMEOUT'||last?.phase?.endsWith('_timeout'))failure={kind:'timeout'};
      else if(last?.phase==='connection_failed')failure={kind:'network'};
      else if(last?.attempt===response?.attempt&&last?.stage===response?.stage&&response?.httpStatus>=400){
        failure={kind:'provider_http',status:response.httpStatus};
      }else if(last?.httpStatus>=200||last?.phase==='response_parse_failed')failure={kind:'invalid_response'};
      else failure={kind:'processing'};
      if(!signal.aborted)log('КружИИво: фоновая проверка прервана.',failure.kind,failure.status||'');
    }finally{
      clearInterval(watcher);
      await send('finish',{...job,success,failure,diagnostics});
    }
    return true;
  }
  return {ping:()=>send('ping',{},false),tick};
}
