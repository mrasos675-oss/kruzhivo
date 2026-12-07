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

export function reconcilePdfOcrLine(line, first, second) {
  const base=tokens(line), a=tokens(first), b=tokens(second);
  const suspect=suspectWords(line,base);
  if(!suspect.length||base.length!==a.length||base.length!==b.length)return line;
  const changes=[];
  for(let i=0;i<base.length;i++){
    const word=base[i][0], next=a[i][0], agreement=b[i][0];
    if(word.toLowerCase()===next.toLowerCase()&&word.toLowerCase()===agreement.toLowerCase())continue;
    if(!suspect.includes(i)||next.toLowerCase()!==agreement.toLowerCase()||!russian.test(next)||
       Math.abs(next.length-word.length)>1||scriptPrefix(word)!==scriptPrefix(next))return line;
    changes.push({at:base[i].index,word,next});
  }
  for(const {at,word,next} of changes.reverse())line=line.slice(0,at)+next+line.slice(at+word.length);
  return line;
}

async function retryPdfLines(data, image, recognize, modes) {
  const lines=(data.blocks||[]).flatMap(block=>block.paragraphs.flatMap(paragraph=>paragraph.lines));
  let end=0, retries=0;
  const edits=[];
  for(const {text,bbox} of lines){
    const line=text.trim();
    const at=line?data.text.indexOf(line,end):-1;
    if(at<0)continue;
    end=at+line.length;
    if(!suspectWords(line,tokens(line)).length)continue;
    const left=Math.max(0,bbox.x0-9), top=Math.max(0,bbox.y0-7);
    const rectangle={left,top,width:Math.min(image.width,bbox.x1+9)-left,height:Math.min(image.height,bbox.y1+7)-top};
    const first=await recognize(image.blob,{rectangle,tessedit_pageseg_mode:modes.SINGLE_LINE});
    const second=await recognize(image.blob,{rectangle,tessedit_pageseg_mode:modes.RAW_LINE});
    const replacement=reconcilePdfOcrLine(line,first.data.text,second.data.text);
    if(replacement!==line)edits.push({at,end,replacement});
    if(++retries===4)break;
  }
  let text=data.text;
  for(const {at,end,replacement} of edits.reverse())text=text.slice(0,at)+replacement+text.slice(end);
  return text;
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
        return {blob,width:canvas.width,height:canvas.height};
      } finally { canvas.width = canvas.height = 0; page.cleanup(); }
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
      try {
        const image=await source.image(item);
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
      }
    }
    return texts;
  } finally {
    try { await Promise.all([primary?.worker.terminate(),secondary?.worker.terminate()]); }
    finally { await source.close(); }
  }
}
