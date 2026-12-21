import { checkinClock } from './checkin.js';
import { sub2ApiQuotaPerUnit } from './sub2api.js';

const dayMs = 86400000;
const refreshIntervalMs = 5 * 60 * 1000;

export function supportsUsage(account) {
  return !account.siteType || account.siteType === 'anyrouter' || account.siteType === 'sub2api';
}

export function usageDateStart(date) {
  const timestamp = Date.parse(`${date}T00:00:00+08:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(timestamp) ||
    timestamp < 0 || checkinClock(timestamp).date !== date) throw new Error('统计日期无效');
  return timestamp;
}

export function usageDates(from, to) {
  const start = usageDateStart(from);
  const end = usageDateStart(to);
  if (start > end) throw new Error('统计开始日期应早于或等于结束日期');
  const dates = [];
  for (let timestamp = start; timestamp <= end; timestamp += dayMs) dates.push(checkinClock(timestamp).date);
  return dates;
}

export function usagePeriodStart(date, period) {
  if (period === 'monthly') return `${date.slice(0, 7)}-01`;
  if (period === 'weekly') {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    return checkinClock(usageDateStart(date) - ((weekday + 6) % 7) * dayMs).date;
  }
  return date;
}

export function requiredUsageDates({ from, to, date, now = Date.now() }) {
  const today = checkinClock(now).date;
  const currentStart = [usagePeriodStart(today, 'weekly'), usagePeriodStart(today, 'monthly')].sort()[0];
  return [...new Set([...usageDates(from, to), ...usageDates(currentStart, today), date])].sort();
}

function combineMetrics(values) {
  const sum = (field, rows = values) => {
    const known = rows.map(value => value[field]).filter(Number.isFinite);
    return known.length ? known.reduce((total, value) => total + value, 0) : rows.length ? null : 0;
  };
  const metrics = {
    quota: sum('quota'), requestCount: sum('requestCount'),
    complete: values.every(value => value.complete)
  };
  // Empty days must not turn missing token counts on active days into a known zero.
  const active = values.filter(value => value.requestCount !== 0);
  for (const field of ['promptTokens', 'completionTokens']) {
    metrics[field] = sum(field, active);
    const partial = field + 'Partial';
    if (active.some(value => value[partial] || !Number.isFinite(value[field]))) metrics[partial] = true;
  }
  return metrics;
}

function readDays(history, dates) {
  return combineMetrics(dates.map(date => {
    const day = history.get(date);
    if (!day) return { quota: null, requestCount: null, complete: false };
    const scale = Number(day.quotaPerUnit);
    return {
      quota: scale > 0 ? day.rawQuota / scale : null,
      requestCount: day.requestCount, promptTokens: day.promptTokens, completionTokens: day.completionTokens,
      complete: scale > 0 && Number.isFinite(day.rawQuota) && Number.isSafeInteger(day.requestCount)
    };
  }));
}

export function groupUsageSeries(series, period) {
  const groups = new Map();
  for (const day of series) {
    const key = usagePeriodStart(day.date, period);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(day);
  }
  return [...groups].map(([date, days]) => ({
    date, from: days[0].date, to: days.at(-1).date, ...combineMetrics(days)
  }));
}

export function buildUsageStatistics(accounts, options, issues = []) {
  const { from, to, date, now = Date.now() } = options;
  const today = checkinClock(now).date;
  const periods = {
    today: [today], week: usageDates(usagePeriodStart(today, 'weekly'), today),
    month: usageDates(usagePeriodStart(today, 'monthly'), today),
    selected: [date], range: usageDates(from, to)
  };
  const histories = accounts.map(account => new Map((account.usageHistory || []).map(day => [day.date, day])));
  const rows = accounts.map((account, index) => ({
    accountId: account.id, accountName: account.name, updatedAt: account.usageUpdatedAt || null,
    ...Object.fromEntries(Object.entries(periods).map(([key, dates]) => [key, readDays(histories[index], dates)]))
  }));
  const summary = Object.fromEntries(Object.keys(periods).map(key => [key, combineMetrics(rows.map(row => row[key]))]));
  const daily = periods.range.map(day => ({
    date: day, from: day, to: day, ...combineMetrics(histories.map(history => readDays(history, [day])))
  }));
  return {
    scope: accounts.length === 1 ? 'account' : 'all', timeZone: 'Asia/Shanghai',
    from, to, date, today, weekStart: periods.week[0], monthStart: periods.month[0],
    accountCount: accounts.length, issues,
    partial: issues.length > 0 || Object.values(summary).some(metric => !metric.complete),
    summary, accounts: rows,
    series: { daily, weekly: groupUsageSeries(daily, 'weekly'), monthly: groupUsageSeries(daily, 'monthly') },
    fetchedAt: new Date(now).toISOString()
  };
}

function missingRanges(dates, today) {
  const ranges = [];
  for (const date of dates) {
    const last = ranges.at(-1);
    if (last && date !== today && last.length < 31 && usageDateStart(date) - usageDateStart(last.at(-1)) === dayMs) last.push(date);
    else ranges.push([date]);
  }
  return ranges;
}

export function createUsageService({ getAccounts, getAccount, readPage, readTotals, saveHistory, clock = Date.now }) {
  const running = new Map();

  async function collect(account, dates, now) {
    const from = usageDateStart(dates[0]);
    const to = Math.min(usageDateStart(dates.at(-1)) + dayMs, Math.floor(now / 1000) * 1000);
    const days = new Map(dates.map(date => [date, {
      date, rawQuota: 0, requestCount: 0, promptTokens: 0, completionTokens: 0,
      quotaPerUnit: null, updatedAt: new Date(now).toISOString(), complete: usageDateStart(date) + dayMs <= to
    }]));
    if (to <= from) {
      const cachedScale = account.siteType === 'sub2api' ? sub2ApiQuotaPerUnit : account.summaryCache?.user?.quotaPerUnit;
      const scale = cachedScale > 0 ? cachedScale : (await readPage(account, {
        page: 1, pageSize: 100, from, to: from + 1000
      })).quotaPerUnit;
      if (!(scale > 0)) throw new Error('无法获取站点额度换算比例，请检查账号连接');
      return [...days.values()].map(day => ({ ...day, quotaPerUnit: scale }));
    }
    // Reuse the validation page if the aggregate lags; the final consistency check stays live.
    let firstPage;
    const readFirst = () => firstPage ??= readPage(account, { page: 1, pageSize: 100, from, to });
    if (readTotals) {
      const aggregate = await readTotals(account, { from, to }, readFirst);
      if (aggregate) {
        for (const day of days.values()) day.quotaPerUnit = aggregate.quotaPerUnit;
        for (const day of aggregate.days) Object.assign(days.get(day.date), day);
        return [...days.values()];
      }
    }
    const ids = new Set();
    let page = 1;
    let total;
    let scanned = 0;
    let quotaPerUnit;
    let firstIds;
    do {
      const result = page === 1 ? await readFirst() : await readPage(account, { page, pageSize: 100, from, to, quotaPerUnit });
      if (!Number.isSafeInteger(result.total) || result.total < 0 ||
        (total !== undefined && result.total !== total)) throw new Error('请求记录在统计期间发生变化，请刷新重试');
      total = result.total;
      quotaPerUnit = result.quotaPerUnit;
      if (!(quotaPerUnit > 0)) throw new Error('无法获取站点额度换算比例，请检查账号连接');
      if (scanned < total && !result.records.length) throw new Error('请求记录分页不完整，请刷新重试');
      if (page === 1) firstIds = result.records.map(record => record.id).join(',');
      for (const record of result.records) {
        const timestamp = Date.parse(record.createdAt);
        if (!record.id || ids.has(record.id) || !Number.isFinite(timestamp) || timestamp < from || timestamp >= to ||
          !Number.isSafeInteger(record.rawQuota) || record.rawQuota < 0) throw new Error('请求记录缺失或重复，无法确认完整消耗统计');
        ids.add(record.id);
        const day = days.get(checkinClock(timestamp).date);
        day.rawQuota += record.rawQuota;
        if (!Number.isSafeInteger(day.rawQuota)) throw new Error('额度消耗超出可精确统计的范围');
        day.requestCount += 1;
        day.promptTokens = day.promptTokens != null && record.promptTokens != null ? day.promptTokens + record.promptTokens : null;
        day.completionTokens = day.completionTokens != null && record.completionTokens != null ? day.completionTokens + record.completionTokens : null;
      }
      scanned += result.records.length;
      page += 1;
    } while (scanned < total);
    if (scanned !== total) throw new Error('请求记录数量发生变化，请刷新重试');
    if (page > 2) {
      const first = await readPage(account, { page: 1, pageSize: 100, from, to, quotaPerUnit });
      if (first.total !== total || first.records.map(record => record.id).join(',') !== firstIds) {
        throw new Error('请求记录在统计期间发生变化，请刷新重试');
      }
    }
    return [...days.values()].map(day => ({ ...day, quotaPerUnit }));
  }

  function pendingDates(account, dates, now) {
    const yesterday = checkinClock(now - dayMs).date;
    const history = new Map((account.usageHistory || []).map(day => [day.date, day]));
    return dates.filter(date => {
      const cached = history.get(date);
      return !cached || !(cached.quotaPerUnit > 0) || !Number.isSafeInteger(cached.rawQuota) ||
        !Number.isSafeInteger(cached.requestCount) || !Number.isFinite(Date.parse(cached.updatedAt)) ||
        ((date >= yesterday || !cached.complete) && now - Date.parse(cached.updatedAt) >= refreshIntervalMs);
    });
  }

  async function sync(account, dates, force) {
    if (getAccount(account.id) !== account) throw new Error('账号凭据已更新，请重新读取统计');
    const now = clock();
    const needed = force ? dates : pendingDates(account, dates, now);
    if (!needed.length) return;
    const collected = [];
    for (const range of missingRanges(needed, checkinClock(now).date)) collected.push(...await collect(account, range, now));
    if (!await saveHistory(account, collected, new Date(now).toISOString())) throw new Error('账号凭据已更新，请重新读取统计');
  }

  async function ensure(account, dates, { force = false } = {}) {
    if (!supportsUsage(account)) return;
    const unique = [...new Set(dates)].sort();
    const key = unique.join(',');
    const previous = running.get(account.id);
    if (previous?.account === account && previous.key === key && (previous.force || !force)) return previous.operation;
    const tail = previous ? previous.operation.catch(() => {}) : Promise.resolve();
    const operation = tail.then(() => sync(account, unique, force));
    running.set(account.id, { account, key, force, operation });
    try { await operation; }
    finally { if (running.get(account.id)?.operation === operation) running.delete(account.id); }
  }

  function tick() {
    const now = clock();
    const today = checkinClock(now).date;
    const yesterday = checkinClock(now - dayMs).date;
    return Promise.allSettled(getAccounts().filter(supportsUsage).map(account => {
      const last = (account.usageHistory || []).map(day => day.date).filter(date => date <= today).sort().at(-1);
      const from = [last || usagePeriodStart(today, 'monthly'), yesterday].sort()[0];
      return ensure(account, usageDates(from, today));
    }));
  }

  const needsRefresh = (account, dates) => supportsUsage(account) && pendingDates(account, dates, clock()).length > 0;
  const waitForIdle = () => Promise.allSettled([...running.values()].map(entry => entry.operation));
  return { ensure, tick, needsRefresh, waitForIdle };
}
