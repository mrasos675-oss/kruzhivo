import { randomUUID, createHash } from 'node:crypto';
import { fail } from './files.mjs';
import { documentFormat, decodeUpload } from './document-upload.mjs';

// A part is transport framing, not a document size limit. All storage is supplied
// by the current workspace (GitHub in production); no alternate remote store.
export const PART_BYTES = 512 * 1024;
export async function collectUploadParts(get, prefix, manifest) {
  const parts = [];
  for (let offset = 0; offset < manifest.count; offset += 4) {
    const count = Math.min(4, manifest.count - offset);
    const group = await Promise.all(Array.from({length:count}, (_, index) => get(prefix + (offset + index))));
    if (group.some(bytes => !bytes)) throw fail('Файл загружен не полностью. Выберите его ещё раз.',409);
    parts.push(...group);
  }
  const bytes = Buffer.concat(parts);
  if (bytes.length !== manifest.size || createHash('sha256').update(bytes).digest('hex') !== manifest.sha256)
    throw fail('Загруженный файл не прошёл проверку целостности.',409);
  return bytes;
}
export function createUploadParts({put, get, del}, originals) {
  const key = id => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw fail('Некорректная загрузка.', 400);
    return 'upload-parts/' + id + '/';
  };
  async function manifest(id) {
    const bytes = await get(key(id) + 'manifest');
    if (!bytes) throw fail('Загрузка устарела. Выберите файл ещё раз.', 409);
    const m = JSON.parse(bytes.toString());
    if (Date.now() - m.at > 86400000) throw fail('Загрузка устарела. Выберите файл ещё раз.', 409);
    return m;
  }
  return {
    async start({fileName, size, sha256}) {
      documentFormat(fileName);
      if (!Number.isSafeInteger(size) || size <= 0 || !/^[a-f0-9]{64}$/.test(sha256)) throw fail('Некорректный файл.',400);
      const id = randomUUID(), count = Math.ceil(size / PART_BYTES);
      await put(key(id) + 'manifest', Buffer.from(JSON.stringify({fileName, size, sha256, count, at:Date.now()})));
      return {id, partBytes:PART_BYTES};
    },
    async part(id, index, base64) {
      const m = await manifest(id), bytes = decodeUpload(base64);
      if (!Number.isSafeInteger(index) || index < 0 || index >= m.count || bytes.length !== Math.min(PART_BYTES, m.size - index * PART_BYTES)) throw fail('Некорректная часть файла.',400);
      await put(key(id) + index, bytes); return {ok:true};
    },
    async finish(id, options) {
      const m = await manifest(id);
      const bytes = await collectUploadParts(get, key(id), m);
      if(options?.originalOnly && !options.originalOnly(m.fileName))throw fail('Подключение для исходного PDF изменилось. Загрузите файл ещё раз.',409);
      const preparation = {...options,originalOnly:Boolean(options?.originalOnly)};
      const keepParts = m.count > 1 && originals.prepareParts;
      const prepared = keepParts
        ? await originals.prepareParts(id, m, bytes, preparation)
        : await originals.prepare(m.fileName, bytes.toString('base64'), preparation);
      if (prepared.scanItems) return prepared;
      if (!keepParts) {
        for (let i=0;i<m.count;i++) await del(key(id) + i);
        await del(key(id) + 'manifest');
      }
      const {text, ...metadata} = prepared;
      return {...metadata, textLength:text.length};
    },
  };
}
