// Conservative support matrix: unknown models require explicit text extraction.
// Provider references and review procedure: docs/document-transfer.md.
export const transferTitle = mode => mode === 'original' ? 'Передать оригинал' : 'Извлечь текст перед проверкой';
export function originalSupport(connection = {}, fileName = '') {
  const ext = fileName.split('.').at(-1).toLowerCase(), model = connection.model || '';
  const openai = /^(gpt-4o(?:-|$)|gpt-4\.1(?:-|$)|gpt-[56](?:[.-]|$))/.test(model) && !/audio|transcrib|tts|realtime|image|search|codex/.test(model);
  const claude = /^claude-(?:(?:sonnet|opus|haiku)-4|3-5-sonnet)/.test(model);
  const gemini = /^gemini-(?:2\.5|3(?:[.-]|$))/.test(model) && !/image|tts|audio|embedding/.test(model);
  let supported = false;
  if (connection.provider === 'openai' && connection.protocol === 'responses' && openai) supported = ['pdf','doc','docx','rtf','odt'].includes(ext);
  if (connection.provider === 'anthropic' && connection.protocol === 'anthropic' && claude) supported = ext === 'pdf';
  if (connection.provider === 'gemini' && connection.protocol === 'gemini' && gemini) supported = ext === 'pdf';
  if (connection.provider === 'polza' && connection.protocol === 'chat-completions') {
    supported = ext === 'pdf' && ['google/gemini-2.5-flash-lite','openai/gpt-4o'].includes(model);
  }
  return { supported, message: supported ? (ext === 'pdf' ? 'Модель получит исходный PDF с таблицами и оформлением.' : 'Модель получит исходный файл. Провайдер извлекает из этого формата текст; оформление таблиц может потеряться.') : `Передача оригинала ${ext.toUpperCase() || 'этого формата'} для текущей модели не подтверждена. Выберите «Извлечь текст перед проверкой» или поддерживаемую модель и формат.` };
}

export function pdfReading(pages) {
  if (!pages?.length) return '';
  const missing = pages.flatMap((page,index) => page.start === page.end ? [index+1] : []);
  if (!missing.length) return 'Текстовый слой найден на всех страницах ('+pages.length+').';
  if (missing.length === pages.length) return 'Текстовый слой отсутствует на всех страницах ('+pages.length+'). Для анализа нужен оригинал и модель с поддержкой изображений страниц.';
  return 'Смешанный PDF. Страницы без текстового слоя: '+missing.join(', ')+'. Всего страниц: '+pages.length+'.';
}

const referenceWord = String.raw`(?:стать(?:я|и|е|ю|[её](?:й|ю)|ями|ях)|част(?:ь|и|ью|ями|ях)|(?:под)?пункт(?:а|е|у|ом|ами|ах|ы|ов)?)`;
const raisedNumberMarker = new RegExp(String.raw`(?<![\p{L}\p{N}])${referenceWord}\s*№?\s*\d+(?:[.-]\d+)*[?!°](?=\s|[,.;:)]|$)|^\s*["«„“]?\d+[?!°](?=[.,\s]|$)`,'gimu');
const ambiguousLetter = /(?<![\p{L}\p{N}])подпункт(?:а|е|у|ом|ы|ами|ах|ов)?\s*["«„“](\d)["»”]/giu;
const raisedLetterMarker = /подпункт(?:а|е|у|ом|ы|ами|ах|ов)?\s*["«„“][а-яё]([!'’°?])(?=["»”])|^\s*["«„“]?[а-яё]([!'’°?])(?=\)\s+\p{Script=Cyrillic})/gimu;
const flatPointIndex = /(?<![\p{L}\p{N}])(?:под)?пункт(?:а|е|у|ом)?\s+\d{3,}(?=\s+настоящ(?:их\s+правил|его\s+положения))/iu;
const flatReferenceIndex = new RegExp(String.raw`(?<![\p{L}\p{N}])${referenceWord}\s+\d{2,}(?![\p{L}\p{N}./!?°-])|^\s*["«„“]?\d{2,}(?=\.\s+\p{Script=Cyrillic})`,'gimu');
const flatListedIndex = new RegExp(String.raw`(?<![\p{L}\p{N}])${referenceWord}\s+\d+[!?°⁰¹²³⁴⁵⁶⁷⁸⁹]?\s*(?:,\s*|(?:и|или)\s+)\d{2,}(?![\p{L}\p{N}./!?°-])`,'gimu');
const verticalReferenceDigit = /(?<![\p{L}\p{N}])(?:част(?:ь|и|ью)|(?:под)?пункт(?:а|е|у|ом)?)\s+([|lI])(?=\s+(?:статьи|настоящ(?:их|его|ей))\s)/gimu;

export function quotedSubparagraphDigits(text) {
  return [...text.matchAll(ambiguousLetter)].map(match=>({at:match.index+match[0].length-2,digit:match[1]}));
}

export function raisedNumberMarkerOffsets(text) {
  return [...text.matchAll(raisedNumberMarker)].map(match=>match.index+match[0].length-1);
}

export function raisedLetterMarkerOffsets(text) {
  return [...text.matchAll(raisedLetterMarker)].map(match=>match.index+match[0].length-1);
}

export function flatReferenceDigitOffsets(text) {
  return [...text.matchAll(flatReferenceIndex),...text.matchAll(flatListedIndex)].map(match=>match.index+match[0].length-1);
}

export function verticalReferenceDigitOffsets(text) {
  return [...text.matchAll(verticalReferenceDigit)].map(match=>match.index+match[0].length-1);
}

export function pdfReferencePages(text,pages) {
  return (pages||[]).flatMap((page,index)=>{
    if(!page.ocr)return [];
    const content=text.slice(page.start,page.end);
    const ambiguous=raisedNumberMarkerOffsets(content).length||raisedLetterMarkerOffsets(content).length||
      flatPointIndex.test(content)||verticalReferenceDigitOffsets(content).length||quotedSubparagraphDigits(content).length;
    return ambiguous?[index+1]:[];
  });
}

export function pdfFormulaPages(text,pages) {
  return (pages||[]).flatMap((page,index)=>{
    if(!page.ocr)return [];
    const content=text.slice(page.start,page.end);
    const formulaIntroduced=/(?:по следующей формуле|удовлетворять\s+следующему\s+требованию)\s*:/iu.test(content);
    const equation=content.split(/\r?\n/u).some(line=>
      /=.{0,30}\(/u.test(line)&&/[+×*÷]/u.test(line));
    return formulaIntroduced||equation?[index+1]:[];
  });
}
