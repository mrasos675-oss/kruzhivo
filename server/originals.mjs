import { documentFormat, decodeUpload, prepareDocument, originalPath } from './document-upload.mjs';
import { mkdir, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { fail } from './files.mjs';

export async function createOriginals(dataDir) {
  const dir = join(dataDir, 'originals');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const pending = new Map();
  return {
    async prepare(fileName, base64, options) {
      for (const [key, entry] of pending) if (Date.now() - entry.at > 30 * 60 * 1000) pending.delete(key);
      if (pending.size >= 20) throw fail('Слишком много подготовленных файлов. Повторите через 30 минут.', 429);
      const extension = documentFormat(fileName), bytes = decodeUpload(base64);
      const prepared = await prepareDocument(bytes, fileName, options);
      if (prepared.scanItems) return prepared;
      const uploadId = randomUUID();
      pending.set(uploadId, { bytes, ...prepared, fileName, extension, at: Date.now() });
      return { ...prepared, uploadId, fileName, size: bytes.length };
    },
    async prepared(uploadId) {
      const entry = pending.get(uploadId);
      if (!entry || Date.now() - entry.at > 1800000) throw fail('Подготовленный файл устарел. Загрузите его ещё раз.', 409);
      return entry;
    },
    async attach(uploadId, version) {
      if (!uploadId) return;
      const entry = pending.get(uploadId);
      if (!entry || Date.now() - entry.at > 30 * 60 * 1000) throw fail('Подготовленный файл устарел. Загрузите его ещё раз.', 409);
      if (entry.text !== version.text) throw fail('Текст документа отличается от подготовленного. Загрузите файл ещё раз или выберите вставку текста.', 400);
      pending.delete(uploadId);
      const fileId = randomUUID();
      await writeFile(join(dir, `${fileId}.${entry.extension}`), entry.bytes, { mode: 0o600, flag: 'wx' });
      version.original = { ...(entry.ocrCount && { ocrCount:entry.ocrCount }), ...(entry.emptyScans && { emptyScans:entry.emptyScans }), ...(entry.pdfPages && { pdfPages: entry.pdfPages }), fileId, extension: entry.extension, fileName: entry.fileName, size: entry.bytes.length, sha256: createHash('sha256').update(entry.bytes).digest('hex') };
      if(entry.originalOnly)version.original.originalOnly=true;
      version.fileName = entry.fileName;
    },
    async discard(version) { if (version.original) await rm(join(dir, originalPath(version.original)), { force: true }); },
    async read(version) {
      if (!version.original || !/^[0-9a-f-]{36}$/.test(version.original.fileId)) throw fail('Для этой версии оригинальный документ не сохранён. Можно скачать текст.', 404);
      const bytes = await readFile(join(dir, originalPath(version.original)));
      if (createHash('sha256').update(bytes).digest('hex') !== version.original.sha256) throw fail('Оригинал не прошёл проверку целостности.', 500);
      return bytes;
    },
  };
}
