import { cookieHeader, updateCookies } from './store.js';

const defaultTimeoutMs = 20000;

export class UpstreamError extends Error {
  constructor(message, status = 502, code = 'UPSTREAM_ERROR') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function responseCookies(response) {
  if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
  const value = response.headers.get('set-cookie');
  return value ? [value] : [];
}

function verificationCookieFromHtml(html) {
  if (html.length > 128000 || !html.includes('acw_sc__v2')) return '';
  const challenge = html.match(/\barg1\s*=\s*['"]([0-9a-f]{40})['"]/i);
  const permutation = html.match(/\b(?:var|let|const)\s+\w+\s*=\s*\[([0-9a-fx,\s]+)\]/i);
  if (!challenge || !permutation) return '';

  const positions = permutation[1].split(',').map(value => Number(value.trim()));
  if (positions.length !== 40 || new Set(positions).size !== 40 ||
    positions.some(value => !Number.isInteger(value) || value < 1 || value > 40)) return '';

  const masks = new Set();
  for (const match of html.matchAll(/['"]([a-zA-Z0-9+/=]{40,128})['"]/g)) {
    const encoded = match[1].replace(/[a-zA-Z]/g, character =>
      character === character.toLowerCase() ? character.toUpperCase() : character.toLowerCase());
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    if (/^[0-9a-f]{40}$/i.test(decoded)) masks.add(decoded);
  }
  if (masks.size !== 1) return '';

  const mask = [...masks][0];
  const rearranged = positions.map(position => challenge[1][position - 1]).join('');
  let cookie = '';
  for (let index = 0; index < 40; index += 2) {
    const value = parseInt(rearranged.slice(index, index + 2), 16) ^ parseInt(mask.slice(index, index + 2), 16);
    cookie += value.toString(16).padStart(2, '0');
  }
  return cookie;
}

function safeUpstreamMessage(response, body) {
  if (response.status === 401 && body?.code === 'AUTH_SESSION_REVOKED') {
    return 'AnyRouter 已撤销此登录会话，请重新登录并更新 Cookie';
  }
  if (response.status === 401 || response.status === 403) {
    return '上游拒绝了请求，请检查个人令牌权限、会话状态或站点验证 Cookie';
  }
  if (response.status === 429) return '上游请求过于频繁，请稍后再试';
  if (response.status >= 500) return 'AnyRouter 服务暂时不可用';
  return `AnyRouter 返回 HTTP ${response.status}`;
}

export async function requestJson({
  vault,
  persistVault,
  route,
  method = 'GET',
  token = '',
  userId = '',
  body,
  timeoutMs = defaultTimeoutMs
}) {
  const vaultReference = vault;
  const url = new URL(route, vault.origin);
  const headers = {
    Accept: 'application/json',
    Origin: vault.origin,
    Referer: `${vault.origin}/profile`
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (userId) headers['New-Api-User'] = String(userId);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  // Keep each challenge response paired with the cookies used for its retry.
  let requestCookies = { ...vault.cookies };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const requestHeaders = { ...headers };
    const cookies = cookieHeader(requestCookies);
    if (cookies) requestHeaders.Cookie = cookies;
    let response;
    try {
      response = await fetch(url, {
        method,
        headers: requestHeaders,
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch {
      throw new UpstreamError('连接 AnyRouter 失败，请检查站点地址、本地代理是否运行及代理端口是否正确', 502, 'UPSTREAM_NETWORK');
    }

    const setCookies = responseCookies(response);
    if (setCookies.length) {
      requestCookies = updateCookies(requestCookies, setCookies);
      vault.cookies = updateCookies(vault.cookies, setCookies);
      vault.cookiesUpdatedAt = new Date().toISOString();
      if (await persistVault(vault, vaultReference) === false) {
        throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
      }
    }

    if (response.status >= 300 && response.status < 400) {
      throw new UpstreamError('AnyRouter 将请求重定向到验证或登录页，请检查站点地址和账号凭据', 502, 'UPSTREAM_REDIRECT');
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/json')) {
      const html = await response.text();
      const verificationCookie = attempt === 0 && response.status === 200 ? verificationCookieFromHtml(html) : '';
      if (verificationCookie) {
        requestCookies = { ...requestCookies, acw_sc__v2: verificationCookie };
        vault.cookies = { ...vault.cookies, acw_sc__v2: verificationCookie };
        vault.cookiesUpdatedAt = new Date().toISOString();
        if (await persistVault(vault, vaultReference) === false) {
          throw new UpstreamError('账号凭据已更新，请重新读取数据', 409, 'CREDENTIALS_CHANGED');
        }
        continue;
      }
      throw new UpstreamError('AnyRouter 返回验证 HTML，服务端验证未通过，请检查出口网络及验证 Cookie', 502, 'UPSTREAM_NON_JSON');
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new UpstreamError('AnyRouter 返回了无法解析的数据', 502, 'UPSTREAM_INVALID_JSON');
    }

    if (!response.ok || result?.success === false) {
      throw new UpstreamError(safeUpstreamMessage(response, result), response.status >= 400 ? response.status : 502,
        typeof result?.code === 'string' ? result.code : 'UPSTREAM_REJECTED');
    }
    return result;
  }
}
