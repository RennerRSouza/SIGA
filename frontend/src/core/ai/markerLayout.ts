import { Detection } from '../../domain/entities/Detection';
import { calcularTamanhoMarcadorProgressivo } from './markerScale';
import { OrientationFrame } from './tableRowFilter';

export type MarkerLayoutMode = 'zigzag' | 'straight';

export interface MarkerLayoutOptions {
  canvasWidth: number;
  canvasHeight: number;
  cameraPitch?: number | null;
  frame?: OrientationFrame;
  mode?: MarkerLayoutMode;
}

export interface MarkerLayoutItem {
  index: number;
  labelNumber: number;
  objectX: number;
  objectY: number;
  badgeX: number;
  badgeY: number;
  fontSizePx: number;
  pillWidthPx: number;
  pillHeightPx: number;
  dotSizePx: number;
  lineThicknessPx: number;
  lane: -1 | 0 | 1;
  chainId: number;
  corridorW: number;
}

export interface BadgeOverlapStats {
  totalBadges: number;
  overlappingPairs: number;
  badgesWithOverlap: number;
  overlapRate: number;
  unreadablePairs: number;
  badgesUnreadable: number;
  unreadableRate: number;
  shiftedBadges: number;
}

interface InternalItem extends MarkerLayoutItem {
  det: Detection;
  isManual: boolean;
  l: number;
  t: number;
  corridorWPx: number;
  badgeTPx: number;
  anchorPxX: number;
  anchorPxY: number;
  px: number;
  py: number;
}

const DEFAULT_FRAME: OrientationFrame = {
  uL: { x: 0, y: -1 },
  uT: { x: 1, y: 0 },
};

const UNREADABLE_ELLIPSE_RATIO = 0.68;

function isEllipticalUnreadable(
  dx: number,
  dy: number,
  reqX: number,
  reqY: number,
): boolean {
  return Math.hypot(dx / Math.max(1, reqX), dy / Math.max(1, reqY)) < UNREADABLE_ELLIPSE_RATIO;
}

function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    return (min + max) / 2;
  }
  return Math.min(max, Math.max(min, value));
}

function clampItemInsideCanvas(
  item: InternalItem,
  canvasWidth: number,
  canvasHeight: number,
): void {
  item.px = clamp(
    item.px,
    item.pillWidthPx / 2 + 2,
    canvasWidth - item.pillWidthPx / 2 - 2,
  );
  item.py = clamp(
    item.py,
    item.pillHeightPx / 2 + 2,
    canvasHeight - item.pillHeightPx / 2 - 2,
  );
}

/**
 * Calcula o posicionamento visual dos marcadores numerados sem alterar `Detection.box`:
 * - Modo `'zigzag'` (v3): mantém todos os itens legíveis e todos os ímpares fixos na reta
 *   original (`lane = 0`). Apenas números pares pertencentes a trechos com dígitos ilegíveis
 *   deslocam-se suavemente numa única direção perpendicular à fila (lado da linha guia),
 *   preservando integralmente a ordem vertical em pilhas inclinadas.
 * - Modo `'straight'`: mantém todos os números alinhados no centro geométrico dos objetos.
 */
export function computeMarkerLayout(
  detections: Detection[],
  options: MarkerLayoutOptions,
): MarkerLayoutItem[] {
  if (detections.length === 0) {
    return [];
  }

  const canvasWidth = Math.max(1, options.canvasWidth);
  const canvasHeight = Math.max(1, options.canvasHeight);
  const mode: MarkerLayoutMode = options.mode ?? 'zigzag';
  const frame = options.frame ?? DEFAULT_FRAME;

  const scaleRatio = Math.max(200, Math.min(canvasWidth, canvasHeight)) / 400;
  const densityScale = detections.length > 110 ? 0.88 : detections.length > 65 ? 0.94 : 1.0;

  const rawUTx = frame.uT.x * canvasWidth;
  const rawUTy = frame.uT.y * canvasHeight;
  const uTPxPerNorm = Math.hypot(rawUTx, rawUTy) || canvasWidth;
  const isVert = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);

  const items: InternalItem[] = detections.map((det, index) => {
    const objectX = det.box.x + det.box.width / 2;
    const objectY = det.box.y + det.box.height / 2;
    const baseFont = calcularTamanhoMarcadorProgressivo(objectY, options.cameraPitch);
    const fontSizePx = Math.max(5.5, Number((baseFont * scaleRatio * densityScale).toFixed(1)));
    const digits = String(index + 1).length;
    const pillHeightPx = Math.max(9, Math.round(fontSizePx * 1.18));
    const pillWidthPx = Math.max(pillHeightPx, Math.round(fontSizePx * (0.64 * digits + 0.54)));
    const dotSizePx = Math.max(3, Math.round(fontSizePx * 0.34));
    const lineThicknessPx = Math.max(1, Math.min(2.5, Number((fontSizePx / 7.5).toFixed(1))));

    const hasGuide = Boolean(det.guideFrom && det.guideFrom.length > 0);
    const primaryAnchor = hasGuide ? det.guideFrom![0] : { x: det.box.x, y: det.box.y };
    const isManual = det.label === 'manual';

    let corridorW = 0.1;
    if (det.label === 'table_joint') {
      if (hasGuide) {
        const anchorDistT = Math.abs(
          (objectX - primaryAnchor.x) * frame.uT.x + (objectY - primaryAnchor.y) * frame.uT.y,
        );
        corridorW = Math.max(0.055, Math.min(0.32, anchorDistT * 2.0));
      } else {
        corridorW = 0.1;
      }
    } else {
      const boxExtT =
        Math.abs(det.box.width * frame.uT.x) + Math.abs(det.box.height * frame.uT.y);
      corridorW = Math.max(0.06, Math.min(0.36, boxExtT * 0.88));
    }

    const corridorWPx = corridorW * uTPxPerNorm;
    const badgeTPx = isVert ? pillWidthPx : pillHeightPx;

    const l = objectX * frame.uL.x + objectY * frame.uL.y;
    const t = objectX * frame.uT.x + objectY * frame.uT.y;

    const anchorPxX = clamp(
      objectX * canvasWidth,
      pillWidthPx / 2 + 2,
      canvasWidth - pillWidthPx / 2 - 2,
    );
    const anchorPxY = clamp(
      objectY * canvasHeight,
      pillHeightPx / 2 + 2,
      canvasHeight - pillHeightPx / 2 - 2,
    );

    return {
      index,
      labelNumber: index + 1,
      objectX,
      objectY,
      badgeX: anchorPxX / canvasWidth,
      badgeY: anchorPxY / canvasHeight,
      fontSizePx,
      pillWidthPx,
      pillHeightPx,
      dotSizePx,
      lineThicknessPx,
      lane: 0,
      chainId: -1,
      corridorW,
      det,
      isManual,
      l,
      t,
      corridorWPx,
      badgeTPx,
      anchorPxX,
      anchorPxY,
      px: anchorPxX,
      py: anchorPxY,
    };
  });

  const toPublicItem = (item: InternalItem): MarkerLayoutItem => ({
    index: item.index,
    labelNumber: item.labelNumber,
    objectX: item.objectX,
    objectY: item.objectY,
    badgeX: item.px / canvasWidth,
    badgeY: item.py / canvasHeight,
    fontSizePx: item.fontSizePx,
    pillWidthPx: item.pillWidthPx,
    pillHeightPx: item.pillHeightPx,
    dotSizePx: item.dotSizePx,
    lineThicknessPx: item.lineThicknessPx,
    lane: item.lane,
    chainId: item.chainId,
    corridorW: item.corridorW,
  });

  if (mode === 'straight') {
    return items.map(toPublicItem);
  }

  // 1) Agrupamento sequencial em cadeias por coluna/pilha sem mutar a ordem de numeração
  const chains: InternalItem[][] = [];
  let prevAuto: InternalItem | null = null;
  for (const item of items) {
    if (item.isManual) {
      item.chainId = -1;
      item.lane = 0;
      continue;
    }

    const startsNewChain =
      !prevAuto ||
      item.det.label !== prevAuto.det.label ||
      Math.abs(item.t - prevAuto.t) >
        Math.max(0.055, 0.55 * Math.max(prevAuto.corridorW, item.corridorW)) ||
      item.l < prevAuto.l - 0.03 ||
      item.l - prevAuto.l > 0.35;

    if (startsNewChain) {
      chains.push([item]);
    } else {
      chains[chains.length - 1].push(item);
    }
    item.chainId = chains.length - 1;
    prevAuto = item;
  }

  const isUnreadableStraight = (a: InternalItem, b: InternalItem): boolean => {
    const reqX = 0.5 * (a.pillWidthPx + b.pillWidthPx);
    const reqY = 0.5 * (a.pillHeightPx + b.pillHeightPx);
    return isEllipticalUnreadable(
      Math.abs(a.anchorPxX - b.anchorPxX),
      Math.abs(a.anchorPxY - b.anchorPxY),
      reqX,
      reqY,
    );
  };

  // Direção consensual por classe/rótulo para manter colunas paralelas alinhadas ao mesmo lado
  const guideSumByLabel = new Map<string, number>();
  for (const item of items) {
    if (item.isManual || !item.det.guideFrom || item.det.guideFrom.length === 0) {
      continue;
    }
    const g = item.det.guideFrom[0];
    const delta = isVert
      ? (g.x - item.objectX) * canvasWidth
      : (g.y - item.objectY) * canvasHeight;
    guideSumByLabel.set(item.det.label, (guideSumByLabel.get(item.det.label) ?? 0) + delta);
  }

  // 2) Deslocamento simples: somente pares em trechos ilegíveis movem em direção única
  for (const chain of chains) {
    if (chain.length < 2) {
      continue;
    }

    const labelGuideSum = guideSumByLabel.get(chain[0].det.label) ?? 0;
    const sideSign: -1 | 1 = isVert
      ? labelGuideSum < -1
        ? -1
        : 1
      : labelGuideSum > 1
        ? 1
        : -1;
    const shiftDir = isVert ? { x: sideSign, y: 0 } : { x: 0, y: sideSign };

    const targetEllipse = UNREADABLE_ELLIPSE_RATIO + 0.06;
    for (let k = 0; k < chain.length; k++) {
      const curr = chain[k];
      const unrPrev = k > 0 && isUnreadableStraight(chain[k - 1], curr);
      const unrNext = k < chain.length - 1 && isUnreadableStraight(curr, chain[k + 1]);
      if (!(unrPrev || unrNext) || curr.labelNumber % 2 !== 0) {
        continue;
      }

      let shiftPx = 0.82 * curr.badgeTPx;
      const neighbors: InternalItem[] = [];
      if (unrPrev) {
        neighbors.push(chain[k - 1]);
      }
      if (unrNext) {
        neighbors.push(chain[k + 1]);
      }
      for (const nb of neighbors) {
        const avgW = 0.5 * (curr.pillWidthPx + nb.pillWidthPx);
        const avgH = 0.5 * (curr.pillHeightPx + nb.pillHeightPx);
        const perpDist = isVert
          ? Math.abs(curr.anchorPxY - nb.anchorPxY) / Math.max(1, avgH)
          : Math.abs(curr.anchorPxX - nb.anchorPxX) / Math.max(1, avgW);
        const reqShiftNorm = Math.sqrt(Math.max(0, targetEllipse * targetEllipse - perpDist * perpDist));
        const avgT = isVert ? avgW : avgH;
        const relAlongShift =
          (curr.anchorPxX - nb.anchorPxX) * shiftDir.x +
          (curr.anchorPxY - nb.anchorPxY) * shiftDir.y;
        const needed = reqShiftNorm * avgT - relAlongShift;
        if (needed > shiftPx) {
          shiftPx = needed;
        }
      }

      const maxShiftPx = Math.min(
        1.05 * curr.badgeTPx,
        Math.max(0.95 * curr.badgeTPx, 0.48 * curr.corridorWPx),
      );
      shiftPx = clamp(shiftPx, 0.78 * curr.badgeTPx, maxShiftPx);

      curr.lane = sideSign;
      curr.px = curr.anchorPxX + shiftPx * shiftDir.x;
      curr.py = curr.anchorPxY + shiftPx * shiftDir.y;
      clampItemInsideCanvas(curr, canvasWidth, canvasHeight);
    }
  }

  return items.map(toPublicItem);
}

/**
 * Mede sobreposição geométrica e pares com dígitos ilegíveis entre pílulas no canvas.
 */
export function computeBadgeOverlapStats(
  items: MarkerLayoutItem[],
  canvasWidth: number,
  canvasHeight: number,
): BadgeOverlapStats {
  const totalBadges = items.length;
  const shiftedBadges = items.filter(it => it.lane !== 0).length;
  if (totalBadges < 2) {
    return {
      totalBadges,
      overlappingPairs: 0,
      badgesWithOverlap: 0,
      overlapRate: 0,
      unreadablePairs: 0,
      badgesUnreadable: 0,
      unreadableRate: 0,
      shiftedBadges,
    };
  }

  const w = Math.max(1, canvasWidth);
  const h = Math.max(1, canvasHeight);
  let overlappingPairs = 0;
  let unreadablePairs = 0;
  const overlappingIdx = new Set<number>();
  const unreadableIdx = new Set<number>();

  for (let i = 0; i < totalBadges; i++) {
    const a = items[i];
    const ax = a.badgeX * w;
    const ay = a.badgeY * h;
    for (let j = i + 1; j < totalBadges; j++) {
      const b = items[j];
      const bx = b.badgeX * w;
      const by = b.badgeY * h;
      const dx = Math.abs(ax - bx);
      const dy = Math.abs(ay - by);
      const reqX = 0.5 * (a.pillWidthPx + b.pillWidthPx);
      const reqY = 0.5 * (a.pillHeightPx + b.pillHeightPx);
      if (dx < reqX && dy < reqY) {
        overlappingPairs++;
        overlappingIdx.add(i);
        overlappingIdx.add(j);
      }
      if (isEllipticalUnreadable(dx, dy, reqX, reqY)) {
        unreadablePairs++;
        unreadableIdx.add(i);
        unreadableIdx.add(j);
      }
    }
  }

  return {
    totalBadges,
    overlappingPairs,
    badgesWithOverlap: overlappingIdx.size,
    overlapRate: overlappingIdx.size / totalBadges,
    unreadablePairs,
    badgesUnreadable: unreadableIdx.size,
    unreadableRate: unreadableIdx.size / totalBadges,
    shiftedBadges,
  };
}
