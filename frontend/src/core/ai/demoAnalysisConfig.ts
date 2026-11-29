import { useEffect, useState } from 'react';

export interface DemoAnalysisOptions {
  /** Ativa fatiamento SAHI 2×2 antes da análise (false = análise rápida em 1 passada Standard). */
  useSahi2x2: boolean;
}

export const DEFAULT_DEMO_ANALYSIS_OPTIONS: DemoAnalysisOptions = {
  useSahi2x2: true,
};

let currentOptions: DemoAnalysisOptions = { ...DEFAULT_DEMO_ANALYSIS_OPTIONS };
const listeners = new Set<(opts: DemoAnalysisOptions) => void>();

export function getDemoAnalysisOptions(): DemoAnalysisOptions {
  return { ...currentOptions };
}

export function setDemoAnalysisOptions(next: DemoAnalysisOptions): void {
  currentOptions = { useSahi2x2: Boolean(next.useSahi2x2) };
  const snapshot = { ...currentOptions };
  listeners.forEach(fn => fn(snapshot));
}

export function updateDemoAnalysisOptions(
  patch: Partial<DemoAnalysisOptions>,
): DemoAnalysisOptions {
  const next: DemoAnalysisOptions = {
    useSahi2x2: patch.useSahi2x2 ?? currentOptions.useSahi2x2,
  };
  setDemoAnalysisOptions(next);
  return next;
}

export function resetDemoAnalysisOptions(): DemoAnalysisOptions {
  setDemoAnalysisOptions(DEFAULT_DEMO_ANALYSIS_OPTIONS);
  return getDemoAnalysisOptions();
}

export function subscribeDemoAnalysisOptions(
  listener: (opts: DemoAnalysisOptions) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDemoAnalysisOptions(): [
  DemoAnalysisOptions,
  (patch: Partial<DemoAnalysisOptions>) => void,
] {
  const [opts, setOpts] = useState<DemoAnalysisOptions>(() => getDemoAnalysisOptions());

  useEffect(() => {
    setOpts(getDemoAnalysisOptions());
    return subscribeDemoAnalysisOptions(setOpts);
  }, []);

  return [opts, updateDemoAnalysisOptions];
}
