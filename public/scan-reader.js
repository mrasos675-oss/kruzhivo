import { raisedNumberMarkerOffsets } from './document-transfer.js';

const assets = '/scan-assets/';
const lookalikes = { A:'А', B:'В', C:'С', E:'Е', H:'Н', K:'К', M:'М', O:'О', P:'Р', T:'Т', X:'Х', Y:'У' };
const russian = /^[а-яё]+$/iu;
const tokens = line => [...line.matchAll(/[\p{L}\p{N}]+/gu)];
const scriptPrefix = word => Array.from(word.toUpperCase(),letter=>lookalikes[letter]||letter).join('').slice(0,3);

function suspectWords(line, words) {
  if(words.filter(word=>russian.test(word[0])).length<3)return [];
  const quoted=[...line.matchAll(/«[^»]*»|"[^"]*"|„[^“]*“/gu)];
  return words.flatMap(([word],index)=>{
    if(word.length<5||!/[A-Za-z]/u.test(word)||!/^[a-zа-яё]+$/iu.test(word)||
      (/^[a-z]+$/iu.test(word)&&word!==word.toUpperCase())||
      quoted.some(span=>words[index].index>span.index && words[index].index<span.index+span[0].length))return [];
    return russian.test(scriptPrefix(word))?[index]:[];
  });
}

function replaceRanges(text, edits) {
  for(const {start,end,replacement} of edits.sort((a,b)=>b.start-a.start)){
    text=text.slice(0,start)+replacement+text.slice(end);
  }
  return text;
}

function wordCorrections(line, first, second) {
  const base=tokens(line), a=tokens(first), b=tokens(second);
  const suspect=suspectWords(line,base);
  if(!suspect.length||base.length!==a.length||base.length!==b.length)return [];
  const changes=[];
  for(let i=0;i<base.length;i++){
    const word=base[i][0], next=a[i][0], agreement=b[i][0], start=base[i].index;
    if(word.toLowerCase()===next.toLowerCase()&&word.toLowerCase()===agreement.toLowerCase())continue;
    if(!suspect.includes(i)||next.toLowerCase()!==agreement.toLowerCase()||!russian.test(next)||
       Math.abs(next.length-word.length)>1||scriptPrefix(word)!==scriptPrefix(next))return [];
    changes.push({start,end:start+word.length,replacement:next});
  }
  return changes;
}

export function reconcilePdfOcrLine(line, first, second) {
  return replaceRanges(line,wordCorrections(line,first,second));
}

const superscriptDigits = '⁰¹²³⁴⁵⁶⁷⁸⁹';

export function raisedDigitBox(digit, mark) {
  if(!digit || !mark || !/^[0-9]$/.test(digit.text) || !/^[?!°]$/.test(mark.text))return null;
  const base=digit.bbox, raised=mark.bbox;
  if(!base||!raised)return null;
  const baseHeight=base.y1-base.y0, raisedHeight=raised.y1-raised.y0;
  // A true punctuation mark can have the same OCR text. Require a small adjacent
  // glyph whose bottom ends well above the number's baseline before re-reading it.
  if(baseHeight<=0 || raisedHeight<baseHeight*0.35 || raisedHeight>baseHeight*0.79 ||
    raised.x0<base.x1 || raised.x0-base.x1>baseHeight*0.35 ||
    raised.y0>base.y0-Math.max(1,baseHeight*0.05) || raised.y1>base.y1-baseHeight*0.29)return null;
  return raised;
}

export function confirmedRaisedDigit(readings) {
  const digits=readings.filter(({text,confidence})=>confidence>=65&&/^[0-9]$/.test(text));
  if(digits.length<2||digits.some(({text})=>text!==digits[0].text))return '';
  return superscriptDigits[Number(digits[0].text)];
}

async function readRaisedDigit(image, box, recognize, modes) {
  const readings=[];
  const width=box.x1-box.x0, height=box.y1-box.y0, border=28;
  if(width<1||height<1)return '';
  for(const [scale,smooth,mode,whitelist] of [
    [3,true,modes.SINGLE_CHAR,'0123456789'],
    [3,false,modes.SINGLE_WORD,'0123456789'],
    [2,true,modes.SINGLE_CHAR,''],
  ]){
    const crop=document.createElement('canvas');
    crop.width=width*scale+border*2;
    crop.height=height*scale+border*2;
    try{
      const ctx=crop.getContext('2d');
      ctx.fillStyle='white';
      ctx.fillRect(0,0,crop.width,crop.height);
      ctx.imageSmoothingEnabled=smooth;
      ctx.drawImage(image.canvas,box.x0,box.y0,width,height,border,border,width*scale,height*scale);
      const {data}=await recognize(crop,{tessedit_pageseg_mode:mode,tessedit_char_whitelist:whitelist});
      readings.push({text:data.text.trim(),confidence:data.confidence});
    }finally{crop.width=crop.height=0;}
  }
  return confirmedRaisedDigit(readings);
}

async function retryPdfLines(data, image, recognize, modes) {
  const lines=(data.blocks||[]).flatMap(block=>block.paragraphs.flatMap(paragraph=>paragraph.lines));
  let end=0, lineRetries=0, digitRetries=0;
  const edits=[];
  for(const {text,bbox,words} of lines){
    const line=text.trim();
    const at=line?data.text.indexOf(line,end):-1;
    if(at<0)continue;
    end=at+line.length;
    const lineEdits=[];
    if(digitRetries<12){
      const markers=new Set(raisedNumberMarkerOffsets(line));
      let offset=0;
      for(const word of markers.size ? words || [] : []){
        const position=line.indexOf(word.text,offset);
        if(position<0)continue;
        offset=position+word.text.length;
        if(!word.symbols || word.symbols.map(symbol=>symbol.text).join('')!==word.text)continue;
        for(const [index,symbol] of word.symbols.entries()){
          const marker=position+index;
          if(!markers.has(marker)||digitRetries>=12)continue;
          const box=raisedDigitBox(word.symbols[index-1],symbol);
          if(!box)continue;
          digitRetries++;
          const digit=await readRaisedDigit(image,box,recognize,modes);
          if(digit)lineEdits.push({start:marker,end:marker+1,replacement:digit});
        }
      }
    }
    if(lineRetries<4&&suspectWords(line,tokens(line)).length){
      lineRetries++;
      const left=Math.max(0,bbox.x0-9), top=Math.max(0,bbox.y0-7);
      const rectangle={left,top,width:Math.min(image.width,bbox.x1+9)-left,height:Math.min(image.height,bbox.y1+7)-top};
      const first=await recognize(image.blob,{rectangle,tessedit_pageseg_mode:modes.SINGLE_LINE,tessedit_char_whitelist:''});
      const second=await recognize(image.blob,{rectangle,tessedit_pageseg_mode:modes.RAW_LINE,tessedit_char_whitelist:''});
      lineEdits.push(...wordCorrections(line,first.data.text,second.data.text));
    }
    if(lineEdits.length)edits.push({start:at,end,replacement:replaceRanges(line,lineEdits)});
  }
  return replaceRanges(data.text,edits);
}

async function openPdf(bytes) {
  const { getDocument, GlobalWorkerOptions } = await import('/scan-assets/pdf.mjs');
  GlobalWorkerOptions.workerSrc = assets + 'pdf.worker.mjs';
  const task = getDocument({ data: bytes.slice(), wasmUrl: assets, isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise;
  return {
    async image(number) {
      const page = await pdf.getPage(number);
      const size = page.getViewport({ scale: 1 });
      const scale = Math.min(3, 3000 / Math.max(size.width, size.height));
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      try {
        await page.render({ canvas, viewport }).promise;
        const blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error('Не удалось прочитать страницу.')),'image/png'));
        return {blob,canvas,width:canvas.width,height:canvas.height};
      } catch(error) { canvas.width=canvas.height=0; throw error; }
      finally { page.cleanup(); }
    },
    close: () => task.destroy(),
  };
}

async function openDocx(bytes, items) {
  const { unzipSync } = await import('/scan-assets/zip.mjs');
  const required = new Set(items);
  const images = unzipSync(bytes, { filter: entry => required.has(entry.name) });
  return {
    image(path) {
      if (!images[path]?.length) throw Error('В DOCX отсутствует изображение страницы.');
      return images[path];
    },
    close() {},
  };
}

async function startWorker(Tesseract,languages) {
  let rejectWorker;
  const failure=new Promise((_,reject)=>{rejectWorker=reject;});
  const starting=Tesseract.createWorker(languages,Tesseract.OEM.LSTM_ONLY,{
    workerPath:assets+'worker.min.js',workerBlobURL:false,corePath:assets,langPath:assets,errorHandler:rejectWorker,
  });
  let worker;
  try { worker=await Promise.race([starting,failure]); }
  catch(error){void starting.then(w=>w.terminate()).catch(()=>{});throw error;}
  worker.worker.addEventListener('error',()=>rejectWorker(Error('Распознавание прервалось.')));
  return {worker,recognize:(...args)=>Promise.race([worker.recognize(...args),failure])};
}

export async function recognizeScans(bytes, filename, items, progress, { retryRussianPdfLines = false } = {}) {
  progress('Подготавливаем распознавание…');
  const pdf = /\.pdf$/i.test(filename);
  const source = pdf ? await openPdf(bytes) : await openDocx(bytes, items);
  const refine=pdf&&retryRussianPdfLines;
  let primary, secondary, retryUnavailable=false;
  try {
    const { default: Tesseract } = await import('/scan-assets/tesseract.mjs');
    try { primary=await startWorker(Tesseract,['rus','eng']); }
    catch { throw Error('Не удалось загрузить распознавание текста. Проверьте соединение и выберите файл ещё раз.'); }
    const texts = [];
    for (const [index, item] of items.entries()) {
      progress('Распознаём ' + (pdf ? 'страницу ' + item : 'изображение ' + (index + 1)) + ' (' + (index + 1) + ' из ' + items.length + ')…');
      let image;
      try {
        image=await source.image(item);
        const {data}=await primary.recognize(pdf?image.blob:image,{}, {text:true,blocks:refine&&!retryUnavailable});
        let text=data.text;
        if(refine&&!retryUnavailable){
          try{
            text=await retryPdfLines(data,image,async(...args)=>{
              secondary??=await startWorker(Tesseract,'rus');
              return secondary.recognize(...args);
            },Tesseract.PSM);
          }catch{retryUnavailable=true;}
        }
        texts.push(text.trim());
      } catch {
        throw Error('Не удалось распознать ' + (pdf ? 'страницу ' + item : 'изображение ' + (index + 1)) + '. Проверьте качество и формат скана.');
      }finally{if(image?.canvas)image.canvas.width=image.canvas.height=0;}
    }
    return texts;
  } finally {
    try { await Promise.all([primary?.worker.terminate(),secondary?.worker.terminate()]); }
    finally { await source.close(); }
  }
}
