import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyUpstreamResponse, createOriginRequestGate, requestJson, retryAfterSeconds, upstreamDiagnostic } from './upstream.js';
import { aggregateSummaries, mergeAccountLogs } from './data.js';

const now = Date.parse('2026-12-05T06:00:00Z');
const url = new URL('https://anyrouter.example/api/user/self?token=must-not-leak');
const account = { id: 'a', name: 'A', origin: url.origin, cookies: { acw_sc__v2: 'private-cookie' } };
const response = (status, text, headers = {}) => new Response(text, { status, headers: { 'content-type': 'text/html', ...headers } });

test('edge HTTP 403 rate limits take precedence over challenge markers and expose only safe diagnostics', () => {
  const error = classifyUpstreamResponse(response(403, '', { server: 'ESA', 'x-tengine-error': 'denied by http_ratelimit' }),
    '<html>noCaptcha token=secret-cookie</html>', url, now);
  assert.equal(error.code, 'UPSTREAM_RATE_LIMITED');
  assert.equal(error.status, 429);
  assert.equal(error.details.upstreamStatus, 403);
  assert.equal(error.details.edgeRule, 'denied by http_ratelimit');
  assert.equal(error.details.endpoint, '/api/user/self');
  assert.equal(error.details.retryAfterSeconds, null);
  assert.equal(error.details.limitThreshold, null);
  assert.equal(error.details.limitScope, null);
  assert.match(error.message, /未提供/);
  assert.doesNotMatch(JSON.stringify(upstreamDiagnostic(error)), /must-not-leak|secret-cookie|<html>/);
});

test('Retry-After accepts seconds and HTTP dates and rejects invalid or overflowing values', () => {
  assert.equal(retryAfterSeconds('120', now), 120);
  assert.equal(retryAfterSeconds('Sat, 05 Dec 2026 06:02:00 GMT', now), 120);
  assert.equal(retryAfterSeconds('Sat, 05 Dec 2026 05:00:00 GMT', now), 0);
  for (const value of ['', '-1', '+1', 'later', '999999999999999999']) assert.equal(retryAfterSeconds(value, now), null);
  const error = classifyUpstreamResponse(response(429, '', { 'retry-after': '120', 'content-type': 'application/json' }), '', url, now);
  assert.equal(error.details.retryAfterSeconds, 120);
});

test('slider, browser JS verification, unknown refusal and unrelated HTML have distinct errors', () => {
  const slider = classifyUpstreamResponse(response(200, ''), '<script>initAliyunCaptcha({});</script><p>拖动滑块</p>', url, now);
  assert.equal(slider.code, 'UPSTREAM_CAPTCHA_REQUIRED');
  assert.equal(slider.details.verificationType, 'slider');
  assert.equal(slider.details.manualVerificationUrl, url.origin);
  assert.match(slider.message, /手动完成验证/);
  const js = classifyUpstreamResponse(response(200, ''), '<script>document.cookie="acw_sc__v2=..."</script>', url, now);
  assert.equal(js.code, 'UPSTREAM_CHALLENGE_FAILED');
  const unknown = classifyUpstreamResponse(response(403, ''), '<title>403 Forbidden</title>', url, now);
  assert.equal(unknown.code, 'UPSTREAM_FORBIDDEN');
  assert.match(unknown.message, /不能据此判断/);
  assert.equal(classifyUpstreamResponse(response(200, ''), '<h1>Maintenance</h1>', url, now).code, 'UPSTREAM_NON_JSON');
  assert.equal(classifyUpstreamResponse(response(403, ''), '<p>Too many requests</p>', url, now).code, 'UPSTREAM_RATE_LIMITED');
});

test('same-origin requests serialize and space starts while other origins remain independent', async () => {
  let time = now;
  let finish;
  const blocked = new Promise(resolve => { finish = resolve; });
  const calls = [];
  const gate = createOriginRequestGate({ clock: () => time, wait: async delay => { time += delay; } });
  const first = gate.run(url.origin, async () => { calls.push(time); await blocked; return 'first'; });
  const second = gate.run(url.origin, async () => { calls.push(time); return 'second'; });
  assert.equal(await gate.run('https://other.example', async () => 'other'), 'other');
  assert.equal(calls.length, 1);
  finish();
  assert.deepEqual(await Promise.all([first, second]), ['first', 'second']);
  assert.equal(calls[1] - calls[0], 1000);
});

test('each retry reserves a full interval before the next queued request', async () => {
  let time = now;
  const starts = [];
  const gate = createOriginRequestGate({ intervalMs: 3000, clock: () => time, wait: async delay => { time += delay; } });
  await Promise.all([
    gate.run(url.origin, async reserveSlot => {
      starts.push(time);
      await reserveSlot();
      starts.push(time);
    }),
    gate.run(url.origin, () => starts.push(time))
  ]);
  assert.deepEqual(starts, [now, now + 3000, now + 6000]);
});

test('rate limits stop queued account requests without contacting upstream until local cooldown expires', async () => {
  let time = now;
  let calls = 0;
  const gate = createOriginRequestGate({ clock: () => time, wait: async delay => { time += delay; } });
  const limited = classifyUpstreamResponse(response(403, '', { 'x-tengine-error': 'denied by http_ratelimit' }), '', url, now);
  const requests = await Promise.allSettled([
    gate.run(url.origin, async () => { calls += 1; throw limited; }),
    gate.run(url.origin, async () => { calls += 1; })
  ]);
  assert.equal(calls, 1);
  assert.equal(requests[0].reason.details.cooldownSource, 'local');
  assert.equal(requests[0].reason.details.retryAt, new Date(now + 15 * 60 * 1000).toISOString());
  assert.equal(requests[1].reason.details.requestSkipped, true);
  assert.equal(await gate.run('https://other.example', async () => 'ok'), 'ok');
  time += 15 * 60 * 1000;
  assert.equal(await gate.run(url.origin, async () => 'recovered'), 'recovered');
});

test('server Retry-After controls cooldown and is not replaced by the default', async () => {
  let time = now;
  const gate = createOriginRequestGate({ intervalMs: 0, clock: () => time });
  const limited = classifyUpstreamResponse(response(429, '', { 'retry-after': '60' }), '', url, now);
  await assert.rejects(gate.run(url.origin, async () => { throw limited; }), error => {
    assert.equal(error.details.cooldownSource, 'upstream');
    assert.equal(error.details.retryAt, new Date(now + 60000).toISOString());
    return true;
  });
  time += 60000;
  assert.equal(await gate.run(url.origin, async () => true), true);
});

test('requestJson classifies 403 and JSON 429, stops during cooldown and never executes slider scripts', async t => {
  for (const makeResponse of [
    () => response(403, '<h1>403</h1>', { 'x-tengine-error': 'denied by http_ratelimit' }),
    () => response(429, '{"success":false}', { 'content-type': 'application/json' })
  ]) {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => { calls += 1; return makeResponse(); });
    const gate = createOriginRequestGate({ intervalMs: 0 });
    const input = { vault: structuredClone(account), persistVault: async () => true, route: '/api/user/self', gate };
    await assert.rejects(requestJson(input), { code: 'UPSTREAM_RATE_LIMITED' });
    await assert.rejects(requestJson(input), error => error.details.requestSkipped === true);
    assert.equal(calls, 1);
    t.mock.restoreAll();
  }
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls += 1; return response(200, '<script>globalThis.sliderExecuted=true;initAliyunCaptcha({});</script>'); });
  await assert.rejects(requestJson({ vault: structuredClone(account), persistVault: async () => true, route: '/api/user/self',
    gate: createOriginRequestGate({ intervalMs: 0 }) }), { code: 'UPSTREAM_CAPTCHA_REQUIRED' });
  assert.equal(calls, 1);
  assert.equal(globalThis.sliderExecuted, undefined);
});

test('successful API reads preserve JSON and response Cookie behavior', async t => {
  let saves = 0;
  const current = structuredClone(account);
  t.mock.method(globalThis, 'fetch', async () => response(200, '{"success":true,"data":{"id":1}}', {
    'content-type': 'application/json', 'set-cookie': 'acw_tc=rotated; Path=/'
  }));
  const data = await requestJson({ vault: current, persistVault: async () => { saves += 1; return true; }, route: '/api/user/self',
    gate: createOriginRequestGate({ intervalMs: 0 }) });
  assert.equal(data.data.id, 1);
  assert.equal(current.cookies.acw_tc, 'rotated');
  assert.equal(saves, 1);
});

test('recognized passive JS challenge keeps its own response cookies for the single retry', async t => {
  const challenge = '0123456789abcdef'.repeat(3).slice(0, 40);
  const mask = 'f'.repeat(40);
  const encoded = Buffer.from(mask).toString('base64').replace(/[a-zA-Z]/g, character =>
    character === character.toLowerCase() ? character.toUpperCase() : character.toLowerCase());
  const html = `<script>var positions=[${Array.from({ length: 40 }, (_, index) => index + 1)}];var arg1='${challenge}';var mask='${encoded}';document.cookie='acw_sc__v2';</script>`;
  const current = structuredClone(account);
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    calls += 1;
    if (calls === 1) return response(200, html, { 'set-cookie': 'acw_tc=challenge-response; Path=/' });
    assert.match(options.headers.Cookie, /acw_tc=challenge-response/);
    assert.doesNotMatch(options.headers.Cookie, /acw_sc__v2=private-cookie/);
    return response(200, '{"success":true}', { 'content-type': 'application/json' });
  });
  assert.equal((await requestJson({ vault: current, persistVault: async () => true, route: '/api/user/self',
    gate: createOriginRequestGate({ intervalMs: 0 }) })).success, true);
  assert.equal(calls, 2);
});

test('account summaries and merged log errors preserve structured restriction diagnostics', async () => {
  const error = classifyUpstreamResponse(response(403, '', { 'x-tengine-error': 'denied by http_ratelimit' }), '', url, now);
  const diagnostic = upstreamDiagnostic(error);
  const summary = aggregateSummaries([{ account, error: error.message, diagnostic }], '2026-12');
  assert.deepEqual(summary.issues[0].diagnostic, diagnostic);
  const logs = await mergeAccountLogs([account], { page: 1, pageSize: 10 }, async () => { throw error; });
  assert.deepEqual(logs.issues[0].diagnostic, diagnostic);
});
