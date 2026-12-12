import dotenv from 'dotenv';
import express from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ProxyAgent, setGlobalDispatcher } from 'undici';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createVaultStore, parseCookieHeader } from './store.js';
import { createReadCache, createSummaryReader, summarySnapshot } from './cache.js';
import { requestJson, UpstreamError, upstreamDiagnostic, createOriginRequestGate } from './upstream.js';
import { aggregateSummaries, mergeAccountLogs } from './data.js';
import { checkinClock, createCheckinService, normalizeCheckinSchedule, validateCheckinSchedule, checkinDisplay, nextCheckinAt } from './checkin.js';
import { createUsageService, buildUsageStatistics, requiredUsageDates, usageDateStart } from './usage.js';
import { createUpdateService, compareVersions } from './update.js';
import { launchNativeUpdater } from './native-updater.js';

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(serverDirectory, '..');
const envPath = path.resolve(process.env.ENV_FILE || path.join(projectDirectory, '.env'));
const applicationPackage = JSON.parse(await readFile(path.join(projectDirectory, 'package.json'), 'utf8'));
let environmentText = '';
let environmentExists = true;
try { environmentText = await readFile(envPath, 'utf8'); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  environmentExists = false;
}
for (const [name, value] of Object.entries(dotenv.parse(environmentText))) {
  if (process.env[name] === undefined || (['ADMIN_PASSWORD', 'APP_SECRET'].includes(name) && !process.env[name])) process.env[name] = value;
}
const generatedEnvironment = {};
if (!process.env.ADMIN_PASSWORD) generatedEnvironment.ADMIN_PASSWORD = randomBytes(24).toString('base64url');
if (!process.env.APP_SECRET) generatedEnvironment.APP_SECRET = randomBytes(32).toString('hex');
const environmentToSave = environmentExists ? generatedEnvironment : {
  ADMIN_PASSWORD: generatedEnvironment.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD,
  APP_SECRET: generatedEnvironment.APP_SECRET || process.env.APP_SECRET
};
if (Object.keys(environmentToSave).length) {
  await mkdir(path.dirname(envPath), { recursive: true });
  const additions = Object.entries(environmentToSave).map(([name, value]) => `${name}='${value}'`).join('\n');
  await writeFile(envPath, environmentText + '\n' + additions + '\n', { encoding: 'utf8', mode: 0o600 });
  Object.assign(process.env, generatedEnvironment);
  if (generatedEnvironment.ADMIN_PASSWORD) console.log(`首次启动管理密码：${generatedEnvironment.ADMIN_PASSWORD}`);
}
const upstreamProxy = process.env.UPSTREAM_PROXY?.trim();
if (upstreamProxy) {
  let proxyUrl;
  try {
    proxyUrl = new URL(upstreamProxy);
    if (!['http:', 'https:'].includes(proxyUrl.protocol) || proxyUrl.pathname !== '/' || proxyUrl.search || proxyUrl.hash) throw new Error();
  } catch {
    throw new Error('UPSTREAM_PROXY 需要是有效的 HTTP(S) 代理地址，例如 http://127.0.0.1:7890');
  }
  setGlobalDispatcher(new ProxyAgent(upstreamProxy));
  console.log(`AnyRouter 上游代理已启用：${proxyUrl.host}`);
}
const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(projectDirectory, 'data'));
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
let currentVersion = applicationPackage.version;
if (!process.env.APP_REVISION && existsSync(path.join(projectDirectory, '.git'))) {
  try {
    const tag = execFileSync('git', ['describe', '--tags', '--abbrev=0'], { cwd: projectDirectory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (/^v\d+\.\d+\.\d+$/.test(tag) && compareVersions(tag.slice(1), currentVersion) > 0) currentVersion = tag.slice(1);
  } catch { /* A checkout without release tags uses package.json. */ }
}
const updateMode = process.env.UPDATE_MODE === 'docker' || existsSync('/.dockerenv') ? 'docker'
  : process.env.NODE_ENV === 'production' ? 'native' : 'development';
const updateService = await createUpdateService({
  directory: dataDirectory, currentVersion, currentRevision: process.env.APP_REVISION || '', mode: updateMode,
  launchNative: job => launchNativeUpdater({ projectDirectory, directory: dataDirectory, envFile: envPath, host, port, job }, shutdown)
});
const sessionCookieName = 'anyrouter_insights_session';
const sessionLifetimeMs = 8 * 60 * 60 * 1000;
const sessions = new Map();
const loginAttempts = new Map();
const vaultStore = createVaultStore(dataDirectory, process.env.APP_SECRET || '');
let vaultState = await vaultStore.read();
const intervalMs = Number(process.env.UPSTREAM_INTERVAL_MS || 3000);
if (!Number.isSafeInteger(intervalMs) || intervalMs < 1000 || intervalMs > 60000) {
  throw new Error('UPSTREAM_INTERVAL_MS 需要是 1000 至 60000 的整数');
}
const gate = createOriginRequestGate({ intervalMs });
const accountAuth = new Map();
const readDashboardSummary = createSummaryReader(readAccountSummary);
const readScale = createReadCache({ ttlMs: 30 * 60 * 1000 });
const logReaders = new WeakMap();
const verificationCookieNames = ['acw_sc__v2', 'acw_tc', 'cdn_sec_tc'];
let vaultWrites = Promise.resolve();
const checkinService = createCheckinService({
  getAccounts: () => vaultState.accounts,
  getAccount: accountById,
  readSummary: readAccountSummary,
  submit: account => authorizedRequest(account, '/api/user/checkin', account.userId, { method: 'POST', body: {} }),
  saveRecord: persistCheckinRecord
});
const usageService = createUsageService({
  getAccounts: () => vaultState.accounts,
  getAccount: accountById,
  readPage: readAccountLogs,
  readTotals: readAccountUsageTotals,
  saveHistory: persistUsageHistory
});

if (!process.env.ADMIN_PASSWORD || process.env.ADMIN_PASSWORD.length < 12) {
  throw new Error('请在 .env 中设置至少 12 位的 ADMIN_PASSWORD');
}
if (!process.env.APP_SECRET || process.env.APP_SECRET.length < 32) {
  throw new Error('请在 .env 中设置至少 32 位的 APP_SECRET');
}

async function persistState(nextState, expectedState) {
  const operation = vaultWrites.then(async () => {
    if (expectedState && expectedState !== vaultState) return false;
    await vaultStore.write(nextState);
    if (!expectedState || expectedState === vaultState) vaultState = nextState;
    return true;
  });
  vaultWrites = operation.then(() => undefined, () => undefined);
  const saved = await operation;
  if (!saved && !expectedState) throw new Error('账号设置已被另一项操作更新，请重新保存');
  return saved;
}

function accountById(accountId) {
  return vaultState.accounts.find(account => account.id === accountId) || null;
}

function activeAccount() {
  return accountById(vaultState.activeAccountId);
}

function requireAccount(accountId = vaultState.activeAccountId) {
  const account = accountById(accountId);
  if (!account) throw new UpstreamError('请先添加 AnyRouter 账号', 400, 'ACCOUNT_REQUIRED');
  return account;
}

function selectedAccounts(accountId) {
  return accountId ? [requireAccount(String(accountId))] : [...vaultState.accounts];
}

function credentialError(account) {
  if (account.personalToken && account.userId) return '';
  if (account.cookies?.new_api_refresh) return '';
  if (!account.userId && !account.personalToken) return '请补充用户 ID 和个人访问令牌';
  return account.userId ? '请补充个人访问令牌' : '请补充用户 ID';
}

function applyVerificationCookies(existing, fields) {
  if (fields === undefined) return existing;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('验证 Cookie 字段无效');
  const cookies = { ...existing };
  for (const [name, value] of Object.entries(fields)) {
    if (!verificationCookieNames.includes(name) || typeof value !== 'string' || value.length > 8192) {
      throw new Error('验证 Cookie 字段无效');
    }
    if (!value.trim()) continue;
    const parsed = parseCookieHeader(`${name}=${value.trim()}`);
    if (Object.keys(parsed).length !== 1 || parsed[name] !== value.trim()) throw new Error(`${name} 只填写字段值`);
    cookies[name] = parsed[name];
  }
  return cookies;
}

function authState(accountId) {
  if (!accountAuth.has(accountId)) accountAuth.set(accountId, { token: '', expiresAt: 0, refreshPromise: null });
  return accountAuth.get(accountId);
}

function safeAccount(account) {
  const auth = authState(account.id);
  return {
    id: account.id,
    name: account.name,
    origin: account.origin,
    userId: account.userId,
    hasCookies: Object.keys(account.cookies || {}).length > 0,
    hasRefreshCookie: Boolean(account.cookies?.new_api_refresh),
    hasPersonalToken: Boolean(account.personalToken),
    accessTokenExpiresAt: auth.expiresAt ? new Date(auth.expiresAt).toISOString() : null,
    summary: account.summaryCache || null,
    verificationCookies: Object.fromEntries(verificationCookieNames.map(name => [name, Boolean(account.cookies?.[name])])),
    cookiesUpdatedAt: account.cookiesUpdatedAt || null,
    lastSyncError: account.lastSyncError || credentialError(account),
    lastSyncDiagnostic: account.lastSyncError ? account.lastSyncDiagnostic || null : null,
    checkinSchedule: normalizeCheckinSchedule(account.checkinSchedule),
    todayCheckin: checkinDisplay(account),
    nextCheckinAt: nextCheckinAt(account),
    checkinRunning: checkinService.isRunning(account.id)
  };
}

function safeSettings(account = activeAccount()) {
  return {
    accountId: account?.id || '',
    origin: account?.origin || 'https://anyrouter.top',
    userId: account?.userId || '',
    hasCookies: Object.keys(account?.cookies || {}).length > 0,
    hasRefreshCookie: Boolean(account?.cookies?.new_api_refresh),
    hasPersonalToken: Boolean(account?.personalToken),
    accessTokenExpiresAt: account ? (authState(account.id).expiresAt ? new Date(authState(account.id).expiresAt).toISOString() : null) : null
  };
}

async function persistMutableAccount(account) {
  const operation = vaultWrites.then(async () => {
    if (accountById(account.id) !== account) return false;
    await vaultStore.write(vaultState);
    return true;
  });
  vaultWrites = operation.then(() => undefined, () => undefined);
  return operation;
}

async function persistUpdatedAccount(nextAccount, expectedAccount, { preserveCookies = false, preserveSummary = false } = {}) {
  const operation = vaultWrites.then(async () => {
    const current = accountById(expectedAccount.id);
    if (current !== expectedAccount) return false;
    if (nextAccount.origin === current.origin && nextAccount.userId === current.userId) {
      nextAccount.checkinHistory = current.checkinHistory || [];
      nextAccount.usageHistory = current.usageHistory || [];
      nextAccount.usageUpdatedAt = current.usageUpdatedAt;
    }
    if (preserveCookies) {
      nextAccount.cookies = current.cookies;
      nextAccount.cookiesUpdatedAt = current.cookiesUpdatedAt;
    }
    if (preserveSummary) {
      nextAccount.summaryCache = current.summaryCache;
      nextAccount.lastSyncError = current.lastSyncError;
      nextAccount.lastSyncDiagnostic = current.lastSyncDiagnostic;
      nextAccount.lastSyncFailedAt = current.lastSyncFailedAt;
    }
    const nextState = {
      ...vaultState,
      accounts: vaultState.accounts.map(account => account.id === nextAccount.id ? nextAccount : account)
    };
    await vaultStore.write(nextState);
    vaultState = nextState;
    return true;
  });
  vaultWrites = operation.then(() => undefined, () => undefined);
  return operation;
}

async function persistCheckinRecord(expectedAccount, record) {
  const operation = vaultWrites.then(async () => {
    const current = accountById(expectedAccount.id);
    if (!current || current.origin !== expectedAccount.origin || current.userId !== expectedAccount.userId ||
      current.personalToken !== expectedAccount.personalToken) return false;
    const history = (current.checkinHistory || []).filter(item => item.date !== record.date);
    current.checkinHistory = [...history, { ...record }].sort((left, right) => right.date.localeCompare(left.date));
    await vaultStore.write(vaultState);
    return true;
  });
  vaultWrites = operation.then(() => undefined, () => undefined);
  return operation;
}

async function persistUsageHistory(expectedAccount, days, updatedAt) {
  const operation = vaultWrites.then(async () => {
    const account = accountById(expectedAccount.id);
    if (account !== expectedAccount) return false;
    const history = new Map((account.usageHistory || []).map(day => [day.date, day]));
    for (const day of days) history.set(day.date, day);
    const usageHistory = [...history.values()].sort((left, right) => left.date.localeCompare(right.date));
    const nextState = { ...vaultState, accounts: vaultState.accounts.map(item =>
      item === account ? { ...account, usageHistory, usageUpdatedAt: updatedAt } : item) };
    await vaultStore.write(nextState);
    account.usageHistory = usageHistory;
    account.usageUpdatedAt = updatedAt;
    return true;
  });
  vaultWrites = operation.then(() => undefined, () => undefined);
  return operation;
}

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function passwordMatches(value) {
  const supplied = Buffer.from(hash(value));
  const expected = Buffer.from(hash(process.env.ADMIN_PASSWORD));
  return timingSafeEqual(supplied, expected);
}

function readSessionCookie(request) {
  const cookieHeader = request.headers.cookie || '';
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${sessionCookieName}=([^;]+)`));
  return match?.[1] || '';
}

function requireSession(request, response, next) {
  response.setHeader('Cache-Control', 'no-store');
  const value = readSessionCookie(request);
  const key = value ? hash(value) : '';
  const expiresAt = sessions.get(key);
  if (!expiresAt || expiresAt <= Date.now()) {
    sessions.delete(key);
    return response.status(401).json({ error: '管理会话已失效，请重新登录', code: 'LOCAL_SESSION_REQUIRED' });
  }
  next();
}

function validateOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
    return url.origin;
  } catch {
    throw new Error('站点地址需要是完整的 HTTPS 域名，例如 https://anyrouter.top');
  }
}

function parseTokenExpiry(data) {
  const rawExpiry = data?.access_token_expires_at ?? data?.access_expires_at ?? data?.expires_at ?? data?.token_expires_at;
  if (Number.isFinite(Number(rawExpiry))) {
    const value = Number(rawExpiry);
    return value > 1e12 ? value : value * 1000;
  }
  const lifetimeSeconds = Number(data?.expires_in);
  if (Number.isFinite(lifetimeSeconds) && lifetimeSeconds > 0) return Date.now() + lifetimeSeconds * 1000;
  return Date.now() + 15 * 60 * 1000;
}

async function refreshAccessToken(account) {
  if (!account.cookies?.new_api_refresh) {
    throw new UpstreamError('请先保存包含 new_api_refresh 的 AnyRouter 会话 Cookie', 400, 'REFRESH_COOKIE_REQUIRED');
  }
  const auth = authState(account.id);
  if (auth.refreshPromise) return auth.refreshPromise;

  auth.refreshPromise = (async () => {
    const result = await requestJson({
      gate,
      vault: account,
      persistVault: persistMutableAccount,
      route: '/api/user/auth/refresh',
      method: 'POST'
    });
    if (accountById(account.id) !== account) throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
    const data = result?.data || result;
    const token = data?.access_token;
    if (typeof token !== 'string' || !token) {
      throw new UpstreamError('刷新接口未返回短期访问令牌，请检查 Cookie 是否仍有效', 502, 'REFRESH_TOKEN_MISSING');
    }
    auth.token = token;
    auth.expiresAt = parseTokenExpiry(data);
    return { expiresAt: new Date(auth.expiresAt).toISOString() };
  })();

  try {
    return await auth.refreshPromise;
  } finally {
    auth.refreshPromise = null;
  }
}

async function getApiToken(account) {
  if (account.personalToken) return { token: account.personalToken, source: 'personal' };
  const auth = authState(account.id);
  if (!auth.token || auth.expiresAt <= Date.now() + 30000) await refreshAccessToken(account);
  return { token: auth.token, source: 'session' };
}

async function authorizedRequest(account, route, userId = account.userId, options = {}) {
  const requestAccount = account;
  let auth = await getApiToken(requestAccount);
  if (accountById(requestAccount.id) !== requestAccount) throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
  const send = async () => {
    const result = await requestJson({ ...options, gate, vault: requestAccount, persistVault: persistMutableAccount, route, token: auth.token, userId });
    if (accountById(requestAccount.id) !== requestAccount) throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
    return { auth, result, vaultReference: requestAccount };
  };
  try {
    return await send();
  } catch (error) {
    if (auth.source !== 'session' || error.status !== 401) throw error;
    if (accountById(requestAccount.id) !== requestAccount) throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
    const state = authState(requestAccount.id);
    state.token = '';
    state.expiresAt = 0;
    auth = await getApiToken(requestAccount);
    return await send();
  }
}

async function readProfile(account) {
  const { auth, result, vaultReference } = await authorizedRequest(account, '/api/user/self');
  const user = result?.data;
  const userId = String(user?.id ?? user?.user_id ?? '');
  if (!user || !/^\d+$/.test(userId)) throw new UpstreamError('个人资料接口没有返回有效的用户身份', 502, 'UPSTREAM_PROFILE_SCHEMA');
  if (vaultReference !== accountById(account.id)) throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
  if (vaultReference.userId && String(vaultReference.userId) !== userId) {
    throw new UpstreamError('返回的用户 ID 与已绑定账号不一致，已停止读取', 403, 'UPSTREAM_IDENTITY_MISMATCH');
  }
  if (!vaultReference.userId) {
    vaultReference.userId = userId;
    if (!await persistMutableAccount(vaultReference)) throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
  }
  return { auth, user, userId, vaultReference };
}

function amount(raw, scale) {
  return raw !== null && raw !== undefined && Number.isFinite(Number(raw)) && Number.isFinite(scale) && scale > 0 ? Number(raw) / scale : null;
}

function monthValue(value) {
  const month = value || checkinClock().date.slice(0, 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('月份格式无效');
  return month;
}

function checkinProjection(result, month, scale) {
  const data = result?.data || {};
  const stats = data.stats || {};
  const records = Array.isArray(stats.records) ? stats.records : [];
  return {
    available: true,
    enabled: typeof data.enabled === 'boolean' ? data.enabled : null,
    checkedInToday: typeof stats.checked_in_today === 'boolean' ? stats.checked_in_today : null,
    checkinCount: Number.isFinite(Number(stats.checkin_count)) ? Number(stats.checkin_count) : null,
    totalCheckins: Number.isFinite(Number(stats.total_checkins)) ? Number(stats.total_checkins) : null,
    totalQuota: amount(stats.total_quota, scale),
    month,
    records: records.map(record => ({
      date: String(record.checkin_date || ''),
      reward: amount(record.quota_awarded, scale)
    })).filter(record => /^\d{4}-\d{2}-\d{2}$/.test(record.date))
  };
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

app.get('/api/health', (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.json({ status: 'ok', version: currentVersion, revision: process.env.APP_REVISION || '' });
});

app.get('/api/session', (request, response) => {
  const value = readSessionCookie(request);
  const key = value ? hash(value) : '';
  const expiresAt = sessions.get(key);
  const localAddress = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
  const localHost = ['127.0.0.1', 'localhost', '[::1]'].includes(request.hostname);
  const sameOrigin = !request.headers.origin || request.headers.origin === `${request.protocol}://${request.headers.host}`;
  const sameSite = !request.headers['sec-fetch-site'] || ['same-origin', 'same-site', 'none'].includes(request.headers['sec-fetch-site']);
  response.setHeader('Cache-Control', 'no-store');
  response.json({
    authenticated: Boolean(expiresAt && expiresAt > Date.now()),
    ...(localAddress && localHost && sameOrigin && sameSite ? { loginPassword: process.env.ADMIN_PASSWORD } : {})
  });
});

app.post('/api/login', (request, response) => {
  const address = request.socket.remoteAddress || 'local';
  const attempts = loginAttempts.get(address) || { count: 0, expiresAt: Date.now() + 15 * 60 * 1000 };
  if (attempts.expiresAt < Date.now()) {
    attempts.count = 0;
    attempts.expiresAt = Date.now() + 15 * 60 * 1000;
  }
  if (attempts.count >= 10) return response.status(429).json({ error: '登录尝试过多，请 15 分钟后再试' });
  attempts.count += 1;
  loginAttempts.set(address, attempts);
  if (typeof request.body?.password !== 'string' || request.body.password.length > 500 || !passwordMatches(request.body.password)) {
    return response.status(401).json({ error: '管理密码不正确' });
  }
  loginAttempts.delete(address);
  const sessionId = randomBytes(32).toString('base64url');
  sessions.set(hash(sessionId), Date.now() + sessionLifetimeMs);
  response.setHeader('Set-Cookie', `${sessionCookieName}=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionLifetimeMs / 1000}`);
  response.json({ authenticated: true });
});

app.post('/api/logout', requireSession, (request, response) => {
  sessions.delete(hash(readSessionCookie(request)));
  response.setHeader('Set-Cookie', `${sessionCookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  accountAuth.clear();
  response.json({ authenticated: false });
});

app.get('/api/accounts', requireSession, (request, response) => {
  response.json({ activeAccountId: vaultState.activeAccountId, accounts: vaultState.accounts.map(safeAccount) });
});

app.post('/api/accounts', requireSession, async (request, response, next) => {
  try {
    const input = request.body || {};
    const origin = validateOrigin(input.origin || 'https://anyrouter.top');
    const name = String(input.name || '').trim().slice(0, 60) || new URL(origin).hostname;
    if (input.cookieText !== undefined && typeof input.cookieText !== 'string') throw new Error('Cookie 格式无效');
    if (input.personalToken !== undefined && typeof input.personalToken !== 'string') throw new Error('个人令牌格式无效');
    const cookies = applyVerificationCookies(
      typeof input.cookieText === 'string' && input.cookieText.trim() ? parseCookieHeader(input.cookieText) : {},
      input.verificationCookies
    );
    const personalToken = typeof input.personalToken === 'string' ? input.personalToken.trim() : '';
    const userId = String(input.userId || '').trim();
    if (!personalToken || personalToken.length > 8000 || /[\r\n]/.test(personalToken)) throw new Error('请填写有效的个人访问令牌');
    if (!userId) throw new Error('请填写用户 ID');
    if (userId && !/^\d{1,20}$/.test(userId)) throw new Error('用户 ID 只能填写数字');

    const account = {
      id: randomBytes(16).toString('hex'), name, origin, cookies, personalToken, userId,
      checkinSchedule: input.checkinSchedule === undefined ? normalizeCheckinSchedule() : validateCheckinSchedule(input.checkinSchedule),
      checkinHistory: [],
      summaryCache: null, lastSyncError: '',
      cookiesUpdatedAt: Object.keys(cookies).length ? new Date().toISOString() : null
    };
    const currentState = vaultState;
    const nextState = {
      ...currentState,
      activeAccountId: currentState.activeAccountId,
      accounts: [...currentState.accounts, account]
    };
    if (!await persistState(nextState, currentState)) throw new UpstreamError('账号列表已更新，请重试', 409, 'ACCOUNTS_CHANGED');
    response.status(201).json({ account: safeAccount(account), activeAccountId: vaultState.activeAccountId });
  } catch (error) {
    next(error);
  }
});

app.put('/api/accounts/active', requireSession, async (request, response, next) => {
  try {
    const accountId = String(request.body?.accountId || '');
    const account = accountId ? requireAccount(accountId) : null;
    const currentState = vaultState;
    const nextState = { ...currentState, activeAccountId: accountId };
    if (!await persistState(nextState, currentState)) throw new UpstreamError('账号列表已更新，请重试', 409, 'ACCOUNTS_CHANGED');
    response.json({ activeAccountId: accountId, account: account ? safeAccount(account) : null });
  } catch (error) {
    next(error);
  }
});

async function updateAccount(request, response, next) {
  try {
    const existing = requireAccount(request.params.accountId || vaultState.activeAccountId);
    const input = request.body || {};
    const origin = validateOrigin(input.origin || existing.origin);
    const originChanged = origin !== existing.origin;
    const name = String(input.name || existing.name || '').trim().slice(0, 60) || new URL(origin).hostname;
    const nextAccount = {
      ...existing,
      name,
      origin,
      cookies: originChanged ? {} : { ...existing.cookies },
      personalToken: originChanged ? '' : existing.personalToken,
      userId: originChanged ? '' : existing.userId,
      ...(originChanged ? { summaryCache: null, cookiesUpdatedAt: null } : {})
    };
    if (typeof input.cookieText !== 'string' && input.cookieText !== undefined) throw new Error('Cookie 格式无效');
    if (input.cookieText?.trim()) nextAccount.cookies = parseCookieHeader(input.cookieText);
    if (input.clearCookies === true) nextAccount.cookies = {};
    if (input.clearVerificationCookies === true) {
      for (const name of verificationCookieNames) delete nextAccount.cookies[name];
    }
    nextAccount.cookies = applyVerificationCookies(nextAccount.cookies, input.verificationCookies);
    if (typeof input.personalToken !== 'string' && input.personalToken !== undefined) throw new Error('个人令牌格式无效');
    if (input.personalToken?.trim()) nextAccount.personalToken = input.personalToken.trim();
    if (nextAccount.personalToken.length > 8000 || /[\r\n]/.test(nextAccount.personalToken)) throw new Error('个人令牌格式无效');
    if (input.clearPersonalToken === true) nextAccount.personalToken = '';
    if (input.userId !== undefined) {
      const userId = String(input.userId || '').trim();
      if (userId && !/^\d{1,20}$/.test(userId)) throw new Error('用户 ID 只能填写数字');
      nextAccount.userId = userId;
    }
    if (input.checkinSchedule !== undefined) nextAccount.checkinSchedule = validateCheckinSchedule(input.checkinSchedule);
    if (originChanged || nextAccount.userId !== existing.userId) {
      nextAccount.checkinHistory = [];
      nextAccount.usageHistory = [];
      nextAccount.usageUpdatedAt = null;
    }
    const credentialsChanged = originChanged || JSON.stringify(nextAccount.cookies) !== JSON.stringify(existing.cookies) ||
      nextAccount.personalToken !== existing.personalToken || nextAccount.userId !== existing.userId;
    if (nextAccount.personalToken && !nextAccount.userId) throw new Error('请填写与个人访问令牌对应的用户 ID');
    if (credentialsChanged) {
      nextAccount.summaryCache = null;
      nextAccount.lastSyncError = '';
      nextAccount.lastSyncDiagnostic = null;
      nextAccount.lastSyncFailedAt = null;
      nextAccount.cookiesUpdatedAt = Object.keys(nextAccount.cookies).length ? new Date().toISOString() : null;
    }
    const preserveCookies = !originChanged && !input.cookieText?.trim() && !input.clearCookies && !input.clearVerificationCookies &&
      !Object.values(input.verificationCookies || {}).some(value => value.trim());
    if (!await persistUpdatedAccount(nextAccount, existing, { preserveCookies, preserveSummary: !credentialsChanged })) {
      throw new UpstreamError('账号凭据已被另一项操作更新，请重新保存', 409, 'CREDENTIALS_CHANGED');
    }
    if (credentialsChanged) accountAuth.delete(existing.id);
    response.json(request.params.accountId
      ? { account: safeAccount(nextAccount), activeAccountId: vaultState.activeAccountId }
      : safeSettings(nextAccount));
  } catch (error) {
    next(error);
  }
}

app.put('/api/accounts/:accountId', requireSession, updateAccount);
app.put('/api/settings', requireSession, updateAccount);

app.delete('/api/accounts/:accountId', requireSession, async (request, response, next) => {
  try {
    const account = requireAccount(request.params.accountId);
    const currentState = vaultState;
    const accounts = currentState.accounts.filter(item => item.id !== account.id);
    const activeAccountId = currentState.activeAccountId === account.id ? '' : currentState.activeAccountId;
    if (!await persistState({ ...currentState, accounts, activeAccountId }, currentState)) {
      throw new UpstreamError('账号列表已更新，请重试', 409, 'ACCOUNTS_CHANGED');
    }
    accountAuth.delete(account.id);
    response.json({ activeAccountId, accounts: accounts.map(safeAccount) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/settings', requireSession, (request, response) => response.json(safeSettings()));

// Only the public conversion factor is shared across accounts on the same site.
function siteScale(account) {
  return readScale(account.origin, async () => {
    const status = await requestJson({ gate, vault: account, persistVault: persistMutableAccount, route: '/api/status' });
    const scale = Number(status?.data?.quota_per_unit);
    return Number.isFinite(scale) && scale > 0 ? scale : null;
  });
}

async function readAccountSummary(account, month) {
  try {
    const missing = credentialError(account);
    if (missing) throw new UpstreamError(missing, 400, 'CREDENTIALS_REQUIRED');
    const [statusResult, profile] = await Promise.all([
      siteScale(account).then(scale => ({ scale }), error => ({ error })),
      readProfile(account)
    ]);
    const scaleValue = Number(statusResult.scale || account.summaryCache?.user?.quotaPerUnit);
    const scale = Number.isFinite(scaleValue) && scaleValue > 0 ? scaleValue : null;
    let checkin;
    try {
      const { result: checkinResult } = await authorizedRequest(account,
        `/api/user/checkin?month=${encodeURIComponent(month)}`,
        profile.userId
      );
      checkin = checkinProjection(checkinResult, month, scale);
      checkin.records = checkin.records.map(record => ({ ...checkinDisplay(account, record.date), ...record, status: 'confirmed' }));
    } catch (error) {
      // A rate limit partway through a read must not replace a complete snapshot with empty records.
      if (error.code === 'UPSTREAM_RATE_LIMITED' && account.summaryCache?.checkin?.available) throw error;
      checkin = { available: false, error: error.message, diagnostic: upstreamDiagnostic(error), month, records: [] };
    }
    if (profile.vaultReference !== accountById(account.id)) throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');

    const user = profile.user;
    const result = {
      accountId: account.id,
      fetchedAt: new Date().toISOString(),
      authSource: profile.auth.source,
      user: {
        id: profile.userId,
        username: String(user.username || user.display_name || ''),
        group: String(user.group || user.group_name || ''),
        status: user.status ?? null,
        quota: amount(user.quota, scale),
        usedQuota: amount(user.used_quota, scale),
        requestCount: Number.isFinite(Number(user.request_count)) ? Number(user.request_count) : null,
        quotaPerUnit: scale
      },
      checkin,
      settings: safeSettings(account),
      ...(statusResult?.error ? { warning: statusResult.error.message } : {})
    };
    result.diagnostic = upstreamDiagnostic(statusResult?.error) || checkin.diagnostic || null;
    account.summaryCache = result;
    account.lastSyncError = result.warning || checkin.error || '';
    account.lastSyncDiagnostic = result.diagnostic;
    account.lastSyncFailedAt = null;
    if (!await persistMutableAccount(account)) throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
    return result;
  } catch (error) {
    if (accountById(account.id) !== account) throw error;
    account.lastSyncError = error.message;
    account.lastSyncDiagnostic = upstreamDiagnostic(error);
    account.lastSyncFailedAt = new Date().toISOString();
    await persistMutableAccount(account);
    if (account.summaryCache) return summarySnapshot(account, month).summary;
    throw error;
  }
}

async function readAccountLogs(account, { page, pageSize, from, to, quotaPerUnit }) {
    const missing = credentialError(account);
    if (missing) throw new UpstreamError(missing, 400, 'CREDENTIALS_REQUIRED');
    const params = new URLSearchParams({
      p: String(page),
      page_size: String(pageSize),
      type: '2',
      start_timestamp: String(Math.ceil(from / 1000)),
      end_timestamp: String(Math.floor((to - 1) / 1000))
    });
    let result;
    try {
      result = (await authorizedRequest(account, `/api/log/self?${params}`)).result;
    } catch (error) {
      if (!(error instanceof UpstreamError) || ![404, 405].includes(error.status)) throw error;
      result = (await authorizedRequest(account, `/api/log/self/?${params}`)).result;
    }
    const data = result?.data;
    if (!Array.isArray(data?.items) || !Number.isFinite(Number(data.total))) {
      throw new UpstreamError('请求记录接口返回的数据结构无法识别', 502, 'UPSTREAM_LOG_SCHEMA');
    }
    const scaleValue = Number(quotaPerUnit || await siteScale(account).catch(() => null) || account.summaryCache?.user?.quotaPerUnit);
    const scale = Number.isFinite(scaleValue) && scaleValue > 0 ? scaleValue : null;
    return {
      accountId: account.id,
      page,
      pageSize,
      quotaPerUnit: scale,
      total: Number(data.total),
      authSource: account.personalToken ? 'personal' : 'session',
      source: 'upstream',
      records: data.items.map(item => ({
        accountId: account.id,
        accountName: account.name,
        id: String(item.id ?? ''),
        model: String(item.model_name || ''),
        createdAt: Number(item.created_at) > 0 ? new Date(Number(item.created_at) * 1000).toISOString() : null,
        quota: amount(item.quota, scale),
        rawQuota: Number.isSafeInteger(item.quota) && item.quota >= 0 ? item.quota : null,
        promptTokens: Number.isSafeInteger(item.prompt_tokens) && item.prompt_tokens >= 0 ? item.prompt_tokens : null,
        completionTokens: Number.isSafeInteger(item.completion_tokens) && item.completion_tokens >= 0 ? item.completion_tokens : null
      }))
    };
}

async function readAccountUsageTotals(account, { from, to }, firstPage) {
  const params = new URLSearchParams({
    start_timestamp: String(Math.ceil(from / 1000)), end_timestamp: String(Math.floor((to - 1) / 1000))
  });
  let aggregate;
  try { aggregate = (await authorizedRequest(account, `/api/data/self?${params}`)).result?.data; }
  catch (error) {
    if (error.code === 'CREDENTIALS_CHANGED') throw error;
    if (['UPSTREAM_RATE_LIMITED', 'UPSTREAM_CAPTCHA_REQUIRED', 'UPSTREAM_CHALLENGE_FAILED', 'UPSTREAM_FORBIDDEN'].includes(error.code)) throw error;
    return null;
  }
  if (!Array.isArray(aggregate)) return null;
  const first = await firstPage();
  if (!(first.quotaPerUnit > 0)) return null;
  const days = new Map();
  let requests = 0;
  let rawQuota = 0;
  for (const row of aggregate) {
    const timestamp = Number(row.created_at) * 1000;
    if (!Number.isSafeInteger(row.count) || row.count < 0 || !Number.isSafeInteger(row.quota) || row.quota < 0 ||
      !Number.isFinite(timestamp) || timestamp < from || timestamp >= to) return null;
    const date = new Date(timestamp).toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
    if (!days.has(date)) days.set(date, { date, rawQuota: 0, requestCount: 0, promptTokens: null, completionTokens: null });
    const day = days.get(date);
    day.rawQuota += row.quota;
    day.requestCount += row.count;
    requests += row.count;
    rawQuota += row.quota;
    if (!Number.isSafeInteger(rawQuota) || !Number.isSafeInteger(requests)) return null;
  }
  // Aggregation may lag the live log. Use it only after matching the request count.
  if (requests !== first.total) return null;
  if (first.records.length === first.total && rawQuota !== first.records.reduce((sum, row) => sum + row.rawQuota, 0)) return null;
  return { quotaPerUnit: first.quotaPerUnit, days: [...days.values()] };
}

async function readSummarySelection(accountId, month, mode = 'auto') {
  const accounts = selectedAccounts(accountId);
  const results = await Promise.all(accounts.map(async account => {
    try {
      return await readDashboardSummary(account, month, mode);
    } catch (error) {
      return { account, error: error.message, diagnostic: upstreamDiagnostic(error), cause: error };
    }
  }));
  if (accounts.some(account => accountById(account.id) !== account)) {
    throw new UpstreamError('账号列表或凭据已更新，请重新读取', 409, 'CREDENTIALS_CHANGED');
  }
  if (accountId && results[0].cause) throw results[0].cause;
  const aggregate = aggregateSummaries(results, month);
  const summary = accountId ? {
    ...results[0].summary, accountId, scope: 'account', settings: safeSettings(accounts[0]), issues: aggregate.issues
  } : aggregate;
  return { ...summary, needsRefresh: results.some(result => result.needsRefresh), accounts: vaultState.accounts.map(safeAccount) };
}

app.get('/api/data/summary', requireSession, async (request, response, next) => {
  try {
    const mode = request.query.snapshot === 'true' ? 'snapshot' : 'auto';
    response.json(await readSummarySelection(request.query.accountId, monthValue(request.query.month), mode));
  } catch (error) {
    next(error);
  }
});

app.post('/api/refresh', requireSession, async (request, response, next) => {
  try {
    const accountId = request.body?.accountId;
    // Each API request updates response cookies and renews recognized verification cookies.
    // Session-only legacy accounts obtain their short-lived token through getApiToken.
    response.json(await readSummarySelection(accountId, monthValue(request.body?.month), 'force'));
  } catch (error) {
    next(error);
  }
});

app.post('/api/accounts/:accountId/checkin', requireSession, async (request, response, next) => {
  try {
    const account = requireAccount(request.params.accountId);
    const result = await checkinService.run(account.id);
    response.json({ result, account: safeAccount(requireAccount(account.id)) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/data/logs', requireSession, async (request, response, next) => {
  try {
    const accounts = selectedAccounts(request.query.accountId);
    const page = Number(request.query.page || 1);
    const pageSize = Number(request.query.pageSize || 50);
    const from = Date.parse(request.query.from);
    const to = Date.parse(request.query.to);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || !Number.isSafeInteger(pageSize) || pageSize < 10 || pageSize > 100) {
      throw new Error('页码或每页数量无效');
    }
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || from >= to || to > Date.now() + 60000) {
      throw new Error('查询范围无效');
    }
    // Keep UI pages separate from the uncached consistency checks used by usage collection.
    const readPage = (account, page, pageSize) => {
      if (!logReaders.has(account)) logReaders.set(account, createReadCache({ ttlMs: 60000, limit: 12 }));
      const key = [Math.ceil(from / 1000), Math.floor((to - 1) / 1000), page, pageSize].join(':');
      return logReaders.get(account)(key, () => readAccountLogs(account, { page, pageSize, from, to }), request.query.refresh === 'true');
    };
    const result = request.query.accountId
      ? await readPage(accounts[0], page, pageSize)
      : await mergeAccountLogs(accounts, { page, pageSize }, readPage);
    if (accounts.some(account => accountById(account.id) !== account)) {
      throw new UpstreamError('账号列表或凭据已更新，请重新读取', 409, 'CREDENTIALS_CHANGED');
    }
    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.get('/api/data/usage', requireSession, async (request, response, next) => {
  try {
    const accounts = selectedAccounts(request.query.accountId);
    const now = Date.now();
    const options = { from: String(request.query.from || ''), to: String(request.query.to || ''),
      date: String(request.query.date || ''), now };
    if (usageDateStart(options.to) > now || usageDateStart(options.date) > now) throw new Error('统计日期不能晚于今天');
    const dates = requiredUsageDates(options);
    if (request.query.snapshot === 'true') {
      const statistics = buildUsageStatistics(accounts, options);
      statistics.scope = request.query.accountId ? 'account' : 'all';
      statistics.needsRefresh = accounts.some(account => usageService.needsRefresh(account, dates));
      return response.json(statistics);
    }
    const results = await Promise.allSettled(accounts.map(account =>
      usageService.ensure(account, dates, { force: request.query.refresh === 'true' })));
    if (accounts.some(account => accountById(account.id) !== account)) {
      throw new UpstreamError('账号列表或凭据已更新，请重新读取统计', 409, 'CREDENTIALS_CHANGED');
    }
    const issues = results.flatMap((result, index) => result.status === 'rejected' ? [{
      accountId: accounts[index].id, accountName: accounts[index].name, error: result.reason.message,
      ...(upstreamDiagnostic(result.reason) ? { diagnostic: upstreamDiagnostic(result.reason) } : {})
    }] : []);
    const statistics = buildUsageStatistics(accounts, options, issues);
    statistics.scope = request.query.accountId ? 'account' : 'all';
    response.json(statistics);
  } catch (error) { next(error); }
});

app.use('/api/updates', requireSession, (request, response, next) => {
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'GET') {
    const origin = request.headers.origin;
    if ((request.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(request.headers['sec-fetch-site'])) ||
      (origin && new URL(origin).host !== request.headers.host)) {
      return response.status(403).json({ error: '更新操作需要从本管理台发起', code: 'UPDATE_ORIGIN_REQUIRED' });
    }
  }
  next();
});
app.get('/api/updates', async (request, response, next) => {
  try { response.json(await updateService.status()); } catch (error) { next(error); }
});
app.post('/api/updates/check', async (request, response, next) => {
  try { response.json(await updateService.check()); } catch (error) { next(error); }
});
app.put('/api/updates/settings', async (request, response, next) => {
  try { response.json(await updateService.saveSettings(request.body)); } catch (error) { next(error); }
});
app.post('/api/updates/install', async (request, response, next) => {
  try { response.status(202).json(await updateService.start()); } catch (error) { next(error); }
});

app.use('/api', (request, response) => response.status(404).json({ error: '接口不存在', code: 'NOT_FOUND' }));

if (process.env.NODE_ENV === 'production') {
  app.use(express.static(path.join(projectDirectory, 'dist'), { index: false }));
  app.get('*', (request, response, next) => {
    if (request.path.startsWith('/api/')) return next();
    response.sendFile(path.join(projectDirectory, 'dist', 'index.html'));
  });
}

app.use((error, request, response, next) => {
  if (response.headersSent) return next(error);
  const status = Number.isInteger(error.status) ? error.status : 400;
  const diagnostic = upstreamDiagnostic(error);
  if (diagnostic?.retryAt) response.setHeader('Retry-After', String(Math.max(0, Math.ceil((Date.parse(diagnostic.retryAt) - Date.now()) / 1000))));
  response.status(status).json({ error: error.message || '请求失败', code: error.code || 'REQUEST_ERROR', ...(diagnostic ? { diagnostic } : {}) });
});

let checkinTimer;
let usageTimer;
let updateTimer;
let shuttingDown = false;
const httpServer = app.listen(port, host, () => {
  console.log(`AnyRouter Insights listening on http://${host}:${port}`);
  const runScheduledCheckins = () => {
    if (shuttingDown) return;
    return checkinService.tick().then(results => {
      if (results.some(result => result.status === 'rejected')) console.error('定时签到状态保存失败，将在下一次检查时重试');
    }).catch(() => console.error('定时签到检查失败，将在下一次检查时重试'));
  };
  void runScheduledCheckins();
  checkinTimer = setInterval(runScheduledCheckins, 15000);
  checkinTimer.unref();
  const recordUsage = () => {
    if (shuttingDown) return;
    return usageService.tick().then(results => {
      if (results.some(result => result.status === 'rejected')) console.error('部分账号消耗统计读取失败，将在下一次更新时重试');
    }).catch(() => console.error('消耗统计更新失败，将在下一次更新时重试'));
  };
  void recordUsage();
  usageTimer = setInterval(recordUsage, 5 * 60 * 1000);
  usageTimer.unref();
  const checkUpdates = () => {
    if (!shuttingDown) void updateService.tick().catch(error => console.error('自动更新检测失败 ' + error.message));
  };
  checkUpdates();
  updateTimer = setInterval(checkUpdates, 15000);
  updateTimer.unref();
});

async function shutdown(updateWorker) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(checkinTimer);
  clearInterval(usageTimer);
  clearInterval(updateTimer);
  const timeout = setTimeout(() => process.exit(1), 110000);
  timeout.unref();
  await Promise.all([
    new Promise(resolve => httpServer.close(resolve)),
    checkinService.waitForIdle(),
    usageService.waitForIdle(),
    updateService.waitForIdle()
  ]);
  await vaultWrites;
  clearTimeout(timeout);
  if (updateWorker?.connected) {
    await new Promise(resolve => updateWorker.send('drained', resolve));
  }
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
