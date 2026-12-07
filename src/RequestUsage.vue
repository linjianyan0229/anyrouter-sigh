<template>
  <section class="usage-section" aria-label="额度消耗统计">
    <div class="usage-metrics" v-loading="loading">
      <article v-for="metricItem in metrics" :key="metricItem.key" class="usage-metric" :class="{ 'usage-metric-today': metricItem.key === 'today' }">
        <div class="usage-metric-heading"><span>{{ metricItem.label }}</span><el-icon><Coin /></el-icon></div>
        <strong>{{ currency(statistics?.summary[metricItem.key]?.quota) }}</strong>
        <div class="usage-metric-note">
          <span>{{ metricItem.range }}</span>
          <span>{{ count(statistics?.summary[metricItem.key]?.requestCount) }} 次请求</span>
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
      <p v-for="issue in statistics.issues" :key="issue.accountId">{{ issue.accountName }} · {{ issue.error }} <el-button v-if="issue.diagnostic?.kind === 'captcha'" tag="a" :href="issue.diagnostic.manualVerificationUrl" target="_blank" rel="noopener noreferrer" text type="primary">打开站点手动验证</el-button></p>
      <p v-if="!statistics.issues.length">所选日期还有未获取的记录，已获取数据按账号显示。</p>
    </el-alert>

    <el-card class="usage-chart-card" shadow="never" v-loading="loading">
      <div class="usage-chart-header">
        <div>
          <h2>消耗热力图</h2>
          <p>{{ statistics ? statistics.from + ' 至 ' + statistics.to : '所选日期范围' }} · 北京时间</p>
        </div>
        <div class="usage-chart-controls">
          <el-radio-group v-model="activeMetric" size="small" aria-label="热力图指标">
            <el-radio-button value="quota">消耗额度</el-radio-button>
            <el-radio-button value="requestCount">请求次数</el-radio-button>
          </el-radio-group>
          <el-radio-group v-model="granularity" size="small" aria-label="热力图统计周期">
            <el-radio-button value="daily">每日</el-radio-button>
            <el-radio-button value="weekly">每周</el-radio-button>
            <el-radio-button value="monthly">每月</el-radio-button>
          </el-radio-group>
        </div>
      </div>

      <div class="usage-chart-summary">
        <div class="usage-range-total">
          <strong>{{ activeMetric === 'quota' ? currency(statistics?.summary.range.quota) : count(statistics?.summary.range.requestCount) + ' 次' }}</strong>
          <span>{{ activeMetric === 'quota' ? '范围消耗 · ' + count(statistics?.summary.range.requestCount) + ' 次请求' : '范围请求 · 消耗 ' + currency(statistics?.summary.range.quota) }}</span>
        </div>
        <div v-if="statistics" class="usage-heatmap-insights">
          <span class="usage-insight-pill">活跃 <strong>{{ heatmapStats.activeDays }}</strong> / {{ heatmapStats.totalDays }} 天</span>
          <span class="usage-insight-pill">日均 <strong>{{ activeMetric === 'quota' ? formatLegendValue(heatmapStats.average, 'quota') : formatAvgCount(heatmapStats.average) }}</strong></span>
          <button v-if="heatmapStats.peak" type="button" class="usage-insight-pill usage-insight-peak" @click="$emit('update:selectedDate', heatmapStats.peak.date)">
            峰值 <strong>{{ heatmapStats.peak.date.slice(5) }}</strong> · {{ formatCompactMetric(heatmapStats.peak[activeMetric], activeMetric) }}
          </button>
        </div>
      </div>

      <div ref="viewportElement" class="usage-chart-viewport" :class="{ 'is-scrollable': heatmapModel.scrollable }">
        <div v-if="heatmapModel.empty && !loading" class="usage-chart-empty">暂无该时间范围的统计数据</div>
        <div v-show="!heatmapModel.empty || loading" ref="chartElement" class="usage-chart" :style="chartStyle" role="img" :aria-label="chartDescription"></div>
      </div>

      <div class="usage-chart-footer">
        <div class="usage-footer-meta">
          <span>{{ granularity === 'daily' ? '点击热力格子可切换指定日期，每周从周一开始' : '按消费请求记录累计，每周从周一开始' }}</span>
          <span v-if="lastUpdated">最近记录 {{ lastUpdated }}</span>
        </div>
        <div class="usage-heatmap-legend" aria-label="热力图图例">
          <span v-if="hasIncompleteInView" class="usage-legend-partial">
            <i class="usage-legend-swatch usage-legend-swatch-partial"></i>部分数据
          </span>
          <span class="usage-legend-label">低</span>
          <el-tooltip v-for="item in heatmapModel.scale.legend" :key="item.level" :content="item.hint" placement="top">
            <i class="usage-legend-swatch" :style="{ backgroundColor: item.color }"></i>
          </el-tooltip>
          <span class="usage-legend-label">高</span>
        </div>
      </div>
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
import { HeatmapChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, VisualMapComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import {
  HEATMAP_PALETTE,
  INCOMPLETE_TILE,
  WEEKDAY_LABELS,
  buildHeatmapModel,
  computeHeatmapStats,
  formatCompactMetric,
  formatLegendValue,
  weekdayIndex
} from './usageHeatmap.js';

use([HeatmapChart, GridComponent, TooltipComponent, VisualMapComponent, CanvasRenderer]);

const props = defineProps({ statistics: Object, loading: Boolean, error: String, selectedDate: String });
const emit = defineEmits(['update:selectedDate', 'view-day', 'select-account']);

const granularity = ref('daily');
const activeMetric = ref('quota');
const viewportElement = ref(null);
const chartElement = ref(null);
const containerWidth = ref(900);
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

const currentBuckets = computed(() => props.statistics?.series?.[granularity.value] || []);

const heatmapStats = computed(() => computeHeatmapStats(props.statistics?.series?.daily || [], activeMetric.value));

const hasIncompleteInView = computed(() => currentBuckets.value.some(bucket => !bucket.complete));

const heatmapModel = computed(() => buildHeatmapModel({
  buckets: currentBuckets.value,
  granularity: granularity.value,
  metric: activeMetric.value,
  selectedDate: props.selectedDate || '',
  today: props.statistics?.today || '',
  containerWidth: containerWidth.value
}));

const chartStyle = computed(() => ({
  height: `${heatmapModel.value.height}px`,
  width: heatmapModel.value.canvasWidth ? `${heatmapModel.value.canvasWidth}px` : '100%'
}));

const chartDescription = computed(() => props.statistics
  ? `${props.statistics.from} 至 ${props.statistics.to} 消耗热力图，额度消耗 ${currency(props.statistics.summary.range.quota)}，共 ${count(props.statistics.summary.range.requestCount)} 次请求`
  : '额度消耗热力图，等待数据');

function currency(value) {
  return Number.isFinite(value) ? '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 }) : '—';
}
function count(value) {
  return Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—';
}
function formatAvgCount(value) {
  if (!Number.isFinite(value)) return '—';
  return (value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString('zh-CN')) + ' 次';
}
function futureDate(value) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
  const date = value.getFullYear() + '-' + String(value.getMonth() + 1).padStart(2, '0') + '-' + String(value.getDate()).padStart(2, '0');
  return date > today;
}
function accountComplete(row) {
  return ['today', 'week', 'month', 'selected', 'range'].every(key => row[key].complete) &&
    !props.statistics.issues.some(issue => issue.accountId === row.accountId);
}

function formatTooltip(params) {
  const bucket = params?.data?.bucket;
  if (!bucket) return '';
  const isDaily = granularity.value === 'daily';
  const title = isDaily
    ? `${bucket.date} ${WEEKDAY_LABELS[weekdayIndex(bucket.date)]}`
    : granularity.value === 'monthly'
      ? `${bucket.date.slice(0, 7)}（${bucket.from.slice(5)} 至 ${bucket.to.slice(5)}）`
      : bucket.from === bucket.to ? bucket.from : `${bucket.from} 至 ${bucket.to}`;

  const statusBadge = bucket.complete
    ? ''
    : '<span style="padding:1px 6px;border-radius:4px;background:#fdf3e0;color:#a07531;font-size:11px;font-weight:500">部分数据</span>';
  const quotaText = bucket.complete ? currency(bucket.quota) : '部分数据';
  const reqText = Number.isFinite(bucket.requestCount) ? `${count(bucket.requestCount)} 次` : '—';

  let tokenRow = '';
  if (Number.isFinite(bucket.promptTokens) || Number.isFinite(bucket.completionTokens)) {
    const promptText = Number.isFinite(bucket.promptTokens) ? count(bucket.promptTokens) : '—';
    const completionText = Number.isFinite(bucket.completionTokens) ? count(bucket.completionTokens) : '—';
    tokenRow = `<div style="display:flex;justify-content:space-between;gap:16px;line-height:1.9"><span style="color:#789184">Token</span><span style="color:#466559">输入 ${promptText} / 输出 ${completionText}</span></div>`;
  }

  const hintRow = isDaily
    ? '<div style="margin-top:6px;padding-top:6px;border-top:1px solid #edf2ed;color:#8b9e91;font-size:11px">点击切换为指定日期</div>'
    : '';

  return `<div style="min-width:176px">` +
    `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px">` +
    `<strong style="color:#1b3a30;font-size:13px">${title}</strong>${statusBadge}</div>` +
    `<div style="display:flex;justify-content:space-between;gap:16px;line-height:1.9"><span style="color:#789184">消耗额度</span><strong style="color:#1b3a30;font-variant-numeric:tabular-nums">${quotaText}</strong></div>` +
    `<div style="display:flex;justify-content:space-between;gap:16px;line-height:1.9"><span style="color:#789184">请求次数</span><strong style="color:#1b3a30;font-variant-numeric:tabular-nums">${reqText}</strong></div>` +
    tokenRow + hintRow + `</div>`;
}

function renderChart(scrollToLatest = false) {
  if (!chart) return;
  const model = heatmapModel.value;
  if (model.empty) {
    chart.clear();
    return;
  }

  chart.resize();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  chart.setOption({
    animation: !reducedMotion,
    animationDuration: reducedMotion ? 0 : 280,
    textStyle: { fontFamily: 'DM Sans Variable, Microsoft YaHei, sans-serif', color: '#789184' },
    grid: model.grid,
    visualMap: {
      show: false,
      type: 'piecewise',
      dimension: 2,
      pieces: [
        { value: -1, color: INCOMPLETE_TILE.color },
        ...HEATMAP_PALETTE.map((color, level) => ({ value: level, color }))
      ]
    },
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: '#ffffff',
      borderColor: '#dce7e0',
      borderWidth: 1,
      padding: [11, 14],
      extraCssText: 'border-radius: 10px; box-shadow: 0 10px 28px rgba(22, 43, 43, 0.12);',
      textStyle: { color: '#2b4a3e', fontSize: 12 },
      formatter: formatTooltip
    },
    xAxis: {
      type: 'category',
      position: 'top',
      data: model.xAxisData,
      axisLine: { show: false },
      axisTick: { show: false },
      splitArea: { show: false },
      axisLabel: {
        interval: 0,
        color: '#789184',
        fontSize: 11,
        margin: 10
      }
    },
    yAxis: {
      type: 'category',
      inverse: true,
      show: model.showYAxis,
      data: model.yAxisData,
      axisLine: { show: false },
      axisTick: { show: false },
      splitArea: { show: false },
      axisLabel: {
        interval: 0,
        color: '#789184',
        fontSize: 11,
        margin: 10
      }
    },
    series: [{
      name: activeMetric.value === 'quota' ? '消耗额度' : '请求次数',
      type: 'heatmap',
      cursor: granularity.value === 'daily' ? 'pointer' : 'default',
      data: model.data,
      emphasis: {
        itemStyle: {
          borderColor: '#147d70',
          borderWidth: 2,
          shadowBlur: 10,
          shadowColor: 'rgba(20, 125, 112, 0.22)'
        }
      }
    }]
  }, { notMerge: true });

  if (scrollToLatest && model.scrollable && viewportElement.value) {
    viewportElement.value.scrollLeft = viewportElement.value.scrollWidth;
  }
}

watch([heatmapModel], () => nextTick(() => renderChart(false)));
watch([() => props.statistics?.from, () => props.statistics?.to, granularity], () => nextTick(() => renderChart(true)));

onMounted(() => {
  if (viewportElement.value) {
    containerWidth.value = viewportElement.value.clientWidth || 900;
  }
  chart = init(chartElement.value);
  chart.on('click', params => {
    const bucket = params?.data?.bucket;
    if (granularity.value === 'daily' && bucket?.date) {
      emit('update:selectedDate', bucket.date);
    }
  });
  observer = new ResizeObserver(entries => {
    const width = Math.floor(entries[0]?.contentRect?.width || 0);
    if (width > 0 && Math.abs(width - containerWidth.value) > 2) {
      containerWidth.value = width;
    } else {
      chart?.resize();
    }
  });
  if (viewportElement.value) observer.observe(viewportElement.value);
  nextTick(() => renderChart(true));
});

onUnmounted(() => {
  observer?.disconnect();
  chart?.dispose();
  chart = null;
});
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
.usage-chart-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.usage-chart-header h2 { margin: 0; font-size: 15px; font-weight: 600; }
.usage-chart-header p { margin: 7px 0 0; color: #8b9e91; font-size: 11px; }
.usage-chart-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.usage-chart-controls :deep(.el-radio-button__inner) { transition-duration: .1s; }
.usage-chart-summary { display: flex; align-items: flex-end; justify-content: space-between; flex-wrap: wrap; gap: 12px 20px; margin: 20px 0 14px; }
.usage-range-total { display: flex; align-items: baseline; flex-wrap: wrap; gap: 12px; }
.usage-range-total strong { color: #356a50; font-size: 26px; font-weight: 550; letter-spacing: -.7px; font-variant-numeric: tabular-nums; }
.usage-range-total span { color: #8b9e91; font-size: 11px; }
.usage-heatmap-insights { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.usage-insight-pill { display: inline-flex; align-items: center; gap: 4px; padding: 5px 10px; border: 1px solid #e6eee9; border-radius: 8px; background: #f6faf7; color: #6e8679; font-size: 11px; line-height: 1.4; font-variant-numeric: tabular-nums; }
.usage-insight-pill strong { color: #244b3c; font-weight: 600; }
.usage-insight-peak { cursor: pointer; transition: border-color .18s, background-color .18s; }
.usage-insight-peak:hover { border-color: #b7d7c8; background: #ecf6f1; }
.usage-chart-viewport { width: 100%; overflow-x: hidden; padding-bottom: 4px; }
.usage-chart-viewport.is-scrollable { overflow-x: auto; scrollbar-width: thin; }
.usage-chart { min-height: 120px; }
.usage-chart-empty { display: grid; place-items: center; min-height: 168px; border: 1px dashed #e2ebe6; border-radius: 12px; color: #8b9e91; font-size: 12px; background: #fafcfb; }
.usage-chart-footer { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 10px 18px; margin-top: 8px; padding-top: 14px; border-top: 1px solid #edf2ed; color: #8b9e91; font-size: 11px; }
.usage-footer-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.usage-heatmap-legend { display: inline-flex; align-items: center; gap: 5px; }
.usage-legend-label { color: #7f9489; font-size: 11px; }
.usage-legend-swatch { display: inline-block; width: 13px; height: 13px; border-radius: 3px; border: 1px solid rgba(20, 75, 58, 0.08); cursor: default; }
.usage-legend-partial { display: inline-flex; align-items: center; gap: 5px; margin-right: 10px; color: #9c793e; }
.usage-legend-swatch-partial { background: #f6efe0; border-color: #e4cfa6; }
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
  .usage-chart-header { align-items: flex-start; flex-direction: column; gap: 12px; }
  .usage-chart-controls { width: 100%; justify-content: space-between; }
  .usage-chart-summary { margin: 16px 0 12px; }
}
</style>
