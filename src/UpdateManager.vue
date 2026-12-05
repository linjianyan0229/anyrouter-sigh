<template>
  <section class="update-page" aria-label="系统更新">
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <el-alert v-if="reconnecting" title="服务重启中，正在等待连接恢复" type="info" show-icon :closable="false" />
    <div class="update-overview">
      <el-card class="update-version-card" shadow="never" v-loading="loading">
        <div class="update-version-heading">
          <div class="update-card-title">
            <div class="update-symbol"><el-icon><Upload /></el-icon></div>
            <div><h2>版本管理</h2><p>查看当前版本，获取最新发布。</p></div>
          </div>
          <el-tag :type="status?.hasUpdate ? 'warning' : status?.latest ? 'success' : 'info'" effect="light">{{ status?.hasUpdate ? '发现新版本' : status?.latest ? '已是最新版本' : '待检测' }}</el-tag>
        </div>
        <div class="update-versions">
          <div class="update-version-item"><span>当前版本</span><strong>{{ status ? 'v' + status.currentVersion : '—' }}</strong><small>{{ status?.currentRevision ? '提交 ' + status.currentRevision.slice(0, 7) : '当前安装版本' }}</small></div>
          <div class="version-arrow"><el-icon><Right /></el-icon></div>
          <div class="update-version-item update-version-latest"><span>最新版本</span><strong>{{ status?.latest ? 'v' + status.latest.version : '—' }}</strong><small>{{ status?.latest ? '发布于 ' + formatTime(status.latest.publishedAt) : '检测后获取最新发布' }}</small></div>
        </div>
        <div class="update-environment">
          <span>{{ modeLabel }}</span>
          <span class="update-availability" :class="{ 'is-ready': status?.available }"><i></i>{{ status ? status.available ? '在线更新已就绪' : '仅支持版本检测' : '正在读取更新状态' }}</span>
        </div>
        <div v-if="status?.availabilityMessage || status?.available" class="update-hint">
          <el-icon><InfoFilled /></el-icon>
          <p>{{ status.availabilityMessage || '更新将重启服务，健康检查失败时自动回退。完成后请重新登录管理台。' }}</p>
        </div>
        <div class="update-version-footer">
          <span><el-icon><Clock /></el-icon>{{ status?.lastCheckedAt ? '上次检测 ' + formatTime(status.lastCheckedAt) : '尚未检测版本' }}</span>
          <div class="update-actions">
            <el-button :icon="Refresh" :loading="checking" :disabled="loading || installing || status?.busy" @click="checkVersion">检测版本</el-button>
            <el-button type="primary" :icon="Download" :loading="installing || status?.busy" :disabled="!status?.hasUpdate || !status?.available || checking" @click="installUpdate">立即更新</el-button>
          </div>
        </div>
      </el-card>

      <el-card class="update-settings-card" shadow="never">
        <div class="update-settings-heading">
          <div class="update-card-title"><div class="update-symbol update-symbol-small"><el-icon><Timer /></el-icon></div><div><h2>自动静默更新</h2><p>让服务自动保持最新版本</p></div></div>
          <el-switch v-model="settings.automatic" :disabled="loading || saving || (!status?.available && !settings.automatic)" aria-label="自动静默更新" />
        </div>
        <p class="update-settings-description">开启后，服务端将按间隔检测并安装新版本，关闭页面后仍会继续执行。</p>
        <div class="update-settings-fields">
          <label for="update-interval">检测间隔</label>
          <el-input id="update-interval" :model-value="settings.intervalMinutes" type="number" inputmode="numeric" min="5" max="1440" step="1" placeholder="5 至 1440" aria-describedby="update-interval-hint" :disabled="loading || saving" @update:model-value="settings.intervalMinutes = Number($event)"><template #append>分钟</template></el-input>
          <span id="update-interval-hint">支持 5 至 1440 分钟</span>
        </div>
        <div class="update-schedule" :class="{ 'is-enabled': status?.settings.automatic }">
          <el-icon><Clock /></el-icon>
          <div><strong>{{ status ? status.settings.automatic ? '自动更新已开启' : '自动更新已关闭' : '正在读取更新计划' }}</strong><span>{{ status?.settings.automatic ? '下次检测 ' + formatTime(status.nextCheckAt) : '可随时手动检测和安装更新' }}</span></div>
        </div>
        <div class="update-settings-footer"><span :class="{ 'is-dirty': changed }">{{ changed ? '有未保存的更改' : '更改后保存生效' }}</span><el-button type="primary" plain :loading="saving" :disabled="!changed || status?.busy" @click="saveSettings">保存设置</el-button></div>
      </el-card>
    </div>

    <div class="update-details">
      <el-card class="update-notes-card" shadow="never">
        <div class="update-notes-heading"><div><h2>版本更新日志</h2><p>{{ status?.latest ? 'v' + status.latest.version + ' · ' + formatTime(status.latest.publishedAt) : '查看最新版本的功能与修复' }}</p></div><a v-if="status?.latest" :href="status.latest.url" target="_blank" rel="noopener noreferrer">GitHub Release <el-icon><TopRight /></el-icon></a></div>
        <pre v-if="status?.latest">{{ status.latest.notes || '该版本暂无更新说明。' }}</pre>
        <div v-else class="update-empty"><el-icon><Document /></el-icon><strong>暂无版本更新日志</strong><p>检测版本后，将在这里显示最新发布说明。</p></div>
      </el-card>

      <el-card class="update-job-card" shadow="never">
        <div class="update-job-heading"><div><h2>最近更新</h2><p>最近一次更新任务的执行结果</p></div><el-tag v-if="status?.job" :type="jobType" effect="light">{{ jobLabel }}</el-tag></div>
        <template v-if="status?.job">
          <div class="update-job-version"><strong>v{{ status.job.version }}</strong><el-tag size="small" type="info" effect="plain">{{ status.job.kind === 'automatic' ? '自动更新' : '手动更新' }}</el-tag></div>
          <p class="update-job-message" role="status">{{ status.job.message }}</p>
          <el-progress v-if="status.busy" :percentage="progress" :show-text="false" :indeterminate="true" :duration="2" />
          <dl class="update-job-times"><div><dt>开始时间</dt><dd>{{ formatTime(status.job.startedAt) }}</dd></div><div v-if="status.job.finishedAt"><dt>完成时间</dt><dd>{{ formatTime(status.job.finishedAt) }}</dd></div></dl>
        </template>
        <div v-else class="update-empty"><el-icon><Clock /></el-icon><strong>暂无更新记录</strong><p>安装新版本后，可在这里查看更新结果。</p></div>
      </el-card>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { Clock, Document, Download, InfoFilled, Refresh, Right, Timer, TopRight, Upload } from '@element-plus/icons-vue';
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
.update-page { display: grid; gap: 20px; width: 100%; max-width: 1280px; }
.update-overview, .update-details { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(300px, 1fr); gap: 20px; align-items: start; }
.update-overview { align-items: stretch; }
.update-page .el-card { min-width: 0; border: 1px solid var(--line); border-radius: 16px; }
.update-page :deep(.el-card__body) { padding: 24px; }
.update-overview :deep(.el-card__body) { display: flex; flex-direction: column; height: 100%; }
.update-page h2 { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.5; }
.update-version-heading, .update-settings-heading, .update-job-heading, .update-notes-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.update-card-title { display: flex; align-items: center; gap: 12px; min-width: 0; }
.update-card-title > div:last-child { min-width: 0; }
.update-version-heading > .el-tag, .update-settings-heading > .el-switch, .update-job-heading > .el-tag { flex-shrink: 0; }
.update-version-heading p, .update-settings-heading p, .update-job-heading p, .update-notes-heading p { margin: 5px 0 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
.update-symbol { display: grid; width: 44px; height: 44px; flex: 0 0 44px; place-items: center; border-radius: 13px; color: var(--accent); background: #edf6f3; font-size: 23px; }
.update-symbol-small { width: 38px; height: 38px; flex-basis: 38px; border-radius: 11px; font-size: 21px; }
.update-versions { display: grid; grid-template-columns: minmax(0, 1fr) 32px minmax(0, 1fr); align-items: center; gap: 20px; margin: 26px 0 20px; padding: 22px; border: 1px solid #e5eee9; border-radius: 13px; background: #f7faf8; }
.update-version-item { min-width: 0; }
.update-versions span, .update-versions small { display: block; color: var(--muted); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.update-versions strong { display: block; margin: 8px 0; font-size: clamp(23px, 2.2vw, 32px); font-weight: 600; letter-spacing: -.7px; line-height: 1.3; overflow-wrap: anywhere; }
.update-versions small { font-size: 11px; }
.update-version-latest strong { color: var(--accent); }
.version-arrow { display: grid; width: 32px; height: 32px; place-items: center; border: 1px solid #e1ebe5; border-radius: 50%; color: #8ba99a; background: #fff; font-size: 17px; }
.update-environment { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 16px; color: #526966; font-size: 12px; }
.update-availability { display: inline-flex; align-items: center; gap: 7px; color: var(--muted); }
.update-availability i { width: 6px; height: 6px; flex-shrink: 0; border-radius: 50%; background: #a1b1ac; }
.update-availability.is-ready { color: var(--accent); }
.update-availability.is-ready i { background: var(--accent); }
.update-hint { display: flex; align-items: flex-start; gap: 7px; margin: 16px 0 0; padding: 11px 12px; border-radius: 9px; color: var(--muted); background: #f5f8f6; font-size: 12px; line-height: 1.8; }
.update-hint > .el-icon { flex-shrink: 0; margin-top: 4px; color: #8aa197; }
.update-hint p { margin: 0; }
.update-version-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 14px; margin-top: auto; padding-top: 22px; }
.update-version-footer > span { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); font-size: 11px; line-height: 1.6; }
.update-actions { display: flex; gap: 10px; margin-left: auto; }
.update-actions .el-button, .update-settings-footer .el-button { font-size: 12px; }
.update-settings-description { margin: 20px 0; color: var(--muted); font-size: 12px; line-height: 1.9; }
.update-settings-fields { display: grid; gap: 9px; font-size: 12px; }
.update-settings-fields label { color: #526966; font-weight: 500; }
.update-settings-fields .el-input { width: 100%; }
.update-settings-fields :deep(.el-input-group__append) { padding: 0 15px; color: var(--muted); background: #f7faf8; }
.update-settings-fields > span { color: var(--muted); font-size: 11px; }
.update-schedule { display: flex; align-items: flex-start; gap: 10px; margin: 18px 0 0; padding: 13px; border: 1px solid var(--line); border-radius: 10px; color: var(--muted); background: #f8faf9; }
.update-schedule > .el-icon { flex-shrink: 0; margin-top: 2px; font-size: 17px; }
.update-schedule strong, .update-schedule span { display: block; line-height: 1.7; }
.update-schedule strong { color: #526966; font-size: 12px; font-weight: 500; }
.update-schedule span { margin-top: 3px; font-size: 11px; overflow-wrap: anywhere; }
.update-schedule.is-enabled { border-color: #d8e9e0; color: var(--accent); background: #f0f7f3; }
.update-schedule.is-enabled strong { color: var(--accent); }
.update-settings-footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: auto; padding-top: 20px; }
.update-settings-footer > span { color: var(--muted); font-size: 11px; }
.update-settings-footer > .is-dirty { color: #b17e36; }
.update-job-version { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
.update-job-version strong { min-width: 0; font-size: 24px; font-weight: 600; letter-spacing: -.5px; overflow-wrap: anywhere; }
.update-job-message { margin: 14px 0; color: #526966; font-size: 12px; line-height: 1.9; }
.update-job-times { display: grid; gap: 12px; margin: 20px 0 0; padding-top: 18px; border-top: 1px solid var(--line); font-size: 11px; line-height: 1.7; }
.update-job-times > div { display: flex; justify-content: space-between; gap: 12px; }
.update-job-times dt { flex-shrink: 0; color: var(--muted); }
.update-job-times dd { margin: 0; color: #526966; text-align: right; overflow-wrap: anywhere; }
.update-notes-heading { align-items: flex-start; flex-wrap: wrap; }
.update-notes-heading a { display: inline-flex; align-items: center; gap: 5px; padding: 3px 0; color: var(--accent); font-size: 12px; line-height: 1.5; text-decoration: none; }
.update-notes-heading a:hover { text-decoration: underline; }
.update-notes-card pre { max-height: 480px; overflow-y: auto; margin: 20px 0 0; padding-top: 18px; border-top: 1px solid var(--line); color: #526966; font-family: inherit; font-size: 13px; line-height: 1.9; white-space: pre-wrap; overflow-wrap: anywhere; }
.update-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 176px; padding: 24px 0 12px; text-align: center; }
.update-empty > .el-icon { display: grid; width: 42px; height: 42px; margin-bottom: 13px; border-radius: 13px; color: #92aaa0; background: #f0f5f2; font-size: 21px; }
.update-empty strong { color: #6e847b; font-size: 13px; font-weight: 500; }
.update-empty p { margin: 7px 0 0; color: var(--muted); font-size: 12px; line-height: 1.8; }
@media (max-width: 1180px) {
  .update-overview, .update-details { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 600px) {
  .update-page, .update-overview, .update-details { gap: 16px; }
  .update-page :deep(.el-card__body) { padding: 20px 17px; }
  .update-version-heading { flex-wrap: wrap; }
  .update-versions { gap: 10px; margin-top: 22px; padding: 17px 12px; }
  .update-versions strong { font-size: 25px; }
  .update-versions small { font-size: 10px; }
  .update-version-footer { align-items: stretch; flex-direction: column; }
  .update-actions { width: 100%; margin-left: 0; }
  .update-actions .el-button { flex: 1; padding: 10px; }
  .update-settings-heading { gap: 8px; }
  .update-settings-heading .update-card-title { gap: 9px; }
  .update-settings-heading p { font-size: 11px; }
}
</style>
