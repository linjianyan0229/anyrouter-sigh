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

export function normalizeCheckinSchedule(value) {
  return { enabled: value?.enabled === true, time: /^([01]\d|2[0-3]):[0-5]\d$/.test(value?.time) ? value.time : '09:00', timeZone: checkinTimeZone };
}

export function validateCheckinSchedule(value) {
  if (!value || typeof value.enabled !== 'boolean' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)) {
    throw new Error('请设置有效的每日签到开关和时间，时间格式为 HH:mm');
  }
  return normalizeCheckinSchedule(value);
}

export function checkinDisplay(account, date = checkinClock().date) {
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

export function nextCheckinAt(account, now = Date.now()) {
  const schedule = normalizeCheckinSchedule(account.checkinSchedule);
  if (!schedule.enabled) return null;
  const { date } = checkinClock(now);
  const today = account.checkinHistory?.find(record => record.date === date);
  const scheduledAt = Date.parse(`${date}T${schedule.time}:00+08:00`);
  if (today?.status === 'confirmed') return new Date(scheduledAt + 86400000).toISOString();
  const retryAt = Date.parse(today?.nextRetryAt || '');
  return new Date(Math.max(now, scheduledAt, Number.isFinite(retryAt) ? retryAt : 0)).toISOString();
}

export function checkinIsDue(account, now = Date.now()) {
  const schedule = normalizeCheckinSchedule(account.checkinSchedule);
  if (!schedule.enabled) return false;
  const { date, time } = checkinClock(now);
  const today = account.checkinHistory?.find(record => record.date === date);
  return time >= schedule.time && today?.status !== 'confirmed' && !(Date.parse(today?.nextRetryAt || '') > now);
}

export function createCheckinService({ getAccounts, getAccount, readSummary, submit, saveRecord, now = Date.now }) {
  const running = new Map();

  async function execute(account, source) {
    const { date } = checkinClock(now());
    const previous = account.checkinHistory?.find(record => record.date === date);
    if (previous?.status === 'confirmed') return previous;
    let record = {
      date, status: 'pending', source, reward: null, balanceBefore: null, balanceAfter: null,
      ...previous,
      status: 'pending', source, attempts: (previous?.attempts || 0) + 1,
      attemptedAt: new Date(now()).toISOString(),
      nextRetryAt: new Date(now() + retryDelayMs).toISOString(), message: '正在核对签到状态'
    };
    const persist = async () => {
      if (!await saveRecord(account, record)) throw new Error('账号凭据已更新，请重新签到');
    };
    const read = async () => {
      const summary = await readSummary(account, date.slice(0, 7));
      if (summary.stale || !summary.checkin?.available) throw new Error(summary.warning || summary.checkin?.error || '无法核对签到状态');
      return summary;
    };
    const confirm = async (summary, alreadyCheckedIn) => {
      const rewardRecord = summary.checkin.records.find(item => item.date === date);
      record = {
        ...record, status: 'confirmed', alreadyCheckedIn,
        reward: rewardRecord?.reward ?? null,
        balanceAfter: summary.user.quota,
        confirmedAt: new Date(now()).toISOString(), nextRetryAt: null,
        message: alreadyCheckedIn ? '站点已确认今日签到' : '签到已确认'
      };
      await persist();
      return record;
    };
    try {
      await persist();
      const before = await read();
      if (checkinClock(now()).date !== date) throw new Error('已跨过北京时间零点，将按新日期核对签到');
      if (before.checkin.records.some(item => item.date === date) || before.checkin.checkedInToday === true) {
        return await confirm(before, true);
      }
      if (before.checkin.enabled === false) throw new Error('该站点尚未开放签到');
      if (checkinClock(now()).date !== date) throw new Error('已跨过北京时间零点，将按新日期核对签到');
      record = { ...record, status: 'pending', balanceBefore: before.user.quota, balanceBeforeAt: before.fetchedAt, message: '正在提交签到' };
      await persist();
      let submissionError;
      try { await submit(account); }
      catch (error) { submissionError = error; }
      // Always reconcile with the site after a submission, including timeout and duplicate responses.
      const after = await read();
      if (after.checkin.records.some(item => item.date === date)) return await confirm(after, false);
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
