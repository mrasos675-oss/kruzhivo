import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { zipFiles } from '../server/files.mjs';
import { prepareDocument } from '../server/document-upload.mjs';
import { createGithubStorage } from '../server/github-store.mjs';
import { createCloudStore } from '../server/cloud-store.mjs';
import { fakeGithub } from './helpers/github.mjs';
import { pdf } from './helpers/upload-fixtures.mjs';
import { confirmedRaisedDigit, dottedSuperscriptBoxes, matchesSubparagraphLetter, raisedDigitBox, raisedReferenceBox, reconcilePdfOcrLine } from '../public/scan-reader.js';
import { flatReferenceDigitOffsets, pdfReferencePages, quotedSubparagraphDigits, raisedLetterMarkerOffsets, raisedNumberMarkerOffsets, verticalReferenceDigitOffsets } from '../public/document-transfer.js';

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

test('Short mixed-script tokens are repaired only inside Russian text',()=>{
  const text='Сведения размещают Ha официальном сайте';
  const corrected=text.replace('Ha','на');
  assert.equal(reconcilePdfOcrLine(text,corrected,corrected),corrected);
  const short='Сведения включены B общую таблицу';
  const capitalized=short.replace('B','В');
  assert.equal(reconcilePdfOcrLine(short,capitalized,capitalized),short.replace('B','в'));
  const quoted='Сведения размещают «Ha» официальном сайте';
  assert.equal(reconcilePdfOcrLine(quoted,quoted.replace('Ha','на'),quoted.replace('Ha','на')),quoted);
  const units='Значение p = 7 приводится в приложении';
  assert.equal(reconcilePdfOcrLine(units,units.replace('p','р'),units.replace('p','р')),units);
});

test('Only elevated adjacent glyphs with agreement are restored as superscript digits',()=>{
  const number={text:'0',bbox:{x0:1053,y0:230,x1:1071,y1:259}};
  const marker={text:'?',bbox:{x0:1073,y0:227,x1:1084,y1:245}};
  assert.deepEqual(raisedDigitBox(number,marker),marker.bbox);
  assert.equal(raisedDigitBox(number,{...marker,bbox:{...marker.bbox,y0:230,y1:259}}),null);
  assert.equal(raisedDigitBox(number,{...marker,bbox:{...marker.bbox,x0:1093,x1:1104}}),null);
  assert.equal(raisedDigitBox(number,{...marker,text:'б'}),null);
  const mergedDigit={text:'3',bbox:{x0:1052,y0:993,x1:1081,y1:1024}};
  const partialIndex={text:'!',bbox:{x0:1087,y0:993,x1:1102,y1:1011}};
  assert.equal(raisedDigitBox(mergedDigit,partialIndex),null);
  const reading=(text,confidence=96)=>({text,confidence});
  assert.equal(confirmedRaisedDigit([reading('2'),reading('2'),reading('?')]),'²');
  assert.equal(confirmedRaisedDigit([reading('2'),reading('2'),reading('3')]),'');
  assert.equal(confirmedRaisedDigit([reading('2'),reading('2',40)]),'');
  const line='статьи 110? и пункта 5!, сумма 120°';
  assert.deepEqual(raisedNumberMarkerOffsets(line),[line.indexOf('?'),line.indexOf('!')]);
  assert.deepEqual(raisedNumberMarkerOffsets('5°. Порядок выдачи'),[1]);
  assert.deepEqual(raisedNumberMarkerOffsets('статьи 110²'),[]);
});

test('A dotted superscript requires two raised digits and a low dot',()=>{
  const base={x0:1052,x1:1071,y0:995,y1:1024};
  const first={x0:1074,x1:1085,y0:994,y1:1012};
  const dot={x0:1091,x1:1094,y0:1009,y1:1012};
  const last={x0:1097,x1:1108,y0:994,y1:1012};
  assert.deepEqual(dottedSuperscriptBoxes([base,first,dot,last],31),[first,last]);
  assert.equal(dottedSuperscriptBoxes([base,first,last],31),null);
  assert.equal(dottedSuperscriptBoxes([base,first,{...dot,y0:998,y1:1001},last],31),null);
  assert.equal(dottedSuperscriptBoxes([base,first,dot,{...last,y0:1007,y1:1024}],31),null);
});

test('A subparagraph digit is corrected only when its shape has evidence for a letter',()=>{
  const shape=(pixels,height=30)=>({pixels:Uint8Array.from(pixels),height,ratio:0.6});
  const letter=shape([0,1,1,1,1,0,1,0]), digit=shape([1,0,1,1,1,0,1,0]);
  assert.equal(matchesSubparagraphLetter(letter,[letter],[digit]),true);
  assert.equal(matchesSubparagraphLetter(digit,[letter],[digit]),false);
  assert.equal(matchesSubparagraphLetter(letter,[letter],[]),false);
  assert.equal(matchesSubparagraphLetter(letter,[shape(letter.pixels,12)],[digit]),false);
  assert.equal(matchesSubparagraphLetter(letter,[letter],[letter]),false);
  const line='Подпункта «6», приложения «6» и подпункт «б».';
  assert.deepEqual(quotedSubparagraphDigits(line),[{at:line.indexOf('6'),digit:'6'}]);
});

test('Suspicious raised digits are recognized after inflections of article and part',()=>{
  const text='частью 5! статьи 14, статьей 15? и статьёй 19°';
  assert.deepEqual(raisedNumberMarkerOffsets(text),[text.indexOf('!'),text.indexOf('?'),text.indexOf('°')]);
  assert.deepEqual(raisedNumberMarkerOffsets('частью 5¹ статьи 14 и статьей 15²'),[]);
  assert.deepEqual(raisedNumberMarkerOffsets('Фракция А занимает 5! Всего 15?'),[]);
  const lines=['частью 5! статьи 14','статьей 15?','в части 5¹ статьи 14'];
  let offset=0;
  const pages=lines.map(line=>{
    const start=offset, end=start+line.length;
    offset=end+2;
    return {start,end,ocr:true};
  });
  assert.deepEqual(pdfReferencePages(lines.join('\n\n'),pages),[1,2]);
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

test('Flattened and letter-based superscripts require evidence in the glyph positions',()=>{
  const numeral={text:'3',bbox:{x0:10,y0:14,x1:26,y1:43}};
  const raised={text:'2',bbox:{x0:30,y0:11,x1:42,y1:29}};
  const letter={text:'д',bbox:{x0:10,y0:24,x1:31,y1:48}};
  const marker={text:'!',bbox:{x0:35,y0:12,x1:41,y1:31}};
  assert.deepEqual(raisedReferenceBox(numeral,raised,false),raised.bbox);
  assert.deepEqual(raisedReferenceBox(letter,marker,true),marker.bbox);
  assert.equal(raisedReferenceBox(numeral,{...raised,bbox:{...raised.bbox,y0:14,y1:43}},false),null);
  assert.equal(raisedReferenceBox(letter,marker,false),null);

  const flat='подпунктом «в» пункта 132 настоящих Правил';
  const quote='дополнить подпунктом «д!»';
  const label='"д\') соответствие требованиям';
  const part='части | статьи 21';
  assert.deepEqual(flatReferenceDigitOffsets(flat),[flat.indexOf('132')+2]);
  assert.deepEqual(flatReferenceDigitOffsets('регистрационный № 132 и сумма 32'),[]);
  assert.deepEqual(raisedNumberMarkerOffsets('«30!. Порядок выдачи'),[3]);
  const listed='дополнить пунктами 33! и 332 следующего содержания';
  assert.deepEqual(raisedNumberMarkerOffsets(listed),[listed.indexOf('!')]);
  assert.deepEqual(flatReferenceDigitOffsets(listed),[listed.indexOf('332')+2]);
  assert.deepEqual(raisedLetterMarkerOffsets(quote),[quote.indexOf('!')]);
  assert.deepEqual(raisedLetterMarkerOffsets(label),[label.indexOf("'")]);
  assert.deepEqual(raisedLetterMarkerOffsets('значение «да!»'),[]);
  assert.deepEqual(verticalReferenceDigitOffsets(part),[part.indexOf('|')]);
  assert.deepEqual(verticalReferenceDigitOffsets('A|B или части | раздела'),[]);

  let start=0;
  const samples=[flat,quote,label,part,'части 1 статьи 21','пункта 13² настоящих Правил'];
  const pages=samples.map(sample=>{
    const page={start,end:start+sample.length,ocr:true};
    start=page.end+2;
    return page;
  });
  assert.deepEqual(pdfReferencePages(samples.join('\n\n'),pages),[1,2,3,4]);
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
