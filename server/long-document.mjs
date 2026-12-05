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
export function documentPlan(text) {
  return { hash: createHash('sha256').update(text).digest('hex'), totalCharacters: text.length,
    totalParts: documentParts(text).length, summaries: [], analyses: [], phase: 'summary', completedParts: 0, processedCharacters: 0 };
}
export function partContext(text, parts, indexes) {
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
  const ordered = [...selected].sort((a,b) => a-b);
  return { document: ordered.map(i => `\n[Часть ${i+1}, символы ${parts[i].start+1}–${parts[i].end}]\n` + text.slice(Math.max(0, parts[i].start-1000), Math.min(text.length, parts[i].end+1000))).join('\n'), partIndexes: ordered,
    unresolvedReferences: graph.unresolved.filter(r => nodes.has(r.from)) };
}
export function assertInputCapacity(system, payload) {
  // Conservative input budget; model/provider rejection still leaves an incomplete run.
  if (system.length + JSON.stringify(payload).length > 180_000) throw fail('Связанные части, источники и методика превышают бюджет одного запроса. Текст не обрезан, проверка не завершена. Уменьшите набор источников или уточните ссылки документа.', 422);
}
export function mergeAnalyses(analyses) {
  const findings = [...new Map(analyses.flatMap(a => a.findings).map(f => [JSON.stringify([f.factorId,f.point,f.quote]),f])).values()];
  const coverage = analyses[0].coverage.map(row => {
    const rows = analyses.map(a => a.coverage.find(c => c.factorId === row.factorId));
    return { factorId: row.factorId, status: findings.some(f => f.factorId === row.factorId) ? 'finding' : rows.some(r => r.status === 'limited') ? 'limited' : 'none', note: [...new Set(rows.map(r => r.note))].join('\n') };
  });
  return { findings, coverage, limitations: [...new Set(analyses.flatMap(a => a.limitations))] };
}
