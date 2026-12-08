import {
  clearRecordedPerfReports,
  CountingPerfReport,
  finalizePerfReportWithMarkers,
  getRecordedPerfReports,
  percentile,
  startJsResponsivenessProbe,
  summarizePerfRuns,
} from '../src/core/ai/perfTelemetry';
import {ContarObjetos} from '../src/domain/usecases/ContarObjetos';
import type {Detection} from '../src/domain/entities/Detection';
import type {ObjectDetector} from '../src/domain/repositories/ObjectDetector';

function makeDummyReport(overrides: Partial<CountingPerfReport> = {}): CountingPerfReport {
  return {
    runId: `run_${Math.random()}`,
    timestampIso: '2026-12-08T00:00:00.000Z',
    coldStart: false,
    modelKey: 'yolo26s',
    method: 'standard',
    inferenceExecution: 'sync',
    imageName: 'foto_01.jpg',
    totalDetections: 10,
    tileCount: 1,
    modelLoadMs: 0,
    modelAssetCopyMs: 0,
    modelInitMs: 0,
    photoDecodeMs: 120,
    tensorPrepMs: 45,
    tfliteRunMs: 180,
    yoloDecodeMs: 8,
    sahiStitchMs: 1,
    inferenceStageMs: 354,
    screwDecodeMs: 40,
    rowFilterMs: 12,
    postprocessMs: 52,
    markerLayoutMs: 6,
    markerRenderMs: 22,
    totalUntilDetectionsMs: 406,
    totalUntilMarkersMs: 428,
    tiles: [],
    uiResponsiveness: {
      sampleCount: 10,
      maxJsLagMs: 185,
      meanJsLagMs: 35,
      stallsOver50ms: 1,
      stallsOver100ms: 1,
      droppedFramesEstimate: 11,
    },
    memory: {
      jsHeapBeforeMb: 40,
      jsHeapPeakMb: 72,
      jsHeapAfterMb: 55,
      source: 'performance.memory',
    },
    ...overrides,
  };
}

describe('perfTelemetry e instrumentação da contagem por foto', () => {
  beforeEach(() => {
    clearRecordedPerfReports();
  });

  it('calcula mediana (p50) e p95 corretamente', () => {
    const values = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
    expect(percentile(values, 50)).toBe(550);
    expect(percentile(values, 95)).toBe(955);
    expect(percentile([42], 95)).toBe(42);
    expect(percentile([], 50)).toBe(0);
  });

  it('agrupa estatísticas separando Standard vs SAHI 2x2 e Cold vs Warm', () => {
    const runs: CountingPerfReport[] = [
      makeDummyReport({method: 'standard', coldStart: true, modelLoadMs: 900, totalUntilMarkersMs: 1300}),
      makeDummyReport({method: 'standard', coldStart: false, modelLoadMs: 0, totalUntilMarkersMs: 410}),
      makeDummyReport({method: 'standard', coldStart: false, modelLoadMs: 0, totalUntilMarkersMs: 450}),
      makeDummyReport({method: 'sahi', sahiMode: '2x2', coldStart: false, tileCount: 5, totalUntilMarkersMs: 1850}),
    ];

    const summary = summarizePerfRuns(runs);
    expect(summary).toHaveLength(3);

    const stdCold = summary.find(s => s.method === 'standard' && s.warmth === 'cold');
    const stdWarm = summary.find(s => s.method === 'standard' && s.warmth === 'warm');
    const sahiWarm = summary.find(s => s.method === 'sahi_2x2' && s.warmth === 'warm');

    expect(stdCold?.count).toBe(1);
    expect(stdCold?.totalMs.median).toBe(1300);
    expect(stdWarm?.count).toBe(2);
    expect(stdWarm?.totalMs.median).toBe(430);
    expect(stdWarm?.totalMs.p95).toBe(448);
    expect(sahiWarm?.count).toBe(1);
    expect(sahiWarm?.totalMs.median).toBe(1850);
  });

  it('finaliza o relatório com o tempo de layout e exibição dos marcadores', () => {
    const base = makeDummyReport({
      runId: 'run_markers_test',
      markerLayoutMs: null,
      markerRenderMs: null,
      totalUntilDetectionsMs: 500,
      totalUntilMarkersMs: null,
    });

    const finalized = finalizePerfReportWithMarkers(base, 7.5, 24.25);
    expect(finalized.markerLayoutMs).toBe(7.5);
    expect(finalized.markerRenderMs).toBe(24.25);
    expect(finalized.totalUntilMarkersMs).toBe(524.25);
    expect(getRecordedPerfReports()).toHaveLength(1);
    expect(getRecordedPerfReports()[0].totalUntilMarkersMs).toBe(524.25);
  });

  it('probe de responsividade JS encerra sem deixar timers abertos', () => {
    const probe = startJsResponsivenessProbe(16);
    const result = probe.stop();
    expect(result.uiResponsiveness.maxJsLagMs).toBeGreaterThanOrEqual(0);
    expect(result.uiResponsiveness.droppedFramesEstimate).toBeGreaterThanOrEqual(0);
    expect(['performance.memory', 'hermes', 'unavailable']).toContain(result.memory.source);
  });

  it('ContarObjetos anexa relatório perf completo (incluindo tiles SAHI) sem alterar contagem nem posições', async () => {
    const dets: Detection[] = [
      {box: {x: 0.1, y: 0.2, width: 0.1, height: 0.1}, score: 0.9, classId: 2, label: 'Gradil'},
      {box: {x: 0.4, y: 0.5, width: 0.1, height: 0.1}, score: 0.85, classId: 0, label: 'Black-Fold-Table'},
    ];
    const mockDetector: ObjectDetector = {
      detect: jest.fn().mockResolvedValue(dets),
      getLastPerf: () => ({
        modelKey: 'yolo26s',
        method: 'sahi',
        sahiMode: '2x2',
        inferenceExecution: 'async',
        coldStart: true,
        modelLoadMs: 650,
        modelAssetCopyMs: 210,
        modelInitMs: 440,
        photoDecodeMs: 140,
        tensorPrepMs: 95,
        tfliteRunMs: 780,
        yoloDecodeMs: 24,
        sahiStitchMs: 5,
        totalDetectorMs: 1694,
        tiles: [
          {index: -1, row: -1, col: -1, isFullImage: true, tensorPrepMs: 19, tfliteRunMs: 156, yoloDecodeMs: 5, remapMs: 1, totalMs: 181, detectionCount: 2},
          {index: 0, row: 0, col: 0, isFullImage: false, tensorPrepMs: 19, tfliteRunMs: 156, yoloDecodeMs: 5, remapMs: 1, totalMs: 181, detectionCount: 1},
          {index: 1, row: 0, col: 1, isFullImage: false, tensorPrepMs: 19, tfliteRunMs: 156, yoloDecodeMs: 5, remapMs: 1, totalMs: 181, detectionCount: 0},
          {index: 2, row: 1, col: 0, isFullImage: false, tensorPrepMs: 19, tfliteRunMs: 156, yoloDecodeMs: 5, remapMs: 1, totalMs: 181, detectionCount: 1},
          {index: 3, row: 1, col: 1, isFullImage: false, tensorPrepMs: 19, tfliteRunMs: 156, yoloDecodeMs: 4, remapMs: 1, totalMs: 180, detectionCount: 0},
        ],
      }),
    };

    const uc = new ContarObjetos(mockDetector);
    const res = await uc.execute('file:///sdcard/Pictures/SIGA_Benchmark/foto_01.jpg', null, {
      method: 'sahi',
      modelKey: 'yolo26s',
      inferenceExecution: 'async',
      enableRowFilter: false,
      enableScrewVerification: false,
    });

    // Contagem por classe e posições intactas
    expect(res.total).toBe(2);
    expect(res.porClasse).toEqual({Gradil: 1, 'Black-Fold-Table': 1});
    expect(res.detections[0].box).toEqual(dets[0].box);

    // Telemetria completa anexada
    expect(res.perf).toBeDefined();
    expect(res.perf?.coldStart).toBe(true);
    expect(res.perf?.modelLoadMs).toBe(650);
    expect(res.perf?.photoDecodeMs).toBe(140);
    expect(res.perf?.tensorPrepMs).toBe(95);
    expect(res.perf?.tfliteRunMs).toBe(780);
    expect(res.perf?.inferenceExecution).toBe('async');
    expect(res.perf?.tiles).toHaveLength(5);
    expect(res.perf?.imageName).toBe('foto_01.jpg');
  });
});
