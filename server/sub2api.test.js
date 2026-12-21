import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { accountFromInput, credentialError, sameCredentials } from './accounts.js';
import { checkinDisplay, createCheckinService } from './checkin.js';
import { createVaultStore } from './store.js';
import {
  authorizedSub2ApiRequest, readSub2ApiLogs, readSub2ApiSummary, readSub2ApiUsageTotals,
  refreshSub2ApiToken, sub2ApiQuotaPerUnit, submitSub2ApiCheckin
} from './sub2api.js';
import { createOriginRequestGate, requestJson, upstreamDiagnostic } from './upstream.js';
import { buildUsageStatistics, createUsageService, supportsUsage } from './usage.js';

const origin = 'https://sub2api.example';
const date = '2026-12-20';
const month = '2026-12';
const range = { from: Date.parse('2026-12-17T16:00:00Z'), to: Date.parse('2026-12-20T16:00:00Z') };
const ok = data => Response.json({ code: 0, message: 'success', data });
const account = () => accountFromInput({ siteType: 'sub2api', origin, authToken: 'access-private' });
const helpers = (persistVault = async () => true) => ({ gate: createOriginRequestGate({ intervalMs: 0 }), authState: {}, persistVault });

async function vaultFixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'anyrouter-sub2api-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const secret = randomBytes(32).toString('hex');
  return { file: path.join(directory, 'credentials.enc'), secret, store: createVaultStore(directory, secret) };
}

test('existing single and multi-account vaults load with AnyRouter defaults and round-trip alongside encrypted Sub2API credentials', async t => {
  const { file, store, secret } = await vaultFixture(t);
  const legacy = { origin: 'https://anyrouter.top', userId: 123, personalToken: 'personal-private', cookies: { acw_tc: 'cookie-private' } };
  for (const raw of [legacy, { version: 2, activeAccountId: 'a', accounts: [{ ...legacy, id: 'a' }] }]) {
    // Write a pre-migration envelope without going through the new normalizer.
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(secret).digest(), iv);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(raw)), cipher.final()]);
    await writeFile(file, JSON.stringify({ version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: encrypted.toString('base64') }));
    const vault = await store.read();
    const [old] = vault.accounts;
    assert.equal(old.siteType, 'anyrouter');
    assert.equal(old.userId, '123');
    assert.equal(old.id, vault.activeAccountId);
    assert.equal(old.authToken, '');
    assert.equal(old.refreshToken, '');
    assert.equal(old.tokenExpiresAt, null);
    assert.equal(old.credentialsVersion, 0);
    const added = { ...account(), refreshToken: 'refresh-private', tokenExpiresAt: Date.now() + 3600000 };
    await store.write({ ...vault, accounts: [old, added] });
    assert.doesNotMatch(await readFile(file, 'utf8'), /private|authToken|refreshToken/);
    const restored = (await store.read()).accounts;
    assert.deepEqual(restored, [old, added]);
    assert.deepEqual(restored[0].cookies, legacy.cookies);
    assert.equal(restored[0].personalToken, legacy.personalToken);
  }
});

test('legacy session-only edits keep the refresh cookie, and can replace it when moving to another AnyRouter site', () => {
  const legacy = accountFromInput({ personalToken: 'personal-private', userId: '23', cookieText: 'new_api_refresh=legacy; acw_tc=verification' });
  const session = accountFromInput({ clearPersonalToken: true, clearVerificationCookies: true }, legacy);
  assert.deepEqual(session.cookies, { new_api_refresh: 'legacy' });
  assert.equal(credentialError(session), '');
  const edited = accountFromInput({ name: 'session', verificationCookies: { acw_tc: '' } }, session);
  assert.equal(edited.credentialsVersion, session.credentialsVersion);
  const moved = accountFromInput({ origin: 'https://other.example', cookieText: 'new_api_refresh=replaced' }, edited);
  assert.equal(credentialError(moved), '');
  assert.equal(moved.userId, '');
  assert.deepEqual(moved.cookies, { new_api_refresh: 'replaced' });
});

test('manual edits validate the site, preserve blank fields, clear selected credentials and isolate identity changes', () => {
  const input = { siteType: 'sub2api', origin };
  assert.throws(() => accountFromInput({ siteType: 'unsupported' }), /站点类型/);
  for (const invalid of [undefined, '', 'http://insecure.example', 'https://user@site.example', origin + '/path', origin + '?query']) {
    assert.throws(() => accountFromInput({ ...input, origin: invalid, refreshToken: 'refresh-private' }), /HTTPS/);
  }
  assert.throws(() => accountFromInput(input), /Refresh Token 或 Access Token/);
  assert.throws(() => accountFromInput({ ...input, authToken: 'x\ny' }), /格式/);
  assert.match(credentialError(input), /Refresh Token 或 Access Token/);
  const current = { ...account(), userId: '17', refreshToken: 'rotated-private', tokenExpiresAt: 1880000000000,
    summaryCache: { cached: true }, lastSyncError: 'old', checkinHistory: [{ date }], usageHistory: [{ date }] };
  const renamed = accountFromInput({ name: 'Changed', refreshToken: '', authToken: '', checkinSchedule: { time: '01:00', enabled: true } }, current);
  assert.equal(renamed.credentialsVersion, 0);
  assert.equal(renamed.refreshToken, current.refreshToken);
  assert.equal(renamed.tokenExpiresAt, current.tokenExpiresAt);
  assert.equal(renamed.userId, current.userId);
  assert.equal(sameCredentials(renamed, current), true);
  const cleared = accountFromInput({ clearAuthToken: true }, renamed);
  assert.equal(cleared.authToken, '');
  assert.equal(cleared.refreshToken, current.refreshToken);
  assert.equal(cleared.credentialsVersion, 1);
  assert.equal(cleared.summaryCache, null);
  assert.equal(cleared.lastSyncError, '');
  assert.equal(cleared.tokenExpiresAt, null);
  assert.equal(sameCredentials(cleared, current), false);
  assert.throws(() => accountFromInput({ clearRefreshToken: true }, cleared), /Refresh Token/);
  assert.throws(() => accountFromInput({ origin: 'https://other.example' }, current), /Refresh Token/);
  const moved = accountFromInput({ origin: 'https://other.example', refreshToken: 'other-private' }, current);
  assert.equal(moved.userId, '');
  assert.equal(moved.authToken, '');
  assert.deepEqual(moved.checkinHistory, []);
  const legacy = accountFromInput({ siteType: 'anyrouter', personalToken: 'personal-private', userId: '17' }, current);
  assert.equal(legacy.refreshToken, '');
  assert.equal(legacy.authToken, '');
  assert.deepEqual(legacy.usageHistory, []);
  assert.equal(accountFromInput({ ...input, authToken: 'new-private' }, legacy).personalToken, '');
});

test('profile, status and calendar project dollar amounts, bind identity and fill a delayed record only in its month', async t => {
  const current = account();
  current.checkinHistory = [{ date, balanceBefore: 44.66923104, balanceAfter: 50.16923104 }];
  const calls = [];
  let saves = 0;
  const options = helpers(async () => { saves++; });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, ...init });
    if (url.pathname.endsWith('/auth/me')) return ok({ id: 17, email: 'a@example.com', status: 'active', balance: 44.66923104 });
    if (url.pathname.endsWith('/status')) return ok({ balance: 50.16923104, enabled: true, checked_in_today: true, check_in_date: date,
      today_reward: 5.5, total_check_in_days: 12, total_reward: 60 });
    if (url.pathname.endsWith('/stats')) return ok({ total_actual_cost: 5.677876756, total_requests: 883, today_requests: 1 });
    return ok({ days: [{ date: '2026-12-18', reward_amount: 5.01234567 }, { date: '2026-12-19', reward_amount: 5.25 }] });
  });
  const summary = await readSub2ApiSummary(current, month, options);
  assert.deepEqual(calls.map(({ url }) => url.pathname), [
    '/api/v1/auth/me', '/api/v1/check-in/status', '/api/v1/check-in/calendar', '/api/v1/usage/dashboard/stats'
  ]);
  assert.deepEqual(calls.map(call => call.headers['x-user-ui-request']), ['1', undefined, undefined, '1']);
  assert.deepEqual([...calls[3].url.searchParams.keys()], ['timezone']);
  for (const { url, method, headers, redirect } of calls) {
    assert.equal(url.searchParams.get('timezone'), 'Asia/Shanghai');
    assert.equal(headers.Authorization, 'Bearer access-private');
    assert.equal(headers['Accept-Language'], 'zh');
    assert.equal(method, 'GET');
    assert.equal(redirect, 'manual');
    assert.equal(headers.Cookie, undefined);
  }
  assert.equal(calls[2].url.searchParams.get('month'), month);
  assert.equal(current.userId, '17');
  assert.equal(summary.authSource, 'sub2api');
  assert.deepEqual(summary.user, { id: '17', username: 'a@example.com', status: 'active', group: '', quota: 50.16923104,
    usedQuota: 5.677876756, requestCount: 883, quotaPerUnit: 1 });
  assert.equal(summary.checkin.checkedInToday, true);
  assert.equal(summary.checkin.protocol, 'v1');
  assert.equal(summary.checkin.resetHour, 0);
  assert.equal(summary.checkin.cycleDate, date);
  assert.equal(summary.checkin.totalCheckins, 12);
  assert.equal(summary.checkin.checkinCount, 3);
  assert.ok(Math.abs(summary.checkin.totalQuota - 15.76234567) < 1e-12);
  assert.deepEqual(summary.checkin.records.map(item => item.date), [date, '2026-12-19', '2026-12-18']);
  assert.equal(summary.checkin.records[0].balanceBefore, 44.66923104);
  assert.equal(summary.checkin.records[0].balanceAfter, 50.16923104);
  current.summaryCache = await readSub2ApiSummary(current, '2026-11', options);
  assert.deepEqual(current.summaryCache.checkin.records, []);
  assert.equal(current.summaryCache.checkin.totalQuota, 0);
  assert.equal(checkinDisplay(current, date).status, 'confirmed');
  assert.equal(checkinDisplay(current, date).reward, 5.5);
  assert.equal(checkinDisplay(current, '2026-12-21').status, 'waiting');
  assert.equal(saves, 1);
  current.userId = '18';
  await assert.rejects(readSub2ApiSummary(current, month, options), { code: 'UPSTREAM_IDENTITY_MISMATCH' });
  assert.equal(calls.length, 9);
});

const customStatus = {
  user_id: 17, email: 'user-private@example.com', balance: 1103.32855648, period_key: '2026-12-21',
  amount: 50, checked_in: true, can_checkin: false, reset_hour: 12, next_reset_at: '2026-12-22T12:00:00+08:00'
};

test('an HTML 404 selects custom check-in, reuses it across months and keeps usage on v1', async t => {
  const current = account();
  const options = helpers();
  current.checkinHistory = [
    { date, status: 'confirmed', reward: 4, balanceBefore: 90, balanceAfter: 94 },
    { date: '2026-12-19', status: 'pending', reward: 1 },
    { date: '2026-11-30', status: 'confirmed', reward: 3, message: 'detail-private' },
    { date: customStatus.period_key, status: 'confirmed', reward: 0, balanceBefore: 94, balanceAfter: 144 }
  ];
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url.pathname);
    switch (url.pathname) {
      case '/api/v1/auth/me': return ok({ id: 17, email: customStatus.email, balance: 1000 });
      case '/api/v1/check-in/status': return new Response('<html>missing</html>', { status: 404 });
      case '/api/checkin/status':
        assert.equal(url.search, '');
        assert.equal(init.method, 'GET');
        assert.equal(init.headers.Authorization, 'Bearer access-private');
        assert.equal(init.headers['Content-Type'], 'application/json');
        assert.equal(init.headers['x-user-ui-request'], undefined);
        return ok(customStatus);
      case '/api/v1/usage/dashboard/stats': return ok({ total_actual_cost: 235.25, total_requests: 508 });
      case '/api/v1/usage': return ok({ total: 1, items: [{ id: 1, actual_cost: 0.5 }] });
      default: assert.fail(url.pathname);
    }
  });
  current.summaryCache = await readSub2ApiSummary(current, month, options);
  const { user, checkin } = current.summaryCache;
  assert.equal(user.quota, 1103.32855648);
  assert.equal(user.usedQuota, 235.25);
  assert.equal(user.requestCount, 508);
  assert.doesNotMatch(JSON.stringify(current.summaryCache), /private|email|user_id|can_checkin/);
  assert.deepEqual(checkin, {
    available: true, protocol: 'custom-checkin', month, enabled: true, checkedInToday: true,
    cycleDate: '2026-12-21', resetHour: 12, nextResetAt: customStatus.next_reset_at,
    todayRecord: { date: '2026-12-21', reward: 50 }, checkinCount: 2, totalCheckins: null, totalQuota: 54,
    records: [{ ...current.checkinHistory[3], reward: 50 }, current.checkinHistory[0]]
  });
  const november = await readSub2ApiSummary(current, '2026-11', options);
  assert.deepEqual(november.checkin.records, [{ date: '2026-11-30', status: 'confirmed', reward: 3 }]);
  assert.deepEqual(november.checkin.todayRecord, checkin.todayRecord);
  assert.equal(november.checkin.totalQuota, 3);
  const logs = await readSub2ApiLogs(current, { ...range, page: 1, pageSize: 10 }, options);
  assert.equal(logs.records[0].quota, 0.5);
  assert.deepEqual(calls, [
    '/api/v1/auth/me', '/api/v1/check-in/status', '/api/checkin/status', '/api/v1/usage/dashboard/stats',
    '/api/v1/auth/me', '/api/checkin/status', '/api/v1/usage/dashboard/stats', '/api/v1/usage'
  ]);
});

test('a missing v1 calendar falls back to custom and a missing preferred custom API switches back to v1', async t => {
  const current = account();
  const calls = [];
  let custom = true;
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.pathname);
    switch (url.pathname) {
      case '/api/v1/auth/me': return ok({ id: 17, balance: 12 });
      case '/api/v1/check-in/status': return ok({ check_in_date: date, balance: 19 });
      case '/api/v1/check-in/calendar': return custom ? Response.json({ code: 405 }, { status: 405 }) : ok({ days: [] });
      case '/api/checkin/status': return custom ? ok({ period_key: date, can_checkin: true }) : new Response(null, { status: 404 });
      case '/api/v1/usage/dashboard/stats': return ok({});
    }
  });
  current.summaryCache = await readSub2ApiSummary(current, month, helpers());
  assert.equal(current.summaryCache.checkin.protocol, 'custom-checkin');
  assert.equal(current.summaryCache.checkin.resetHour, 0);
  assert.equal(current.summaryCache.checkin.checkedInToday, false);
  assert.equal(current.summaryCache.user.quota, 12);
  custom = false;
  const standard = await readSub2ApiSummary(current, month, helpers());
  assert.equal(standard.checkin.protocol, 'v1');
  assert.equal(standard.user.quota, 19);
  assert.deepEqual(calls.slice(5), ['/api/v1/auth/me', '/api/checkin/status', '/api/v1/check-in/status',
    '/api/v1/check-in/calendar', '/api/v1/usage/dashboard/stats']);
});

test('two missing protocols leave balances, stats, logs and trends available and never submit', async t => {
  const current = account();
  const options = helpers();
  const mock = t.mock.method(globalThis, 'fetch', async url => {
    switch (url.pathname) {
      case '/api/v1/auth/me': return ok({ id: 17, balance: 27.5 });
      case '/api/v1/check-in/status': return Response.json({ code: 404 }, { status: 404 });
      case '/api/checkin/status': return new Response('Not Found', { status: 404 });
      case '/api/v1/usage/dashboard/stats': return ok({ total_actual_cost: 5, total_requests: 2 });
      case '/api/v1/usage': return ok({ total: 2, items: [{ actual_cost: 4 }, { actual_cost: 1 }] });
      case '/api/v1/usage/dashboard/trend': return ok({ trend: [{ date, requests: 2, actual_cost: 5 }] });
      default: assert.fail(url.pathname);
    }
  });
  current.summaryCache = await readSub2ApiSummary(current, month, options);
  const { user, checkin } = current.summaryCache;
  assert.equal(user.quota, 27.5);
  assert.equal(user.usedQuota, 5);
  assert.equal(user.requestCount, 2);
  assert.deepEqual(checkin, { available: false, protocol: 'none', enabled: false, month, resetHour: 0,
    records: [], error: '该 Sub2API 站点未检测到受支持的签到接口' });
  assert.equal((await readSub2ApiLogs(current, { ...range, page: 1, pageSize: 10 }, options)).records.length, 2);
  assert.equal((await readSub2ApiUsageTotals(current, range, options)).days[0].rawQuota, 5e9);
  await assert.rejects(submitSub2ApiCheckin(current, options), { code: 'CHECKIN_UNAVAILABLE' });
  assert.equal(mock.mock.callCount(), 6);
});

test('protocol probing propagates real failures, including a missing refresh endpoint and business 404', async t => {
  let response;
  let currentRevision = true;
  const paths = [];
  t.mock.method(globalThis, 'fetch', async url => {
    paths.push(url.pathname);
    if (url.pathname.endsWith('/auth/me')) return ok({ id: 17, balance: 1 });
    if (url.pathname.endsWith('/auth/refresh')) return new Response('missing', { status: 404 });
    return response();
  });
  for (const [code, reply] of [
    ['UPSTREAM_UNAUTHORIZED', () => new Response(null, { status: 401 })],
    ['UPSTREAM_UNAUTHORIZED', () => Response.json({ code: 401 }, { status: 404 })],
    ['UPSTREAM_FORBIDDEN', () => new Response(null, { status: 403 })],
    ['UPSTREAM_RATE_LIMITED', () => new Response(null, { status: 429 })],
    ['UPSTREAM_UNAVAILABLE', () => new Response(null, { status: 503 })],
    ['UPSTREAM_NETWORK', () => { throw new Error('timeout'); }],
    ['UPSTREAM_NON_JSON', () => new Response('<html>not an API</html>')],
    ['SUB2API_REJECTED', () => Response.json({ code: 404 })],
    ['CREDENTIALS_CHANGED', () => { currentRevision = false; return new Response(null, { status: 404 }); }]
  ]) {
    response = reply;
    paths.length = 0;
    await assert.rejects(readSub2ApiSummary(account(), month, { ...helpers(), isCurrent: () => currentRevision }), { code });
    assert.deepEqual(paths, ['/api/v1/auth/me', '/api/v1/check-in/status']);
  }
  paths.length = 0;
  response = () => Response.json({ code: 401 });
  const current = { ...account(), refreshToken: 'refresh-private', tokenExpiresAt: Date.now() + 3600000 };
  await assert.rejects(readSub2ApiSummary(current, month, helpers()), { code: 'UPSTREAM_NON_JSON' });
  assert.deepEqual(paths, ['/api/v1/auth/me', '/api/v1/check-in/status', '/api/v1/auth/refresh']);
});

test('custom status rejects invalid cycles and amounts and never forwards private error details', async t => {
  const current = { ...account(), summaryCache: { checkin: { protocol: 'custom-checkin' } } };
  let response;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.endsWith('/auth/me')) return ok({ id: 17, balance: 30 });
    if (url.pathname.endsWith('/stats')) return ok({});
    assert.equal(url.pathname, '/api/checkin/status');
    return response;
  });
  const read = () => readSub2ApiSummary(current, month, helpers());
  for (const change of [{ period_key: '2026-02-30' }, { period_key: '2026-1-2' }, { reset_hour: -1 },
    { reset_hour: 24 }, { reset_hour: 1.5 }, { reset_hour: '12' }, { checked_in: 'false' },
    { checked_in: undefined, can_checkin: undefined }, { amount: null }, { amount: -1 }, { amount: 'Infinity' }]) {
    response = ok({ ...customStatus, ...change });
    await assert.rejects(read(), { code: 'UPSTREAM_CHECKIN_SCHEMA' });
  }
  response = ok({ ...customStatus, checked_in: undefined, next_reset_at: customStatus.email });
  const summary = await read();
  assert.equal(summary.checkin.checkedInToday, true);
  assert.doesNotMatch(JSON.stringify(summary), /private/);
  response = Response.json({ code: 409, reason: 'detail-private', message: customStatus.email });
  await assert.rejects(read(), error => {
    assert.equal(error.code, 'SUB2API_REJECTED');
    assert.equal(error.details.upstreamStatus, 200);
    assert.doesNotMatch(error.message + JSON.stringify(upstreamDiagnostic(error)), /private/);
    return true;
  });
});

test('custom POST retries a business 401 once, after rotation, without a body or v1 headers', async t => {
  const current = { ...account(), refreshToken: 'refresh-private', tokenExpiresAt: Date.now() + 3600000,
    summaryCache: { checkin: { protocol: 'custom-checkin' } } };
  const calls = [];
  const options = helpers(async () => { calls.push('persist'); });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.pathname === '/api/v1/auth/refresh') {
      calls.push('refresh');
      assert.deepEqual(JSON.parse(init.body), { refresh_token: 'refresh-private' });
      return ok({ access_token: 'rotated-private', refresh_token: 'new-refresh-private', expires_in: 3600 });
    }
    assert.equal(url.href, origin + '/api/checkin');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert.equal(init.headers['x-user-ui-request'], undefined);
    assert.equal(init.body, undefined);
    calls.push(init.headers.Authorization);
    return calls.length === 1 ? Response.json({ code: 401 }) : ok({ amount: 50 });
  });
  assert.deepEqual(await submitSub2ApiCheckin(current, options), { amount: 50 });
  assert.deepEqual(calls, ['Bearer access-private', 'refresh', 'persist', 'Bearer rotated-private']);
  assert.equal(current.refreshToken, 'new-refresh-private');
});

test('custom success and both 409 variants require a subsequent period confirmation', async t => {
  let response;
  let signed;
  let confirm;
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    switch (url.pathname) {
      case '/api/v1/auth/me': return ok({ id: 17, balance: 90 });
      case '/api/v1/check-in/status': return new Response(null, { status: 404 });
      case '/api/checkin/status': return ok({ ...customStatus, checked_in: signed, can_checkin: !signed, balance: signed ? 140 : 90 });
      case '/api/v1/usage/dashboard/stats': return ok({});
      case '/api/checkin':
        posts++;
        signed = confirm;
        return response;
      default: assert.fail(url.pathname);
    }
  });
  for (const [reply, duplicate, verified] of [
    [ok({ amount: 50 }), false, true], [new Response(null, { status: 409 }), true, true],
    [Response.json({ code: 409, message: '本轮已签到' }), true, true], [Response.json({ code: 409 }), true, false]
  ]) {
    response = reply;
    signed = false;
    confirm = verified;
    const current = account();
    const options = helpers();
    const service = createCheckinService({
      getAccount: () => current, now: () => Date.parse('2026-12-22T09:00:00+08:00'),
      readSummary: async (item, month) => item.summaryCache = await readSub2ApiSummary(item, month, options),
      submit: item => submitSub2ApiCheckin(item, options),
      saveRecord: async (item, record) => { item.checkinHistory = [record]; return true; }
    });
    const result = await service.run(current.id);
    assert.equal(result.status, verified ? 'confirmed' : 'pending');
    assert.equal(result.date, '2026-12-21');
    if (verified) {
      assert.equal(result.reward, 50);
      assert.equal(result.balanceBefore, 90);
      assert.equal(result.balanceAfter, 140);
      assert.equal(result.alreadyCheckedIn, duplicate);
    }
  }
  assert.equal(posts, 4);
});

test('a queued check-in cannot submit after the site resets, even on a 401 retry', async t => {
  const noon = Date.parse('2026-12-22T12:00:00+08:00');
  let now = noon - 1000;
  const current = { ...account(), refreshToken: 'refresh-private', tokenExpiresAt: Date.now() + 3600000 };
  const options = helpers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url.pathname);
    if (url.pathname.endsWith('/auth/refresh')) {
      now = noon;
      return ok({ access_token: 'rotated-private', expires_in: 3600 });
    }
    return Response.json({ code: 401 });
  });
  const service = createCheckinService({
    getAccount: () => current, now: () => now,
    readSummary: async () => {
      current.summaryCache = { user: { quota: 90 }, checkin: { protocol: 'custom-checkin', available: true,
        resetHour: 12, cycleDate: now < noon ? '2026-12-21' : '2026-12-22', checkedInToday: false, records: [] } };
      return current.summaryCache;
    },
    submit: (item, assertCycle) => submitSub2ApiCheckin(item, { ...options, assertCycle }),
    saveRecord: async () => true
  });
  const record = await service.run(current.id);
  assert.equal(record.status, 'failed');
  assert.match(record.message, /已跨过站点签到重置时间/);
  assert.deepEqual(calls, ['/api/checkin', '/api/v1/auth/refresh']);
});

test('UI request headers match the exact allowed paths and subtrees regardless of query parameters', async t => {
  const current = account();
  const options = helpers();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    calls.push(headers['x-user-ui-request']);
    return ok({});
  });
  for (const route of ['/auth/me?x=1', '/usage?page=1', '/usage/dashboard/stats', '/user', '/user/profile?x=1',
    '/keys?page=2', '/groups/available', '/username', '/usages', '/check-in/status?next=/usage']) {
    await authorizedSub2ApiRequest(current, route, options);
  }
  assert.deepEqual(calls, ['1', '1', '1', '1', '1', '1', '1', undefined, undefined, undefined]);
});

test('optional dashboard stats preserve balances and check-ins on failure but propagate rate limits and credential edits', async t => {
  const current = account();
  const options = helpers();
  let isCurrent = true;
  options.isCurrent = () => isCurrent;
  const stats = [
    () => new Response(null, { status: 503 }),
    () => ok({ total_actual_cost: null, total_requests: -1 }),
    () => ok({ total_actual_cost: 0, total_requests: 0 }),
    () => { isCurrent = false; return ok({ total_requests: 5 }); },
    () => new Response(null, { status: 429 })
  ];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.endsWith('/auth/me')) return ok({ id: 17, balance: 15.5 });
    if (url.pathname.endsWith('/status')) return ok({ checked_in_today: true, check_in_date: date, today_reward: 2 });
    if (url.pathname.endsWith('/calendar')) return ok({ days: [] });
    return stats.shift()();
  });
  const read = () => readSub2ApiSummary(current, month, options);
  for (const expected of [null, null, 0]) {
    const { user, checkin } = await read();
    assert.equal(user.quota, 15.5);
    assert.equal(user.usedQuota, expected);
    assert.equal(user.requestCount, expected);
    assert.equal(checkin.checkedInToday, true);
    assert.equal(checkin.totalQuota, 2);
  }
  await assert.rejects(read(), { code: 'CREDENTIALS_CHANGED' });
  isCurrent = true;
  await assert.rejects(read(), { code: 'UPSTREAM_RATE_LIMITED' });
});

test('usage pages retry a 401 with the persisted token, send Beijing dates, and expose only allowed fields', async t => {
  const current = { ...account(), refreshToken: 'refresh-private', tokenExpiresAt: Date.now() + 300000 };
  const calls = [];
  const options = helpers(async () => { calls.push('persist'); });
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    if (url.pathname.endsWith('/auth/refresh')) {
      calls.push('refresh');
      return ok({ access_token: 'rotated-private', refresh_token: 'new-refresh-private', expires_in: 3600 });
    }
    calls.push({ url, headers });
    if (calls.length === 1) return new Response(null, { status: 401 });
    return ok({ total: '883', items: [
      { id: 20305395, model: 'gpt-6.1-sol', inbound_endpoint: '/v1/responses', input_tokens: 265, output_tokens: 1041,
        cache_creation_tokens: 13, cache_read_tokens: 99, actual_cost: 0.000547, total_cost: 0.01094,
        first_token_ms: 2730, duration_ms: 23240, created_at: '2026-12-20T17:02:34+08:00',
        api_key: { name: 'key-private' }, ip_address: '192.0.2.1', user: { email: 'secret@example.com' } },
      { id: 12, model: 'rotated-private', inbound_endpoint: 'secret@example.com', actual_cost: '5.677876756',
        input_tokens: -5, output_tokens: 1.5, cache_read_tokens: -2, created_at: 'bad' },
      { id: 11, model: 'key-private', api_key_name: 'key-private', inbound_endpoint: '192.0.2.1', actual_cost: null },
      { id: 'new-refresh-private', model: 'Bearer secret', actual_cost: -1, total_cost: 4 },
      { actual_cost: 9007200 }
    ] });
  });
  const result = await readSub2ApiLogs(current, { ...range, page: 3, pageSize: 50 }, options);
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.slice(1, 3), ['refresh', 'persist']);
  assert.equal(calls[0].headers.Authorization, 'Bearer access-private');
  assert.equal(calls[3].headers.Authorization, 'Bearer rotated-private');
  for (const { url, headers } of [calls[0], calls[3]]) {
    assert.equal(url.pathname, '/api/v1/usage');
    assert.equal(headers['x-user-ui-request'], '1');
    assert.deepEqual(Object.fromEntries(url.searchParams), { page: '3', page_size: '50', start_date: '2026-12-18',
      end_date: date, sort_by: 'created_at', sort_order: 'desc', timezone: 'Asia/Shanghai' });
  }
  const { records, ...page } = result;
  assert.deepEqual(page, { accountId: current.id, page: 3, pageSize: 50, quotaPerUnit: 1e9, total: 883,
    authSource: 'sub2api', source: 'upstream' });
  assert.deepEqual(records[0], { accountId: current.id, accountName: current.name, id: '20305395', model: 'gpt-6.1-sol',
    endpoint: '/v1/responses', createdAt: '2026-12-20T09:02:34.000Z', quota: 0.000547, rawQuota: 547000,
    promptTokens: 265, completionTokens: 1041, cacheCreationTokens: 13, cacheReadTokens: 99,
    standardCost: 0.01094, firstTokenMs: 2730, durationMs: 23240 });
  assert.equal(records[1].quota, 5.677876756);
  assert.equal(records[1].rawQuota, 5677876756);
  for (const key of ['createdAt', 'promptTokens', 'completionTokens', 'cacheReadTokens']) assert.equal(records[1][key], null);
  for (const record of records.slice(2)) assert.equal(record.rawQuota, null);
  assert.equal(records[3].quota, null);
  assert.doesNotMatch(JSON.stringify(result), /private|secret|192\.0\.2\.1|Bearer/);
});

test('daily trends use paid cost, keep token counts and ignore dates outside the inclusive Beijing interval', async t => {
  const calls = [];
  const current = account();
  const options = helpers();
  t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
    calls.push({ url, headers });
    return ok({ trend: calls.length === 1 ? [
      { date: '2026-12-17', requests: 1, actual_cost: 10 },
      { date: '2026-12-18', requests: 860, actual_cost: 5.677876756, cost: 141.604156,
        input_tokens: 4920000, output_tokens: 415560, cache_read_tokens: 64280000 },
      { date, requests: 1, actual_cost: 1e-9, input_tokens: -5, output_tokens: 0.3 },
      { date: '2026-12-21', requests: 1, actual_cost: 20 }
    ] : [] });
  });
  const result = await readSub2ApiUsageTotals(current, range, options);
  assert.equal(calls[0].url.pathname, '/api/v1/usage/dashboard/trend');
  assert.equal(calls[0].headers['x-user-ui-request'], '1');
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { start_date: '2026-12-18', end_date: date,
    granularity: 'day', timezone: 'Asia/Shanghai' });
  assert.equal(result.quotaPerUnit, 1e9);
  assert.deepEqual(result.days, [
    { date: '2026-12-18', requestCount: 860, rawQuota: 5677876756, promptTokens: 4920000, completionTokens: 415560 },
    { date, requestCount: 1, rawQuota: 1, promptTokens: null, completionTokens: null }
  ]);
  assert.equal(result.days[0].rawQuota / sub2ApiQuotaPerUnit, 5.677876756);
  assert.deepEqual(await readSub2ApiUsageTotals(current, range, options), { quotaPerUnit: 1e9, days: [] });
});

test('malformed usage responses and unsafe totals fail with sanitized errors', async t => {
  const current = account();
  const options = helpers();
  let response;
  t.mock.method(globalThis, 'fetch', async () => Response.json(response));
  const logs = () => readSub2ApiLogs(current, { ...range, page: 1, pageSize: 100 }, options);
  for (const data of [{}, { items: [], total: null }, { items: [], total: 'bad' }, { items: [null], total: 1 }]) {
    response = { code: 0, data };
    await assert.rejects(logs(), { code: 'UPSTREAM_LOG_SCHEMA', status: 502 });
  }
  const valid = { date, requests: 1, actual_cost: 0.000547 };
  for (const trend of [null, [valid, valid], [{ ...valid, date: '2026-02-30' }], [{ ...valid, requests: -1 }],
    [{ ...valid, requests: 0.5 }], ...[null, '', -1, 'NaN', 'Infinity', 9007200].map(actual_cost => [{ ...valid, actual_cost }])]) {
    response = { code: 0, data: { trend } };
    await assert.rejects(readSub2ApiUsageTotals(current, range, options), { code: 'UPSTREAM_USAGE_SCHEMA', status: 502 });
  }
  response = { code: 1001, message: 'private@example.com', reason: 'key-private' };
  await assert.rejects(logs(), error => {
    assert.equal(error.code, 'SUB2API_REJECTED');
    assert.doesNotMatch(error.message + JSON.stringify(upstreamDiagnostic(error)), /private/);
    return true;
  });
});

test('concurrent 401s rotate once and retry only after the new token pair is encrypted on disk', async t => {
  const { store } = await vaultFixture(t);
  const current = { ...account(), refreshToken: 'refresh-private', tokenExpiresAt: Date.now() + 300000 };
  const events = [];
  const options = helpers(async saved => {
    await store.write({ accounts: [saved] });
    events.push('persist');
  });
  const started = Date.now();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.pathname.endsWith('/auth/refresh')) {
      events.push('refresh');
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.Authorization, undefined);
      assert.equal(init.headers['Content-Type'], 'application/json');
      assert.deepEqual(JSON.parse(init.body), { refresh_token: 'refresh-private' });
      return ok({ access_token: 'new-access-private', refresh_token: 'new-refresh-private', expires_in: 3600 });
    }
    if (init.headers.Authorization === 'Bearer access-private') {
      events.push('401');
      return new Response(null, { status: 401 });
    }
    events.push('retry');
    assert.equal(init.headers.Authorization, 'Bearer new-access-private');
    return ok({ id: 17 });
  });
  const results = await Promise.all(['/auth/me', '/check-in/status'].map(route => authorizedSub2ApiRequest(current, route, options)));
  assert.deepEqual(results, [{ id: 17 }, { id: 17 }]);
  assert.deepEqual(events, ['401', '401', 'refresh', 'persist', 'retry', 'retry']);
  const [restored] = (await store.read()).accounts;
  assert.equal(restored.authToken, 'new-access-private');
  assert.equal(restored.refreshToken, 'new-refresh-private');
  assert.ok(restored.tokenExpiresAt >= started + 3600000 && restored.tokenExpiresAt <= Date.now() + 3600000);
  assert.equal(restored.credentialsVersion, 0);
  assert.equal(options.authState.refreshPromise, null);
});

test('refresh within 30 seconds of expiry, keep an unrotated refresh token, and stop after one unauthorized retry', async t => {
  const current = { ...account(), refreshToken: 'refresh-private', tokenExpiresAt: Date.now() + 29000 };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url.pathname);
    return url.pathname.endsWith('/auth/refresh') ? ok({ access_token: 'new-access', expires_in: 3600 }) : new Response('', { status: 401 });
  });
  await assert.rejects(authorizedSub2ApiRequest(current, '/auth/me', helpers()), { status: 401 });
  assert.deepEqual(calls, ['/api/v1/auth/refresh', '/api/v1/auth/me', '/api/v1/auth/refresh', '/api/v1/auth/me']);
  assert.equal(current.refreshToken, 'refresh-private');
});

test('refresh rejection clears short-lived credentials without echoing secrets, and a stale write aborts the request', async t => {
  const current = { ...account(), refreshToken: 'refresh-private', tokenExpiresAt: 1 };
  for (const status of [401, 403, 200]) {
    current.authToken = 'access-private';
    const options = helpers();
    t.mock.method(globalThis, 'fetch', async () => Response.json({ code: 1001, message: current.authToken, reason: current.refreshToken }, { status }));
    await assert.rejects(refreshSub2ApiToken(current, options), error => {
      assert.match(error.message, /凭据已失效.*Refresh Token/);
      assert.doesNotMatch(error.message + JSON.stringify(upstreamDiagnostic(error)), /private/);
      return true;
    });
    assert.equal(current.authToken, '');
    assert.equal(current.tokenExpiresAt, null);
    assert.equal(options.authState.refreshPromise, null);
    t.mock.restoreAll();
  }
  const mock = t.mock.method(globalThis, 'fetch', async () => ok({ access_token: 'updated-private', expires_in: 3600 }));
  await assert.rejects(authorizedSub2ApiRequest(current, '/auth/me', helpers(async () => false)), { code: 'CREDENTIALS_CHANGED' });
  assert.equal(mock.mock.callCount(), 1);
});

test('business failures, HTTP errors and non-JSON responses are safe, and 429 pauses AnyRouter on the same origin', async t => {
  const current = account();
  const options = helpers();
  const responses = [
    () => Response.json({ code: 1001, message: '签到未开放' }),
    () => Response.json({ code: 1002, reason: 'DISABLED', message: 'access-private' }),
    () => new Response('<html>access-private</html>'),
    () => new Response('access-private', { status: 503 }),
    () => { throw new Error('access-private'); },
    () => new Response('access-private', { status: 429, headers: { 'Retry-After': '120' } })
  ];
  const mock = t.mock.method(globalThis, 'fetch', async () => responses.shift()());
  const read = () => authorizedSub2ApiRequest(current, '/auth/me', options);
  await assert.rejects(read(), /签到未开放.*1001/);
  await assert.rejects(read(), error => {
    assert.equal(error.code, 'SUB2API_REJECTED');
    assert.equal(error.details.reason, 'DISABLED');
    assert.doesNotMatch(error.message + JSON.stringify(error), /access-private/);
    return true;
  });
  await assert.rejects(read(), { code: 'UPSTREAM_NON_JSON' });
  await assert.rejects(read(), { status: 503 });
  await assert.rejects(read(), { code: 'UPSTREAM_NETWORK' });
  await assert.rejects(read(), error => error.status === 429 && error.details.retryAfterSeconds === 120 && error.details.cooldownSource === 'upstream');
  await assert.rejects(requestJson({ gate: options.gate, vault: { origin, cookies: {} }, route: '/api/status' }),
    error => error.code === 'UPSTREAM_RATE_LIMITED' && error.details.requestSkipped);
  assert.equal(mock.mock.callCount(), 6);
});

test('Beijing scheduled check-in retries a failed verification without a duplicate POST and preserves observed balances', async t => {
  let now = Date.parse('2026-12-19T16:05:00Z');
  const current = { ...account(), checkinSchedule: { enabled: true, time: '00:05' } };
  const options = helpers();
  let checked = false;
  let failOnce = true;
  let posts = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.pathname.endsWith('/auth/me')) return ok({ id: 17, balance: checked ? 55.66923104 : 50.16923104 });
    if (url.pathname.endsWith('/status')) {
      if (checked && failOnce) {
        failOnce = false;
        return new Response('', { status: 503 });
      }
      return ok({ enabled: true, checked_in_today: checked, check_in_date: date, today_reward: 5.5 });
    }
    if (url.pathname.endsWith('/calendar')) return ok({ days: [] });
    if (url.pathname.endsWith('/stats')) return new Response(null, { status: 503 });
    assert.equal(url.pathname, '/api/v1/check-in');
    assert.equal(init.method, 'POST');
    assert.equal(init.body, undefined);
    posts++;
    checked = true;
    return ok({ already_checked_in: false, reward_amount: 5.5 });
  });
  const service = createCheckinService({
    getAccounts: () => [current], getAccount: () => current, now: () => now,
    readSummary: (item, selected) => readSub2ApiSummary(item, selected, options),
    submit: item => submitSub2ApiCheckin(item, options),
    saveRecord: async (item, record) => { item.checkinHistory = [{ ...record }]; return true; }
  });
  assert.equal((await service.tick())[0].value.status, 'failed');
  assert.equal(current.checkinHistory[0].balanceBefore, 50.16923104);
  assert.equal((await service.tick()).length, 0);
  now += 300000;
  const [{ value: record }] = await service.tick();
  assert.equal(record.status, 'confirmed');
  assert.equal(record.source, 'scheduled');
  assert.equal(record.reward, 5.5);
  assert.equal(record.balanceBefore, 50.16923104);
  assert.equal(record.balanceAfter, 55.66923104);
  assert.equal(record.attempts, 2);
  current.checkinHistory = [];
  const existing = await service.run(current.id);
  assert.equal(existing.alreadyCheckedIn, true);
  assert.equal(existing.balanceBefore, null);
  assert.equal(posts, 1);
});

test('scheduled Sub2API trends and legacy logs share the daily, weekly and monthly heatmaps without scanning Sub2API logs', async t => {
  const sub = account();
  const old = { id: 'old', siteType: 'anyrouter' };
  assert.equal(supportsUsage({}), true);
  assert.equal(supportsUsage(old), true);
  assert.equal(supportsUsage(sub), true);
  assert.equal(supportsUsage({ siteType: 'other' }), false);
  const options = helpers();
  let now = Date.parse('2026-12-20T12:00:00+08:00');
  let fail = false;
  const dates = [];
  t.mock.method(globalThis, 'fetch', async url => {
    const start = url.searchParams.get('start_date');
    const end = url.searchParams.get('end_date');
    dates.push([start, end]);
    if (fail) return new Response(null, { status: 503 });
    return ok({ trend: end === date ? [{ date, requests: 2, actual_cost: 5.677876756, input_tokens: 50, output_tokens: 30 }] : [] });
  });
  const service = createUsageService({
    getAccounts: () => [sub, old], getAccount: id => id === old.id ? old : sub,
    clock: () => now,
    readTotals: (item, range) => item === sub ? readSub2ApiUsageTotals(item, range, options) : null,
    readPage: async (item, { from }) => {
      assert.equal(item, old);
      const records = from === Date.parse('2026-12-20T00:00:00+08:00') ? [
        { id: '1', createdAt: '2026-12-20T08:00:00+08:00', rawQuota: 200, promptTokens: 10, completionTokens: 5 }
      ] : [];
      return { records, total: records.length, quotaPerUnit: 100 };
    },
    saveHistory: async (item, days) => {
      const history = new Map((item.usageHistory || []).map(day => [day.date, day]));
      for (const day of days) history.set(day.date, day);
      item.usageHistory = [...history.values()];
      return true;
    }
  });
  assert.equal(service.needsRefresh(sub, [date]), true);
  const results = await service.tick();
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'fulfilled']);
  assert.deepEqual(dates, [['2026-12-01', '2026-12-19'], [date, date]]);
  assert.equal(old.usageHistory.length, 20);
  assert.equal(sub.usageHistory.length, 20);
  assert.equal(sub.usageHistory[0].rawQuota, 0);
  assert.equal(sub.usageHistory[0].quotaPerUnit, 1e9);
  assert.equal(service.needsRefresh(sub, [date]), false);
  const stats = buildUsageStatistics([sub, old], { from: '2026-12-18', to: date, date, now });
  assert.equal(stats.partial, false);
  assert.equal(stats.accounts[0].today.quota, 5.677876756);
  assert.equal(stats.accounts[1].today.quota, 2);
  for (const row of [...Object.values(stats.summary), ...Object.values(stats.series).map(series => series.at(-1))]) {
    assert.equal(row.quota, 7.677876756);
    assert.equal(row.requestCount, 3);
    assert.equal(row.promptTokens, 60);
    assert.equal(row.completionTokens, 35);
  }
  now += 300000;
  await service.tick();
  assert.deepEqual(dates.slice(2), [['2026-12-19', '2026-12-19'], [date, date]]);
  const saved = sub.usageHistory;
  fail = true;
  await assert.rejects(service.ensure(sub, [date], { force: true }), { code: 'UPSTREAM_UNAVAILABLE' });
  assert.equal(sub.usageHistory, saved);
});
