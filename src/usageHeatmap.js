const DAY_MS = 86400000;

export const WEEKDAY_LABELS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
export const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'];
export const MONTH_LABELS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

export const HEATMAP_PALETTE = [
  '#f0f1f5', // 0: zero
  '#d6e0ff', // 1: low
  '#9cb4ff', // 2: medium-low
  '#4e73f0', // 3: medium-high
  '#1f3db8'  // 4: peak
];

export const SELECTED_BORDER_COLOR = '#14161c';

export const INCOMPLETE_TILE = {
  color: '#fdf3df',
  textColor: '#9a6412',
  subColor: '#b37b25'
};

export function parseUtcDate(dateStr) {
  const [year, month, day] = dateStr.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

export function formatUtcDate(ms) {
  const date = new Date(ms);
  return (
    date.getUTCFullYear() +
    '-' +
    String(date.getUTCMonth() + 1).padStart(2, '0') +
    '-' +
    String(date.getUTCDate()).padStart(2, '0')
  );
}

// Monday = 0 .. Sunday = 6
export function weekdayIndex(dateStr) {
  return (new Date(parseUtcDate(dateStr)).getUTCDay() + 6) % 7;
}

export function mondayOf(dateStr) {
  return formatUtcDate(parseUtcDate(dateStr) - weekdayIndex(dateStr) * DAY_MS);
}

export function formatCompactMetric(value, metric) {
  if (!Number.isFinite(value)) return '—';
  if (metric !== 'quota') {
    if (value === 0) return '0';
    if (value < 1000) return Math.round(value) + (metric === 'requestCount' ? '次' : '');
    if (value < 10000) return `${(value / 1000).toFixed(1)}k`;
    if (value >= 1e8) return `${(value / 1e8).toFixed(1)}亿`;
    return `${(value / 10000).toFixed(1)}万`;
  }
  if (value === 0) return '$0';
  if (value < 0.01) return '<$0.01';
  if (value < 10) return '$' + value.toFixed(2);
  if (value < 1000) return '$' + value.toFixed(1);
  return '$' + (value / 1000).toFixed(1) + 'k';
}

export function formatLegendValue(value, metric) {
  if (!Number.isFinite(value)) return '—';
  if (metric !== 'quota') return Math.round(value).toLocaleString('zh-CN') + (metric === 'requestCount' ? ' 次' : ' Token');
  if (value === 0) return '$0';
  if (value < 0.01) return '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 9 });
  return '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function quantile(sorted, p) {
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return lower === upper ? sorted[lower] : sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

export function createLevelScale(buckets, metric) {
  const available = bucket => bucket?.complete && Number.isFinite(bucket[metric]);
  const positives = buckets
    .filter(bucket => available(bucket) && bucket[metric] > 0)
    .map(bucket => bucket[metric])
    .sort((left, right) => left - right);

  if (!positives.length) {
    return {
      thresholds: [],
      levelFor(bucket) {
        return available(bucket) ? 0 : -1;
      },
      legend: HEATMAP_PALETTE.map((color, level) => ({
        level,
        color,
        hint: level === 0 ? '无记录 (0)' : '暂无数据'
      }))
    };
  }

  const minPos = positives[0];
  const maxPos = positives[positives.length - 1];

  if (minPos === maxPos) {
    return {
      thresholds: [minPos],
      levelFor(bucket) {
        if (!available(bucket)) return -1;
        return bucket[metric] > 0 ? 3 : 0;
      },
      legend: HEATMAP_PALETTE.map((color, level) => ({
        level,
        color,
        hint: level === 0 ? '0' : level === 3 ? formatLegendValue(minPos, metric) : `基准 ${formatLegendValue(minPos, metric)}`
      }))
    };
  }

  const t1 = quantile(positives, 0.25);
  const t2 = quantile(positives, 0.5);
  const t3 = quantile(positives, 0.75);

  return {
    thresholds: [t1, t2, t3],
    levelFor(bucket) {
      if (!available(bucket)) return -1;
      const val = bucket[metric];
      if (val <= 0) return 0;
      if (val <= t1) return 1;
      if (val <= t2) return 2;
      if (val <= t3) return 3;
      return 4;
    },
    legend: [
      { level: 0, color: HEATMAP_PALETTE[0], hint: '0' },
      { level: 1, color: HEATMAP_PALETTE[1], hint: `≤ ${formatLegendValue(t1, metric)}` },
      { level: 2, color: HEATMAP_PALETTE[2], hint: `${formatLegendValue(t1, metric)} – ${formatLegendValue(t2, metric)}` },
      { level: 3, color: HEATMAP_PALETTE[3], hint: `${formatLegendValue(t2, metric)} – ${formatLegendValue(t3, metric)}` },
      { level: 4, color: HEATMAP_PALETTE[4], hint: `> ${formatLegendValue(t3, metric)}` }
    ]
  };
}

export function tileTextColors(level) {
  if (level === -1) return { primary: INCOMPLETE_TILE.textColor, secondary: INCOMPLETE_TILE.subColor };
  if (level >= 3) return { primary: '#ffffff', secondary: 'rgba(255, 255, 255, 0.82)' };
  if (level >= 1) return { primary: '#1b2b68', secondary: '#45599c' };
  return { primary: '#6f7485', secondary: '#969ba9' };
}

export function computeHeatmapStats(dailyBuckets, metric) {
  const complete = (dailyBuckets || []).filter(bucket => bucket.complete && Number.isFinite(bucket[metric]));
  const totalDays = dailyBuckets?.length || 0;
  const activeDays = complete.filter(bucket => bucket[metric] > 0).length;
  const totalValue = complete.reduce((sum, bucket) => sum + bucket[metric], 0);
  const average = complete.length ? totalValue / complete.length : null;
  let peak = null;
  for (const bucket of complete) {
    if (bucket[metric] > 0 && (!peak || bucket[metric] > peak[metric])) peak = bucket;
  }
  const hasIncomplete = complete.length < totalDays;
  return { totalDays, completeDays: complete.length, activeDays, average, peak, hasIncomplete };
}

function buildDailyCalendarMatrix(buckets, scale, metric, { selectedDate, today, containerWidth }) {
  const startMonday = parseUtcDate(mondayOf(buckets[0].date));
  const endMonday = parseUtcDate(mondayOf(buckets.at(-1).date));
  const weeks = [];
  for (let ms = startMonday; ms <= endMonday; ms += 7 * DAY_MS) weeks.push(formatUtcDate(ms));

  const weekIndexByKey = new Map(weeks.map((week, index) => [week, index]));
  const multiYear = buckets[0].date.slice(0, 4) !== buckets.at(-1).date.slice(0, 4);
  const compact = containerWidth > 0 && containerWidth < 560;
  const rowHeight = compact ? 44 : weeks.length <= 2 ? 62 : weeks.length <= 5 ? 52 : 46;
  const height = Math.max(132, weeks.length * rowHeight + 44);
  const yLabels = weeks.map(week => (multiYear ? week.slice(2).replaceAll('-', '/') : week.slice(5).replace('-', '/')));

  const data = buckets.map(bucket => {
    const col = weekdayIndex(bucket.date);
    const row = weekIndexByKey.get(mondayOf(bucket.date));
    const level = scale.levelFor(bucket);
    const isSelected = bucket.date === selectedDate;
    const isToday = bucket.date === today;
    const colors = tileTextColors(level);
    const dateLabel = compact
      ? String(Number(bucket.date.slice(8)))
      : isToday ? `${bucket.date.slice(5)} · 今` : bucket.date.slice(5);
    const valueLabel = bucket.complete ? formatCompactMetric(bucket[metric], metric) : '部分';

    return {
      value: [col, row, level],
      bucket,
      level,
      itemStyle: {
        borderRadius: compact ? 5 : 7,
        borderColor: isSelected ? SELECTED_BORDER_COLOR : '#ffffff',
        borderWidth: isSelected ? 2 : compact ? 3 : 4
      },
      label: {
        show: true,
        formatter: compact ? `{date|${dateLabel}}\n{val|${valueLabel}}` : `{date|${dateLabel}}\n{val|${valueLabel}}`,
        rich: {
          date: {
            color: colors.secondary,
            fontSize: compact ? 9 : 10,
            lineHeight: compact ? 13 : 15,
            fontWeight: isSelected || isToday ? 600 : 400
          },
          val: {
            color: colors.primary,
            fontSize: compact ? 10 : 12,
            lineHeight: compact ? 14 : 17,
            fontWeight: level >= 2 ? 600 : 500
          }
        }
      }
    };
  });

  return {
    mode: 'daily-calendar',
    scrollable: false,
    canvasWidth: null,
    height,
    xAxisData: compact ? WEEKDAY_SHORT : WEEKDAY_LABELS,
    yAxisData: yLabels,
    showYAxis: true,
    grid: { top: 30, right: 6, bottom: 8, left: multiYear ? 62 : 48 },
    data
  };
}

function buildDailyContributionMap(buckets, scale, metric, { selectedDate, today, containerWidth }) {
  const startMonday = parseUtcDate(mondayOf(buckets[0].date));
  const endMonday = parseUtcDate(mondayOf(buckets.at(-1).date));
  const weeks = [];
  for (let ms = startMonday; ms <= endMonday; ms += 7 * DAY_MS) weeks.push(formatUtcDate(ms));

  const weekIndexByKey = new Map(weeks.map((week, index) => [week, index]));
  const compact = containerWidth > 0 && containerWidth < 600;
  const leftPad = compact ? 26 : 38;
  const rightPad = 10;
  const availableWidth = Math.max(280, (containerWidth || 900) - leftPad - rightPad);

  const rawCell = Math.floor(availableWidth / weeks.length);
  const cellWidth = weeks.length <= 20
    ? Math.min(44, Math.max(16, rawCell))
    : Math.min(24, Math.max(15, rawCell));
  const cellHeight = weeks.length <= 20
    ? Math.min(30, Math.max(16, Math.round(cellWidth * 0.72)))
    : cellWidth;

  const neededWidth = weeks.length * cellWidth + leftPad + rightPad;
  const scrollable = containerWidth > 0 && neededWidth > containerWidth + 2;
  const canvasWidth = scrollable ? neededWidth : Math.min(containerWidth || neededWidth, neededWidth);
  const height = 7 * cellHeight + 36;

  // Build non-overlapping month labels along top axis
  const firstMonthYear = buckets[0].date.slice(0, 4);
  const lastMonthYear = buckets.at(-1).date.slice(0, 4);
  const multiYear = firstMonthYear !== lastMonthYear;
  const monthLabels = weeks.map(() => '');
  let lastLabeledMonth = '';
  let lastLabeledCol = -3;

  for (const bucket of buckets) {
    const monthKey = bucket.date.slice(0, 7);
    if (monthKey === lastLabeledMonth) continue;
    const col = weekIndexByKey.get(mondayOf(bucket.date));
    const dayNum = Number(bucket.date.slice(8));
    if (lastLabeledMonth === '' && dayNum > 15) {
      lastLabeledMonth = monthKey;
      continue;
    }
    if (dayNum <= 7 || lastLabeledMonth === '') {
      if (col - lastLabeledCol >= 2) {
        const monthNum = Number(monthKey.slice(5, 7));
        const yearNum = monthKey.slice(2, 4);
        monthLabels[col] = multiYear && (monthNum === 1 || lastLabeledCol < 0)
          ? `'${yearNum}/${monthNum}月`
          : `${monthNum}月`;
        lastLabeledCol = col;
      }
      lastLabeledMonth = monthKey;
    }
  }

  const showDayNum = cellWidth >= 26 && cellHeight >= 22;
  const gap = cellWidth >= 22 ? 3 : 2;
  const radius = cellWidth >= 22 ? 4 : 3;

  const data = buckets.map(bucket => {
    const col = weekIndexByKey.get(mondayOf(bucket.date));
    const row = weekdayIndex(bucket.date);
    const level = scale.levelFor(bucket);
    const isSelected = bucket.date === selectedDate;
    const isToday = bucket.date === today;
    const colors = tileTextColors(level);

    return {
      value: [col, row, level],
      bucket,
      level,
      itemStyle: {
        borderRadius: radius,
        borderColor: isSelected ? SELECTED_BORDER_COLOR : '#ffffff',
        borderWidth: isSelected ? 2 : gap
      },
      label: showDayNum
        ? {
            show: true,
            formatter: String(Number(bucket.date.slice(8))),
            color: colors.primary,
            fontSize: 10,
            fontWeight: isSelected || isToday ? 600 : 400
          }
        : { show: false }
    };
  });

  return {
    mode: 'daily-contribution',
    scrollable,
    canvasWidth: scrollable ? neededWidth : Math.max(canvasWidth, Math.min(containerWidth || neededWidth, neededWidth)),
    height,
    xAxisData: monthLabels,
    yAxisData: compact ? WEEKDAY_SHORT : WEEKDAY_LABELS,
    showYAxis: true,
    grid: { top: 26, right: rightPad, bottom: 8, left: leftPad },
    data
  };
}

function buildWeeklyHeatmap(buckets, scale, metric, { containerWidth }) {
  const compact = containerWidth > 0 && containerWidth < 600;

  if (buckets.length <= 10) {
    const xAxisData = buckets.map(bucket =>
      bucket.from === bucket.to ? bucket.from.slice(5) : `${bucket.from.slice(5)}~${bucket.to.slice(5)}`
    );
    const data = buckets.map((bucket, col) => {
      const level = scale.levelFor(bucket);
      const colors = tileTextColors(level);
      const valueLabel = bucket.complete ? formatCompactMetric(bucket[metric], metric) : '部分';
      const subLabel = bucket.complete
        ? (metric === 'quota' ? `${bucket.requestCount}次` : formatCompactMetric(bucket.quota, 'quota'))
        : '数据未全';

      return {
        value: [col, 0, level],
        bucket,
        level,
        itemStyle: {
          borderRadius: 9,
          borderColor: '#ffffff',
          borderWidth: 4
        },
        label: {
          show: true,
          formatter: compact ? `{val|${valueLabel}}` : `{val|${valueLabel}}\n{sub|${subLabel}}`,
          rich: {
            val: { color: colors.primary, fontSize: compact ? 11 : 14, lineHeight: 20, fontWeight: 600 },
            sub: { color: colors.secondary, fontSize: 11, lineHeight: 16 }
          }
        }
      };
    });

    const minColWidth = compact ? 74 : 96;
    const neededWidth = buckets.length * minColWidth + 20;
    const scrollable = containerWidth > 0 && neededWidth > containerWidth + 2;

    return {
      mode: 'weekly-strip',
      scrollable,
      canvasWidth: scrollable ? neededWidth : null,
      height: 128,
      xAxisData,
      yAxisData: ['周汇总'],
      showYAxis: false,
      grid: { top: 30, right: 8, bottom: 10, left: 8 },
      data
    };
  }

  // Month × Week-of-Month matrix
  const monthBuckets = new Map();
  for (const bucket of buckets) {
    const monthKey = bucket.date.slice(0, 7);
    if (!monthBuckets.has(monthKey)) monthBuckets.set(monthKey, []);
    monthBuckets.get(monthKey).push(bucket);
  }
  const months = [...monthBuckets.keys()].sort();
  const maxWeeksInMonth = Math.max(...[...monthBuckets.values()].map(list => list.length));
  const multiYear = months[0].slice(0, 4) !== months.at(-1).slice(0, 4);
  const xAxisData = months.map((monthKey, idx) => {
    const monthNum = Number(monthKey.slice(5, 7));
    if (multiYear && (idx === 0 || monthNum === 1)) return `'${monthKey.slice(2, 4)}/${monthNum}月`;
    return `${monthNum}月`;
  });
  const yAxisData = Array.from({ length: maxWeeksInMonth }, (_, idx) => `第${idx + 1}周`);

  const leftPad = 48;
  const rightPad = 10;
  const minColWidth = compact ? 52 : 62;
  const neededWidth = months.length * minColWidth + leftPad + rightPad;
  const scrollable = containerWidth > 0 && neededWidth > containerWidth + 2;
  const effectiveColWidth = scrollable
    ? minColWidth
    : Math.floor(Math.max(280, (containerWidth || 900) - leftPad - rightPad) / months.length);
  const showLabel = effectiveColWidth >= 46;

  const data = [];
  months.forEach((monthKey, col) => {
    monthBuckets.get(monthKey).forEach((bucket, row) => {
      const level = scale.levelFor(bucket);
      const colors = tileTextColors(level);
      const valueLabel = bucket.complete ? formatCompactMetric(bucket[metric], metric) : '部分';
      data.push({
        value: [col, row, level],
        bucket,
        level,
        itemStyle: {
          borderRadius: 6,
          borderColor: '#ffffff',
          borderWidth: 3
        },
        label: showLabel
          ? {
              show: true,
              formatter: valueLabel,
              color: colors.primary,
              fontSize: effectiveColWidth >= 66 ? 11 : 10,
              fontWeight: level >= 2 ? 600 : 500
            }
          : { show: false }
      });
    });
  });

  return {
    mode: 'weekly-matrix',
    scrollable,
    canvasWidth: scrollable ? neededWidth : null,
    height: Math.max(190, maxWeeksInMonth * 42 + 38),
    xAxisData,
    yAxisData,
    showYAxis: true,
    grid: { top: 28, right: rightPad, bottom: 8, left: leftPad },
    data
  };
}

function buildMonthlyHeatmap(buckets, scale, metric, { containerWidth }) {
  const compact = containerWidth > 0 && containerWidth < 600;

  if (buckets.length <= 6) {
    const xAxisData = buckets.map(bucket => bucket.date.slice(0, 7));
    const data = buckets.map((bucket, col) => {
      const level = scale.levelFor(bucket);
      const colors = tileTextColors(level);
      const valueLabel = bucket.complete ? formatCompactMetric(bucket[metric], metric) : '部分';
      const subLabel = bucket.complete
        ? (metric === 'quota' ? `${bucket.requestCount.toLocaleString('zh-CN')} 次请求` : formatCompactMetric(bucket.quota, 'quota'))
        : '数据未全';

      return {
        value: [col, 0, level],
        bucket,
        level,
        itemStyle: {
          borderRadius: 10,
          borderColor: '#ffffff',
          borderWidth: 5
        },
        label: {
          show: true,
          formatter: `{val|${valueLabel}}\n{sub|${subLabel}}`,
          rich: {
            val: { color: colors.primary, fontSize: compact ? 13 : 16, lineHeight: 22, fontWeight: 600 },
            sub: { color: colors.secondary, fontSize: 11, lineHeight: 16 }
          }
        }
      };
    });

    return {
      mode: 'monthly-strip',
      scrollable: false,
      canvasWidth: null,
      height: 136,
      xAxisData,
      yAxisData: ['月汇总'],
      showYAxis: false,
      grid: { top: 30, right: 8, bottom: 10, left: 8 },
      data
    };
  }

  // Year × Month (1月..12月) Matrix
  const years = [...new Set(buckets.map(bucket => bucket.date.slice(0, 4)))].sort();
  const yearIndex = new Map(years.map((year, idx) => [year, idx]));
  const leftPad = 48;
  const rightPad = 10;
  const minColWidth = compact ? 50 : 62;
  const neededWidth = 12 * minColWidth + leftPad + rightPad;
  const scrollable = containerWidth > 0 && neededWidth > containerWidth + 2;

  const data = buckets.map(bucket => {
    const col = Number(bucket.date.slice(5, 7)) - 1;
    const row = yearIndex.get(bucket.date.slice(0, 4));
    const level = scale.levelFor(bucket);
    const colors = tileTextColors(level);
    const valueLabel = bucket.complete ? formatCompactMetric(bucket[metric], metric) : '部分';

    return {
      value: [col, row, level],
      bucket,
      level,
      itemStyle: {
        borderRadius: 7,
        borderColor: '#ffffff',
        borderWidth: 3
      },
      label: {
        show: true,
        formatter: valueLabel,
        color: colors.primary,
        fontSize: compact ? 10 : 11,
        fontWeight: level >= 2 ? 600 : 500
      }
    };
  });

  return {
    mode: 'monthly-matrix',
    scrollable,
    canvasWidth: scrollable ? neededWidth : null,
    height: Math.max(148, years.length * 52 + 40),
    xAxisData: MONTH_LABELS,
    yAxisData: years,
    showYAxis: true,
    grid: { top: 28, right: rightPad, bottom: 8, left: leftPad },
    data
  };
}

export function buildHeatmapModel({ buckets, granularity = 'daily', metric = 'quota', selectedDate = '', today = '', containerWidth = 900 }) {
  const safeBuckets = Array.isArray(buckets) ? buckets : [];
  const scale = createLevelScale(safeBuckets, metric);
  if (!safeBuckets.length) {
    return {
      empty: true,
      scale,
      mode: 'empty',
      scrollable: false,
      canvasWidth: null,
      height: 180,
      xAxisData: [],
      yAxisData: [],
      showYAxis: false,
      grid: { top: 24, right: 8, bottom: 8, left: 8 },
      data: []
    };
  }

  let layout;
  if (granularity === 'weekly') {
    layout = buildWeeklyHeatmap(safeBuckets, scale, metric, { containerWidth });
  } else if (granularity === 'monthly') {
    layout = buildMonthlyHeatmap(safeBuckets, scale, metric, { containerWidth });
  } else {
    const startMonday = parseUtcDate(mondayOf(safeBuckets[0].date));
    const endMonday = parseUtcDate(mondayOf(safeBuckets.at(-1).date));
    const weekCount = Math.round((endMonday - startMonday) / (7 * DAY_MS)) + 1;
    layout = weekCount <= 9
      ? buildDailyCalendarMatrix(safeBuckets, scale, metric, { selectedDate, today, containerWidth })
      : buildDailyContributionMap(safeBuckets, scale, metric, { selectedDate, today, containerWidth });
  }

  return { empty: false, scale, ...layout };
}
