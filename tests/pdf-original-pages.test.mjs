import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareDocument } from '../server/document-upload.mjs';
import { validateAnalysis } from '../server/engine.mjs';
import { CATALOG } from '../server/catalog.mjs';
import { pdf } from './helpers/upload-fixtures.mjs';
import { originalSupport, pdfReading } from '../public/document-transfer.js';
import { providerRequest, normalizeConnection } from '../server/providers.mjs';

test('Text, scan and mixed PDF retain original physical page numbering',async()=>{
  for (const lines of [['One','Two'],['',''],['Heading','']]) {
    const {text,pdfPages} = await prepareDocument(pdf(lines),'pages.pdf');
    assert.deepEqual(pdfPages.map(page=>text.slice(page.start,page.end)),lines);
    assert.ok(pdfReading(pdfPages).length);
  }
});
test('Scan quotes point to an existing page and incomplete reading cannot complete a review',()=>{
  const pages = [{start:0,end:0},{start:2,end:2}];
  const finding = {page:2,point:'2',factorId:CATALOG.factors[0].id,quote:'В срок до трёх дней',explanation:'Требует сверки.'};
  const result={pagesRead:[1,2],findings:[finding],coverage:CATALOG.factors.map((factor,i)=>({factorId:factor.id,status:i?'limited':'finding',note:'Проверено'})),limitations:[]};
  const valid=validateAnalysis(result,'\n\n',[],pages);
  assert.equal(valid.findings[0].quote,finding.quote);
  assert.equal(valid.findings[0].page,2);
  assert.equal(valid.findings[0].quoteVerification,'visual_review');
  assert.throws(()=>validateAnalysis({...result,pagesRead:[1]},'',[],pages),/каждой страницы/);
  const wrongPage=validateAnalysis({...result,findings:[{...finding,page:3}]},'',[],pages);
  assert.equal(wrongPage.findings.length,0);
  assert.equal(wrongPage.coverage[0].status,'limited');
  const parsed=validateAnalysis(result,'Отрывок. '+finding.quote+'.',[],pages,{providerOcr:true});
  assert.equal(parsed.findings[0].quoteVerification,'visual_review');
  const invented=validateAnalysis(result,'Другой текст PDF.',[],pages,{providerOcr:true});
  assert.equal(invented.findings.length,0);
  assert.equal(invented.coverage[0].status,'limited');
});
test('Polza scan request includes exact PDF bytes with native parsing and an explicit file-capable model',()=>{
  const connected = normalizeConnection({provider:'polza',model:'deepseek/deepseek-v4.1-flash-1017'});
  const selected=normalizeConnection({provider:'polza',model:'google/gemini-2.5-flash-lite'});
  assert.equal(originalSupport(connected,'scan.pdf').supported,false);
  assert.throws(()=>providerRequest(connected,'test','system',{}, {original:{fileName:'scan.pdf',mediaType:'application/pdf',base64:'AA=='}}),/не подтверждена/);
  const bytes=pdf(['','']);
  const {body}=providerRequest(selected,'test','system',{}, {original:{fileName:'scan.pdf',mediaType:'application/pdf',base64:bytes.toString('base64')}});
  assert.deepEqual(body.plugins,[{id:'file-parser',pdf:{engine:'native'}}]);
  const part=body.messages[1].content.find(part=>part.type==='file');
  assert.deepEqual(Buffer.from(part.file.file_data.split(',')[1],'base64'),bytes);
});
