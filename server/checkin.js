export const checkinTimeZone = 'Asia/Shanghai';
const retryDelayMs = 5 * 60 * 1000;
const clockFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: checkinTimeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

export function checkinClock(now = Date.now()) {
  const parts = Object.fromEntries(clockFormatter.formatToParts(now).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export function validResetHour(hour) {
  return Number.isInteger(hour) && hour >= 0 && hour <= 23;
}

export function accountResetHour(account) {
  const hour = account?.summaryCache?.checkin?.resetHour;
  return validResetHour(hour) ? hour : 0;
}

export function checkinCycleDate(now = Date.now(), resetHour = 0) {
  return checkinClock(now - resetHour * 3600000).date;
}

export function cycleScheduledAt(cycleDate, time, resetHour = 0) {
  const cycleStart = Date.parse(`${cycleDate}T${String(resetHour).padStart(2, '0')}:00:00+08:00`);
  const candidate = Date.parse(`${cycleDate}T${time}:00+08:00`);
  return candidate < cycleStart ? candidate + 86400000 : candidate;
}

export function normalizeCheckinSchedule(value) {
  return { enabled: value?.enabled === true, time: /^([01]\d|2[0-3]):[0-5]\d$/.test(value?.time) ? value.time : '09:00', timeZone: checkinTimeZone };
}

export function validateCheckinSchedule(value) {
  if (!value || typeof value.enabled !== 'boolean' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)) {
    throw new Error('请设置有效的每日签到开关和时间，时间格式为 HH:mm');
  }
  return normalizeCheckinSchedule(value);
}

export function checkinDisplay(account, date = checkinCycleDate(Date.now(), accountResetHour(account))) {
  const saved = account.checkinHistory?.find(record => record.date === date);
  const checkin = account.summaryCache?.checkin;
  const upstream = checkin?.records?.find(record => record.date === date) ||
    (checkin?.todayRecord?.date === date ? checkin.todayRecord : null);
  return {
    date, status: 'waiting', reward: null, balanceBefore: null, balanceAfter: null,
    ...saved,
    ...(upstream ? { status: 'confirmed', reward: upstream.reward } : {})
  };
}

function scheduledCycle(account, now, resetHour = accountResetHour(account)) {
  const schedule = normalizeCheckinSchedule(account.checkinSchedule);
  if (!schedule.enabled || account.summaryCache?.checkin?.protocol === 'none') return null;
  const date = checkinCycleDate(now, resetHour);
  const today = account.checkinHistory?.find(record => record.date === date);
  return {
    scheduledAt: cycleScheduledAt(date, schedule.time, resetHour),
    confirmed: today?.status === 'confirmed', retryAt: Date.parse(today?.nextRetryAt || '') || 0
  };
}

export function nextCheckinAt(account, now = Date.now()) {
  const cycle = scheduledCycle(account, now);
  if (!cycle) return null;
  const { scheduledAt, confirmed, retryAt } = cycle;
  return new Date(confirmed ? scheduledAt + 86400000 : Math.max(now, scheduledAt, retryAt)).toISOString();
}

export function checkinIsDue(account, now = Date.now(), resetHour = accountResetHour(account)) {
  const cycle = scheduledCycle(account, now, resetHour);
  return Boolean(cycle && now >= cycle.scheduledAt && !cycle.confirmed && now >= cycle.retryAt);
}

export function createCheckinService({ getAccounts, getAccount, readSummary, submit, saveRecord, now = Date.now }) {
  const running = new Map();

  async function execute(account, source) {
    const startedAt = now();
    let resetHour = accountResetHour(account);
    let date = checkinCycleDate(startedAt, resetHour);
    const attemptFor = cycleDate => {
      const previous = account.checkinHistory?.find(record => record.date === cycleDate);
      if (previous?.status === 'confirmed') return previous;
      return {
        reward: null, balanceBefore: null, balanceAfter: null, ...previous,
        date: cycleDate, status: 'pending', source, attempts: (previous?.attempts || 0) + 1,
        attemptedAt: new Date(startedAt).toISOString(), nextRetryAt: new Date(startedAt + retryDelayMs).toISOString()
      };
    };
    let record = attemptFor(date);
    if (record.status === 'confirmed') return record;
    const assertCycle = checkin => {
      const usesPeriodKey = checkin.protocol === 'custom-checkin' || resetHour > 0;
      if (checkinCycleDate(now(), resetHour) !== date || (usesPeriodKey && checkin.cycleDate && checkin.cycleDate !== date)) {
        throw new Error('已跨过站点签到重置时间，将按新周期核对签到');
      }
    };
    const persist = async () => {
      if (!await saveRecord(account, record)) throw new Error('账号凭据已更新，请重新签到');
    };
    const read = async () => {
      const summary = await readSummary(account, date.slice(0, 7));
      if (summary.stale || (!summary.checkin?.available && summary.checkin?.protocol !== 'none')) {
        throw new Error(summary.warning || summary.checkin?.error || '无法核对签到状态');
      }
      return summary;
    };
    const confirm = async (summary, alreadyCheckedIn) => {
      const { records, todayRecord } = summary.checkin;
      const rewardRecord = records.find(item => item.date === date);
      record = {
        ...record, status: 'confirmed', alreadyCheckedIn,
        reward: rewardRecord?.reward ?? (todayRecord?.date === date ? todayRecord.reward : null) ?? null,
        balanceAfter: summary.user.quota,
        confirmedAt: new Date(now()).toISOString(), nextRetryAt: null,
        message: alreadyCheckedIn ? (resetHour ? '站点已确认本周期签到' : '站点已确认今日签到') : '签到已确认'
      };
      await persist();
      return record;
    };
    try {
      // A first read may move the attempt into yesterday's cycle, even into a different month.
      // Don't persist a provisional date before the site has reported its reset hour.
      const before = await read();
      if (before.checkin.protocol === 'none') return { date, status: 'unavailable', message: before.checkin.error };
      if (validResetHour(before.checkin.resetHour) && before.checkin.resetHour !== resetHour) {
        resetHour = before.checkin.resetHour;
        date = before.checkin.cycleDate || checkinCycleDate(now(), resetHour);
        record = attemptFor(date);
        if (record.status === 'confirmed') return record;
      }
      assertCycle(before.checkin);
      if (before.checkin.records.some(item => item.date === date) || before.checkin.checkedInToday === true) {
        return await confirm(before, true);
      }
      if (before.checkin.enabled === false) throw new Error('该站点尚未开放签到');
      if (source === 'scheduled' && !checkinIsDue(account, now(), resetHour)) return checkinDisplay(account, date);
      record = { ...record, status: 'pending', balanceBefore: before.user.quota, balanceBeforeAt: before.fetchedAt, message: '正在提交签到' };
      await persist();
      assertCycle(before.checkin);
      let submissionError;
      let submission;
      try { submission = await submit(account, () => assertCycle(before.checkin)); }
      catch (error) { submissionError = error; }
      // Always reconcile with the site after a submission, including timeout and duplicate responses.
      const after = await read();
      if (!after.checkin.available) throw new Error(after.checkin.error);
      if (after.checkin.records.some(item => item.date === date) ||
          (after.checkin.todayRecord?.date === date && after.checkin.checkedInToday === true)) {
        return await confirm(after, submission?.already_checked_in === true);
      }
      assertCycle(after.checkin);
      if (submissionError) throw submissionError;
      record = { ...record, status: 'pending', message: '已提交，等待站点确认', nextRetryAt: new Date(now() + retryDelayMs).toISOString() };
      await persist();
      return record;
    } catch (error) {
      record = { ...record, status: 'failed', message: error.message, nextRetryAt: new Date(now() + retryDelayMs).toISOString() };
      await persist();
      return record;
    }
  }

  function run(accountId, source = 'manual') {
    if (running.has(accountId)) return running.get(accountId);
    const account = getAccount(accountId);
    if (!account) return Promise.reject(new Error('账号不存在'));
    const operation = execute(account, source).finally(() => running.delete(accountId));
    running.set(accountId, operation);
    return operation;
  }

  async function tick() {
    const due = getAccounts().filter(account => checkinIsDue(account, now()));
    return Promise.allSettled(due.map(account => run(account.id, 'scheduled')));
  }

  return { run, tick, isRunning: accountId => running.has(accountId), waitForIdle: () => Promise.allSettled(running.values()) };
}
