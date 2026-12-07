import { randomUUID } from 'node:crypto';
import { sealKey, openKey } from './cloud-security.mjs';
import { emptyConnection, normalizeConnection, openRouterDeepSeek, verifyOpenRouterBudget } from './providers.mjs';
import { fail } from './files.mjs';

const path = 'system/shared-connection-v1.json';
const aad = 'kruzhivo-shared-connection-v1';
const readOptions = { access:'private', useCache:false };
// No TTL: the shared connection lasts until its owner disconnects it.
const writeOptions = { access:'private', addRandomSuffix:false, contentType:'application/json', cacheControlMaxAge:0 };
const conflict = e => ['BlobPreconditionFailedError','BlobAlreadyExistsError'].includes(e.name);
const presets = ['polza', 'openrouter'];

function activeReview(state, time = Date.now()) {
  return state.usage?.some(x=>!x.finished && time<Math.max(x.workerUntil||0,(x.heartbeatAt||x.at)+300000));
}

export function createSharedConnection(master, storage) {
  async function load({conditional=false}={}) {
    const result=await storage.get(path,readOptions);
    if (!result || result.statusCode===404) return { state:{usage:[]}, etag:null };
    if (result.statusCode!==200) throw fail('Общее подключение временно недоступно.',503);
    if(!conditional)return {state:await new Response(result.stream).json()};
    // Re-read after head so CAS never uses an ETag newer than its read snapshot.
    await result.stream.cancel();
    const metadata=await storage.head(path),fresh=await storage.get(path,readOptions);
    if (!fresh || fresh.statusCode!==200) throw fail('Общее подключение временно недоступно.',503);
    return { state:JSON.parse(await new Response(fresh.stream).text()), etag:metadata.etag };
  }
  function vault(state) {
    return state.ciphertext ? JSON.parse(openKey(state.ciphertext,aad,master))
      : { key:'', connection:emptyConnection(), revision:null };
  }
  function savedProfiles(value) {
    const profiles = { ...value.profiles };
    if (value.key && presets.includes(value.connection.provider)) {
      profiles[value.connection.provider] = { key:value.key, connection:value.connection };
    }
    return profiles;
  }
  function credential(state) {
    const value = vault(state);
    const profiles = savedProfiles(value);
    return { key:value.key, connection:normalizeConnection(value.connection,{allowEmptyModel:!value.key}),
      revision:value.revision, savedProviders:presets.filter(provider=>!!profiles[provider]?.key) };
  }
  function save(state, key, connection, profiles) {
    delete profiles[connection.provider];
    state.ciphertext = sealKey(JSON.stringify({key,connection,revision:randomUUID(),profiles}),aad,master);
  }
  async function mutate(fn) {
    for(let i=0;i<5;i++) {
      const {state,etag}=await load({conditional:true}),result=await fn(state);
      try { await storage.put(path,JSON.stringify(state),{...writeOptions,allowOverwrite:!!etag,...(etag?{ifMatch:etag}:{})}); return result; }
      catch(e) { if(!conflict(e))throw e; }
    }
    throw fail('Общее подключение изменяется. Повторите действие.',409);
  }
  return {
    async read() { return credential((await load()).state); },
    async set(key,connection,fetcher) {
      const normalized=normalizeConnection(connection,{allowEmptyModel:!key});
      if (key && normalized.provider === 'openrouter') {
        if (normalized.model !== openRouterDeepSeek) throw fail('Выберите DeepSeek V4.1 Flash для OpenRouter.',400);
        await verifyOpenRouterBudget(key,{fetcher});
      }
      return mutate(state=>{
        if (activeReview(state)) throw fail('Дождитесь завершения активной проверки перед сменой подключения.',409);
        save(state,key,normalized,key?savedProfiles(vault(state)):{});
      });
    },
    async selectProvider(provider,newKey,fetcher) {
      if (!presets.includes(provider)) throw fail('Выберите Polza или OpenRouter.',400);
      return mutate(async state=>{
        if (activeReview(state)) throw fail('Дождитесь завершения активной проверки перед сменой подключения.',409);
        const profiles = savedProfiles(vault(state));
        const saved = profiles[provider];
        const key = newKey || saved?.key;
        if (!key) throw fail('Введите ключ выбранного провайдера.',400);
        const connection = normalizeConnection(provider === 'polza' && saved ? saved.connection :
          {provider,model:provider === 'polza'?'deepseek/deepseek-v4.1-flash-1017':openRouterDeepSeek});
        if (provider === 'openrouter') await verifyOpenRouterBudget(key,{fetcher});
        save(state,key,connection,profiles);
        return connection;
      });
    },
    async valid(revision) { const c=await this.read();return !!c.key && c.revision===revision; },
    async reserve(revision) {
      return mutate(state=>{
        const c=credential(state),time=Date.now();
        if(!c.key||c.revision!==revision)throw fail('Общее подключение изменено. Обновите страницу.',409);
        state.usage=(state.usage||[]).filter(x=>time-x.at<3600000);
        if(activeReview(state,time))throw fail('Общий API сейчас выполняет проверку. Дождитесь её завершения.',429);
        if(state.usage.length>=8)throw fail('Лимит общей демки — 8 запусков API в час. Повторите позже.',429);
        const token=randomUUID();state.usage.push({token,at:time,finished:false});return token;
      });
    },
    async touch(token,revision,workerUntil) {
      return mutate(state=>{const c=credential(state),lease=state.usage?.find(x=>x.token===token);if(!c.key||c.revision!==revision||!lease||lease.finished)throw fail('Подключение или разрешение на запуск изменено.',409);lease.heartbeatAt=Date.now();if(workerUntil)lease.workerUntil=workerUntil;});
    },
    async release(token) { if(token)await mutate(state=>{const lease=state.usage?.find(x=>x.token===token);if(lease)lease.finished=true;}); },
  };
}
