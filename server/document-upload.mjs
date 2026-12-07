import { documentLengthError } from '../shared/document-limits.mjs';
import { checkedScanText, readDocxScans, readScans } from './scan-reading.mjs';
import { fail, extractDocx } from './files.mjs';

export const documentTypes = Object.freeze({
  pdf: 'application/pdf', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  rtf: 'application/rtf', odt: 'application/vnd.oasis.opendocument.text',
});
export function documentFormat(fileName) {
  const extension = typeof fileName === 'string' && fileName.split('.').at(-1).toLowerCase();
  if (!documentTypes[extension] || fileName.length > 250) throw fail('Неподдерживаемый тип файла. Выберите PDF, DOC, DOCX, RTF или ODT.');
  return extension;
}
export function decodeUpload(base64) {
  if (typeof base64 !== 'string' || !base64.length || base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) throw fail('Некорректный файл. Выберите его ещё раз.');
  return Buffer.from(base64, 'base64');
}
export function originalExtension(original) { return original.extension || 'docx'; }
export function originalPath(original) {
  if (!/^[a-f0-9-]{36}$/.test(original?.fileId) || !documentTypes[originalExtension(original)]) throw fail('Оригинал документа не сохранён.', 404);
  return original.fileId + '.' + originalExtension(original);
}
function mergePageText(native, recognized) {
  const searchable = value => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '');
  const source = searchable(native), scan = searchable(recognized);
  if (!scan || source.includes(scan)) return native;
  if (!source || scan.includes(source)) return recognized;
  const additional = recognized.split('\n').filter(line => !source.includes(searchable(line)));
  return [native, ...additional].join('\n');
}
// Keep physical page numbers so a model citation can be checked against the saved original.
export async function prepareDocument(bytes, fileName, options = {}) {
  if (options.automatic && documentFormat(fileName) === 'docx') {
    const prepared = readDocxScans(bytes, options.readings);
    if (prepared) return prepared;
  }
  if (documentFormat(fileName) !== 'pdf') return { text: await extractDocument(bytes, fileName) };
  if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw fail('Не удалось прочитать PDF.');
  const { getDocument, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, stopAtErrors: true });
  try {
    const pdf = await task.promise;
    if(options.originalOnly)return {text:'',originalOnly:true,pdfPages:Array.from({length:pdf.numPages},()=>({start:0,end:0}))};
    const pages = [];
    const scanPages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const text = content.items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('').trim();
      if (options.automatic) {
        // Read scans underneath captions or other selectable text as well.
        let scan = !text;
        if (!scan) {
          const ops = await page.getOperatorList();
          scan = ops.fnArray.some((op, index) => {
            const args = ops.argsArray[index];
            if (op === OPS.paintImageXObject) return args[1] >= 240 && args[2] >= 120;
            return op === OPS.paintInlineImageXObject && args[0]?.width >= 240 && args[0]?.height >= 120;
          });
        }
        if (scan) scanPages.push(number);
      }
      pages.push(text);
      page.cleanup();
    }
    if (scanPages.length) {
      const result = readScans(scanPages, options.readings);
      if (result.scanItems) return result;
      for (const [number, recognized] of result) pages[number - 1] = mergePageText(pages[number - 1], recognized);
    }
    let offset = 0;
    const scanned = new Set(scanPages);
    const ranges = pages.map((page, index) => {
      const start = offset, end = start + page.length;
      offset = end + 2;
      return { start, end, ...(scanned.has(index + 1) && { ocr: true }) };
    });
    const emptyScans = scanPages.filter(number => !pages[number - 1]);
    const text = pages.join('\n\n');
    if (scanPages.length) checkedScanText(text);
    if (text.trim() && documentLengthError(text)) throw fail(documentLengthError(text),400);
    return { text, pdfPages: ranges, ...(scanPages.length && { ocrCount: scanPages.length, ...(emptyScans.length && { emptyScans }) }) };
  } catch (error) {
    if (error.status) throw error;
    throw fail('Не удалось прочитать PDF. Проверьте целостность файла и отсутствие пароля.');
  } finally { await task.destroy(); }
}
export async function extractDocument(bytes, fileName) {
  const format = documentFormat(fileName);
  if (format === 'pdf') {
    const { text, pdfPages } = await prepareDocument(bytes, fileName);
    if (pdfPages.some(page => page.start === page.end)) throw fail('В PDF есть страницы без текстового слоя. Для текстового режима требуется распознавание.');
    return text;
  }
  try {
    let text;
    if (format === 'docx') text = extractDocx(bytes);
    else if (format === 'doc') {
      if (!bytes.subarray(0,8).equals(Buffer.from('d0cf11e0a1b11ae1','hex'))) throw Error('Invalid DOC');
      const {default:WordExtractor} = await import('word-extractor');
      text = (await new WordExtractor().extract(bytes)).getBody();
    } else {
      if (format === 'rtf' && !/^\{\\rtf\d/.test(bytes.subarray(0,10).toString())) throw Error('Invalid RTF');
      if (format === 'odt' && bytes.readUInt32LE(0) !== 0x04034b50) throw Error('Invalid ODT');
      const {OfficeParser} = await import('officeparser');
      const ast = await OfficeParser.parseOffice(bytes, { fileType: format, ocr: false, extractAttachments: false });
      text = (await ast.to('text')).value;
    }
    if (typeof text !== 'string' || !text.trim()) throw fail(format === 'pdf' ? 'В PDF нет читаемого текста. Для сканов требуется распознавание; загрузите текстовую версию документа.' : 'В документе нет читаемого текста.');
    const error = documentLengthError(text.trim());
    if (error) throw fail(error,400);
    return text.trim();
  } catch (error) {
    if (error.status) throw error;
    throw fail('Не удалось прочитать ' + format.toUpperCase() + '. Файл повреждён, защищён паролем или его содержимое не соответствует расширению.');
  }
}
