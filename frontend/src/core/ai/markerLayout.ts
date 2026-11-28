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
  isManual: boolean;
  l: number;
  t: number;
  corridorWPx: number;
  badgeLPx: number;
  badgeTPx: number;
  tightOffsetPx: number;
  anchorPxX: number;
  anchorPxY: number;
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
 * - Modo `'zigzag'`: preserva cada pilha como uma linha reta visual; mantém itens sem colisão
 *   no centro (`lane=0`) e organiza apenas trechos sobrepostos em 2 faixas justapostas
 *   `(esquerda) || (direita)` rente à linha original, mantendo ordem monotônica.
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
  const splitDirPx = isVert ? { x: 1, y: 0 } : { x: 0, y: 1 };
  const progDirPx = isVert
    ? { x: 0, y: frame.uL.y <= 0 ? -1 : 1 }
    : { x: frame.uL.x >= 0 ? 1 : -1, y: 0 };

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
    const badgeLPx = isVert ? pillHeightPx : pillWidthPx;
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

    const tightOffsetPx = isVert
      ? 0.5 * pillWidthPx + 1.5
      : 0.5 * pillHeightPx + 1.5;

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
      badgeLPx,
      badgeTPx,
      tightOffsetPx,
      anchorPxX,
      anchorPxY,
      txPx: anchorPxX,
      tyPx: anchorPxY,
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

  const straightTouches = (a: InternalItem, b: InternalItem): boolean =>
    Math.abs(a.objectX * canvasWidth - b.objectX * canvasWidth) <
      0.5 * (a.pillWidthPx + b.pillWidthPx) + 2 &&
    Math.abs(a.objectY * canvasHeight - b.objectY * canvasHeight) <
      0.5 * (a.pillHeightPx + b.pillHeightPx) + 2;

  const pillsOverlapWithMargin = (
    a: InternalItem,
    b: InternalItem,
    marginX: number,
    marginY: number,
  ): { overlapX: number; overlapY: number } => {
    const reqX = 0.5 * (a.pillWidthPx + b.pillWidthPx) + marginX;
    const reqY = 0.5 * (a.pillHeightPx + b.pillHeightPx) + marginY;
    return {
      overlapX: reqX - Math.abs(b.px - a.px),
      overlapY: reqY - Math.abs(b.py - a.py),
    };
  };

  const minTransversePushToClear = (
    fixedItem: InternalItem,
    movedItem: InternalItem,
    relSign: number,
    marginX: number,
    marginY: number,
  ): number => {
    const dx = movedItem.px - fixedItem.px;
    const dy = movedItem.py - fixedItem.py;
    const reqX = 0.5 * (fixedItem.pillWidthPx + movedItem.pillWidthPx) + marginX;
    const reqY = 0.5 * (fixedItem.pillHeightPx + movedItem.pillHeightPx) + marginY;
    const overlapX = reqX - Math.abs(dx);
    const overlapY = reqY - Math.abs(dy);
    if (overlapX <= 0 || overlapY <= 0) {
      return 0;
    }
    const dirX = relSign * splitDirPx.x;
    const dirY = relSign * splitDirPx.y;
    const absDirX = Math.abs(dirX);
    const absDirY = Math.abs(dirY);
    const pushX =
      absDirX > 0.15
        ? dx * dirX >= 0
          ? overlapX / absDirX
          : (reqX + Math.abs(dx)) / absDirX
        : Infinity;
    const pushY =
      absDirY > 0.15
        ? dy * dirY >= 0
          ? overlapY / absDirY
          : (reqY + Math.abs(dy)) / absDirY
        : Infinity;
    const raw = Math.min(pushX, pushY);
    return Number.isFinite(raw) ? raw + 1 : 0;
  };

  // 2) Apenas trechos realmente sobrepostos se abrem em 2 faixas coladas (esquerda) || (direita)
  for (const chain of chains) {
    if (chain.length < 2) {
      continue;
    }

    const needsSplit = new Array<boolean>(chain.length).fill(false);
    for (let k = 0; k < chain.length; k++) {
      const touchesPrev = k > 0 && straightTouches(chain[k - 1], chain[k]);
      const touchesNext = k < chain.length - 1 && straightTouches(chain[k], chain[k + 1]);
      needsSplit[k] = touchesPrev || touchesNext;
    }

    let runIdx = 0;
    for (let k = 0; k < chain.length; k++) {
      const curr = chain[k];
      if (!needsSplit[k]) {
        curr.lane = 0;
        runIdx = 0;
        continue;
      }

      const lane: -1 | 1 = runIdx % 2 === 0 ? -1 : 1;
      runIdx++;
      curr.lane = lane;

      const ampPx = curr.tightOffsetPx;
      curr.txPx = curr.objectX * canvasWidth + lane * ampPx * splitDirPx.x;
      curr.tyPx = curr.objectY * canvasHeight + lane * ampPx * splitDirPx.y;
      curr.px = curr.txPx;
      curr.py = curr.tyPx;
      clampItemInsideCanvas(curr, canvasWidth, canvasHeight);
      curr.txPx = curr.px;
      curr.tyPx = curr.py;
    }

    // 3) Ajuste fino na própria faixa preservando rigorosamente a ordem visual na tela
    const leftRail = chain.filter(it => it.lane === -1);
    const rightRail = chain.filter(it => it.lane === 1);

    const clampItemDrift = (it: InternalItem) => {
      const dxAnchor = it.px - it.anchorPxX;
      const dyAnchor = it.py - it.anchorPxY;
      const curProgPx = dxAnchor * progDirPx.x + dyAnchor * progDirPx.y;
      const curSplitPx = dxAnchor * splitDirPx.x + dyAnchor * splitDirPx.y;

      const maxDriftL = 0.42 * it.badgeLPx;
      const clampedL = clamp(curProgPx, -maxDriftL, maxDriftL);

      const minSameSideT = 0.5 * it.tightOffsetPx;
      const maxSameSideT = Math.min(
        it.tightOffsetPx + 0.95 * it.badgeTPx,
        Math.max(it.tightOffsetPx + 0.65 * it.badgeTPx, 0.44 * it.corridorWPx),
      );
      const sideSign = it.lane === 0 ? 1 : it.lane;
      const clampedT =
        it.lane === 0
          ? 0
          : sideSign * clamp(curSplitPx * sideSign, minSameSideT, maxSameSideT);

      it.px = it.anchorPxX + clampedT * splitDirPx.x + clampedL * progDirPx.x;
      it.py = it.anchorPxY + clampedT * splitDirPx.y + clampedL * progDirPx.y;
      clampItemInsideCanvas(it, canvasWidth, canvasHeight);
    };

    for (let pass = 0; pass < 6; pass++) {
      let moved = false;

      // 3.1 Garante que itens da borda (±1) não encostem em vizinhos centrados (lane=0)
      for (let k = 0; k < chain.length - 1; k++) {
        const a = chain[k];
        const b = chain[k + 1];
        if ((a.lane === 0) === (b.lane === 0)) {
          continue;
        }
        const shifted = a.lane !== 0 ? a : b;
        const centered = a.lane === 0 ? a : b;
        const pushT = minTransversePushToClear(centered, shifted, shifted.lane, 1, 1);
        if (pushT > 0) {
          shifted.px += shifted.lane * pushT * splitDirPx.x;
          shifted.py += shifted.lane * pushT * splitDirPx.y;
          clampItemDrift(shifted);
          moved = true;
        }
      }

      // 3.2 Garante folga mínima entre faixas opostas (-1 vs +1) em colunas inclinadas/oblíquas
      for (let k = 0; k < chain.length - 1; k++) {
        const a = chain[k];
        if (a.lane === 0) {
          continue;
        }
        for (const d of [1, 3]) {
          if (k + d >= chain.length) {
            continue;
          }
          const b = chain[k + d];
          if (b.lane !== -a.lane) {
            continue;
          }
          const pushT = minTransversePushToClear(a, b, b.lane, 1, 1);
          if (pushT > 0) {
            a.px += 0.5 * pushT * a.lane * splitDirPx.x;
            a.py += 0.5 * pushT * a.lane * splitDirPx.y;
            b.px += 0.5 * pushT * b.lane * splitDirPx.x;
            b.py += 0.5 * pushT * b.lane * splitDirPx.y;
            clampItemDrift(a);
            clampItemDrift(b);
            moved = true;
          }
        }
      }

      // 3.3 Trata pares consecutivos na mesma faixa (esquerda ou direita) sem inverter ordem
      for (const rail of [leftRail, rightRail]) {
        for (let r = 0; r < rail.length - 1; r++) {
          const a = rail[r];
          const b = rail[r + 1];
          const ov1 = pillsOverlapWithMargin(a, b, 1, 1);
          if (ov1.overlapX <= 0 || ov1.overlapY <= 0) {
            continue;
          }

          // 3a) Pequena separação longitudinal monotônica (a para trás, b para frente)
          const pushL = Math.min(ov1.overlapX, ov1.overlapY) + 1;
          a.px -= 0.5 * pushL * progDirPx.x;
          a.py -= 0.5 * pushL * progDirPx.y;
          b.px += 0.5 * pushL * progDirPx.x;
          b.py += 0.5 * pushL * progDirPx.y;
          clampItemDrift(a);
          clampItemDrift(b);

          // Impede inversão longitudinal caso os limites tenham colidido
          if ((b.px - a.px) * progDirPx.x + (b.py - a.py) * progDirPx.y < 0) {
            const curLA = (a.px - a.anchorPxX) * progDirPx.x + (a.py - a.anchorPxY) * progDirPx.y;
            const curLB = (b.px - b.anchorPxX) * progDirPx.x + (b.py - b.anchorPxY) * progDirPx.y;
            const midL = 0.5 * (curLA + curLB);
            a.px += (midL - curLA) * progDirPx.x;
            a.py += (midL - curLA) * progDirPx.y;
            b.px += (midL - curLB) * progDirPx.x;
            b.py += (midL - curLB) * progDirPx.y;
          }

          // 3b) Em trechos ultra-comprimidos no fundo, abre levemente apenas 1 dos 2 para o mesmo lado
          const ov2 = pillsOverlapWithMargin(a, b, 0.5, 0.5);
          if (ov2.overlapX > 0 && ov2.overlapY > 0) {
            const target = r % 2 === 0 ? b : a;
            const other = target === b ? a : b;
            const nudgeT = minTransversePushToClear(other, target, target.lane, 0.5, 0.5);
            if (nudgeT > 0) {
              target.px += target.lane * nudgeT * splitDirPx.x;
              target.py += target.lane * nudgeT * splitDirPx.y;
              clampItemDrift(target);
            }
          }
          moved = true;
        }
      }

      // Garante monotonicidade global ao longo de toda a cadeia na direção visual progDirPx
      for (let k = 1; k < chain.length; k++) {
        const prev = chain[k - 1];
        const curr = chain[k];
        const objDelta =
          (curr.anchorPxX - prev.anchorPxX) * progDirPx.x +
          (curr.anchorPxY - prev.anchorPxY) * progDirPx.y;
        if (objDelta < 0) {
          continue;
        }
        const curPrevP = prev.px * progDirPx.x + prev.py * progDirPx.y;
        const curCurrP = curr.px * progDirPx.x + curr.py * progDirPx.y;
        if (curCurrP < curPrevP) {
          const midP = 0.5 * (curPrevP + curCurrP);
          prev.px += (midP - curPrevP) * progDirPx.x;
          prev.py += (midP - curPrevP) * progDirPx.y;
          curr.px += (midP - curCurrP) * progDirPx.x;
          curr.py += (midP - curCurrP) * progDirPx.y;
        }
      }

      if (!moved) {
        break;
      }
    }
  }

  // 4) Micro-ajuste entre colunas vizinhas distintas (limitado a <= 6px)
  const crossDrifts = items.map(() => 0);
  for (let pass = 0; pass < 3; pass++) {
    let movedCross = false;
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      if (a.isManual) {
        continue;
      }
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j];
        if (b.isManual || a.chainId === b.chainId) {
          continue;
        }
        const { overlapX, overlapY } = pillsOverlapWithMargin(a, b, 1, 1);
        if (overlapX <= 0 || overlapY <= 0) {
          continue;
        }
        const sepSign = (b.px - a.px) * splitDirPx.x + (b.py - a.py) * splitDirPx.y >= 0 ? 1 : -1;
        const step = Math.min(3, 0.5 * (Math.min(overlapX, overlapY) + 1));

        const nextDriftA = clamp(crossDrifts[i] - sepSign * step, -6, 6);
        const nextDriftB = clamp(crossDrifts[j] + sepSign * step, -6, 6);
        const deltaA = nextDriftA - crossDrifts[i];
        const deltaB = nextDriftB - crossDrifts[j];
        if (Math.abs(deltaA) > 0.01 || Math.abs(deltaB) > 0.01) {
          a.px += deltaA * splitDirPx.x;
          a.py += deltaA * splitDirPx.y;
          b.px += deltaB * splitDirPx.x;
          b.py += deltaB * splitDirPx.y;
          crossDrifts[i] = nextDriftA;
          crossDrifts[j] = nextDriftB;
          clampItemInsideCanvas(a, canvasWidth, canvasHeight);
          clampItemInsideCanvas(b, canvasWidth, canvasHeight);
          movedCross = true;
        }
      }
    }
    if (!movedCross) {
      break;
    }
  }

  return items.map(toPublicItem);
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
