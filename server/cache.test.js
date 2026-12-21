import assert from 'node:assert/strict';
import test from 'node:test';
import { createReadCache, createSummaryReader, summarySnapshot } from './cache.js';
import { aggregateSummaries } from './data.js';

const month = '2026-12';
const now = Date.parse('2026-12-12T11:00:00+08:00');
function saved(at = now) {
  return {
    id: 'a', name: 'A',
    summaryCache: {
      fetchedAt: new Date(at).toISOString(), user: { quota: 12 },
      checkin: { available: true, month, checkinCount: 1, records: [{ date: '2026-12-01' }] }
    }
  };
}

test('snapshot reads never contact upstream, even for expired or missing accounts', async () => {
  let calls = 0;
  const read = createSummaryReader(async () => { calls += 1; }, () => now);
  const account = saved(now - 300001);
  const view = await read(account, month, 'snapshot');
  assert.equal(view.summary.user.quota, 12);
  assert.equal(view.needsRefresh, true);
  assert.equal((await read({ id: 'new' }, month, 'snapshot')).needsRefresh, true);
  assert.equal(calls, 0);
  assert.equal(account.summaryCache.cached, undefined);
});

test('freshness expires at five minutes, at Beijing midnight and on month changes', () => {
  assert.equal(summarySnapshot(saved(), month, now + 299999).needsRefresh, false);
  assert.equal(summarySnapshot(saved(), month, now + 300000).needsRefresh, true);
  const midnight = Date.parse('2026-12-13T00:00:00+08:00');
  assert.equal(summarySnapshot(saved(midnight - 1000), month, midnight).needsRefresh, true);
  const other = summarySnapshot(saved(), '2026-11', now);
  assert.equal(other.needsRefresh, true);
  assert.deepEqual(other.summary.checkin.records, []);
  assert.equal(other.summary.user.quota, 12);
});

test('a noon reset invalidates a one-second-old snapshot, keeps history and refreshes once', async () => {
  const noon = Date.parse('2026-12-22T12:00:00+08:00');
  const account = saved(noon - 1000);
  const record = { date: '2026-12-21', reward: 50 };
  const checkin = { ...account.summaryCache.checkin, protocol: 'custom-checkin', resetHour: 12,
    cycleDate: record.date, todayRecord: record, checkedInToday: true, records: [record] };
  account.summaryCache.checkin = checkin;
  assert.equal(summarySnapshot(account, month, noon - 1).needsRefresh, false);
  const snapshot = summarySnapshot(account, month, noon);
  assert.equal(snapshot.needsRefresh, true);
  assert.equal(snapshot.summary.checkin.checkedInToday, null);
  assert.equal(snapshot.summary.checkin.todayRecord, null);
  assert.deepEqual(snapshot.summary.checkin.records, [record]);
  assert.equal(account.summaryCache.checkin.checkedInToday, true);
  assert.equal(aggregateSummaries([snapshot], month).checkin.checkedInAccountCount, 0);

  // A status fetched before noon may be followed by a slower stats request finishing after noon.
  account.summaryCache.fetchedAt = new Date(noon).toISOString();
  assert.equal(summarySnapshot(account, month, noon).needsRefresh, true);
  let reads = 0;
  const read = createSummaryReader(async item => {
    reads++;
    item.summaryCache.checkin = { ...checkin, cycleDate: '2026-12-22', checkedInToday: false, todayRecord: null };
    return item.summaryCache;
  }, () => noon);
  assert.equal((await read(account, month)).summary.checkin.checkedInToday, false);
  assert.equal((await read(account, month)).needsRefresh, false);
  assert.equal(reads, 1);
});

test('Beijing midnight still invalidates the balance while retaining an active noon cycle', () => {
  const midnight = Date.parse('2026-12-22T00:00:00+08:00');
  const account = saved(midnight - 1000);
  Object.assign(account.summaryCache.checkin, { protocol: 'custom-checkin', resetHour: 12,
    cycleDate: '2026-12-21', checkedInToday: true });
  const snapshot = summarySnapshot(account, month, midnight);
  assert.equal(snapshot.needsRefresh, true);
  assert.equal(snapshot.summary.checkin.checkedInToday, true);
});

test('accounts without a check-in API remain healthy in the balance aggregate', () => {
  const account = saved();
  account.summaryCache.checkin = { available: false, enabled: false, protocol: 'none', month, records: [], error: '未检测到签到接口' };
  const snapshot = summarySnapshot(account, month, now);
  assert.equal(snapshot.needsRefresh, false);
  const result = aggregateSummaries([snapshot], month);
  assert.equal(result.partial, false);
  assert.deepEqual(result.issues, []);
  assert.equal(result.user.quota, 12);
  assert.equal(result.checkin.accountCount, 0);
});

test('cached check-in records reflect the locally confirmed balance without another upstream read', () => {
  const account = saved();
  account.checkinHistory = [{ date: '2026-12-01', status: 'confirmed', balanceBefore: 5, balanceAfter: 12 }];
  const { summary } = summarySnapshot(account, month, now);
  assert.equal(summary.checkin.records[0].balanceAfter, 12);
  assert.equal(account.summaryCache.checkin.records[0].balanceAfter, undefined);
});

test('concurrent dashboard and manual reads share work only for the same account revision and month', async () => {
  const calls = [];
  const read = createSummaryReader(async (account, selected) => {
    calls.push(selected);
    return account.summaryCache;
  }, () => now);
  const account = saved();
  assert.equal((await read(account, month)).summary.cached, true);
  assert.equal(calls.length, 0);
  await Promise.all([read(account, month, 'force'), read(account, month, 'force')]);
  assert.equal(calls.length, 1);
  const expired = saved(now - 600000);
  await Promise.all([read(expired, month), read(expired, month, 'force'), read(expired, '2026-11'), read({ ...expired }, month)]);
  assert.deepEqual(calls, [month, month, '2026-11', month]);
});

test('failed refresh keeps the original snapshot timestamp and observes retry time', () => {
  const account = { ...saved(now - 600000), lastSyncError: 'limited', lastSyncFailedAt: new Date(now).toISOString(),
    lastSyncDiagnostic: { kind: 'rate-limit', retryAt: new Date(now + 900000).toISOString() } };
  const result = summarySnapshot(account, month, now + 120000);
  assert.equal(result.needsRefresh, false);
  assert.equal(summarySnapshot(account, month, now + 900000).needsRefresh, true);
  const aggregate = aggregateSummaries([result], month);
  assert.equal(aggregate.user.quota, 12);
  assert.equal(aggregate.fetchedAt, account.summaryCache.fetchedAt);
  assert.equal(aggregate.loadedAccountCount, 0);
  assert.equal(aggregate.stale, true);
  assert.equal(aggregate.partial, true);
  assert.equal(aggregate.issues[0].diagnostic.kind, 'rate-limit');
  account.lastSyncDiagnostic = null;
  assert.equal(summarySnapshot(account, month, now + 59000).needsRefresh, false);
  assert.equal(summarySnapshot(account, month, now + 60000).needsRefresh, true);
});

test('bounded read cache coalesces requests, expires, honors force and never saves failures', async () => {
  let time = now;
  let calls = 0;
  const cache = createReadCache({ ttlMs: 100, limit: 1, clock: () => time });
  const load = () => ++calls;
  assert.deepEqual(await Promise.all([cache('a', load), cache('a', load, true)]), [1, 1]);
  assert.equal(await cache('a', load), 1);
  assert.equal(await cache('a', load, true), 2);
  time += 100;
  assert.equal(await cache('a', load), 3);
  assert.equal(await cache('b', load), 4);
  assert.equal(await cache('a', load), 5);
  await assert.rejects(cache('a', () => { throw new Error('unavailable'); }, true), /unavailable/);
  assert.equal(await cache('a', load), 6);
});
