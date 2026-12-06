import { lookup as dnsLookup } from 'node:dns';
import { isIP } from 'node:net';
import { Agent, fetch as networkFetch } from 'undici';
import { guardedLookup } from './providers.mjs';

const hostname='polza.ai';
const chatUrl='https://polza.ai/api/v1/chat/completions';
const dnsUrl='https://dns.google/resolve?name=polza.ai&type=A&edns_client_subnet=0.0.0.0%2F0';

async function resolvePublicPolza() {
  const response=await fetch(dnsUrl,{redirect:'error',signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw Error('API_ADDRESS_UNAVAILABLE');
  const data=await response.json();
  if(data.Status!==0||!Array.isArray(data.Answer))throw Error('API_ADDRESS_UNAVAILABLE');
  return data.Answer
    .filter(row=>row.type===1&&row.name?.toLowerCase()===hostname+'.'&&isIP(row.data)===4)
    .map(row=>({address:row.data,family:4}));
}

function isSyntheticAddress({address,family}) {
  const first=Number(address?.split('.')[0]);
  return family===4&&isIP(address)===4&&first>=240&&first<255;
}

export function polzaWorkerLookup(host,options,callback,{lookup=dnsLookup,resolvePublic=resolvePublicPolza}={}) {
  // A local DNS proxy may return synthetic Class E addresses. Work around
  // those only for the fixed Polza endpoint, without connecting to them.
  guardedLookup(host,options,callback,(name,settings,done)=>{
    lookup(name,settings,(error,addresses)=>{
      if(error||name!==hostname||!addresses?.length||!addresses.every(isSyntheticAddress)){
        done(error,addresses);
        return;
      }
      Promise.resolve().then(resolvePublic).then(records=>done(null,records),done);
    });
  });
}

const polzaDispatcher=new Agent({connect:{lookup:polzaWorkerLookup}});

export function fetchWorkerProvider(url,options) {
  return networkFetch(url,url===chatUrl?{...options,dispatcher:polzaDispatcher}:options);
}
