import {
  DEFAULT_DEMO_ANALYSIS_OPTIONS,
  getDemoAnalysisOptions,
  resetDemoAnalysisOptions,
  updateDemoAnalysisOptions,
} from '../src/core/ai/demoAnalysisConfig';

describe('demoAnalysisConfig (opção SAHI 2x2 pré-análise)', () => {
  beforeEach(() => {
    resetDemoAnalysisOptions();
  });

  it('inicia com SAHI 2x2 ativado por padrão e permite desativar antes da análise', () => {
    expect(DEFAULT_DEMO_ANALYSIS_OPTIONS.useSahi2x2).toBe(true);
    expect(getDemoAnalysisOptions().useSahi2x2).toBe(true);

    updateDemoAnalysisOptions({ useSahi2x2: false });
    expect(getDemoAnalysisOptions().useSahi2x2).toBe(false);

    resetDemoAnalysisOptions();
    expect(getDemoAnalysisOptions().useSahi2x2).toBe(true);
  });
});
