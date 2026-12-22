import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

export const sessionCookieName = 'anyrouter_insights_session';
export const sessionMaxAgeSeconds = 34_560_000;
export const sessionRenewalIntervalMs = 24 * 60 * 60 * 1000;
const loginWindowMs = 15 * 60 * 1000;
const loginLimit = 10;

export function hashSecret(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

export function secretMatches(supplied, expected) {
  return timingSafeEqual(Buffer.from(hashSecret(typeof supplied === 'string' ? supplied : '')),
    Buffer.from(hashSecret(expected)));
}

export function validateAdminUsername(value) {
  if (typeof value !== 'string') throw new Error('ADMIN_USERNAME 必须是 1 至 64 个字符的字符串');
  const username = value.trim();
  if (!username || username.length > 64 || /[\u0000-\u001f\u007f]/u.test(username)) {
    throw new Error('ADMIN_USERNAME 必须是 1 至 64 个字符且不能包含控制字符');
  }
  return username;
}

export function credentialFingerprint({ username, password, secret }) {
  return createHmac('sha256', secret).update(username + '\0' + password).digest('hex');
}

export async function createSessionStore({ directory, username, password, secret, clock = Date.now,
  randomToken = () => randomBytes(32).toString('base64url'), warn = message => console.warn(message) }) {
  const filePath = path.join(directory, 'sessions.json');
  const fingerprint = credentialFingerprint({ username, password, secret });
  const sessions = new Map();
  let writes = Promise.resolve();

  async function persist() {
    const operation = writes.then(async () => {
      await mkdir(directory, { recursive: true });
      const temporary = filePath + '.' + randomBytes(8).toString('hex') + '.tmp';
      try {
        await writeFile(temporary, JSON.stringify({ version: 1, sessions: [...sessions.values()] }, null, 2) + '\n', { mode: 0o600 });
        await chmod(temporary, 0o600);
        await rename(temporary, filePath);
      } catch (error) {
        await rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
    });
    writes = operation.then(() => undefined, () => undefined);
    await operation;
  }

  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed?.version !== 1 || !Array.isArray(parsed.sessions)) throw new Error('会话文件格式无效');
    for (const session of parsed.sessions) {
      if (typeof session?.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(session.tokenHash) ||
          session.username !== username || session.credentialFingerprint !== fingerprint ||
          typeof session.createdAt !== 'string' || !Number.isFinite(Date.parse(session.createdAt)) ||
          typeof session.lastRenewedAt !== 'string' || !Number.isFinite(Date.parse(session.lastRenewedAt))) continue;
      sessions.set(session.tokenHash, { tokenHash: session.tokenHash, username: session.username,
        credentialFingerprint: session.credentialFingerprint, createdAt: session.createdAt, lastRenewedAt: session.lastRenewedAt });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') warn('管理会话文件无法读取，已安全清空会话：' + error.message);
  }

  return {
    async createSession(sessionUsername = username) {
      const token = randomToken();
      const tokenHash = hashSecret(token);
      const timestamp = new Date(clock()).toISOString();
      const session = { tokenHash, username: sessionUsername, credentialFingerprint: fingerprint,
        createdAt: timestamp, lastRenewedAt: timestamp };
      sessions.set(tokenHash, session);
      try { await persist(); } catch (error) { sessions.delete(tokenHash); throw error; }
      return { token, tokenHash, session: { ...session } };
    },
    verifyToken(token) {
      if (typeof token !== 'string' || !token) return null;
      const session = sessions.get(hashSecret(token));
      return session?.credentialFingerprint === fingerprint ? { ...session } : null;
    },
    async touchSession(tokenHash) {
      const session = sessions.get(tokenHash);
      if (!session || session.credentialFingerprint !== fingerprint || clock() - Date.parse(session.lastRenewedAt) < sessionRenewalIntervalMs) return false;
      const previous = session.lastRenewedAt;
      session.lastRenewedAt = new Date(clock()).toISOString();
      try { await persist(); } catch (error) { session.lastRenewedAt = previous; throw error; }
      return true;
    },
    async revokeToken(token) {
      const tokenHash = hashSecret(token);
      if (!sessions.has(tokenHash)) return false;
      const session = sessions.get(tokenHash);
      sessions.delete(tokenHash);
      try { await persist(); } catch (error) { sessions.set(tokenHash, session); throw error; }
      return true;
    },
    async revokeAll() {
      const previous = new Map(sessions);
      sessions.clear();
      try { await persist(); } catch (error) { for (const [key, value] of previous) sessions.set(key, value); throw error; }
    },
    async flush() { await writes; },
    filePath
  };
}

function cookieToken(request) {
  const entry = String(request.headers.cookie || '').split(';').map(item => item.trim())
    .find(item => item.startsWith(sessionCookieName + '='));
  if (!entry) return '';
  try { return decodeURIComponent(entry.slice(sessionCookieName.length + 1)); } catch { return ''; }
}

function bearerToken(request) {
  const match = /^Bearer\s+(.+)$/i.exec(String(request.headers.authorization || ''));
  return match?.[1]?.trim() || '';
}

export function requestSessionToken(request) {
  const cookie = cookieToken(request);
  return cookie ? { token: cookie, source: 'cookie' } :
    (bearerToken(request) ? { token: bearerToken(request), source: 'bearer' } : null);
}

export function requestIsSecure(request) {
  const forwardedProtocol = String(request.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return request.secure === true || forwardedProtocol === 'https';
}

function cookieHeader(request, token, maxAge) {
  return sessionCookieName + '=' + encodeURIComponent(token) + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=' + maxAge +
    (requestIsSecure(request) ? '; Secure' : '');
}

export function createLocalAuth({ sessionStore, username, password, isLocalRequest = () => false,
  clock = Date.now, maxAttempts = loginLimit, windowMs = loginWindowMs }) {
  const attempts = new Map();

  function resolve(request) {
    const candidate = requestSessionToken(request);
    if (!candidate) return null;
    const session = sessionStore.verifyToken(candidate.token);
    return session ? { ...candidate, session } : null;
  }

  function session(request, response) {
    const authenticated = resolve(request);
    response.setHeader('Cache-Control', 'no-store');
    return {
      authenticated: Boolean(authenticated),
      ...(authenticated ? { username: authenticated.session.username } : {}),
      ...(isLocalRequest(request) ? { loginUsername: username } : {})
    };
  }

  async function requireSession(request, response, next) {
    response.setHeader('Cache-Control', 'no-store');
    const authenticated = resolve(request);
    if (!authenticated) return response.status(401).json({ error: '管理会话已失效，请重新登录', code: 'LOCAL_SESSION_REQUIRED' });
    request.localSessionToken = authenticated.token;
    request.localSessionSource = authenticated.source;
    request.localSessionUsername = authenticated.session.username;
    try {
      const renewed = await sessionStore.touchSession(authenticated.session.tokenHash);
      if (renewed && authenticated.source === 'cookie') response.setHeader('Set-Cookie', cookieHeader(request, authenticated.token, sessionMaxAgeSeconds));
    } catch (error) { return next(error); }
    next();
  }

  async function login(request, response) {
    const address = request.socket?.remoteAddress || 'local';
    const existing = attempts.get(address);
    const current = existing && existing.resetAt > clock() ? existing : { count: 0, resetAt: clock() + windowMs };
    if (current.count >= maxAttempts) {
      attempts.set(address, current);
      return response.status(429).json({ error: '登录尝试过多，请 15 分钟后再试' });
    }
    current.count += 1;
    attempts.set(address, current);
    const suppliedUsername = typeof request.body?.username === 'string' ? request.body.username.trim() : '';
    const suppliedPassword = typeof request.body?.password === 'string' ? request.body.password : '';
    const usernameValid = suppliedUsername.length > 0 && suppliedUsername.length <= 64 && !/[\u0000-\u001f\u007f]/u.test(suppliedUsername);
    const passwordValid = suppliedPassword.length > 0 && suppliedPassword.length <= 500;
    const matches = secretMatches(suppliedUsername, username) && secretMatches(suppliedPassword, password);
    if (!usernameValid || !passwordValid || !matches) return response.status(401).json({ error: '账号或密码不正确' });
    try {
      const { token } = await sessionStore.createSession(username);
      attempts.delete(address);
      response.setHeader('Set-Cookie', cookieHeader(request, token, sessionMaxAgeSeconds));
      return response.json({ authenticated: true, username });
    } catch {
      return response.status(500).json({ error: '无法保存管理会话，请检查数据目录权限' });
    }
  }

  async function logout(request, response, next) {
    try {
      await sessionStore.revokeToken(request.localSessionToken || '');
      response.setHeader('Set-Cookie', cookieHeader(request, '', 0));
      response.json({ authenticated: false });
    } catch (error) { next(error); }
  }

  return { session, login, logout, requireSession };
}
