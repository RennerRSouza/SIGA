import { Contagem } from '../../domain/entities/Contagem';

export interface ContagemRow {
  id: string;
  image_uri: string;
  recibo?: string | null;
  falha_envio?: string | null;
  evidencia?: string | null;
  total_detectado: number;
  total_confirmado: number;
  por_classe: string;
  por_classe_confirmada?: string | null;
  modelo_versao: string;
  criado_em: number;
  sincronizado: number;
  estado_envio?: Contagem['estadoEnvio'] | null;
  justificativa?: string | null;
  camera_pitch?: number | null;
  camera_roll?: number | null;
  latitude?: number | null;
  longitude?: number | null;
  endereco?: string | null;
}

export const toRow = (c: Contagem): ContagemRow => ({
  id: c.id,
  image_uri: c.imageUri,
  evidencia: c.evidencia ? JSON.stringify(c.evidencia) : null,
  total_detectado: c.totalDetectado,
  total_confirmado: c.totalConfirmado,
  por_classe: JSON.stringify(c.porClasse),
  por_classe_confirmada: c.porClasseConfirmada === undefined ? null : JSON.stringify(c.porClasseConfirmada),
  modelo_versao: c.modeloVersao,
  criado_em: c.criadoEm,
  sincronizado: c.sincronizado ? 1 : 0,
  estado_envio: c.estadoEnvio ?? (c.sincronizado ? 'enviado' : 'pendente'),
  justificativa: c.justificativa ?? null,
  camera_pitch: c.cameraPitch ?? null,
  camera_roll: c.cameraRoll ?? null,
  latitude: c.latitude ?? null,
  longitude: c.longitude ?? null,
  endereco: c.endereco ?? null,
});

export const fromRow = (r: ContagemRow): Contagem => ({
  id: r.id,
  imageUri: r.image_uri,
  falhaEnvio: r.falha_envio ?? undefined,
  recibo: r.recibo ? JSON.parse(r.recibo) : undefined,
  evidencia: r.evidencia == null ? undefined : JSON.parse(r.evidencia),
  totalDetectado: r.total_detectado,
  totalConfirmado: r.total_confirmado,
  porClasse: JSON.parse(r.por_classe),
  porClasseConfirmada: r.por_classe_confirmada == null ? undefined : JSON.parse(r.por_classe_confirmada),
  modeloVersao: r.modelo_versao,
  criadoEm: r.criado_em,
  sincronizado: r.sincronizado === 1,
  estadoEnvio: r.estado_envio ?? (r.sincronizado === 1 ? 'enviado' : 'incerto'),
  justificativa: r.justificativa ?? undefined,
  cameraPitch: r.camera_pitch ?? undefined,
  cameraRoll: r.camera_roll ?? undefined,
  latitude: r.latitude ?? undefined,
  longitude: r.longitude ?? undefined,
  endereco: r.endereco ?? undefined,
});
