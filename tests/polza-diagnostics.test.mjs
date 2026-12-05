import test from 'node:test';
import assert from 'node:assert/strict';
import { completion } from '../server/engine.mjs';
const connection = { provider: 'polza', model: 'deepseek/test' };
const frame = value => `data: ${JSON.stringify(value)}\n\n`;
const text = frame({ id: 'req-123', choices: [{ delta: { content: '{}' }, finish_reason: 'stop' }] });
const fetcher = async () => new Response(text + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'header-123' } });
test('Polza diagnostics distinguish text, completion, parse and save without credentials', async () => {
  const events = [];
  await completion('JSON', {}, { connection, key: 'secret-key', fetcher, onAttempt: e => events.push(e), onResponse: async () => {} });
  const phases = events.map(e => e.phase);
  for (const phase of ['connection_wait', 'headers_received', 'first_text', 'transfer_completed', 'saving_response', 'response_saved', 'parsing_response', 'response_parsed']) assert.ok(phases.includes(phase), phase);
  assert.ok(events.some(e => e.providerRequestId === 'req-123' && e.attempt === 1));
  assert.ok(!JSON.stringify(events).includes('secret-key'));
});
test('Polza diagnostics identify failure before first text and interrupted text', async () => {
  for (const partial of ['', frame({ choices: [{ delta: { content: '{' } }] })]) {
    const events = [];
    await assert.rejects(completion('JSON', {}, { connection, key: 'secret-key', onAttempt: e => events.push(e), fetcher: async () => new Response(partial, { headers: { 'content-type': 'text/event-stream' } }) }));
    assert.equal(events.at(-1).code, partial ? 'STREAM_INTERRUPTED' : 'FIRST_TEXT_FAILED');
  }
});
test('Polza diagnostics distinguish persistence failure from stream failure', async () => {
  const events = [];
  await assert.rejects(completion('JSON', {}, { connection, key: 'secret-key', fetcher, onAttempt: e => events.push(e), onResponse: async () => { throw Error('disk'); } }));
  assert.equal(events.at(-1).phase, 'response_save_failed');
  assert.ok(!events.some(e => e.phase === 'response_parsed'));
});
