import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { zipFiles } from '../server/files.mjs';
import { prepareDocument } from '../server/document-upload.mjs';
import { createGithubStorage } from '../server/github-store.mjs';
import { createCloudStore } from '../server/cloud-store.mjs';
import { fakeGithub } from './helpers/github.mjs';
import { pdf } from './helpers/upload-fixtures.mjs';
import { reconcilePdfOcrLine } from '../public/scan-reader.js';
import { pdfReferencePages } from '../public/document-transfer.js';

const automatic = { automatic:true };

test('A repeated Russian OCR reading repairs script confusion but preserves legal references',()=>{
  const raw='4. Подпункт "6" пункта 7 изменений, которые BHOCATCSA';
  const confirmed=raw.replace('BHOCATCSA','вносятся');
  assert.equal(reconcilePdfOcrLine(raw,confirmed,confirmed),confirmed);
  assert.equal(reconcilePdfOcrLine(raw,confirmed,confirmed.replace('вносятся','вносятсяжды')),raw);
  assert.equal(reconcilePdfOcrLine(raw,confirmed,confirmed.replace('"6"','"б"')),raw);
  assert.equal(reconcilePdfOcrLine(raw,confirmed.replace('пункта 7','пункта 8'),confirmed.replace('пункта 7','пункта 8')),raw);
  const title='Первые изменения регламента «BHOCATCSA» вступают в силу';
  const recheckedTitle=title.replace('BHOCATCSA','вносятся');
  assert.equal(reconcilePdfOcrLine(title,recheckedTitle,recheckedTitle),title);
});

test('Suspicious references link to physical scanned pages only',()=>{
  const textPages=['статьи 110?','В соответствии со статьёй 110²','Подпункт «6» пункта 7','5°. В случае непредставления'];
  let start=0;
  const pages=textPages.map((text,index)=>{
    const end=start+text.length, page={start,end,ocr:index>0};
    start=end+2;
    return page;
  });
  assert.deepEqual(pdfReferencePages(textPages.join('\n\n'),pages),[3,4]);
  assert.deepEqual(pdfReferencePages('Текст через Polza',undefined),[]);
});
function mixedDocx(padding) {
  return zipFiles({
    'word/document.xml': '<w:document xmlns:w="urn:word" xmlns:a="urn:draw" xmlns:r="urn:rels"><w:body><w:p><w:t>Начало</w:t></w:p><w:p><a:blip r:embed="b"/></w:p><w:p><w:t>Середина</w:t></w:p><w:p><a:blip r:embed="a"/></w:p><w:p><w:t>Конец</w:t></w:p></w:body></w:document>',
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="a" Type="urn:test/image" Target="media/1.png"/><Relationship Id="b" Type="urn:test/image" Target="media/2.png"/></Relationships>',
    'word/media/1.png': Buffer.from([1]), 'word/media/2.png': Buffer.from([2]), padding,
  });
}
for (const size of [0, 550000]) test('GitHub retains original until OCR completes across requests, padding ' + size, async () => {
  const mock = fakeGithub(), master = 'test-secret'.repeat(6);
  const originals = () => createCloudStore('ocr-review', master, createGithubStorage({
    token:'test', master, request:mock.request, writeIntervalMs:0,
  })).originals;
  const bytes = mixedDocx(randomBytes(size));
  const {id, partBytes} = await originals().parts.start({fileName:'pages.docx',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
  for (let i=0, offset=0; offset<bytes.length; i++,offset+=partBytes) {
    await originals().parts.part(id, i, bytes.subarray(offset,offset+partBytes).toString('base64'));
  }
  assert.deepEqual((await originals().parts.finish(id, automatic)).scanItems, ['word/media/2.png','word/media/1.png']);
  await assert.rejects(originals().parts.finish(id, {...automatic,readings:['один']}), /не полностью/);
  const ready = await originals().parts.finish(id,{...automatic,readings:['Первая','Вторая']});
  const {text} = await originals().prepared(ready.uploadId);
  assert.deepEqual(text.split(/\s+/), ['Начало','Первая','Середина','Вторая','Конец']);
  const version = {text}; await originals().attach(ready.uploadId,version);
  assert.deepEqual(await originals().read(version),bytes); assert.equal(version.original.ocrCount,2);
});
test('PDF OCR keeps native pages, blank pages and physical offsets',async () => {
  const bytes = pdf(['Native heading','','','End']);
  assert.deepEqual((await prepareDocument(bytes,'test.pdf',automatic)).scanItems,[2,3]);
  const {text,pdfPages,emptyScans} = await prepareDocument(bytes,'test.pdf',{...automatic,readings:['Текст со скана','']});
  assert.deepEqual(pdfPages.map(page=>text.slice(page.start,page.end)), ['Native heading','Текст со скана','','End']);
  assert.equal(pdfPages[2].ocr,true); assert.deepEqual(emptyScans,[3]);
  await assert.rejects(prepareDocument(pdf(['']),'empty.pdf',{...automatic,readings:['']}),/нет читаемого текста/);
});
