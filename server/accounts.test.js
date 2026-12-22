import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createVaultStore } from './store.js';

// Run the real HTTP routes on an ephemeral port without starting background timers.
async function startApi(t, upstream, now = Date.parse('2026-12-20T12:00:00+08:00')) {
  const directory = await mkdtemp(path.join(tmpdir(), 'anyrouter-api-'));
  const secret = randomBytes(32).toString('hex');
  const password = randomBytes(16).toString('hex');
  const environment = {
    ADMIN_PASSWORD: password, APP_SECRET: secret, ENV_FILE: path.join(directory, 'test.env'), DATA_DIR: directory,
    UPSTREAM_PROXY: '', UPSTREAM_INTERVAL_MS: '1000', HOST: '127.0.0.1', PORT: '0', APP_REVISION: 'test'
  };
  const previous = { ...process.env };
  Object.assign(process.env, environment);
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    for (const key of Object.keys(environment)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    await rm(directory, { recursive: true, force: true });
  });
  const listen = express.application.listen;
  t.mock.method(express.application, 'listen', function (port, host) {
    server = listen.call(this, port, host);
    return server;
  });
  const localFetch = globalThis.fetch;
  t.mock.timers.enable({ apis: ['Date'], now });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    t.mock.timers.tick(1000);
    return upstream(url, init);
  });
  await import(`./index.js?test=${encodeURIComponent(t.name)}`);
  if (!server.listening) await once(server, 'listening');
  const api = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  async function request(route, method = 'GET', input, status = 200) {
    const response = await localFetch(api + route, {
      method, body: JSON.stringify(input), headers: { 'Content-Type': 'application/json', Cookie: cookie }
    });
    if (route === '/login') cookie = response.headers.get('set-cookie').split(';')[0];
    const body = await response.text();
    assert.doesNotMatch(body, /-private|"authToken"|"refreshToken"|"personalToken"/);
    assert.equal(response.status, status, body);
    return JSON.parse(body);
  }
  await request('/login', 'POST', { username: 'admin', password });
  return { request, store: createVaultStore(directory, secret) };
}

test('account routes preserve token rotations, reconcile check-ins and merge usage across sites', { timeout: 20000 }, async t => {
  const origin = 'https://sub2api.example';
  const day = '2026-12-20';
  const ok = data => Response.json({ code: 0, message: 'success', data });
  const rotating = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const oldRequest = Promise.withResolvers();
  const resumeOld = Promise.withResolvers();
  const finalRotation = Promise.withResolvers();
  const resumeFinal = Promise.withResolvers();
  const pendingTrend = Promise.withResolvers();
  const resumeTrend = Promise.withResolvers();
  let signed = false;
  let posts = 0;
  let refreshes = 0;
  let trendState = 'available';
  const logPages = [];
  const latestLogAt = Date.parse('2026-12-20T11:00:00+08:00');
  const subLogs = Array.from({ length: 103 }, (_, index) => ({
    id: 103 - index, model: 'sample', created_at: new Date(latestLogAt - index * 2000).toISOString(),
    actual_cost: index ? 0 : 5.677876756, input_tokens: 10, output_tokens: 5, api_key_name: 'key-private'
  }));
  const anyLog = { id: 1234, model_name: 'legacy', created_at: latestLogAt / 1000 - 1, quota: 200, prompt_tokens: 7, completion_tokens: 3 };
  const unexpected = [];
  const { request, store } = await startApi(t, async (url, init) => {
    if (url.origin === origin) {
      switch (url.pathname) {
        case '/api/v1/auth/refresh': {
          refreshes++;
          const token = JSON.parse(init.body).refresh_token;
          if (token === 'replacement-private') {
            oldRequest.resolve();
            await resumeOld.promise;
            return ok({ access_token: 'stale-private', refresh_token: 'stale-private', expires_in: 3600 });
          }
          if (token === 'latest-private') {
            finalRotation.resolve();
            await resumeFinal.promise;
            return ok({ access_token: 'rotating-private', refresh_token: 'rotated-private', expires_in: 3600 });
          }
          assert.equal(token, `refresh-${refreshes}-private`);
          if (refreshes === 2) {
            rotating.resolve();
            await resume.promise;
          }
          return ok({ access_token: `access-${refreshes}-private`, refresh_token: `refresh-${refreshes + 1}-private`, expires_in: 3600 });
        }
        case '/api/v1/auth/me':
          return ok({ id: 17, username: 'Sample', status: 'active', balance: 45.16923104 });
        case '/api/v1/check-in/status':
          return ok({ balance: signed ? 50.16923104 : 45.16923104, checked_in_today: signed, enabled: true,
            check_in_date: day, today_reward: 5, total_check_in_days: signed ? 1 : 0 });
        case '/api/v1/check-in/calendar': return ok({ days: [] });
        case '/api/v1/usage/dashboard/stats': return ok({ total_actual_cost: 5.677876756, total_requests: 103 });
        case '/api/v1/usage/dashboard/trend':
          if (init.headers.Authorization === 'Bearer access-2-private') return new Response(null, { status: 401 });
          if (trendState === 'pending') {
            pendingTrend.resolve();
            await resumeTrend.promise;
            return ok({ trend: [] });
          }
          if (trendState === 'unavailable') return new Response(null, { status: 503 });
          return ok({ trend: url.searchParams.get('end_date') === day ? [
            { date: day, actual_cost: 5.677876756, requests: 103, input_tokens: 1030, output_tokens: 515 }
          ] : [] });
        case '/api/v1/usage': {
          const page = Number(url.searchParams.get('page'));
          const size = Number(url.searchParams.get('page_size'));
          logPages.push([page, size]);
          return ok({ total: subLogs.length, items: subLogs.slice((page - 1) * size, page * size) });
        }
        case '/api/v1/check-in':
          assert.equal(init.method, 'POST');
          assert.equal(init.body, undefined);
          if (init.headers.Authorization === 'Bearer access-1-private') return new Response(null, { status: 401 });
          assert.equal(init.headers.Authorization, 'Bearer access-2-private');
          posts++;
          signed = true;
          return ok({ already_checked_in: false, reward_amount: 5 });
      }
    } else if (url.origin === 'https://anyrouter.example') {
      switch (url.pathname) {
        case '/api/status': return Response.json({ data: { quota_per_unit: 100 } });
        case '/api/user/self': return Response.json({ data: { id: 23, quota: 125, used_quota: 200, request_count: 1 } });
        case '/api/user/checkin': return Response.json({ data: { enabled: true, stats: { records: [] } } });
        case '/api/log/self': {
          const items = Number(url.searchParams.get('end_timestamp')) >= anyLog.created_at ? [anyLog] : [];
          return Response.json({ data: { total: items.length, items } });
        }
        case '/api/data/self': return Response.json({ data: [] });
      }
    }
    unexpected.push(url.href);
    return new Response('', { status: 404 });
  });
  await request('/accounts', 'POST', { siteType: 'sub2api', origin }, 400);
  const { account } = await request('/accounts', 'POST', { siteType: 'sub2api', origin, refreshToken: 'refresh-1-private' }, 201);
  const route = '/accounts/' + account.id;
  assert.equal(account.siteType, 'sub2api');
  assert.equal(account.hasRefreshToken, true);
  assert.equal(account.hasAuthToken, false);
  const checkin = request(route + '/checkin', 'POST');
  await Promise.race([rotating.promise, checkin.then(() => assert.fail('Expected a refresh during check-in'))]);
  try {
    const edited = await request(route, 'PUT', { name: 'Updated', authToken: '', refreshToken: '', checkinSchedule: { time: '09:30', enabled: true } });
    assert.equal(edited.account.userId, '17');
  } finally { resume.resolve(); }
  const { result } = await checkin;
  assert.equal(result.status, 'confirmed');
  assert.equal(result.balanceBefore, 45.16923104);
  assert.equal(result.balanceAfter, 50.16923104);
  assert.equal(result.reward, 5);
  assert.equal(result.alreadyCheckedIn, false);
  await request(route + '/checkin', 'POST');
  assert.equal(posts, 1);
  assert.equal(refreshes, 2);
  const renamed = await request(route, 'PUT', { name: 'Renamed', authToken: '', refreshToken: '' });
  assert.equal(renamed.account.hasAuthToken, true);
  const [saved] = (await store.read()).accounts;
  assert.equal(saved.checkinHistory[0].balanceAfter, result.balanceAfter);
  assert.equal(saved.checkinSchedule.time, '09:30');
  assert.equal(saved.checkinSchedule.timeZone, 'Asia/Shanghai');
  assert.equal(saved.name, 'Renamed');
  assert.equal(saved.credentialsVersion, 0);
  assert.equal(saved.refreshToken, 'refresh-3-private');
  assert.equal(saved.authToken, 'access-2-private');
  assert.equal(saved.tokenExpiresAt, Date.parse(renamed.account.accessTokenExpiresAt));
  await request('/accounts/active', 'PUT', { accountId: account.id });
  assert.equal((await request('/settings')).siteType, 'sub2api');
  const single = await request('/data/summary?snapshot=true&accountId=' + account.id);
  assert.equal(single.checkin.records[0].balanceAfter, result.balanceAfter);
  assert.equal(single.authSource, 'sub2api');

  const legacy = await request('/accounts', 'POST', { origin: 'https://anyrouter.example', personalToken: 'personal-private', userId: '23' }, 201);
  assert.equal(legacy.account.siteType, 'anyrouter');
  const combined = await request('/refresh', 'POST', {});
  assert.equal(combined.loadedAccountCount, 2);
  assert.equal(combined.user.quota, 51.41923104);
  assert.equal(combined.user.usedQuota, 7.677876756);
  assert.equal(combined.user.requestCount, 104);
  const logs = '/data/logs?from=2026-12-19T16:00:00Z&to=2026-12-20T04:00:00Z';
  const usage = `/data/usage?from=${day}&to=${day}&date=${day}`;
  const mixedLogs = await request(logs);
  assert.equal(mixedLogs.total, 104);
  assert.equal(mixedLogs.accountCount, 2);
  assert.equal(mixedLogs.records.length, 50);
  assert.deepEqual(mixedLogs.records.slice(0, 3).map(row => row.accountId), [account.id, legacy.account.id, account.id]);
  assert.deepEqual(mixedLogs.records.slice(0, 3).map(row => row.quota), [5.677876756, 2, 0]);
  const last = await request(logs + '&page=3');
  assert.deepEqual(last.records.map(row => row.id), ['4', '3', '2', '1']);
  const subLogsPage = await request(logs + '&page=3&accountId=' + account.id);
  assert.equal(subLogsPage.authSource, 'sub2api');
  assert.equal(subLogsPage.total, 103);
  assert.deepEqual(subLogsPage.records.map(row => row.id), ['3', '2', '1']);
  assert.deepEqual(logPages, [[1, 100], [2, 100], [3, 50]]);
  assert.equal((await request(usage + '&snapshot=true')).needsRefresh, true);
  for (const url of [usage, usage + '&snapshot=true']) {
    const mixed = await request(url);
    assert.equal(mixed.accountCount, 2);
    assert.equal(mixed.partial, false);
    assert.deepEqual(mixed.issues, []);
    assert.equal(mixed.summary.today.quota, 7.677876756);
    assert.equal(mixed.summary.range.requestCount, 104);
    assert.equal(mixed.series.weekly[0].promptTokens, 1037);
    assert.equal(mixed.series.monthly[0].completionTokens, 518);
    const sub = await request(url + '&accountId=' + account.id);
    assert.equal(sub.accountCount, 1);
    assert.equal(sub.accounts[0].accountId, account.id);
    assert.equal(sub.summary.selected.quota, 5.677876756);
    assert.deepEqual(sub.issues, []);
  }
  const [restored] = (await store.read()).accounts;
  assert.equal(refreshes, 3);
  assert.equal(restored.credentialsVersion, 0);
  assert.equal(restored.refreshToken, 'refresh-4-private');
  assert.equal(restored.authToken, 'access-3-private');
  assert.equal(restored.usageHistory.at(-1).quotaPerUnit, 1e9);
  assert.equal(restored.usageHistory.at(-1).rawQuota, 5677876756);
  assert.equal(restored.usageHistory.at(-1).requestCount, 103);
  assert.equal(restored.usageHistory.at(-1).promptTokens, 1030);
  assert.equal(restored.usageHistory.at(-1).completionTokens, 515);
  assert.equal(restored.usageHistory[0].rawQuota, 0);
  trendState = 'unavailable';
  const failed = await request(usage + '&refresh=true&accountId=' + account.id);
  assert.equal(failed.partial, true);
  assert.equal(failed.issues[0].diagnostic.code, 'UPSTREAM_UNAVAILABLE');
  assert.equal(failed.summary.today.quota, 5.677876756);
  assert.deepEqual(logPages, [[1, 100], [2, 100], [3, 50]]);
  assert.deepEqual((await store.read()).accounts[0].usageHistory, restored.usageHistory);
  assert.deepEqual(unexpected, []);
  trendState = 'pending';
  const staleUsage = request(usage + '&refresh=true&accountId=' + account.id, 'GET', undefined, 409);
  await Promise.race([pendingTrend.promise, staleUsage.then(() => assert.fail('Expected a pending trend read'))]);
  try {
    const changed = await request(route, 'PUT', { refreshToken: 'replacement-private', clearAuthToken: true });
    assert.equal(changed.account.summary, null);
    assert.equal(changed.account.hasAuthToken, false);
  } finally { resumeTrend.resolve(); }
  assert.equal((await staleUsage).code, 'CREDENTIALS_CHANGED');
  const [edited] = (await store.read()).accounts;
  assert.equal(edited.credentialsVersion, 1);
  assert.deepEqual(edited.usageHistory, restored.usageHistory);
  const pending = request('/refresh', 'POST', { accountId: account.id }, 409);
  await Promise.race([oldRequest.promise, pending.then(() => assert.fail('Expected a pending refresh'))]);
  try {
    await request(route, 'PUT', { refreshToken: 'latest-private' });
  } finally { resumeOld.resolve(); }
  assert.equal((await pending).code, 'CREDENTIALS_CHANGED');
  const [latest] = (await store.read()).accounts;
  assert.equal(latest.refreshToken, 'latest-private');
  assert.equal(latest.summaryCache, null);
  assert.equal(latest.credentialsVersion, 2);
  const refreshing = request('/refresh', 'POST', { accountId: account.id }, 409);
  await Promise.race([finalRotation.promise, refreshing.then(() => assert.fail('Expected one more rotation'))]);
  const manualEdit = request(route, 'PUT', { authToken: 'manual-private', refreshToken: '' });
  // Let the edit reach the server while the upstream request is still pending.
  try { await request('/accounts'); } finally { resumeFinal.resolve(); }
  await manualEdit;
  assert.equal((await refreshing).code, 'CREDENTIALS_CHANGED');
  const [updated] = (await store.read()).accounts;
  assert.equal(updated.authToken, 'manual-private');
  assert.equal(updated.refreshToken, 'rotated-private');
  assert.equal(updated.credentialsVersion, 3);
  assert.equal((await request('/accounts')).accounts.length, 2);
  const removed = await request(route, 'DELETE');
  assert.equal(removed.activeAccountId, '');
  assert.deepEqual(removed.accounts.map(item => item.id), [legacy.account.id]);
});

test('account routes retain observed custom rewards across New Year and skip unsupported check-ins', async t => {
  const noon = Date.parse('2027-01-01T12:00:00+08:00');
  const ok = data => Response.json({ code: 0, data });
  let signed = false;
  let posts = 0;
  const { request, store } = await startApi(t, async url => {
    switch (url.pathname) {
      case '/api/v1/auth/me': return ok({ id: 17, balance: 100 });
      case '/api/v1/usage/dashboard/stats': return ok({ total_actual_cost: 10, total_requests: 50 });
      case '/api/v1/check-in/status': return new Response(null, { status: 404 });
      case '/api/checkin/status':
        if (url.hostname === 'none.example') return new Response(null, { status: 404 });
        return ok({ period_key: Date.now() < noon ? '2026-12-31' : '2027-01-01', reset_hour: 12,
          checked_in: Date.now() < noon || signed, amount: 50, email: 'user-private@example.com', balance: signed ? 150 : 100 });
      case '/api/checkin':
        posts++;
        signed = true;
        return ok({ amount: 50 });
      default: assert.fail(url.pathname);
    }
  }, noon - 120000);
  const add = async origin => (await request('/accounts', 'POST', {
    siteType: 'sub2api', origin, authToken: 'access-private', checkinSchedule: { enabled: true, time: '12:05' }
  }, 201)).account.id;
  const custom = await add('https://custom.example');
  const missing = await add('https://none.example');
  const first = await request('/refresh', 'POST', {});
  assert.equal(first.partial, false);
  assert.equal(first.user.quota, 200);
  assert.equal(first.checkin.accountCount, 1);
  assert.equal(first.checkin.records.length, 0);
  assert.equal(first.accounts[0].todayCheckin.date, '2026-12-31');
  assert.equal(first.accounts[0].todayCheckin.status, 'confirmed');
  assert.equal(first.accounts[0].nextCheckinAt, '2027-01-01T04:05:00.000Z');
  assert.equal(first.accounts[1].lastSyncError, '');
  assert.equal(first.accounts[1].nextCheckinAt, null);
  assert.equal((await request(`/accounts/${missing}/checkin`, 'POST')).result.status, 'unavailable');
  assert.equal(posts, 0);

  t.mock.timers.tick(noon - Date.now());
  const snapshot = await request(`/data/summary?snapshot=true&accountId=${custom}`);
  assert.equal(snapshot.needsRefresh, true);
  assert.equal(snapshot.accounts[0].summary.checkin.checkedInToday, null);
  assert.equal(snapshot.accounts[0].todayCheckin.status, 'waiting');
  const { result } = await request(`/accounts/${custom}/checkin`, 'POST');
  assert.equal(result.date, '2027-01-01');
  assert.equal(result.status, 'confirmed');
  assert.equal(posts, 1);
  const december = await request('/refresh', 'POST', { accountId: custom, month: '2026-12' });
  assert.deepEqual(december.checkin.records.map(item => item.date), ['2026-12-31']);
  assert.equal(december.checkin.totalQuota, 50);
  assert.equal(december.accounts[0].todayCheckin.date, '2027-01-01');
  const [saved, unsupported] = (await store.read()).accounts;
  assert.deepEqual(saved.checkinHistory.map(item => item.date), ['2027-01-01', '2026-12-31']);
  assert.equal(saved.checkinHistory[0].balanceBefore, 100);
  assert.equal(saved.checkinHistory[0].balanceAfter, 150);
  assert.equal(saved.checkinHistory[1].source, 'sync');
  assert.deepEqual(unsupported.checkinHistory, []);
  assert.doesNotMatch(JSON.stringify(saved.summaryCache), /user-private/);
});
