import test from 'node:test';
import assert from 'node:assert/strict';
import { requestProvider, polzaWait } from '../server/providers.mjs';
import { hostedStageSignal, stageLeaseMs } from '../server/run-stages.mjs';
import { readFile } from 'node:fs/promises';
const connection = { provider: 'polza', model: 'test/model' };
const frame = (text, finish, id = 'answer-1') => 'data: ' + JSON.stringify({ id, choices: [{ index: 0, delta: { content: text }, finish_reason: finish }] }) + '\n\n';
function stream(chunks) {
  return async () => new Response(new ReadableStream({
    async start(controller) {
      for (const [ms, value] of chunks) {
        await new Promise(resolve => setTimeout(resolve, ms));
        controller.enqueue(new TextEncoder().encode(value));
      }
      controller.close();
    }
  }), { headers: { 'content-type': 'text/event-stream' } });
}
const call = options => requestProvider(connection, 'fake-key', 'system', {}, { stream: true, ...options });
test('continued text outlives first-text limit but stays within total budget', async () => {
  const result = await call({ waitLimits: { firstTextMs: 100, idleMs: 100, totalMs: 1000 }, fetcher: stream([[10, frame('{')], [60, frame('"ok":')], [60, frame('true}', 'stop')]]) });
  assert.equal(result.content, '{"ok":true}');
});
const reasoningFrame = (field, text) => 'data: ' + JSON.stringify({
  id: 'answer-1', choices: [{ index: 0, delta: { [field]: text } }]
}) + '\n\n';

test('Substantive reasoning extends the wait without entering the final answer', async () => {
  const events = [];
  const result = await call({
    waitLimits: { firstTextMs: 100, idleMs: 140, totalMs: 1000 },
    onAttempt: event => events.push(event),
    fetcher: stream([
      [0, reasoningFrame('reasoning', 'служебный текст')],
      [120, reasoningFrame('reasoning_content', 'ещё служебный текст')],
      [20, frame('{"ok":true}', 'stop')]
    ]),
  });
  assert.equal(result.content, '{"ok":true}');
  assert.equal(result.finishReason, 'stop');
  assert.deepEqual(events.filter(e => ['first_reasoning','first_text','transfer_completed'].includes(e.phase)).map(e => e.phase),
    ['first_reasoning','first_text','transfer_completed']);
  assert.ok(!JSON.stringify(events).includes('служебный'));
});

test('Reasoning cannot hide a stalled final answer and does not cause a resend', async () => {
  let calls = 0;
  const events = [];
  const fetcher = stream([[0, frame('{')], [15, reasoningFrame('reasoning', 'служебный')], [100, frame('}', 'stop')]]);
  await assert.rejects(call({
    waitLimits: { idleMs: 55, totalMs: 1000 },
    fetcher: (...args) => { calls++; return fetcher(...args); },
    onAttempt: event => events.push(event),
  }), /Поток ответа ИИ остановился/);
  assert.equal(calls, 1);
  assert.ok(events.some(e => e.code === 'TEXT_IDLE_TIMEOUT'));
});

test('Reasoning alone cannot finish an analysis', async () => {
  const result = await call({ fetcher: stream([[0, reasoningFrame('reasoning_content', 'служебный')], [0, frame('', 'length')]]) });
  assert.equal(result.content, '');
  assert.equal(result.finishReason, 'length');
});

test('heartbeat cannot hide missing first text', async () => {
  await assert.rejects(call({ waitLimits: { firstTextMs: 25 }, fetcher: stream([[5, ': ping\n\n' + frame(' ')], [60, frame('{}', 'stop')]]) }), /первый текст/);
});
test('stalled text is rejected and never retried', async () => {
  let calls = 0;
  const fetcher = stream([[1, frame('{')], [70, frame('}', 'stop')]]);
  await assert.rejects(call({ waitLimits: { idleMs: 25 }, fetcher: (...args) => { calls++; return fetcher(...args); } }), /остановился/);
  assert.equal(calls, 1);
});
test('total budget cannot be extended by continuing text', async () => {
  await assert.rejects(call({ waitLimits: { firstTextMs: 100, idleMs: 100, totalMs: 30 }, fetcher: stream([[5, frame('{')], [60, frame('}', 'stop')]]) }), /общее время/);
});
test('mixed response IDs and early end markers do not produce a conclusion', async () => {
  await assert.rejects(call({ fetcher: stream([[0, frame('{')], [0, frame('}', 'stop', 'other-answer')]]) }), /Идентификатор/);
  const result = await call({ fetcher: stream([[0, frame('{}') + 'data: [DONE]\n\n']]) });
  assert.notEqual(result.finishReason, 'stop');
});
const deepSeekOnPolza = { provider:'polza', model:'deepseek/deepseek-v4.1-flash-1017' };

test('Polza DeepSeek waits for complete JSON beyond the stream deadlines', async () => {
  const events = [];
  let calls = 0;
  const response = { id:'gen_test_complete', choices:[{message:{content:'{"ok":true}'},finish_reason:'stop'}] };
  const fetcher = async (_url, request) => {
    calls++;
    assert.equal(JSON.parse(request.body).stream, false);
    await new Promise(resolve => setTimeout(resolve, 70));
    return Response.json(response);
  };
  const result = await requestProvider(deepSeekOnPolza, 'fake-key', 'system', {}, {
    stream:true, fetcher, onAttempt:event => events.push(event),
    waitLimits:{ firstTextMs:20, idleMs:25, totalMs:1000 },
  });
  assert.equal(result.content, '{"ok":true}');
  assert.equal(result.finishReason, 'stop');
  assert.equal(calls, 1);
  assert.ok(events.some(e => e.phase==='transfer_completed' && e.providerRequestId==='gen_test_complete'));
});

test('Complete-response mode observes the total deadline and never resends after a gateway timeout', async () => {
  let calls = 0;
  const run = fetcher => requestProvider(deepSeekOnPolza, 'fake-key', 'system', {}, {
    stream:true, waitLimits:{ totalMs:30 }, fetcher:(...args) => { calls++; return fetcher(...args); },
  });
  await assert.rejects(run(() => new Promise(()=>{})), /Превышено общее время/);
  assert.equal(calls, 1);
  await assert.rejects(run(async () => new Response('', {status:504})), /API временно недоступен/);
  assert.equal(calls, 2);
});

test('cancellation stops waiting without retry', async () => {
  const controller = new AbortController(); let calls = 0;
  const pending = call({ signal: controller.signal, fetcher: () => { calls++; return new Promise(() => {}); } });
  controller.abort(new Error('cancelled'));
  await assert.rejects(pending, /cancelled/); assert.equal(calls, 1);
});
test('A complete Polza DeepSeek response can arrive after four minutes by default', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] });
  const resultPromise = requestProvider(deepSeekOnPolza, 'fake-key', 'system', {}, {
    stream:true,
    fetcher:async () => {
      await new Promise(resolve => setTimeout(resolve, 245000));
      return Response.json({choices:[{message:{content:'{"ok":true}'},finish_reason:'stop'}]});
    },
  });
  const resultAssertion = assert.doesNotReject(async () => assert.equal((await resultPromise).content, '{"ok":true}'));
  t.mock.timers.tick(245000);
  await resultAssertion;
});

test('Hosted analysis derives its deadline from the Vercel invocation and reserves time to save', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const cancellation = new AbortController();
  assert.equal(stageLeaseMs, config.functions['api/index.mjs'].maxDuration * 1000);
  assert.ok(polzaWait.totalMs < stageLeaseMs);
  assert.equal(hostedStageSignal(Date.now()+stageLeaseMs, cancellation.signal).aborted, false);
  const expired = hostedStageSignal(Date.now()+1000, cancellation.signal);
  assert.equal(expired.aborted, true);
  assert.equal(expired.reason.name, 'TimeoutError');
  cancellation.abort();
  assert.ok(hostedStageSignal(Date.now()+stageLeaseMs, cancellation.signal).aborted);
});
