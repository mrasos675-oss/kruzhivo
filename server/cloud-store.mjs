import { createUploadParts, collectUploadParts } from './upload-parts.mjs';
import { documentFormat, documentTypes, decodeUpload, prepareDocument, originalPath } from './document-upload.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { seed } from './store.mjs';
import { fail } from './files.mjs';
import { backgroundJobPath, isExpiredRun } from './background-review.mjs';
import { sealKey, openKey } from './cloud-security.mjs';
import { legacyConnection, emptyConnection, normalizeConnection } from './providers.mjs';

const readOptions = { access: 'private', useCache: false };
const CONNECTION_ENVELOPE = 'kruzhivo-connection-v2:';
const writeOptions = { access: 'private', addRandomSuffix: false, contentType: 'application/json', cacheControlMaxAge: 0 };
export function createCloudStore(workspace, master, storage, { initialDb = seed, reuseReads = false } = {}) {
  if (!storage) throw fail('Хранилище GitHub не настроено.',503);
  const prefix = `workspaces/${workspace}/`, path = prefix + 'state.json';
  let queue = Promise.resolve(), snapshot;
  async function loadState() {
    const result = await storage.get(path, readOptions);
    if (!result || result.statusCode === 404) return null;
    if (result.statusCode !== 200) throw fail('Рабочее пространство недоступно. Обновите страницу.',503);
    const state = await new Response(result.stream).json();
    if (state.db?.schemaVersion !== 1) throw fail('Несовместимое хранилище.',503);
    return state;
  }
  async function readState(fresh=false) {
    if(!reuseReads||fresh)return loadState();
    snapshot ||= loadState().catch(error=>{snapshot=undefined;throw error;});return snapshot;
  }
  async function requireState(fresh=false) {
    const state=await readState(fresh);
    if(!state)throw fail('Рабочее пространство недоступно. Обновите страницу.',503);
    return state;
  }
  function mutate(fn, extraChanges) {
    const operation = queue.then(async () => {
      // Retry only the pure mutation against the latest snapshot, with an atomic ETag guard.
      for (let attempt = 0; attempt < 5; attempt++) {
        // Conditional writes still use the storage ETag read before the snapshot.
        const {etag}=await storage.head(path),state=await requireState(true),result=fn(state);
        const serialized = JSON.stringify(state);
        const write={path,bytes:serialized,options:{...writeOptions,allowOverwrite:true,ifMatch:etag}};
        const extras=extraChanges?.(result)||[];
        try {
          if(extras.length)await storage.putMany([write,...extras]);
          else await storage.put(path,serialized,write.options);
          snapshot=undefined;
          return result;
        }
        catch (e) { if (e.name !== 'BlobPreconditionFailedError') throw e; }
      }
      throw fail('Данные изменяются в другой вкладке. Повторите действие.', 409);
    });
    queue = operation.catch(() => {}); return operation;
  }
  async function getUploadPart(key) {
    const item = await storage.get(prefix + key, readOptions);
    return item?.statusCode === 200 ? Buffer.from(await new Response(item.stream).arrayBuffer()) : null;
  }
  const result = {
    async readExisting() {
      const state=await readState();
      return state?structuredClone(state.db):null;
    },
    async ensure() {
      const existing=await readState();
      if(existing)return existing.db;
      try{return await this.initialize();}
      catch(error){const raced=await readState();if(!raced)throw error;return raced.db;}
    },
    async initialize() {
      const db=initialDb();
      await storage.put(path,JSON.stringify({db,credential:null}),{...writeOptions,allowOverwrite:false});
      snapshot=undefined;return db;
    },
    async read() { return (await requireState()).db; },
    change(fn, backgroundCredential) { return mutate(s => {
      const result = fn(s.db);
      if (s.db.documents.length > 40 || s.db.examples.length > 100 || s.db.documents.some(d => d.runs.length > 40 || d.versions.length > 40)) throw fail('Достигнут лимит учебного рабочего пространства.', 413);
      const runs = s.db.documents.flatMap(d => d.runs);
      if (runs.filter(r => r.status === 'running').length > 1) throw fail('Дождитесь завершения текущей проверки или остановите её.', 429);
      if (runs.filter(r => r.mode === 'api' && Date.now() - Date.parse(r.createdAt) < 3600000).length > 8) throw fail('Лимит демки — 8 запусков API в час. Повторите позже.', 429);
      return result;
    }, backgroundCredential && (run => run.orchestration==='background-v1' ? [{
      path:backgroundJobPath(run.id),bytes:JSON.stringify({workspace,credential:backgroundCredential,queuedAt:run.createdAt}),
    }] : [])); },
    async credential() {
      const state=await requireState(),c=state.credential;
      if (!c) { const connection = normalizeConnection(state.connection || emptyConnection(), { allowEmptyModel: true }); return { key: '', model: connection.model, connection, expiresAt: null, revision: null }; }
      // Legacy expiry timestamps are ignored too: existing keys need no re-entry.
      const plaintext = openKey(c.ciphertext, workspace, master);
      // Detect the format inside the authenticated ciphertext; outer metadata is not authority.
      const payload = plaintext.startsWith(CONNECTION_ENVELOPE) ? JSON.parse(plaintext.slice(CONNECTION_ENVELOPE.length)) : { key: plaintext, connection: legacyConnection(c.model) };
      const connection = normalizeConnection(payload.connection);
      return { key: payload.key, model: connection.model, connection, expiresAt: null, revision: c.revision };
    },
    setCredential(key, model, settings) {
      const connection = normalizeConnection(settings || legacyConnection(model), { allowEmptyModel: !key });
      return mutate(s => { s.connection = connection; s.credential = key ? { format: 2, ciphertext: sealKey(CONNECTION_ENVELOPE + JSON.stringify({ key, connection }), workspace, master), revision: randomUUID() } : null; });
    },
    async validCredential(revision) { const c=(await requireState()).credential; return !!revision && c?.revision === revision; },
    async recover(snapshot) {
      const db=snapshot||await this.read();
      if(!db.documents.some(d=>d.runs.some(r=>isExpiredRun(r))))return db;
      return this.change(db => { for (const d of db.documents) for (const r of d.runs) if (isExpiredRun(r)) {
        r.status = 'failed'; r.error = 'Проверка прервана или превысила время выполнения. Можно продолжить с прерванного этапа.'; r.finishedAt = new Date().toISOString();
        for (const stage of Object.keys(r.stages)) { if (r.stages[stage] === 'running') r.stages[stage] = 'failed'; else if (r.stages[stage] === 'queued') r.stages[stage] = 'not_started'; }
      } return db; });
    },
    originals: {
      async prepare(fileName, base64, options) {
        const extension = documentFormat(fileName), bytes = decodeUpload(base64);
        const prepared = await prepareDocument(bytes, fileName, options);
        if (prepared.scanItems) return prepared;
        const uploadId = randomUUID();
        await storage.put(prefix + `pending/${uploadId}.json`, JSON.stringify({ fileName, extension, base64, ...prepared, at: Date.now() }), { ...writeOptions, ttlDays: 1, allowOverwrite: false });
        return { ...prepared, fileName, uploadId, size: bytes.length };
      },
      async prepareParts(uploadId, manifest, bytes, options) {
        const {fileName, size, count, sha256} = manifest;
        const prepared = await prepareDocument(bytes, fileName, options);
        if (prepared.scanItems) return prepared;
        const entry = {fileName, extension:documentFormat(fileName), ...prepared, size, count, sha256, at:Date.now()};
        await storage.put(prefix + `pending/${uploadId}.json`, JSON.stringify(entry), { ...writeOptions, ttlDays:1, allowOverwrite:true });
        return {...prepared, fileName, uploadId, size};
      },
      async prepared(uploadId) {
        if (!/^[a-f0-9-]{36}$/.test(uploadId)) throw fail('Некорректный файл.', 400);
        const result = await storage.get(prefix + `pending/${uploadId}.json`, readOptions);
        if (!result || result.statusCode !== 200) throw fail('Подготовленный файл устарел. Загрузите его ещё раз.', 409);
        const entry = await new Response(result.stream).json();
        if (Date.now() - entry.at > 1800000) throw fail('Подготовленный файл устарел. Загрузите его ещё раз.', 409);
        return entry;
      },
      async attach(uploadId, version) {
        if (!uploadId) return;
        const entry = await this.prepared(uploadId);
        if (entry.text !== version.text) throw fail('Текст отличается от документа. Загрузите файл ещё раз.', 400);
        const incoming = 'upload-parts/' + uploadId + '/';
        const bytes = entry.count ? await collectUploadParts(getUploadPart, incoming, entry) : Buffer.from(entry.base64, 'base64');
        const fileId = randomUUID(), extension = entry.extension || 'docx';
        const path = prefix + `originals/${fileId}.${extension}`;
        const options = { ...writeOptions, contentType:documentTypes[extension], allowOverwrite:false };
        const cleanup = [prefix + `pending/${uploadId}.json`];
        if (entry.count) {
          cleanup.push(prefix + incoming + 'manifest');
          for (let i=0;i<entry.count;i++) cleanup.push(prefix + incoming + i);
        }
        if (storage.putMany) {
          await storage.putMany([{path,bytes,options}, ...cleanup.map(path => ({path,remove:true}))]);
        } else {
          await storage.put(path,bytes,options);
          for (const key of cleanup) await storage.del(key);
        }
        version.original = { ...(entry.ocrCount && { ocrCount:entry.ocrCount }), ...(entry.emptyScans && { emptyScans:entry.emptyScans }), ...(entry.pdfPages && { pdfPages: entry.pdfPages }), fileId, extension: entry.extension || 'docx', fileName: entry.fileName, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }; version.fileName = entry.fileName;
      },
      async discard(version) { if (version.original) await storage.del(prefix + 'originals/' + originalPath(version.original)); },
      async read(version) {
        if (!version.original || !/^[a-f0-9-]{36}$/.test(version.original.fileId)) throw fail('Для этой версии оригинальный документ не сохранён.', 404);
        const result = await storage.get(prefix + 'originals/' + originalPath(version.original), readOptions);
        if (!result || result.statusCode !== 200) throw fail('Оригинал недоступен.', 404);
        const bytes = Buffer.from(await new Response(result.stream).arrayBuffer());
        if (createHash('sha256').update(bytes).digest('hex') !== version.original.sha256) throw fail('Оригинал не прошёл проверку целостности.', 500);
        return bytes;
      },
    },
  };
  result.originals.parts = createUploadParts({
    put: (key, bytes) => storage.put(prefix + key, bytes, {...writeOptions, ttlDays:1, allowOverwrite:true}),
    get: getUploadPart,
    del: key => storage.del(prefix + key),
  }, result.originals);
  return result;
}
