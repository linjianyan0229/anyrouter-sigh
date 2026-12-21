import { cookieHeader, updateCookies } from './store.js';

const defaultTimeoutMs = 20000;
const defaultCooldownMs = 15 * 60 * 1000;

export class UpstreamError extends Error {
  constructor(message, status = 502, code = 'UPSTREAM_ERROR', details = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function upstreamDiagnostic(error) {
  return error instanceof UpstreamError && error.details ? { code: error.code, ...error.details } : null;
}

function headerValue(response, name) {
  return (response.headers.get(name) || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 180);
}

export function retryAfterSeconds(value, now = Date.now()) {
  if (!value?.trim()) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) {
    const seconds = Number(text);
    return Number.isSafeInteger(seconds) && now + seconds * 1000 <= 8640000000000000 ? seconds : null;
  }
  if (/^[+-]\d+$/.test(text)) return null;
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? Math.max(0, Math.ceil((timestamp - now) / 1000)) : null;
}

export function classifyUpstreamResponse(response, html, url, now = Date.now()) {
  const endpoint = url.pathname;
  const edgeRule = headerValue(response, 'x-tengine-error');
  const details = {
    upstreamStatus: response.status,
    endpoint,
    server: headerValue(response, 'server'),
    edgeRule,
    contentType: headerValue(response, 'content-type'),
    observedAt: new Date(now).toISOString()
  };
  const text = html.slice(0, 128000).replace(/<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<[^>]*>/g, ' ');
  const rateLimited = response.status === 429 || /http_ratelimit|rate[_ -]?limit|too many requests/i.test(edgeRule) ||
    (response.status === 403 && /too many requests|rate limit exceeded|请求过于频繁|访问过于频繁/i.test(text));
  if (rateLimited) {
    const seconds = retryAfterSeconds(headerValue(response, 'retry-after'), now);
    const evidence = edgeRule ? `；边缘规则 ${edgeRule}` : '';
    const retry = seconds === null ? '上游未提供恢复时间' : `上游要求至少等待 ${seconds} 秒`;
    return new UpstreamError(`AnyRouter 上游限流：HTTP ${response.status}${evidence}。上游未提供限流阈值和计数范围；${retry}。`, 429,
      'UPSTREAM_RATE_LIMITED', { ...details, kind: 'rate-limit', retryAfterSeconds: seconds, limitThreshold: null, limitScope: null });
  }
  // Detect interactive challenges without executing their scripts or attempting to solve them.
  const slider = /initAliyunCaptcha|aliyunCaptcha|noCaptcha|nc-container|nc_wrapper|nc_scale|AWSC[\s\S]{0,200}['"]nc['"]|拖动滑块|滑动验证|滑块验证|向右滑动|滑动到最右/i.test(html);
  const captcha = slider || /g-recaptcha|hcaptcha|cf-turnstile|geetest|人机验证|验证您是人|verify (?:that )?you are human/i.test(html);
  if (captcha) {
    return new UpstreamError(`AnyRouter 要求${slider ? '滑块' : '人机'}验证（HTTP ${response.status}）。请在浏览器中打开 ${url.origin} 手动完成验证，再更新验证 Cookie。浏览器与服务器出口不同，验证结果可能不能用于服务器。`, 502,
      'UPSTREAM_CAPTCHA_REQUIRED', { ...details, kind: 'captcha', verificationType: slider ? 'slider' : 'human', manualVerificationUrl: url.origin });
  }
  if (html.includes('acw_sc__v2')) {
    return new UpstreamError(`AnyRouter 返回浏览器 JS 验证页（HTTP ${response.status}），当前服务端验证未通过；请检查出口网络及验证 Cookie。`, 502,
      'UPSTREAM_CHALLENGE_FAILED', { ...details, kind: 'browser-challenge' });
  }
  if (response.status === 403) {
    return new UpstreamError(`AnyRouter 上游拒绝访问：HTTP 403${edgeRule ? `；边缘规则 ${edgeRule}` : ''}。响应未说明具体限制原因，不能据此判断为限流或 Cookie 失效。`, 502,
      'UPSTREAM_FORBIDDEN', { ...details, kind: 'forbidden' });
  }
  return new UpstreamError(`AnyRouter 返回非 JSON 响应（HTTP ${response.status}，${details.contentType || '未提供响应类型'}），未识别到明确的限流或人机验证信息。`, 502,
    'UPSTREAM_NON_JSON', { ...details, kind: 'non-json' });
}

function coolingError(error, until, fallback, skipped = false) {
  const time = new Date(until).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  const message = fallback
    ? `已暂停同站点请求至北京时间 ${time}（本地冷却策略，不代表上游解封时间）。`
    : `已按上游 Retry-After 暂停同站点请求至北京时间 ${time}。`;
  return new UpstreamError(`${error.message} ${message}`, 429, error.code,
    { ...error.details, retryAt: new Date(until).toISOString(), cooldownSource: fallback ? 'local' : 'upstream', requestSkipped: skipped });
}

export function createOriginRequestGate({ intervalMs = 1000, cooldownMs = defaultCooldownMs, clock = Date.now,
  wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)) } = {}) {
  const origins = new Map();
  return {
    async run(origin, operation) {
      if (!origins.has(origin)) origins.set(origin, { tail: Promise.resolve(), nextAt: 0, until: 0, failure: null, fallback: true });
      const state = origins.get(origin);
      const task = state.tail.then(async () => {
        const rejectCooling = () => {
          if (state.failure && clock() < state.until) throw coolingError(state.failure, state.until, state.fallback, true);
        };
        // Retries within the same operation keep the origin lock and consume another slot.
        const reserveSlot = async () => {
          rejectCooling();
          const delay = state.nextAt - clock();
          if (delay > 0) await wait(delay);
          rejectCooling();
          state.nextAt = clock() + intervalMs;
        };
        await reserveSlot();
        try { return await operation(reserveSlot); }
        catch (error) {
          if (error?.code === 'UPSTREAM_RATE_LIMITED') {
            const seconds = error.details?.retryAfterSeconds;
            state.fallback = seconds == null;
            state.until = clock() + (state.fallback ? cooldownMs : seconds * 1000);
            state.failure = error;
            throw coolingError(error, state.until, state.fallback);
          }
          throw error;
        }
      });
      state.tail = task.catch(() => {});
      return task;
    }
  };
}

export const upstreamGate = createOriginRequestGate();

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
  timeoutMs = defaultTimeoutMs,
  gate = upstreamGate
}) {
  const origin = new URL(route, vault.origin).origin;
  return gate.run(origin, reserveSlot => performJsonRequest({ reserveSlot, vault, persistVault, route, method, token, userId, body, timeoutMs }));
}

async function performJsonRequest({ reserveSlot, vault, persistVault, route, method, token, userId, body, timeoutMs }) {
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
    if (attempt > 0) await reserveSlot();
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
    if (response.status === 429 || /http_ratelimit|rate[_ -]?limit/i.test(headerValue(response, 'x-tengine-error'))) {
      await response.body?.cancel();
      throw classifyUpstreamResponse(response, '', url);
    }
    if (!contentType.toLowerCase().includes('application/json')) {
      const html = await response.text();
      const failure = classifyUpstreamResponse(response, html, url);
      if (failure.code === 'UPSTREAM_RATE_LIMITED' || failure.code === 'UPSTREAM_CAPTCHA_REQUIRED') throw failure;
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
      throw failure;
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
