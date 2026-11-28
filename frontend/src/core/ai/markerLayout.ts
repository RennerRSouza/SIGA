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
}

interface InternalItem extends MarkerLayoutItem {
  det: Detection;
  anchorX: number;
  anchorY: number;
  hasGuide: boolean;
  isManual: boolean;
  l: number;
  t: number;
  corridorWPx: number;
  badgeLPx: number;
  badgeTPx: number;
  txPx: number;
  tyPx: number;
  px: number;
  py: number;
}

const DEFAULT_FRAME: OrientationFrame = {
  uL: { x: 0, y: -1 },
  uT: { x: 1, y: 0 },
};

function clamp(value: number, min: number, max: number): number {
  if (min > max) {
    return (min + max) / 2;
  }
  return Math.min(max, Math.max(min, value));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Calcula o posicionamento visual dos marcadores numerados sem alterar `Detection.box`:
 * - Modo `'zigzag'`: organiza colunas densas em 2 ou 3 trilhos alternados dentro do corredor
 *   físico de cada pilha e aplica micro-relaxação 2D limitada para zerar sobreposições.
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
  const tDirPx = {
    x: rawUTx / uTPxPerNorm,
    y: rawUTy / uTPxPerNorm,
  };

  const rawULx = frame.uL.x * canvasWidth;
  const rawULy = frame.uL.y * canvasHeight;
  const uLPxPerNorm = Math.hypot(rawULx, rawULy) || canvasHeight;
  const lDirPx = {
    x: rawULx / uLPxPerNorm,
    y: rawULy / uLPxPerNorm,
  };

  // Eixo ortogonal a lDirPx no plano da tela (para clamping estável mesmo em aspect != 1)
  const dotTL = tDirPx.x * lDirPx.x + tDirPx.y * lDirPx.y;
  const rawOrthoX = tDirPx.x - dotTL * lDirPx.x;
  const rawOrthoY = tDirPx.y - dotTL * lDirPx.y;
  const orthoNorm = Math.hypot(rawOrthoX, rawOrthoY);
  const orthoTPx =
    orthoNorm > 1e-4
      ? { x: rawOrthoX / orthoNorm, y: rawOrthoY / orthoNorm }
      : { x: -lDirPx.y, y: lDirPx.x };

  const isVert = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);

  const items: InternalItem[] = detections.map((det, index) => {
    const objectX = det.box.x + det.box.width / 2;
    const objectY = det.box.y + det.box.height / 2;
    const baseFont = calcularTamanhoMarcadorProgressivo(objectY, options.cameraPitch);
    const fontSizePx = Math.max(5.5, Number((baseFont * scaleRatio * densityScale).toFixed(1)));
    const digits = String(index + 1).length;
    const pillHeightPx = Math.max(10, Math.round(fontSizePx * 1.28));
    const pillWidthPx = Math.max(pillHeightPx, Math.round(fontSizePx * (0.66 * digits + 0.62)));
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
    const badgeLPx = isVert ? pillHeightPx : pillWidthPx;
    const badgeTPx = isVert ? pillWidthPx : pillHeightPx;

    const l = objectX * frame.uL.x + objectY * frame.uL.y;
    const t = objectX * frame.uT.x + objectY * frame.uT.y;

    const minX = pillWidthPx / 2 + 2;
    const maxX = canvasWidth - pillWidthPx / 2 - 2;
    const minY = pillHeightPx / 2 + 2;
    const maxY = canvasHeight - pillHeightPx / 2 - 2;
    const clampedX = clamp(objectX * canvasWidth, minX, maxX);
    const clampedY = clamp(objectY * canvasHeight, minY, maxY);

    return {
      index,
      labelNumber: index + 1,
      objectX,
      objectY,
      badgeX: clampedX / canvasWidth,
      badgeY: clampedY / canvasHeight,
      fontSizePx,
      pillWidthPx,
      pillHeightPx,
      dotSizePx,
      lineThicknessPx,
      lane: 0,
      chainId: -1,
      corridorW,
      det,
      anchorX: primaryAnchor.x,
      anchorY: primaryAnchor.y,
      hasGuide,
      isManual,
      l,
      t,
      corridorWPx,
      badgeLPx,
      badgeTPx,
      txPx: clampedX,
      tyPx: clampedY,
      px: clampedX,
      py: clampedY,
    };
  });

  if (mode === 'straight') {
    return items.map(({
      index,
      labelNumber,
      objectX,
      objectY,
      badgeX,
      badgeY,
      fontSizePx,
      pillWidthPx,
      pillHeightPx,
      dotSizePx,
      lineThicknessPx,
      lane,
      chainId,
      corridorW,
    }) => ({
      index,
      labelNumber,
      objectX,
      objectY,
      badgeX,
      badgeY,
      fontSizePx,
      pillWidthPx,
      pillHeightPx,
      dotSizePx,
      lineThicknessPx,
      lane,
      chainId,
      corridorW,
    }));
  }

  // Agrupamento sequencial em cadeias por coluna/pilha sem mutar a ordem de numeração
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

  // Zigzag adaptativo 2-faixas / 3-faixas por cadeia
  for (const chain of chains) {
    if (chain.length < 2) {
      continue;
    }

    const ratios: number[] = [];
    const stepPxs: number[] = [];
    for (let k = 0; k < chain.length; k++) {
      const curr = chain[k];
      const prevDist =
        k > 0
          ? Math.hypot(
              (curr.objectX - chain[k - 1].objectX) * canvasWidth,
              (curr.objectY - chain[k - 1].objectY) * canvasHeight,
            )
          : Infinity;
      const nextDist =
        k < chain.length - 1
          ? Math.hypot(
              (chain[k + 1].objectX - curr.objectX) * canvasWidth,
              (chain[k + 1].objectY - curr.objectY) * canvasHeight,
            )
          : Infinity;
      const localStepPx = Math.min(prevDist, nextDist);
      stepPxs.push(localStepPx);
      ratios.push(localStepPx / Math.max(1, curr.badgeLPx));
    }

    const sortedRatios = [...ratios].sort((a, b) => a - b);
    const p25Ratio = percentile(sortedRatios, 0.25);
    const medCorridorWPx = median(chain.map(c => c.corridorWPx));
    const medBadgeTPx = median(chain.map(c => c.badgeTPx));

    const useThreeLanes = p25Ratio < 0.88 && medCorridorWPx >= 2.55 * medBadgeTPx;
    const lanePattern: ReadonlyArray<-1 | 0 | 1> = useThreeLanes ? [-1, 0, 1] : [-1, 1];

    for (let k = 0; k < chain.length; k++) {
      const curr = chain[k];
      const ratio = ratios[k];
      let densityWeight = 0;
      if (ratio <= 1.05) {
        densityWeight = 1;
      } else if (ratio < 1.65) {
        densityWeight = (1.65 - ratio) / (1.65 - 1.05);
      }

      if (densityWeight <= 0) {
        curr.lane = 0;
        continue;
      }

      const lane = lanePattern[k % lanePattern.length];
      curr.lane = lane;
      const maxCorridorAmp = 0.42 * curr.corridorWPx;
      const rawAmp = useThreeLanes
        ? Math.max(1.08 * curr.badgeTPx, 0.34 * curr.corridorWPx)
        : Math.max(0.62 * curr.badgeTPx, 0.3 * curr.corridorWPx);
      const ampPx = Math.min(maxCorridorAmp, rawAmp) * densityWeight;

      const rawTx = curr.objectX * canvasWidth + lane * ampPx * tDirPx.x;
      const rawTy = curr.objectY * canvasHeight + lane * ampPx * tDirPx.y;
      curr.txPx = clamp(rawTx, curr.pillWidthPx / 2 + 2, canvasWidth - curr.pillWidthPx / 2 - 2);
      curr.tyPx = clamp(
        rawTy,
        curr.pillHeightPx / 2 + 2,
        canvasHeight - curr.pillHeightPx / 2 - 2,
      );
      curr.px = curr.txPx;
      curr.py = curr.tyPx;
    }
  }

  // Micro-relaxação 2D limitada (16 iterações) para eliminar colisões residuais
  const RELAX_ITERS = 16;
  for (let iter = 0; iter < RELAX_ITERS; iter++) {
    let movedAny = false;
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j];
        const dx = b.px - a.px;
        const dy = b.py - a.py;
        const reqX = 0.5 * (a.pillWidthPx + b.pillWidthPx) + 2;
        const reqY = 0.5 * (a.pillHeightPx + b.pillHeightPx) + 2;
        const overlapX = reqX - Math.abs(dx);
        const overlapY = reqY - Math.abs(dy);

        if (overlapX <= 0 || overlapY <= 0) {
          continue;
        }
        if (a.isManual && b.isManual) {
          continue;
        }

        // Prefere empurrar no eixo transversal se houver quase empate
        const preferT = isVert
          ? overlapX <= overlapY * 1.25
          : overlapY <= overlapX * 1.25;
        let pushX = 0;
        let pushY = 0;
        if ((isVert && preferT) || (!isVert && !preferT)) {
          const signX = dx === 0 ? (a.lane !== 0 ? -a.lane : i % 2 === 0 ? -1 : 1) : Math.sign(dx);
          pushX = signX * (overlapX + 0.5);
        } else {
          const signY = dy === 0 ? (a.lane !== 0 ? -a.lane : i % 2 === 0 ? -1 : 1) : Math.sign(dy);
          pushY = signY * (overlapY + 0.5);
        }

        if (a.isManual) {
          b.px += pushX;
          b.py += pushY;
        } else if (b.isManual) {
          a.px -= pushX;
          a.py -= pushY;
        } else {
          a.px -= pushX * 0.5;
          a.py -= pushY * 0.5;
          b.px += pushX * 0.5;
          b.py += pushY * 0.5;
        }
        movedAny = true;
      }
    }

    if (!movedAny) {
      break;
    }

    // Restringe deriva máxima ao redor do alvo e bordas da imagem
    for (const item of items) {
      if (item.isManual) {
        item.px = item.txPx;
        item.py = item.tyPx;
        continue;
      }
      const dX = item.px - item.txPx;
      const dY = item.py - item.tyPx;
      const driftT = dX * orthoTPx.x + dY * orthoTPx.y;
      const driftL = dX * lDirPx.x + dY * lDirPx.y;
      const maxDriftT = Math.max(10, 0.28 * item.corridorWPx);
      const maxDriftL = 0.85 * item.badgeLPx;
      const clampedDriftT = clamp(driftT, -maxDriftT, maxDriftT);
      const clampedDriftL = clamp(driftL, -maxDriftL, maxDriftL);

      item.px = clamp(
        item.txPx + clampedDriftT * orthoTPx.x + clampedDriftL * lDirPx.x,
        item.pillWidthPx / 2 + 2,
        canvasWidth - item.pillWidthPx / 2 - 2,
      );
      item.py = clamp(
        item.tyPx + clampedDriftT * orthoTPx.y + clampedDriftL * lDirPx.y,
        item.pillHeightPx / 2 + 2,
        canvasHeight - item.pillHeightPx / 2 - 2,
      );
    }
  }

  return items.map(item => ({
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
  }));
}

/**
 * Mede quantos pares e marcadores individuais estão com pílulas visualmente sobrepostas no canvas.
 */
export function computeBadgeOverlapStats(
  items: MarkerLayoutItem[],
  canvasWidth: number,
  canvasHeight: number,
): BadgeOverlapStats {
  const totalBadges = items.length;
  if (totalBadges < 2) {
    return {
      totalBadges,
      overlappingPairs: 0,
      badgesWithOverlap: 0,
      overlapRate: 0,
    };
  }

  const w = Math.max(1, canvasWidth);
  const h = Math.max(1, canvasHeight);
  let overlappingPairs = 0;
  const overlappingIdx = new Set<number>();

  for (let i = 0; i < totalBadges; i++) {
    const a = items[i];
    const ax = a.badgeX * w;
    const ay = a.badgeY * h;
    for (let j = i + 1; j < totalBadges; j++) {
      const b = items[j];
      const bx = b.badgeX * w;
      const by = b.badgeY * h;
      const reqX = 0.5 * (a.pillWidthPx + b.pillWidthPx);
      const reqY = 0.5 * (a.pillHeightPx + b.pillHeightPx);
      if (Math.abs(ax - bx) < reqX && Math.abs(ay - by) < reqY) {
        overlappingPairs++;
        overlappingIdx.add(i);
        overlappingIdx.add(j);
      }
    }
  }

  return {
    totalBadges,
    overlappingPairs,
    badgesWithOverlap: overlappingIdx.size,
    overlapRate: overlappingIdx.size / totalBadges,
  };
}
