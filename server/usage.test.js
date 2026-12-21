import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVaultStore } from './store.js';
import { buildUsageStatistics, createUsageService, requiredUsageDates, usageDates, usageDateStart, usagePeriodStart } from './usage.js';

const now = Date.parse('2026-12-05T12:00:00+08:00');
function request(id, date, rawQuota = 100) {
  return { id: String(id), createdAt: `${date}T10:00:00+08:00`, rawQuota, promptTokens: 10, completionTokens: 5 };
}
function fixture(records, options = {}) {
  const account = { id: 'a', name: 'A', usageHistory: [] };
  let calls = 0;
  const service = createUsageService({
    getAccounts: () => [account], getAccount: () => account, clock: () => now,
    readPage: async (current, { page, pageSize, from, to }) => {
      calls += 1;
      const selected = records.filter(record => Date.parse(record.createdAt) >= from && Date.parse(record.createdAt) < to);
      return { total: selected.length, quotaPerUnit: 100, records: selected.slice((page - 1) * pageSize, page * pageSize) };
    },
    saveHistory: async (current, days, updatedAt) => {
      const history = new Map(current.usageHistory.map(day => [day.date, day]));
      for (const day of days) history.set(day.date, day);
      current.usageHistory = [...history.values()];
      current.usageUpdatedAt = updatedAt;
      return true;
    },
    ...options
  });
  return { service, account, calls: () => calls };
}

test('usage dates use Beijing midnight and Monday weeks across calendar months', () => {
  assert.equal(usageDateStart('2026-12-01'), Date.parse('2026-11-30T16:00:00Z'));
  assert.equal(usagePeriodStart('2026-12-06', 'weekly'), '2026-11-30');
  assert.equal(usagePeriodStart('2027-01-03', 'weekly'), '2026-12-28');
  assert.deepEqual(usageDates('2026-11-30', '2026-12-02'), ['2026-11-30', '2026-12-01', '2026-12-02']);
  assert.throws(() => usageDateStart('2026-02-30'), /日期无效/);
  assert.throws(() => usageDates('2026-12-02', '2026-12-01'), /开始日期/);
});

test('usage collection reads every page, validates the snapshot and retains zero-use days', async () => {
  const records = Array.from({ length: 130 }, (_, index) => request(index, '2026-12-01'));
  const { service, account, calls } = fixture(records);
  await service.ensure(account, ['2026-12-01', '2026-12-02']);
  assert.equal(calls(), 3);
  assert.equal(account.usageHistory[0].rawQuota, 13000);
  assert.equal(account.usageHistory[0].requestCount, 130);
  assert.equal(account.usageHistory[0].promptTokens, 1300);
  assert.equal(account.usageHistory[1].rawQuota, 0);
  assert.equal(account.usageHistory[1].complete, true);
});

test('the first midnight snapshot records zero without sending an inverted timestamp range', async () => {
  const midnight = Date.parse('2026-12-05T00:00:00+08:00');
  const { service, account } = fixture([], {
    clock: () => midnight,
    readPage: async (current, { from, to }) => {
      assert.ok(to > from);
      return { total: 0, records: [], quotaPerUnit: 100 };
    }
  });
  await service.ensure(account, ['2026-12-05']);
  assert.equal(account.usageHistory[0].rawQuota, 0);
  assert.equal(account.usageHistory[0].requestCount, 0);
  assert.equal(account.usageHistory[0].complete, false);
});

test('concurrent requests reuse cached daily totals and forced refresh replaces totals', async () => {
  const records = [request(1, '2026-12-01')];
  const { service, account, calls } = fixture(records);
  await Promise.all([service.ensure(account, ['2026-12-01']), service.ensure(account, ['2026-12-01'])]);
  assert.equal(calls(), 1);
  records.push(request(2, '2026-12-01', 300));
  await Promise.all([service.ensure(account, ['2026-12-01'], { force: true }), service.ensure(account, ['2026-12-01'], { force: true })]);
  assert.equal(calls(), 2);
  assert.equal(account.usageHistory[0].rawQuota, 400);
  assert.equal(account.usageHistory[0].requestCount, 2);
  assert.equal(account.usageHistory.length, 1);
  await service.waitForIdle();
});

test('Sub2API uses the usage scale at Beijing midnight with or without a dollar balance snapshot', async () => {
  const midnight = Date.parse('2027-01-01T00:00:00.100+08:00');
  const { service, account, calls } = fixture([], {
    clock: () => midnight,
    readTotals: async (current, range) => {
      assert.equal(range.from, usageDateStart('2026-12-31'));
      assert.equal(range.to, usageDateStart('2027-01-01'));
      return { quotaPerUnit: 1e9, days: [] };
    }
  });
  account.siteType = 'sub2api';
  const [result] = await service.tick();
  assert.equal(result.status, 'fulfilled');
  assert.deepEqual(account.usageHistory.map(day => day.date), ['2026-12-31', '2027-01-01']);
  assert.equal(account.usageHistory[1].quotaPerUnit, 1e9);
  account.summaryCache = { user: { quotaPerUnit: 1 } };
  await service.ensure(account, ['2027-01-01'], { force: true });
  assert.equal(account.usageHistory[1].rawQuota, 0);
  assert.equal(account.usageHistory[1].quotaPerUnit, 1e9);
  assert.equal(calls(), 0);
});

test('token counts distinguish empty days from unavailable fields in per-account and mixed aggregates', () => {
  const options = { from: '2026-12-01', to: '2026-12-05', date: '2026-12-02', now };
  const accounts = ['anyrouter', 'sub2api'].map(siteType => ({
    id: siteType, siteType, usageHistory: requiredUsageDates(options).map(date => ({
      date, quotaPerUnit: 100, rawQuota: 0, requestCount: 0, promptTokens: 0, completionTokens: 0
    }))
  }));
  const [any, sub] = accounts.map(account => account.usageHistory.find(row => row.date === options.date));
  Object.assign(any, { requestCount: 1, promptTokens: null, completionTokens: null });
  Object.assign(sub, { requestCount: 1, promptTokens: 24, completionTokens: 0 });
  const result = buildUsageStatistics(accounts, options);
  assert.equal(result.partial, false);
  assert.equal(result.accounts[0].range.promptTokens, null);
  assert.equal(result.accounts[0].range.promptTokensPartial, true);
  assert.equal(result.accounts[1].range.promptTokens, 24);
  assert.equal(result.accounts[1].range.completionTokens, 0);
  assert.equal(result.summary.today.promptTokens, 0);
  assert.equal(result.summary.range.promptTokens, 24);
  assert.equal(result.series.weekly[0].promptTokensPartial, true);
  assert.equal(result.series.monthly[0].completionTokensPartial, true);
});

test('usage snapshot detects missing and expired days without starting any collection', async () => {
  let time = now;
  const { service, account, calls } = fixture([], { clock: () => time });
  const today = ['2026-12-05'];
  assert.equal(service.needsRefresh(account, today), true);
  assert.equal(calls(), 0);
  await service.ensure(account, today);
  assert.equal(service.needsRefresh(account, today), false);
  time += 300000;
  assert.equal(service.needsRefresh(account, today), true);
  assert.equal(calls(), 1);
});

test('lagging totals reuse the first log page but still recheck multi-page results', async () => {
  const records = Array.from({ length: 101 }, (_, index) => request(index, '2026-12-01'));
  const { service, account, calls } = fixture(records, {
    readTotals: async (account, range, firstPage) => {
      assert.equal((await firstPage()).total, 101);
      return null;
    }
  });
  await service.ensure(account, ['2026-12-01']);
  assert.equal(calls(), 3);
  assert.equal(account.usageHistory[0].requestCount, 101);
});

test('validated upstream daily aggregates bypass log scanning and preserve empty days', async () => {
  const { service, account, calls } = fixture([], {
    readTotals: async () => ({ quotaPerUnit: 100, days: [
      { date: '2026-12-01', rawQuota: 13000, requestCount: 130, promptTokens: null, completionTokens: null }
    ] })
  });
  await service.ensure(account, ['2026-12-01', '2026-12-02']);
  assert.equal(calls(), 0);
  assert.equal(account.usageHistory[0].requestCount, 130);
  assert.equal(account.usageHistory[0].quotaPerUnit, 100);
  assert.equal(account.usageHistory[1].rawQuota, 0);
  assert.equal(account.usageHistory[1].complete, true);
});

test('background recording backfills missed dates and refreshes the previous day', async () => {
  const { service, account } = fixture([request(1, '2026-12-04')]);
  account.usageHistory = [{ date: '2026-12-01', rawQuota: 0, requestCount: 0, quotaPerUnit: 100,
    updatedAt: '2026-12-01T12:00:00+08:00', complete: true }];
  await service.tick();
  assert.deepEqual(account.usageHistory.map(day => day.date).sort(), usageDates('2026-12-01', '2026-12-05'));
  assert.equal(account.usageHistory.find(day => day.date === '2026-12-04').requestCount, 1);
  assert.equal(account.usageHistory.find(day => day.date === '2026-12-05').complete, false);
});

test('incomplete pages, duplicate records and changed credentials never save partial totals', async () => {
  let saved = false;
  const records = Array.from({ length: 100 }, (_, index) => request(index, '2026-12-01'));
  const setup = fixture([], {
    readPage: async (account, { page }) => ({ total: page === 1 ? 150 : 149, quotaPerUnit: 100, records }),
    saveHistory: async () => { saved = true; return true; }
  });
  await assert.rejects(setup.service.ensure(setup.account, ['2026-12-01']), /发生变化/);
  assert.equal(saved, false);
  const duplicates = fixture([request(1, '2026-12-01'), request(1, '2026-12-01')]);
  await assert.rejects(duplicates.service.ensure(duplicates.account, ['2026-12-01']), /重复/);
  assert.deepEqual(duplicates.account.usageHistory, []);
  const changed = fixture([request(1, '2026-12-01')], { saveHistory: async () => false });
  await assert.rejects(changed.service.ensure(changed.account, ['2026-12-01']), /凭据已更新/);
});

test('account statistics use individual quota scales and aggregate calendar weeks and months', () => {
  const options = { from: '2026-11-30', to: '2026-12-05', date: '2026-12-01', now };
  const accounts = [100, 200].map((scale, index) => ({
    id: String(index), name: String(index), usageHistory: requiredUsageDates(options).map(date => ({
      date, quotaPerUnit: scale, rawQuota: 0, requestCount: 0, complete: true
    }))
  }));
  for (const [index, amounts] of [[0, [1000, 1000, 500]], [1, [200, 200, 400]]]) {
    ['2026-11-30', '2026-12-01', '2026-12-05'].forEach((date, dayIndex) => {
      Object.assign(accounts[index].usageHistory.find(day => day.date === date), { rawQuota: amounts[dayIndex], requestCount: 1 });
    });
  }
  const result = buildUsageStatistics(accounts, options);
  assert.equal(result.summary.today.quota, 7);
  assert.equal(result.summary.week.quota, 29);
  assert.equal(result.summary.month.quota, 18);
  assert.equal(result.summary.selected.quota, 11);
  assert.equal(result.summary.range.requestCount, 6);
  assert.equal(result.series.weekly[0].quota, 29);
  assert.deepEqual(result.series.monthly.map(day => day.quota), [11, 18]);
  assert.equal(result.partial, false);
  const missing = buildUsageStatistics([...accounts, { id: 'missing', name: 'Missing' }], options);
  assert.equal(missing.partial, true);
  assert.equal(missing.accounts[2].today.quota, null);
  assert.equal(missing.summary.today.complete, false);
  assert.equal(buildUsageStatistics([], options).summary.today.quota, 0);
});

test('encrypted vault preserves daily history across restarts and accepts legacy accounts', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'anyrouter-usage-test-'));
  try {
    const store = createVaultStore(directory, 'test-secret');
    await store.write({ accounts: [{ id: 'legacy' }, { id: 'saved', usageHistory: [{ date: '2026-12-01', rawQuota: 100 }] }] });
    const restored = await createVaultStore(directory, 'test-secret').read();
    assert.deepEqual(restored.accounts[0].usageHistory, []);
    assert.equal(restored.accounts[1].usageHistory[0].rawQuota, 100);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
