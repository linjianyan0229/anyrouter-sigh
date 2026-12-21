import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createUpdateService, compareVersions, releaseMetadata, validateUpdateSettings } from './update.js';
import { readJson, writeJson } from './update-files.js';
import { installDockerUpdate, replacementConfiguration, recoverDockerUpdate } from './docker-updater.js';
import { extractRelease, runNativeUpdater } from './native-updater.js';

const revision = 'a'.repeat(40);
function release(version = '1.0.2') {
  const tag = 'v' + version;
  return { tag_name: tag, target_commitish: revision, published_at: '2026-12-05T00:00:00Z', body: 'Quota statistics and online updates',
    assets: [`anyrouter-insights-${tag}.tar.gz`, 'release-manifest.json', 'SHA256SUMS'].map(name => ({
      name, digest: 'sha256:' + 'b'.repeat(64), browser_download_url: `https://github.com/linjianyan0229/anyrouter-sigh/releases/download/${tag}/${name}`
    })) };
}
async function temporary(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'anyrouter-update-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('version checks accept stable official releases and validate update settings', () => {
  assert.equal(compareVersions('1.0.10', '1.0.2') > 0, true);
  assert.throws(() => compareVersions('1.0.2-beta', '1.0.1'));
  assert.equal(releaseMetadata(release()).image, 'ghcr.io/linjianyan0229/anyrouter-sigh:v1.0.2');
  const invalid = release(); invalid.assets[0].browser_download_url = 'https://other.example/package.tar.gz';
  assert.throws(() => releaseMetadata(invalid));
  assert.throws(() => releaseMetadata({ ...release(), prerelease: true }));
  assert.throws(() => validateUpdateSettings({ automatic: 'true', intervalMinutes: 15 }));
  assert.throws(() => validateUpdateSettings({ automatic: true, intervalMinutes: 4 }));
});

test('concurrent checks and installs share one release request and one job', async t => {
  const directory = await temporary(t);
  let calls = 0;
  let launches = 0;
  const service = await createUpdateService({ directory, currentVersion: '1.0.1', mode: 'native',
    fetchRelease: async () => { calls += 1; await new Promise(resolve => setTimeout(resolve, 10)); return release(); },
    launchNative: async () => { launches += 1; } });
  const checks = await Promise.all([service.check(), service.check()]);
  assert.equal(calls, 1);
  assert.equal(checks.every(value => value.hasUpdate), true);
  const jobs = await Promise.all([service.start(), service.start()]);
  assert.equal(launches, 1);
  assert.equal(jobs[0].job.id, jobs[1].job.id);
  await service.start(); assert.equal(launches, 1);
});

test('automatic settings persist and survive concurrent release detection', async t => {
  const directory = await temporary(t);
  let now = Date.parse('2026-12-05T01:00:00Z');
  let calls = 0;
  let launches = 0;
  const options = { directory, currentVersion: '1.0.1', mode: 'native', clock: () => now,
    fetchRelease: async () => { calls += 1; await new Promise(resolve => setTimeout(resolve, 10)); return release(); }, launchNative: async () => { launches += 1; } };
  const service = await createUpdateService(options);
  await service.tick(); assert.equal(calls, 0);
  await Promise.all([service.check(), service.saveSettings({ automatic: true, intervalMinutes: 5 })]);
  assert.equal((await service.status()).settings.automatic, true);
  await service.tick(); assert.equal(launches, 0);
  now += 5 * 60000;
  await service.tick(); assert.equal(launches, 1);
  await service.tick(); assert.equal(launches, 1);
  const restored = await createUpdateService(options);
  assert.deepEqual((await restored.status()).settings, { automatic: true, intervalMinutes: 5 });
});

test('failed checks preserve the last release and unavailable agents prevent installation', async t => {
  const directory = await temporary(t);
  let fail = false;
  const service = await createUpdateService({ directory, currentVersion: '1.0.1', mode: 'docker', fetchRelease: async () => {
    if (fail) throw new Error('network failure'); return release();
  } });
  await service.check(); fail = true;
  await assert.rejects(service.check(), /network failure/);
  assert.equal((await service.status()).latest.version, '1.0.2');
  await assert.rejects(service.start(), /updater/);
  await assert.rejects(service.saveSettings({ automatic: true, intervalMinutes: 15 }), /updater/);
  await writeJson(path.join(directory, 'update-agent.json'), { ready: true, updatedAt: new Date().toISOString() });
  assert.equal((await service.status()).available, true);
});

test('host heartbeat enables manual and automatic panel jobs, and expires safely', async t => {
  for (const kind of ['manual', 'automatic']) {
    const directory = await temporary(t);
    const currentRevision = 'b'.repeat(40);
    let now = Date.parse('2026-12-05T01:00:00Z');
    const service = await createUpdateService({ directory, mode: 'docker', currentVersion: '1.0.1',
      currentRevision, clock: () => now, fetchRelease: async () => release() });
    const agent = path.join(directory, 'update-agent.json');
    const beat = { provider: 'sulmate-host', ready: true, updatedAt: new Date(now).toISOString() };
    await writeJson(agent, beat);
    const online = await service.status();
    assert.equal(online.available, true);
    assert.match(online.availabilityMessage, /宿主机/);
    if (kind === 'manual') await service.start();
    else {
      await service.saveSettings({ automatic: true, intervalMinutes: 15 });
      await service.tick();
    }
    const file = path.join(directory, 'update-job.json');
    const job = await readJson(file);
    assert.equal(job.state, 'queued');
    assert.equal(job.kind, kind);
    assert.equal(job.previousRevision, currentRevision);
    assert.equal(job.previousVersion, '1.0.1');
    assert.equal(job.release.tag, 'v1.0.2');
    assert.equal(job.release.revision, revision);
    assert.equal(job.release.image, 'ghcr.io/linjianyan0229/anyrouter-sigh:v1.0.2');
    await writeJson(file, { ...job, state: 'rolled-back', message: '已恢复原版本' });
    const restored = await service.status();
    assert.equal(restored.busy, false);
    assert.equal(restored.job.message, '已恢复原版本');
    now += 30000;
    assert.equal((await service.status()).available, false);
    await assert.rejects(service.start(), /宿主机/);
    await writeJson(agent, { ...beat, updatedAt: new Date(now + 60000).toISOString() });
    assert.equal((await service.status()).available, false);
    assert.equal((await readJson(file)).id, job.id);
  }
});

function dockerFixture() {
  const old = { Id: 'old-container', Name: '/anyrouter-main', Config: { Image: 'old-image', Env: ['APP_SECRET=fixture', 'APP_REVISION=old'],
    Labels: { 'com.docker.compose.project': 'fixture', 'com.docker.compose.service': 'anyrouter' } },
    HostConfig: { Binds: ['fixture-data:/app/data'], PortBindings: { '3000/tcp': [{ HostIp: '127.0.0.1', HostPort: '3000' }] } },
    NetworkSettings: { Networks: { fixture_default: { Aliases: ['anyrouter'], IPAMConfig: null } } }, State: { Running: true, Health: { Status: 'healthy' } } };
  const image = { Id: 'new-image', Config: { Labels: { 'org.opencontainers.image.version': '1.0.2', 'org.opencontainers.image.revision': revision } } };
  const calls = [];
  let unhealthy = false;
  const request = async (method, route, body) => {
    calls.push({ method, route, body });
    if (route.startsWith('/images/create')) return [];
    if (route.startsWith('/images/')) return image;
    if (route === '/containers/old-container/json') return old;
    if (route === '/containers/new-container/json') return { Id: 'new-container', State: { Running: true, Health: { Status: unhealthy ? 'unhealthy' : 'healthy' } } };
    if (route.startsWith('/containers/old-container/rename')) { old.Name = '/' + decodeURIComponent(route.split('name=')[1]); return null; }
    if (route.startsWith('/containers/create')) return { Id: 'new-container' };
    return null;
  };
  return { old, image, calls, request, failHealth: () => { unhealthy = true; } };
}
function job() { return { id: 'fixture-update', release: releaseMetadata(release()), state: 'queued', startedAt: new Date().toISOString() }; }

test('Docker update preserves bindings, network aliases, secrets and verifies image identity', async t => {
  const directory = await temporary(t);
  const fixture = dockerFixture();
  const configuration = replacementConfiguration(fixture.old, fixture.image, job().release);
  assert.deepEqual(configuration.HostConfig, fixture.old.HostConfig);
  assert.deepEqual(configuration.NetworkingConfig.EndpointsConfig.fixture_default.Aliases, ['anyrouter']);
  assert.ok(configuration.Env.includes('APP_SECRET=fixture'));
  assert.ok(configuration.Env.includes('APP_REVISION=' + revision));
  assert.ok(!configuration.Env.includes('APP_REVISION=old'));
  const update = job();
  await installDockerUpdate(fixture.request, directory, update, 'old-container', async () => {});
  assert.equal(update.state, 'succeeded');
  assert.ok(fixture.calls.some(call => call.method === 'DELETE' && call.route === '/containers/old-container?v=false'));
});

test('Docker health failure rolls back the old container and retains the data volume', async t => {
  const directory = await temporary(t);
  const fixture = dockerFixture(); fixture.failHealth();
  const update = job();
  await installDockerUpdate(fixture.request, directory, update, 'old-container', async () => {});
  assert.equal(update.state, 'rolled-back');
  assert.equal(fixture.old.Name, '/anyrouter-main');
  assert.ok(fixture.calls.some(call => call.route === '/containers/new-container?force=true&v=false'));
  assert.ok(fixture.calls.some(call => call.route === '/containers/old-container/start'));
});

test('interrupted Docker creation recovers a replacement whose id was not persisted', async t => {
  const directory = await temporary(t);
  const fixture = dockerFixture(); fixture.old.Name = '/anyrouter-main-backup';
  const request = async (method, route, body) => route === '/containers/anyrouter-main/json'
    ? { Id: 'new-container' } : fixture.request(method, route, body);
  const update = { ...job(), oldContainerId: 'old-container', containerName: 'anyrouter-main' };
  await recoverDockerUpdate(request, directory, update, async () => {});
  assert.equal(update.state, 'rolled-back');
  assert.ok(fixture.calls.some(call => call.route === '/containers/new-container?force=true&v=false'));
});

function archiveFiles(files) {
  const blocks = [];
  for (const [name, value] of Object.entries(files)) {
    const content = Buffer.from(value);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8'); header.write('0000644\0', 100);
    header.write(content.length.toString(8).padStart(11, '0') + '\0', 124); header.write('0', 156);
    blocks.push(header, content, Buffer.alloc((512 - content.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

test('native extraction rejects traversal paths', async t => {
  const directory = await temporary(t);
  await assert.rejects(extractRelease(archiveFiles({ 'anyrouter-insights-v1.0.2/../.env': 'bad' }), directory, '1.0.2'), /路径/);
});

test('native installation swaps verified files and rolls back a failed launch', async t => {
  const directory = await temporary(t);
  const project = path.join(directory, 'project');
  const data = path.join(project, 'server', 'runtime-data');
  await mkdir(path.join(project, 'server'), { recursive: true });
  await writeFile(path.join(project, 'server/index.js'), 'old server');
  await writeFile(path.join(project, 'package.json'), '{"version":"1.0.1"}');
  await writeFile(path.join(project, '.env'), 'APP_SECRET=preserved');
  const envFile = path.join(project, 'server', 'runtime.env');
  await writeFile(envFile, 'APP_SECRET=nested-env-preserved');
  await mkdir(data); await writeFile(path.join(data, 'credentials.enc'), 'preserved encrypted credentials');
  const manifest = JSON.stringify({ version: '1.0.2', revision });
  const bytes = archiveFiles({ 'anyrouter-insights-v1.0.2/package.json': '{"version":"1.0.2"}',
    'anyrouter-insights-v1.0.2/release-manifest.json': manifest, 'anyrouter-insights-v1.0.2/server/index.js': 'new server',
    'anyrouter-insights-v1.0.2/dist/index.html': '<html></html>' });
  const digest = value => createHash('sha256').update(value).digest('hex');
  const files = { archive: bytes, manifest: Buffer.from(manifest), checksums: Buffer.from(`${digest(bytes)}  archive.tar.gz\n`) };
  const downloads = http.createServer((request, response) => response.end(files[request.url.slice(1)]));
  await new Promise(resolve => downloads.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => downloads.close(resolve)));
  const target = http.createServer((request, response) => { response.setHeader('Content-Type', 'application/json'); response.end('{"status":"ok","version":"1.0.1"}'); });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const port = target.address().port;
  await new Promise(resolve => target.close(resolve));
  t.after(() => new Promise(resolve => target.close(resolve)));
  const update = { ...job(), previousVersion: '1.0.1', previousRevision: '', release: { version: '1.0.2', revision,
    ...Object.fromEntries(Object.entries(files).map(([key, value]) => [key, { url: `http://127.0.0.1:${downloads.address().port}/${key}`, digest: digest(value), name: key === 'archive' ? 'archive.tar.gz' : key }])) } };
  let launches = 0;
  await runNativeUpdater({ projectDirectory: project, directory: data, envFile, port, host: '127.0.0.1', job: update,
    onReady: async () => {}, install: async stage => mkdir(path.join(stage, 'node_modules')),
    startServer: () => { launches += 1; if (launches === 1) throw new Error('fixture launch failure'); target.listen(port, '127.0.0.1'); return {}; } });
  assert.equal(update.state, 'rolled-back');
  assert.equal(await readFile(path.join(project, 'server/index.js'), 'utf8'), 'old server');
  assert.equal(await readFile(path.join(project, '.env'), 'utf8'), 'APP_SECRET=preserved');
  assert.equal(await readFile(envFile, 'utf8'), 'APP_SECRET=nested-env-preserved');
  assert.equal(await readFile(path.join(data, 'credentials.enc'), 'utf8'), 'preserved encrypted credentials');
  assert.equal((await readJson(path.join(data, 'update-job.json'))).state, 'rolled-back');
});

test('detached native worker drains the old process, installs dependencies and starts the verified release', async t => {
  const directory = await temporary(t);
  const project = path.join(directory, 'project');
  const data = path.join(project, 'data');
  await mkdir(path.join(project, 'server'), { recursive: true });
  await mkdir(data);
  await writeFile(path.join(project, 'package.json'), '{"type":"module","version":"1.0.1"}');
  for (const name of ['native-updater.js', 'update-files.js']) {
    await writeFile(path.join(project, 'server', name), await readFile(fileURLToPath(new URL(name, import.meta.url))));
  }
  const healthServer = `
    import http from 'node:http';
    import fs from 'node:fs';
    const version = JSON.parse(fs.readFileSync('package.json')).version;
    const server = http.createServer((request, response) => {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ status: 'ok', version, revision: process.env.APP_REVISION || '' }));
    });
    server.listen(Number(process.env.PORT), '127.0.0.1');
  `;
  const prefix = 'anyrouter-insights-v1.0.2/';
  const manifest = JSON.stringify({ version: '1.0.2', revision });
  const bytes = archiveFiles({ [prefix+'package.json']: '{"name":"fixture","type":"module","version":"1.0.2"}',
    [prefix+'package-lock.json']: '{"name":"fixture","version":"1.0.2","lockfileVersion":3,"packages":{"":{"name":"fixture","version":"1.0.2"}}}',
    [prefix+'release-manifest.json']: manifest, [prefix+'server/index.js']: healthServer, [prefix+'dist/index.html']: '<html></html>' });
  const digest = value => createHash('sha256').update(value).digest('hex');
  const files = { archive: bytes, manifest: Buffer.from(manifest), checksums: Buffer.from(`${digest(bytes)}  archive.tar.gz\n`) };
  const downloads = http.createServer((request, response) => response.end(files[request.url.slice(1)]));
  await new Promise(resolve => downloads.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => downloads.close(resolve)));
  const portProbe = http.createServer();
  await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve));
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const update = {
    ...job(), previousVersion: '1.0.1', previousRevision: '',
    release: { version: '1.0.2', revision,
      ...Object.fromEntries(Object.entries(files).map(([key, value]) => [key, {
        url: `http://127.0.0.1:${downloads.address().port}/${key}`, digest: digest(value),
        name: key === 'archive' ? 'archive.tar.gz' : key
      }])) }
  };
  const options = { projectDirectory: project, directory: data, envFile: path.join(project, '.env'),
    port, host: '127.0.0.1', job: update };
  const oldScript = `
    import { launchNativeUpdater } from './native-updater.js';
    import http from 'node:http';
    const server = http.createServer((request, response) => response.end('old'));
    server.listen(${port}, '127.0.0.1', async () => {
      await launchNativeUpdater(${JSON.stringify(options)}, async worker => {
        await new Promise(resolve => server.close(resolve));
        worker.send('drained', () => process.exit(0));
      });
    });
  `;
  await writeFile(path.join(project, 'server/index.js'), oldScript);
  const old = spawn(process.execPath, ['server/index.js'], { cwd: project, stdio: 'ignore' });
  t.after(() => { old.kill(); });
  let result;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    result = await readJson(path.join(data, 'update-job.json'));
    if (result && ['succeeded', 'failed', 'rolled-back'].includes(result.state)) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  t.after(() => {
    if (result?.newPid) {
      try { process.kill(result.newPid); } catch { /* The assertion cleanup may already have stopped it. */ }
    }
  });
  assert.equal(result?.state, 'succeeded', result?.message);
  const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  assert.equal(health.version, '1.0.2');
  assert.equal(health.revision, revision);
  assert.equal(JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8')).version, '1.0.2');
  process.kill(result.newPid);
  await new Promise(resolve => setTimeout(resolve, 250));
});
