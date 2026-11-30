import type {Detection} from './Detection';

export interface ContextoTarefa {
  tarefaId: string;
  titulo: string;
  pedidoId?: string;
  etapa: 'Entrega' | 'Retirada';
}

export interface EvidenciaContagem {
  tarefa?: ContextoTarefa;
  marcacoes?: Pick<Detection, 'box' | 'maskBox'>[];
}

export interface Contagem {
  evidencia?: EvidenciaContagem;
  id: string;
  imageUri: string;
  totalDetectado: number;   // O que a IA YOLO detectou
  totalConfirmado: number;  // O que o operador confirmou/ajustou manualmente
  porClasse: Record<string, number>; // Quantidades originais da IA
  porClasseConfirmada?: Record<string, number>; // Ausente em registros legados
  modeloVersao: string;
  criadoEm: number;        // Timestamp (epoch ms)
  sincronizado: boolean;
  justificativa?: string;   // Obrigatória se a divergência > 10% (exigência do SIGA Django)
  cameraPitch?: number | null;
  cameraRoll?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  endereco?: string | null;
}