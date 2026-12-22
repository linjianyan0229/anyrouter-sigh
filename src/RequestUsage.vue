<template>
  <section class="usage-section" aria-label="额度消耗统计">
    <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="usage-alert" />
    <el-alert v-else-if="statistics?.partial" type="warning" show-icon :closable="false" class="usage-alert">
      <template #title>部分账号的消耗统计需要重新读取</template>
      <p v-for="issue in statistics.issues" :key="issue.accountId">
        {{ issue.accountName }} · {{ issue.error }}
        <el-button v-if="issue.diagnostic?.kind === 'captcha'" tag="a" :href="issue.diagnostic.manualVerificationUrl" target="_blank" rel="noopener noreferrer" text type="primary">打开站点手动验证</el-button>
      </p>
      <p v-if="!statistics.issues.length">所选日期还有未获取的记录，已获取数据按账号显示。</p>
    </el-alert>

    <!-- ASYMMETRIC HEATMAP-FIRST WORKSPACE -->
    <div class="usage-workspace">
      <el-card class="usage-chart-card" shadow="never" v-loading="loading">
        <div class="usage-chart-header">
          <div>
            <h2>消耗热力图</h2>
            <p>{{ statistics ? statistics.from + ' 至 ' + statistics.to : '所选日期范围' }} · 北京时间</p>
          </div>
          <div class="usage-chart-controls">
            <el-radio-group v-model="activeMetric" size="small" aria-label="热力图指标">
              <el-radio-button v-for="(label, key) in metricLabels" :key="key" :value="key">{{ label }}</el-radio-button>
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
            <strong>{{ metricValue(statistics?.summary.range) }}</strong>
            <span>范围{{ metricLabels[activeMetric] }} · {{ secondaryValue(statistics?.summary.range) }}</span>
          </div>
          <div v-if="statistics" class="usage-heatmap-insights">
            <span class="usage-insight-pill">活跃 <strong>{{ heatmapStats.activeDays }}</strong> / {{ heatmapStats.totalDays }} 天</span>
            <span class="usage-insight-pill">日均 <strong>{{ activeMetric === 'quota' ? formatLegendValue(heatmapStats.average, 'quota') : formatAvgCount(heatmapStats.average) }}</strong></span>
            <button v-if="heatmapStats.peak" type="button" class="usage-insight-pill usage-insight-peak" @click="$emit('update:selectedDate', heatmapStats.peak.date)">
              峰值 <strong>{{ heatmapStats.peak.date.slice(5) }}</strong> · {{ formatCompactMetric(heatmapStats.peak[activeMetric], activeMetric) }}
            </button>
          </div>
        </div>

        <p v-if="hasPartialTokens" class="usage-coverage">部分站点或日期未提供{{ metricLabels[activeMetric] }}，仅汇总已返回的数值，缺失项显示为「—」。</p>
        <div ref="viewportElement" class="usage-chart-viewport" :class="{ 'is-scrollable': heatmapModel.scrollable }">
          <div v-if="heatmapModel.empty && !loading" class="usage-chart-empty">暂无该时间范围的统计数据</div>
          <div v-show="!heatmapModel.empty || loading" ref="chartElement" class="usage-chart" :style="chartStyle" role="img" :aria-label="chartDescription"></div>
        </div>

        <div class="usage-chart-footer">
          <div class="usage-footer-meta">
            <span>{{ granularity === 'daily' ? '点击热力格子可联动右侧指定日期，每周从周一开始' : '按消费请求记录累计，每周从周一开始' }}</span>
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

      <!-- RIGHT VERTICAL METRIC RAIL -->
      <aside class="usage-side-rail" v-loading="loading">
        <article class="usage-selected-card">
          <div class="usage-selected-top">
            <span class="usage-selected-label"><el-icon><Calendar /></el-icon>指定日期{{ metricLabels[activeMetric] }}</span>
            <span class="usage-selected-chip">{{ selectedDate }}</span>
          </div>
          <strong class="usage-selected-value">{{ metricValue(statistics?.summary.selected) }}</strong>
          <div class="usage-selected-sub">{{ secondaryValue(statistics?.summary.selected) }}</div>
          <div class="usage-selected-actions">
            <el-date-picker
              :model-value="selectedDate"
              type="date"
              value-format="YYYY-MM-DD"
              :clearable="false"
              :disabled-date="futureDate"
              size="small"
              aria-label="选择消耗统计日期"
              @update:model-value="$emit('update:selectedDate', $event)"
            />
            <el-button type="primary" plain size="small" @click="$emit('view-day', selectedDate)">当天请求</el-button>
          </div>
        </article>

        <article class="usage-periods-card">
          <div class="usage-periods-title">
            <span>周期累计 · {{ metricLabels[activeMetric] }}</span>
            <el-icon><Coin /></el-icon>
          </div>
          <div class="usage-period-list">
            <div v-for="period in periods" :key="period.key" class="usage-period-row" :class="{ 'is-today': period.key === 'today' }">
              <div class="usage-period-left">
                <strong>{{ period.label }}</strong>
                <span>{{ period.range }}</span>
              </div>
              <div class="usage-period-right">
                <strong>{{ metricValue(statistics?.summary[period.key]) }}</strong>
                <span>{{ secondaryValue(statistics?.summary[period.key]) }}</span>
              </div>
            </div>
          </div>
        </article>
      </aside>
    </div>

    <el-card v-if="statistics?.accounts.length" class="table-card usage-accounts-card" shadow="never" v-loading="loading">
      <div class="table-topline">
        <h2>账号消耗对比 · {{ metricLabels[activeMetric] }}</h2>
        <span>{{ statistics.accounts.length }} 个账号 · {{ isMobile ? '点击卡片可下钻至单账号' : '点击行可下钻至单账号' }}</span>
      </div>
      <div v-if="isMobile" class="usage-account-mobile-list">
        <button v-for="row in statistics.accounts" :key="row.accountId" type="button" class="usage-account-mobile-card" @click="$emit('select-account', row.accountId)">
          <span class="usage-account-mobile-head">
            <strong>{{ row.accountName }}</strong>
            <el-tag size="small" :type="accountComplete(row) ? 'success' : 'warning'" effect="light" round>{{ accountComplete(row) ? '完整' : '部分' }}</el-tag>
          </span>
          <span class="usage-account-mobile-values">
            <span><small>今日</small><strong>{{ metricValue(row.today) }}</strong></span>
            <span><small>本周</small><strong>{{ metricValue(row.week) }}</strong></span>
            <span><small>本月</small><strong>{{ metricValue(row.month) }}</strong></span>
            <span><small>所选日期 · {{ selectedDate }}</small><strong>{{ metricValue(row.selected) }}</strong></span>
          </span>
          <span class="usage-account-mobile-range"><span>所选范围</span><strong>{{ metricValue(row.range) }}</strong></span>
          <span class="usage-mini-bar"><i :style="{ width: rangeSharePercent(row.range[activeMetric]) + '%' }"></i></span>
        </button>
      </div>
      <el-table v-else :data="statistics.accounts" stripe class="usage-account-table" @row-click="row => $emit('select-account', row.accountId)">
        <el-table-column prop="accountName" label="账号" min-width="140" show-overflow-tooltip />
        <el-table-column v-for="period in periods" :key="period.key" :label="period.label" min-width="135" align="right">
          <template #default="{ row }">{{ metricValue(row[period.key]) }}</template>
        </el-table-column>
        <el-table-column :label="selectedDate" min-width="135" align="right"><template #default="{ row }">{{ metricValue(row.selected) }}</template></el-table-column>
        <el-table-column label="所选范围" min-width="155" align="right">
          <template #default="{ row }">
            <div class="usage-range-cell">
              <strong class="usage-row-total">{{ metricValue(row.range) }}</strong>
              <span class="usage-mini-bar"><i :style="{ width: rangeSharePercent(row.range[activeMetric]) + '%' }"></i></span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100" align="right">
          <template #default="{ row }">
            <el-tag size="small" :type="accountComplete(row) ? 'success' : 'warning'" effect="light" round>{{ accountComplete(row) ? '完整' : '部分' }}</el-tag>
          </template>
        </el-table-column>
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

const props = defineProps({ statistics: Object, loading: Boolean, error: String, selectedDate: String, isMobile: Boolean });
const emit = defineEmits(['update:selectedDate', 'view-day', 'select-account']);

const granularity = ref('daily');
const metricLabels = { quota: '消耗额度', requestCount: '请求次数', promptTokens: '输入 Token', completionTokens: '输出 Token' };
const activeMetric = ref('quota');
const viewportElement = ref(null);
const chartElement = ref(null);
const containerWidth = ref(780);
let chart;
let observer;

const periods = computed(() => [
  { key: 'today', label: '今日', range: props.statistics?.today || '今天' },
  { key: 'week', label: '本周', range: props.statistics ? props.statistics.weekStart + ' 起' : '周一至今天' },
  { key: 'month', label: '本月', range: props.statistics?.today.slice(0, 7) || '本月' }
]);

const lastUpdated = computed(() => {
  const timestamps = props.statistics?.accounts.map(account => account.updatedAt).filter(Boolean).sort();
  return timestamps?.length ? new Date(timestamps[0]).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '';
});

const currentBuckets = computed(() => props.statistics?.series?.[granularity.value] || []);
const heatmapStats = computed(() => computeHeatmapStats(props.statistics?.series?.daily || [], activeMetric.value));
const hasIncompleteInView = computed(() => currentBuckets.value.some(bucket => !bucket.complete || !Number.isFinite(bucket[activeMetric.value])));
const hasPartialTokens = computed(() => Object.values(props.statistics?.summary || {}).some(period => period[activeMetric.value + 'Partial']));

const maxAccountRange = computed(() => {
  const values = (props.statistics?.accounts || []).map(row => row.range[activeMetric.value] || 0);
  return Math.max(0, ...values);
});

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
  ? `${props.statistics.from} 至 ${props.statistics.to} ${metricLabels[activeMetric.value]}热力图，合计 ${metricValue(props.statistics.summary.range)}`
  : '额度消耗热力图，等待数据');

function rangeSharePercent(value) {
  if (!Number.isFinite(value) || value <= 0 || maxAccountRange.value <= 0) return 0;
  return Math.max(4, Math.round((value / maxAccountRange.value) * 100));
}
function currency(value) {
  return Number.isFinite(value) ? '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 9 }) : '—';
}
function count(value) {
  return Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—';
}
function metricValue(period) {
  const value = period?.[activeMetric.value];
  if (activeMetric.value === 'quota') return currency(value);
  if (!Number.isFinite(value)) return '—';
  return count(value) + (activeMetric.value === 'requestCount' ? ' 次' : '');
}
function secondaryValue(period) {
  return activeMetric.value === 'quota' ? count(period?.requestCount) + ' 次请求' : '消耗 ' + currency(period?.quota);
}
function formatAvgCount(value) {
  if (!Number.isFinite(value)) return '—';
  return (value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString('zh-CN')) + (activeMetric.value === 'requestCount' ? ' 次' : ' Token');
}
function futureDate(value) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
  const date = value.getFullYear() + '-' + String(value.getMonth() + 1).padStart(2, '0') + '-' + String(value.getDate()).padStart(2, '0');
  return date > today;
}
function accountComplete(row) {
  return ['today', 'week', 'month', 'selected', 'range'].every(key => row[key].complete && !row[key][activeMetric.value + 'Partial']) &&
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

  const statusBadge = bucket.complete && !bucket[activeMetric.value + 'Partial']
    ? ''
    : '<span style="padding:1px 6px;border-radius:4px;background:#fef6e6;color:#b36b0c;font-size:11px;font-weight:500">部分数据</span>';
  const quotaText = bucket.complete ? currency(bucket.quota) : '部分数据';
  const reqText = Number.isFinite(bucket.requestCount) ? `${count(bucket.requestCount)} 次` : '—';

  let tokenRow = '';
  if (Number.isFinite(bucket.promptTokens) || Number.isFinite(bucket.completionTokens)) {
    const promptText = Number.isFinite(bucket.promptTokens) ? count(bucket.promptTokens) : '—';
    const completionText = Number.isFinite(bucket.completionTokens) ? count(bucket.completionTokens) : '—';
    tokenRow = `<div style="display:flex;justify-content:space-between;gap:16px;line-height:1.9"><span style="color:#6e7280">Token</span><span style="color:#3d414e">输入 ${promptText} / 输出 ${completionText}</span></div>`;
  }

  const hintRow = isDaily
    ? '<div style="margin-top:6px;padding-top:6px;border-top:1px solid #eeece6;color:#969aa8;font-size:11px">点击切换为指定日期</div>'
    : '';

  return `<div style="min-width:176px">` +
    `<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:6px">` +
    `<strong style="color:#14161c;font-size:13px">${title}</strong>${statusBadge}</div>` +
    `<div style="display:flex;justify-content:space-between;gap:16px;line-height:1.9"><span style="color:#6e7280">消耗额度</span><strong style="color:#14161c;font-variant-numeric:tabular-nums">${quotaText}</strong></div>` +
    `<div style="display:flex;justify-content:space-between;gap:16px;line-height:1.9"><span style="color:#6e7280">请求次数</span><strong style="color:#14161c;font-variant-numeric:tabular-nums">${reqText}</strong></div>` +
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
    animationDuration: reducedMotion ? 0 : 260,
    textStyle: { fontFamily: 'DM Sans Variable, PingFang SC, Microsoft YaHei, sans-serif', color: '#6e7280' },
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
      borderColor: '#e6e4de',
      borderWidth: 1,
      padding: [11, 14],
      extraCssText: 'border-radius: 12px; box-shadow: 0 12px 30px rgba(18, 21, 31, 0.14);',
      textStyle: { color: '#14161c', fontSize: 12 },
      formatter: formatTooltip
    },
    xAxis: {
      type: 'category',
      position: 'top',
      data: model.xAxisData,
      axisLine: { show: false },
      axisTick: { show: false },
      splitArea: { show: false },
      axisLabel: { interval: 0, color: '#6e7280', fontSize: 11, margin: 10 }
    },
    yAxis: {
      type: 'category',
      inverse: true,
      show: model.showYAxis,
      data: model.yAxisData,
      axisLine: { show: false },
      axisTick: { show: false },
      splitArea: { show: false },
      axisLabel: { interval: 0, color: '#6e7280', fontSize: 11, margin: 10 }
    },
    series: [{
      name: metricLabels[activeMetric.value],
      type: 'heatmap',
      cursor: granularity.value === 'daily' ? 'pointer' : 'default',
      data: model.data,
      emphasis: {
        itemStyle: {
          borderColor: '#2f54eb',
          borderWidth: 2,
          shadowBlur: 12,
          shadowColor: 'rgba(47, 84, 235, 0.25)'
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
  if (viewportElement.value) containerWidth.value = viewportElement.value.clientWidth || 780;
  chart = init(chartElement.value);
  chart.on('click', params => {
    const bucket = params?.data?.bucket;
    if (granularity.value === 'daily' && bucket?.date) emit('update:selectedDate', bucket.date);
  });
  observer = new ResizeObserver(entries => {
    const width = Math.floor(entries[0]?.contentRect?.width || 0);
    if (width > 0 && Math.abs(width - containerWidth.value) > 2) containerWidth.value = width;
    else chart?.resize();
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
.usage-section { display: grid; gap: 18px; margin-bottom: 20px; }
.usage-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 310px;
  gap: 18px;
  align-items: start;
}
.usage-chart-card { border: 1px solid var(--line) !important; border-radius: 18px !important; background: var(--surface); }
.usage-chart-card :deep(.el-card__body) { padding: 22px 24px 18px; }
.usage-chart-header { display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.usage-chart-header h2 { margin: 0; font-size: 16px; font-weight: 700; letter-spacing: -.3px; color: var(--ink); }
.usage-chart-header p { margin: 5px 0 0; color: var(--muted); font-size: 11px; }
.usage-chart-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.usage-chart-controls :deep(.el-radio-button__inner) { transition-duration: .1s; }
.usage-coverage { margin: 0 0 10px; font-size: 12px; color: var(--amber); }

.usage-chart-summary { display: flex; align-items: flex-end; justify-content: space-between; flex-wrap: wrap; gap: 12px 18px; margin: 18px 0 14px; }
.usage-range-total { display: flex; align-items: baseline; flex-wrap: wrap; gap: 10px; }
.usage-range-total strong { color: var(--ink); font-size: 26px; font-weight: 700; letter-spacing: -.8px; font-variant-numeric: tabular-nums; }
.usage-range-total span { color: var(--muted); font-size: 12px; }
.usage-heatmap-insights { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.usage-insight-pill { display: inline-flex; align-items: center; gap: 4px; padding: 5px 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--surface-soft); color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; }
.usage-insight-pill strong { color: var(--ink); font-weight: 600; }
.usage-insight-peak { cursor: pointer; transition: border-color .15s, background-color .15s; }
.usage-insight-peak:hover { border-color: var(--accent-border); background: var(--accent-soft); color: var(--accent); }
.usage-insight-peak:hover strong { color: var(--accent); }

.usage-chart-viewport { width: 100%; overflow-x: hidden; padding-bottom: 4px; }
.usage-chart-viewport.is-scrollable { overflow-x: auto; scrollbar-width: thin; }
.usage-chart { min-height: 120px; }
.usage-chart-empty { display: grid; place-items: center; min-height: 168px; border: 1px dashed var(--line-strong); border-radius: 12px; color: var(--muted); font-size: 12px; background: var(--surface-soft); }

.usage-chart-footer { display: flex; align-items: center; flex-wrap: wrap; justify-content: space-between; gap: 10px 16px; margin-top: 8px; padding-top: 14px; border-top: 1px solid #f0eee9; color: var(--subtle); font-size: 11px; }
.usage-footer-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.usage-heatmap-legend { display: inline-flex; align-items: center; gap: 5px; }
.usage-legend-label { color: var(--muted); font-size: 11px; }
.usage-legend-swatch { display: inline-block; width: 13px; height: 13px; border-radius: 3px; border: 1px solid rgba(20, 22, 28, 0.08); cursor: default; }
.usage-legend-partial { display: inline-flex; align-items: center; gap: 5px; margin-right: 10px; color: var(--amber); }
.usage-legend-swatch-partial { background: #fdf3df; border-color: #ecd29d; }

/* Right Rail */
.usage-side-rail { display: grid; gap: 16px; }
.usage-selected-card {
  padding: 20px 22px;
  border: 1px solid var(--accent-border);
  border-radius: 18px;
  background: linear-gradient(155deg, #ffffff 45%, #eef2ff 100%);
}
.usage-selected-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.usage-selected-label { display: inline-flex; align-items: center; gap: 6px; color: var(--accent); font-size: 12px; font-weight: 600; }
.usage-selected-chip { padding: 3px 8px; border-radius: 6px; background: #ffffff; border: 1px solid var(--accent-border); color: var(--ink-soft); font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums; }
.usage-selected-value { display: block; margin-top: 14px; font-size: 28px; font-weight: 700; letter-spacing: -1px; color: var(--ink); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.usage-selected-sub { margin-top: 4px; color: var(--muted); font-size: 12px; }
.usage-selected-actions { display: flex; align-items: center; gap: 8px; margin-top: 16px; }
.usage-selected-actions :deep(.el-date-editor) { flex: 1; min-width: 0; width: auto; }

.usage-periods-card {
  padding: 18px 20px;
  border: 1px solid var(--line);
  border-radius: 18px;
  background: var(--surface);
}
.usage-periods-title { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; color: var(--muted); font-size: 12px; font-weight: 600; }
.usage-period-list { display: grid; gap: 10px; }
.usage-period-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 13px;
  border: 1px solid #efede7;
  border-radius: 12px;
  background: var(--surface-soft);
}
.usage-period-row.is-today { border-color: var(--obsidian); background: var(--obsidian); color: #ffffff; }
.usage-period-left strong, .usage-period-right strong { display: block; font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums; }
.usage-period-left span, .usage-period-right span { display: block; margin-top: 3px; font-size: 11px; color: var(--muted); }
.usage-period-right { text-align: right; }
.usage-period-row.is-today .usage-period-left span,
.usage-period-row.is-today .usage-period-right span { color: #9ea8c3; }

.usage-accounts-card { margin-bottom: 0; }
.usage-account-mobile-list { display: grid; gap: 10px; padding-bottom: 12px; }
.usage-account-mobile-card { display: grid; gap: 12px; width: 100%; padding: 14px; border: 1px solid var(--line); border-radius: 13px; background: var(--surface-soft); color: var(--ink); text-align: left; cursor: pointer; }
.usage-account-mobile-head, .usage-account-mobile-range { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.usage-account-mobile-head > strong { min-width: 0; overflow-wrap: anywhere; font-size: 13px; }
.usage-account-mobile-values { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.usage-account-mobile-values > span { display: grid; gap: 3px; min-width: 0; }
.usage-account-mobile-values small, .usage-account-mobile-range > span { color: var(--muted); font-size: 10px; }
.usage-account-mobile-values strong, .usage-account-mobile-range strong { overflow-wrap: anywhere; font-size: 12px; font-variant-numeric: tabular-nums; }
.usage-account-mobile-range strong { color: var(--accent); }
.usage-account-table :deep(.el-table__row) { cursor: pointer; }
.usage-range-cell { display: inline-flex; flex-direction: column; align-items: flex-end; gap: 5px; width: 100%; }
.usage-row-total { color: var(--accent); font-weight: 700; }
.usage-mini-bar { display: block; width: 88px; height: 4px; border-radius: 999px; background: #eeece6; overflow: hidden; }
.usage-mini-bar i { display: block; height: 100%; border-radius: 999px; background: var(--accent); }
.usage-alert p { margin: 6px 0 0; font-size: 12px; }

@media (max-width: 1120px) {
  .usage-workspace { grid-template-columns: minmax(0, 1fr); }
  .usage-side-rail { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 720px) {
  .usage-side-rail { grid-template-columns: minmax(0, 1fr); }
  .usage-chart-card :deep(.el-card__body) { padding: 18px 14px 16px; }
  .usage-chart-controls { width: 100%; justify-content: space-between; }
  .usage-chart-controls :deep(.el-radio-button__inner) { padding-inline: 6px; }
}
</style>
