import { upstreamDiagnostic } from './upstream.js';

function sumKnown(values, emptyValue = null) {
  const known = values.filter(value => typeof value === 'number' && Number.isFinite(value));
  return known.length ? known.reduce((total, value) => total + value, 0) : emptyValue;
}

export function aggregateSummaries(results, month) {
  const live = results.filter(result => result.summary && !result.summary.stale);
  // Keep the last known totals visible when the whole site is unavailable. Never mix
  // failed accounts into a partially successful live total.
  const included = live.length ? live : results.filter(result => result.summary);
  const summaries = included.map(result => result.summary);
  const checkins = summaries.filter(summary => summary.checkin?.available && summary.checkin.month === month);
  const issues = results.flatMap(result => {
    const checkin = result.summary?.checkin;
    const error = result.error || result.summary?.warning || (checkin?.protocol !== 'none' && checkin?.error);
    const diagnostic = result.diagnostic || result.summary?.diagnostic || result.summary?.checkin?.diagnostic;
    return error ? [{ accountId: result.account.id, accountName: result.account.name, error, ...(diagnostic ? { diagnostic } : {}) }] : [];
  });
  const emptyValue = results.length ? null : 0;
  const records = included.flatMap(({ account, summary }) =>
    summary.checkin?.available && summary.checkin.month === month
      ? summary.checkin.records.map(record => ({ ...record, accountId: account.id, accountName: account.name }))
      : []
  ).sort((left, right) => right.date.localeCompare(left.date) || left.accountId.localeCompare(right.accountId));
  return {
    accountId: '',
    scope: 'all',
    accountCount: results.length,
    loadedAccountCount: live.length,
    partial: issues.length > 0 || live.length < results.length,
    issues,
    fetchedAt: summaries.map(summary => summary.fetchedAt).filter(Boolean).sort()[0] || null,
    cached: summaries.some(summary => summary.cached),
    stale: !live.length && included.length > 0,
    user: {
      quota: sumKnown(summaries.map(summary => summary.user.quota), emptyValue),
      usedQuota: sumKnown(summaries.map(summary => summary.user.usedQuota), emptyValue),
      requestCount: sumKnown(summaries.map(summary => summary.user.requestCount), emptyValue)
    },
    checkin: {
      available: checkins.length > 0,
      month,
      accountCount: checkins.length,
      checkedInAccountCount: checkins.filter(summary => summary.checkin.checkedInToday === true).length,
      checkinCount: sumKnown(checkins.map(summary => summary.checkin.checkinCount), emptyValue),
      totalQuota: sumKnown(checkins.map(summary => summary.checkin.totalQuota), emptyValue),
      records
    }
  };
}

// Fetch each account's prefix, extending only the stream needed for the next newest row.
export async function mergeAccountLogs(accounts, { page, pageSize }, readPage) {
  const upstreamPageSize = 100;
  const streams = await Promise.all(accounts.map(async account => {
    try {
      const result = await readPage(account, 1, upstreamPageSize);
      return { account, ...result, page: 1, index: 0, consumed: 0 };
    } catch (error) {
      return { account, records: [], total: 0, error: error.message, diagnostic: upstreamDiagnostic(error) };
    }
  }));
  const start = (page - 1) * pageSize;
  const end = start + pageSize;
  const records = [];
  for (let position = 0; position < end; position += 1) {
    const candidates = streams.filter(stream => !stream.error && stream.index < stream.records.length);
    candidates.sort((left, right) => {
      const leftRecord = left.records[left.index];
      const rightRecord = right.records[right.index];
      return String(rightRecord.createdAt || '').localeCompare(String(leftRecord.createdAt || '')) ||
        left.account.id.localeCompare(right.account.id);
    });
    const stream = candidates[0];
    if (!stream) break;
    const record = stream.records[stream.index];
    if (position >= start) records.push({ ...record, accountId: stream.account.id, accountName: stream.account.name });
    stream.index += 1;
    stream.consumed += 1;
    if (position + 1 < end && stream.index === stream.records.length && stream.consumed < stream.total) {
      // A later-page failure invalidates global ordering, so let the caller report it.
      const next = await readPage(stream.account, stream.page + 1, upstreamPageSize);
      if (!next.records.length) throw new Error(`“${stream.account.name}”请求记录在分页时发生变化，请重新查询`);
      stream.records = next.records;
      stream.page += 1;
      stream.index = 0;
    }
  }
  const issues = streams.filter(stream => stream.error).map(stream => ({
    accountId: stream.account.id, accountName: stream.account.name, error: stream.error,
    ...(stream.diagnostic ? { diagnostic: stream.diagnostic } : {})
  }));
  return {
    scope: 'all', accountId: '', page, pageSize, source: 'upstream', records,
    total: streams.reduce((total, stream) => total + stream.total, 0),
    accountCount: accounts.length, loadedAccountCount: streams.length - issues.length,
    partial: issues.length > 0, issues
  };
}
