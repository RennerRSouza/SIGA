import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import {
  DEFAULT_DEV_ANALYSIS_OPTIONS,
  getDevAnalysisOptions,
  mergeDevAnalysisOptions,
  resetDevAnalysisOptions,
  updateDevAnalysisOptions,
} from '../src/core/ai/devLabConfig';
import { ContarObjetos } from '../src/domain/usecases/ContarObjetos';
import { DetectionDiagnosticLayer } from '../src/presentation/components/DetectionDiagnosticLayer';

describe('devLabConfig (SAHI 2x2, Topo 3x2, 3x3 e modelos Dev Lab)', () => {
  beforeEach(() => {
    resetDevAnalysisOptions();
  });

  it('sincroniza grade ao selecionar top3x2, 2x2 e 3x3', () => {
    expect(DEFAULT_DEV_ANALYSIS_OPTIONS.sahi.mode).toBe('2x2');

    const top3x2 = updateDevAnalysisOptions({
      method: 'sahi',
      sahi: { ...getDevAnalysisOptions().sahi, mode: 'top3x2' },
    });
    expect(top3x2.method).toBe('sahi');
    expect(top3x2.sahi.mode).toBe('top3x2');
    expect(top3x2.sahi.gridRows).toBe(3);
    expect(top3x2.sahi.gridCols).toBe(2);

    const g3x3 = mergeDevAnalysisOptions(DEFAULT_DEV_ANALYSIS_OPTIONS, {
      method: 'sahi',
      sahi: { ...DEFAULT_DEV_ANALYSIS_OPTIONS.sahi, mode: '3x3' },
    });
    expect(g3x3.sahi.gridRows).toBe(3);
    expect(g3x3.sahi.gridCols).toBe(3);
  });

  it('reporta tileCount=9 em ContarObjetos quando SAHI Topo 3x2 + includeFullImage estão ativos', async () => {
    const uc = new ContarObjetos({
      detect: async () => [
        { box: { x: 0.4, y: 0.5, width: 0.05, height: 0.05 }, score: 0.9, classId: 2, label: 'Gradil' },
      ],
    });

    const res = await uc.execute('file://foto.jpg', 75, {
      method: 'sahi',
      sahi: {
        mode: 'top3x2',
        gridRows: 3,
        gridCols: 2,
        overlapRatio: 0.2,
        includeFullImage: true,
      },
      enableScrewVerification: false,
    });

    expect(res.method).toBe('sahi');
    expect(res.sahiMode).toBe('top3x2');
    expect(res.tileCount).toBe(9);
  });

  it('renderiza DetectionDiagnosticLayer alinhado às dimensões reais da imagem', async () => {
    let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
    await ReactTestRenderer.act(async () => {
      renderer = ReactTestRenderer.create(
        React.createElement(DetectionDiagnosticLayer, {
          width: 300,
          height: 400,
          showRawBoxes: true,
          showRowDiagnostics: true,
          rawDetections: [
            {
              box: { x: 0.2, y: 0.3, width: 0.1, height: 0.1 },
              score: 0.9,
              classId: 3,
              label: 'table_joint',
            },
          ],
          diagnostics: {
            orientationDeg: 90,
            frame: { uL: { x: 0, y: -1 }, uT: { x: 1, y: 0 } },
            rawRowCount: 1,
            cleanRowCount: 1,
            discardedMicroRows: [],
            cleanRows: [
              {
                id: 0,
                jointCount: 4,
                lMin: -0.7,
                lMax: -0.3,
                tAtMid: 0.25,
                slope: 0,
                intercept: 0.25,
                lineStart: { x: 0.25, y: 0.7 },
                lineEnd: { x: 0.25, y: 0.3 },
                joints: [],
                removedDuplicateJoints: [],
                status: 'paired_primary',
              },
            ],
            pairs: [],
            unpairedRows: [],
            rejectedAssumedSlots: [
              { cx: 0.25, cy: 0.2, reason: 'trail_partner', rejectReason: 'no_screw_found' },
            ],
            counts: {
              rawJoints: 4,
              rawDirect: 0,
              finalTotal: 4,
              aiDetectedTables: 4,
              assumedNoAiTables: 0,
              rejectedAssumedTables: 1,
              directObjects: 0,
            },
          },
        }),
      );
    });
    expect(renderer?.toJSON()).not.toBeNull();
    await ReactTestRenderer.act(async () => {
      renderer?.unmount();
    });
  });
});
