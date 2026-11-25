/**
 * POS-S3-13 — Escala dinâmica e progressiva dos marcadores pelo ângulo da câmera e profundidade 3D.
 *
 * Convenção (mesma de useCameraAngle.ts):
 *   pitch = atan2(y, sqrt(x² + z²))
 *   - celular deitado, câmera apontando p/ baixo (visão de topo) -> pitch ≈ 0°
 *   - celular em pé, câmera apontando p/ o horizonte (visão oblíqua) -> |pitch| ≈ 90°
 *
 * Em imagens oblíquas (ex: 75° ou fotos da galeria), os objetos na base (y ≈ 1.0)
 * estão próximos da câmera (escala 1.0 = 10px) e vão reduzindo progressivamente até
 * o topo da imagem (y ≈ 0.0), chegando a ~5px para acompanhar a perspectiva 3D.
 */

export interface MarkerScaleConfig {
  /** Tamanho do marcador/número (px) na base em visão padrão. */
  baseSize: number;
  /** Até este ângulo a variação de perspectiva é mínima. */
  flatAngleDeg: number;
  /** A partir deste ângulo a redução progressiva atinge força máxima. */
  obliqueAngleDeg: number;
  /** Fator mínimo (0-1) aplicado no método global legado. */
  minFactor: number;
  /** Limites absolutos em px. */
  minSizePx: number;
  maxSizePx: number;
}

export const DEFAULT_MARKER_SCALE_CONFIG: MarkerScaleConfig = {
  baseSize: 10,
  flatAngleDeg: 15,
  obliqueAngleDeg: 75,
  minFactor: 0.5,
  minSizePx: 5,
  maxSizePx: 24,
};

/**
 * Fator de escala global (0-1) a partir do pitch (compatibilidade PR #20).
 * Sem sensor (galeria / pitch null) -> fator 1.
 */
export function calcularFatorEscala(
  pitch: number | null | undefined,
  cfg: MarkerScaleConfig = DEFAULT_MARKER_SCALE_CONFIG,
): number {
  if (pitch == null || !Number.isFinite(pitch)) {
    return 1;
  }
  const desvio = Math.min(Math.abs(pitch), 90);
  if (desvio <= cfg.flatAngleDeg) {
    return 1;
  }
  if (desvio >= cfg.obliqueAngleDeg) {
    return cfg.minFactor;
  }
  const t = (desvio - cfg.flatAngleDeg) / (cfg.obliqueAngleDeg - cfg.flatAngleDeg);
  return 1 - t * (1 - cfg.minFactor);
}

/** Tamanho global do marcador em px apenas pelo pitch (compatibilidade PR #20). */
export function calcularTamanhoMarcador(
  pitch: number | null | undefined,
  cfg: MarkerScaleConfig = DEFAULT_MARKER_SCALE_CONFIG,
): number {
  const size = cfg.baseSize * calcularFatorEscala(pitch, cfg);
  return Math.round(Math.min(cfg.maxSizePx, Math.max(cfg.minSizePx, size)));
}

/**
 * Fator contínuo de profundidade geométrica 3D s(y, pitch) no intervalo [minScaleTop, 1.0].
 * - normalizedY = 1.0 (base da imagem / primeiro plano) -> s = 1.0
 * - normalizedY = 0.0 (topo da imagem / fundo) -> s reduz progressivamente conforme o ângulo
 * - pitch null/undefined (Galeria) -> assume inclinação oblíqua padrão (obliqueAngleDeg = 75°)
 */
export function calcularEscalaProfundidade3D(
  normalizedY: number,
  pitch: number | null | undefined,
  cfg: MarkerScaleConfig = DEFAULT_MARKER_SCALE_CONFIG,
): number {
  const yClamp = Number.isFinite(normalizedY) ? Math.min(1, Math.max(0, normalizedY)) : 0.5;
  const anguloEfetivo =
    pitch == null || !Number.isFinite(pitch) ? cfg.obliqueAngleDeg : Math.min(Math.abs(pitch), 90);

  let tAngulo: number;
  if (anguloEfetivo <= cfg.flatAngleDeg) {
    tAngulo = 0.25;
  } else if (anguloEfetivo >= cfg.obliqueAngleDeg) {
    tAngulo = 1.0;
  } else {
    tAngulo =
      0.25 + 0.75 * ((anguloEfetivo - cfg.flatAngleDeg) / (cfg.obliqueAngleDeg - cfg.flatAngleDeg));
  }

  const minScaleTop = Math.min(1, cfg.minSizePx / Math.max(1, cfg.baseSize));
  const profundidade = 1 - yClamp; // 0 na base, 1 no topo
  return 1 - profundidade * tAngulo * (1 - minScaleTop);
}

/**
 * Tamanho progressivo (px) do número na tela combinando altura Y e ângulo da câmera.
 * Em 75° (ou Galeria): começa com 14px na base (y=1.0) e reduz progressivamente até 6px no topo (y=0.0).
 */
export function calcularTamanhoMarcadorProgressivo(
  normalizedY: number,
  pitch: number | null | undefined,
  cfg: MarkerScaleConfig = DEFAULT_MARKER_SCALE_CONFIG,
): number {
  const size = cfg.baseSize * calcularEscalaProfundidade3D(normalizedY, pitch, cfg);
  return Math.round(Math.min(cfg.maxSizePx, Math.max(cfg.minSizePx, size)));
}
