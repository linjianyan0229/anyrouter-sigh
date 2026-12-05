<template>
  <section class="account-checkin" :class="{ 'account-checkin-confirmed': confirmed }" :aria-label="account.name + ' 签到状态'">
    <div class="checkin-card-heading">
      <div class="account-identity">
        <el-avatar class="account-avatar">{{ account.name.slice(0, 1).toUpperCase() }}</el-avatar>
        <div><h3>{{ account.name }}</h3><p>ID {{ account.userId || '—' }}</p></div>
      </div>
      <el-tag :type="confirmed ? 'success' : result.status === 'failed' ? 'danger' : 'info'" effect="light" round>
        <el-icon v-if="confirmed"><CircleCheck /></el-icon>{{ confirmed ? '已确认' : running ? '执行中' : result.status === 'failed' ? '待重试' : '待签到' }}
      </el-tag>
    </div>

    <div class="checkin-reward" aria-live="polite">
      <span>{{ confirmed ? '今日签到' : '今日状态' }}</span>
      <Transition name="status" mode="out-in">
        <strong :key="statusText" :class="{ 'checkin-confirmed': confirmed, 'checkin-status-text': !confirmed || result.reward == null }">{{ statusText }}</strong>
      </Transition>
    </div>

    <div v-if="result.balanceBefore != null && result.balanceAfter != null" class="checkin-balance-change">
      <div><span>签到前额度</span><strong>{{ currency(result.balanceBefore) }}</strong></div>
      <el-icon><Right /></el-icon>
      <div><span>签到后额度</span><strong>{{ currency(result.balanceAfter) }}</strong></div>
    </div>
    <div v-else class="checkin-current-balance">
      <span>当前额度 <strong>{{ currency(account.summary?.user?.quota) }}</strong></span>
      <small>{{ confirmed ? '签到前余额未记录' : '签到后将记录额度变化' }}</small>
    </div>
    <p v-if="result.status === 'failed' || result.status === 'pending'" class="checkin-run-message" role="status"><el-icon><Warning /></el-icon>{{ result.message }}</p>

    <div class="checkin-schedule-row">
      <el-icon><Clock /></el-icon>
      <span>{{ account.checkinSchedule?.enabled ? '每日 ' + account.checkinSchedule.time + ' · 北京时间' : '定时签到未开启' }}</span>
    </div>
    <p v-if="account.nextCheckinAt" class="checkin-next-time">下次执行 {{ formatTime(account.nextCheckinAt) }}</p>
    <div class="checkin-action-row">
      <el-button :icon="Setting" @click="$emit('configure', account)">签到设置</el-button>
      <el-button type="primary" :icon="confirmed ? Check : Calendar" :loading="running" :disabled="confirmed" @click="$emit('run', account)">{{ confirmed ? '今日已签到' : '立即签到' }}</el-button>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue';
import { Calendar, Check, CircleCheck, Clock, Right, Setting, Warning } from '@element-plus/icons-vue';

const props = defineProps({ account: { type: Object, required: true }, busy: Boolean });
defineEmits(['configure', 'run']);
const result = computed(() => props.account.todayCheckin || {});
const confirmed = computed(() => result.value.status === 'confirmed');
const running = computed(() => props.busy || props.account.checkinRunning);
const statusText = computed(() => {
  if (confirmed.value) return result.value.reward == null ? '已签到，奖励待确认' : '+' + currency(result.value.reward);
  if (running.value) return '正在签到';
  return { pending: '等待确认', failed: '签到失败' }[result.value.status] || '等待签到';
});
function currency(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 }) : '—';
}
function formatTime(value) {
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}
</script>
