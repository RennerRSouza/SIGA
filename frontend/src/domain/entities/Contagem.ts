export interface ContextoTarefa {
  tarefaId: string;
  titulo: string;
  pedidoId?: string;
  etapa: 'Entrega' | 'Retirada' | 'Avulsa';
}

export interface PoliticaOperacional {
  tipoOperadorAlvo: string;
  toleranciaErroIaPct: number;
  limiteEdicaoManualPct: number;
  exigeJustificativa: boolean;
  bloquearExcessoEdicao: boolean;
  horarioInicio: string | null;
  horarioFim: string | null;
  versao: number;
}

export interface EvidenciaContagem {
  tarefa?: ContextoTarefa;
  fotoResultadoUri?: string;
  imagemRecebidaEm?: number;
  politicaLocal?: PoliticaOperacional;
  quantidadesManuais?: Record<string, number>;
}

export interface ReciboInventario {
  id: string;
  status: string;
  timestamp?: string;
  parecer?: string | null;
  podeRevogar?: boolean;
  podeNovaTentativa?: boolean;
}

export interface Contagem {
  recibo?: ReciboInventario;
  falhaEnvio?: string;
  estadoEnvio?: 'pendente' | 'incerto' | 'enviado' | 'revogado';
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
