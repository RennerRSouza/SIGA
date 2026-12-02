import { Contagem } from '../entities/Contagem';
import { ContagemRepository } from '../repositories/ContagemRepository';
import { ResultadoContagem } from './ContarObjetos';

export class SalvarContagem {
  constructor(
    private readonly repo: ContagemRepository,
    private readonly gerarId: () => string,
    private readonly modeloVersao: string
  ) {}

  async execute(params: {
    imageUri: string;
    evidencia?: Contagem['evidencia'];
    resultado: ResultadoContagem;
    totalConfirmado: number;
    porClasseConfirmada?: Record<string, number>;
    criadoEm?: number;
    justificativa?: string;
    cameraPitch?: number | null;
    cameraRoll?: number | null;
    latitude?: number | null;
    longitude?: number | null;
    endereco?: string | null;
  }, escopoEsperado?: string): Promise<Contagem> {
    if (params.totalConfirmado < 0) {
      throw new Error('O total confirmado não pode ser negativo.');
    }

    if (params.porClasseConfirmada !== undefined) {
      const valores = Object.values(params.porClasseConfirmada);
      if (valores.some(v => !Number.isInteger(v) || v < 0) || valores.reduce((sum, v) => sum + v, 0) !== params.totalConfirmado) {
        throw new Error('Quantidades confirmadas por classe inconsistentes com o total.');
      }
    }

    const contagem: Contagem = {
      id: this.gerarId(),
      imageUri: params.imageUri,
      evidencia: params.evidencia,
      totalDetectado: params.resultado.total,
      totalConfirmado: params.totalConfirmado,
      porClasse: params.resultado.porClasse,
      porClasseConfirmada: params.porClasseConfirmada,
      modeloVersao: params.resultado.modeloVersao ?? this.modeloVersao,
      criadoEm: params.criadoEm ?? Date.now(),
      sincronizado: false,
      justificativa: params.justificativa,
      cameraPitch: params.cameraPitch ?? null,
      cameraRoll: params.cameraRoll ?? null,
      latitude: params.latitude ?? null,
      longitude: params.longitude ?? null,
      endereco: params.endereco ?? null,
    };

    if (escopoEsperado === undefined) await this.repo.salvar(contagem);
    else await this.repo.salvar(contagem, escopoEsperado);
    return contagem;
  }
}
