import { DOMParser } from '@xmldom/xmldom';
import { posix } from 'node:path';
import { fail, unzipEntry } from './files.mjs';
import { documentLengthError } from '../shared/document-limits.mjs';

// The keys and their order always come from the original in this upload.
export function readScans(items, readings) {
  if (readings === undefined) return { scanItems: items };
  if (!Array.isArray(readings) || readings.length !== items.length ||
      readings.some(text => typeof text !== 'string')) {
    throw fail('Распознавание прошло не полностью. Выберите файл ещё раз.', 400);
  }
  return new Map(items.map((item, index) => [item, readings[index].trim()]));
}

export function checkedScanText(text) {
  if (!text.trim()) throw fail('После распознавания в документе нет читаемого текста. Проверьте качество скана.');
  const error = documentLengthError(text);
  if (error) throw fail(error, 400);
  return text;
}

function xmlDocument(xml) {
  if (/<!DOCTYPE|<!ENTITY|<\w+:altChunk\b/i.test(xml)) throw fail('Неподдерживаемая структура DOCX.');
  try { return new DOMParser().parseFromString(xml, 'application/xml'); }
  catch { throw fail('Не удалось прочитать структуру изображений DOCX.'); }
}

export function readDocxScans(bytes, readings) {
  const xml = unzipEntry(bytes, 'word/document.xml').toString('utf8');
  if (!/<(?:[\w.-]+:)?(?:blip|imagedata)\b/.test(xml)) return null;
  const rels = xmlDocument(unzipEntry(bytes, 'word/_rels/document.xml.rels').toString('utf8'));
  const images = new Map();
  for (const rel of Array.from(rels.getElementsByTagNameNS('*', 'Relationship'))) {
    if (!rel.getAttribute('Type')?.endsWith('/image') || rel.getAttribute('TargetMode') === 'External') continue;
    const target = rel.getAttribute('Target') || '';
    const path = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join('word', target));
    if (!path.startsWith('../') && !path.includes(':')) images.set(rel.getAttribute('Id'), path);
  }
  const parts = [], order = new Set();
  function visit(node) {
    const name = node.localName;
    if (name === 'AlternateContent') {
      const children = Array.from(node.childNodes);
      const branch = children.find(n => n.localName === 'Choice') || children.find(n => n.localName === 'Fallback');
      if (branch) visit(branch);
      return;
    }
    if (name === 'blip' || name === 'imagedata') {
      const attribute = Array.from(node.attributes).find(a => a.localName === (name === 'blip' ? 'embed' : 'id'));
      const path = images.get(attribute?.value);
      if (path) { parts.push({ path }); order.add(path); }
      return;
    }
    if (name === 't') { parts.push(node.textContent); return; }
    if (name === 'tab') { parts.push('\t'); return; }
    if (name === 'br' || name === 'cr') { parts.push('\n'); return; }
    if (name === 'del' || name === 'instrText') return;
    for (let child = node.firstChild; child; child = child.nextSibling) if (child.nodeType === 1) visit(child);
    if (name === 'p') parts.push('\n');
  }
  visit(xmlDocument(xml).documentElement);
  if (!order.size) return null;
  const result = readScans([...order], readings);
  if (result.scanItems) return result;
  const text = parts.map(part => typeof part === 'string' ? part : '\n' + result.get(part.path) + '\n')
    .join('').replace(/\n{3,}/g, '\n\n').trim();
  const emptyScans = [...result.values()].flatMap((value, index) => value ? [] : [index + 1]);
  return { text: checkedScanText(text), ocrCount: order.size, ...(emptyScans.length && { emptyScans }) };
}
