import assert from 'node:assert/strict';
import test from 'node:test';
import { checkinClock, checkinIsDue, nextCheckinAt, validateCheckinSchedule, createCheckinService, checkinDisplay } from './checkin.js';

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
