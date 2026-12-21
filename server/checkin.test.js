import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accountResetHour, checkinClock, checkinCycleDate, checkinDisplay, checkinIsDue, createCheckinService,
  cycleScheduledAt, nextCheckinAt, validateCheckinSchedule
} from './checkin.js';

function harness({ alreadySigned = false, lostResponse = false, failAfter = false } = {}) {
  let now = Date.parse('2026-12-05T09:00:00+08:00');
  const account = { id: 'a', checkinSchedule: { enabled: true, time: '09:00' }, checkinHistory: [] };
  let signed = alreadySigned;
  let posts = 0;
  let reads = 0;
  const dependencies = {
    getAccounts: () => [account], getAccount: () => account, now: () => now,
    readSummary: async () => {
      reads += 1;
      if (failAfter && reads === 2) throw new Error('Temporary network error');
      return {
        user: { quota: signed ? 125 : 100 }, fetchedAt: new Date(now).toISOString(),
        checkin: { enabled: true, available: true, checkedInToday: signed,
          records: signed ? [{ date: checkinClock(now).date, reward: 25 }] : [] }
      };
    },
    submit: async () => {
      assert.equal(account.checkinHistory[0].balanceBefore, 100);
      posts += 1;
      signed = true;
      if (lostResponse) throw new Error('Response lost');
    },
    saveRecord: async (expected, record) => {
      account.checkinHistory = [{ ...record }];
      return true;
    }
  };
  return { account, dependencies, service: createCheckinService(dependencies), posts: () => posts, advance: ms => { now += ms; } };
}

test('per-account schedules use Beijing time and honor disabled, future and completed states', () => {
  const now = Date.parse('2026-12-04T16:05:00Z');
  assert.deepEqual(checkinClock(now), { date: '2026-12-05', time: '00:05' });
  const account = { checkinSchedule: { enabled: true, time: '00:03' } };
  assert.equal(checkinIsDue(account, now), true);
  assert.equal(checkinIsDue({ checkinSchedule: { enabled: true, time: '09:00' } }, now), false);
  assert.equal(checkinIsDue({ checkinSchedule: { enabled: false, time: '00:03' } }, now), false);
  account.checkinHistory = [{ date: '2026-12-05', status: 'confirmed' }];
  assert.equal(checkinIsDue(account, now), false);
  assert.equal(nextCheckinAt(account, now), '2026-12-05T16:03:00.000Z');
  assert.throws(() => validateCheckinSchedule({ enabled: true, time: '24:00' }));
});

test('concurrent manual and scheduled execution submit once and persist actual reward and balances', async () => {
  const h = harness();
  const [a, b] = await Promise.all([h.service.run('a'), h.service.run('a', 'scheduled')]);
  assert.equal(h.posts(), 1);
  assert.equal(a.status, 'confirmed');
  assert.deepEqual(a, b);
  assert.equal(a.reward, 25);
  assert.equal(a.balanceBefore, 100);
  assert.equal(a.balanceAfter, 125);
  await h.service.tick();
  assert.equal(h.posts(), 1);
});

test('existing upstream sign-in never fabricates a before balance or sends another POST', async () => {
  const h = harness({ alreadySigned: true });
  const result = await h.service.run('a');
  assert.equal(h.posts(), 0);
  assert.equal(result.status, 'confirmed');
  assert.equal(result.reward, 25);
  assert.equal(result.balanceBefore, null);
  assert.equal(checkinDisplay(h.account, '2026-12-05').reward, 25);
});

test('lost POST response is reconciled against confirmed upstream records', async () => {
  const h = harness({ lostResponse: true });
  assert.equal((await h.service.run('a')).status, 'confirmed');
  assert.equal(h.posts(), 1);
});

test('failed verification survives restart and retries by reading before posting', async () => {
  const h = harness({ failAfter: true });
  const failed = await h.service.run('a');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.balanceBefore, 100);
  const restarted = createCheckinService(h.dependencies);
  assert.equal((await restarted.tick()).length, 0);
  h.advance(5 * 60 * 1000);
  await restarted.tick();
  assert.equal(h.posts(), 1);
  assert.equal(h.account.checkinHistory[0].status, 'confirmed');
  assert.equal(h.account.checkinHistory[0].balanceBefore, 100);
  assert.equal(h.account.checkinHistory[0].balanceAfter, 125);
});

test('uncertain upstream state cannot be marked successful and failed persistence prevents submitting', async () => {
  const h = harness();
  h.dependencies.saveRecord = async () => false;
  await assert.rejects(createCheckinService(h.dependencies).run('a'), /凭据已更新/);
  assert.equal(h.posts(), 0);
});

const evening = Date.parse('2026-12-21T17:11:00+08:00');
const morning = Date.parse('2026-12-22T09:00:00+08:00');
const noon = Date.parse('2026-12-22T12:00:00+08:00');
const cycle = '2026-12-21';
const noonCheckin = { protocol: 'custom-checkin', resetHour: 12, available: true, enabled: true };

test('cycle dates and schedule times use the Beijing reset hour across days, months and years', () => {
  for (const hour of [null, '12', -1, 1.5, 24, undefined]) {
    assert.equal(accountResetHour({ summaryCache: { checkin: { resetHour: hour } } }), 0);
  }
  for (const time of [evening, morning, noon - 1, noon]) {
    assert.equal(checkinCycleDate(time), checkinClock(time).date);
    assert.equal(checkinCycleDate(time, 12), time < noon ? cycle : '2026-12-22');
  }
  assert.equal(checkinCycleDate(Date.parse('2027-01-01T09:00:00+08:00'), 12), '2026-12-31');
  assert.equal(cycleScheduledAt(cycle, '09:00', 12), morning);
  assert.equal(cycleScheduledAt(cycle, '12:00', 12), noon - 86400000);
  assert.equal(cycleScheduledAt(cycle, '12:05', 12), noon - 86400000 + 300000);
  assert.equal(cycleScheduledAt(cycle, '09:00'), morning - 86400000);
});

test('a 09:00 schedule is due once in the second half of a noon cycle and honors retries', t => {
  const account = { checkinSchedule: { enabled: true, time: '09:00' }, summaryCache: { checkin: noonCheckin } };
  assert.equal(accountResetHour(account), 12);
  assert.equal(checkinIsDue(account, evening), false);
  assert.equal(nextCheckinAt(account, evening), new Date(morning).toISOString());
  assert.equal(checkinIsDue(account, morning - 1), false);
  assert.equal(checkinIsDue(account, morning), true);
  const retry = new Date(morning + 300000).toISOString();
  account.checkinHistory = [{ date: cycle, status: 'failed', nextRetryAt: retry }];
  assert.equal(checkinIsDue(account, morning), false);
  assert.equal(nextCheckinAt(account, morning), retry);
  assert.equal(checkinIsDue(account, morning + 300000), true);
  account.checkinHistory = [{ date: cycle, status: 'confirmed', reward: 50 }];
  assert.equal(checkinIsDue(account, morning), false);
  assert.equal(nextCheckinAt(account, morning), '2026-12-23T01:00:00.000Z');
  assert.equal(checkinIsDue(account, noon), false);
  assert.equal(nextCheckinAt(account, noon), '2026-12-23T01:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: morning });
  assert.equal(checkinDisplay(account).date, cycle);
  assert.equal(checkinDisplay(account).status, 'confirmed');
  t.mock.timers.tick(noon - morning);
  assert.equal(checkinDisplay(account).date, '2026-12-22');
  assert.equal(checkinDisplay(account).status, 'waiting');
  assert.equal(checkinDisplay(account, cycle).reward, 50);
});

function cycleHarness(start, { signed = false, time = '12:05', history = [] } = {}) {
  let now = start;
  const account = { id: 'a', siteType: 'sub2api', checkinSchedule: { enabled: true, time }, checkinHistory: history };
  const submitted = [];
  const saved = [];
  const service = createCheckinService({
    getAccounts: () => [account], getAccount: () => account, now: () => now,
    readSummary: async () => {
      const cycleDate = checkinCycleDate(now, 12);
      const checkedInToday = signed || submitted.includes(cycleDate);
      account.summaryCache = {
        user: { quota: 100 + 50 * submitted.length }, fetchedAt: new Date(now).toISOString(),
        checkin: { ...noonCheckin, cycleDate, checkedInToday, records: [],
          todayRecord: checkedInToday ? { date: cycleDate, reward: 50 } : null }
      };
      return account.summaryCache;
    },
    submit: async () => { submitted.push(checkinCycleDate(now, 12)); },
    saveRecord: async (item, record) => {
      saved.push(record.date);
      item.checkinHistory = [record, ...item.checkinHistory.filter(previous => previous.date !== record.date)];
      return true;
    }
  });
  return { account, service, submitted, saved, setTime: value => { now = value; } };
}

test('a first 09:00 manual check-in only persists the upstream cycle, even with no calendar', async () => {
  for (const signed of [true, false]) {
    const h = cycleHarness(morning, { signed });
    const result = await h.service.run('a');
    assert.equal(result.status, 'confirmed');
    assert.equal(result.date, cycle);
    assert.equal(result.reward, 50);
    assert.equal(result.balanceBefore, signed ? null : 100);
    assert.equal(result.balanceAfter, signed ? 100 : 150);
    assert.equal(result.alreadyCheckedIn, signed);
    assert.deepEqual(h.submitted, signed ? [] : [cycle]);
    assert.deepEqual([...new Set(h.saved)], [cycle]);
  }
  const confirmed = { date: cycle, status: 'confirmed', reward: 50, attempts: 2, balanceBefore: 50, balanceAfter: 100 };
  const h = cycleHarness(morning, { history: [confirmed] });
  assert.deepEqual(await h.service.run('a'), confirmed);
  assert.deepEqual(h.submitted, []);
  assert.deepEqual(h.saved, []);
});

test('a 12:05 schedule keeps the previous confirmation through midnight and starts again after noon', async () => {
  const h = cycleHarness(evening);
  assert.equal((await h.service.run('a')).status, 'confirmed');
  h.setTime(morning);
  assert.equal((await h.service.run('a')).date, cycle);
  assert.equal((await h.service.tick()).length, 0);
  assert.equal(nextCheckinAt(h.account, morning), '2026-12-22T04:05:00.000Z');
  h.setTime(noon);
  assert.equal((await h.service.tick()).length, 0);
  h.setTime(noon + 300000);
  const [{ value: result }] = await h.service.tick();
  assert.equal(result.status, 'confirmed');
  assert.equal(result.date, '2026-12-22');
  assert.deepEqual(h.submitted, [cycle, '2026-12-22']);
  assert.deepEqual(h.account.checkinHistory.map(item => item.date), ['2026-12-22', cycle]);
  assert.equal((await h.service.tick()).length, 0);
});

test('first scheduled discovery waits for the actual time in the newly detected cycle', async () => {
  const h = cycleHarness(evening, { time: '09:00' });
  await h.service.tick();
  assert.deepEqual(h.saved, []);
  assert.deepEqual(h.submitted, []);
  h.setTime(morning);
  assert.equal((await h.service.tick())[0].value.status, 'confirmed');
  assert.deepEqual(h.submitted, [cycle]);
});

test('crossing reset during preflight or persistence cannot send a POST for the wrong cycle', async () => {
  for (const stage of ['read', 'save']) {
    const h = harness();
    h.account.summaryCache = { checkin: noonCheckin };
    let now = noon - 1;
    h.dependencies.now = () => now;
    h.dependencies.readSummary = async () => {
      if (stage === 'read') now = noon;
      return { user: { quota: 15 }, checkin: { ...noonCheckin, cycleDate: cycle, records: [], checkedInToday: stage === 'read' } };
    };
    h.dependencies.saveRecord = async () => { now = noon; return true; };
    const result = await createCheckinService(h.dependencies).run('a');
    assert.equal(result.status, 'failed');
    assert.match(result.message, /跨过站点签到重置时间/);
    assert.equal(h.posts(), 0);
  }
});

test('an unsupported check-in protocol leaves a saved schedule idle without creating failed attempts', async () => {
  const h = harness();
  h.dependencies.readSummary = async () => h.account.summaryCache = {
    checkin: { protocol: 'none', enabled: false, available: false, error: '未检测到签到接口' }
  };
  const service = createCheckinService(h.dependencies);
  assert.equal((await service.run('a')).status, 'unavailable');
  assert.equal(nextCheckinAt(h.account, morning), null);
  assert.equal((await service.tick()).length, 0);
  assert.deepEqual(h.account.checkinHistory, []);
  assert.equal(h.posts(), 0);
});
