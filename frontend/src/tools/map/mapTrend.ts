import { compareMapAnalyses, type MapAnalysis } from '../../utils/mapAnalyzer';

export const MAX_MAP_TREND_VERSIONS = 20;
export const MAP_TREND_METRICS = ['flash', 'ram', 'code', 'roData', 'rwData', 'ziData'] as const;
export type MapTrendMetric = typeof MAP_TREND_METRICS[number];

export interface MapTrendInput {
  version: string;
  fileName: string;
  analysis: MapAnalysis;
}
export interface MapTrendPoint {
  index: number;
  version: string;
  fileName: string;
  format: MapAnalysis['format'];
  formatLabel: string;
  coverage: number;
  confidence: MapAnalysis['coverage']['confidence'];
  totals: MapAnalysis['totals'];
  comparableToPrevious: boolean;
  deltas: Record<MapTrendMetric, number | null>;
  moduleGrowth: Array<{ name: string; delta: number }>;
  warnings: string[];
}

function emptyDeltas() {
  return Object.fromEntries(MAP_TREND_METRICS.map((metric) => [metric, null])) as Record<MapTrendMetric, null>;
}
function compatibility(previous: MapAnalysis, current: MapAnalysis) {
  const warnings: string[] = [];
  if (previous.format === 'unknown' || current.format === 'unknown') warnings.push('存在未知 MAP 格式，不能建立确定的跨版本趋势');
  if (previous.format !== current.format) warnings.push(`工具链口径变化：${previous.formatLabel} → ${current.formatLabel}`);
  if (!previous.coverage.capabilities.totals || !current.coverage.capabilities.totals) warnings.push('至少一个版本缺少总量解析证据');
  if (previous.coverage.confidence === 'low' || current.coverage.confidence === 'low') warnings.push('至少一个版本解析置信度为低');
  return { comparable: warnings.length === 0, warnings };
}

export function buildMapTrend(inputs: MapTrendInput[]) {
  if (inputs.length < 2) throw new Error('MAP 趋势至少需要 2 个版本');
  if (inputs.length > MAX_MAP_TREND_VERSIONS) throw new Error(`MAP 趋势最多支持 ${MAX_MAP_TREND_VERSIONS} 个版本`);
  const versions = new Set<string>();
  for (const input of inputs) {
    if (!input.version.trim()) throw new Error('版本名称不能为空');
    if (versions.has(input.version.trim())) throw new Error(`版本名称重复：${input.version.trim()}`);
    versions.add(input.version.trim());
  }
  const warnings: string[] = [];
  const points: MapTrendPoint[] = inputs.map((input, index) => {
    const previous = inputs[index - 1];
    if (!previous) return {
      index, version: input.version.trim(), fileName: input.fileName, format: input.analysis.format,
      formatLabel: input.analysis.formatLabel, coverage: input.analysis.coverage.score,
      confidence: input.analysis.coverage.confidence, totals: input.analysis.totals,
      comparableToPrevious: false, deltas: emptyDeltas(), moduleGrowth: [], warnings: [],
    };
    const check = compatibility(previous.analysis, input.analysis);
    const pointWarnings = [...check.warnings];
    if (!check.comparable) warnings.push(`${previous.version} → ${input.version}：${check.warnings.join('；')}`);
    const deltas = check.comparable
      ? Object.fromEntries(MAP_TREND_METRICS.map((metric) => [metric, input.analysis.totals[metric] - previous.analysis.totals[metric]])) as Record<MapTrendMetric, number>
      : emptyDeltas();
    let moduleGrowth: Array<{ name: string; delta: number }> = [];
    if (check.comparable && previous.analysis.coverage.capabilities.modules && input.analysis.coverage.capabilities.modules) {
      const comparison = compareMapAnalyses(input.analysis, previous.analysis);
      moduleGrowth = comparison.modules.filter((item) => item.delta > 0).slice(0, 10).map(({ name, delta }) => ({ name, delta }));
      if (comparison.confidence === 'low') pointWarnings.push('模块差异置信度低，只保留总量趋势');
      if (comparison.confidence === 'low') moduleGrowth = [];
    }
    return {
      index, version: input.version.trim(), fileName: input.fileName, format: input.analysis.format,
      formatLabel: input.analysis.formatLabel, coverage: input.analysis.coverage.score,
      confidence: input.analysis.coverage.confidence, totals: input.analysis.totals,
      comparableToPrevious: check.comparable, deltas, moduleGrowth, warnings: pointWarnings,
    };
  });
  return {
    schema: 'embedkit.map-trend.v1' as const,
    version: 1 as const,
    pointCount: points.length,
    comparableTransitions: points.filter((point) => point.comparableToPrevious).length,
    points,
    warnings,
    boundary: '仅相同已识别 MAP 格式、具备总量证据且置信度不低的相邻版本计算增量；版本顺序由用户导入顺序决定。',
  };
}

export function mapTrendCsv(trend: ReturnType<typeof buildMapTrend>) {
  const cell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
  const rows: unknown[][] = [['index', 'version', 'file_name', 'format', 'coverage', 'confidence', 'comparable_to_previous', ...MAP_TREND_METRICS, ...MAP_TREND_METRICS.map((metric) => `${metric}_delta`)]];
  for (const point of trend.points) rows.push([
    point.index, point.version, point.fileName, point.format, point.coverage, point.confidence, point.comparableToPrevious,
    ...MAP_TREND_METRICS.map((metric) => point.totals[metric]),
    ...MAP_TREND_METRICS.map((metric) => point.deltas[metric] ?? ''),
  ]);
  return rows.map((row) => row.map(cell).join(',')).join('\n');
}
