import type {
  AnalysisMethod,
  InferenceExecutionMode,
  ModelKey,
  SahiMode,
} from './devLabConfig';
import type {RowFilterTimings} from './tableRowFilter';

export interface TilePerfMetrics {
  index: number;
  row: number;
  col: number;
  isFullImage: boolean;
  tensorPrepMs: number;
  tfliteRunMs: number;
  yoloDecodeMs: number;
  remapMs: number;
  totalMs: number;
  detectionCount: number;
}

export interface DetectorPerfMetrics {
  modelKey: ModelKey;
  method: AnalysisMethod;
  sahiMode?: SahiMode;
  inferenceExecution: InferenceExecutionMode;
  coldStart: boolean;
  modelLoadMs: number;
  modelAssetCopyMs: number;
  modelInitMs: number;
  photoDecodeMs: number;
  tensorPrepMs: number;
  tfliteRunMs: number;
  yoloDecodeMs: number;
  sahiStitchMs: number;
  totalDetectorMs: number;
  tiles: TilePerfMetrics[];
}

export interface UiResponsivenessMetrics {
  sampleCount: number;
  maxJsLagMs: number;
  meanJsLagMs: number;
  stallsOver50ms: number;
  stallsOver100ms: number;
  droppedFramesEstimate: number;
}

export interface MemorySnapshotMb {
  jsHeapBeforeMb: number | null;
  jsHeapPeakMb: number | null;
  jsHeapAfterMb: number | null;
  source: 'performance.memory' | 'hermes' | 'unavailable';
}

export interface CountingPerfReport {
  runId: string;
  timestampIso: string;
  coldStart: boolean;
  modelKey?: ModelKey;
  method?: AnalysisMethod;
  sahiMode?: SahiMode;
  inferenceExecution?: InferenceExecutionMode;
  imageName: string;
  totalDetections: number;
  tileCount: number;
  /** Etapas separadas em milissegundos */
  modelLoadMs: number;
  modelAssetCopyMs: number;
  modelInitMs: number;
  photoDecodeMs: number;
  tensorPrepMs: number;
  tfliteRunMs: number;
  yoloDecodeMs: number;
  sahiStitchMs: number;
  inferenceStageMs: number;
  screwDecodeMs: number;
  rowFilterMs: number;
  rowFilterTimings?: RowFilterTimings;
  postprocessMs: number;
  markerLayoutMs: number | null;
  markerRenderMs: number | null;
  totalUntilDetectionsMs: number;
  totalUntilMarkersMs: number | null;
  tiles: TilePerfMetrics[];
  uiResponsiveness: UiResponsivenessMetrics;
  memory: MemorySnapshotMb;
}

export interface PerfDistributionStats {
  count: number;
  median: number;
  p95: number;
  min: number;
  max: number;
}

export interface PerfGroupSummary {
  key: string;
  method: string;
  modelKey: string;
  inferenceExecution: string;
  warmth: 'cold' | 'warm';
  count: number;
  totalMs: PerfDistributionStats;
  modelLoadMedianMs: number;
  photoDecodeMedianMs: number;
  tensorPrepMedianMs: number;
  tfliteRunMedianMs: number;
  postprocessMedianMs: number;
  markerRenderMedianMs: number;
  maxJsLagMedianMs: number;
}

export const PERF_LOG_PREFIX = '[SIGA_PERF]';
const MAX_STORED_REPORTS = 100;
const storedReports: CountingPerfReport[] = [];
let runSeq = 0;

export function nowMs(): number {
  const perf = (globalThis as {performance?: {now?: () => number}}).performance;
  if (perf && typeof perf.now === 'function') {
    return perf.now();
  }
  return Date.now();
}

export function roundMs(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function nextPerfRunId(): string {
  runSeq += 1;
  return `run_${Math.round(nowMs())}_${runSeq}`;
}

export function extractImageName(uri: string): string {
  const clean = uri.split('?')[0];
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || uri;
}

export function readJsHeapUsedMb(): {
  usedMb: number | null;
  source: MemorySnapshotMb['source'];
} {
  const perf = (
    globalThis as {
      performance?: {memory?: {usedJSHeapSize?: number}};
      HermesInternal?: {
        getRuntimeProperties?: () => Record<string, unknown>;
      };
    }
  ).performance;

  const usedBytes = perf?.memory?.usedJSHeapSize;
  if (typeof usedBytes === 'number' && Number.isFinite(usedBytes) && usedBytes >= 0) {
    return {
      usedMb: roundMs(usedBytes / (1024 * 1024)),
      source: 'performance.memory',
    };
  }

  const hermes = (
    globalThis as {
      HermesInternal?: {
        getRuntimeProperties?: () => Record<string, unknown>;
      };
    }
  ).HermesInternal;
  if (hermes && typeof hermes.getRuntimeProperties === 'function') {
    try {
      const props = hermes.getRuntimeProperties();
      const heap = Number(
        props?.['Heap Size'] ?? props?.['Allocated Bytes'] ?? Number.NaN,
      );
      if (Number.isFinite(heap) && heap >= 0) {
        return {usedMb: roundMs(heap / (1024 * 1024)), source: 'hermes'};
      }
    } catch {
      // ignore runtime property failures
    }
  }

  return {usedMb: null, source: 'unavailable'};
}

export interface JsResponsivenessProbe {
  stop: () => {
    uiResponsiveness: UiResponsivenessMetrics;
    memory: MemorySnapshotMb;
  };
}

/**
 * Mede a responsividade da thread JS (atraso do event loop / frames perdidos estimados)
 * e amostra o pico de memória JS disponível durante a contagem.
 */
export function startJsResponsivenessProbe(intervalMs = 16): JsResponsivenessProbe {
  const before = readJsHeapUsedMb();
  let peakMb = before.usedMb;
  let source = before.source;

  let active = true;
  let lastExpected = nowMs() + intervalMs;
  let sampleCount = 0;
  let totalLag = 0;
  let maxLag = 0;
  let stallsOver50ms = 0;
  let stallsOver100ms = 0;
  let droppedFrames = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sampleMemory = () => {
    const snap = readJsHeapUsedMb();
    if (snap.usedMb !== null) {
      source = snap.source;
      peakMb = peakMb === null ? snap.usedMb : Math.max(peakMb, snap.usedMb);
    }
  };

  const tick = () => {
    if (!active) return;
    const now = nowMs();
    const lag = Math.max(0, now - lastExpected);
    sampleCount += 1;
    totalLag += lag;
    if (lag > maxLag) maxLag = lag;
    if (lag >= 50) stallsOver50ms += 1;
    if (lag >= 100) stallsOver100ms += 1;
    if (lag > 16.67) droppedFrames += Math.floor(lag / 16.67);
    sampleMemory();

    lastExpected = now + intervalMs;
    timer = setTimeout(tick, intervalMs);
  };

  timer = setTimeout(tick, intervalMs);

  return {
    stop: () => {
      active = false;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      // Captura eventual bloqueio síncrono ocorrido imediatamente antes do stop() (ex.: rowFilterMs)
      const finalLag = Math.max(0, nowMs() - lastExpected);
      if (finalLag > 0) {
        sampleCount += 1;
        totalLag += finalLag;
        if (finalLag > maxLag) maxLag = finalLag;
        if (finalLag >= 50) stallsOver50ms += 1;
        if (finalLag >= 100) stallsOver100ms += 1;
        if (finalLag > 16.67) droppedFrames += Math.floor(finalLag / 16.67);
      }
      const after = readJsHeapUsedMb();
      if (after.usedMb !== null) {
        source = after.source;
        peakMb = peakMb === null ? after.usedMb : Math.max(peakMb, after.usedMb);
      }
      return {
        uiResponsiveness: {
          sampleCount,
          maxJsLagMs: roundMs(maxLag),
          meanJsLagMs: sampleCount > 0 ? roundMs(totalLag / sampleCount) : 0,
          stallsOver50ms,
          stallsOver100ms,
          droppedFramesEstimate: droppedFrames,
        },
        memory: {
          jsHeapBeforeMb: before.usedMb,
          jsHeapPeakMb: peakMb,
          jsHeapAfterMb: after.usedMb,
          source,
        },
      };
    },
  };
}

export function percentile(values: readonly number[], p: number): number {
  const finite = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  if (finite.length === 0) return 0;
  if (finite.length === 1) return roundMs(finite[0]);
  const rank = (Math.min(100, Math.max(0, p)) / 100) * (finite.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  if (low === high) return roundMs(finite[low]);
  const weight = rank - low;
  return roundMs(finite[low] * (1 - weight) + finite[high] * weight);
}

export function computeDistributionStats(values: readonly number[]): PerfDistributionStats {
  const finite = values.filter(v => Number.isFinite(v)).sort((a, b) => a - b);
  if (finite.length === 0) {
    return {count: 0, median: 0, p95: 0, min: 0, max: 0};
  }
  return {
    count: finite.length,
    median: percentile(finite, 50),
    p95: percentile(finite, 95),
    min: roundMs(finite[0]),
    max: roundMs(finite[finite.length - 1]),
  };
}

export function summarizePerfRuns(runs: readonly CountingPerfReport[]): PerfGroupSummary[] {
  const groups = new Map<string, CountingPerfReport[]>();
  for (const run of runs) {
    const method = run.method === 'sahi' ? `sahi_${run.sahiMode ?? '2x2'}` : (run.method ?? 'standard');
    const modelKey = run.modelKey ?? 'unknown';
    const execMode = run.inferenceExecution ?? 'sync';
    const warmth: 'cold' | 'warm' = run.coldStart ? 'cold' : 'warm';
    const key = `${method}|${modelKey}|${execMode}|${warmth}`;
    const list = groups.get(key) ?? [];
    list.push(run);
    groups.set(key, list);
  }

  return [...groups.entries()].map(([key, list]) => {
    const first = list[0];
    const totals = list.map(r => r.totalUntilMarkersMs ?? r.totalUntilDetectionsMs);
    return {
      key,
      method: first.method === 'sahi' ? `sahi_${first.sahiMode ?? '2x2'}` : (first.method ?? 'standard'),
      modelKey: first.modelKey ?? 'unknown',
      inferenceExecution: first.inferenceExecution ?? 'sync',
      warmth: first.coldStart ? 'cold' : 'warm',
      count: list.length,
      totalMs: computeDistributionStats(totals),
      modelLoadMedianMs: percentile(list.map(r => r.modelLoadMs), 50),
      photoDecodeMedianMs: percentile(list.map(r => r.photoDecodeMs), 50),
      tensorPrepMedianMs: percentile(list.map(r => r.tensorPrepMs), 50),
      tfliteRunMedianMs: percentile(list.map(r => r.tfliteRunMs), 50),
      postprocessMedianMs: percentile(list.map(r => r.postprocessMs), 50),
      markerRenderMedianMs: percentile(list.map(r => r.markerRenderMs ?? 0), 50),
      maxJsLagMedianMs: percentile(list.map(r => r.uiResponsiveness.maxJsLagMs), 50),
    };
  });
}

function isJestEnv(): boolean {
  const proc = (globalThis as {process?: {env?: Record<string, string | undefined>}}).process;
  return Boolean(proc?.env?.JEST_WORKER_ID);
}

export function emitPerfLog(report: CountingPerfReport, forceLog = false): void {
  if (!forceLog && isJestEnv()) return;
  try {
    console.info(`${PERF_LOG_PREFIX} ${JSON.stringify(report)}`);
  } catch {
    // non-fatal telemetry
  }
}

export function recordPerfReport(report: CountingPerfReport): void {
  const existingIdx = storedReports.findIndex(r => r.runId === report.runId);
  if (existingIdx >= 0) {
    storedReports[existingIdx] = report;
  } else {
    storedReports.push(report);
    if (storedReports.length > MAX_STORED_REPORTS) {
      storedReports.shift();
    }
  }
}

export function finalizePerfReportWithMarkers(
  report: CountingPerfReport,
  markerLayoutMs: number,
  markerRenderMs: number,
): CountingPerfReport {
  const finalized: CountingPerfReport = {
    ...report,
    markerLayoutMs: roundMs(markerLayoutMs),
    markerRenderMs: roundMs(markerRenderMs),
    totalUntilMarkersMs: roundMs(report.totalUntilDetectionsMs + markerRenderMs),
  };
  recordPerfReport(finalized);
  emitPerfLog(finalized);
  return finalized;
}

export function getRecordedPerfReports(): readonly CountingPerfReport[] {
  return [...storedReports];
}

export function clearRecordedPerfReports(): void {
  storedReports.length = 0;
}
