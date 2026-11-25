import {Detection} from '../entities/Detection';
import {ObjectDetector} from '../repositories/ObjectDetector';
import {filtrarEParearDeteccoes} from '../../core/ai/tableRowFilter';

// Classes mantidas no contrato JSON/validador e no modelo TFLite, porém ocultas na marcação/contagem em tela.
const CLASSES_OCULTAS_NA_TELA = new Set(['brown-fold-table']);

export interface ResultadoContagem {
  detections: Detection[];
  porClasse: Record<string, number>;
  total: number;
  duracaoMs: number;
}

export class ContarObjetos {
  constructor(private readonly detector: ObjectDetector) {}

  async execute(imageUri: string, cameraPitch?: number | null): Promise<ResultadoContagem> {
    const inicio = Date.now();
    const rawDetections = await this.detector.detect(imageUri);
    const detectionsVisiveis = rawDetections.filter(
      d => !CLASSES_OCULTAS_NA_TELA.has(d.label.toLowerCase()),
    );

    const detections = filtrarEParearDeteccoes(detectionsVisiveis, {cameraPitch});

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
    };
  }
}
