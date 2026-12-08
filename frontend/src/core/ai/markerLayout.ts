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
  markerScale?: number;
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
 * - Modo `'zigzag'` (v3.2): mantém todos os itens legíveis fixos na reta original (`lane = 0`).
 *   Apenas em trechos com dígitos ilegíveis aplica um micro-deslocamento simétrico suave
 *   (`-half` para ímpares / `+half` para pares em cadeias contínuas) perpendicular à fila,
 *   com trava de equilíbrio para que as linhas guia não sumam nem atravessem o objeto,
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
  const markerScale =
    options.markerScale != null && Number.isFinite(options.markerScale) && options.markerScale > 0
      ? options.markerScale
      : 1;
  const minPillPx = markerScale < 1 ? 5 : 9;
  const minDotPx = markerScale < 1 ? 2 : 3;
  const minLinePx = markerScale < 1 ? 0.75 : 1;

  const rawUTx = frame.uT.x * canvasWidth;
  const rawUTy = frame.uT.y * canvasHeight;
  const uTPxPerNorm = Math.hypot(rawUTx, rawUTy) || canvasWidth;
  const isVert = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);

  const items: InternalItem[] = detections.map((det, index) => {
    const objectX = det.box.x + det.box.width / 2;
    const objectY = det.box.y + det.box.height / 2;
    const baseFont = calcularTamanhoMarcadorProgressivo(objectY, options.cameraPitch);
    const unscaledFont = Math.max(5.5, baseFont * scaleRatio * densityScale);
    const fontSizePx = Math.max(
      3,
      Number((unscaledFont * markerScale).toFixed(1)),
    );
    const digits = String(index + 1).length;
    const pillHeightPx = Math.max(minPillPx, Math.round(fontSizePx * 1.18));
    const pillWidthPx = Math.max(pillHeightPx, Math.round(fontSizePx * (0.64 * digits + 0.54)));
    const dotSizePx = Math.max(minDotPx, Math.round(fontSizePx * 0.34));
    const lineThicknessPx = Math.max(
      minLinePx,
      Math.min(3, Number((fontSizePx / 7.5).toFixed(1))),
    );

    const hasGuide = Boolean(det.guideFrom && det.guideFrom.length > 0);
    const primaryAnchor = hasGuide ? det.guideFrom![0] : { x: det.box.x, y: det.box.y };
    const isManual = Boolean(det.manual) || det.label === 'manual';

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

  // 2) Micro-deslocamento simétrico suave apenas em trechos ilegíveis + trava de equilíbrio de linha guia
  for (const chain of chains) {
    if (chain.length < 2) {
      continue;
    }

    const inUnreadable = chain.map((_, k) => {
      const unrPrev = k > 0 && isUnreadableStraight(chain[k - 1], chain[k]);
      const unrNext = k < chain.length - 1 && isUnreadableStraight(chain[k], chain[k + 1]);
      return unrPrev || unrNext;
    });

    const targetEllipse = UNREADABLE_ELLIPSE_RATIO + 0.06;
    const isMovingAway = (item: InternalItem, dirSign: -1 | 1): boolean => {
      const g = item.det.guideFrom?.[0];
      if (!g) {
        return false;
      }
      const guideVec = isVert
        ? item.anchorPxX - g.x * canvasWidth
        : item.anchorPxY - g.y * canvasHeight;
      if (Math.abs(guideVec) <= 1) {
        return false;
      }
      return Math.sign(dirSign) === Math.sign(guideVec);
    };

    // Escolhe paridade alternada por trecho contínuo evitando colisões na fronteira com vizinhos legíveis (lane=0)
    const sideSigns: Array<-1 | 1> = chain.map((_, k) => (k % 2 === 0 ? -1 : 1));
    let idxRun = 0;
    while (idxRun < chain.length) {
      if (!inUnreadable[idxRun]) {
        idxRun++;
        continue;
      }
      const runStart = idxRun;
      while (idxRun < chain.length && inUnreadable[idxRun]) {
        idxRun++;
      }
      const runEnd = idxRun - 1;

      const defaultStartSign: -1 | 1 = runStart % 2 === 0 ? -1 : 1;
      let bestCand: -1 | 1 = defaultStartSign;
      let bestScore = -Infinity;

      for (const cand of [-1, 1] as const) {
        const signAt = (k: number): -1 | 1 =>
          ((k - runStart) % 2 === 0 ? cand : (-cand as -1 | 1));
        let score = cand === defaultStartSign ? 0.1 : 0;

        if (runStart > 0) {
          const cur = chain[runStart];
          const nb = chain[runStart - 1];
          const dT = isVert ? cur.anchorPxX - nb.anchorPxX : cur.anchorPxY - nb.anchorPxY;
          const avgPerp = isVert
            ? 0.5 * (cur.pillHeightPx + nb.pillHeightPx)
            : 0.5 * (cur.pillWidthPx + nb.pillWidthPx);
          const dPerp = isVert
            ? Math.abs(cur.anchorPxY - nb.anchorPxY)
            : Math.abs(cur.anchorPxX - nb.anchorPxX);
          if (Math.abs(dT) > 1.5 && dPerp < targetEllipse * avgPerp) {
            score += Math.sign(cand) === Math.sign(dT) ? 2 : -2;
          }
        }

        if (runEnd < chain.length - 1) {
          const cur = chain[runEnd];
          const nb = chain[runEnd + 1];
          const endSign = signAt(runEnd);
          const dT = isVert ? cur.anchorPxX - nb.anchorPxX : cur.anchorPxY - nb.anchorPxY;
          const avgPerp = isVert
            ? 0.5 * (cur.pillHeightPx + nb.pillHeightPx)
            : 0.5 * (cur.pillWidthPx + nb.pillWidthPx);
          const dPerp = isVert
            ? Math.abs(cur.anchorPxY - nb.anchorPxY)
            : Math.abs(cur.anchorPxX - nb.anchorPxX);
          if (Math.abs(dT) > 1.5 && dPerp < targetEllipse * avgPerp) {
            score += Math.sign(endSign) === Math.sign(dT) ? 2 : -2;
          }
        }

        if (score > bestScore) {
          bestScore = score;
          bestCand = cand;
        }
      }

      for (let k = runStart; k <= runEnd; k++) {
        sideSigns[k] = (k - runStart) % 2 === 0 ? bestCand : (-bestCand as -1 | 1);
      }
    }

    for (let k = 0; k < chain.length; k++) {
      if (!inUnreadable[k]) {
        continue;
      }
      const curr = chain[k];
      const sideSign = sideSigns[k];
      const unrPrev = k > 0 && isUnreadableStraight(chain[k - 1], curr);
      const unrNext = k < chain.length - 1 && isUnreadableStraight(curr, chain[k + 1]);

      let halfShiftPx = 0.42 * curr.badgeTPx;
      const neighbors: Array<{ item: InternalItem; oppSign: -1 | 1 }> = [];
      if (unrPrev) {
        neighbors.push({ item: chain[k - 1], oppSign: sideSigns[k - 1] });
      }
      if (unrNext) {
        neighbors.push({ item: chain[k + 1], oppSign: sideSigns[k + 1] });
      }

      for (const { item: nb } of neighbors) {
        const avgW = 0.5 * (curr.pillWidthPx + nb.pillWidthPx);
        const avgH = 0.5 * (curr.pillHeightPx + nb.pillHeightPx);
        const perpDist = isVert
          ? Math.abs(curr.anchorPxY - nb.anchorPxY) / Math.max(1, avgH)
          : Math.abs(curr.anchorPxX - nb.anchorPxX) / Math.max(1, avgW);
        const reqSepNorm = Math.sqrt(
          Math.max(0, targetEllipse * targetEllipse - perpDist * perpDist),
        );
        const avgT = isVert ? avgW : avgH;
        const relAlongSide = isVert
          ? (curr.anchorPxX - nb.anchorPxX) * sideSign
          : (curr.anchorPxY - nb.anchorPxY) * sideSign;
        const totalNeeded = reqSepNorm * avgT - relAlongSide;
        const neededHalf = 0.5 * totalNeeded;
        if (neededHalf > halfShiftPx) {
          halfShiftPx = neededHalf;
        }
      }

      halfShiftPx = clamp(halfShiftPx, 0.40 * curr.badgeTPx, 0.62 * curr.badgeTPx);

      const g = curr.det.guideFrom?.[0];
      if (g) {
        const guideVec = isVert
          ? curr.anchorPxX - g.x * canvasWidth
          : curr.anchorPxY - g.y * canvasHeight;
        const guideDist = Math.abs(guideVec);
        const towardAnchor = guideDist > 1 && Math.sign(sideSign) === -Math.sign(guideVec);
        if (towardAnchor) {
          const minGuideDist = Math.min(
            guideDist * 0.85,
            Math.max(guideDist * 0.48, curr.badgeTPx * 0.5 + curr.dotSizePx * 0.5 + 2),
          );
          const maxTowardShift = Math.max(0, guideDist - minGuideDist);
          halfShiftPx = Math.min(halfShiftPx, maxTowardShift);
        } else {
          const maxAwayShift =
            guideDist > 1
              ? Math.min(
                  0.62 * curr.badgeTPx,
                  Math.max(0.42 * curr.badgeTPx, guideDist * 0.45),
                )
              : 0.62 * curr.badgeTPx;
          halfShiftPx = Math.min(halfShiftPx, maxAwayShift);
        }
      }

      curr.lane = halfShiftPx > 0.5 ? sideSign : 0;
      if (isVert) {
        curr.px = curr.anchorPxX + halfShiftPx * sideSign;
      } else {
        curr.py = curr.anchorPxY + halfShiftPx * sideSign;
      }
      clampItemInsideCanvas(curr, canvasWidth, canvasHeight);
    }

    // Transferência de déficit para garantir zero pares ilegíveis (inclusive na fronteira com lane=0)
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 1; k < chain.length; k++) {
        const a = chain[k - 1];
        const b = chain[k];
        const dx = Math.abs(a.px - b.px);
        const dy = Math.abs(a.py - b.py);
        const avgW = 0.5 * (a.pillWidthPx + b.pillWidthPx);
        const avgH = 0.5 * (a.pillHeightPx + b.pillHeightPx);
        if (!isEllipticalUnreadable(dx, dy, avgW, avgH)) {
          continue;
        }

        const perpDist = isVert
          ? Math.abs(a.py - b.py) / Math.max(1, avgH)
          : Math.abs(a.px - b.px) / Math.max(1, avgW);
        const reqSepNorm = Math.sqrt(
          Math.max(0, targetEllipse * targetEllipse - perpDist * perpDist),
        );
        const avgT = isVert ? avgW : avgH;
        const curSep = isVert ? dx : dy;
        let remaining = Math.max(0, reqSepNorm * avgT - curSep);
        if (remaining <= 0) {
          continue;
        }

        const applyExtra = (
          item: InternalItem,
          dirSign: -1 | 1,
          delta: number,
          capRatio = 0.88,
        ): number => {
          if (delta <= 0) {
            return 0;
          }
          const curOffset = isVert ? item.px - item.anchorPxX : item.py - item.anchorPxY;
          const cap = capRatio * item.badgeTPx;
          const curInDir = curOffset * dirSign;
          const room = Math.max(0, cap - curInDir);
          const applied = Math.min(delta, room);
          if (applied <= 0) {
            return 0;
          }
          const newOffset = curOffset + applied * dirSign;
          if (isVert) {
            item.px = item.anchorPxX + newOffset;
          } else {
            item.py = item.anchorPxY + newOffset;
          }
          clampItemInsideCanvas(item, canvasWidth, canvasHeight);
          const clampedOffset = isVert
            ? item.px - item.anchorPxX
            : item.py - item.anchorPxY;
          item.lane = Math.abs(clampedOffset) > 0.5 ? (clampedOffset > 0 ? 1 : -1) : 0;
          return applied;
        };

        if (inUnreadable[k - 1] !== inUnreadable[k]) {
          const shifted = inUnreadable[k - 1] ? a : b;
          const unshifted = inUnreadable[k - 1] ? b : a;
          const diff = isVert ? unshifted.px - shifted.px : unshifted.py - shifted.py;
          const dirAway: -1 | 1 =
            Math.abs(diff) > 0.5
              ? diff >= 0
                ? 1
                : -1
              : shifted.lane !== 0
                ? (-shifted.lane as -1 | 1)
                : 1;
          const usedUnshifted = applyExtra(unshifted, dirAway, remaining, 0.55);
          remaining -= usedUnshifted;
          if (remaining > 0.2) {
            applyExtra(shifted, (-dirAway as -1 | 1), remaining, 0.88);
          }
          continue;
        }

        const sideA = sideSigns[k - 1];
        const sideB = sideSigns[k];
        const awayA = isMovingAway(a, sideA);
        const awayB = isMovingAway(b, sideB);

        if (awayA !== awayB) {
          const usedAway = awayA
            ? applyExtra(a, sideA, remaining)
            : applyExtra(b, sideB, remaining);
          remaining -= usedAway;
          if (remaining > 0.2) {
            if (awayA) {
              applyExtra(b, sideB, remaining);
            } else {
              applyExtra(a, sideA, remaining);
            }
          }
        } else {
          const half = remaining * 0.5;
          const usedA = applyExtra(a, sideA, half);
          const usedB = applyExtra(b, sideB, remaining - usedA);
          const leftover = remaining - usedA - usedB;
          if (leftover > 0.2) {
            applyExtra(a, sideA, leftover);
          }
        }
      }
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
