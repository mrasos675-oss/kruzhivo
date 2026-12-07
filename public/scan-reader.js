import { flatReferenceDigitOffsets, quotedSubparagraphDigits, raisedLetterMarkerOffsets, raisedNumberMarkerOffsets, verticalReferenceDigitOffsets } from './document-transfer.js';

const assets = '/scan-assets/';
const lookalikes = { A:'А', B:'В', C:'С', E:'Е', H:'Н', K:'К', M:'М', O:'О', P:'Р', T:'Т', X:'Х', Y:'У' };
const russian = /^[а-яё]+$/iu;
const tokens = line => [...line.matchAll(/[\p{L}\p{N}]+/gu)];
const scriptPrefix = word => Array.from(word.toUpperCase(),letter=>lookalikes[letter]||letter).join('').slice(0,3);

function suspectWords(line, words) {
  if(words.filter(word=>russian.test(word[0])).length<3)return [];
  const quoted=[...line.matchAll(/«[^»]*»|"[^"]*"|„[^“]*“/gu)];
  return words.flatMap(([word],index)=>{
    if(!/[A-Za-z]/u.test(word)||!/^[a-zа-яё]+$/iu.test(word)||
      quoted.some(span=>words[index].index>span.index && words[index].index<span.index+span[0].length))return [];
    if(word.length>=5){
      if(/^[a-z]+$/iu.test(word)&&word!==word.toUpperCase())return [];
      return russian.test(scriptPrefix(word))?[index]:[];
    }
    const before=words[index-1], after=words[index+1], at=words[index].index;
    if(word.length>3||!before||!after||!russian.test(before[0])||!russian.test(after[0])||
      !/^\s+$/u.test(line.slice(before.index+before[0].length,at))||
      !/^\s+$/u.test(line.slice(at+word.length,after.index)))return [];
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
    if(!suspect.includes(i))return [];
    if(next.toLowerCase()!==agreement.toLowerCase()||!russian.test(next)||
       Math.abs(next.length-word.length)>1||scriptPrefix(word)!==scriptPrefix(next))continue;
    const prose=word.length<=3&&[base[i-1][0],base[i+1][0]].every(part=>part!==part.toUpperCase());
    changes.push({start,end:start+word.length,replacement:prose?next.toLowerCase():next});
  }
  return changes;
}

export function reconcilePdfOcrLine(line, first, second) {
  return replaceRanges(line,wordCorrections(line,first,second));
}

const superscriptDigits = '⁰¹²³⁴⁵⁶⁷⁸⁹';

export function raisedDigitBox(digit, mark) {
  if(!digit || !mark || !/^[0-9]$/.test(digit.text) || !/^[?!°]$/.test(mark.text))return null;
  return raisedGlyphBox(digit,mark,0.79);
}

function raisedGlyphBox(previous, mark, maxHeight) {
  const base=previous?.bbox, raised=mark?.bbox;
  if(!base||!raised)return null;
  const baseHeight=base.y1-base.y0, raisedHeight=raised.y1-raised.y0;
  // A true punctuation mark can have the same OCR text. Require a small adjacent
  // glyph whose bottom ends well above the number's baseline before re-reading it.
  if(baseHeight<=0 || raisedHeight<baseHeight*0.35 || raisedHeight>baseHeight*maxHeight ||
    raised.x0<base.x1 || raised.x0-base.x1>baseHeight*0.35 ||
    raised.y0>base.y0-Math.max(1,baseHeight*0.05) || raised.y1>base.y1-baseHeight*0.29)return null;
  return raised;
}

export function raisedReferenceBox(previous,symbol,letter) {
  if(letter? !/^[а-яё]$/iu.test(previous?.text) : !/^\d$/.test(previous?.text))return null;
  return raisedGlyphBox(previous,symbol,letter?0.86:0.79);
}

export function confirmedRaisedDigit(readings) {
  const digits=readings.filter(({text,confidence})=>confidence>=65&&/^[0-9]$/.test(text));
  if(digits.length<2||digits.some(({text})=>text!==digits[0].text))return '';
  return superscriptDigits[Number(digits[0].text)];
}

async function readRaisedDigit(image, box, recognize, modes, additionalReading=false) {
  const width=box.x1-box.x0, height=box.y1-box.y0;
  if(width<1||height<1)return '';
  async function read(scale,smooth,mode,whitelist,border=28){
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
      return {text:data.text.trim(),confidence:data.confidence};
    }finally{crop.width=crop.height=0;}
  }
  const digits='0123456789';
  const readings=[
    await read(3,true,modes.SINGLE_CHAR,digits),
    await read(3,false,modes.SINGLE_WORD,digits),
    await read(2,true,modes.SINGLE_CHAR,''),
  ];
  const confirmed=confirmedRaisedDigit(readings);
  if(confirmed||(!additionalReading&&width>height*0.35))return confirmed;
  // A narrow raised glyph can be under-segmented at the usual scale.
  readings.push(await read(4,true,modes.SINGLE_WORD,digits),
    await read(4,false,modes.SINGLE_WORD,digits,22));
  return confirmedRaisedDigit(readings);
}

function inkColumns(rgba, width, height, left, top) {
  const regions=[];
  let region=null;
  for(let x=0;x<width;x++){
    let first=height,last=-1,ink=0;
    for(let y=0;y<height;y++){
      const index=(y*width+x)*4;
      if(rgba[index]>=155||rgba[index+3]<100)continue;
      first=Math.min(first,y);
      last=y;
      ink++;
    }
    if(!ink){region=null;continue;}
    if(!region){
      region={x0:left+x,x1:left+x+1,y0:top+first,y1:top+last+1,ink};
      regions.push(region);
      continue;
    }
    region.x1=left+x+1;
    region.y0=Math.min(region.y0,top+first);
    region.y1=Math.max(region.y1,top+last+1);
    region.ink+=ink;
  }
  return regions.filter(box=>box.ink>=4);
}

function raisedDigitBeforeColon(image,word,previous,symbol) {
  if(!/^\d[!?°]:$/u.test(word.text)||!previous?.bbox||!symbol.bbox||
    previous.bbox.x1<=symbol.bbox.x0)return null;
  const {x0,y0,x1,y1}=word.bbox;
  const width=x1-x0,height=y1-y0;
  if(width<=0||height<=0)return null;
  const pixels=image.canvas.getContext('2d').getImageData(x0,y0,width,height).data;
  const regions=inkColumns(pixels,width,height,x0,y0);
  if(regions.length!==3)return null;
  const [base,index,colon]=regions;
  if(colon.x1-colon.x0>height*0.35||colon.y0<=index.y0||colon.y1<base.y1-height*0.15)return null;
  return raisedGlyphBox({bbox:base},{bbox:index},0.79);
}

export function dottedSuperscriptBoxes(regions, baseHeight) {
  if(regions.length!==4)return null;
  const [base,first,dot,last]=regions;
  const height=Math.min(first.y1-first.y0,last.y1-last.y0);
  const ceiling=Math.max(first.y0,last.y0);
  const baseline=Math.max(first.y1,last.y1);
  if(height<baseHeight*0.35 || height>baseHeight*0.79 || baseline>base.y1-baseHeight*0.29 ||
    Math.abs(first.y0-last.y0)>height*0.18 || Math.abs(first.y1-last.y1)>height*0.18 ||
    dot.y0<ceiling+height*0.55 || dot.y1-dot.y0>height*0.28 || dot.x1-dot.x0>height*0.28 ||
    first.x0-base.x1>baseHeight*0.4 || dot.x0-first.x1>height*0.55 || last.x0-dot.x1>height*0.55)return null;
  return [first,last];
}

async function readDottedSuperscript(image, previous, symbol, nextX, recognize, modes) {
  if(!/^[0-9]$/.test(previous?.text)||!previous.bbox||!symbol.bbox)return '';
  const base=previous.bbox, mark=symbol.bbox, height=base.y1-base.y0;
  if(height<8 || mark.y0>base.y0 || mark.y1>base.y1-height*0.29)return '';
  const left=base.x0, top=Math.max(0,mark.y0-2);
  const right=Math.min(image.width,nextX,mark.x1+Math.ceil(height*0.42));
  if(left<0||right<=left||base.y1>image.height||base.y1<=top)return '';
  const width=right-left, rows=base.y1-top;
  const rgba=image.canvas.getContext('2d').getImageData(left,top,width,rows).data;
  const regions=inkColumns(rgba,width,rows,left,top);
  if(regions.at(-1)?.x1>=right)return '';
  const boxes=dottedSuperscriptBoxes(regions,height);
  if(!boxes)return '';
  const first=await readRaisedDigit(image,boxes[0],recognize,modes);
  if(!first)return '';
  const last=await readRaisedDigit(image,boxes[1],recognize,modes);
  return last?first+'.'+last:'';
}

function glyphImage(canvas, symbol) {
  const box=symbol.bbox;
  if(!box)return null;
  const width=box.x1-box.x0, height=box.y1-box.y0;
  if(width<2||height<2||box.x0<0||box.y0<0||box.x1>canvas.width||box.y1>canvas.height)return null;
  const crop=document.createElement('canvas');
  crop.width=20;
  crop.height=24;
  try{
    const ctx=crop.getContext('2d',{willReadFrequently:true});
    ctx.fillStyle='white';
    ctx.fillRect(0,0,crop.width,crop.height);
    ctx.drawImage(canvas,box.x0,box.y0,width,height,0,0,crop.width,crop.height);
    const rgba=ctx.getImageData(0,0,crop.width,crop.height).data;
    const pixels=Uint8Array.from({length:crop.width*crop.height},(_,index)=>rgba[index*4]<155?1:0);
    return {pixels,height,ratio:width/height};
  }finally{crop.width=crop.height=0;}
}

function blankDashBox(image, box) {
  if(!box||box.x0<0||box.y0<0||box.x1>image.width||box.y1>image.height||
    box.x1<=box.x0||box.y1<=box.y0)return false;
  const {data}=image.canvas.getContext('2d').getImageData(box.x0,box.y0,box.x1-box.x0,box.y1-box.y0);
  for(let i=0;i<data.length;i+=4){
    if(data[i+3]>=100&&Math.min(data[i],data[i+1],data[i+2])<235)return false;
  }
  return true;
}

export function matchesSubparagraphLetter(glyph, letterExamples, digitExamples) {
  if(!glyph)return false;
  function closest(examples){
    let best=Infinity;
    for(const example of examples){
      if(Math.abs(example.height-glyph.height)>glyph.height*0.15)continue;
      let different=0;
      for(let index=0;index<glyph.pixels.length;index++){
        if(glyph.pixels[index]!==example.pixels[index])different++;
      }
      best=Math.min(best,different/glyph.pixels.length+0.4*Math.abs(example.ratio-glyph.ratio));
    }
    return best;
  }
  const letterDistance=closest(letterExamples), digitDistance=closest(digitExamples);
  return Number.isFinite(digitDistance)&&letterDistance<=0.075&&digitDistance-letterDistance>=0.065;
}

function readPageExamples(lines, canvas, priorExamples) {
  const examples={letter:[],digit6:[],digit0:[]};
  for(const {text,symbols} of lines.flatMap(line=>line.words||[])){
    const word=/^[а-яё]{3,}$/iu.test(text);
    const number=/^[("«№]*[0-9]{2,}[).,;:"»]*$/u.test(text);
    if((!word&&!number)||!symbols)continue;
    for(const symbol of symbols){
      const kind=word&&symbol.text==='б'?'letter':number&&['0','6'].includes(symbol.text)?'digit'+symbol.text:'';
      if(!kind||examples[kind].length>=50||symbol.confidence<92)continue;
      const shape=glyphImage(canvas,symbol);
      if(shape)examples[kind].push(shape);
    }
  }
  const comparison={};
  for(const kind of Object.keys(examples)){
    comparison[kind]=examples[kind].length?examples[kind]:priorExamples[kind];
    priorExamples[kind]=[...examples[kind],...priorExamples[kind]].slice(0,75);
  }
  return comparison;
}

const actTypeLine = /^(?:ПОСТАНОВЛЕНИЕ|РАСПОРЯЖЕНИЕ|ПРИКАЗ|РЕШЕНИЕ|УКАЗ|ЗАКОН)$/u;
const governmentHeading = /^ПРАВИТЕЛЬСТВО РОССИ[ЙИ]СКОЙ ФЕДЕРАЦИИ$/u;
const correctedGovernmentHeading = 'ПРАВИТЕЛЬСТВО РОССИЙСКОЙ ФЕДЕРАЦИИ';

async function recoverGovernmentHeading(firstLine,image,recognize,modes) {
  const { y0, y1 }=firstLine.bbox;
  const height=y1-y0;
  const top=Math.max(0,Math.floor(y0-height*4.2));
  const bottom=Math.floor(y0-height*0.7);
  if(bottom<=top)return '';
  const rows=bottom-top;
  const pixels=image.canvas.getContext('2d').getImageData(0,top,image.width,rows).data;
  const columns=inkColumns(pixels,image.width,rows,0,top);
  if(!columns.length)return '';
  const left=Math.max(0,columns[0].x0-20);
  const right=Math.min(image.width,columns.at(-1).x1+20);
  if(right-left<firstLine.bbox.x1-firstLine.bbox.x0)return '';
  const crop=document.createElement('canvas');
  crop.width=right-left;
  crop.height=rows;
  try{
    crop.getContext('2d').drawImage(image.canvas,left,top,crop.width,rows,0,0,crop.width,rows);
    const read=async mode=>{
      const {data}=await recognize(crop,{tessedit_pageseg_mode:mode,tessedit_char_whitelist:''});
      return data.text.trim().replace(/\s+/gu,' ');
    };
    const first=await read(modes.SINGLE_LINE);
    const second=await read(modes.SINGLE_BLOCK);
    return governmentHeading.test(first)&&governmentHeading.test(second)?correctedGovernmentHeading+'\n':'';
  }finally{crop.width=crop.height=0;}
}

const fractionIntro=/(?:следующему\s+требованию|по\s+(?:следующей\s+)?формуле|требованию):$/iu;
const formulaAlphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+(),.<>≤≥−-';

function getInk(image,box){
 const width=box.x1-box.x0,height=box.y1-box.y0;
 const rgba=image.canvas.getContext('2d').getImageData(box.x0,box.y0,width,height).data;
 return {width,height,rgba};
}
function formulaColumns(image,box){
 const {width,height,rgba}=getInk(image,box);
 return inkColumns(rgba,width,height,box.x0,box.y0);
}
function rowStrokes(image,box){
 const {width,height,rgba}=getInk(image,box);
 return Array.from({length:height},(_,y)=>{
  let left=0,longest=null;
  for(let x=0;x<=width;x++){
   const index=(y*width+x)*4;
   if(x<width&&rgba[index]<155&&rgba[index+3]>=100)continue;
   if(x>left&&(!longest||x-left>longest.x1-longest.x0))longest={x0:left,x1:x};
   left=x+1;
  }
  return longest;
 });
}

function readFractionRule(image,box){
 const width=box.x1-box.x0, height=box.y1-box.y0;
 const rows=rowStrokes(image,box);
 const candidates=rows.flatMap((stroke,y)=>stroke&&stroke.x1-stroke.x0>=width*0.45&&y>height*0.25&&y<height*0.74?[{...stroke,y}]:[]);
 if(!candidates.length||candidates.length>4||candidates.at(-1).y-candidates[0].y!==candidates.length-1)return null;
 const [{x0,x1,y}]=candidates;
 return {x0:box.x0+x0,x1:box.x0+x1,y0:box.y0+y,y1:box.y0+candidates.at(-1).y+1};
}

function isDottedIndex(image,box,letter){
 const height=box.y1-box.y0, letterHeight=letter.y1-letter.y0;
 if(height>letterHeight*0.85||box.y0<letter.y0+letterHeight*0.25||box.y1<letter.y1+1)return false;
 const rows=rowStrokes(image,box), gap=rows.findIndex(row=>!row);
 return gap>0&&gap<=height*0.4&&rows.slice(gap+1).some(Boolean);
}

function comparisonOperator(image,box,ocr){
 const rows=rowStrokes(image,box), width=box.x1-box.x0;
 const gap=rows.findIndex(row=>!row);
 if(gap<0)return /^[<>]$/u.test(ocr)?ocr:'';
 const underline=rows.slice(gap).filter(Boolean);
 if(gap<rows.length*0.48||underline.length>Math.ceil(width*0.25)||!underline.some(row=>row.x1-row.x0>=width*0.64))return '';
 return '<≤'.includes(ocr)?'≤':'≥';
}

async function formulaText(image,box,recognize,modes,scale){
 const width=box.x1-box.x0,height=box.y1-box.y0,border=12;
 const canvas=document.createElement('canvas');
 canvas.width=width*scale+border*2;canvas.height=height*scale+border*2;
 try{
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(image.canvas,box.x0,box.y0,width,height,border,border,width*scale,height*scale);
  const {data}=await recognize(canvas,{tessedit_pageseg_mode:modes.SINGLE_LINE,tessedit_char_whitelist:formulaAlphabet});
  return data.text.replace(/\s+/gu,'');
 }finally{canvas.width=canvas.height=0;}
}

async function readSimpleFraction(image,first,second,recognize,modes){
 const top=Math.max(0,first.y0-10),bottom=Math.min(image.height,second.y1+9);
 const left=Math.max(0,Math.min(first.x0,second.x0)-10),right=Math.min(image.width,Math.max(first.x1,second.x1)+10);
 if(bottom-top<44||bottom-top>155||right-left<120||right-left>image.width*0.38)return '';
 const bar=readFractionRule(image,{x0:left,x1:right,y0:top,y1:bottom});
 if(!bar||right-bar.x1<32)return '';
 const above={x0:bar.x0,x1:bar.x1,y0:top,y1:bar.y0-2};
 const below={x0:bar.x0-2,x1:bar.x1+2,y0:bar.y1+2,y1:bottom};
 const rhs={x0:bar.x1+3,x1:right,y0:top,y1:bottom};
 const numeratorInk=formulaColumns(image,above),denominatorInk=formulaColumns(image,below),rhsInk=formulaColumns(image,rhs);
 if(numeratorInk.length!==2||denominatorInk.length<6||rhsInk.length<4||
   !isDottedIndex(image,numeratorInk[1],numeratorInk[0])||!isDottedIndex(image,denominatorInk[2],denominatorInk[1]))return '';
 const pattern=/^\(([A-Z])[,iIy]?((?:[+−-][A-Z]){1,5})\)$/u;
 const lhsPattern=/^([A-Z])[,iIy]?$/u;
 const rhsPattern=/^([<>≤≥])(\d+[,.]\d+)([,;]?)$/u;
 const initialNumerator=(await formulaText(image,above,recognize,modes,2)).match(lhsPattern);
 const [base,index]=numeratorInk;
 const tightNumerator={x0:base.x0-2,x1:index.x1+2,y0:base.y0-2,y1:index.y1+2};
 const numerator=initialNumerator||(await formulaText(image,tightNumerator,recognize,modes,3)).match(lhsPattern);
 const denominator=(await formulaText(image,below,recognize,modes,2)).match(pattern);
 const comparison=(await formulaText(image,rhs,recognize,modes,2)).match(rhsPattern);
 if(!numerator||!denominator||!comparison||numerator[1]!==denominator[1])return '';
 const denominatorAgain=(await formulaText(image,below,recognize,modes,3)).match(pattern);
 const comparisonAgain=(await formulaText(image,rhs,recognize,modes,3)).match(rhsPattern);
 if(!denominatorAgain||denominator[1]!==denominatorAgain[1]||denominator[2]!==denominatorAgain[2]||
   !comparisonAgain||comparison[2]!==comparisonAgain[2]||'<≤'.includes(comparison[1])!=='<≤'.includes(comparisonAgain[1]))return '';
 const sign=comparisonOperator(image,rhsInk[0],comparison[1]);
 if(!sign)return '';
 const indexed=numerator[1]+'_i';
 const terms=denominator[2].replace(/([+−-])/gu,' $1 ');
 return indexed+' / ('+indexed+terms+') '+sign+' '+comparison[2]+comparison[3];
}

async function restorePdfFractions(text,lines,image,recognize,modes) {
 const edits=[];
 let cursor=0;
 for(const [index,line] of lines.entries()){
  const lead=line.text.trim();
  if(!fractionIntro.test(lead))continue;
  const leadStart=text.indexOf(lead,cursor);
  if(leadStart<0)continue;
  const first=lines[index+1],second=lines[index+2];
  if(!first||!second||!first.bbox||!second.bbox)continue;
  const firstText=first.text.trim(),secondText=second.text.trim();
  if(!firstText||!secondText||firstText.length>60||secondText.length>60||!/^\(/u.test(secondText))continue;
  const start=text.indexOf(firstText,leadStart+lead.length);
  const middle=start+firstText.length, end=text.indexOf(secondText,middle);
  if(start<0||end<0||!/^\s+$/u.test(text.slice(leadStart+lead.length,start))||!/^\s+$/u.test(text.slice(middle,end)))continue;
  cursor=end+secondText.length;
  const replacement=await readSimpleFraction(image,first.bbox,second.bbox,recognize,modes);
  if(replacement)edits.push({start,end:cursor,replacement});
  if(edits.length>=3)break;
 }
 return replaceRanges(text,edits);
}

async function retryPdfLines(data, image, recognize, modes, priorExamples, firstPage, recognizeFormula) {
  const lines=(data.blocks||[]).flatMap(block=>block.paragraphs.flatMap(paragraph=>paragraph.lines));
  const examples=readPageExamples(lines,image.canvas,priorExamples);
  let end=0, lineRetries=0, digitRetries=0;
  const edits=[];
  const firstLine=lines[0];
  const hasActType=firstPage&&lines.slice(0,3).some(line=>actTypeLine.test(line.text.trim()));
  const missingHeading=hasActType&&actTypeLine.test(firstLine.text.trim());
  for(const {text,bbox,words} of lines){
    const line=text.trim();
    const at=line?data.text.indexOf(line,end):-1;
    if(at<0)continue;
    end=at+line.length;
    const lineEdits=[];
    const markers=new Set(raisedNumberMarkerOffsets(line));
    const letterIndices=new Set(raisedLetterMarkerOffsets(line));
    const flatIndices=new Set(flatReferenceDigitOffsets(line));
    const followingText=data.text.slice(end,end+48);
    const verticalDigits=new Set(verticalReferenceDigitOffsets(line+followingText).filter(offset=>offset<line.length));
    const letters=new Set(quotedSubparagraphDigits(line).filter(({digit})=>digit==='6'||digit==='0').map(({at})=>at));
    const listLabel=line.match(/^\s*(6)\)\s+\p{Script=Cyrillic}/u);
    if(listLabel)letters.add(listLabel[0].indexOf('6'));
    let offset=0;
    const hasReference=markers.size||letterIndices.size||flatIndices.size||letters.size||verticalDigits.size;
    for(const [wordIndex,word] of (hasReference||line.includes(' — ') ? words||[] : []).entries()){
      const position=line.indexOf(word.text,offset);
      if(position<0)continue;
      offset=position+word.text.length;
      if(word.text==='—'&&wordIndex>0&&wordIndex+1<words.length&&blankDashBox(image,word.bbox)){
        const spaces=line.slice(offset).match(/^[ \t]+/u)?.[0].length??0;
        lineEdits.push({start:position,end:offset+spaces,replacement:''});
      }
      if(!hasReference)continue;
      if(!word.symbols || word.symbols.map(symbol=>symbol.text).join('')!==word.text)continue;
      for(const [index,symbol] of word.symbols.entries()){
        const marker=position+index;
        if(letters.has(marker)&&matchesSubparagraphLetter(glyphImage(image.canvas,symbol),examples.letter,examples['digit'+symbol.text])){
          lineEdits.push({start:marker,end:marker+1,replacement:'б'});
        }
        if(verticalDigits.has(marker)&&symbol.bbox&&digitRetries<12){
          digitRetries++;
          const reading=await readRaisedDigit(image,symbol.bbox,recognize,modes,true);
          if(reading==='¹')lineEdits.push({start:marker,end:marker+1,replacement:'1'});
        }
        const letter=letterIndices.has(marker), flat=flatIndices.has(marker);
        if((!markers.has(marker)&&!letter&&!flat)||digitRetries>=12)continue;
        const previous=word.symbols[index-1];
        const box=letter||flat?raisedReferenceBox(previous,symbol,letter):
          raisedDigitBox(previous,symbol)||raisedDigitBeforeColon(image,word,previous,symbol);
        if((letter||flat)&&!box)continue;
        digitRetries++;
        const nextX=word.symbols[index+1]?.bbox?.x0??words[wordIndex+1]?.bbox?.x0??image.width;
        const reading=box?await readRaisedDigit(image,box,recognize,modes):
          await readDottedSuperscript(image,previous,symbol,nextX,recognize,modes);
        if(reading&&(!flat||reading===superscriptDigits[Number(symbol.text)])){
          lineEdits.push({start:marker,end:marker+1,replacement:reading});
        }
      }
    }
    if(lineRetries<6&&suspectWords(line,tokens(line)).length){
      lineRetries++;
      const left=Math.max(0,bbox.x0-9), top=Math.max(0,bbox.y0-7);
      const rectangle={left,top,width:Math.min(image.width,bbox.x1+9)-left,height:Math.min(image.height,bbox.y1+7)-top};
      const first=await recognize(image.blob,{rectangle,tessedit_pageseg_mode:modes.SINGLE_LINE,tessedit_char_whitelist:''});
      const second=await recognize(image.blob,{rectangle,tessedit_pageseg_mode:modes.RAW_LINE,tessedit_char_whitelist:''});
      lineEdits.push(...wordCorrections(line,first.data.text,second.data.text));
    }
    if(lineEdits.length)edits.push({start:at,end,replacement:replaceRanges(line,lineEdits)});
  }
  let text=replaceRanges(data.text,edits);
  if(hasActType){
    text=text.replace(/^(\s*)ПРАВИТЕЛЬСТВО РОССИИСКОЙ ФЕДЕРАЦИИ(?=\r?\n|$)/u,'$1'+correctedGovernmentHeading);
    text=text.replace(/^(0[0б6]|[ОO]0)(?=\s+утверждении\s)/gimu,'Об');
    text=text.replace(/(Правительство Российской Федерации\s+п)[ \t]+(остановляет:)/gu,'$1$2');
  }
  if(missingHeading)text=(await recoverGovernmentHeading(firstLine,image,recognize,modes))+text;
  try{return await restorePdfFractions(text,lines,image,recognizeFormula,modes);}catch{return text;}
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

export async function recognizeScans(bytes, filename, items, progress) {
  progress('Подготавливаем распознавание…');
  const pdf = /\.pdf$/i.test(filename);
  const source = pdf ? await openPdf(bytes) : await openDocx(bytes, items);
  const priorExamples={letter:[],digit6:[],digit0:[]};
  let primary, secondary, formulaWorker, retryUnavailable=false;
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
        const {data}=await primary.recognize(pdf?image.blob:image,{}, {text:true,blocks:pdf&&!retryUnavailable});
        let text=data.text;
        if(pdf&&!retryUnavailable){
          try{
            text=await retryPdfLines(data,image,async(...args)=>{
              secondary??=await startWorker(Tesseract,'rus');
              return secondary.recognize(...args);
            },Tesseract.PSM,priorExamples,item===1,async(...args)=>{
              formulaWorker??=await startWorker(Tesseract,'eng');
              return formulaWorker.recognize(...args);
            });
          }catch{retryUnavailable=true;}
        }
        texts.push(text.trim());
      } catch {
        throw Error('Не удалось распознать ' + (pdf ? 'страницу ' + item : 'изображение ' + (index + 1)) + '. Проверьте качество и формат скана.');
      }finally{if(image?.canvas)image.canvas.width=image.canvas.height=0;}
    }
    return texts;
  } finally {
    try { await Promise.all([primary?.worker.terminate(),secondary?.worker.terminate(),formulaWorker?.worker.terminate()]); }
    finally { await source.close(); }
  }
}
