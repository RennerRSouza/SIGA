import { decodeImageRgbaForSahi } from '../../core/ai/imagePreprocess';
import { getDemoAnalysisOptions } from '../../core/ai/demoAnalysisConfig';
import { ImageRgbaBuffer } from '../../core/ai/screwScanner';
import {
  OrientationFrame,
  filtrarEParearDeteccoesComDiagnostico,
} from '../../core/ai/tableRowFilter';
import { Detection } from '../entities/Detection';
import { ObjectDetector } from '../repositories/ObjectDetector';

// Classes mantidas no contrato JSON/validador e no modelo TFLite, porém ocultas na marcação/contagem em tela.
const CLASSES_OCULTAS_NA_TELA = new Set(['brown-fold-table']);

export interface ResultadoContagem {
  detections: Detection[];
  porClasse: Record<string, number>;
  total: number;
  duracaoMs: number;
  frame?: OrientationFrame;
  usedSahi2x2?: boolean;
  assumedNoAiCount?: number;
}

export class ContarObjetos {
  constructor(private readonly detector: ObjectDetector) {}

  async execute(
    imageUri: string,
    cameraPitch?: number | null,
    options?: { useSahi2x2?: boolean },
  ): Promise<ResultadoContagem> {
    const useSahi2x2 = options?.useSahi2x2 ?? getDemoAnalysisOptions().useSahi2x2;
    const inicio = Date.now();
    const rawDetections = await this.detector.detect(imageUri, { useSahi2x2 });
    const detectionsVisiveis = rawDetections.filter(
      d => !CLASSES_OCULTAS_NA_TELA.has(d.label.toLowerCase()),
    );

    let imageRgba: ImageRgbaBuffer | undefined;
    try {
      imageRgba = await decodeImageRgbaForSahi(imageUri, 512);
    } catch {
      imageRgba = undefined;
    }

    const res = filtrarEParearDeteccoesComDiagnostico(detectionsVisiveis, {
      cameraPitch,
      imageRgba,
      enableScrewVerification: Boolean(imageRgba),
    });
    const detections = res.detections;

    const porClasse: Record<string, number> = {};
    for (const d of detections) {
      porClasse[d.label] = (porClasse[d.label] ?? 0) + 1;
    }

    const totalAjustado = Object.values(porClasse).reduce((acc, count) => acc + count, 0);

    return {
      detections,
      porClasse,
      total: totalAjustado,
      duracaoMs: Date.now() - inicio,
      frame: res.diagnostics.frame,
      usedSahi2x2: useSahi2x2,
      assumedNoAiCount: res.diagnostics.counts.assumedNoAiTables,
    };
  }
}
