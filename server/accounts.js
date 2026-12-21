import { randomBytes } from 'node:crypto';
import { normalizeCheckinSchedule, validateCheckinSchedule } from './checkin.js';
import { parseCookieHeader } from './store.js';

export const verificationCookieNames = ['acw_sc__v2', 'acw_tc', 'cdn_sec_tc'];

export function credentialError(account) {
  if (account.siteType === 'sub2api') return account.refreshToken || account.authToken ? '' : '请补充 Refresh Token 或 Access Token';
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

function validateOrigin(value, siteType) {
  try {
    if (typeof value !== 'string' || !/^https:\/\//i.test(value.trim())) throw new Error();
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
    return url.origin;
  } catch {
    const example = siteType === 'sub2api' ? 'https://gogo.aiqingxiang.xyz' : 'https://anyrouter.top';
    throw new Error(`站点地址需要是完整的 HTTPS 域名，例如 ${example}`);
  }
}

function sub2ApiCredentials(input, previous) {
  function token(value, saved, clear) {
    if (value !== undefined && (typeof value !== 'string' || value.length > 16384 || /[\r\n]/.test(value))) {
      throw new Error('Sub2API 令牌格式无效');
    }
    return clear === true ? '' : value?.trim() || saved || '';
  }
  const refreshToken = token(input.refreshToken, previous?.refreshToken, input.clearRefreshToken);
  const authToken = token(input.authToken, previous?.authToken, input.clearAuthToken);
  if (!refreshToken && !authToken) throw new Error('请补充 Refresh Token 或 Access Token');
  const sameAccess = authToken && authToken === previous?.authToken && (!refreshToken || refreshToken === previous.refreshToken);
  return {
    authToken, refreshToken, tokenExpiresAt: sameAccess ? previous.tokenExpiresAt : null,
    userId: previous?.userId || '', cookies: {}, personalToken: ''
  };
}

function anyRouterCredentials(input, previous, creating) {
  if (input.cookieText !== undefined && typeof input.cookieText !== 'string') throw new Error('Cookie 格式无效');
  let cookies = input.cookieText?.trim() ? parseCookieHeader(input.cookieText) : { ...previous?.cookies };
  if (input.clearCookies === true) cookies = {};
  if (input.clearVerificationCookies === true) {
    for (const name of verificationCookieNames) delete cookies[name];
  }
  cookies = applyVerificationCookies(cookies, input.verificationCookies);
  if (input.personalToken !== undefined && typeof input.personalToken !== 'string') throw new Error('个人令牌格式无效');
  const personalToken = input.clearPersonalToken === true ? '' : input.personalToken?.trim() || previous?.personalToken || '';
  const userId = input.userId === undefined ? previous?.userId || '' : String(input.userId || '').trim();
  if (personalToken.length > 8000 || /[\r\n]/.test(personalToken)) throw new Error('个人令牌格式无效');
  if (creating && !personalToken) throw new Error('请填写有效的个人访问令牌');
  if (personalToken && !userId) throw new Error('请填写与个人访问令牌对应的用户 ID');
  if (userId && !/^\d{1,20}$/.test(userId)) throw new Error('用户 ID 只能填写数字');
  return { cookies, personalToken, userId, authToken: '', refreshToken: '', tokenExpiresAt: null };
}

export function accountFromInput(input, current) {
  const siteType = input.siteType === undefined ? current?.siteType || 'anyrouter' : input.siteType;
  if (!['anyrouter', 'sub2api'].includes(siteType)) throw new Error('站点类型无效');
  const defaultOrigin = current?.origin || (siteType === 'anyrouter' ? 'https://anyrouter.top' : '');
  const origin = validateOrigin(input.origin === undefined || (siteType === 'anyrouter' && !input.origin) ? defaultOrigin : input.origin, siteType);
  const previous = current?.origin === origin && current.siteType === siteType ? current : null;
  const credentials = siteType === 'sub2api'
    ? sub2ApiCredentials(input, previous)
    : anyRouterCredentials(input, previous, !current || current.siteType !== siteType);
  const changed = !previous || credentials.userId !== previous.userId || credentials.personalToken !== previous.personalToken ||
    credentials.authToken !== previous.authToken || credentials.refreshToken !== previous.refreshToken ||
    JSON.stringify(credentials.cookies) !== JSON.stringify(previous.cookies);
  return {
    ...current, ...credentials, siteType, origin,
    id: current?.id || randomBytes(16).toString('hex'),
    name: String(input.name || current?.name || '').trim().slice(0, 60) || new URL(origin).hostname,
    checkinSchedule: input.checkinSchedule === undefined ? normalizeCheckinSchedule(current?.checkinSchedule) : validateCheckinSchedule(input.checkinSchedule),
    credentialsVersion: (current?.credentialsVersion || 0) + (current && changed ? 1 : 0),
    ...(!previous || previous.userId !== credentials.userId ? { checkinHistory: [], usageHistory: [], usageUpdatedAt: null } : {}),
    ...(changed ? {
      summaryCache: null, lastSyncError: '', lastSyncDiagnostic: null, lastSyncFailedAt: null,
      cookiesUpdatedAt: Object.keys(credentials.cookies).length ? new Date().toISOString() : null
    } : {})
  };
}

export function sameCredentials(current, expected) {
  return Boolean(current) && current.id === expected.id && current.credentialsVersion === expected.credentialsVersion &&
    current.origin === expected.origin && current.siteType === expected.siteType;
}
