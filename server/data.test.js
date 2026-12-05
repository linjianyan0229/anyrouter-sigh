import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateSummaries, mergeAccountLogs } from './data.js';

test('summary excludes stale accounts and preserves unknown amounts', () => {
  const fresh = {
    user: { quota: 12, usedQuota: null, requestCount: 3 },
    checkin: { available: true, month: '2026-12', checkedInToday: true, checkinCount: 2, totalQuota: 4,
      records: [{ date: '2026-12-04', reward: 2 }] }
  };
  const result = aggregateSummaries([
    { account: { id: 'a', name: 'A' }, summary: fresh },
    { account: { id: 'b', name: 'B' }, summary: { ...fresh, stale: true, warning: 'Expired' } },
    { account: { id: 'c', name: 'C' }, error: 'Missing token' }
  ], '2026-12');
  assert.equal(result.accountCount, 3);
  assert.equal(result.loadedAccountCount, 1);
  assert.equal(result.partial, true);
  assert.equal(result.user.quota, 12);
  assert.equal(result.user.usedQuota, null);
  assert.equal(result.checkin.checkinCount, 2);
  assert.equal(result.checkin.records[0].accountId, 'a');
  assert.equal(result.issues.length, 2);
  assert.equal(aggregateSummaries([], '2026-12').user.quota, 0);
  assert.equal(aggregateSummaries([{ account: { id: 'a' }, error: 'Failed' }], '2026-12').user.quota, null);
});

test('all-account logs merge globally across upstream page boundaries', async () => {
  const accounts = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  const byAccount = Object.fromEntries(accounts.map((account, offset) => [account.id,
    Array.from({ length: 130 }, (_, index) => ({
      id: account.id + index,
      createdAt: new Date(Date.UTC(2026, 11, 4) - (index * 2 + offset) * 1000).toISOString()
    }))
  ]));
  const readPage = async (account, page, pageSize) => ({
    total: byAccount[account.id].length,
    records: byAccount[account.id].slice((page - 1) * pageSize, page * pageSize)
  });
  const merged = await mergeAccountLogs(accounts, { page: 5, pageSize: 50 }, readPage);
  const expected = Object.values(byAccount).flat().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  assert.equal(merged.total, 260);
  assert.deepEqual(merged.records.map(record => record.id), expected.slice(200, 250).map(record => record.id));
  assert.ok(merged.records.every(record => record.accountName && record.accountId));
  const last = await mergeAccountLogs(accounts, { page: 6, pageSize: 50 }, readPage);
  assert.equal(last.records.length, 10);
});

test('log failures report partial coverage and later-page failures reject incorrect ordering', async () => {
  const accounts = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  const result = await mergeAccountLogs(accounts, { page: 1, pageSize: 10 }, async account => {
    if (account.id === 'b') throw new Error('Missing token');
    return { total: 1, records: [{ id: '1', createdAt: '2026-12-04T00:00:00Z' }] };
  });
  assert.equal(result.partial, true);
  assert.equal(result.total, 1);
  assert.equal(result.issues[0].accountId, 'b');
  await assert.rejects(mergeAccountLogs([accounts[0]], { page: 2, pageSize: 100 }, async (account, page) => {
    if (page > 1) throw new Error('Page unavailable');
    return { total: 150, records: Array.from({ length: 100 }, (_, id) => ({ id, createdAt: '2026-12-04' })) };
  }), /Page unavailable/);
});
