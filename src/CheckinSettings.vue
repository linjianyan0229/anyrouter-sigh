<template>
  <el-dialog
    v-model="visible"
    title="自动签到计划"
    class="checkin-settings-dialog"
    width="min(470px, calc(100vw - 32px))"
    align-center
    destroy-on-close
    :close-on-click-modal="!saving"
    :close-on-press-escape="!saving"
    :show-close="!saving"
  >
    <div v-if="account" class="schedule-account">
      <span class="account-monogram">{{ account.name.slice(0, 1).toUpperCase() }}</span>
      <div>
        <strong>{{ account.name }}</strong>
        <p>{{ account.origin }}</p>
      </div>
      <el-icon class="schedule-account-icon"><Calendar /></el-icon>
    </div>

    <el-form class="checkin-settings-form" label-position="top" :disabled="saving || !account" @submit.prevent="submit">
      <div class="schedule-toggle-row">
        <div>
          <label for="checkin-schedule-enabled">每日自动签到</label>
          <p>{{ draft.enabled ? '按设定时间执行签到并自动核对奖励' : '开启后服务端每天自动执行签到' }}</p>
        </div>
        <el-switch id="checkin-schedule-enabled" v-model="draft.enabled" aria-label="每日自动签到" />
      </div>

      <div class="schedule-time-panel" :class="{ 'schedule-time-panel-enabled': draft.enabled }">
        <el-form-item label="签到时间（北京时间）">
          <el-time-picker v-model="draft.time" format="HH:mm" value-format="HH:mm" :clearable="false" :disabled="!draft.enabled" placeholder="选择每日签到时间" />
        </el-form-item>
        <div class="schedule-preview" aria-live="polite">
          <el-icon><Clock /></el-icon>
          <Transition name="status" mode="out-in"><span :key="previewText">{{ previewText }}</span></Transition>
        </div>
        <p v-if="resetTime" class="schedule-help">该站点每日北京时间 {{ resetTime }} 重置签到周期，建议将自动签到时间设在 {{ resetTime }} 之后。</p>
      </div>

      <p class="schedule-help">
        <el-icon><InfoFilled /></el-icon>
        <span>需保持本地服务运行。服务启动时会自动补签{{ resetTime ? '本周期' : '当天' }}错过的任务，失败后每 5 分钟重试。</span>
      </p>
    </el-form>

    <el-alert v-if="validationError || error || !account" :title="validationError || error || '该账号已不存在，请关闭后重试'" type="error" :closable="false" show-icon />

    <template #footer>
      <el-button :disabled="saving" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="saving" :disabled="!account" @click="submit">保存签到设置</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { Calendar, Clock, InfoFilled } from '@element-plus/icons-vue';

const props = defineProps({ modelValue: Boolean, account: Object, saving: Boolean, error: String });
const emit = defineEmits(['update:modelValue', 'save']);
const draft = reactive({ enabled: false, time: '09:00' });
const validationError = ref('');
const visible = computed({
  get: () => props.modelValue,
  set: value => emit('update:modelValue', value)
});
const previewText = computed(() => draft.enabled ? '每天 ' + (draft.time || '—') + ' · 北京时间' : '定时签到已关闭');
const resetTime = computed(() => {
  const hour = props.account?.summary?.checkin?.resetHour;
  return hour > 0 ? String(hour).padStart(2, '0') + ':00' : '';
});

watch([() => props.modelValue, () => props.account?.id], () => {
  if (!props.modelValue) return;
  draft.enabled = props.account?.checkinSchedule?.enabled === true;
  draft.time = props.account?.checkinSchedule?.time || '09:00';
  validationError.value = '';
}, { immediate: true });

function submit() {
  if (props.saving || !props.account) return;
  validationError.value = '';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time || '')) {
    validationError.value = '请选择有效的签到时间';
    return;
  }
  emit('save', { enabled: draft.enabled, time: draft.time });
}
</script>
