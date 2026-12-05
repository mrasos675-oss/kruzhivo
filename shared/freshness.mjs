// Use persisted business events only: opening a card never affects freshness.
export function latestActivity(...dates) {
  return Math.max(0, ...dates.map(value => Date.parse(value)).filter(Number.isFinite));
}
export function caseActivity(c) {
  return latestActivity(c.activityAt, c.createdAt, c.acceptedAt, c.startedAt, c.confirmedAt,
    ...(Array.isArray(c.messages) ? c.messages : []).map(m => m.at),
    ...(c.conclusions || []).flatMap(d => [d.createdAt, d.savedAt, d.confirmedAt]));
}
export function documentActivity(d, cases = []) {
  const runIds = new Set((d.runs || []).map(r => r.id));
  return latestActivity(d.createdAt,
    ...(d.versions || []).map(v => v.createdAt),
    ...(d.runs || []).flatMap(r => [r.createdAt, r.finishedAt,
      ...(r.findings || []).map(f => f.decision?.savedAt)]),
    ...cases.filter(c => runIds.has(c.runId)).map(c => c.activityAt || new Date(caseActivity(c)).toISOString()));
}
export function sortDocumentsByActivity(documents, cases = []) {
  const activity = new Map(documents.map(d => [d, documentActivity(d, cases)]));
  return [...documents].sort((a, b) => activity.get(b) - activity.get(a));
}
