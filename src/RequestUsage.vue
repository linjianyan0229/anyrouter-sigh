<template>
  <section class="usage-section" aria-label="额度消耗统计">
    <div class="usage-metrics" v-loading="loading">
      <article v-for="metric in metrics" :key="metric.key" class="usage-metric" :class="{ 'usage-metric-today': metric.key === 'today' }">
        <div class="usage-metric-heading"><span>{{ metric.label }}</span><el-icon><Coin /></el-icon></div>
        <strong>{{ currency(statistics?.summary[metric.key]?.quota) }}</strong>
        <div class="usage-metric-note">
          <span>{{ metric.range }}</span>
          <span>{{ count(statistics?.summary[metric.key]?.requestCount) }} 次请求</span>
        </div>
      </article>
      <article class="usage-metric usage-metric-date">
        <div class="usage-metric-heading"><span>指定日期消耗</span><el-icon><Calendar /></el-icon></div>
        <strong>{{ currency(statistics?.summary.selected.quota) }}</strong>
        <div class="usage-date-control">
          <el-date-picker :model-value="selectedDate" type="date" value-format="YYYY-MM-DD" :clearable="false" :disabled-date="futureDate" size="small" aria-label="选择消耗统计日期" @update:model-value="$emit('update:selectedDate', $event)" />
          <el-button link type="primary" @click="$emit('view-day', selectedDate)">当天请求</el-button>
        </div>
      </article>
    </div>

    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="usage-alert" />
    <el-alert v-else-if="statistics?.partial" type="warning" show-icon :closable="false" class="usage-alert">
      <template #title>部分账号的消耗统计需要重新读取</template>
      <p v-for="issue in statistics.issues" :key="issue.accountId">{{ issue.accountName }} · {{ issue.error }}</p>
      <p v-if="!statistics.issues.length">所选日期还有未获取的记录，已获取数据按账号显示。</p>
    </el-alert>

    <el-card class="usage-chart-card" shadow="never" v-loading="loading">
      <div class="usage-chart-header">
        <div><h2>消耗趋势</h2><p>{{ statistics ? statistics.from + ' 至 ' + statistics.to : '所选日期范围' }} · 北京时间</p></div>
        <el-radio-group v-model="granularity" size="small" aria-label="趋势图统计周期">
          <el-radio-button value="daily">每日</el-radio-button>
          <el-radio-button value="weekly">每周</el-radio-button>
          <el-radio-button value="monthly">每月</el-radio-button>
        </el-radio-group>
      </div>
      <div class="usage-range-total"><strong>{{ currency(statistics?.summary.range.quota) }}</strong><span>范围消耗 · {{ count(statistics?.summary.range.requestCount) }} 次请求</span></div>
      <div ref="chartElement" class="usage-chart" role="img" :aria-label="chartDescription"></div>
      <div class="usage-chart-footer"><span>按消费请求记录累计，每周从周一开始</span><span v-if="lastUpdated">最近记录 {{ lastUpdated }}</span></div>
    </el-card>

    <el-card v-if="statistics?.accounts.length" class="table-card usage-accounts-card" shadow="never" v-loading="loading">
      <div class="table-topline"><h2>账号消耗统计</h2><span>{{ statistics.accounts.length }} 个账号</span></div>
      <el-table :data="statistics.accounts" stripe class="usage-account-table" @row-click="row => $emit('select-account', row.accountId)">
        <el-table-column prop="accountName" label="账号" min-width="150" show-overflow-tooltip />
        <el-table-column label="今日" min-width="125" align="right"><template #default="{ row }">{{ currency(row.today.quota) }}</template></el-table-column>
        <el-table-column label="本周" min-width="125" align="right"><template #default="{ row }">{{ currency(row.week.quota) }}</template></el-table-column>
        <el-table-column label="本月" min-width="125" align="right"><template #default="{ row }">{{ currency(row.month.quota) }}</template></el-table-column>
        <el-table-column :label="selectedDate" min-width="125" align="right"><template #default="{ row }">{{ currency(row.selected.quota) }}</template></el-table-column>
        <el-table-column label="所选范围" min-width="130" align="right"><template #default="{ row }"><strong class="usage-row-total">{{ currency(row.range.quota) }}</strong></template></el-table-column>
        <el-table-column label="记录状态" min-width="110" align="right"><template #default="{ row }"><el-tag size="small" :type="accountComplete(row) ? 'success' : 'warning'">{{ accountComplete(row) ? '已记录' : '部分数据' }}</el-tag></template></el-table-column>
      </el-table>
    </el-card>
  </section>
</template>

<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { Calendar, Coin } from '@element-plus/icons-vue';
import { init, use } from 'echarts/core';
import { LineChart, BarChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, DataZoomComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';

use([LineChart, BarChart, GridComponent, TooltipComponent, DataZoomComponent, CanvasRenderer]);
const props = defineProps({ statistics: Object, loading: Boolean, error: String, selectedDate: String });
defineEmits(['update:selectedDate', 'view-day', 'select-account']);
const granularity = ref('daily');
const chartElement = ref(null);
let chart;
let observer;
const metrics = computed(() => [
  { key: 'today', label: '今日消耗', range: props.statistics?.today || '今天' },
  { key: 'week', label: '本周消耗', range: props.statistics ? props.statistics.weekStart + ' 起' : '周一至今天' },
  { key: 'month', label: '本月消耗', range: props.statistics?.today.slice(0, 7) || '本月' }
]);
const lastUpdated = computed(() => {
  const timestamps = props.statistics?.accounts.map(account => account.updatedAt).filter(Boolean).sort();
  return timestamps?.length ? new Date(timestamps[0]).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '';
});
const chartDescription = computed(() => props.statistics
  ? `${props.statistics.from} 至 ${props.statistics.to}，额度消耗 ${currency(props.statistics.summary.range.quota)}`
  : '额度消耗趋势，等待数据');

function currency(value) {
  return Number.isFinite(value) ? '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 }) : '—';
}
function count(value) { return Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—'; }
function futureDate(value) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
  const date = value.getFullYear() + '-' + String(value.getMonth() + 1).padStart(2, '0') + '-' + String(value.getDate()).padStart(2, '0');
  return date > today;
}
function accountComplete(row) {
  return ['today', 'week', 'month', 'selected', 'range'].every(key => row[key].complete) &&
    !props.statistics.issues.some(issue => issue.accountId === row.accountId);
}
function renderChart() {
  if (!chart) return;
  const buckets = props.statistics?.series[granularity.value] || [];
  const weekly = granularity.value === 'weekly';
  chart.setOption({
    animationDuration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500,
    textStyle: { fontFamily: 'DM Sans, sans-serif', color: '#789184' },
    grid: { top: 18, right: 22, left: 14, bottom: buckets.length > 45 ? 54 : 18, containLabel: true },
    tooltip: {
      trigger: 'axis', backgroundColor: '#fff', borderColor: '#e2ebe4', padding: [12, 16],
      textStyle: { color: '#365744', fontSize: 12 },
      formatter: values => {
        const bucket = buckets[values[0]?.dataIndex];
        if (!bucket) return '';
        const date = bucket.from === bucket.to ? bucket.from : bucket.from + ' 至 ' + bucket.to;
        return date + '<br/>消耗 ' + (bucket.complete ? currency(bucket.quota) : '部分数据') + '<br/>' + count(bucket.requestCount) + ' 次请求';
      }
    },
    xAxis: {
      type: 'category', boundaryGap: granularity.value !== 'daily',
      data: buckets.map(bucket => granularity.value === 'monthly' ? bucket.date.slice(0, 7) : bucket.date),
      axisLine: { lineStyle: { color: '#e4ece6' } }, axisTick: { show: false },
      axisLabel: { fontSize: 11, margin: 14, hideOverlap: true, formatter: value =>
        granularity.value === 'monthly' ? value : weekly ? value.slice(5) + ' 周' : value.slice(5) }
    },
    yAxis: {
      type: 'value', min: 0, axisLabel: { formatter: value => '$' + value.toLocaleString('en-US'), fontSize: 11 },
      splitLine: { lineStyle: { color: '#edf2ed', type: 'dashed' } }
    },
    dataZoom: buckets.length > 45 ? [{ type: 'slider', height: 18, bottom: 2, borderColor: 'transparent', showDetail: false }] : [],
    series: [{
      name: '额度消耗', type: granularity.value === 'daily' ? 'line' : 'bar',
      data: buckets.map(bucket => bucket.complete ? bucket.quota : null),
      smooth: false, symbol: 'circle', symbolSize: buckets.length === 1 ? 9 : 6,
      showSymbol: buckets.length <= 40, connectNulls: false, barMaxWidth: 42,
      lineStyle: { width: 2.5, color: '#298469' },
      itemStyle: { color: '#298469', borderRadius: [5, 5, 0, 0] },
      areaStyle: { color: { type: 'linear', x: 0, y: 0, x2: 0, y2: 1, colorStops: [
        { offset: 0, color: 'rgba(41,132,105,0.16)' }, { offset: 1, color: 'rgba(41,132,105,0.01)' }
      ] } }
    }]
  }, { notMerge: true });
}
watch([() => props.statistics, granularity], () => nextTick(renderChart));
onMounted(() => {
  chart = init(chartElement.value);
  observer = new ResizeObserver(() => chart?.resize());
  observer.observe(chartElement.value);
  renderChart();
});
onUnmounted(() => { observer?.disconnect(); chart?.dispose(); chart = null; });
</script>

<style scoped>
.usage-section { display: grid; gap: 20px; margin-bottom: 28px; }
.usage-metrics { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; border-radius: 16px; }
.usage-metric { min-width: 0; padding: 20px; border: 1px solid var(--line); border-radius: 16px; background: #fff; }
.usage-metric-heading { display: flex; align-items: center; justify-content: space-between; color: #7c9386; font-size: 12px; }
.usage-metric-heading .el-icon { padding: 8px; border-radius: 10px; color: #4c8b70; background: #edf5ef; font-size: 17px; box-sizing: content-box; }
.usage-metric > strong { display: block; margin: 17px 0 13px; font-size: clamp(21px, 2vw, 31px); font-weight: 550; letter-spacing: -.8px; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.usage-metric-note { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; color: #8b9e91; font-size: 11px; }
.usage-metric-today { color: #fff; border-color: #276d55; background: linear-gradient(135deg, #286b53, #348568); }
.usage-metric-today .usage-metric-heading, .usage-metric-today .usage-metric-note { color: #c4e0ce; }
.usage-metric-today .el-icon { color: #d9efdd; background: #ffffff14; }
.usage-date-control { display: flex; align-items: center; justify-content: space-between; gap: 5px; }
.usage-date-control :deep(.el-date-editor) { width: 124px; min-width: 0; }
.usage-date-control .el-button { font-size: 11px; }
.usage-chart-card { border: 1px solid var(--line) !important; border-radius: 16px !important; }
.usage-chart-card :deep(.el-card__body) { padding: 23px 25px 18px; }
.usage-chart-header { display: flex; align-items: center; justify-content: space-between; gap: 18px; }
.usage-chart-header h2 { margin: 0; font-size: 15px; font-weight: 600; }
.usage-chart-header p { margin: 7px 0 0; color: #8b9e91; font-size: 11px; }
.usage-range-total { display: flex; align-items: baseline; flex-wrap: wrap; gap: 12px; margin: 22px 0 10px; }
.usage-range-total strong { color: #356a50; font-size: 26px; font-weight: 550; letter-spacing: -.7px; }
.usage-range-total span { color: #8b9e91; font-size: 11px; }
.usage-chart { height: 260px; width: 100%; }
.usage-chart-footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; padding-top: 15px; border-top: 1px solid #edf2ed; color: #8b9e91; font-size: 11px; }
.usage-accounts-card { margin-bottom: 0; }
.usage-account-table :deep(.el-table__row) { cursor: pointer; }
.usage-row-total { color: #298469; font-weight: 550; }
.usage-alert p { margin: 6px 0 0; font-size: 12px; }
@media (max-width: 1150px) { .usage-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 640px) {
  .usage-section { gap: 16px; }
  .usage-metrics { gap: 12px; }
  .usage-metric { padding: 15px; }
  .usage-metric > strong { font-size: 22px; }
  .usage-metric-heading .el-icon { padding: 6px; font-size: 14px; }
  .usage-date-control { align-items: flex-start; flex-direction: column; gap: 7px; }
  .usage-date-control :deep(.el-date-editor) { width: 100%; }
  .usage-chart-card :deep(.el-card__body) { padding: 20px 14px 16px; }
  .usage-chart-header { align-items: flex-start; flex-direction: column; gap: 14px; }
  .usage-chart { height: 230px; }
}
</style>
