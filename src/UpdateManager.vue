<template>
  <section class="update-room" aria-label="系统更新">
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <el-alert v-if="reconnecting" title="服务重启中，正在等待连接恢复" type="info" show-icon :closable="false" />

    <!-- HERO VERSION PIPELINE BANNER -->
    <article class="release-banner" v-loading="loading">
      <div class="release-banner-head">
        <div class="release-env-pills">
          <span class="release-pill">{{ modeLabel }}</span>
          <span class="release-pill" :class="{ 'is-ready': status?.available }">
            <i></i>{{ status ? (status.available ? '在线更新已就绪' : '仅支持版本检测') : '正在读取状态' }}
          </span>
          <span class="release-pill is-subtle">
            <el-icon><Clock /></el-icon>{{ status?.lastCheckedAt ? '上次检测 ' + formatTime(status.lastCheckedAt) : '尚未检测版本' }}
          </span>
        </div>
        <el-tag :type="status?.hasUpdate ? 'warning' : status?.latest ? 'success' : 'info'" effect="dark" round>
          {{ status?.hasUpdate ? '发现新版本' : status?.latest ? '已是最新版本' : '待检测' }}
        </el-tag>
      </div>

      <div class="release-pipeline">
        <div class="release-node">
          <span>当前运行版本</span>
          <strong>{{ status ? 'v' + status.currentVersion : '—' }}</strong>
          <small>{{ status?.currentRevision ? '提交 ' + status.currentRevision.slice(0, 7) : '当前安装版本' }}</small>
        </div>

        <div class="release-connector" :class="{ 'has-update': status?.hasUpdate }">
          <span class="connector-line"></span>
          <span class="connector-dot"><el-icon><Right /></el-icon></span>
          <span class="connector-line"></span>
        </div>

        <div class="release-node is-latest">
          <span>官方最新版本</span>
          <strong>{{ status?.latest ? 'v' + status.latest.version : '—' }}</strong>
          <small>{{ status?.latest ? '发布于 ' + formatTime(status.latest.publishedAt) : '点击检测版本以拉取最新发布' }}</small>
        </div>

        <div class="release-cta-col">
          <el-button :icon="Refresh" :loading="checking" :disabled="loading || installing || status?.busy" @click="checkVersion">检测版本</el-button>
          <el-button type="primary" :icon="Download" :loading="installing || status?.busy" :disabled="!status?.hasUpdate || !status?.available || checking" @click="installUpdate">立即更新</el-button>
        </div>
      </div>

      <div v-if="status?.availabilityMessage || status?.available" class="release-banner-note">
        <el-icon><InfoFilled /></el-icon>
        <span>{{ status.availabilityMessage || '更新过程会自动重启服务并在健康检查失败时安全回退；完成后请重新登录管理台。' }}</span>
      </div>
    </article>

    <!-- TWO-COLUMN BODY: RELEASE NOTES + RIGHT CONTROL STACK -->
    <div class="release-grid">
      <el-card class="release-notes-card" shadow="never">
        <div class="release-card-head">
          <div>
            <h2>版本更新日志</h2>
            <p>{{ status?.latest ? 'v' + status.latest.version + ' · ' + formatTime(status.latest.publishedAt) : '查看最新版本的功能更新与问题修复' }}</p>
          </div>
          <a v-if="status?.latest" class="release-ext-link" :href="status.latest.url" target="_blank" rel="noopener noreferrer">
            GitHub Release <el-icon><TopRight /></el-icon>
          </a>
        </div>
        <pre v-if="status?.latest" class="release-notes-body">{{ status.latest.notes || '该版本暂无更新说明。' }}</pre>
        <div v-else class="release-empty">
          <span class="release-empty-icon"><el-icon><Document /></el-icon></span>
          <strong>暂无版本更新日志</strong>
          <p>点击上方「检测版本」后，将在此展示最新发布的变更说明。</p>
        </div>
      </el-card>

      <aside class="release-side-stack">
        <el-card class="release-card" shadow="never">
          <div class="release-card-head">
            <div class="release-card-title">
              <span class="release-icon-box"><el-icon><Timer /></el-icon></span>
              <div>
                <h2>自动静默更新</h2>
                <p>后台按周期检测并升级</p>
              </div>
            </div>
            <el-switch v-model="settings.automatic" :disabled="loading || saving || (!status?.available && !settings.automatic)" aria-label="自动静默更新" />
          </div>

          <p class="release-muted-copy">开启后服务端将按设定间隔自动检测并安装官方新版本，关闭浏览器后仍持续生效。</p>

          <div class="release-interval-field">
            <label for="update-interval">检测间隔</label>
            <el-input
              id="update-interval"
              :model-value="settings.intervalMinutes"
              type="number"
              inputmode="numeric"
              min="5"
              max="1440"
              step="1"
              placeholder="5 至 1440"
              aria-describedby="update-interval-hint"
              :disabled="loading || saving"
              @update:model-value="settings.intervalMinutes = Number($event)"
            >
              <template #append>分钟</template>
            </el-input>
            <span id="update-interval-hint">支持 5 至 1440 分钟</span>
          </div>

          <div class="release-schedule-box" :class="{ 'is-enabled': status?.settings.automatic }">
            <el-icon><Clock /></el-icon>
            <div>
              <strong>{{ status ? (status.settings.automatic ? '自动更新已开启' : '自动更新已关闭') : '正在读取更新计划' }}</strong>
              <span>{{ status?.settings.automatic ? '下次检测 ' + formatTime(status.nextCheckAt) : '可随时手动检测并一键安装' }}</span>
            </div>
          </div>

          <div class="release-card-foot">
            <span :class="{ 'is-dirty': changed }">{{ changed ? '有未保存的更改' : '修改后保存生效' }}</span>
            <el-button type="primary" plain size="small" :loading="saving" :disabled="!changed || status?.busy" @click="saveSettings">保存设置</el-button>
          </div>
        </el-card>

        <el-card class="release-card" shadow="never">
          <div class="release-card-head">
            <div>
              <h2>最近更新任务</h2>
              <p>最近一次升级流水线状态</p>
            </div>
            <el-tag v-if="status?.job" :type="jobType" effect="light" round>{{ jobLabel }}</el-tag>
          </div>

          <template v-if="status?.job">
            <div class="release-job-top">
              <strong>v{{ status.job.version }}</strong>
              <el-tag size="small" type="info" effect="plain">{{ status.job.kind === 'automatic' ? '自动更新' : '手动更新' }}</el-tag>
            </div>
            <p class="release-job-msg" role="status">{{ status.job.message }}</p>
            <el-progress v-if="status.busy" :percentage="progress" :show-text="false" :indeterminate="true" :duration="2" />
            <dl class="release-job-dl">
              <div><dt>开始时间</dt><dd>{{ formatTime(status.job.startedAt) }}</dd></div>
              <div v-if="status.job.finishedAt"><dt>完成时间</dt><dd>{{ formatTime(status.job.finishedAt) }}</dd></div>
            </dl>
          </template>
          <div v-else class="release-empty is-compact">
            <span class="release-empty-icon"><el-icon><Clock /></el-icon></span>
            <strong>暂无更新记录</strong>
            <p>执行更新后将在此追踪进度与结果。</p>
          </div>
        </el-card>
      </aside>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { Clock, Document, Download, InfoFilled, Refresh, Right, Timer, TopRight } from '@element-plus/icons-vue';
import ElMessage from 'element-plus/es/components/message/index';

const props = defineProps({ api: { type: Function, required: true } });
const status = ref(null);
const settings = reactive({ automatic: false, intervalMinutes: 15 });
const loading = ref(true);
const checking = ref(false);
const installing = ref(false);
const saving = ref(false);
const reconnecting = ref(false);
const error = ref('');
let timer;
let disposed = false;
let polling = false;
let requestNumber = 0;

const changed = computed(() => status.value && (settings.automatic !== status.value.settings.automatic || settings.intervalMinutes !== status.value.settings.intervalMinutes));
const modeLabel = computed(() => ({ docker: 'Docker 部署', native: 'Node 生产服务', development: '开发模式' })[status.value?.mode] || '正在读取');
const jobLabel = computed(() => ({ queued: '已排队', downloading: '下载中', installing: '安装中', restarting: '重启中', verifying: '验证中', 'rolling-back': '回退中', succeeded: '更新成功', 'rolled-back': '已回退', failed: '更新失败' })[status.value?.job?.state] || '');
const jobType = computed(() => status.value?.job?.state === 'succeeded' ? 'success' : ['failed', 'rolled-back'].includes(status.value?.job?.state) ? 'danger' : 'info');
const progress = computed(() => ({ queued: 10, downloading: 30, installing: 55, restarting: 75, verifying: 90, 'rolling-back': 60 })[status.value?.job?.state] || 0);

function formatTime(value) {
  return value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '尚未检测';
}
function applyStatus(value, resetSettings = false) {
  if (disposed) return;
  const keepDraft = changed.value && !resetSettings;
  status.value = value;
  if (!keepDraft) Object.assign(settings, value.settings);
  error.value = value.error || '';
  reconnecting.value = false;
}
async function pollStatus() {
  if (polling || checking.value || saving.value || installing.value || disposed) return;
  polling = true;
  const request = ++requestNumber;
  try {
    const value = await props.api('/api/updates');
    if (request === requestNumber) applyStatus(value);
  } catch (failure) {
    if (disposed || request !== requestNumber) return;
    if (status.value?.busy) reconnecting.value = true;
    else error.value = failure.message;
  } finally { polling = false; loading.value = false; }
}
async function checkVersion() {
  if (checking.value || status.value?.busy) return;
  checking.value = true;
  error.value = '';
  requestNumber += 1;
  try {
    const value = await props.api('/api/updates/check', { method: 'POST' });
    applyStatus(value);
    ElMessage.success(value.hasUpdate ? '发现新版本 v' + value.latest.version : '当前已是最新版本');
  } catch (failure) { error.value = failure.message; }
  finally { checking.value = false; }
}
async function installUpdate() {
  if (installing.value || status.value?.busy) return;
  installing.value = true;
  error.value = '';
  requestNumber += 1;
  try {
    const value = await props.api('/api/updates/install', { method: 'POST' });
    applyStatus(value);
    ElMessage.success(value.busy ? '更新任务已启动' : '当前已是最新版本');
  } catch (failure) { error.value = failure.message; }
  finally { installing.value = false; }
}
async function saveSettings() {
  saving.value = true;
  error.value = '';
  requestNumber += 1;
  try {
    applyStatus(await props.api('/api/updates/settings', { method: 'PUT', body: JSON.stringify(settings) }), true);
    ElMessage.success('更新设置已保存');
  } catch (failure) { error.value = failure.message; }
  finally { saving.value = false; }
}
onMounted(() => { void pollStatus(); timer = setInterval(pollStatus, 3000); });
onUnmounted(() => { disposed = true; requestNumber += 1; clearInterval(timer); });
</script>

<style scoped>
.update-room { display: grid; gap: 20px; }

.release-banner {
  padding: 26px 28px;
  border-radius: 20px;
  color: #eef1f8;
  background:
    radial-gradient(ellipse 55% 80% at 88% 12%, rgba(47, 84, 235, 0.36), transparent 65%),
    var(--obsidian);
  box-shadow: 0 14px 36px rgba(18, 21, 31, 0.14);
}
.release-banner-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 14px; }
.release-env-pills { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.release-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: #d6ddef;
  font-size: 11px;
  font-weight: 500;
}
.release-pill i { width: 6px; height: 6px; border-radius: 50%; background: #8c96b2; }
.release-pill.is-ready { border-color: rgba(52, 211, 153, 0.3); color: #6ee7b7; background: rgba(52, 211, 153, 0.1); }
.release-pill.is-ready i { background: #34d399; }
.release-pill.is-subtle { color: #96a1bd; background: transparent; }

.release-pipeline {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 90px minmax(0, 1fr) auto;
  align-items: center;
  gap: 18px;
  margin-top: 24px;
  padding: 20px 22px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 16px;
  background: rgba(255, 255, 255, 0.04);
}
.release-node span { display: block; color: #8c97b5; font-size: 11px; }
.release-node strong { display: block; margin: 6px 0 4px; font-size: clamp(24px, 2.5vw, 32px); font-weight: 700; letter-spacing: -.9px; color: #ffffff; font-variant-numeric: tabular-nums; }
.release-node small { display: block; color: #8c97b5; font-size: 11px; }
.release-node.is-latest strong { color: #8ea9ff; }

.release-connector { display: flex; align-items: center; gap: 6px; }
.connector-line { flex: 1; height: 1px; background: rgba(255, 255, 255, 0.16); }
.connector-dot { display: grid; width: 30px; height: 30px; place-items: center; border-radius: 50%; border: 1px solid rgba(255, 255, 255, 0.16); color: #a8b5d6; background: rgba(255, 255, 255, 0.05); }
.release-connector.has-update .connector-line { background: rgba(110, 231, 183, 0.45); }
.release-connector.has-update .connector-dot { border-color: rgba(52, 211, 153, 0.5); color: #34d399; background: rgba(52, 211, 153, 0.12); }

.release-cta-col { display: flex; align-items: center; gap: 10px; }
.release-banner-note { display: flex; align-items: flex-start; gap: 8px; margin-top: 16px; color: #9aa5c2; font-size: 12px; line-height: 1.65; }
.release-banner-note .el-icon { flex-shrink: 0; margin-top: 3px; color: #7e96e8; }

.release-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(320px, 1fr);
  gap: 20px;
  align-items: start;
}
.release-side-stack { display: grid; gap: 18px; }
.release-notes-card, .release-card { border: 1px solid var(--line) !important; border-radius: 18px !important; background: var(--surface); }
.release-notes-card { align-self: stretch; }
.release-notes-card :deep(.el-card__body), .release-card :deep(.el-card__body) { padding: 22px 24px; }
.release-notes-card :deep(.el-card__body) { display: flex; flex-direction: column; min-height: 100%; }
.release-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.release-card-title { display: flex; align-items: center; gap: 11px; }
.release-icon-box { display: grid; width: 36px; height: 36px; place-items: center; border-radius: 10px; color: var(--accent); background: var(--accent-soft); font-size: 18px; }
.release-card-head h2 { margin: 0; font-size: 15px; font-weight: 700; color: var(--ink); }
.release-card-head p { margin: 4px 0 0; color: var(--muted); font-size: 12px; }
.release-ext-link { display: inline-flex; align-items: center; gap: 4px; padding: 5px 10px; border: 1px solid var(--accent-border); border-radius: 8px; background: var(--accent-soft); color: var(--accent); font-size: 12px; font-weight: 600; text-decoration: none; white-space: nowrap; }
.release-ext-link:hover { background: #e1e8ff; }

.release-notes-body {
  flex: 1;
  max-height: 520px;
  overflow-y: auto;
  margin: 18px 0 0;
  padding: 18px;
  border: 1px solid #efede7;
  border-radius: 13px;
  background: var(--surface-soft);
  color: var(--ink-soft);
  font-family: ui-monospace, SFMono-Regular, 'DM Sans Variable', monospace;
  font-size: 12.5px;
  line-height: 1.85;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.release-muted-copy { margin: 16px 0; color: var(--muted); font-size: 12px; line-height: 1.75; }
.release-interval-field { display: grid; gap: 7px; font-size: 12px; }
.release-interval-field label { color: var(--ink-soft); font-weight: 600; }
.release-interval-field > span { color: var(--subtle); font-size: 11px; }
.release-interval-field :deep(.el-input-group__append) { color: var(--muted); background: var(--surface-soft); }

.release-schedule-box {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-top: 16px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface-soft);
  color: var(--muted);
}
.release-schedule-box .el-icon { flex-shrink: 0; margin-top: 2px; font-size: 16px; }
.release-schedule-box strong { display: block; color: var(--ink-soft); font-size: 12px; font-weight: 600; }
.release-schedule-box span { display: block; margin-top: 2px; font-size: 11px; }
.release-schedule-box.is-enabled { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent); }
.release-schedule-box.is-enabled strong { color: var(--accent); }

.release-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 16px; padding-top: 14px; border-top: 1px solid #f0eee9; font-size: 11px; color: var(--subtle); }
.release-card-foot .is-dirty { color: var(--amber); font-weight: 600; }

.release-job-top { display: flex; align-items: center; gap: 10px; margin-top: 18px; }
.release-job-top strong { font-size: 22px; font-weight: 700; letter-spacing: -.5px; }
.release-job-msg { margin: 10px 0 14px; color: var(--ink-soft); font-size: 12px; line-height: 1.7; }
.release-job-dl { display: grid; gap: 8px; margin: 16px 0 0; padding-top: 14px; border-top: 1px solid #f0eee9; font-size: 11px; }
.release-job-dl > div { display: flex; justify-content: space-between; gap: 12px; }
.release-job-dl dt { color: var(--muted); }
.release-job-dl dd { margin: 0; color: var(--ink-soft); font-variant-numeric: tabular-nums; }

.release-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 220px; text-align: center; }
.release-empty.is-compact { min-height: 140px; }
.release-empty-icon { display: grid; width: 42px; height: 42px; margin-bottom: 12px; place-items: center; border-radius: 12px; color: var(--subtle); background: var(--surface-soft); border: 1px solid var(--line); font-size: 20px; }
.release-empty strong { color: var(--ink-soft); font-size: 13px; font-weight: 600; }
.release-empty p { margin: 6px 0 0; color: var(--muted); font-size: 12px; line-height: 1.65; }

@media (max-width: 1080px) {
  .release-pipeline { grid-template-columns: 1fr; }
  .release-connector { display: none; }
  .release-grid { grid-template-columns: 1fr; }
}
@media (max-width: 640px) {
  .release-banner { padding: 20px 18px; }
  .release-cta-col { width: 100%; }
  .release-cta-col .el-button { flex: 1; }
}
</style>
