import { accountResetHour, checkinClock, checkinCycleDate } from './checkin.js';

// Only successful reads are reusable. Forced reads still join a matching in-flight request.
export function createReadCache({ ttlMs = 0, limit = 32, clock = Date.now } = {}) {
  const pending = new Map();
  const values = new Map();
  return function read(key, load, force = false) {
    if (pending.has(key)) return pending.get(key);
    const cached = values.get(key);
    if (!force && cached?.expiresAt > clock()) return Promise.resolve(cached.value);
    values.delete(key);
    const operation = Promise.resolve().then(load).then(value => {
      if (ttlMs && value != null) {
        if (values.size >= limit) values.delete(values.keys().next().value);
        values.set(key, { value, expiresAt: clock() + ttlMs });
      }
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, operation);
    return operation;
  };
}

const summaryTtlMs = 5 * 60 * 1000;
const failureDelayMs = 60 * 1000;

export function summarySnapshot(account, month, now = Date.now()) {
  const cached = account.summaryCache;
  const fetched = Date.parse(cached?.fetchedAt);
  const sameMonth = cached?.checkin?.month === month;
  const resetHour = accountResetHour(account);
  const cycleDate = checkinCycleDate(now, resetHour);
  const sameCycle = Number.isFinite(fetched) && checkinCycleDate(fetched, resetHour) === cycleDate &&
    (cached.checkin?.protocol !== 'custom-checkin' || !cached.checkin.cycleDate || cached.checkin.cycleDate === cycleDate);
  const fresh = sameMonth && sameCycle && fetched <= now && now - fetched < summaryTtlMs &&
    checkinClock(fetched).date === checkinClock(now).date;
  const error = account.lastSyncError;
  const diagnostic = error ? account.lastSyncDiagnostic : null;
  const retryAt = Date.parse(diagnostic?.retryAt);
  const paused = error && (Number.isFinite(retryAt) ? now < retryAt : now - Date.parse(account.lastSyncFailedAt) < failureDelayMs);
  const needsRefresh = !paused && (!fresh || Boolean(account.lastSyncFailedAt));
  if (!cached) return { account, error, diagnostic, needsRefresh };

  // Balance is independent of the selected calendar month. Never reuse another month's records.
  const summary = { ...cached, cached: true };
  if (!sameMonth) {
    summary.checkin = { month, available: false, records: [] };
  } else if (account.checkinHistory?.length && cached.checkin?.available) {
    // Local confirmation is persisted after the upstream snapshot used to verify a check-in.
    const confirmed = new Map(account.checkinHistory.filter(item => item.status === 'confirmed').map(item => [item.date, item]));
    summary.checkin = { ...cached.checkin, records: cached.checkin.records.map(record => {
      const saved = confirmed.get(record.date);
      return saved ? { ...record, balanceBefore: saved.balanceBefore, balanceAfter: saved.balanceAfter } : record;
    }) };
  }
  if (sameMonth && !sameCycle && summary.checkin?.available) {
    // Preserve the month's history, but never present a previous cycle as the current one.
    summary.checkin = { ...summary.checkin, checkedInToday: null, todayRecord: null };
  }
  if (error) {
    summary.warning = error;
    summary.diagnostic = diagnostic;
    summary.stale = Boolean(account.lastSyncFailedAt);
  }
  return { account, summary, needsRefresh };
}

export function createSummaryReader(load, clock = Date.now) {
  // Object identity changes on credential edits, even when the public account ID is unchanged.
  const readers = new WeakMap();
  return async function read(account, month, mode = 'auto') {
    const snapshot = summarySnapshot(account, month, clock());
    if (mode === 'snapshot' || (mode !== 'force' && !snapshot.needsRefresh)) return snapshot;
    if (!readers.has(account)) readers.set(account, createReadCache());
    const summary = await readers.get(account)(month, () => load(account, month));
    return { account, summary };
  };
}
