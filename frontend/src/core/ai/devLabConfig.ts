import { useEffect, useState } from 'react';
import type { GradilCountMode } from './gradilCounter';
import type { MarkerLayoutMode } from './markerLayout';

export type ModelKey = 'yolo26s' | 'yolo26n';
export type AnalysisMethod = 'standard' | 'sahi';
export type SahiMode = '2x2' | 'top3x2';
export type InferenceExecutionMode = 'sync' | 'async';
export type { GradilCountMode, MarkerLayoutMode };

export interface SahiConfig {
  mode: SahiMode;
  gridRows: 2 | 3;
  gridCols: 2;
  overlapRatio: number;
  includeFullImage: boolean;
}

export interface DevAnalysisOptions {
  modelKey: ModelKey;
  method: AnalysisMethod;
  sahi: SahiConfig;
  scoreThreshold: number;
  iouThreshold: number;
  letterboxGray114: boolean;
  enableRowFilter: boolean;
  enableScrewVerification: boolean;
  markerLayoutMode: MarkerLayoutMode;
  /** Modo de execução TFLite: 'sync' (baseline runSync) ou 'async' (experimento run()). */
  inferenceExecution?: InferenceExecutionMode;
  /** Modo de contagem de Gradil (100% CV, sem YOLO): 'auto' ou 'guide_line'. */
  gradilMode?: GradilCountMode;
}

export const MODEL_CATALOG: Record<
  ModelKey,
  {
    label: string;
    shortLabel: string;
    description: string;
    assetName: string;
  }
> = {
  yolo26s: {
    label: 'YOLO26s (Small v14)',
    shortLabel: 'YOLO26s',
    description: 'Maior precisão, ~38 MB',
    assetName: 'yolo.tflite',
  },
  yolo26n: {
    label: 'YOLO26n (Nano v14)',
    shortLabel: 'YOLO26n',
    description: 'Mais rápido, ~9.8 MB',
    assetName: 'yolo26n.tflite',
  },
};

export const DEFAULT_DEV_ANALYSIS_OPTIONS: DevAnalysisOptions = {
  modelKey: 'yolo26s',
  method: 'standard',
  sahi: {
    mode: '2x2',
    gridRows: 2,
    gridCols: 2,
    overlapRatio: 0.2,
    includeFullImage: true,
  },
  scoreThreshold: 0.25,
  iouThreshold: 0.45,
  letterboxGray114: false,
  enableRowFilter: true,
  enableScrewVerification: true,
  markerLayoutMode: 'zigzag',
  inferenceExecution: 'async',
};

let currentOptions: DevAnalysisOptions = {
  ...DEFAULT_DEV_ANALYSIS_OPTIONS,
  sahi: { ...DEFAULT_DEV_ANALYSIS_OPTIONS.sahi },
};

const listeners = new Set<(opts: DevAnalysisOptions) => void>();

function cloneOptions(opts: DevAnalysisOptions): DevAnalysisOptions {
  return {
    ...opts,
    sahi: { ...opts.sahi },
  };
}

export function getDevAnalysisOptions(): DevAnalysisOptions {
  return cloneOptions(currentOptions);
}

export function mergeDevAnalysisOptions(
  base: DevAnalysisOptions,
  patch?: Partial<DevAnalysisOptions>,
): DevAnalysisOptions {
  if (!patch) {
    return cloneOptions(base);
  }
  const patchedSahi = patch.sahi;
  let nextSahi: SahiConfig = {
    ...base.sahi,
    ...(patchedSahi ?? {}),
  };

  if (patchedSahi?.mode === 'top3x2') {
    nextSahi = { ...nextSahi, mode: 'top3x2', gridRows: 3, gridCols: 2 };
  } else if (patchedSahi?.mode === '2x2') {
    nextSahi = { ...nextSahi, mode: '2x2', gridRows: 2, gridCols: 2 };
  } else if (patchedSahi && !patchedSahi.mode) {
    if (nextSahi.gridRows === 3 && nextSahi.gridCols === 2) {
      nextSahi.mode = 'top3x2';
    } else {
      nextSahi.mode = '2x2';
    }
  }

  return {
    ...base,
    ...patch,
    sahi: nextSahi,
  };
}

export function setDevAnalysisOptions(next: DevAnalysisOptions): void {
  currentOptions = cloneOptions(next);
  const snapshot = cloneOptions(currentOptions);
  listeners.forEach(fn => fn(snapshot));
}

export function updateDevAnalysisOptions(patch: Partial<DevAnalysisOptions>): DevAnalysisOptions {
  const next = mergeDevAnalysisOptions(currentOptions, patch);
  setDevAnalysisOptions(next);
  return next;
}

export function resetDevAnalysisOptions(): DevAnalysisOptions {
  setDevAnalysisOptions(DEFAULT_DEV_ANALYSIS_OPTIONS);
  return getDevAnalysisOptions();
}

export function subscribeDevAnalysisOptions(
  listener: (opts: DevAnalysisOptions) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDevAnalysisOptions(): [
  DevAnalysisOptions,
  (patch: Partial<DevAnalysisOptions>) => void,
] {
  const [opts, setOpts] = useState<DevAnalysisOptions>(() => getDevAnalysisOptions());

  useEffect(() => {
    setOpts(getDevAnalysisOptions());
    return subscribeDevAnalysisOptions(setOpts);
  }, []);

  return [opts, updateDevAnalysisOptions];
}
