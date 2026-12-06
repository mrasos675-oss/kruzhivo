import { createHash } from 'node:crypto';
import { buildProvisionGraph } from '../shared/provision-graph.mjs';
import { fail } from './files.mjs';

export const PART_CHARACTERS = 32_000;
// Every character belongs to exactly one core part; neighbouring context overlaps.
export function documentParts(text) {
  const parts = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + PART_CHARACTERS, text.length);
    if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1])) end--;
    parts.push({ index: parts.length, start, end, text: text.slice(start, end) });
    start = end;
  }
  return parts;
}
export function documentHalves(text) {
  const midpoint = Math.floor(text.length / 2);
  const boundary = text.indexOf('\n', Math.max(0, midpoint - 500));
  let split = boundary >= 0 && boundary < midpoint + 500 ? boundary + 1 : midpoint;
  if (/[\uD800-\uDBFF]/u.test(text[split - 1])) split--;
  return [
    { index: 0, start: 0, end: split, text: text.slice(0, split) },
    { index: 1, start: split, end: text.length, text: text.slice(split) },
  ];
}

export function documentPlan(text, parts = documentParts(text)) {
  return { hash: createHash('sha256').update(text).digest('hex'), totalCharacters: text.length,
    totalParts: parts.length, summaries: [], analyses: [], phase: 'summary', completedParts: 0, processedCharacters: 0 };
}
export function partContext(text, parts, indexes, fits) {
  const graph = buildProvisionGraph(text);
  const selected = new Set(indexes);
  const nodes = new Set(graph.nodes.filter(n => { if(!n.text)return false; const offset=text.indexOf(n.text); return indexes.some(i => offset < parts[i].end && offset+n.text.length > parts[i].start); }).map(n => n.id));
  const linked = new Set();
  // Follow outgoing and incoming explicit references, including chains.
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of graph.edges) if (nodes.has(edge.from) || nodes.has(edge.to)) {
      for (const id of [edge.from, edge.to]) { linked.add(id); if (!nodes.has(id)) { nodes.add(id); changed = true; } }
    }
  }
  for (const node of graph.nodes.filter(n => n.text && linked.has(n.id))) {
    let offset = text.indexOf(node.text);
    while (offset >= 0) {
      for (const part of parts) if (part.start < offset + node.text.length && part.end > offset) selected.add(part.index);
      offset = text.indexOf(node.text, offset + 1);
    }
  }
  const unresolvedReferences = graph.unresolved.filter(r => nodes.has(r.from));
  function render(included) {
    const ordered = [...included].sort((a,b) => a-b);
    const ranges = [];
    for (const index of ordered) {
      const last = ranges.at(-1);
      if (last && last.to + 1 === index) last.to = index;
      else ranges.push({from:index,to:index});
    }
    const document = ranges.map(({from,to}) => {
      const start = Math.max(0,parts[from].start-1000);
      const end = Math.min(text.length,parts[to].end+1000);
      const label = from === to ? `Часть ${from+1}` : `Части ${from+1}–${to+1}`;
      return `\n[${label}, символы ${start+1}–${end}]\n` + text.slice(start,end);
    }).join('\n');
    const omitted = [...selected].filter(index => !included.has(index)).sort((a,b) => a-b);
    return { document, partIndexes:ordered, unresolvedReferences, ...(omitted.length && { omittedPartIndexes:omitted }) };
  }

  const full = render(selected);
  if (!fits || fits(full)) return full;
  const included = new Set(indexes);
  let result = render(included);
  const distance = index => Math.min(...indexes.map(primary => Math.abs(primary-index)));
  const optional = (result.omittedPartIndexes || []).toSorted((a,b) => distance(a)-distance(b) || a-b);
  for (const index of optional) {
    included.add(index);
    const candidate = render(included);
    if (fits(candidate)) result = candidate;
    else included.delete(index);
  }
  return result;
}

export function fitsInputCapacity(system, payload) {
  return system.length + JSON.stringify(payload).length <= 180_000;
}
export function assertInputCapacity(system, payload) {
  // A genuinely oversized required input must be reported before any provider request.
  if (!fitsInputCapacity(system,payload)) throw fail('Связанные части, источники и методика превышают бюджет одного запроса. Текст не обрезан, проверка не завершена. Уменьшите набор источников или уточните ссылки документа.', 422);
}
export function mergeAnalyses(analyses) {
  const findings = [...new Map(analyses.flatMap(a => a.findings).map(f => [JSON.stringify([f.factorId,f.point,f.quote]),f])).values()];
  const coverage = analyses[0].coverage.map(row => {
    const rows = analyses.map(a => a.coverage.find(c => c.factorId === row.factorId));
    return { factorId: row.factorId, status: findings.some(f => f.factorId === row.factorId) ? 'finding' : rows.some(r => r.status === 'limited') ? 'limited' : 'none', note: [...new Set(rows.map(r => r.note))].join('\n') };
  });
  return { findings, coverage, limitations: [...new Set(analyses.flatMap(a => a.limitations))] };
}
