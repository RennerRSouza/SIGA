/** Coordenadas normalizadas [0,1], origem no canto superior esquerdo. */
export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GuideAnchor {
  /** Centro (x, y) normalizado [0,1] da box invisível de origem da linha guia. */
  x: number;
  y: number;
}

export interface Detection {
  box: BoundingBox;
  /** Caixa observada antes de recentralizar o marcador. null indica uma lacuna inferida. */
  maskBox?: BoundingBox | null;
  score: number;
  classId: number;
  label: string;
  /** Âncoras das boxes invisíveis de onde partem as linhas guia até o centro do objeto inteiro. */
  guideFrom?: GuideAnchor[];
  /** Indica se o centro foi predito a partir de uma única junta usando o corredor do par de filas. */
  predictedCenter?: boolean;
  /** Indica se o marcador foi adicionado manualmente pelo operador humano. */
  manual?: boolean;
}
