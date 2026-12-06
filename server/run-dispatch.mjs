import { fail } from './files.mjs';

// Credentials are forwarded only to the deployment's own, configured HTTPS origin.
export function createRunDispatcher(req,{request=fetch,production=process.env.VERCEL_PROJECT_PRODUCTION_URL,deployment=process.env.VERCEL_URL}={}) {
 const host=req.headers.host;
 if(![production,deployment,'kruzhivo-github.vercel.app'].filter(Boolean).includes(host))return null;
 const origin='https://'+host,cookie=req.headers.cookie||'';
 return async (runId, dispatchId) => {
  const signal = AbortSignal.timeout(30000);
  let status = 0;
  for (let attempt = 0; attempt < 2; attempt++) {
   let response;
   try {
    response = await request(origin+'/api/runs/'+encodeURIComponent(runId)+'/advance',{
     method:'POST', redirect:'error',
     headers:{'Content-Type':'application/json','x-kruzhivo-client':'1',Origin:origin,Cookie:cookie},
     body:JSON.stringify({dispatchId}), signal,
    });
   } catch {}
   await response?.body?.cancel().catch(() => {});
   if (response?.ok) return;
   status = response?.status || 0;
   if (signal.aborted || (status && ![408,429,500,502,503,504].includes(status))) break;
  }
  throw Object.assign(fail('Не удалось передать проверку на следующий этап. Сохранённые результаты будут использованы при продолжении.',503),{dispatchStatus:status});
 };
}
