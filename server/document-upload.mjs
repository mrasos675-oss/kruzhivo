import { documentLengthError } from '../shared/document-limits.mjs';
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
// Keep physical page numbers so a model citation can be checked against the saved original.
export async function prepareDocument(bytes, fileName) {
  if (documentFormat(fileName) !== 'pdf') return { text: await extractDocument(bytes, fileName) };
  if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw fail('Не удалось прочитать PDF.');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, stopAtErrors: true });
  try {
    const pdf = await task.promise;
    const pages = [];
    const ranges = [];
    let length = 0;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const text = content.items.map(item => (item.str || '') + (item.hasEOL ? '\n' : ' ')).join('').trim();
      const start = length + (number > 1 ? 2 : 0);
      length = start + text.length;
      ranges.push({ start, end: length });
      pages.push(text);
      page.cleanup();
    }
    const text = pages.join('\n\n');
    if (text.trim() && documentLengthError(text)) throw fail(documentLengthError(text),400);
    return { text, pdfPages: ranges };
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
