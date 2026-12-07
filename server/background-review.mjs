export const backgroundJobPrefix='background-reviews/jobs/';
export const workerChunkBytes=512*1024;
export const workerLeaseMs=12*60*1000;
export const workerProviderMs=10*60*1000;
export const openRouterPricePolicy='openrouter-price-v1';
export const openRouterPdfPolicy='openrouter-pdf-v1';

export function backgroundJobPath(runId) {
  return backgroundJobPrefix+runId+'.json';
}

export function isExpiredRun(run, now=Date.now()) {
  if(run.status!=='running')return false;
  if(run.orchestration==='background-v1'&&run.execution?.token===null)return false;
  return now>(run.execution?.expiresAt||Date.parse(run.createdAt)+300000);
}
