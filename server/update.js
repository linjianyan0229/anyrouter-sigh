import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readJson, writeJson, updateBusyStates } from './update-files.js';

export const updateRepository = 'linjianyan0229/anyrouter-sigh';
const defaultSettings = { automatic: false, intervalMinutes: 15 };

export function compareVersions(left, right) {
  const pattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  if (!pattern.test(left) || !pattern.test(right)) throw new Error('版本格式无效');
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export function validateUpdateSettings(input) {
  if (typeof input?.automatic !== 'boolean' || !Number.isInteger(input.intervalMinutes) ||
    input.intervalMinutes < 5 || input.intervalMinutes > 1440) throw new Error('更新设置需要开关及 5 至 1440 分钟的检测间隔');
  return { automatic: input.automatic, intervalMinutes: input.intervalMinutes };
}

export function releaseMetadata(release) {
  const version = String(release?.tag_name || '').replace(/^v/, '');
  compareVersions(version, version);
  const prefix = `https://github.com/${updateRepository}/releases/download/v${version}/`;
  const asset = name => {
    const item = release.assets?.find(item => item.name === name);
    if (!item || item.browser_download_url !== prefix + name || !/^sha256:[a-f0-9]{64}$/.test(item.digest || '')) {
      throw new Error('发布包或 SHA256 校验信息不完整');
    }
    return { name, url: item.browser_download_url, digest: item.digest.slice(7) };
  };
  if (release.draft || release.prerelease || release.tag_name !== `v${version}` ||
    !/^[a-f0-9]{40}$/.test(release.target_commitish || '')) throw new Error('发布版本信息无效');
  return {
    version, tag: release.tag_name, revision: release.target_commitish,
    image: `ghcr.io/${updateRepository}:v${version}`,
    url: `https://github.com/${updateRepository}/releases/tag/v${version}`,
    publishedAt: release.published_at || null, notes: String(release.body || '').slice(0, 30000),
    archive: asset(`anyrouter-insights-v${version}.tar.gz`),
    manifest: asset('release-manifest.json'), checksums: asset('SHA256SUMS')
  };
}

export async function fetchLatestRelease() {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'AnyRouter-Insights-Updater', 'X-GitHub-Api-Version': '2022-11-28' };
  if (process.env.UPDATE_GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.UPDATE_GITHUB_TOKEN}`;
  const response = await fetch(`https://api.github.com/repos/${updateRepository}/releases/latest`, {
    headers, signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) {
    const error = new Error(response.status === 403 || response.status === 429
      ? 'GitHub 检测请求受限，请稍后重试或设置 UPDATE_GITHUB_TOKEN'
      : `版本检测失败，GitHub HTTP ${response.status}`);
    error.status = 502;
    throw error;
  }
  return response.json();
}

export async function createUpdateService({ directory, currentVersion, currentRevision = '', mode,
  launchNative, fetchRelease = fetchLatestRelease, clock = Date.now }) {
  const stateFile = path.join(directory, 'update-state.json');
  const jobFile = path.join(directory, 'update-job.json');
  const saved = await readJson(stateFile, {});
  let state = { settings: validateUpdateSettings({ ...defaultSettings, ...saved.settings }),
    latest: saved.latest || null, lastCheckedAt: saved.lastCheckedAt || null, error: saved.error || '' };
  let checkPromise;
  let startPromise;
  let stateWrites = Promise.resolve();

  function saveState(changes) {
    const operation = stateWrites.then(async () => {
      const next = { ...state, ...changes };
      await writeJson(stateFile, next);
      state = next;
    });
    stateWrites = operation.catch(() => {});
    return operation;
  }

  async function status() {
    let job = await readJson(jobFile);
    if (mode === 'native' && job?.workerPid && updateBusyStates.includes(job.state)) {
      try { process.kill(job.workerPid, 0); }
      catch (error) {
        if (error.code === 'ESRCH') {
          job = { ...job, state: 'failed', message: '更新进程已停止，请重新检测后重试', finishedAt: new Date(clock()).toISOString() };
          await writeJson(jobFile, job);
        }
      }
    }
    const heartbeat = mode === 'docker' ? await readJson(path.join(directory, 'update-agent.json')) : null;
    const hostManaged = heartbeat?.provider === 'sulmate-host';
    const heartbeatAge = clock() - Date.parse(heartbeat?.updatedAt);
    const available = mode === 'native' || (mode === 'docker' && heartbeat?.ready === true &&
      heartbeatAge >= 0 && heartbeatAge < 30000);
    const lastCheck = Date.parse(state.lastCheckedAt);
    return {
      currentVersion, currentRevision, mode, available,
      availabilityMessage: mode === 'development' ? '使用生产版 Node 服务启动后可在此安装更新。'
        : hostManaged ? (available ? '宿主机将核对 GitHub 正式版并更新服务。验收失败时会回退，重启后请重新登录。'
          : '宿主机更新程序暂时离线或正在等待项目锁，请稍后重试。')
        : mode === 'docker' && !available ? '请检查宿主机更新程序或 Docker updater 容器是否已启动。' : '',
      settings: state.settings, latest: state.latest, lastCheckedAt: state.lastCheckedAt, error: state.error,
      hasUpdate: Boolean(state.latest && compareVersions(state.latest.version, currentVersion) > 0),
      checking: Boolean(checkPromise), busy: Boolean(job && updateBusyStates.includes(job.state)),
      nextCheckAt: state.settings.automatic ? new Date((Number.isFinite(lastCheck) ? lastCheck : clock()) + state.settings.intervalMinutes * 60000).toISOString() : null,
      job: job ? { id: job.id, state: job.state, version: job.release.version, kind: job.kind,
        message: job.message || '', startedAt: job.startedAt, updatedAt: job.updatedAt, finishedAt: job.finishedAt || null } : null
    };
  }

  async function check() {
    if (checkPromise) { await checkPromise; return status(); }
    checkPromise = (async () => {
      try {
        const latest = releaseMetadata(await fetchRelease());
        await saveState({ latest, lastCheckedAt: new Date(clock()).toISOString(), error: '' });
      } catch (error) {
        await saveState({ lastCheckedAt: new Date(clock()).toISOString(), error: error.message });
        throw error;
      }
    })();
    try { await checkPromise; } finally { checkPromise = null; }
    return status();
  }

  async function saveSettings(input) {
    const settings = validateUpdateSettings(input);
    if (settings.automatic && !(await status()).available) throw new Error((await status()).availabilityMessage);
    await saveState({ settings });
    return status();
  }

  async function start(kind = 'manual', checked = false) {
    if (startPromise) return startPromise;
    startPromise = (async () => {
      let snapshot = await status();
      if (snapshot.busy) return snapshot;
      if (!snapshot.available) throw new Error(snapshot.availabilityMessage);
      if (!checked) await check();
      snapshot = await status();
      if (!snapshot.hasUpdate) return snapshot;
      const now = new Date(clock()).toISOString();
      const job = { id: randomUUID(), state: 'queued', kind, release: state.latest,
        previousVersion: currentVersion, previousRevision: currentRevision,
        startedAt: now, updatedAt: now, message: '更新任务已排队' };
      await writeJson(jobFile, job);
      if (mode === 'native') {
        try { await launchNative(job); }
        catch (error) {
          await writeJson(jobFile, { ...job, state: 'failed', message: error.message, finishedAt: now });
          throw error;
        }
      }
      return status();
    })();
    try { return await startPromise; } finally { startPromise = null; }
  }

  async function tick() {
    if (!state.settings.automatic || startPromise || checkPromise) return;
    const snapshot = await status();
    if (snapshot.busy || !snapshot.available ||
      clock() - Date.parse(state.lastCheckedAt || '1970-01-01') < state.settings.intervalMinutes * 60000) return;
    await check();
    if (state.settings.automatic) await start('automatic', true);
  }

  return { status, check, saveSettings, start, tick, waitForIdle: () => Promise.allSettled([checkPromise, startPromise, stateWrites]) };
}
