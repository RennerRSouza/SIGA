import {
  DEFAULT_DEV_ANALYSIS_OPTIONS,
  getDevAnalysisOptions,
  mergeDevAnalysisOptions,
  resetDevAnalysisOptions,
  updateDevAnalysisOptions,
} from '../src/core/ai/devLabConfig';
import { ContarObjetos } from '../src/domain/usecases/ContarObjetos';

describe('opções de análise da release', () => {
  beforeEach(() => {
    resetDevAnalysisOptions();
  });
  it('sincroniza grade ao selecionar SAHI 2x2 e Topo 3x2 e permite os dois modelos', () => {
    expect(DEFAULT_DEV_ANALYSIS_OPTIONS.sahi.mode).toBe('2x2');

    const nano = updateDevAnalysisOptions({modelKey: 'yolo26n'});
    expect(nano.modelKey).toBe('yolo26n');

    const top3x2 = updateDevAnalysisOptions({
      method: 'sahi',
      sahi: { ...getDevAnalysisOptions().sahi, mode: 'top3x2' },
    });
    expect(top3x2.method).toBe('sahi');
    expect(top3x2.sahi.mode).toBe('top3x2');
    expect(top3x2.sahi.gridRows).toBe(3);
    expect(top3x2.sahi.gridCols).toBe(2);

    const g2x2 = mergeDevAnalysisOptions(DEFAULT_DEV_ANALYSIS_OPTIONS, {
      method: 'sahi',
      sahi: { ...DEFAULT_DEV_ANALYSIS_OPTIONS.sahi, mode: '2x2' },
    });
    expect(g2x2.sahi.gridRows).toBe(2);
    expect(g2x2.sahi.gridCols).toBe(2);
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

});
