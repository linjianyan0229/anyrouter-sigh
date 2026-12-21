import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SELECTED_BORDER_COLOR,
  buildHeatmapModel,
  computeHeatmapStats,
  createLevelScale,
  formatCompactMetric,
  formatLegendValue,
  mondayOf,
  weekdayIndex
} from './usageHeatmap.js';

function makeDailyBuckets(from, count, generator = index => ({ quota: index * 1.5, requestCount: index * 10 })) {
  const [y, m, d] = from.split('-').map(Number);
  const start = Date.UTC(y, m - 1, d);
  return Array.from({ length: count }, (_, index) => {
    const dt = new Date(start + index * 86400000);
    const date = dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '-' + String(dt.getUTCDate()).padStart(2, '0');
    const values = generator(index, date);
    return {
      date,
      from: date,
      to: date,
      quota: values.quota ?? 0,
      requestCount: values.requestCount ?? 0,
      promptTokens: values.promptTokens ?? null,
      completionTokens: values.completionTokens ?? null,
      complete: values.complete ?? true
    };
  });
}

test('weekdayIndex and mondayOf follow Monday-first calendar arithmetic', () => {
  assert.equal(weekdayIndex('2026-12-07'), 0); // Monday
  assert.equal(weekdayIndex('2026-12-06'), 6); // Sunday
  assert.equal(mondayOf('2026-12-06'), '2026-11-30');
  assert.equal(mondayOf('2026-12-07'), '2026-12-07');
});

test('createLevelScale assigns quantile levels for positive values and distinguishes zero and partial', () => {
  const buckets = [
    { quota: 0, complete: true },
    { quota: 1, complete: true },
    { quota: 2, complete: true },
    { quota: 5, complete: true },
    { quota: 20, complete: true },
    { quota: null, complete: false }
  ];
  const scale = createLevelScale(buckets, 'quota');
  assert.equal(scale.levelFor(buckets[0]), 0);
  assert.equal(scale.levelFor(buckets[1]), 1);
  assert.equal(scale.levelFor(buckets[4]), 4);
  assert.equal(scale.levelFor(buckets[5]), -1);

  const flat = [{ quota: 3, complete: true }, { quota: 3, complete: true }];
  assert.equal(createLevelScale(flat, 'quota').levelFor(flat[0]), 3);
});

test('daily heatmap uses calendar matrix for short ranges and contribution map for long ranges', () => {
  const thirtyDays = makeDailyBuckets('2026-11-08', 30);
  const shortModel = buildHeatmapModel({
    buckets: thirtyDays,
    granularity: 'daily',
    metric: 'quota',
    selectedDate: '2026-12-01',
    today: '2026-12-07',
    containerWidth: 1000
  });
  assert.equal(shortModel.mode, 'daily-calendar');
  assert.equal(shortModel.xAxisData.length, 7);
  assert.equal(shortModel.data.length, 30);
  const selectedCell = shortModel.data.find(item => item.bucket.date === '2026-12-01');
  assert.equal(selectedCell.itemStyle.borderColor, SELECTED_BORDER_COLOR);

  const fullYear = makeDailyBuckets('2025-12-08', 365);
  const longModel = buildHeatmapModel({
    buckets: fullYear,
    granularity: 'daily',
    metric: 'requestCount',
    selectedDate: '2026-12-07',
    today: '2026-12-07',
    containerWidth: 1050
  });
  assert.equal(longModel.mode, 'daily-contribution');
  assert.equal(longModel.yAxisData.length, 7);
  assert.equal(longModel.data.length, 365);
  assert.ok(longModel.xAxisData.some(label => label.includes('1月')));
});

test('weekly and monthly heatmaps build collision-free grids for both short and year-long ranges', () => {
  const shortWeeks = [
    { date: '2026-11-02', from: '2026-11-08', to: '2026-11-08', quota: 2, requestCount: 4, complete: true },
    { date: '2026-11-09', from: '2026-11-09', to: '2026-11-15', quota: 8, requestCount: 16, complete: true }
  ];
  const weekStrip = buildHeatmapModel({ buckets: shortWeeks, granularity: 'weekly', metric: 'quota', containerWidth: 900 });
  assert.equal(weekStrip.mode, 'weekly-strip');
  assert.equal(weekStrip.data.length, 2);

  const manyWeeks = Array.from({ length: 53 }, (_, index) => {
    const start = Date.UTC(2025, 11, 1) + index * 7 * 86400000;
    const dt = new Date(start);
    const date = dt.getUTCFullYear() + '-' + String(dt.getUTCMonth() + 1).padStart(2, '0') + '-' + String(dt.getUTCDate()).padStart(2, '0');
    return { date, from: date, to: date, quota: index + 1, requestCount: (index + 1) * 3, complete: true };
  });
  const weekMatrix = buildHeatmapModel({ buckets: manyWeeks, granularity: 'weekly', metric: 'quota', containerWidth: 900 });
  assert.equal(weekMatrix.mode, 'weekly-matrix');
  assert.equal(weekMatrix.data.length, 53);
  const coords = new Set(weekMatrix.data.map(item => `${item.value[0]},${item.value[1]}`));
  assert.equal(coords.size, 53);

  const twelveMonths = Array.from({ length: 12 }, (_, idx) => {
    const m = String(idx + 1).padStart(2, '0');
    return { date: `2026-${m}-01`, from: `2026-${m}-01`, to: `2026-${m}-28`, quota: idx * 5, requestCount: idx * 20, complete: true };
  });
  const monthMatrix = buildHeatmapModel({ buckets: twelveMonths, granularity: 'monthly', metric: 'quota', containerWidth: 900 });
  assert.equal(monthMatrix.mode, 'monthly-matrix');
  assert.equal(monthMatrix.xAxisData.length, 12);
  assert.deepEqual(monthMatrix.yAxisData, ['2026']);
});

test('computeHeatmapStats and formatCompactMetric summarize activity and peaks accurately', () => {
  const buckets = makeDailyBuckets('2026-12-01', 4, index => ({
    quota: [0, 2.5, 10, 0][index],
    requestCount: [0, 5, 40, 0][index],
    complete: index !== 3
  }));
  const stats = computeHeatmapStats(buckets, 'quota');
  assert.equal(stats.totalDays, 4);
  assert.equal(stats.completeDays, 3);
  assert.equal(stats.activeDays, 2);
  assert.equal(stats.peak.date, '2026-12-03');
  assert.equal(stats.hasIncomplete, true);

  assert.equal(formatCompactMetric(0, 'quota'), '$0');
  assert.equal(formatCompactMetric(0.003, 'quota'), '<$0.01');
  assert.equal(formatCompactMetric(4.25, 'quota'), '$4.25');
  assert.equal(formatCompactMetric(1500, 'requestCount'), '1.5k');
});

test('token heatmaps distinguish zero and unavailable counts and keep USD out of token labels', () => {
  const buckets = makeDailyBuckets('2026-12-01', 3, index => ({
    promptTokens: [null, 0, 265][index], completionTokens: [null, 0, 1041][index]
  }));
  for (const metric of ['promptTokens', 'completionTokens']) {
    for (const granularity of ['daily', 'weekly', 'monthly']) {
      const model = buildHeatmapModel({ buckets, granularity, metric });
      assert.deepEqual(model.data.map(item => item.level), [-1, 0, 3]);
      assert.match(model.scale.legend[3].hint, /Token/);
      assert.doesNotMatch(model.scale.legend[3].hint, /[$次]/);
    }
    const stats = computeHeatmapStats(buckets, metric);
    assert.equal(stats.completeDays, 2);
    assert.equal(stats.hasIncomplete, true);
    assert.equal(stats.average, buckets[2][metric] / 2);
    assert.equal(stats.peak.date, '2026-12-03');
  }
  assert.equal(formatCompactMetric(265, 'promptTokens'), '265');
  assert.equal(formatCompactMetric(150000000, 'completionTokens'), '1.5亿');
  assert.equal(formatLegendValue(1e-9, 'quota'), '$0.000000001');
});
