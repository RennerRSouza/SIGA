import {Detection} from '../entities/Detection';
import {ObjectDetector} from '../repositories/ObjectDetector';
import {decodeImageRgbaForSahi} from '../../core/ai/imagePreprocess';
import {ImageRgbaBuffer} from '../../core/ai/screwScanner';
import {
  OrientationFrame,
  TableRowFilterDiagnostics,
  filtrarEParearDeteccoesComDiagnostico,
} from '../../core/ai/tableRowFilter';
import {
  AnalysisMethod,
  DevAnalysisOptions,
  ModelKey,
  SahiMode,
  getDevAnalysisOptions,
  mergeDevAnalysisOptions,
} from '../../core/ai/devLabConfig';

// Classes mantidas no contrato JSON/validador e no modelo TFLite, porém ocultas na marcação/contagem em tela.
const CLASSES_OCULTAS_NA_TELA = new Set(['brown-fold-table']);

export interface ResultadoContagem {
  detections: Detection[];
  porClasse: Record<string, number>;
  total: number;
  duracaoMs: number;
  rawDetections?: Detection[];
  diagnostics?: TableRowFilterDiagnostics;
  frame?: OrientationFrame;
  assumedNoAiCount?: number;
  modelKey?: ModelKey;
  method?: AnalysisMethod;
  sahiMode?: SahiMode;
  inferenceMs?: number;
  postprocessMs?: number;
  tileCount?: number;
}

export class ContarObjetos {
  constructor(private readonly detector: ObjectDetector) {}

  async execute(
    imageUri: string,
    cameraPitch?: number | null,
    analysisOptions?: Partial<DevAnalysisOptions>,
  ): Promise<ResultadoContagem> {
    const opts = mergeDevAnalysisOptions(getDevAnalysisOptions(), analysisOptions);
    const inicio = Date.now();
    const rawDetections = await this.detector.detect(imageUri, opts);
    const inferenceMs = Date.now() - inicio;

    const detectionsVisiveis = rawDetections.filter(
      d => !CLASSES_OCULTAS_NA_TELA.has(d.label.toLowerCase()),
    );

    const postInicio = Date.now();
    let detections: Detection[];
    let diagnostics: TableRowFilterDiagnostics | undefined;
    let assumedNoAiCount = 0;

    if (opts.enableRowFilter) {
      let imageRgba: ImageRgbaBuffer | undefined;
      if (opts.enableScrewVerification) {
        try {
          imageRgba = await decodeImageRgbaForSahi(imageUri, 512);
        } catch {
          imageRgba = undefined;
        }
      }
      const res = filtrarEParearDeteccoesComDiagnostico(detectionsVisiveis, {
        cameraPitch,
        imageRgba,
        enableScrewVerification: opts.enableScrewVerification,
      });
      detections = res.detections;
      diagnostics = res.diagnostics;
      assumedNoAiCount = res.diagnostics.counts.assumedNoAiTables;
    } else {
      detections = detectionsVisiveis;
    }
    const postprocessMs = Date.now() - postInicio;

    const porClasse: Record<string, number> = {};
    for (const d of detections) {
      porClasse[d.label] = (porClasse[d.label] ?? 0) + 1;
    }

    const totalAjustado = Object.values(porClasse).reduce((acc, count) => acc + count, 0);
    const sahiTileCount =
      opts.sahi.mode === 'top3x2' ? 8 : opts.sahi.gridRows * opts.sahi.gridCols;
    const tileCount =
      opts.method === 'sahi'
        ? sahiTileCount + (opts.sahi.includeFullImage ? 1 : 0)
        : 1;

    return {
      detections,
      porClasse,
      total: totalAjustado,
      duracaoMs: Date.now() - inicio,
      rawDetections: detectionsVisiveis,
      diagnostics,
      frame: diagnostics?.frame,
      assumedNoAiCount,
      modelKey: opts.modelKey,
      method: opts.method,
      sahiMode: opts.method === 'sahi' ? opts.sahi.mode : undefined,
      inferenceMs,
      postprocessMs,
      tileCount,
    };
  }
}
