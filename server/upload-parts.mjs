import { randomUUID, createHash } from 'node:crypto';
import { fail } from './files.mjs';
import { documentFormat, decodeUpload } from './document-upload.mjs';

// A part is transport framing, not a document size limit. All storage is supplied
// by the current workspace (GitHub in production); no alternate remote store.
export const PART_BYTES = 512 * 1024;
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
    async finish(id) {
      const m = await manifest(id), parts = [];
      for (let i=0;i<m.count;i++) {
        const bytes = await get(key(id) + i);
        if (!bytes) throw fail('Файл загружен не полностью. Выберите его ещё раз.',409);
        parts.push(bytes);
      }
      const bytes = Buffer.concat(parts);
      if (bytes.length !== m.size || createHash('sha256').update(bytes).digest('hex') !== m.sha256) throw fail('Загруженный файл не прошёл проверку целостности.',409);
      const prepared = await originals.prepare(m.fileName, bytes.toString('base64'));
      for (let i=0;i<m.count;i++) await del(key(id) + i);
      await del(key(id) + 'manifest');
      const {text, ...metadata} = prepared;
      return {...metadata, textLength:text.length};
    },
  };
}
