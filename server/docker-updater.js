import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson, updateJob, updateBusyStates } from './update-files.js';
import { updateRepository } from './update.js';

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export function createDockerClient(socketPath = '/var/run/docker.sock') {
  return async function request(method, route, body, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const encoded = body === undefined ? null : JSON.stringify(body);
      const request = http.request({ socketPath, path: route, method,
        headers: encoded ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(encoded) } : {} }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (response.statusCode >= 400) return reject(new Error(`Docker HTTP ${response.statusCode} ${text.slice(0, 500)}`));
          if (!text) return resolve(null);
          try {
            const events = text.trim().split('\n').map(line => JSON.parse(line));
            const failure = events.find(event => event.error);
            if (failure) reject(new Error(failure.error));
            else resolve(events.length === 1 ? events[0] : events);
          } catch { reject(new Error('Docker 返回的数据格式无效')); }
        });
      });
      request.setTimeout(timeout, () => request.destroy(new Error('Docker 操作超时')));
      request.on('error', reject);
      if (encoded) request.write(encoded);
      request.end();
    });
  };
}

export function replacementConfiguration(container, image, release, previousImage = { Config: {} }) {
  const endpoints = Object.fromEntries(Object.entries(container.NetworkSettings.Networks).map(([name, network]) => [name, {
    Aliases: (network.Aliases || []).filter(alias => alias !== container.Id.slice(0, 12)),
    ...(network.IPAMConfig ? { IPAMConfig: network.IPAMConfig } : {})
  }]));
  const configuration = {
    ...container.Config, Image: release.image,
    Labels: { ...container.Config.Labels, ...image.Config.Labels, 'com.docker.compose.image': image.Id },
    HostConfig: container.HostConfig, NetworkingConfig: { EndpointsConfig: endpoints }
  };
  const previousEnvironment = new Set(previousImage.Config.Env || []);
  const overrides = (container.Config.Env || []).filter(value => !previousEnvironment.has(value));
  const environment = new Map((image.Config.Env || []).map(value => [value.split('=')[0], value]));
  for (const value of overrides) environment.set(value.split('=')[0], value);
  environment.set('APP_REVISION', `APP_REVISION=${release.revision}`);
  configuration.Env = [...environment.values()];
  for (const field of ['Cmd', 'Entrypoint', 'Healthcheck', 'User', 'WorkingDir', 'StopSignal']) {
    if (JSON.stringify(container.Config[field]) === JSON.stringify(previousImage.Config[field])) {
      configuration[field] = image.Config[field];
    }
  }
  return configuration;
}

async function waitHealthy(request, id, wait = delay) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const container = await request('GET', `/containers/${id}/json`);
    if (container.State.Running && container.State.Health?.Status === 'healthy') return;
    if (!container.State.Running || container.State.Health?.Status === 'unhealthy') throw new Error('容器健康检查失败');
    await wait(2000);
  }
  throw new Error('等待容器健康检查超时');
}

export async function recoverDockerUpdate(request, directory, job, wait = delay) {
  await updateJob(directory, job, { state: 'rolling-back', message: '正在恢复更新前的容器' });
  if (job.newContainerId) {
    const current = await request('GET', `/containers/${job.newContainerId}/json`).catch(() => null);
    if (current) await request('DELETE', `/containers/${job.newContainerId}?force=true&v=false`);
  } else if (job.containerName && job.oldContainerId) {
    const candidate = await request('GET', `/containers/${encodeURIComponent(job.containerName)}/json`).catch(() => null);
    if (candidate && candidate.Id !== job.oldContainerId) await request('DELETE', `/containers/${candidate.Id}?force=true&v=false`);
  }
  if (job.oldContainerId) {
    const old = await request('GET', `/containers/${job.oldContainerId}/json`);
    if (old.Name !== '/' + job.containerName) {
      await request('POST', `/containers/${job.oldContainerId}/rename?name=${encodeURIComponent(job.containerName)}`);
    }
    await request('POST', `/containers/${job.oldContainerId}/start`);
    await waitHealthy(request, job.oldContainerId, wait);
  }
  await updateJob(directory, job, { state: 'rolled-back', finishedAt: new Date().toISOString(),
    message: '更新未完成，已恢复原容器。' + (job.failure || '') });
}

export async function installDockerUpdate(request, directory, job, target, wait = delay) {
  if (job.release.image !== `ghcr.io/${updateRepository}:v${job.release.version}` ||
    !/^\d+\.\d+\.\d+$/.test(job.release.version) || !/^[a-f0-9]{40}$/.test(job.release.revision)) throw new Error('更新镜像信息无效');
  try {
    await updateJob(directory, job, { state: 'downloading', message: '正在下载版本镜像' });
    await request('POST', `/images/create?fromImage=${encodeURIComponent(job.release.image)}`, undefined, 600000);
    const image = await request('GET', `/images/${encodeURIComponent(job.release.image)}/json`);
    if (image.Config.Labels?.['org.opencontainers.image.version'] !== job.release.version ||
      image.Config.Labels?.['org.opencontainers.image.revision'] !== job.release.revision) throw new Error('镜像版本与发布提交不一致');
    const old = await request('GET', `/containers/${target}/json`);
    const previousImage = await request('GET', `/images/${encodeURIComponent(old.Image || old.Config.Image)}/json`);
    const name = old.Name.replace(/^\//, '');
    const configuration = replacementConfiguration(old, image, job.release, previousImage);
    await updateJob(directory, job, { state: 'restarting', oldContainerId: old.Id, containerName: name,
      message: '正在等待服务任务完成并重建容器' });
    await request('POST', `/containers/${old.Id}/stop?t=120`, undefined, 150000);
    await request('POST', `/containers/${old.Id}/rename?name=${encodeURIComponent(name + '-backup-' + job.id.slice(0, 8))}`);
    const created = await request('POST', `/containers/create?name=${encodeURIComponent(name)}`, configuration);
    await updateJob(directory, job, { newContainerId: created.Id });
    await request('POST', `/containers/${created.Id}/start`);
    await updateJob(directory, job, { state: 'verifying', message: '正在检查新版服务健康状态' });
    await waitHealthy(request, created.Id, wait);
    await request('DELETE', `/containers/${old.Id}?v=false`);
    await updateJob(directory, job, { state: 'succeeded', message: `已更新至 v${job.release.version}，健康检查通过`,
      finishedAt: new Date().toISOString() });
  } catch (error) {
    job.failure = error.message;
    if (job.oldContainerId) {
      try { await recoverDockerUpdate(request, directory, job, wait); return; }
      catch (rollbackError) { job.failure += '；回退失败 ' + rollbackError.message; }
    }
    await updateJob(directory, job, { state: 'failed', message: job.failure, finishedAt: new Date().toISOString() });
  }
}

export async function runDockerUpdater() {
  const directory = path.resolve(process.env.DATA_DIR || '/app/data');
  const engine = createDockerClient(process.env.DOCKER_SOCKET || '/var/run/docker.sock');
  const version = await engine('GET', '/version');
  const request = (method, route, body, timeout) => engine(method, `/v${version.ApiVersion}${route}`, body, timeout);
  let project;
  if (!process.env.UPDATE_TARGET_CONTAINER) {
    const self = await request('GET', `/containers/${process.env.HOSTNAME}/json`);
    project = self.Config.Labels?.['com.docker.compose.project'];
    if (!project) throw new Error('更新容器需要由 Docker Compose 启动');
  }
  const heartbeat = () => writeJson(path.join(directory, 'update-agent.json'), { ready: true, updatedAt: new Date().toISOString() });
  await heartbeat();
  const timer = setInterval(() => void heartbeat().catch(() => {}), 5000);
  let first = true;
  try {
    for (;;) {
      const job = await readJson(path.join(directory, 'update-job.json'));
      if (job && (job.state === 'queued' || (first && updateBusyStates.includes(job.state)))) {
        if (job.oldContainerId) {
          const current = job.newContainerId ? await request('GET', `/containers/${job.newContainerId}/json`).catch(() => null) : null;
          if (current?.State.Running && current.State.Health?.Status === 'healthy') {
            await request('DELETE', `/containers/${job.oldContainerId}?v=false`).catch(() => {});
            await updateJob(directory, job, { state: 'succeeded', finishedAt: new Date().toISOString(), message: '新版服务健康检查通过，已完成中断的更新' });
          } else await recoverDockerUpdate(request, directory, job);
        } else {
          let target = process.env.UPDATE_TARGET_CONTAINER;
          if (!target) {
            const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${project}`, 'com.docker.compose.service=anyrouter'] }));
            const containers = await request('GET', `/containers/json?all=true&filters=${filters}`);
            target = containers.find(container => !container.Names.some(name => name.includes('-backup-')))?.Id;
          }
          if (!target) throw new Error('未找到 AnyRouter 服务容器');
          await installDockerUpdate(request, directory, job, target);
        }
      }
      first = false;
      await delay(2000);
    }
  } finally { clearInterval(timer); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runDockerUpdater().catch(error => { console.error(error.message); process.exit(1); });
}
