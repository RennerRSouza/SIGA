import {Detection} from '../entities/Detection';
import {ObjectDetector} from '../repositories/ObjectDetector';
import {decodeImageRgbaForSahi} from '../../core/ai/imagePreprocess';
import {ImageRgbaBuffer} from '../../core/ai/screwScanner';
import type {AnalysisObject} from '../../core/ai/analysisCatalog';
import type {EfficientDetDetector} from '../../core/ai/EfficientDetDetector';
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
  modeloVersao?: string;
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
  constructor(private readonly detector: ObjectDetector, private readonly efficientDet?: EfficientDetDetector) {}

  async execute(
    imageUri: string,
    cameraPitch?: number | null,
    analysisOptions?: Partial<DevAnalysisOptions>,
    objects?: AnalysisObject | readonly AnalysisObject[],
  ): Promise<ResultadoContagem> {
    const opts = mergeDevAnalysisOptions(getDevAnalysisOptions(), analysisOptions);
    const inicio = Date.now();
    const selected = objects ? (Array.isArray(objects) ? objects : [objects]) : [];
    const yoloObjects = selected.filter(o => o.modelo !== 'efficientdet_lite2');
    const efficientObjects = selected.filter(o => o.modelo === 'efficientdet_lite2');

    let yoloRaw: Detection[] = [];
    if (selected.length === 0 || yoloObjects.length > 0) {
      yoloRaw = await this.detector.detect(imageUri, opts);
    }

    let efficientDetections: Detection[] = [];
    if (efficientObjects.length > 0) {
      if (!this.efficientDet) throw new Error('Modelo indisponível.');
      efficientDetections = typeof this.efficientDet.detectMany === 'function'
        ? await this.efficientDet.detectMany(imageUri, efficientObjects)
        : (await Promise.all(efficientObjects.map(o => this.efficientDet!.detect(imageUri, o)))).flat();
    }
    const inferenceMs = Date.now() - inicio;

    const allowedYoloLabels = new Set(yoloObjects.map(o => o.rotulo));
    const yoloVisiveis = yoloRaw.filter(
      d => selected.length > 0 ? allowedYoloLabels.has(d.label) : !CLASSES_OCULTAS_NA_TELA.has(d.label.toLowerCase()),
    );

    const postInicio = Date.now();
    let yoloDetections: Detection[];
    let diagnostics: TableRowFilterDiagnostics | undefined;
    let assumedNoAiCount = 0;

    const shouldFilterRows = opts.enableRowFilter && (
      selected.length === 0 || yoloObjects.some(o => o.codigo === 'mesa_bistro')
    );

    if (yoloVisiveis.length > 0 && shouldFilterRows) {
      let imageRgba: ImageRgbaBuffer | undefined;
      if (opts.enableScrewVerification) {
        try {
          imageRgba = await decodeImageRgbaForSahi(imageUri, 512);
        } catch {
          imageRgba = undefined;
        }
      }
      const res = filtrarEParearDeteccoesComDiagnostico(yoloVisiveis, {
        cameraPitch,
        imageRgba,
        enableScrewVerification: opts.enableScrewVerification,
      });
      yoloDetections = res.detections;
      diagnostics = res.diagnostics;
      assumedNoAiCount = res.diagnostics.counts.assumedNoAiTables;
    } else {
      yoloDetections = yoloVisiveis;
    }
    const postprocessMs = Date.now() - postInicio;

    const detections = [...yoloDetections, ...efficientDetections];
    const porClasse: Record<string, number> = {};
    for (const o of selected) {
      const key = o.modelo === 'efficientdet_lite2' ? o.codigo : o.rotulo;
      porClasse[key] = 0;
    }
    for (const d of detections) {
      porClasse[d.label] = (porClasse[d.label] ?? 0) + 1;
    }

    const totalAjustado = Object.values(porClasse).reduce((acc, count) => acc + count, 0);
    const hasYolo = selected.length === 0 || yoloObjects.length > 0;
    const hasEfficient = efficientObjects.length > 0;
    const sahiTileCount =
      opts.sahi.mode === 'top3x2' ? 8 : opts.sahi.gridRows * opts.sahi.gridCols;
    const tileCount =
      hasYolo && opts.method === 'sahi'
        ? sahiTileCount + (opts.sahi.includeFullImage ? 1 : 0)
        : 1;
    const modeloVersao = hasEfficient && yoloObjects.length > 0
      ? 'yolo26+efficientdet-lite2-fp16-v1'
      : hasEfficient
        ? 'efficientdet-lite2-fp16-v1'
        : undefined;

    return {
      modeloVersao,
      detections,
      porClasse,
      total: totalAjustado,
      duracaoMs: Date.now() - inicio,
      rawDetections: yoloVisiveis,
      diagnostics,
      frame: diagnostics?.frame,
      assumedNoAiCount,
      modelKey: opts.modelKey,
      method: hasYolo ? opts.method : 'standard',
      sahiMode: hasYolo && opts.method === 'sahi' ? opts.sahi.mode : undefined,
      inferenceMs,
      postprocessMs,
      tileCount,
    };
  }
}
