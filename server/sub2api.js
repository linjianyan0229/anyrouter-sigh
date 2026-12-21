import { checkinClock, checkinDisplay, checkinTimeZone, validResetHour } from './checkin.js';
import { retryAfterSeconds, upstreamGate, UpstreamError } from './upstream.js';

// Usage history stores integer units, while balances and check-in rewards are already in USD.
export const sub2ApiQuotaPerUnit = 1e9;

const invalidCredentials = 'Sub2API 登录凭据已失效，请重新获取并更新 Refresh Token';
const unauthorized = 'Sub2API 访问令牌已失效，请更新 Access Token 或补充 Refresh Token';
const checkinUnavailable = '该 Sub2API 站点未检测到受支持的签到接口';

function assertCurrent(account, { isCurrent }) {
  if (isCurrent && !isCurrent(account)) throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
}

async function saveAccount(account, helpers) {
  if (await helpers.persistVault(account) === false) {
    throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
  }
}

// Only project known fields. Some upstream errors echo the request or its Authorization header.
function publicText(value, account, token) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value);
  if ([token, account.authToken, account.refreshToken].some(secret => secret && text.includes(secret)) ||
    /bearer\s|(?:auth|access|refresh)_?token\W*[:=]/i.test(text)) return '';
  return text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
}

export async function requestSub2ApiJson(account, route, options = {}) {
  const { gate = upstreamGate, method = 'GET', token, body, timeoutMs = 20000, jsonContentType } = options;
  const absolute = route.startsWith('/api/');
  const url = new URL(absolute ? route : `/api/v1${route}`, account.origin);
  if (!absolute && method === 'GET') url.searchParams.set('timezone', checkinTimeZone);
  const headers = { Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const pathname = route.split('?', 1)[0];
  const isUsage = pathname === '/usage' || pathname.startsWith('/usage/');
  if (isUsage || pathname === '/auth/me' || pathname === '/user' || pathname.startsWith('/user/') ||
      pathname === '/keys' || pathname === '/groups/available') headers['x-user-ui-request'] = '1';
  const allowConflict = options.allowConflict && method === 'POST' && pathname === '/api/checkin';
  if (body !== undefined || jsonContentType) headers['Content-Type'] = 'application/json';
  if (route === '/auth/refresh') headers.Accept = 'application/json';

  return gate.run(url.origin, async () => {
    assertCurrent(account, options);
    // The origin queue or a token refresh may have delayed the POST past reset.
    if (method === 'POST' && (pathname === '/api/checkin' || pathname === '/check-in')) options.assertCycle?.();
    let response;
    try {
      response = await fetch(url, {
        method, headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
    } catch {
      throw new UpstreamError('连接 Sub2API 失败或超时，请检查站点地址和网络', 502, 'UPSTREAM_NETWORK');
    }
    assertCurrent(account, options);
    const status = response.status;
    const details = { upstreamStatus: status, endpoint: url.pathname, observedAt: new Date().toISOString() };
    if (allowConflict && status === 409) {
      await response.body?.cancel();
      return { already_checked_in: true };
    }
    if (status === 429) {
      const seconds = retryAfterSeconds(response.headers.get('retry-after'));
      await response.body?.cancel();
      throw new UpstreamError('Sub2API 请求过于频繁（HTTP 429）。', 429, 'UPSTREAM_RATE_LIMITED',
        { ...details, kind: 'rate-limit', retryAfterSeconds: seconds });
    }
    if (status === 401 || status === 403 || status >= 500 || (status >= 300 && status < 400)) {
      await response.body?.cancel();
      if (status === 401) throw new UpstreamError(unauthorized, 401, 'UPSTREAM_UNAUTHORIZED', details);
      if (status === 403) throw new UpstreamError('Sub2API 拒绝访问，请检查账号权限', 403, 'UPSTREAM_FORBIDDEN', details);
      if (status >= 500) throw new UpstreamError(`Sub2API 服务暂时不可用（HTTP ${status}）`, status, 'UPSTREAM_UNAVAILABLE', details);
      throw new UpstreamError('Sub2API 返回重定向，请检查站点地址', 502, 'UPSTREAM_REDIRECT', details);
    }
    let result;
    try {
      result = await response.json();
    } catch (error) {
      assertCurrent(account, options);
      if (error.name === 'TimeoutError' || error.name === 'AbortError') {
        throw new UpstreamError('读取 Sub2API 响应超时', 502, 'UPSTREAM_NETWORK', details);
      }
      throw new UpstreamError('Sub2API 返回了非 JSON 响应，请检查站点地址', 502, 'UPSTREAM_NON_JSON', details);
    }
    assertCurrent(account, options);
    if (result?.code === 401) throw new UpstreamError(unauthorized, 401, 'UPSTREAM_UNAUTHORIZED', details);
    if (allowConflict && result?.code === 409) return { already_checked_in: true };
    if (!response.ok || result?.code !== 0) {
      // These endpoints may echo key names, email addresses or other private metadata.
      if (isUsage) throw new UpstreamError('Sub2API 用量查询失败', response.ok ? 502 : status, 'SUB2API_REJECTED', details);
      if (absolute) throw new UpstreamError('Sub2API 签到请求失败', response.ok ? 502 : status, 'SUB2API_REJECTED', details);
      const reason = publicText(result?.reason ?? result?.code, account, token);
      const message = publicText(result?.message, account, token) || '请求失败';
      throw new UpstreamError(`Sub2API ${message}（${reason || `HTTP ${status}`}）`, response.ok ? 502 : status,
        'SUB2API_REJECTED', { ...details, reason });
    }
    return result.data;
  });
}

const refreshStates = new WeakMap();

function stateFor(account, helpers) {
  if (helpers.authState) return helpers.authState;
  if (!refreshStates.has(account)) refreshStates.set(account, {});
  return refreshStates.get(account);
}

async function rotateToken(account, helpers) {
  assertCurrent(account, helpers);
  if (helpers.authState?.editingAccess) throw new UpstreamError('账号凭据正在更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
  if (!account.refreshToken) throw new UpstreamError(invalidCredentials, 401, 'SUB2API_REFRESH_REQUIRED');
  let data;
  try {
    data = await requestSub2ApiJson(account, '/auth/refresh', {
      ...helpers, method: 'POST', token: '', body: { refresh_token: account.refreshToken }
    });
  } catch (error) {
    if (![401, 403].includes(error.status) && error.code !== 'SUB2API_REJECTED') throw error;
    account.authToken = '';
    account.tokenExpiresAt = null;
    await saveAccount(account, helpers);
    throw new UpstreamError(invalidCredentials, 401, 'SUB2API_REFRESH_INVALID', error.details);
  }
  if (typeof data?.access_token !== 'string' || !data.access_token.trim()) {
    throw new UpstreamError('Sub2API 刷新接口未返回有效的 Access Token', 502, 'REFRESH_TOKEN_MISSING');
  }
  const expiresAt = Date.now() + Number(data.expires_in) * 1000;
  account.authToken = data.access_token.trim();
  if (typeof data.refresh_token === 'string' && data.refresh_token.trim()) account.refreshToken = data.refresh_token.trim();
  account.tokenExpiresAt = Number(data.expires_in) > 0 && expiresAt <= 8640000000000000 ? expiresAt : null;
  await saveAccount(account, helpers);
}

export function refreshSub2ApiToken(account, helpers) {
  const auth = stateFor(account, helpers);
  if (!auth.refreshPromise) {
    auth.refreshPromise = rotateToken(account, helpers).finally(() => { auth.refreshPromise = null; });
  }
  return auth.refreshPromise;
}

export async function authorizedSub2ApiRequest(account, route, options) {
  const auth = stateFor(account, options);
  // A manually supplied access token may have no known expiry and no refresh token.
  if (auth.refreshPromise) await auth.refreshPromise;
  else if (!account.authToken || (account.refreshToken && !(account.tokenExpiresAt > Date.now() + 30000))) {
    await refreshSub2ApiToken(account, options);
  }
  const token = account.authToken;
  const send = () => requestSub2ApiJson(account, route, { ...options, token: account.authToken });
  try {
    return await send();
  } catch (error) {
    if (error.status !== 401 || !account.refreshToken) throw error;
    // A late 401 may belong to the token that another request has already rotated.
    if (auth.refreshPromise) await auth.refreshPromise;
    else if (account.authToken === token) await refreshSub2ApiToken(account, options);
    return send();
  }
}

function nonnegativeAmount(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function nonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function validDate(date) {
  return typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date;
}

function toScaledQuota(value) {
  const amount = nonnegativeAmount(value);
  return amount === null ? null : nonnegativeInteger(Math.round(amount * sub2ApiQuotaPerUnit));
}

function usageRange(from, to) {
  return { start_date: checkinClock(from).date, end_date: checkinClock(Math.max(from, to - 1)).date };
}

function usageText(value, account, item) {
  const text = publicText(value, account);
  if (/@|[?#]|\b(?:\d{1,3}\.){3}\d{1,3}\b|::|(?:[a-f0-9]{1,4}:){3}|\bsk-[a-z0-9_-]+/i.test(text)) return '';
  const privateFields = [item.api_key?.name, item.api_key_name, item.api_key?.key, item.ip_address, item.email];
  return privateFields.some(field => typeof field === 'string' && field && text.includes(field)) ? '' : text;
}

export async function readSub2ApiLogs(account, { page, pageSize, from, to }, helpers) {
  const params = new URLSearchParams({
    page, page_size: pageSize, ...usageRange(from, to), sort_by: 'created_at', sort_order: 'desc'
  });
  const data = await authorizedSub2ApiRequest(account, `/usage?${params}`, helpers);
  const total = nonnegativeInteger(nonnegativeAmount(data?.total));
  if (!Array.isArray(data?.items) || total === null || data.items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new UpstreamError('Sub2API 请求记录数据结构无法识别', 502, 'UPSTREAM_LOG_SCHEMA');
  }
  const records = data.items.map(item => {
    const createdAt = Date.parse(item.created_at);
    return {
      accountId: account.id, accountName: account.name,
      id: typeof item.id === 'number' ? String(item.id) : usageText(item.id, account, item),
      model: usageText(item.model, account, item), endpoint: usageText(item.inbound_endpoint, account, item),
      createdAt: Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : null,
      quota: nonnegativeAmount(item.actual_cost), rawQuota: toScaledQuota(item.actual_cost),
      promptTokens: nonnegativeInteger(item.input_tokens), completionTokens: nonnegativeInteger(item.output_tokens),
      cacheCreationTokens: nonnegativeInteger(item.cache_creation_tokens), cacheReadTokens: nonnegativeInteger(item.cache_read_tokens),
      standardCost: nonnegativeAmount(item.total_cost), durationMs: nonnegativeInteger(item.duration_ms),
      firstTokenMs: nonnegativeInteger(item.first_token_ms)
    };
  });
  return { accountId: account.id, page, pageSize, quotaPerUnit: sub2ApiQuotaPerUnit, total,
    authSource: 'sub2api', source: 'upstream', records };
}

export async function readSub2ApiUsageTotals(account, { from, to }, helpers) {
  const range = usageRange(from, to);
  const params = new URLSearchParams({ ...range, granularity: 'day' });
  const data = await authorizedSub2ApiRequest(account, `/usage/dashboard/trend?${params}`, helpers);
  const invalidTrend = () => new UpstreamError('Sub2API 每日消耗数据结构无法识别', 502, 'UPSTREAM_USAGE_SCHEMA');
  if (!Array.isArray(data?.trend)) throw invalidTrend();
  const days = new Map();
  for (const row of data.trend) {
    const date = row?.date;
    if (!validDate(date)) throw invalidTrend();
    if (date < range.start_date || date > range.end_date) continue;
    const rawQuota = toScaledQuota(row.actual_cost);
    const requestCount = nonnegativeInteger(row.requests);
    if (rawQuota === null || requestCount === null || days.has(date)) throw invalidTrend();
    days.set(date, { date, rawQuota, requestCount,
      promptTokens: nonnegativeInteger(row.input_tokens), completionTokens: nonnegativeInteger(row.output_tokens) });
  }
  return { quotaPerUnit: sub2ApiQuotaPerUnit, days: [...days.values()] };
}

function calendarProjection(account, month, status, calendar) {
  if (!status || !calendar || !Array.isArray(calendar.days ?? [])) {
    throw new UpstreamError('Sub2API 签到数据格式无效', 502, 'UPSTREAM_CHECKIN_SCHEMA');
  }
  const rewards = new Map();
  for (const day of calendar.days ?? []) {
    if (validDate(day?.date) && day.date.slice(0, 7) === month) rewards.set(day.date, Number(day.reward_amount));
  }
  const todayRecord = status.checked_in_today === true && validDate(status.check_in_date)
    ? { date: status.check_in_date, reward: Number(status.today_reward ?? 0) } : null;
  if (todayRecord && todayRecord.date.slice(0, 7) === month && !rewards.has(todayRecord.date)) {
    rewards.set(todayRecord.date, todayRecord.reward);
  }
  if ([...rewards.values()].some(reward => !Number.isFinite(reward))) {
    throw new UpstreamError('Sub2API 签到奖励格式无效', 502, 'UPSTREAM_CHECKIN_SCHEMA');
  }
  const records = [...rewards].map(([date, reward]) => ({ ...checkinDisplay(account, date), status: 'confirmed', reward }))
    .sort((a, b) => b.date.localeCompare(a.date));
  return {
    available: true, protocol: 'v1', month, resetHour: 0,
    cycleDate: validDate(status.check_in_date) ? status.check_in_date : null,
    enabled: typeof status.enabled === 'boolean' ? status.enabled : null,
    checkedInToday: typeof status.checked_in_today === 'boolean' ? status.checked_in_today : null,
    todayRecord, records, checkinCount: records.length,
    totalCheckins: Number.isSafeInteger(status.total_check_in_days) ? status.total_check_in_days : null,
    totalQuota: records.reduce((sum, record) => sum + record.reward, 0)
  };
}

function customCheckinProjection(account, month, status) {
  const { period_key: cycleDate, reset_hour: resetHour = 0, next_reset_at: nextResetAt, can_checkin: canCheckin } = status ?? {};
  const checkedInToday = status?.checked_in ?? (typeof canCheckin === 'boolean' ? !canCheckin : null);
  const reward = nonnegativeAmount(status?.amount);
  if (!validDate(cycleDate) || !validResetHour(resetHour) ||
      typeof checkedInToday !== 'boolean' || (checkedInToday && reward === null)) {
    throw new UpstreamError('Sub2API 自定义签到数据格式无效', 502, 'UPSTREAM_CHECKIN_SCHEMA');
  }

  // This endpoint only knows the current cycle. Keep confirmed history in its original month.
  const byDate = new Map();
  for (const item of account.checkinHistory ?? []) {
    if (item.status !== 'confirmed' || typeof item.date !== 'string' || item.date.slice(0, 7) !== month) continue;
    const record = { date: item.date, reward: item.reward, status: 'confirmed' };
    if (item.balanceBefore !== undefined) record.balanceBefore = item.balanceBefore;
    if (item.balanceAfter !== undefined) record.balanceAfter = item.balanceAfter;
    byDate.set(item.date, record);
  }
  const todayRecord = checkedInToday ? { date: cycleDate, reward } : null;
  if (todayRecord && cycleDate.slice(0, 7) === month) {
    byDate.set(cycleDate, { ...byDate.get(cycleDate), ...todayRecord, status: 'confirmed' });
  }
  const records = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
  const validResetTime = typeof nextResetAt === 'string' && /^[\dT:.+Z-]+$/.test(nextResetAt) && Number.isFinite(Date.parse(nextResetAt));
  return {
    available: true, protocol: 'custom-checkin', month, enabled: true, checkedInToday, cycleDate, resetHour,
    nextResetAt: validResetTime ? nextResetAt : null,
    todayRecord, records, checkinCount: records.length, totalCheckins: null,
    totalQuota: records.reduce((sum, record) => sum + (record.reward ?? 0), 0)
  };
}

function isNotFoundError(error) {
  // A missing token refresh endpoint, a business code or a failed body read isn't a missing check-in API.
  return ['SUB2API_REJECTED', 'UPSTREAM_NON_JSON'].includes(error.code) &&
    [404, 405].includes(error.details?.upstreamStatus) &&
    ['/api/v1/check-in/status', '/api/v1/check-in/calendar', '/api/checkin/status'].includes(error.details.endpoint);
}

async function readCheckin(account, month, helpers) {
  const preferred = account.summaryCache?.checkin?.protocol;
  const protocols = preferred === 'custom-checkin' ? ['custom-checkin', 'v1'] : ['v1', 'custom-checkin'];
  for (const protocol of protocols) {
    try {
      if (protocol === 'custom-checkin') {
        const status = await authorizedSub2ApiRequest(account, '/api/checkin/status', { ...helpers, jsonContentType: true });
        return { checkin: customCheckinProjection(account, month, status), balance: status.balance };
      }
      const status = await authorizedSub2ApiRequest(account, '/check-in/status', helpers);
      const calendar = await authorizedSub2ApiRequest(account, `/check-in/calendar?month=${encodeURIComponent(month)}`, helpers);
      return { checkin: calendarProjection(account, month, status, calendar), balance: status.balance };
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }
  }
  return { checkin: { available: false, protocol: 'none', enabled: false, month, resetHour: 0, records: [], error: checkinUnavailable } };
}

export async function readSub2ApiSummary(account, month, helpers) {
  const me = await authorizedSub2ApiRequest(account, '/auth/me', helpers);
  const userId = String(me?.id ?? '');
  if (!/^\d+$/.test(userId)) throw new UpstreamError('Sub2API 未返回有效的用户身份', 502, 'UPSTREAM_PROFILE_SCHEMA');
  if (account.userId && String(account.userId) !== userId) {
    throw new UpstreamError('返回的用户 ID 与已绑定账号不一致，已停止读取', 403, 'UPSTREAM_IDENTITY_MISMATCH');
  }
  if (!account.userId) {
    account.userId = userId;
    await saveAccount(account, helpers);
  }
  const { checkin, balance: statusBalance } = await readCheckin(account, month, helpers);
  const balance = statusBalance ?? me.balance;
  if (balance == null || !Number.isFinite(Number(balance))) {
    throw new UpstreamError('Sub2API 余额或签到数据格式无效', 502, 'UPSTREAM_CHECKIN_SCHEMA');
  }
  let stats;
  try {
    stats = await authorizedSub2ApiRequest(account, '/usage/dashboard/stats', helpers);
  } catch (error) {
    if (error.code === 'CREDENTIALS_CHANGED' || error.code === 'UPSTREAM_RATE_LIMITED') throw error;
    // Some sites expose balances and check-ins without dashboard statistics.
  }
  const username = publicText(me.username || me.email || '', account);
  return {
    accountId: account.id, authSource: 'sub2api', fetchedAt: new Date().toISOString(),
    user: {
      id: userId, username: checkin.protocol === 'custom-checkin' && username.includes('@') ? '' : username, group: '',
      status: typeof me.status === 'string' ? publicText(me.status, account) : Number.isFinite(me.status) ? me.status : null,
      quota: Number(balance), usedQuota: nonnegativeAmount(stats?.total_actual_cost),
      requestCount: nonnegativeInteger(stats?.total_requests), quotaPerUnit: 1
    },
    checkin
  };
}

export async function submitSub2ApiCheckin(account, helpers) {
  const protocol = account.summaryCache?.checkin?.protocol;
  if (protocol === 'none') throw new UpstreamError(checkinUnavailable, 400, 'CHECKIN_UNAVAILABLE');
  if (protocol === 'custom-checkin') {
    return authorizedSub2ApiRequest(account, '/api/checkin', { ...helpers, method: 'POST', jsonContentType: true, allowConflict: true });
  }
  return authorizedSub2ApiRequest(account, '/check-in', { ...helpers, method: 'POST' });
}
