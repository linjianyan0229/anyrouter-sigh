<template>
  <section class="account-checkin" :class="{ 'account-checkin-confirmed': confirmed }" :aria-label="account.name + ' 签到状态'">
    <div class="checkin-card-head">
      <div class="account-identity">
        <span class="account-monogram">{{ account.name.slice(0, 1).toUpperCase() }}</span>
        <div>
          <h3>{{ account.name }}</h3>
          <p><template v-if="account.siteType === 'sub2api'">Sub2API · </template>ID {{ account.userId || '—' }}</p>
        </div>
      </div>
      <el-tag v-if="unavailable" type="info" effect="light" round>不支持签到</el-tag>
      <el-tag v-else :type="confirmed ? 'success' : result.status === 'failed' ? 'danger' : 'info'" effect="light" round>
        <el-icon v-if="confirmed"><CircleCheck /></el-icon>{{ confirmed ? '已确认' : running ? '执行中' : result.status === 'failed' ? '待重试' : '待签到' }}
      </el-tag>
    </div>

    <div class="checkin-card-middle">
      <div class="checkin-reward-col" aria-live="polite">
        <span v-if="resetHour">{{ confirmed ? '本周期已签到' : '本周期状态' }}</span>
        <span v-else>{{ confirmed ? '今日签到奖励' : '今日状态' }}</span>
        <Transition name="status" mode="out-in">
          <strong :key="statusText" :class="{ 'checkin-confirmed': confirmed, 'checkin-status-text': !confirmed || result.reward == null }">{{ statusText }}</strong>
        </Transition>
      </div>

      <div v-if="result.balanceBefore != null && result.balanceAfter != null" class="checkin-delta-col">
        <div><span>签到前</span><strong>{{ currency(result.balanceBefore) }}</strong></div>
        <el-icon><Right /></el-icon>
        <div><span>签到后</span><strong>{{ currency(result.balanceAfter) }}</strong></div>
      </div>
      <div v-else class="checkin-current-note">
        <span>当前余额</span>
        <strong>{{ currency(account.summary?.user?.quota) }}</strong>
        <small v-if="!unavailable">{{ confirmed ? '签到前余额未记录' : '签到后记录额度变动' }}</small>
      </div>
    </div>

    <p v-if="!unavailable && (result.status === 'failed' || result.status === 'pending')" class="checkin-run-message" role="status">
      <el-icon><Warning /></el-icon>{{ result.message }}
    </p>

    <div v-if="unavailable" class="checkin-card-foot checkin-schedule-meta">余额和用量仍会正常同步</div>
    <div v-else class="checkin-card-foot">
      <div class="checkin-schedule-meta">
        <span><el-icon><Clock /></el-icon>{{ account.checkinSchedule?.enabled ? '每日 ' + account.checkinSchedule.time + ' · 北京时间' : '定时签到未开启' }}</span>
        <small v-if="resetHour">每日 {{ String(resetHour).padStart(2, '0') }}:00 重置（北京时间）</small>
        <small v-if="account.nextCheckinAt">下次执行 {{ formatTime(account.nextCheckinAt) }}</small>
      </div>
      <div class="checkin-card-actions">
        <el-button size="small" :icon="Setting" @click="$emit('configure', account)">计划</el-button>
        <el-button
          size="small"
          :type="confirmed ? 'default' : 'primary'"
          :class="{ 'checkin-done-btn': confirmed }"
          :icon="confirmed ? Check : Calendar"
          :loading="running"
          :disabled="confirmed"
          @click="$emit('run', account)"
        >
          {{ confirmed ? '已签到' : '立即签到' }}
        </el-button>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue';
import { Calendar, Check, CircleCheck, Clock, Right, Setting, Warning } from '@element-plus/icons-vue';

const props = defineProps({ account: { type: Object, required: true }, busy: Boolean });
defineEmits(['configure', 'run']);
const resetHour = computed(() => props.account.summary?.checkin?.resetHour || 0);
const unavailable = computed(() => props.account.summary?.checkin?.protocol === 'none');
const result = computed(() => unavailable.value ? {} : props.account.todayCheckin || {});
const confirmed = computed(() => result.value.status === 'confirmed');
const running = computed(() => props.busy || props.account.checkinRunning);
const statusText = computed(() => {
  if (unavailable.value) return '未提供签到接口';
  if (confirmed.value) return result.value.reward == null ? '已签到，奖励待确认' : '+' + currency(result.value.reward);
  if (running.value) return '正在签到';
  return { pending: '等待确认', failed: '签到失败' }[result.value.status] || '等待签到';
});
function currency(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: props.account.siteType === 'sub2api' ? 8 : 6 }) : '—';
}
function formatTime(value) {
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}
</script>
