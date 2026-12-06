import { setTimeout as sleep } from 'node:timers/promises';
import { createReviewWorker } from '../server/review-worker.mjs';

const worker=createReviewWorker({
  origin:process.env.KRUZHIVO_REVIEW_WORKER_URL,
  token:process.env.KRUZHIVO_REVIEW_WORKER_TOKEN,
});
const shutdown=new AbortController();
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>shutdown.abort());

if(process.argv.includes('--check')){
  await worker.ping();
  console.log('КружИИво: соединение фонового обработчика проверено.');
}else{
  console.log('КружИИво: фоновый обработчик запущен.');
  while(!shutdown.signal.aborted){
    try{
      if(await worker.tick(shutdown.signal))continue;
    }catch(error){
      console.error('КружИИво: не удалось прочитать или сохранить фоновую задачу.',error.status||'network');
    }
    await sleep(30_000,undefined,{signal:shutdown.signal}).catch(error=>{
      if(error.name!=='AbortError')throw error;
    });
  }
}
