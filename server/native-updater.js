import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { readJson, updateJob } from './update-files.js';

const packagePaths = ['dist', 'server', 'src', 'scripts', 'deploy', '.github', 'package.json', 'package-lock.json',
  'index.html', 'vite.config.js', 'Dockerfile', 'docker-compose.yml', '.dockerignore', '.gitignore', '.gitattributes', '.env.example', 'README.md', 'CHANGELOG.md', 'release-manifest.json'];
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export async function downloadVerified(asset) {
  const response = await fetch(asset.url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`下载发布文件失败，HTTP ${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 80 * 1024 * 1024) throw new Error('发布文件超过大小限制');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (createHash('sha256').update(bytes).digest('hex') !== asset.digest) throw new Error('发布文件 SHA256 校验失败');
  return bytes;
}

export async function extractRelease(bytes, directory, version) {
  const tar = gunzipSync(bytes, { maxOutputLength: 512 * 1024 * 1024 });
  const prefix = `anyrouter-insights-v${version}/`;
  let longName;
  let extendedPath;
  for (let offset = 0; offset + 512 <= tar.length;) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) break;
    const string = (start, size) => header.subarray(start, start + size).toString('utf8').replace(/\0.*$/s, '');
    const size = Number.parseInt(string(124, 12).trim() || '0', 8);
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > tar.length) throw new Error('发布压缩包损坏');
    const type = string(156, 1);
    const content = tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = content.toString('utf8').replace(/\0.*$/s, ''); continue; }
    if (type === 'x' || type === 'g') {
      for (const line of content.toString('utf8').split('\n')) {
        const match = line.match(/^\d+ path=(.+)$/);
        if (match) extendedPath = match[1];
        if (/^\d+ linkpath=/.test(line)) throw new Error('发布包包含链接');
      }
      continue;
    }
    const name = extendedPath || longName || [string(345, 155), string(0, 100)].filter(Boolean).join('/');
    extendedPath = null;
    longName = null;
    if (name === prefix || name === prefix.slice(0, -1)) continue;
    if (!name.startsWith(prefix) || name.includes('\\') || name.includes('\0')) throw new Error('发布包路径无效');
    const relative = name.slice(prefix.length).replace(/\/$/, '');
    if (relative.split('/').some(part => !part || part === '.' || part === '..') || !packagePaths.includes(relative.split('/')[0])) {
      throw new Error('发布包包含不受支持的路径');
    }
    const destination = path.join(directory, relative);
    if (type === '5') await mkdir(destination, { recursive: true });
    else if (type === '' || type === '0') {
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, content, { mode: 0o644 });
    } else throw new Error('发布包包含不受支持的文件类型');
  }
}

function installDependencies(directory) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: directory, shell: process.platform === 'win32', windowsHide: true, stdio: 'ignore'
    });
    const timeout = setTimeout(() => { child.kill(); reject(new Error('依赖安装超时')); }, 600000);
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('exit', code => { clearTimeout(timeout); code === 0 ? resolve() : reject(new Error(`依赖安装失败，退出码 ${code}`)); });
  });
}

async function waitForHealth(url, version, revision) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      const health = await response.json();
      if (response.ok && health.status === 'ok' && health.version === version && (!revision || health.revision === revision)) return;
    } catch { /* Retry while the new process starts. */ }
    await delay(1000);
  }
  throw new Error('新版服务健康检查超时');
}

export async function runNativeUpdater({ projectDirectory, directory, envFile, port, host, job, onReady,
  install = installDependencies, startServer }) {
  const work = await mkdtemp(path.join(os.tmpdir(), 'anyrouter-native-update-'));
  const stage = path.join(work, 'stage');
  const backup = path.join(work, 'backup');
  const changed = [];
  const protectedPaths = [directory, envFile].filter((value, index, values) => value &&
    !values.some((parent, parentIndex) => parentIndex !== index && value.startsWith(parent + path.sep)));
  let child;
  job.workerPid = process.pid;
  const launch = startServer || (() => {
    const processHandle = spawn(process.execPath, [path.join(projectDirectory, 'server/index.js')], {
      cwd: projectDirectory, detached: true, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, NODE_ENV: 'production', DATA_DIR: directory, ENV_FILE: envFile,
        HOST: host, PORT: String(port), APP_REVISION: job.state === 'rolling-back' ? job.previousRevision : job.release.revision }
    });
    processHandle.unref();
    return processHandle;
  });
  const healthHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const healthUrl = `http://${healthHost.includes(':') ? '[' + healthHost + ']' : healthHost}:${port}/api/health`;
  try {
    await updateJob(directory, job, { state: 'downloading', message: '正在下载并校验发布包' });
    const [bytes, manifestBytes, checksumBytes] = await Promise.all([
      downloadVerified(job.release.archive), downloadVerified(job.release.manifest), downloadVerified(job.release.checksums)
    ]);
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    if (manifest.version !== job.release.version || manifest.revision !== job.release.revision ||
      !checksumBytes.toString('utf8').split('\n').includes(`${job.release.archive.digest}  ${job.release.archive.name}`)) {
      throw new Error('项目包版本或校验清单不一致');
    }
    await mkdir(stage, { recursive: true });
    await extractRelease(bytes, stage, job.release.version);
    const packaged = await readJson(path.join(stage, 'release-manifest.json'));
    const packageInfo = await readJson(path.join(stage, 'package.json'));
    if (packaged?.revision !== manifest.revision || packageInfo?.version !== manifest.version) throw new Error('项目包内版本信息不一致');
    await readFile(path.join(stage, 'server/index.js'));
    await readFile(path.join(stage, 'dist/index.html'));
    await updateJob(directory, job, { state: 'installing', message: '正在安装新版生产依赖' });
    await install(stage);
    await updateJob(directory, job, { state: 'restarting', message: '正在等待服务任务完成并重启' });
    await onReady();
    await mkdir(backup, { recursive: true });
    for (const name of [...packagePaths, 'node_modules']) {
      const source = path.join(stage, name);
      const target = path.join(projectDirectory, name);
      const saved = path.join(backup, name);
      let existed = true;
      try { await rename(target, saved); }
      catch (error) { if (error.code === 'ENOENT') existed = false; else throw error; }
      const item = { target, saved, existed, protected: [] };
      changed.push(item);
      try { await rename(source, target); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      for (const protectedPath of protectedPaths.filter(value => value.startsWith(target + path.sep))) {
        const original = path.join(saved, path.relative(target, protectedPath));
        await mkdir(path.dirname(protectedPath), { recursive: true });
        try { await rename(original, protectedPath); item.protected.push({ original, protectedPath }); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
    child = launch();
    await updateJob(directory, job, { state: 'verifying', newPid: child.pid, message: '正在验证新版服务' });
    await waitForHealth(healthUrl, job.release.version, job.release.revision);
    await updateJob(directory, job, { state: 'succeeded', message: `已更新至 v${job.release.version}，健康检查通过`, finishedAt: new Date().toISOString() });
    await rm(work, { recursive: true, force: true }).catch(() => {});
  } catch (error) {
    if (changed.length) {
      try {
        await updateJob(directory, job, { state: 'rolling-back', message: '正在恢复更新前的服务' });
        if (child?.pid) {
          try { process.kill(child.pid, 'SIGTERM'); } catch { /* The new process may have already exited. */ }
          for (let attempt = 0; attempt < 120; attempt += 1) {
            try { process.kill(child.pid, 0); await delay(1000); } catch { break; }
          }
        }
        for (const item of changed.reverse()) {
          for (const protectedPath of item.protected) {
            await mkdir(path.dirname(protectedPath.original), { recursive: true });
            await rename(protectedPath.protectedPath, protectedPath.original);
          }
          await rm(item.target, { recursive: true, force: true });
          if (item.existed) await rename(item.saved, item.target);
        }
        child = launch();
        await waitForHealth(healthUrl, job.previousVersion, job.previousRevision);
        await updateJob(directory, job, { state: 'rolled-back', message: '已恢复原版本。' + error.message, finishedAt: new Date().toISOString() });
        return;
      } catch (rollbackError) { error.message += '；回退失败 ' + rollbackError.message; }
    }
    await updateJob(directory, job, { state: 'failed', message: error.message, finishedAt: new Date().toISOString() });
  }
}

export async function launchNativeUpdater(options, onReady) {
  const work = path.join(options.directory, 'update-work', options.job.id);
  await mkdir(work, { recursive: true });
  // The worker remains available while the server directory is replaced.
  for (const name of ['native-updater.js', 'update-files.js']) await cp(path.join(options.projectDirectory, 'server', name), path.join(work, name));
  await writeFile(path.join(work, 'package.json'), '{"type":"module"}\n');
  const child = spawn(process.execPath, [path.join(work, 'native-updater.js'), JSON.stringify(options)], {
    detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc']
  });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  child.on('message', message => {
    if (message === 'ready') void onReady(child);
  });
  child.unref();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const options = JSON.parse(process.argv[2]);
  const onReady = () => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('等待原服务停止超时')), 130000);
    process.once('message', message => {
      clearTimeout(timeout);
      if (message === 'drained') { process.disconnect(); setTimeout(resolve, 500); }
      else reject(new Error('原服务停止失败'));
    });
    if (process.connected) process.send('ready');
    else { clearTimeout(timeout); reject(new Error('原服务已断开，请重新启动后重试')); }
  });
  runNativeUpdater({ ...options, onReady }).catch(error => { console.error(error.message); process.exitCode = 1; })
    .finally(() => { if (process.connected) process.disconnect(); });
}
