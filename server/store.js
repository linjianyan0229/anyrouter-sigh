import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeCheckinSchedule } from './checkin.js';

const vaultFileName = 'credentials.enc';

function normalizeVault(value) {
  if (Array.isArray(value?.accounts)) {
    const accounts = value.accounts.map(account => ({
      ...account,
      siteType: account.siteType === 'sub2api' ? 'sub2api' : 'anyrouter',
      authToken: typeof account.authToken === 'string' ? account.authToken : '',
      refreshToken: typeof account.refreshToken === 'string' ? account.refreshToken : '',
      tokenExpiresAt: Number.isFinite(account.tokenExpiresAt) && Math.abs(account.tokenExpiresAt) <= 8640000000000000
        ? account.tokenExpiresAt : null,
      credentialsVersion: Number.isSafeInteger(account.credentialsVersion) && account.credentialsVersion >= 0 ? account.credentialsVersion : 0,
      cookies: account.cookies && typeof account.cookies === 'object' ? account.cookies : {},
      personalToken: typeof account.personalToken === 'string' ? account.personalToken : '',
      userId: account.userId == null ? '' : String(account.userId),
      checkinSchedule: normalizeCheckinSchedule(account.checkinSchedule),
      checkinHistory: Array.isArray(account.checkinHistory) ? account.checkinHistory : [],
      usageHistory: Array.isArray(account.usageHistory) ? account.usageHistory : []
    }));
    const activeAccountId = accounts.some(account => account.id === value.activeAccountId)
      ? value.activeAccountId
      : '';
    return { version: 2, activeAccountId, accounts };
  }

  if (value && typeof value === 'object' && (value.origin || value.cookies || value.personalToken || value.userId)) {
    return normalizeVault({
      activeAccountId: 'default',
      accounts: [{
        id: 'default',
        name: new URL(value.origin || 'https://anyrouter.top').hostname,
        origin: value.origin || 'https://anyrouter.top',
        cookies: value.cookies && typeof value.cookies === 'object' ? value.cookies : {},
        personalToken: typeof value.personalToken === 'string' ? value.personalToken : '',
        userId: value.userId == null ? '' : String(value.userId)
      }]
    });
  }

  return { version: 2, activeAccountId: '', accounts: [] };
}

export function createVaultStore(dataDirectory, secret) {
  const filePath = path.join(dataDirectory, vaultFileName);
  const key = createHash('sha256').update(secret).digest();

  function encrypt(value) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return JSON.stringify({
      version: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64')
    });
  }

  function decrypt(encoded) {
    const envelope = JSON.parse(encoded);
    if (envelope.version !== 1) throw new Error('凭据文件版本不受支持');
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final()
    ]);
    return JSON.parse(plaintext.toString('utf8'));
  }

  async function read() {
    try {
      return normalizeVault(decrypt(await readFile(filePath, 'utf8')));
    } catch (error) {
      if (error.code === 'ENOENT') {
        return { version: 2, activeAccountId: '', accounts: [] };
      }
      throw new Error('凭据文件无法解密，请确认 APP_SECRET 与首次启动时一致');
    }
  }

  async function write(value) {
    await mkdir(dataDirectory, { recursive: true });
    const temporaryPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temporaryPath, encrypt(normalizeVault(value)), { encoding: 'utf8', mode: 0o600 });
    await rename(temporaryPath, filePath);
  }

  return { read, write };
}

export function cookieHeader(cookies) {
  return Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join('; ');
}

export function parseCookieHeader(value) {
  const text = value.replace(/^\s*cookie\s*:\s*/i, '').trim();
  if (!text) return {};

  const cookies = {};
  for (const entry of text.split(/[;\r\n]+/)) {
    const separator = entry.indexOf('=');
    if (separator < 1) continue;
    const name = entry.slice(0, separator).trim();
    const cookieValue = entry.slice(separator + 1).trim().replace(/^"(.*)"$/, '$1');
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) || /[\u0000-\u0020;,]/.test(cookieValue)) {
      throw new Error('Cookie 格式无效，请粘贴浏览器请求头中的 name=value 列表');
    }
    cookies[name] = cookieValue;
  }

  if (Object.keys(cookies).length === 0) throw new Error('Cookie 格式无效，请粘贴浏览器请求头中的 name=value 列表');
  return cookies;
}

export function updateCookies(existing, setCookieHeaders) {
  const updated = { ...existing };
  for (const header of setCookieHeaders) {
    const [pair, ...attributes] = header.split(';');
    const separator = pair.indexOf('=');
    if (separator < 1) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    const maxAge = attributes.find(attribute => /^\s*max-age=/i.test(attribute));
    const expires = attributes.find(attribute => /^\s*expires=/i.test(attribute));
    const expiredByAge = maxAge && Number(maxAge.split('=')[1]) <= 0;
    const expiredByDate = expires && Date.parse(expires.split('=').slice(1).join('=')) <= Date.now();
    if (expiredByAge || expiredByDate || value === '') delete updated[name];
    else updated[name] = value;
  }
  return updated;
}
