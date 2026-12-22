import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalAuth, createSessionStore, requestSessionToken, sessionCookieName, sessionMaxAgeSeconds, sessionRenewalIntervalMs } from './auth.js';

async function fixture(t, options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'anyrouter-auth-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = options.now ?? Date.parse('2026-12-20T12:00:00Z');
  const credentials = { username: options.username || 'admin', password: options.password || 'a-strong-test-password', secret: options.secret || 'a'.repeat(64) };
  const store = await createSessionStore({ directory, ...credentials, clock: () => time, randomToken: options.randomToken, warn: options.warn });
  return { directory, credentials, store, setTime: value => { time = value; }, getTime: () => time };
}

function responseRecorder() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

function request({ token, source = 'cookie', secure = false, body, address = '127.0.0.1' } = {}) {
  return {
    headers: {
      ...(token && source === 'cookie' ? { cookie: `${sessionCookieName}=${encodeURIComponent(token)}` } : {}),
      ...(token && source === 'bearer' ? { authorization: `Bearer ${token}` } : {}),
      ...(secure ? { 'x-forwarded-proto': 'https' } : {})
    },
    socket: { remoteAddress: address }, body, secure
  };
}

test('persistent sessions survive store restart and only token digests are written', async t => {
  const value = await fixture(t);
  const { token, tokenHash } = await value.store.createSession();
  const contents = await readFile(path.join(value.directory, 'sessions.json'), 'utf8');
  assert.match(contents, new RegExp(tokenHash));
  assert.doesNotMatch(contents, new RegExp(token));
  if (process.platform !== 'win32') assert.equal((await stat(path.join(value.directory, 'sessions.json'))).mode & 0o777, 0o600);

  const restarted = await createSessionStore({ directory: value.directory, ...value.credentials, clock: value.getTime });
  assert.equal(restarted.verifyToken(token).username, 'admin');
  value.setTime(value.getTime() + 20 * 365 * 86400000);
  assert.equal(restarted.verifyToken(token).tokenHash, tokenHash);
});

test('revoking one token leaves another device session valid', async t => {
  const value = await fixture(t);
  const first = await value.store.createSession();
  const second = await value.store.createSession();
  assert.equal(await value.store.revokeToken(first.token), true);
  assert.equal(value.store.verifyToken(first.token), null);
  assert.equal(value.store.verifyToken(second.token).username, 'admin');
});

test('credential fingerprints invalidate sessions after username, password, or app secret changes', async t => {
  const value = await fixture(t);
  const { token } = await value.store.createSession();
  for (const changed of [
    { ...value.credentials, username: 'new-admin' },
    { ...value.credentials, password: 'another-strong-password' },
    { ...value.credentials, secret: 'b'.repeat(64) }
  ]) {
    const updated = await createSessionStore({ directory: value.directory, ...changed, clock: value.getTime });
    assert.equal(updated.verifyToken(token), null);
  }
});

test('session files that are missing or malformed safely start empty', async t => {
  const warnings = [];
  const value = await fixture(t, { warn: message => warnings.push(message) });
  await import('node:fs/promises').then(fs => fs.writeFile(path.join(value.directory, 'sessions.json'), '{broken', 'utf8'));
  const recovered = await createSessionStore({ directory: value.directory, ...value.credentials, warn: message => warnings.push(message) });
  assert.equal(recovered.verifyToken('anything'), null);
  assert.equal(warnings.length, 1);
});

test('account validation and login use uniform errors and a per-address rate limit', async t => {
  const value = await fixture(t);
  const auth = createLocalAuth({ sessionStore: value.store, ...value.credentials, clock: value.getTime, maxAttempts: 10 });
  for (const body of [
    { username: 'wrong', password: value.credentials.password },
    { username: value.credentials.username, password: 'wrong-password' },
    { password: value.credentials.password }
  ]) {
    const response = responseRecorder();
    await auth.login(request({ body }), response);
    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.body, { error: '账号或密码不正确' });
  }
  for (let attempt = 3; attempt < 10; attempt += 1) {
    const response = responseRecorder();
    await auth.login(request({ body: { username: 'wrong', password: 'wrong-password' } }), response);
    assert.equal(response.statusCode, 401);
  }
  const limited = responseRecorder();
  await auth.login(request({ body: { username: 'wrong', password: 'wrong-password' } }), limited);
  assert.equal(limited.statusCode, 429);
});

test('login creates an HttpOnly long-lived cookie and applies Secure only on HTTPS', async t => {
  const value = await fixture(t);
  const auth = createLocalAuth({ sessionStore: value.store, ...value.credentials, isLocalRequest: () => true });
  const response = responseRecorder();
  await auth.login(request({ body: value.credentials, secure: true }), response);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { authenticated: true, username: value.credentials.username });
  assert.match(response.headers['set-cookie'], /HttpOnly/);
  assert.match(response.headers['set-cookie'], /SameSite=Strict/);
  assert.match(response.headers['set-cookie'], /Secure/);
  assert.match(response.headers['set-cookie'], new RegExp(`Max-Age=${sessionMaxAgeSeconds}`));
  const token = decodeURIComponent(response.headers['set-cookie'].split(';')[0].split('=').slice(1).join('='));
  assert.ok(value.store.verifyToken(token));
  const sessionResponse = responseRecorder();
  assert.deepEqual(auth.session(request({ token }), sessionResponse), { authenticated: true, username: value.credentials.username, loginUsername: value.credentials.username });
  assert.equal(sessionResponse.headers['cache-control'], 'no-store');
});

test('requireSession accepts Bearer tokens, renews cookies only after one day, and logout revokes only its token', async t => {
  const value = await fixture(t);
  const auth = createLocalAuth({ sessionStore: value.store, ...value.credentials, clock: value.getTime });
  const first = await value.store.createSession();
  const second = await value.store.createSession();
  const bearerResponse = responseRecorder();
  let continued = false;
  await auth.requireSession(request({ token: second.token, source: 'bearer' }), bearerResponse, () => { continued = true; });
  assert.equal(continued, true);
  assert.equal(bearerResponse.headers['set-cookie'], undefined);

  value.setTime(value.getTime() + sessionRenewalIntervalMs - 1);
  const recentResponse = responseRecorder();
  await auth.requireSession(request({ token: first.token }), recentResponse, () => {});
  assert.equal(recentResponse.headers['set-cookie'], undefined);
  value.setTime(value.getTime() + 1);
  const renewedResponse = responseRecorder();
  await auth.requireSession(request({ token: first.token }), renewedResponse, () => {});
  assert.match(renewedResponse.headers['set-cookie'], new RegExp(`Max-Age=${sessionMaxAgeSeconds}`));

  const logoutRequest = request({ token: first.token });
  logoutRequest.localSessionToken = first.token;
  const logoutResponse = responseRecorder();
  await auth.logout(logoutRequest, logoutResponse, error => { throw error; });
  assert.deepEqual(logoutResponse.body, { authenticated: false });
  assert.equal(value.store.verifyToken(first.token), null);
  assert.equal(value.store.verifyToken(second.token).username, 'admin');
  assert.match(logoutResponse.headers['set-cookie'], /Max-Age=0/);
});

test('local setup exposes only its username and insecure requests omit Secure', async t => {
  const value = await fixture(t);
  const auth = createLocalAuth({ sessionStore: value.store, ...value.credentials, isLocalRequest: () => true });
  const session = responseRecorder();
  assert.deepEqual(auth.session(request(), session), { authenticated: false, loginUsername: 'admin' });
  assert.equal(Object.hasOwn(session.body || {}, 'loginPassword'), false);
  const response = responseRecorder();
  await auth.login(request({ body: value.credentials }), response);
  assert.doesNotMatch(response.headers['set-cookie'], /; Secure/);
  assert.equal(requestSessionToken(request({ token: 'bearer-token', source: 'bearer' })).token, 'bearer-token');
});
