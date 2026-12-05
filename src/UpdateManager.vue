<template>
  <section class="update-page" aria-label="系统更新">
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" />
    <el-alert v-if="reconnecting" title="服务重启中，正在等待连接恢复" type="info" show-icon :closable="false" />
    <el-card class="update-version-card" shadow="never" v-loading="loading">
      <div class="update-version-heading">
        <div class="update-symbol"><el-icon><Upload /></el-icon></div>
        <div><h2>版本管理</h2><p>{{ modeLabel }} · {{ status?.available ? '在线更新已就绪' : '版本检测可用' }}</p></div>
        <el-tag :type="status?.hasUpdate ? 'warning' : 'success'" effect="light">{{ status?.hasUpdate ? '发现新版本' : status?.latest ? '已是最新版本' : '待检测' }}</el-tag>
      </div>
      <div class="update-versions">
        <div><span>当前版本</span><strong>{{ status ? 'v' + status.currentVersion : '—' }}</strong><small>{{ status?.currentRevision?.slice(0, 7) || '当前安装版本' }}</small></div>
        <el-icon class="version-arrow"><Right /></el-icon>
        <div><span>最新版本</span><strong>{{ status?.latest ? 'v' + status.latest.version : '—' }}</strong><small>{{ formatTime(status?.latest?.publishedAt) }}</small></div>
      </div>
      <div class="update-version-footer">
        <span>上次检测 {{ formatTime(status?.lastCheckedAt) }}</span>
        <div class="update-actions">
          <el-button :icon="Refresh" :loading="checking" :disabled="installing || status?.busy" @click="checkVersion">检测版本</el-button>
          <el-button type="primary" :icon="Download" :loading="installing || status?.busy" :disabled="!status?.hasUpdate || !status?.available || checking" @click="installUpdate">立即更新</el-button>
        </div>
      </div>
      <p v-if="status?.availabilityMessage" class="update-hint">{{ status.availabilityMessage }}</p>
      <p v-if="status?.available" class="update-hint">更新会校验版本并重启服务，健康检查失败时回退。重启完成后请重新登录管理台。</p>
    </el-card>

    <el-card class="update-settings-card" shadow="never">
      <div class="update-settings-heading"><div><h2>自动静默更新</h2><p>服务端定时检测并安装新版本，关闭页面后继续执行。</p></div><el-switch v-model="settings.automatic" :disabled="saving || (!status?.available && !settings.automatic)" aria-label="自动静默更新" /></div>
      <div class="update-settings-fields">
        <label for="update-interval">检测间隔</label>
        <el-input id="update-interval" :model-value="settings.intervalMinutes" type="number" inputmode="numeric" min="5" max="1440" step="1" placeholder="5 至 1440" :disabled="saving" @update:model-value="settings.intervalMinutes = Number($event)" />
        <span>分钟</span>
        <el-button type="primary" plain :loading="saving" :disabled="!changed || status?.busy" @click="saveSettings">保存设置</el-button>
      </div>
      <div class="update-schedule"><el-icon><Clock /></el-icon><span>{{ status?.settings.automatic ? '下次检测 ' + formatTime(status.nextCheckAt) : '自动更新已关闭' }}</span></div>
    </el-card>

    <el-card v-if="status?.job" class="update-job-card" shadow="never">
      <div class="update-job-heading"><h2>最近更新</h2><el-tag :type="jobType" effect="light">{{ jobLabel }}</el-tag></div>
      <div class="update-job-version"><strong>v{{ status.job.version }}</strong><span>{{ status.job.kind === 'automatic' ? '自动更新' : '手动更新' }} · {{ formatTime(status.job.startedAt) }}</span></div>
      <p role="status">{{ status.job.message }}</p>
      <el-progress v-if="status.busy" :percentage="progress" :show-text="false" :indeterminate="true" :duration="2" />
      <span v-if="status.job.finishedAt" class="update-job-time">完成于 {{ formatTime(status.job.finishedAt) }}</span>
    </el-card>

    <el-card v-if="status?.latest" class="update-notes-card" shadow="never">
      <div class="update-notes-heading"><h2>版本更新日志</h2><a :href="status.latest.url" target="_blank" rel="noopener noreferrer">查看 GitHub Release <el-icon><TopRight /></el-icon></a></div>
      <pre>{{ status.latest.notes || '该版本暂无更新说明。' }}</pre>
    </el-card>
  </section>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import { Clock, Download, Refresh, Right, TopRight, Upload } from '@element-plus/icons-vue';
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
.update-page { display: grid; gap: 20px; max-width: 1040px; }
.update-page .el-card { border: 1px solid var(--line); border-radius: 16px; }
.update-page :deep(.el-card__body) { padding: 26px; }
.update-page h2 { margin: 0; font-size: 16px; font-weight: 600; }
.update-version-heading, .update-settings-heading, .update-job-heading, .update-notes-heading { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.update-version-heading > div:nth-child(2) { flex: 1; }
.update-version-heading p, .update-settings-heading p { margin: 7px 0 0; color: var(--muted); font-size: 12px; line-height: 1.7; }
.update-symbol { display: grid; width: 48px; height: 48px; place-items: center; border-radius: 14px; color: #147d70; background: #edf6f3; font-size: 25px; }
.update-versions { display: grid; grid-template-columns: 1fr 36px 1fr; align-items: center; gap: 20px; margin: 28px 0; padding: 23px; border: 1px solid #e9efec; border-radius: 13px; background: #f8fbf9; }
.update-versions span, .update-versions small { display: block; color: var(--muted); font-size: 12px; }
.update-versions strong { display: block; margin: 11px 0; font-size: 28px; font-weight: 550; letter-spacing: -.5px; }
.update-versions small { font-size: 11px; }
.version-arrow { color: #a6b9b1; font-size: 24px; }
.update-version-footer, .update-actions { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; }
.update-version-footer > span { color: var(--muted); font-size: 12px; }
.update-hint { margin: 17px 0 0; color: var(--muted); font-size: 12px; line-height: 1.8; }
.update-settings-fields { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; margin: 25px 0 18px; font-size: 13px; }
.update-settings-fields .el-button { margin-left: auto; }
.update-settings-fields > span { color: var(--muted); }
.update-settings-fields .el-input { width: 140px; }
.update-schedule { display: flex; align-items: center; gap: 7px; color: var(--muted); font-size: 12px; }
.update-job-version { display: flex; align-items: baseline; flex-wrap: wrap; gap: 14px; margin-top: 22px; }
.update-job-version strong { font-size: 22px; font-weight: 550; }
.update-job-version span, .update-job-time { color: var(--muted); font-size: 12px; }
.update-job-card p { font-size: 13px; line-height: 1.8; }
.update-notes-heading a { display: inline-flex; align-items: center; gap: 5px; color: var(--el-color-primary); font-size: 12px; text-decoration: none; }
.update-notes-card pre { margin: 22px 0 0; color: #526966; font-family: inherit; font-size: 13px; line-height: 1.9; white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 640px) {
  .update-page :deep(.el-card__body) { padding: 20px 17px; }
  .update-versions { gap: 12px; padding: 17px 12px; }
  .update-versions strong { font-size: 24px; }
  .update-version-footer { align-items: flex-start; flex-direction: column; }
  .update-settings-fields .el-button { margin-left: 0; }
  .update-settings-heading { align-items: flex-start; }
}
</style>
