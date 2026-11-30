/**
 * Algoritmo standalone (100% TypeScript puro, sem dependências de React Native)
 * para identificação de filas em qualquer orientação (vertical, horizontal ou oblíqua),
 * eliminação de marcações repetidas, pareamento de filas de `table_joint` por distância
 * com compensação de profundidade geométrica 3D e predição do centro do objeto inteiro.
 */

import {Detection, GuideAnchor} from '../../domain/entities/Detection';
import {calcularEscalaProfundidade3D} from './markerScale';
import {
  ImageRgbaBuffer,
  calibrateScrewSignature,
  scanForScrewInRoi,
} from './screwScanner';

export interface TableRowFilterConfig {
  /** Largura mínima física de um par de filas de table_joint na base (y=1.0), normalizada [0..1]. */
  minPairWidthBase: number;
  /** Largura máxima física de um par de filas de table_joint na base (y=1.0), normalizada [0..1]. */
  maxPairWidthBase: number;
  /** Tolerância transversal máxima na base para agrupar juntas na mesma fila longitudinal. */
  maxRowTransverseDriftBase: number;
  /** Fração do passo longitudinal característico abaixo da qual duas marcações na fila são duplicadas. */
  duplicateStepRatio: number;
  /** Passo longitudinal mínimo absoluto na base (y=1.0) para desduplicação intra-fila. */
  minDuplicateStepBase: number;
  /** Tolerância longitudinal na base para casar junta esquerda e direita da mesma mesa. */
  pairLongitudinalTolBase: number;
  /** Deslocamento curto da âncora da box invisível até o centro para objetos diretos. */
  directObjectGuideOffset: number;
}

export const DEFAULT_ROW_FILTER_CONFIG: TableRowFilterConfig = {
  minPairWidthBase: 0.065,
  maxPairWidthBase: 0.48,
  maxRowTransverseDriftBase: 0.032,
  duplicateStepRatio: 0.52,
  minDuplicateStepBase: 0.020,
  pairLongitudinalTolBase: 0.045,
  directObjectGuideOffset: 0.025,
};

export interface FilterRowOptions {
  cameraPitch?: number | null;
  config?: Partial<TableRowFilterConfig>;
  imageRgba?: ImageRgbaBuffer;
  enableScrewVerification?: boolean;
}

interface Vec2 {
  x: number;
  y: number;
}

export interface ProjectedJoint {
  det: Detection;
  cx: number;
  cy: number;
  l: number;
  t: number;
  scale: number;
  isPredictedSlot?: boolean;
  slotReason?: 'real_joint' | 'internal_gap' | 'lead_partner' | 'trail_partner';
  supportingStep?: number;
  requiresScrew?: boolean;
}

export type DiagnosticSlotSource = 'ai_detected' | 'assumed_no_ai';
export type DiagnosticSlotReason = 'real_joint' | 'internal_gap' | 'lead_partner' | 'trail_partner';
export type DiagnosticRowStatus =
  | 'paired_primary'
  | 'paired_secondary'
  | 'unpaired'
  | 'discarded_micro_row';

export interface DiagnosticJointPoint {
  cx: number;
  cy: number;
  l: number;
  t: number;
  score: number;
}

export interface DiagnosticSlot {
  cx: number;
  cy: number;
  l: number;
  t: number;
  centerX: number;
  centerY: number;
  source: DiagnosticSlotSource;
  reason: DiagnosticSlotReason;
  score: number;
  label: string;
  screwVerified?: boolean;
  screwScore?: number;
  screwSnapped?: boolean;
}

export interface RejectedAssumedSlot {
  cx: number;
  cy: number;
  reason: DiagnosticSlotReason;
  rejectReason: 'no_screw_found' | 'duplicate_screw' | 'cross_row_overlap';
  screwScore?: number;
}

export interface DiagnosticRow {
  id: number;
  jointCount: number;
  lMin: number;
  lMax: number;
  tAtMid: number;
  slope: number;
  intercept: number;
  lineStart: Vec2;
  lineEnd: Vec2;
  joints: DiagnosticJointPoint[];
  removedDuplicateJoints: DiagnosticJointPoint[];
  status: DiagnosticRowStatus;
}

export interface DiagnosticPair {
  pairIndex: number;
  rowLId: number;
  rowRId: number;
  primaryRowId: number;
  secondaryRowId: number;
  normWidth: number;
  slots: DiagnosticSlot[];
}

export interface TableRowFilterDiagnostics {
  orientationDeg: number;
  frame: OrientationFrame;
  rawRowCount: number;
  cleanRowCount: number;
  discardedMicroRows: DiagnosticRow[];
  cleanRows: DiagnosticRow[];
  pairs: DiagnosticPair[];
  unpairedRows: Array<{rowId: number; slots: DiagnosticSlot[]}>;
  rejectedAssumedSlots: RejectedAssumedSlot[];
  counts: {
    rawJoints: number;
    rawDirect: number;
    finalTotal: number;
    aiDetectedTables: number;
    assumedNoAiTables: number;
    rejectedAssumedTables: number;
    directObjects: number;
  };
}

export interface LineFit {
  slope: number; // dt / dl
  intercept: number; // t(0)
  evalAt: (l: number) => number;
}

export interface DetectedRow {
  id: number;
  joints: ProjectedJoint[];
  fit: LineFit;
  lMin: number;
  lMax: number;
  tAtMid: number;
}

export interface OrientationFrame {
  uL: Vec2;
  uT: Vec2;
}

const clamp01 = (v: number): number => Math.min(0.99, Math.max(0.01, v));

export function getDetectionCenter(d: Detection): Vec2 {
  return {
    x: d.box.x + d.box.width / 2,
    y: d.box.y + d.box.height / 2,
  };
}

function computeBoxIoU(a: Detection['box'], b: Detection['box']): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  if (inter <= 0) {
    return 0;
  }
  const area = a.width * a.height + b.width * b.height - inter;
  return area > 0 ? inter / area : 0;
}

function getJointAxisExtentL(box: Detection['box'], frame: OrientationFrame): number {
  if (Math.abs(frame.uL.y) >= 0.85) {
    return box.height;
  }
  if (Math.abs(frame.uL.x) >= 0.85) {
    return box.width;
  }
  return Math.min(box.width, box.height);
}

function projectPoint(p: Vec2, frame: OrientationFrame): {l: number; t: number} {
  return {
    l: p.x * frame.uL.x + p.y * frame.uL.y,
    t: p.x * frame.uT.x + p.y * frame.uT.y,
  };
}

function unprojectPoint(l: number, t: number, frame: OrientationFrame): Vec2 {
  return {
    x: l * frame.uL.x + t * frame.uT.x,
    y: l * frame.uL.y + t * frame.uT.y,
  };
}

function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function fitPlainLinearParams(
  points: Array<{l: number; t: number}>,
  isVerticalOrientation: boolean,
): {slope: number; intercept: number} {
  if (points.length === 0) {
    return {slope: 0, intercept: 0};
  }

  let sumL = 0;
  let sumT = 0;
  for (const p of points) {
    sumL += p.l;
    sumT += p.t;
  }
  const meanL = sumL / points.length;
  const meanT = sumT / points.length;

  const priorSlope = isVerticalOrientation
    ? Math.max(-0.55, Math.min(0.55, (0.5 - meanT) * 0.45))
    : 0;

  if (points.length === 1) {
    return {slope: priorSlope, intercept: meanT - priorSlope * meanL};
  }

  let num = 0;
  let den = 0;
  for (const p of points) {
    const dl = p.l - meanL;
    num += dl * (p.t - meanT);
    den += dl * dl;
  }

  const rawSlope = den > 1e-4 ? Math.max(-0.85, Math.min(0.85, num / den)) : priorSlope;
  const w = isVerticalOrientation ? Math.min(1, (points.length - 1) / 5) : 1;
  const slope = w * rawSlope + (1 - w) * priorSlope;
  const intercept = meanT - slope * meanL;
  return {slope, intercept};
}

function fitTransverseLine(
  points: Array<{l: number; t: number}>,
  isVerticalOrientation = true,
): LineFit {
  if (points.length === 0) {
    return {slope: 0, intercept: 0, evalAt: () => 0};
  }

  const {slope, intercept} = fitPlainLinearParams(points, isVerticalOrientation);
  const evalAt =
    points.length >= 8
      ? (l: number) => {
          const near = [...points].sort((a, b) => Math.abs(a.l - l) - Math.abs(b.l - l)).slice(0, 6);
          const local = fitPlainLinearParams(near, isVerticalOrientation);
          return local.slope * l + local.intercept;
        }
      : (l: number) => slope * l + intercept;

  return {
    slope,
    intercept,
    evalAt,
  };
}

/**
 * Estima a orientação longitudinal dominante (0° a 180°) das filas usando
 * histograma de alinhamento direcional por pares colineares (sem média circular
 * que distorce direções ortogonais em diagonais falsas).
 * Funciona igualmente para filas verticais, horizontais ou inclinadas.
 */
export function estimarOrientacaoDominante(points: Vec2[]): OrientationFrame {
  // Com menos de 4 pontos (ex: 1 única mesa com 2 juntas lado a lado), assume pilhas verticais
  if (points.length < 4) {
    return {uL: {x: 0, y: -1}, uT: {x: 1, y: 0}};
  }

  const scoreAngle = (rad: number): number => {
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const tx = -uy;
    const ty = ux;

    let total = 0;
    for (let i = 0; i < points.length; i++) {
      let bestFwdDl = Infinity;
      let bestFwdDt = 0;
      let bestBwdDl = Infinity;
      let bestBwdDt = 0;

      for (let j = 0; j < points.length; j++) {
        if (i === j) {
          continue;
        }
        const dx = points[j].x - points[i].x;
        const dy = points[j].y - points[i].y;
        const dl = dx * ux + dy * uy;
        const absDl = Math.abs(dl);
        if (absDl < 0.012 || absDl > 0.24) {
          continue;
        }
        const absDt = Math.abs(dx * tx + dy * ty);
        if (absDt > 0.03) {
          continue;
        }

        // Prefere o vizinho imediato mais alinhado (tolera leve afunilamento de perspectiva)
        const cost = absDl + absDt * 2.5;
        if (dl > 0) {
          if (cost < bestFwdDl + bestFwdDt * 2.5) {
            bestFwdDl = absDl;
            bestFwdDt = absDt;
          }
        } else if (cost < bestBwdDl + bestBwdDt * 2.5) {
          bestBwdDl = absDl;
          bestBwdDt = absDt;
        }
      }

      if (bestFwdDl < Infinity) {
        const align = Math.exp(-(bestFwdDt * bestFwdDt) / (2 * 0.022 * 0.022));
        total += align * (1 / (Math.max(bestFwdDl, 0.05) + 0.05));
      }
      if (bestBwdDl < Infinity) {
        const align = Math.exp(-(bestBwdDt * bestBwdDt) / (2 * 0.022 * 0.022));
        total += align * (1 / (Math.max(bestBwdDl, 0.05) + 0.05));
      }
      // Bônus de cadeia contínua ponderado pela uniformidade entre passo anterior e próximo
      // (filas reais têm passos uniformes; cortes entre pilhas alternam W_mesa vs vão estreito)
      if (bestFwdDl < Infinity && bestBwdDl < Infinity) {
        const ratio = Math.min(bestFwdDl, bestBwdDl) / Math.max(bestFwdDl, bestBwdDl);
        const avgDt = (bestFwdDt + bestBwdDt) / 2;
        const alignAvg = Math.exp(-(avgDt * avgDt) / (2 * 0.022 * 0.022));
        total += 16 * ratio * ratio * alignAvg;
      }
    }

    // Desempate sutil para pilhas verticais em grades simétricas
    if (Math.abs(uy) >= Math.abs(ux)) {
      total *= 1.03;
    }
    return total;
  };

  let bestDeg = 90;
  let bestScore = -1;
  for (let deg = 0; deg < 180; deg += 5) {
    const s = scoreAngle((deg * Math.PI) / 180);
    if (s > bestScore) {
      bestScore = s;
      bestDeg = deg;
    }
  }

  // Refinamento em passos de 1° ao redor do pico encontrado
  const coarseBest = bestDeg;
  for (let deg = coarseBest - 4; deg <= coarseBest + 4; deg++) {
    const normDeg = ((deg % 180) + 180) % 180;
    const s = scoreAngle((normDeg * Math.PI) / 180);
    if (s > bestScore) {
      bestScore = s;
      bestDeg = normDeg;
    }
  }

  // Para pilhas horizontais densas (>= 20 pontos), refina o ângulo pela nitidez do perfil de projeção transversal
  const coarseRad = (bestDeg * Math.PI) / 180;
  if (points.length >= 20 && Math.abs(Math.sin(coarseRad)) < Math.abs(Math.cos(coarseRad))) {
    const computeSharpness = (degVal: number): number => {
      const r = (degVal * Math.PI) / 180;
      const tx = -Math.sin(r);
      const ty = Math.cos(r);
      const ts = points.map(p => p.x * tx + p.y * ty);
      let sharp = 0;
      for (let b = -0.2; b <= 1.0; b += 0.004) {
        let count = 0;
        for (const t of ts) {
          if (t >= b && t < b + 0.008) {
            count++;
          }
        }
        sharp += count * count;
      }
      return sharp;
    };

    let bestSharp = -1;
    let sharpDeg = bestDeg;
    for (let dOffset = -10; dOffset <= 10; dOffset += 0.5) {
      const candDeg = (((coarseBest + dOffset) % 180) + 180) % 180;
      const sh = computeSharpness(candDeg);
      if (sh > bestSharp) {
        bestSharp = sh;
        sharpDeg = candDeg;
      }
    }
    bestDeg = sharpDeg;
  }

  if (bestScore <= 0) {
    return {uL: {x: 0, y: -1}, uT: {x: 1, y: 0}};
  }

  const theta = (bestDeg * Math.PI) / 180;
  let uLx = Math.cos(theta);
  let uLy = Math.sin(theta);

  // Convenção estável: verticais apontam de baixo para cima (uLy < 0); horizontais, esquerda -> direita (uLx > 0)
  if (Math.abs(uLy) >= Math.abs(uLx)) {
    if (uLy > 0) {
      uLx = -uLx;
      uLy = -uLy;
    }
  } else if (uLx < 0) {
    uLx = -uLx;
    uLy = -uLy;
  }

  // Vetor transversal perpendicular (+90° no sentido horário em coordenadas de imagem)
  const uT: Vec2 = {x: -uLy, y: uLx};
  return {uL: {x: uLx, y: uLy}, uT};
}

function fundirFragmentosDeFila(
  clusters: ProjectedJoint[][],
  isVerticalOrientation: boolean,
): ProjectedJoint[][] {
  const working = clusters.map(c => [...c].sort((a, b) => a.l - b.l));
  let merged = true;

  while (merged) {
    merged = false;
    working.sort((a, b) => b.length - a.length);

    for (let i = 0; i < working.length; i++) {
      for (let j = i + 1; j < working.length; j++) {
        const cA = working[i];
        const cB = working[j];
        const comb = [...cA, ...cB].sort((a, b) => a.l - b.l);

        let conflicts = 0;
        for (const pA of cA) {
          for (const pB of cB) {
            if (
              Math.abs(pA.l - pB.l) < 0.016 * pA.scale &&
              Math.abs(pA.t - pB.t) > 0.018 * pA.scale
            ) {
              conflicts++;
              if (conflicts > 2) {
                break;
              }
            }
          }
          if (conflicts > 2) {
            break;
          }
        }
        if (conflicts > 2) {
          continue;
        }

        const combParams = fitPlainLinearParams(comb, isVerticalOrientation);
        let maxRes = 0;
        let sumRes = 0;
        for (const p of comb) {
          const res =
            Math.abs(p.t - (combParams.slope * p.l + combParams.intercept)) / Math.max(0.45, p.scale);
          if (res > maxRes) {
            maxRes = res;
          }
          sumRes += res;
        }
        const meanRes = sumRes / comb.length;

        const [low, high] = cA[0].l <= cB[0].l ? [cA, cB] : [cB, cA];
        const lowParams = fitPlainLinearParams(low.slice(-6), isVerticalOrientation);
        const highParams = fitPlainLinearParams(high.slice(0, 6), isVerticalOrientation);
        const lJoin = 0.5 * (low[low.length - 1].l + high[0].l);
        const joinDiff = Math.abs(
          lowParams.slope * lJoin + lowParams.intercept - (highParams.slope * lJoin + highParams.intercept),
        );
        const slopeDiff = Math.abs(lowParams.slope - highParams.slope);

        const loOvl = Math.max(low[0].l, high[0].l);
        const hiOvl = Math.min(low[low.length - 1].l, high[high.length - 1].l);
        const minSpanL = Math.max(
          1e-4,
          Math.min(low[low.length - 1].l - low[0].l, high[high.length - 1].l - high[0].l),
        );
        const ovlRatio = Math.max(0, hiOvl - loOvl) / minSpanL;
        const globalAligned = maxRes < 0.036 && meanRes < 0.017;
        const smoothJoin = joinDiff < 0.028 && slopeDiff < 0.25 && meanRes < 0.028;
        const lGap = high[0].l - low[low.length - 1].l;
        const avgEndScale = 0.5 * (low[low.length - 1].scale + high[0].scale);
        const endDt = Math.abs(high[0].t - low[low.length - 1].t);
        const canMergeEndToEnd =
          (conflicts === 0 && lGap >= -0.025 && lGap <= 0.14) ||
          (low.length >= 4 && high.length >= 4 && conflicts <= 2 && lGap >= -0.03 && lGap <= 0.10);
        const endToEndContinuation =
          canMergeEndToEnd &&
          endDt <= Math.max(0.034, 0.045 * avgEndScale) &&
          joinDiff < 0.045 &&
          meanRes < 0.045;
        const smoothEndToEnd =
          conflicts <= 2 &&
          ovlRatio < 0.35 &&
          lGap < 0.22 &&
          joinDiff < 0.036 &&
          slopeDiff < 0.36 &&
          meanRes < 0.042;

        if ((conflicts <= 1 && (globalAligned || smoothJoin)) || endToEndContinuation || smoothEndToEnd) {
          working[i] = comb;
          working.splice(j, 1);
          merged = true;
          break;
        }
      }
      if (merged) {
        break;
      }
    }
  }

  return working;
}

/**
 * Agrupa detecções de `table_joint` em filas longitudinais ordenadas que nunca se cruzam,
 * unindo fragmentos em leque de perspectiva 3D e filtrando micro-filas de falsos positivos.
 */
export function identificarFilasTableJoint(
  joints: Detection[],
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
): DetectedRow[] {
  return identificarFilasTableJointDetalhado(joints, frame, pitch, cfg).rows;
}

function identificarFilasTableJointDetalhado(
  joints: Detection[],
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
): {rows: DetectedRow[]; discardedMicroRows: DetectedRow[]} {
  if (joints.length === 0) {
    return {rows: [], discardedMicroRows: []};
  }

  const isVerticalOrientation = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);
  const jointExtentsL = joints.map(
    j => Math.abs(j.box.width * frame.uL.x) + Math.abs(j.box.height * frame.uL.y),
  );
  const jointExtentsT = joints.map(
    j => Math.abs(j.box.width * frame.uT.x) + Math.abs(j.box.height * frame.uT.y),
  );
  const medJointExtentL = joints.length > 0 ? median(jointExtentsL) : 0.025;
  const medJointExtentT = joints.length > 0 ? median(jointExtentsT) : 0.025;

  const projected: ProjectedJoint[] = joints.map(det => {
    const c = getDetectionCenter(det);
    const {l, t} = projectPoint(c, frame);
    return {
      det,
      cx: c.x,
      cy: c.y,
      l,
      t,
      scale: calcularEscalaProfundidade3D(c.y, pitch),
    };
  });

  // Ordena pelo eixo longitudinal a partir da extremidade de maior escala (base / primeiro plano)
  projected.sort((a, b) => a.l - b.l);

  const clusters: ProjectedJoint[][] = [];
  const fits: LineFit[] = [];

  const isDenseHorizontal = !isVerticalOrientation && projected.length >= 20;
  const tGlobalMean = isDenseHorizontal
    ? projected.reduce((acc, p) => acc + p.t, 0) / projected.length
    : 0.5;
  const fitHorizontalPerspective = (pts: ProjectedJoint[]): LineFit => {
    const ml = pts.reduce((acc, p) => acc + p.l, 0) / pts.length;
    const mt = pts.reduce((acc, p) => acc + p.t, 0) / pts.length;
    const prior = Math.max(-0.15, Math.min(0.15, 0.045 + (tGlobalMean - mt) * 0.4));
    let num = 0;
    let den = 0;
    for (const p of pts) {
      const dl = p.l - ml;
      num += dl * (p.t - mt);
      den += dl * dl;
    }
    const rawSlope = den > 1e-3 ? Math.max(-0.18, Math.min(0.18, num / den)) : prior;
    const w = pts.length >= 6 ? 0.5 : 0;
    const slope = w * rawSlope + (1 - w) * prior;
    const intercept = mt - slope * ml;
    return {
      slope,
      intercept,
      evalAt: (l: number) => slope * l + intercept,
    };
  };

  // Pilhas horizontais densas sofrem escorço vertical no eixo transversal (filas mais próximas entre si)
  if (isDenseHorizontal) {
    const medScale = median(projected.map(p => p.scale)) || 0.75;
    const horizTol = Math.max(0.015, Math.min(0.055, medJointExtentT * 0.32));
    const horizMergeTol = Math.max(0.022, Math.min(0.075, medJointExtentT * 0.45));

    for (const pt of projected) {
      let bestIdx = -1;
      let bestDiff = Infinity;
      const localHorizTol = Math.max(
        horizTol,
        Math.min(0.032, horizTol * Math.min(1.5, pt.scale / Math.max(0.35, medScale))),
      );
      for (let r = 0; r < clusters.length; r++) {
        const diff = Math.abs(pt.t - fits[r].evalAt(pt.l));
        if (diff <= localHorizTol && diff < bestDiff) {
          bestDiff = diff;
          bestIdx = r;
        }
      }
      if (bestIdx >= 0) {
        clusters[bestIdx].push(pt);
        fits[bestIdx] = fitHorizontalPerspective(clusters[bestIdx]);
      } else {
        clusters.push([pt]);
        fits.push(fitHorizontalPerspective([pt]));
      }
    }

    let mergedHoriz = true;
    while (mergedHoriz) {
      mergedHoriz = false;
      clusters.sort((a, b) => b.length - a.length);
      for (let i = 0; i < clusters.length; i++) {
        for (let j = i + 1; j < clusters.length; j++) {
          const fA = fitHorizontalPerspective(clusters[i]);
          const fB = fitHorizontalPerspective(clusters[j]);
          const pairScale = median([
            ...clusters[i].map(p => p.scale),
            ...clusters[j].map(p => p.scale),
          ]) || medScale;
          const localMergeTol = Math.max(
            horizMergeTol,
            Math.min(0.045, horizMergeTol * Math.min(1.5, pairScale / Math.max(0.35, medScale))),
          );
          const lOverlapMid =
            0.5 *
            (Math.max(clusters[i][0].l, clusters[j][0].l) +
              Math.min(
                clusters[i][clusters[i].length - 1].l,
                clusters[j][clusters[j].length - 1].l,
              ));
          if (
            Math.abs(fA.evalAt(0.5) - fB.evalAt(0.5)) < localMergeTol ||
            Math.abs(fA.evalAt(lOverlapMid) - fB.evalAt(lOverlapMid)) < localMergeTol
          ) {
            clusters[i] = [...clusters[i], ...clusters[j]].sort((a, b) => a.l - b.l);
            clusters.splice(j, 1);
            mergedHoriz = true;
            break;
          }
        }
        if (mergedHoriz) {
          break;
        }
      }
    }
  } else {
    for (const pt of projected) {
      let bestIdx = -1;
      let bestDiff = Infinity;
      const maxDrift = Math.max(0.018, cfg.maxRowTransverseDriftBase * pt.scale);

      for (let r = 0; r < clusters.length; r++) {
        const cluster = clusters[r];
        const last = cluster[cluster.length - 1];
        const dl = pt.l - last.l;
        const maxDl = Math.max(cluster.length < 3 ? 0.16 : 0.26, medJointExtentL * 2.5);
        if (dl > maxDl) {
          continue;
        }

        const recent = cluster.slice(-7);
        const localFit = fitTransverseLine(recent, isVerticalOrientation);
        const predictedT = localFit.evalAt(pt.l);
        const diff = Math.abs(pt.t - predictedT);
        const sameHeight = dl < cfg.minDuplicateStepBase * pt.scale;
        // Na mesma altura longitudinal, só agrupa se for duplicata quase colada na mesma junta;
        // evita fundir a fila da pilha vizinha separada por um vão estreito (~20px).
        const allowedDrift = sameHeight ? Math.min(maxDrift, 0.014 * pt.scale) : maxDrift;
        if (diff <= allowedDrift && diff < bestDiff) {
          bestDiff = diff;
          bestIdx = r;
        }
      }

      if (bestIdx >= 0) {
        clusters[bestIdx].push(pt);
        fits[bestIdx] = fitTransverseLine(clusters[bestIdx], isVerticalOrientation);
      } else {
        clusters.push([pt]);
        fits.push(fitTransverseLine([pt], isVerticalOrientation));
      }
    }
  }

  const mergedClusters =
    !isVerticalOrientation && projected.length >= 20
      ? clusters.map(c => [...c].sort((a, b) => a.l - b.l))
      : fundirFragmentosDeFila(clusters, isVerticalOrientation);

  // Filtra falsos positivos (micro-filas isoladas quando há filas principais formadas)
  // e reabsorve iterativamente pontos colineares que estendem filas principais.
  const maxRowLen = mergedClusters.reduce((m, c) => Math.max(m, c.length), 0);
  let finalClusters: ProjectedJoint[][];
  const discardedClusters: ProjectedJoint[][] = [];
  if (maxRowLen >= 4) {
    const minValidLen = maxRowLen >= 6 ? Math.max(3, Math.round(maxRowLen * 0.28)) : 2;
    const major = mergedClusters.filter(c => c.length >= minValidLen);
    const minor = mergedClusters.filter(c => c.length < minValidLen);

    if (major.length > 0) {
      const lExtPad = Math.max(0.10, medJointExtentL * 2.2);
      const minorWithCluster = minor.map((mc, clusterIdx) => ({
        clusterIdx,
        pts: [...mc].sort((a, b) => a.l - b.l),
      }));
      let remaining = minorWithCluster.flatMap(m =>
        m.pts.map(pt => ({clusterIdx: m.clusterIdx, pt})),
      );

      for (let pass = 0; pass < 3 && remaining.length > 0; pass++) {
        let absorbedAny = false;
        const nextRemaining: typeof remaining = [];

        for (const item of remaining) {
          const {pt} = item;
          let bestMajIdx = -1;
          let bestDist = Infinity;
          const absorbTol = Math.max(0.026, 0.042 * pt.scale, medJointExtentT * 0.45);

          for (let mIdx = 0; mIdx < major.length; mIdx++) {
            const maj = major[mIdx];
            const majMinL = maj[0].l;
            const majMaxL = maj[maj.length - 1].l;
            if (pt.l < majMinL - lExtPad || pt.l > majMaxL + lExtPad) {
              continue;
            }
            const near = [...maj]
              .sort((a, b) => Math.abs(a.l - pt.l) - Math.abs(b.l - pt.l))
              .slice(0, 6);
            const localParams = fitPlainLinearParams(near, isVerticalOrientation);
            const distT = Math.abs(pt.t - (localParams.slope * pt.l + localParams.intercept));
            if (distT <= absorbTol && distT < bestDist) {
              bestDist = distT;
              bestMajIdx = mIdx;
            }
          }

          if (bestMajIdx >= 0) {
            major[bestMajIdx].push(pt);
            major[bestMajIdx].sort((a, b) => a.l - b.l);
            absorbedAny = true;
          } else {
            nextRemaining.push(item);
          }
        }

        remaining = nextRemaining;
        if (!absorbedAny) {
          break;
        }
      }

      const byCluster = new Map<number, ProjectedJoint[]>();
      for (const item of remaining) {
        const list = byCluster.get(item.clusterIdx) ?? [];
        list.push(item.pt);
        byCluster.set(item.clusterIdx, list);
      }
      byCluster.forEach(pts => {
        if (pts.length > 0) {
          discardedClusters.push(pts);
        }
      });

      finalClusters = major;
    } else {
      finalClusters = mergedClusters;
    }
  } else {
    finalClusters = mergedClusters;
  }

  const allL = finalClusters.flatMap(c => c.map(p => p.l));
  const lGlobalMin = allL.length > 0 ? Math.min(...allL) : 0;
  const lGlobalMax = allL.length > 0 ? Math.max(...allL) : 1;
  const lMid = (lGlobalMin + lGlobalMax) / 2;

  const buildDetectedRows = (clusterList: ProjectedJoint[][]): DetectedRow[] =>
    clusterList.map((pts, idx) => {
      const ordered = [...pts].sort((a, b) => a.l - b.l);
      const fit = isDenseHorizontal
        ? fitHorizontalPerspective(ordered)
        : fitTransverseLine(ordered, isVerticalOrientation);
      return {
        id: idx,
        joints: ordered,
        fit,
        lMin: ordered[0].l,
        lMax: ordered[ordered.length - 1].l,
        tAtMid: fit.evalAt(lMid),
      };
    });

  const rows: DetectedRow[] = buildDetectedRows(finalClusters);

  // Ordena transversalmente (esquerda -> direita ou cima -> baixo)
  rows.sort((a, b) => a.tAtMid - b.tAtMid);
  rows.forEach((r, idx) => {
    r.id = idx;
  });

  // Regulariza inclinações caso duas retas se cruzem no domínio da imagem
  const minGap = 0.008;
  for (let i = 0; i < rows.length - 1; i++) {
    const rA = rows[i];
    const rB = rows[i + 1];
    const crossesStart = rA.fit.evalAt(lGlobalMin) + minGap > rB.fit.evalAt(lGlobalMin);
    const crossesEnd = rA.fit.evalAt(lGlobalMax) + minGap > rB.fit.evalAt(lGlobalMax);
    if (crossesStart || crossesEnd) {
      const avgSlope = (rA.fit.slope + rB.fit.slope) / 2;
      const meanTA = median(rA.joints.map(j => j.t - avgSlope * j.l));
      const meanTB = median(rB.joints.map(j => j.t - avgSlope * j.l));
      rA.fit = {
        slope: avgSlope,
        intercept: meanTA,
        evalAt: l => avgSlope * l + meanTA,
      };
      rB.fit = {
        slope: avgSlope,
        intercept: meanTB,
        evalAt: l => avgSlope * l + meanTB,
      };
      rA.tAtMid = rA.fit.evalAt(lMid);
      rB.tAtMid = rB.fit.evalAt(lMid);
    }
  }

  const discardedMicroRows = buildDetectedRows(discardedClusters).map((r, idx) => ({
    ...r,
    id: -(idx + 1),
  }));

  return {rows, discardedMicroRows};
}

/**
 * Cria um estimador de passo longitudinal centro-a-centro dependente da altura na imagem `l`.
 * Em imagens oblíquas 3D, a distância entre objetos na base (ex: ~0.047) é até 3.5x maior
 * que no topo (ex: ~0.013); a janela local por altura captura essa variação real.
 */
export function criarEstimadorPassoPorAltura(
  rows: Array<DetectedRow | null | undefined>,
  pitch?: number | null,
  cfg: TableRowFilterConfig = DEFAULT_ROW_FILTER_CONFIG,
  minStepFloorBase = 0.011,
): (lQuery: number, yQuery?: number) => number {
  interface StepSample {
    l: number;
    dl: number;
    scale: number;
  }

  const samples: StepSample[] = [];
  for (const row of rows) {
    if (!row || row.joints.length < 2) {
      continue;
    }
    const ordered = [...row.joints].sort((a, b) => a.l - b.l);
    for (let i = 0; i < ordered.length - 1; i++) {
      const dl = Math.abs(ordered[i + 1].l - ordered[i].l);
      const lMid = (ordered[i].l + ordered[i + 1].l) / 2;
      const avgY = (ordered[i].cy + ordered[i + 1].cy) / 2;
      const scale = calcularEscalaProfundidade3D(avgY, pitch);
      if (dl >= Math.max(0.0045, 0.009 * scale) && dl <= 0.45) {
        samples.push({l: lMid, dl, scale});
      }
    }
  }

  if (samples.length === 0) {
    return (_lQuery: number, yQuery = 0.5) => {
      const s = calcularEscalaProfundidade3D(yQuery, pitch);
      return Math.max(
        Math.max(0.005, minStepFloorBase * s),
        cfg.minDuplicateStepBase * s,
      );
    };
  }

  return (lQuery: number, yQuery?: number): number => {
    const queryScale =
      yQuery !== undefined ? calcularEscalaProfundidade3D(yQuery, pitch) : undefined;
    const near = [...samples]
      .sort((a, b) => Math.abs(a.l - lQuery) - Math.abs(b.l - lQuery))
      .slice(0, Math.min(10, samples.length));

    const effScale = queryScale ?? (near.length > 0 ? median(near.map(s => s.scale)) : 0.75);
    const localFloor = Math.max(0.005, minStepFloorBase * effScale);

    const projectedDls = near
      .map(s => {
        const targetScale = queryScale ?? s.scale;
        return s.dl * (targetScale / Math.max(0.25, s.scale));
      })
      .sort((a, b) => a - b);

    const minPhysicalUnit = Math.max(0.0045, localFloor * 0.65);
    const valid = projectedDls.filter(x => x >= minPhysicalUnit);
    const pool = valid.length > 0 ? valid : projectedDls;
    const ref = pool[Math.floor(pool.length * 0.25)];
    const unit = pool.filter(x => x <= 1.55 * ref);
    return Math.max(localFloor, unit.length > 0 ? median(unit) : ref);
  };
}

/**
 * Elimina marcações repetidas na mesma posição longitudinal dentro da fila,
 * respeitando a variação real da distância entre objetos conforme a altura da imagem.
 */
export function eliminarRepetidasNaFila(
  row: DetectedRow,
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
  allRowsContext?: DetectedRow[],
): DetectedRow {
  return eliminarRepetidasNaFilaDetalhado(row, frame, pitch, cfg, allRowsContext).row;
}

function getMedianJointExtents(
  joints: Detection[],
  frame: OrientationFrame,
  pitch?: number | null,
): {medL: number; medNormL: number; medT: number; medW: number; medH: number} {
  if (joints.length === 0) {
    return {medL: 0.025, medNormL: 0.025, medT: 0.025, medW: 0.025, medH: 0.025};
  }
  const ls = joints.map(j => getJointAxisExtentL(j.box, frame));
  const normLs = joints.map(j => {
    const cy = j.box.y + j.box.height / 2;
    const s = Math.max(0.35, calcularEscalaProfundidade3D(cy, pitch));
    return getJointAxisExtentL(j.box, frame) / s;
  });
  const ts = joints.map(j => Math.abs(j.box.width * frame.uT.x) + Math.abs(j.box.height * frame.uT.y));
  const ws = joints.map(j => j.box.width);
  const hs = joints.map(j => j.box.height);
  return {
    medL: Math.max(0.008, median(ls)),
    medNormL: Math.max(0.010, median(normLs)),
    medT: Math.max(0.015, median(ts)),
    medW: Math.max(0.015, median(ws)),
    medH: Math.max(0.015, median(hs)),
  };
}

function eliminarRepetidasNaFilaDetalhado(
  row: DetectedRow,
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
  allRowsContext?: DetectedRow[],
  dedupFloorBase = 0.008,
): {row: DetectedRow; removedDuplicates: ProjectedJoint[]} {
  if (row.joints.length <= 1) {
    return {row, removedDuplicates: []};
  }

  const isVerticalOrientation = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);
  const ordered = [...row.joints].sort((a, b) => a.l - b.l);
  const stepAtHeight = criarEstimadorPassoPorAltura(
    allRowsContext && allRowsContext.length > 0 ? allRowsContext : [row],
    pitch,
    cfg,
    dedupFloorBase,
  );

  const deduped: ProjectedJoint[] = [ordered[0]];
  const removedDuplicates: ProjectedJoint[] = [];
  for (let i = 1; i < ordered.length; i++) {
    const prev = deduped[deduped.length - 1];
    const curr = ordered[i];
    const lMid = (prev.l + curr.l) / 2;
    const avgY = (prev.cy + curr.cy) / 2;
    const localStep = stepAtHeight(lMid, avgY);
    const dl = Math.abs(curr.l - prev.l);
    const boxIou = computeBoxIoU(prev.det.box, curr.det.box);
    const minDupDl = Math.max(0.0055, 0.62 * localStep);
    const isDuplicate = dl < minDupDl || (dl < 0.70 * localStep && boxIou >= 0.35);

    if (isDuplicate) {
      // Marcação duplicada na mesma dobradiça: mantém a de maior confiança
      if (curr.det.score > prev.det.score) {
        removedDuplicates.push(prev);
        deduped[deduped.length - 1] = curr;
      } else {
        removedDuplicates.push(curr);
      }
    } else {
      deduped.push(curr);
    }
  }

  const fit = fitTransverseLine(deduped, isVerticalOrientation);
  return {
    row: {
      ...row,
      joints: deduped,
      fit,
      lMin: deduped[0].l,
      lMax: deduped[deduped.length - 1].l,
    },
    removedDuplicates,
  };
}

/**
 * Funde filas paralelas coladas na mesma borda (separação transversal menor que ~metade
 * da largura física da junta), evitando dupla contagem e linhas duplicadas na mesma coluna.
 */
function fundirFilasParalelasColadas(
  rows: DetectedRow[],
  removedByRowId: Map<number, ProjectedJoint[]>,
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
  medJointExtentT: number,
  dedupFloorBase: number,
): {rows: DetectedRow[]; removedByRowId: Map<number, ProjectedJoint[]>} {
  if (rows.length < 2) {
    return {rows, removedByRowId};
  }

  const isVerticalOrientation = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);
  const effectiveMinPairWidth = isVerticalOrientation
    ? cfg.minPairWidthBase
    : Math.min(cfg.minPairWidthBase, 0.028);
  const mergeThresh = Math.min(
    effectiveMinPairWidth * 0.85,
    Math.max(0.022, medJointExtentT * 0.55),
  );

  const allInputL = rows.flatMap(r => r.joints.map(j => j.l));
  const globalLMid =
    allInputL.length > 0 ? 0.5 * (Math.min(...allInputL) + Math.max(...allInputL)) : 0.5;

  const working = rows.map(r => ({
    row: {
      ...r,
      tAtMid: r.fit.evalAt(globalLMid),
    },
    removed: [...(removedByRowId.get(r.id) ?? [])],
  }));

  let merged = true;
  while (merged && working.length >= 2) {
    merged = false;
    working.sort((a, b) => a.row.tAtMid - b.row.tAtMid);

    for (let i = 0; i < working.length - 1; i++) {
      for (let j = i + 1; j < working.length; j++) {
        const a = working[i];
        const b = working[j];
        const lo = Math.max(a.row.lMin, b.row.lMin);
        const hi = Math.min(a.row.lMax, b.row.lMax);
        const midL = lo <= hi ? (lo + hi) / 2 : 0.5 * (a.row.lMin + b.row.lMax);
        const dt = Math.min(
          Math.abs(a.row.tAtMid - b.row.tAtMid),
          Math.abs(a.row.fit.evalAt(midL) - b.row.fit.evalAt(midL)),
        );

        let crossesAndClose = false;
        let minOverlapDt = Infinity;
        if (lo < hi) {
          const diffs: number[] = [];
          for (let k = 0; k < 5; k++) {
            const lk = lo + (k / 4) * (hi - lo);
            diffs.push(a.row.fit.evalAt(lk) - b.row.fit.evalAt(lk));
          }
          const absDiffs = diffs.map(Math.abs);
          minOverlapDt = Math.min(...absDiffs);
          const crossesInOverlap = Math.min(...diffs) <= 0 && Math.max(...diffs) >= 0;
          const medianAbsDiff = median(absDiffs);
          crossesAndClose = crossesInOverlap && medianAbsDiff < effectiveMinPairWidth * 1.15;
        }

        let sameHeightConflicts = 0;
        let minJointDist = Infinity;
        const smallerCount = Math.max(1, Math.min(a.row.joints.length, b.row.joints.length));
        for (const pA of a.row.joints) {
          let pAConflict = false;
          for (const pB of b.row.joints) {
            const dl = Math.abs(pA.l - pB.l);
            const dtPt = Math.abs(pA.t - pB.t);
            const d = Math.hypot(dl, dtPt);
            if (d < minJointDist) {
              minJointDist = d;
            }
            if (dl < 0.016 * pA.scale && dtPt > 0.018 * pA.scale) {
              pAConflict = true;
            }
          }
          if (pAConflict) {
            sameHeightConflicts++;
          }
        }
        const sameHeightConflictFrac = sameHeightConflicts / smallerCount;

        const minSpan = Math.max(
          1e-4,
          Math.min(a.row.lMax - a.row.lMin, b.row.lMax - b.row.lMin),
        );
        const unionSpan = Math.max(
          1e-4,
          Math.max(a.row.lMax, b.row.lMax) - Math.min(a.row.lMin, b.row.lMin),
        );
        const overlapRatio = Math.max(0, hi - lo) / minSpan;
        const unionOverlap = Math.max(0, hi - lo) / unionSpan;

        let postDedupEndToEnd = false;
        if (overlapRatio < 0.30 && minJointDist < 0.055) {
          const [lowR, highR] = a.row.lMin <= b.row.lMin ? [a.row, b.row] : [b.row, a.row];
          const endDt = Math.abs(highR.joints[0].t - lowR.joints[lowR.joints.length - 1].t);
          const combJoints = [...a.row.joints, ...b.row.joints].sort((p, q) => p.l - q.l);
          const combParams = fitPlainLinearParams(combJoints, isVerticalOrientation);
          let sumRes = 0;
          for (const p of combJoints) {
            sumRes +=
              Math.abs(p.t - (combParams.slope * p.l + combParams.intercept)) /
              Math.max(0.45, p.scale);
          }
          const meanRes = sumRes / Math.max(1, combJoints.length);
          postDedupEndToEnd = endDt < 0.038 && meanRes < 0.048;
        }

        const normDist = estimateNormalizedRowDistance(a.row, b.row, frame, pitch);
        const slopeDiff = Math.abs(a.row.fit.slope - b.row.fit.slope);
        const splitHalfMerge =
          normDist < effectiveMinPairWidth * 0.80 &&
          dt < 0.036 &&
          slopeDiff < 0.25 &&
          (unionOverlap < 0.45 || sameHeightConflictFrac < 0.35);

        const touchingSplit =
          minOverlapDt < 0.015 &&
          minJointDist < 0.02 &&
          dt < effectiveMinPairWidth * 0.75;

        if (dt < mergeThresh || crossesAndClose || postDedupEndToEnd || splitHalfMerge || touchingSplit) {
          const combinedJoints = [...a.row.joints, ...b.row.joints].sort((p, q) => p.l - q.l);
          const fit = fitTransverseLine(combinedJoints, isVerticalOrientation);
          const mergedRow: DetectedRow = {
            id: a.row.id,
            joints: combinedJoints,
            fit,
            lMin: combinedJoints[0].l,
            lMax: combinedJoints[combinedJoints.length - 1].l,
            tAtMid: fit.evalAt(globalLMid),
          };
          const deduped = eliminarRepetidasNaFilaDetalhado(
            mergedRow,
            frame,
            pitch,
            cfg,
            working.map(w => w.row),
            dedupFloorBase,
          );
          working[i] = {
            row: {
              ...deduped.row,
              tAtMid: deduped.row.fit.evalAt(globalLMid),
            },
            removed: [...a.removed, ...b.removed, ...deduped.removedDuplicates],
          };
          working.splice(j, 1);
          merged = true;
          break;
        }
      }
      if (merged) {
        break;
      }
    }
  }

  const allL = working.flatMap(w => w.row.joints.map(j => j.l));
  const lMid = allL.length > 0 ? 0.5 * (Math.min(...allL) + Math.max(...allL)) : 0.5;
  working.sort((a, b) => a.row.fit.evalAt(lMid) - b.row.fit.evalAt(lMid));

  const outRows: DetectedRow[] = [];
  const outRemoved = new Map<number, ProjectedJoint[]>();
  working.forEach((w, idx) => {
    const updated = {
      ...w.row,
      id: idx,
      tAtMid: w.row.fit.evalAt(lMid),
    };
    outRows.push(updated);
    outRemoved.set(idx, w.removed);
  });

  return {rows: outRows, removedByRowId: outRemoved};
}

function hasForeignObjectBetween(
  rA: DetectedRow,
  rB: DetectedRow,
  foreignPoints: Array<{l: number; t: number}>,
): boolean {
  const lStart = Math.min(rA.lMin, rB.lMin) - 0.02;
  const lEnd = Math.max(rA.lMax, rB.lMax) + 0.02;
  let insideCount = 0;
  for (const fp of foreignPoints) {
    if (fp.l < lStart || fp.l > lEnd) {
      continue;
    }
    const tLow = Math.min(rA.fit.evalAt(fp.l), rB.fit.evalAt(fp.l));
    const tHigh = Math.max(rA.fit.evalAt(fp.l), rB.fit.evalAt(fp.l));
    if (fp.t > tLow + 0.01 && fp.t < tHigh - 0.01) {
      insideCount++;
      if (insideCount >= 2) {
        return true;
      }
    }
  }
  return false;
}

function estimateNormalizedRowDistance(
  rA: DetectedRow,
  rB: DetectedRow,
  frame: OrientationFrame,
  pitch: number | null | undefined,
): number {
  const lStart = Math.max(rA.lMin, rB.lMin);
  const lEnd = Math.min(rA.lMax, rB.lMax);
  const samples = 5;
  const lo = lStart <= lEnd ? lStart : Math.min(rA.lMin, rB.lMin);
  const hi = lStart <= lEnd ? lEnd : Math.max(rA.lMax, rB.lMax);

  const normWidths: number[] = [];
  for (let k = 0; k < samples; k++) {
    const l = lo + (k / (samples - 1)) * (hi - lo);
    const tA = rA.fit.evalAt(l);
    const tB = rB.fit.evalAt(l);
    const ptMid = unprojectPoint(l, (tA + tB) / 2, frame);
    const s = calcularEscalaProfundidade3D(ptMid.y, pitch);
    normWidths.push(Math.abs(tB - tA) / Math.max(0.25, s));
  }
  return median(normWidths);
}

/**
 * Pareia filas adjacentes de `table_joint` pela regra de distância normalizada por profundidade:
 * - Rejeita vãos menores que o piso físico mínimo (ex: vãos estreitos ~20px entre pilhas vizinhas);
 * - Bloqueia pareamento caso haja outra classe de objeto inteiro entre as filas;
 * - Escolhe o conjunto disjunto de pares mais consistente (maior cobertura e largura compatível).
 */
export function parearFilasDeMesas(
  rows: DetectedRow[],
  foreignDirectDets: Detection[],
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
  jointExtents?: {medL: number; medT: number},
): {pairs: Array<[DetectedRow, DetectedRow]>; unpaired: DetectedRow[]} {
  if (rows.length < 2) {
    return {pairs: [], unpaired: [...rows]};
  }

  const foreignProj = foreignDirectDets.map(d => projectPoint(getDetectionCenter(d), frame));

  interface EdgeCandidate {
    index: number;
    normWidth: number;
    score: number;
  }

  const isVerticalOrientation = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);
  const effectiveMinPairWidth = isVerticalOrientation
    ? cfg.minPairWidthBase
    : Math.min(cfg.minPairWidthBase, 0.028);
  const medT = jointExtents?.medT ?? 0.025;
  const effectiveMaxPairWidth = Math.min(0.95, Math.max(cfg.maxPairWidthBase, medT * 4.8));

  const rawCandidates: Array<{index: number; normWidth: number; support: number} | null> = [];
  for (let i = 0; i < rows.length - 1; i++) {
    const rA = rows[i];
    const rB = rows[i + 1];
    const normWidth = estimateNormalizedRowDistance(rA, rB, frame, pitch);

    if (
      normWidth < effectiveMinPairWidth ||
      normWidth > effectiveMaxPairWidth ||
      hasForeignObjectBetween(rA, rB, foreignProj)
    ) {
      rawCandidates.push(null);
      continue;
    }

    // Exige sobreposição longitudinal mínima em L (bloqueia pares sem overlap ou ponta isolada)
    const lOverlap = Math.min(rA.lMax, rB.lMax) - Math.max(rA.lMin, rB.lMin);
    if (rA.joints.length >= 2 && rB.joints.length >= 2) {
      const minSpan = Math.max(1e-4, Math.min(rA.lMax - rA.lMin, rB.lMax - rB.lMin));
      const lenRatio =
        Math.min(rA.joints.length, rB.joints.length) /
        Math.max(1, Math.max(rA.joints.length, rB.joints.length));
      if (lOverlap <= 0 || lOverlap < 0.30 * minSpan || lenRatio < 0.30) {
        rawCandidates.push(null);
        continue;
      }
    } else {
      const single = rA.joints.length === 1 ? rA : rB;
      const other = single === rA ? rB : rA;
      const singleL = single.joints[0].l;
      const hasClosePartner = other.joints.some(
        j => Math.abs(j.l - singleL) <= cfg.pairLongitudinalTolBase * 2.0,
      );
      if (other.joints.length > 2 || !hasClosePartner) {
        rawCandidates.push(null);
        continue;
      }
    }

    const support = Math.min(rA.joints.length, rB.joints.length);
    rawCandidates.push({index: i, normWidth, support});
  }

  let upperRefWidth = 0;
  if (isVerticalOrientation) {
    const supportedWidths = rawCandidates
      .filter((c): c is {index: number; normWidth: number; support: number} => Boolean(c && c.support >= 4))
      .map(c => c.normWidth)
      .sort((a, b) => a - b);
    if (supportedWidths.length >= 3) {
      upperRefWidth = supportedWidths[Math.floor(supportedWidths.length * 0.70)];
    }
  }

  const widthFloor =
    upperRefWidth >= 0.12 ? Math.max(effectiveMinPairWidth, upperRefWidth * 0.48) : effectiveMinPairWidth;

  const candidates: Array<EdgeCandidate | null> = rawCandidates.map(c => {
    if (!c || c.normWidth < widthFloor) {
      return null;
    }
    // Prioriza maximizar pares disjuntos e prefere largura consistente de mesa sobre fendas estreitas
    const widthConsistency = upperRefWidth > 0 ? -Math.abs(c.normWidth - upperRefWidth) * 120 : 0;
    const score = 1000 + c.support * 10 + c.normWidth * 200 + widthConsistency;
    return {index: c.index, normWidth: c.normWidth, score};
  });

  // Programação dinâmica para máximo pareamento disjunto de filas adjacentes
  const n = rows.length;
  const dp = new Array<number>(n + 1).fill(0);
  const take = new Array<boolean>(n + 1).fill(false);

  for (let i = n - 2; i >= 0; i--) {
    const skipScore = dp[i + 1];
    const cand = candidates[i];
    const takeScore = cand ? cand.score + dp[i + 2] : -Infinity;
    if (takeScore > skipScore) {
      dp[i] = takeScore;
      take[i] = true;
    } else {
      dp[i] = skipScore;
    }
  }

  const pairs: Array<[DetectedRow, DetectedRow]> = [];
  const used = new Set<number>();
  let idx = 0;
  while (idx < n - 1) {
    if (take[idx]) {
      pairs.push([rows[idx], rows[idx + 1]]);
      used.add(idx);
      used.add(idx + 1);
      idx += 2;
    } else {
      idx += 1;
    }
  }

  const unpaired = rows.filter((_, rIdx) => !used.has(rIdx));
  return {pairs, unpaired};
}

function makeCenteredObjectDetection(
  center: Vec2,
  templateDet: Detection,
  guideFrom: GuideAnchor[],
  predictedCenter: boolean,
): Detection {
  const halfW = Math.max(0.015, templateDet.box.width / 2);
  const halfH = Math.max(0.015, templateDet.box.height / 2);
  const cx = clamp01(center.x);
  const cy = clamp01(center.y);
  return {
    maskBox: predictedCenter ? null : templateDet.box,
    box: {
      x: Math.max(0, cx - halfW),
      y: Math.max(0, cy - halfH),
      width: halfW * 2,
      height: halfH * 2,
    },
    score: templateDet.score,
    classId: templateDet.classId,
    label: templateDet.label,
    guideFrom,
    predictedCenter,
  };
}

/**
 * Traça uma linha reta geométrica invisível ligando o ponto mais baixo ao mais alto da fila.
 */
export function construirRetaAlinhamentoExtremos(row: DetectedRow): LineFit {
  const ordered = [...row.joints].sort((a, b) => a.l - b.l);
  if (ordered.length === 0) {
    return {slope: 0, intercept: 0, evalAt: () => 0};
  }
  if (ordered.length === 1) {
    const t0 = ordered[0].t;
    return {slope: 0, intercept: t0, evalAt: () => t0};
  }
  const pLow = ordered[0];
  const pHigh = ordered[ordered.length - 1];
  const dl = pHigh.l - pLow.l;
  if (Math.abs(dl) < 1e-5) {
    const tAvg = (pLow.t + pHigh.t) / 2;
    return {slope: 0, intercept: tAvg, evalAt: () => tAvg};
  }
  const slope = (pHigh.t - pLow.t) / dl;
  const intercept = pLow.t - slope * pLow.l;
  return {
    slope,
    intercept,
    evalAt: (l: number) => slope * l + intercept,
  };
}

/**
 * Estima a reta central robusta de uma fila usando inclinação mediana (Theil-Sen meio-dividido)
 * seguida de refinamento por mínimos quadrados ponderados (Huber/MAD) para evitar que
 * outliers isolados nas extremidades puxem o centro das mesas para fora do eixo real.
 */
export function construirRetaRobustaParaCentro(row: DetectedRow): LineFit {
  const ordered = [...row.joints].sort((a, b) => a.l - b.l);
  if (ordered.length <= 2) {
    return construirRetaAlinhamentoExtremos(row);
  }

  const half = Math.floor(ordered.length / 2);
  const slopes: number[] = [];
  for (let i = 0; i < half; i++) {
    for (let j = half; j < ordered.length; j++) {
      const dl = ordered[j].l - ordered[i].l;
      if (dl > 1e-4) {
        slopes.push((ordered[j].t - ordered[i].t) / dl);
      }
    }
  }

  if (slopes.length === 0) {
    return construirRetaAlinhamentoExtremos(row);
  }

  let slope = Math.max(-0.85, Math.min(0.85, median(slopes)));
  let intercept = median(ordered.map(p => p.t - slope * p.l));

  const residuals = ordered.map(p => Math.abs(p.t - (slope * p.l + intercept)));
  const mad = median(residuals);
  const huberC = Math.max(0.008, 1.5 * mad);

  let sumW = 0;
  let sumWL = 0;
  let sumWT = 0;
  const weights = new Array<number>(ordered.length);
  for (let i = 0; i < ordered.length; i++) {
    const w = residuals[i] <= huberC ? 1 : huberC / residuals[i];
    weights[i] = w;
    sumW += w;
    sumWL += w * ordered[i].l;
    sumWT += w * ordered[i].t;
  }

  if (sumW > 1e-6) {
    const meanL = sumWL / sumW;
    const meanT = sumWT / sumW;
    let num = 0;
    let den = 0;
    for (let i = 0; i < ordered.length; i++) {
      const dl = ordered[i].l - meanL;
      num += weights[i] * dl * (ordered[i].t - meanT);
      den += weights[i] * dl * dl;
    }
    if (den > 1e-5) {
      slope = Math.max(-0.85, Math.min(0.85, num / den));
      intercept = meanT - slope * meanL;
    }
  }

  return {
    slope,
    intercept,
    evalAt: (l: number) => slope * l + intercept,
  };
}

/**
 * Estima a distância longitudinal característica (centro-a-centro normalizada pela escala 3D)
 * considerando as duas filas pareadas de `table_joint` para manter passo consistente entre lados.
 */
export function estimarPassoCaracteristicoDoPar(
  primaryRow: DetectedRow,
  secondaryRow?: DetectedRow | null,
  pitch?: number | null,
  cfg: TableRowFilterConfig = DEFAULT_ROW_FILTER_CONFIG,
): number {
  const collectSteps = (row: DetectedRow | null | undefined): number[] => {
    if (!row || row.joints.length < 2) {
      return [];
    }
    const ordered = [...row.joints].sort((a, b) => a.l - b.l);
    const out: number[] = [];
    for (let i = 0; i < ordered.length - 1; i++) {
      const avgY = (ordered[i].cy + ordered[i + 1].cy) / 2;
      const s = calcularEscalaProfundidade3D(avgY, pitch);
      const stepNorm = Math.abs(ordered[i + 1].l - ordered[i].l) / Math.max(0.25, s);
      if (stepNorm >= cfg.minDuplicateStepBase && stepNorm <= 0.22) {
        out.push(stepNorm);
      }
    }
    return out;
  };

  const allSteps = [...collectSteps(primaryRow), ...collectSteps(secondaryRow)];
  if (allSteps.length === 0) {
    return cfg.minDuplicateStepBase;
  }

  const sortedSteps = [...allSteps].sort((a, b) => a - b);
  const refStep = sortedSteps[Math.floor(sortedSteps.length * 0.35)];
  const unitSteps = sortedSteps.filter(s => s <= 1.55 * refStep);
  const robust = unitSteps.length > 0 ? median(unitSteps) : median(sortedSteps);
  return Math.max(cfg.minDuplicateStepBase, robust);
}

/**
 * Preserva intocadas todas as detecções reais da fila padrão (`primaryRow`) e utiliza
 * a linha reta invisível entre o ponto mais baixo e o mais alto **somente** para prever
 * geometricamente objetos que faltaram em lacunas (`isPredictedSlot: true`),
 * respeitando a variação do passo centro-a-centro conforme a altura na imagem.
 */
function podarPontasOutlierIsoladas(
  ordered: ProjectedJoint[],
  secondaryRow: DetectedRow | null,
  stepAtHeight: (lQuery: number, yQuery?: number) => number,
): ProjectedJoint[] {
  if (ordered.length < 5) {
    return ordered;
  }
  const sec = secondaryRow?.joints ?? [];
  const work = [...ordered];

  // Limpa até 2 outliers extremos (ex: falso positivo distante em parede) sem parceiro e com baixa confiança
  for (let pass = 0; pass < 2 && work.length >= 5; pass++) {
    let pruned = false;

    const top = work[work.length - 1];
    const belowTop = work[work.length - 2];
    const topGap = Math.abs(top.l - belowTop.l);
    const topStep = stepAtHeight((top.l + belowTop.l) / 2, (top.cy + belowTop.cy) / 2);
    const hasTopPartner = sec.some(s => Math.abs(s.l - top.l) <= 1.2 * topStep);
    if (topGap > 3.6 * topStep && !hasTopPartner && top.det.score < 0.65) {
      work.pop();
      pruned = true;
    }

    if (work.length >= 5) {
      const bot = work[0];
      const aboveBot = work[1];
      const botGap = Math.abs(aboveBot.l - bot.l);
      const botStep = stepAtHeight((bot.l + aboveBot.l) / 2, (bot.cy + aboveBot.cy) / 2);
      const hasBotPartner = sec.some(s => Math.abs(s.l - bot.l) <= 1.2 * botStep);
      if (botGap > 3.6 * botStep && !hasBotPartner && bot.det.score < 0.65) {
        work.shift();
        pruned = true;
      }
    }

    if (!pruned) {
      break;
    }
  }

  return work;
}

export function alinharEPreverFaltantesNaFila(
  primaryRow: DetectedRow,
  secondaryRow: DetectedRow | null,
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
  minStepFloorL = 0.011,
  referenceStep?: (l: number, y: number) => number,
): ProjectedJoint[] {
  const initialOrdered = [...primaryRow.joints].sort((a, b) => a.l - b.l);
  if (initialOrdered.length === 0) {
    return [];
  }

  const stepAtHeight = criarEstimadorPassoPorAltura(
    [primaryRow, secondaryRow],
    pitch,
    cfg,
    minStepFloorL,
  );
  const ordered = podarPontasOutlierIsoladas(initialOrdered, secondaryRow, stepAtHeight);
  const prunedRow: DetectedRow =
    ordered.length === initialOrdered.length
      ? primaryRow
      : {
          ...primaryRow,
          joints: ordered,
          fit: fitTransverseLine(ordered, Math.abs(frame.uL.y) >= Math.abs(frame.uL.x)),
          lMin: ordered[0].l,
          lMax: ordered[ordered.length - 1].l,
        };
  const reta = construirRetaAlinhamentoExtremos(prunedRow);
  const resultSlots: ProjectedJoint[] = [];
  const secOrdered = secondaryRow ? [...secondaryRow.joints].sort((a, b) => a.l - b.l) : [];

  const createPredictedSlotAt = (
    lPos: number,
    template: ProjectedJoint,
    slotReason: 'internal_gap' | 'lead_partner' | 'trail_partner',
    transversePosition?: number,
  ): ProjectedJoint => {
    const tPos = transversePosition ?? reta.evalAt(lPos);
    const pos = unprojectPoint(lPos, tPos, frame);
    const cx = clamp01(pos.x);
    const cy = clamp01(pos.y);
    return {
      det: template.det,
      cx,
      cy,
      l: lPos,
      t: tPos,
      scale: calcularEscalaProfundidade3D(cy, pitch),
      isPredictedSlot: true,
      slotReason,
    };
  };

  // Só prevê antes do primeiro ponto se a fila parceira tiver uma junta extra abaixo da base
  // E já tiver outra junta casada com o primeiro ponto da primaryRow (evita duplicar mesa inclinada na base)
  if (secOrdered.length >= 2) {
    const firstP = ordered[0];
    const firstS = secOrdered[0];
    const leadGap = firstP.l - firstS.l;
    const expectedStep = stepAtHeight((firstP.l + firstS.l) / 2, (firstP.cy + firstS.cy) / 2);
    const hasPartnerForFirstP = secOrdered
      .slice(1)
      .some(s => Math.abs(s.l - firstP.l) <= 0.45 * expectedStep);
    if (
      hasPartnerForFirstP &&
      leadGap >= 0.85 * expectedStep &&
      leadGap <= 1.45 * expectedStep
    ) {
      resultSlots.push(createPredictedSlotAt(firstS.l, firstP, 'lead_partner'));
    }
  }

  for (let i = 0; i < ordered.length; i++) {
    const curr = ordered[i];
    // Mantém a detecção real exatamente na coordenada original (sem projetar na reta de alinhamento)
    resultSlots.push({
      ...curr,
      isPredictedSlot: false,
      slotReason: 'real_joint',
    });

    if (i < ordered.length - 1) {
      const next = ordered[i + 1];
      const gap = next.l - curr.l;
      const lMid = (curr.l + next.l) / 2;
      const avgY = (curr.cy + next.cy) / 2;
      const avgLocalBoxL =
        0.5 * (getJointAxisExtentL(curr.det.box, frame) + getJointAxisExtentL(next.det.box, frame));
      const localStep = Math.max(stepAtHeight(lMid, avgY), 0.85 * avgLocalBoxL);
      const borrowedStep = referenceStep?.(lMid, avgY) ?? localStep;
      const expectedStep = Math.min(localStep, Math.max(borrowedStep, 0.5 * avgLocalBoxL));

      const maxBridgeGap = 5.2 * expectedStep;
      // Testa lacunas menores só quando o escaneamento pode confirmar uma junta.
      const requiresScrew = gap < 1.65 * expectedStep;
      const minBridgeGap = (referenceStep ? 1.35 : 1.65) * expectedStep;
      if (gap >= minBridgeGap && gap <= maxBridgeGap) {
        const numSteps = Math.max(2, Math.min(4, Math.round(gap / expectedStep)));
        const missingCount = Math.max(0, numSteps - 1);
        for (let m = 1; m <= missingCount; m++) {
          let lPred = curr.l + (m / numSteps) * gap;
          // Se a fila parceira detectou junta nessa altura, usa seu l longitudinal como referência
          const partnerMatch = secOrdered.find(
            s => Math.abs(s.l - lPred) <= 0.35 * expectedStep && s.l > curr.l && s.l < next.l,
          );
          if (partnerMatch) {
            lPred = partnerMatch.l;
          }
          const template = curr.det.score >= next.det.score ? curr : next;
          const localT = referenceStep
            ? curr.t + ((lPred - curr.l) / gap) * (next.t - curr.t)
            : undefined;
          const predicted = createPredictedSlotAt(lPred, template, 'internal_gap', localT);
          predicted.requiresScrew = requiresScrew;
          // Uma junta oclusa pode ser inferida se o vão contiver passos inteiros da referência.
          if (!requiresScrew && referenceStep !== undefined &&
            borrowedStep <= 0.85 * localStep &&
            Math.abs(gap / numSteps - borrowedStep) <= 0.20 * borrowedStep) {
            predicted.supportingStep = borrowedStep;
          }
          resultSlots.push(predicted);
        }
      }
    }
  }

  // Só prevê acima do último ponto se a fila parceira tiver uma junta extra acima do topo
  // E já tiver outra junta casada com o último ponto da primaryRow
  if (secOrdered.length >= 2) {
    const lastP = ordered[ordered.length - 1];
    const lastS = secOrdered[secOrdered.length - 1];
    const trailGap = lastS.l - lastP.l;
    const expectedStep = stepAtHeight((lastP.l + lastS.l) / 2, (lastP.cy + lastS.cy) / 2);
    const hasPartnerForLastP = secOrdered
      .slice(0, -1)
      .some(s => Math.abs(s.l - lastP.l) <= 0.45 * expectedStep);
    if (
      hasPartnerForLastP &&
      trailGap >= 0.85 * expectedStep &&
      trailGap <= 1.45 * expectedStep
    ) {
      resultSlots.push(createPredictedSlotAt(lastS.l, lastP, 'trail_partner'));
    }
  }

  resultSlots.sort((a, b) => a.l - b.l);
  return resultSlots;
}

function buildPairedTableObjects(
  rowL: DetectedRow,
  rowR: DetectedRow,
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
): {detections: Detection[]; diagnosticSlots: DiagnosticSlot[]; primaryRowId: number; secondaryRowId: number} {
  // Lado padrão = fila com mais detecções; linha-guia única parte exclusivamente desse lado.
  const primaryRow = rowL.joints.length >= rowR.joints.length ? rowL : rowR;
  const secondaryRow = primaryRow === rowL ? rowR : rowL;
  const retaL = construirRetaRobustaParaCentro(rowL);
  const retaR = construirRetaRobustaParaCentro(rowR);

  const slots = alinharEPreverFaltantesNaFila(primaryRow, secondaryRow, frame, pitch, cfg);
  const detections: Detection[] = [];
  const diagnosticSlots: DiagnosticSlot[] = [];

  for (const slot of slots) {
    // Para objetos detectados pela IA, usa exatamente a posição original da detecção;
    // apenas para objetos preditos em lacunas usa o ponto projetado na reta entre extremos.
    const anchor: GuideAnchor = {
      x: clamp01(slot.cx),
      y: clamp01(slot.cy),
    };

    const centerT = (retaL.evalAt(slot.l) + retaR.evalAt(slot.l)) / 2;
    const center = unprojectPoint(slot.l, centerT, frame);
    const predictedCenter = Boolean(slot.isPredictedSlot);
    const det = makeCenteredObjectDetection(center, slot.det, [anchor], predictedCenter);

    detections.push(det);
    diagnosticSlots.push({
      cx: anchor.x,
      cy: anchor.y,
      l: slot.l,
      t: slot.t,
      centerX: det.box.x + det.box.width / 2,
      centerY: det.box.y + det.box.height / 2,
      source: predictedCenter ? 'assumed_no_ai' : 'ai_detected',
      reason: slot.slotReason ?? (predictedCenter ? 'internal_gap' : 'real_joint'),
      score: slot.det.score,
      label: slot.det.label,
    });
  }

  return {
    detections,
    diagnosticSlots,
    primaryRowId: primaryRow.id,
    secondaryRowId: secondaryRow.id,
  };
}

function deduplicateDirectObjects(
  dets: Detection[],
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
): Detection[] {
  if (dets.length === 0) {
    return [];
  }

  const ordered = [...dets].sort((a, b) => b.score - a.score);
  const kept: Detection[] = [];

  for (const d of ordered) {
    const c = getDetectionCenter(d);
    const s = calcularEscalaProfundidade3D(c.y, pitch);
    const p = projectPoint(c, frame);
    const minDistL = cfg.minDuplicateStepBase * s;
    const minDistT = cfg.minDuplicateStepBase * s;

    const isDup = kept.some(k => {
      if (k.label !== d.label) {
        return false;
      }
      const boxIou = computeBoxIoU(k.box, d.box);
      if (boxIou >= 0.5) {
        return true;
      }
      const kc = projectPoint(getDetectionCenter(k), frame);
      const kExtL = getJointAxisExtentL(k.box, frame);
      const dExtL = getJointAxisExtentL(d.box, frame);
      const minAxisL = Math.min(kExtL, dExtL);
      const maxAxisL = Math.max(kExtL, dExtL);
      const kExtT = Math.abs(k.box.width * frame.uT.x) + Math.abs(k.box.height * frame.uT.y);
      const dExtT = Math.abs(d.box.width * frame.uT.x) + Math.abs(d.box.height * frame.uT.y);
      const minAxisT = Math.min(kExtT, dExtT);
      const isVert = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);
      const overlapT = isVert
        ? Math.max(
            0,
            Math.min(k.box.x + k.box.width, d.box.x + d.box.width) - Math.max(k.box.x, d.box.x),
          ) / Math.max(1e-5, Math.min(k.box.width, d.box.width))
        : Math.max(
            0,
            Math.min(k.box.y + k.box.height, d.box.y + d.box.height) - Math.max(k.box.y, d.box.y),
          ) / Math.max(1e-5, Math.min(k.box.height, d.box.height));
      const overlapL = isVert
        ? Math.max(
            0,
            Math.min(k.box.y + k.box.height, d.box.y + d.box.height) - Math.max(k.box.y, d.box.y),
          ) / Math.max(1e-5, Math.min(k.box.height, d.box.height))
        : Math.max(
            0,
            Math.min(k.box.x + k.box.width, d.box.x + d.box.width) - Math.max(k.box.x, d.box.x),
          ) / Math.max(1e-5, Math.min(k.box.width, d.box.width));

      const sliverContainment = overlapL >= 0.78 && overlapT >= 0.7;
      const thinFlatOverlap = maxAxisL <= 0.024 && overlapL >= 0.44 && overlapT >= 0.8;
      if (sliverContainment || thinFlatOverlap) {
        return true;
      }

      const effMinDistL = Math.min(minDistL, Math.max(0.006, 0.5 * minAxisL));
      const effMinDistT = Math.max(minDistT, 0.35 * minAxisT);
      return (
        Math.abs(kc.l - p.l) < effMinDistL &&
        (Math.abs(kc.t - p.t) < effMinDistT || overlapT >= 0.55)
      );
    });

    if (!isDup) {
      // Âncora na borda da box invisível apontando para o número no centro do objeto inteiro
      const anchorX = clamp01(
        d.box.width > 0.025 ? d.box.x + d.box.width * 0.12 : c.x - cfg.directObjectGuideOffset * s,
      );
      const anchorY = clamp01(
        d.box.height > 0.025 ? d.box.y + d.box.height * 0.15 : c.y - cfg.directObjectGuideOffset * 0.6 * s,
      );
      kept.push({
        ...d,
        guideFrom: [{x: anchorX, y: anchorY}],
        predictedCenter: false,
      });
    }
  }

  kept.sort((a, b) => {
    const pA = projectPoint(getDetectionCenter(a), frame);
    const pB = projectPoint(getDetectionCenter(b), frame);
    if (Math.abs(pA.t - pB.t) > 0.05) {
      return pA.t - pB.t;
    }
    return pA.l - pB.l;
  });

  return kept;
}

function toDiagnosticJoint(j: ProjectedJoint): DiagnosticJointPoint {
  return {
    cx: j.cx,
    cy: j.cy,
    l: j.l,
    t: j.t,
    score: j.det.score,
  };
}

function toDiagnosticRow(
  row: DetectedRow,
  frame: OrientationFrame,
  status: DiagnosticRowStatus,
  removedDuplicates: ProjectedJoint[],
): DiagnosticRow {
  const start = unprojectPoint(row.lMin, row.fit.evalAt(row.lMin), frame);
  const end = unprojectPoint(row.lMax, row.fit.evalAt(row.lMax), frame);
  return {
    id: row.id,
    jointCount: row.joints.length,
    lMin: row.lMin,
    lMax: row.lMax,
    tAtMid: row.tAtMid,
    slope: row.fit.slope,
    intercept: row.fit.intercept,
    lineStart: {x: clamp01(start.x), y: clamp01(start.y)},
    lineEnd: {x: clamp01(end.x), y: clamp01(end.y)},
    joints: row.joints.map(toDiagnosticJoint),
    removedDuplicateJoints: removedDuplicates.map(toDiagnosticJoint),
    status,
  };
}

function groupRowsInFrame(
  joints: Detection[],
  directObjects: Detection[],
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
) {
  const {medL, medNormL, medT, medW, medH} = getMedianJointExtents(joints, frame, pitch);
  const dedupStepFloorBase = Math.max(0.008, medNormL * 0.62);
  const predStepFloorBase = Math.max(0.012, medNormL * 0.9);

  const {rows: rawRows, discardedMicroRows} = identificarFilasTableJointDetalhado(
    joints,
    frame,
    pitch,
    cfg,
  );

  const dedupedResults = rawRows.map(r =>
    eliminarRepetidasNaFilaDetalhado(r, frame, pitch, cfg, rawRows, dedupStepFloorBase),
  );
  const dedupedRows = dedupedResults.map(res => res.row);
  const removedByRowIdInitial = new Map<number, ProjectedJoint[]>();
  dedupedResults.forEach(res => removedByRowIdInitial.set(res.row.id, res.removedDuplicates));

  const {rows: cleanRows, removedByRowId} = fundirFilasParalelasColadas(
    dedupedRows,
    removedByRowIdInitial,
    frame,
    pitch,
    cfg,
    medT,
    dedupStepFloorBase,
  );

  const {pairs: initialPairs, unpaired: initialUnpaired} = parearFilasDeMesas(
    cleanRows,
    directObjects,
    frame,
    pitch,
    cfg,
    {
      medL,
      medT,
    },
  );
  return {
    frame, rawRows, discardedMicroRows, cleanRows, removedByRowId, initialPairs, initialUnpaired,
    dedupStepFloorBase, predStepFloorBase, medT, medH, medW,
  };
}

/**
 * Executa o pipeline completo de filtragem espacial 3D retornando também os metadados
 * diagnósticos de todas as filas interpretadas, pares, micro-filas descartadas e slots
 * assumidos sem anotação direta da IA (com verificação opcional de parafuso e anti-duplicação).
 */
export function filtrarEParearDeteccoesComDiagnostico(
  rawDetections: Detection[],
  options: FilterRowOptions = {},
): {detections: Detection[]; diagnostics: TableRowFilterDiagnostics} {
  if (rawDetections.length === 0) {
    const emptyFrame: OrientationFrame = {uL: {x: 0, y: -1}, uT: {x: 1, y: 0}};
    return {
      detections: [],
      diagnostics: {
        orientationDeg: 270,
        frame: emptyFrame,
        rawRowCount: 0,
        cleanRowCount: 0,
        discardedMicroRows: [],
        cleanRows: [],
        pairs: [],
        unpairedRows: [],
        rejectedAssumedSlots: [],
        counts: {
          rawJoints: 0,
          rawDirect: 0,
          finalTotal: 0,
          aiDetectedTables: 0,
          assumedNoAiTables: 0,
          rejectedAssumedTables: 0,
          directObjects: 0,
        },
      },
    };
  }

  const cfg: TableRowFilterConfig = {...DEFAULT_ROW_FILTER_CONFIG, ...options.config};
  const pitch = options.cameraPitch;

  const joints = rawDetections.filter(d => d.label === 'table_joint');
  const directObjects = rawDetections.filter(d => d.label !== 'table_joint');

  const orientationSource =
    joints.length >= 2 ? joints.map(getDetectionCenter) : rawDetections.map(getDetectionCenter);
  const initialFrame = estimarOrientacaoDominante(orientationSource);
  let grouping = groupRowsInFrame(joints, directObjects, initialFrame, pitch, cfg);
  // Trilhos vizinhos sem par podem ser fragmentos produzidos por um eixo enviesado.
  // Cada fila vota uma vez na direção para que uma pilha densa não domine a estimativa.
  const crowded = grouping.initialUnpaired.some((row, i, orphanRows) => {
    const next = orphanRows[i + 1];
    return next && next.id === row.id + 1 &&
      Math.abs(next.tAtMid - row.tAtMid) < cfg.minPairWidthBase &&
      Math.min(row.lMax, next.lMax) > Math.max(row.lMin, next.lMin);
  });
  if (crowded && grouping.initialPairs.length > 0) {
    const slopes = grouping.cleanRows.filter(row => row.joints.length >= 4).map(row => row.fit.slope);
    const correction = Math.atan(median(slopes));
    const correctedAngle = Math.atan2(initialFrame.uL.y, initialFrame.uL.x) + correction;
    const correctedDeg = Math.round(correctedAngle * 180 / Math.PI);
    // Testa o grau estimado e os vizinhos para cobrir a resolução angular do estimador.
    for (const offset of [0, -1, 1]) {
      const theta = ((correctedDeg + offset) * Math.PI) / 180;
      const uL = {x: Math.cos(theta), y: Math.sin(theta)};
      const candidate = groupRowsInFrame(
        joints, directObjects, {uL, uT: {x: -uL.y, y: uL.x}}, pitch, cfg,
      );
      const pairedSupport = (pairs: Array<[DetectedRow, DetectedRow]>) =>
        pairs.reduce((total, [a, b]) => total + a.joints.length + b.joints.length, 0);
      if (
        candidate.initialPairs.length >= grouping.initialPairs.length &&
        candidate.initialUnpaired.length < grouping.initialUnpaired.length &&
        pairedSupport(candidate.initialPairs) >= pairedSupport(grouping.initialPairs)
      ) {
        grouping = candidate;
        if (grouping.initialUnpaired.length === 0) {
          break;
        }
      }
    }
  }
  const {
    frame, rawRows, discardedMicroRows, cleanRows, removedByRowId, initialPairs, initialUnpaired,
    dedupStepFloorBase, predStepFloorBase, medT, medH, medW,
  } = grouping;
  const orientationDeg = ((Math.atan2(frame.uL.y, frame.uL.x) * 180) / Math.PI + 360) % 360;

  // Absorve fragmentos unpaired que são continuação longitudinal de um trilho pareado ou ruído interno do corredor
  let activeCleanRows = [...cleanRows];
  const activePairs: Array<[DetectedRow, DetectedRow]> = initialPairs.map(([lR, rR]) => [lR, rR]);
  const finalUnpaired: DetectedRow[] = [];

  for (const uRow of initialUnpaired) {
    const insideExistingPair = activePairs.some(([rowL, rowR]) => {
      const corrLo = Math.min(rowL.lMin, rowR.lMin) - 0.02;
      const corrHi = Math.max(rowL.lMax, rowR.lMax) + 0.02;
      let ovCount = 0;
      let insideCount = 0;
      for (const j of uRow.joints) {
        if (j.l < corrLo || j.l > corrHi) {
          continue;
        }
        ovCount++;
        const tL = rowL.fit.evalAt(j.l);
        const tR = rowR.fit.evalAt(j.l);
        const tLo = Math.min(tL, tR) - 0.012;
        const tHi = Math.max(tL, tR) + 0.012;
        if (j.t >= tLo && j.t <= tHi) {
          insideCount++;
        }
      }
      return ovCount >= 2 && insideCount / ovCount >= 0.60;
    });

    if (insideExistingPair) {
      activeCleanRows = activeCleanRows.filter(r => r.id !== uRow.id);
      removedByRowId.delete(uRow.id);
      continue;
    }

    let bestPairIdx = -1;
    let bestSide: 0 | 1 = 0;
    let bestJoinDist = Infinity;

    for (let pIdx = 0; pIdx < activePairs.length; pIdx++) {
      for (const side of [0, 1] as const) {
        const pRow = activePairs[pIdx][side];
        const lo = Math.max(uRow.lMin, pRow.lMin);
        const hi = Math.min(uRow.lMax, pRow.lMax);
        const unionSpan = Math.max(
          1e-4,
          Math.max(uRow.lMax, pRow.lMax) - Math.min(uRow.lMin, pRow.lMin),
        );
        const unionOverlap = Math.max(0, hi - lo) / unionSpan;
        if (unionOverlap >= 0.35) {
          continue;
        }

        let minJointDist = Infinity;
        for (const ju of uRow.joints) {
          for (const jp of pRow.joints) {
            const d = Math.hypot(ju.l - jp.l, ju.t - jp.t);
            if (d < minJointDist) {
              minJointDist = d;
            }
          }
        }
        const [lowR, highR] = uRow.lMin <= pRow.lMin ? [uRow, pRow] : [pRow, uRow];
        const lowEnd = lowR.joints[lowR.joints.length - 1];
        const highStart = highR.joints[0];
        const joinL = 0.5 * (lowEnd.l + highStart.l);
        const dtAtJoin = Math.abs(
          pRow.fit.slope * joinL + pRow.fit.intercept - (uRow.fit.slope * joinL + uRow.fit.intercept),
        );

        if (minJointDist < 0.065 && dtAtJoin < 0.055 && minJointDist < bestJoinDist) {
          bestJoinDist = minJointDist;
          bestPairIdx = pIdx;
          bestSide = side;
        }
      }
    }

    if (bestPairIdx >= 0) {
      const targetRow = activePairs[bestPairIdx][bestSide];
      const mergedRaw: DetectedRow = {
        ...targetRow,
        joints: [...targetRow.joints, ...uRow.joints].sort((a, b) => a.l - b.l),
        lMin: Math.min(targetRow.lMin, uRow.lMin),
        lMax: Math.max(targetRow.lMax, uRow.lMax),
      };
      const dedupedMerged = eliminarRepetidasNaFilaDetalhado(
        mergedRaw,
        frame,
        pitch,
        cfg,
        activeCleanRows,
        dedupStepFloorBase,
      );
      const updatedRow: DetectedRow = {
        ...dedupedMerged.row,
        id: targetRow.id,
        tAtMid: targetRow.tAtMid,
      };
      activePairs[bestPairIdx][bestSide] = updatedRow;
      activeCleanRows = activeCleanRows
        .filter(r => r.id !== uRow.id)
        .map(r => (r.id === updatedRow.id ? updatedRow : r));
      removedByRowId.set(updatedRow.id, [
        ...(removedByRowId.get(updatedRow.id) ?? []),
        ...(removedByRowId.get(uRow.id) ?? []),
        ...dedupedMerged.removedDuplicates,
      ]);
      removedByRowId.delete(uRow.id);
      continue;
    }

    finalUnpaired.push(uRow);
  }

  const pairs = activePairs;
  const unpaired = finalUnpaired;
  const cleanRowsFinal = activeCleanRows;

  const rowStatusById = new Map<number, DiagnosticRowStatus>();
  for (const r of cleanRowsFinal) {
    rowStatusById.set(r.id, 'unpaired');
  }

  // Registro global de todas as juntas reais da IA + parafusos assumidos já aceitos (anti-duplicação)
  const allRealJoints = cleanRowsFinal.flatMap(r =>
    r.joints.map(j => ({cx: j.cx, cy: j.cy, l: j.l, t: j.t})),
  );
  const acceptedAssumedAnchors: Array<{cx: number; cy: number; l: number; t: number}> = [];
  const rejectedAssumedSlots: RejectedAssumedSlot[] = [];

  const useScrewScan = Boolean(options.imageRgba) && options.enableScrewVerification !== false;
  const screwSig = useScrewScan
    ? calibrateScrewSignature(options.imageRgba!, joints)
    : null;
  const stepEstimatorGlobal = criarEstimadorPassoPorAltura(
    cleanRowsFinal,
    pitch,
    cfg,
    predStepFloorBase,
  );

  const validateAndSnapAssumedSlot = (
    slot: ProjectedJoint,
  ): {
    accepted: boolean;
    cx: number;
    cy: number;
    l: number;
    t: number;
    screwVerified?: boolean;
    screwScore?: number;
    screwSnapped?: boolean;
  } => {
    const reason = slot.slotReason ?? 'internal_gap';
    const expectedStep = slot.supportingStep ?? stepEstimatorGlobal(slot.l, slot.cy);
    const acceptGeometry = () => {
      if (acceptedAssumedAnchors.some(
        anchor => Math.abs(anchor.l - slot.l) < expectedStep * 0.45 &&
          Math.abs(anchor.t - slot.t) < Math.max(0.01, medT * 0.5),
      )) {
        return {accepted: false, cx: slot.cx, cy: slot.cy, l: slot.l, t: slot.t};
      }
      acceptedAssumedAnchors.push({cx: clamp01(slot.cx), cy: clamp01(slot.cy), l: slot.l, t: slot.t});
      return {accepted: true, cx: clamp01(slot.cx), cy: clamp01(slot.cy), l: slot.l, t: slot.t};
    };

    // 1) Bloqueio geométrico: nunca assumir slot sobre junta real de outra fila próxima
    const overlapsOtherReal = allRealJoints.some(
      rj =>
        Math.abs(rj.l - slot.l) < Math.max(0.005, Math.min(0.02, expectedStep * 0.45)) &&
        Math.abs(rj.t - slot.t) < Math.max(0.022, medT * 0.7),
    );
    if (overlapsOtherReal) {
      rejectedAssumedSlots.push({
        cx: clamp01(slot.cx),
        cy: clamp01(slot.cy),
        reason,
        rejectReason: 'cross_row_overlap',
      });
      return {accepted: false, cx: slot.cx, cy: slot.cy, l: slot.l, t: slot.t};
    }

    // 2) Escaneamento visual do parafuso cinza-brilhante (quando imagem RGBA está disponível)
    if (useScrewScan && options.imageRgba && screwSig) {
      const isVert = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);
      const roiHalfL = Math.max(0.006, Math.min(0.028, expectedStep * 0.42));
      const halfH = isVert ? roiHalfL : Math.max(0.01, Math.min(0.03, medH * 0.48));
      const halfW = isVert ? Math.max(0.01, Math.min(0.03, medW * 0.48)) : roiHalfL;
      const scan = scanForScrewInRoi(
        options.imageRgba,
        clamp01(slot.cx),
        clamp01(slot.cy),
        halfW,
        halfH,
        screwSig,
      );
      if (!scan.found) {
        if (slot.supportingStep) {
          return acceptGeometry();
        }
        rejectedAssumedSlots.push({
          cx: clamp01(slot.cx),
          cy: clamp01(slot.cy),
          reason,
          rejectReason: 'no_screw_found',
          screwScore: scan.score,
        });
        return {accepted: false, cx: slot.cx, cy: slot.cy, l: slot.l, t: slot.t};
      }

      const snappedProj = projectPoint({x: scan.snapX, y: scan.snapY}, frame);
      const dupTolL = Math.max(0.005, expectedStep * 0.45);
      const dupTolT = Math.max(0.01, Math.min(0.03, medT * 0.5));
      const isDuplicateScrew =
        allRealJoints.some(
          rj => Math.abs(rj.l - snappedProj.l) < dupTolL && Math.abs(rj.t - snappedProj.t) < dupTolT,
        ) ||
        acceptedAssumedAnchors.some(
          ac => Math.abs(ac.l - snappedProj.l) < dupTolL && Math.abs(ac.t - snappedProj.t) < dupTolT,
        );

      if (isDuplicateScrew) {
        if (slot.supportingStep) {
          return acceptGeometry();
        }
        rejectedAssumedSlots.push({
          cx: scan.snapX,
          cy: scan.snapY,
          reason,
          rejectReason: 'duplicate_screw',
          screwScore: scan.score,
        });
        return {accepted: false, cx: scan.snapX, cy: scan.snapY, l: slot.l, t: slot.t};
      }

      acceptedAssumedAnchors.push({
        cx: scan.snapX,
        cy: scan.snapY,
        l: snappedProj.l,
        t: snappedProj.t,
      });
      return {
        accepted: true,
        cx: scan.snapX,
        cy: scan.snapY,
        l: snappedProj.l,
        t: snappedProj.t,
        screwVerified: true,
        screwScore: scan.score,
        screwSnapped: true,
      };
    }

    return slot.requiresScrew
      ? {accepted: false, cx: slot.cx, cy: slot.cy, l: slot.l, t: slot.t}
      : acceptGeometry();
  };

  const tableObjects: Detection[] = [];
  const diagnosticPairs: DiagnosticPair[] = [];
  let aiDetectedTables = 0;
  let assumedNoAiTables = 0;

  pairs.forEach(([rowL, rowR], pairIndex) => {
    const primaryRow = rowL.joints.length >= rowR.joints.length ? rowL : rowR;
    const secondaryRow = primaryRow === rowL ? rowR : rowL;
    const secondaryFit = construirRetaRobustaParaCentro(secondaryRow);
    const targetSpan = primaryRow.lMax - primaryRow.lMin;
    const targetWidth = estimateNormalizedRowDistance(rowL, rowR, frame, pitch);
    const reference = pairs.find(([left, right], index) => {
      if (index === pairIndex) {
        return false;
      }
      const denser = left.joints.length >= right.joints.length ? left : right;
      const span = denser.lMax - denser.lMin;
      const overlap = Math.min(primaryRow.lMax, denser.lMax) - Math.max(primaryRow.lMin, denser.lMin);
      const width = estimateNormalizedRowDistance(left, right, frame, pitch);
      return denser.joints.length >= Math.max(12, 1.35 * primaryRow.joints.length) &&
        overlap >= 0.85 * Math.max(targetSpan, span) &&
        width >= 0.8 * targetWidth && width <= 1.25 * targetWidth;
    });
    const referenceRow = reference?.reduce((denser, row) =>
      denser.joints.length >= row.joints.length ? denser : row,
    );
    const referenceStep = referenceRow && criarEstimadorPassoPorAltura(
      [referenceRow], pitch, cfg, predStepFloorBase,
    );

    const rawSlots = alinharEPreverFaltantesNaFila(
      primaryRow,
      secondaryRow,
      frame,
      pitch,
      cfg,
      predStepFloorBase,
      referenceStep,
    );
    const diagSlots: DiagnosticSlot[] = [];

    for (const slot of rawSlots) {
      const isAssumed = Boolean(slot.isPredictedSlot);
      let finalCx = clamp01(slot.cx);
      let finalCy = clamp01(slot.cy);
      let finalL = slot.l;
      let finalT = slot.t;
      let screwVerified: boolean | undefined;
      let screwScore: number | undefined;
      let screwSnapped: boolean | undefined;

      if (isAssumed) {
        const checked = validateAndSnapAssumedSlot(slot);
        if (!checked.accepted) {
          continue;
        }
        const pairStep = slot.supportingStep ?? stepEstimatorGlobal(checked.l, checked.cy);
        const samePairTolL = Math.max(0.005, pairStep * 0.55);
        const collidesInPair =
          primaryRow.joints.some(j => Math.abs(j.l - checked.l) < samePairTolL) ||
          diagSlots.some(s => Math.abs(s.l - checked.l) < samePairTolL);
        if (collidesInPair) {
          rejectedAssumedSlots.push({
            cx: checked.cx,
            cy: checked.cy,
            reason: slot.slotReason ?? 'internal_gap',
            rejectReason: 'duplicate_screw',
            screwScore: checked.screwScore,
          });
          continue;
        }
        finalCx = checked.cx;
        finalCy = checked.cy;
        finalL = checked.l;
        finalT = checked.t;
        screwVerified = checked.screwVerified;
        screwScore = checked.screwScore;
        screwSnapped = checked.screwSnapped;
      }

      const anchor: GuideAnchor = {x: finalCx, y: finalCy};
      // O centro acompanha as extremidades locais mesmo quando a pilha desvia da reta.
      // Limita a procura a menos de meio passo para não usar a junta da mesa vizinha.
      const tolerance = 0.45 * stepEstimatorGlobal(finalL, finalCy);
      const opposite = secondaryRow.joints.reduce<ProjectedJoint | undefined>((nearest, joint) => {
        const distance = Math.abs(joint.l - finalL);
        return distance <= tolerance && (!nearest || distance < Math.abs(nearest.l - finalL))
          ? joint : nearest;
      }, undefined);
      const endpoint = opposite
        ? {x: opposite.cx, y: opposite.cy}
        : unprojectPoint(finalL, secondaryFit.evalAt(finalL), frame);
      // Se o outro lado ficou fora da foto, centraliza o número no trecho visível.
      const center = {
        x: (finalCx + clamp01(endpoint.x)) / 2,
        y: (finalCy + clamp01(endpoint.y)) / 2,
      };
      const det = makeCenteredObjectDetection(center, slot.det, [anchor], isAssumed);

      tableObjects.push(det);
      if (isAssumed) {
        assumedNoAiTables++;
      } else {
        aiDetectedTables++;
      }

      diagSlots.push({
        cx: finalCx,
        cy: finalCy,
        l: finalL,
        t: finalT,
        centerX: det.box.x + det.box.width / 2,
        centerY: det.box.y + det.box.height / 2,
        source: isAssumed ? 'assumed_no_ai' : 'ai_detected',
        reason: slot.slotReason ?? (isAssumed ? 'internal_gap' : 'real_joint'),
        score: slot.det.score,
        label: slot.det.label,
        screwVerified,
        screwScore,
        screwSnapped,
      });
    }

    rowStatusById.set(primaryRow.id, 'paired_primary');
    rowStatusById.set(secondaryRow.id, 'paired_secondary');

    diagnosticPairs.push({
      pairIndex,
      rowLId: rowL.id,
      rowRId: rowR.id,
      primaryRowId: primaryRow.id,
      secondaryRowId: secondaryRow.id,
      normWidth: estimateNormalizedRowDistance(rowL, rowR, frame, pitch),
      slots: diagSlots,
    });
  });

  // Largura de referência dos pares já casados para centralizar melhor filas unpaired
  const medianPairNormWidth =
    diagnosticPairs.length > 0
      ? median(diagnosticPairs.map(p => p.normWidth))
      : cfg.minPairWidthBase;

  // Filas isoladas de table_joint (sem fila parceira visível): mantém detecções reais e só prevê lacunas válidas
  const unpairedRowsDiag: Array<{rowId: number; slots: DiagnosticSlot[]}> = [];
  for (const row of unpaired) {
    const rawSlots = alinharEPreverFaltantesNaFila(row, null, frame, pitch, cfg, predStepFloorBase);
    const reta = construirRetaRobustaParaCentro(row);
    const rowDiagSlots: DiagnosticSlot[] = [];

    const isVertical = Math.abs(frame.uL.y) >= Math.abs(frame.uL.x);
    const offsetWidth = isVertical
      ? Math.min(0.45, Math.max(cfg.minPairWidthBase, medianPairNormWidth))
      : cfg.minPairWidthBase;
    let dir = row.tAtMid < 0.5 ? 1 : -1;
    if (isVertical) {
      let nearestPaired: DetectedRow | null = null;
      let nearestDist = Infinity;
      for (const cr of cleanRowsFinal) {
        const st = rowStatusById.get(cr.id);
        if (st !== 'paired_primary' && st !== 'paired_secondary') {
          continue;
        }
        const d = Math.abs(cr.tAtMid - row.tAtMid);
        if (d < nearestDist) {
          nearestDist = d;
          nearestPaired = cr;
        }
      }
      if (nearestPaired && nearestDist < offsetWidth * 1.4) {
        dir = row.tAtMid < nearestPaired.tAtMid ? -1 : 1;
      }
    }

    for (const slot of rawSlots) {
      const isAssumed = Boolean(slot.isPredictedSlot);
      let finalCx = clamp01(slot.cx);
      let finalCy = clamp01(slot.cy);
      let finalL = slot.l;
      let finalT = slot.t;
      let screwVerified: boolean | undefined;
      let screwScore: number | undefined;
      let screwSnapped: boolean | undefined;

      if (isAssumed) {
        const checked = validateAndSnapAssumedSlot(slot);
        if (!checked.accepted) {
          continue;
        }
        const rowStep = stepEstimatorGlobal(checked.l, checked.cy);
        const sameRowTolL = Math.max(0.005, rowStep * 0.55);
        const collidesInUnpaired =
          row.joints.some(j => Math.abs(j.l - checked.l) < sameRowTolL) ||
          rowDiagSlots.some(s => Math.abs(s.l - checked.l) < sameRowTolL);
        if (collidesInUnpaired) {
          rejectedAssumedSlots.push({
            cx: checked.cx,
            cy: checked.cy,
            reason: slot.slotReason ?? 'internal_gap',
            rejectReason: 'duplicate_screw',
            screwScore: checked.screwScore,
          });
          continue;
        }
        finalCx = checked.cx;
        finalCy = checked.cy;
        finalL = checked.l;
        finalT = checked.t;
        screwVerified = checked.screwVerified;
        screwScore = checked.screwScore;
        screwSnapped = checked.screwSnapped;
      }

      const anchor: GuideAnchor = {x: finalCx, y: finalCy};
      const offsetT = dir * offsetWidth * 0.5 * slot.scale;
      const estimatedCenter = unprojectPoint(finalL, reta.evalAt(finalL) + offsetT, frame);
      const det = makeCenteredObjectDetection(estimatedCenter, slot.det, [anchor], isAssumed);
      tableObjects.push(det);

      if (isAssumed) {
        assumedNoAiTables++;
      } else {
        aiDetectedTables++;
      }

      rowDiagSlots.push({
        cx: finalCx,
        cy: finalCy,
        l: finalL,
        t: finalT,
        centerX: det.box.x + det.box.width / 2,
        centerY: det.box.y + det.box.height / 2,
        source: isAssumed ? 'assumed_no_ai' : 'ai_detected',
        reason: slot.slotReason ?? (isAssumed ? 'internal_gap' : 'real_joint'),
        score: slot.det.score,
        label: slot.det.label,
        screwVerified,
        screwScore,
        screwSnapped,
      });
    }

    unpairedRowsDiag.push({rowId: row.id, slots: rowDiagSlots});
  }

  const cleanDirectObjects = deduplicateDirectObjects(directObjects, frame, pitch, cfg);
  const detections = [...tableObjects, ...cleanDirectObjects];

  return {
    detections,
    diagnostics: {
      orientationDeg,
      frame,
      rawRowCount: rawRows.length,
      cleanRowCount: cleanRowsFinal.length,
      discardedMicroRows: discardedMicroRows.map(r =>
        toDiagnosticRow(r, frame, 'discarded_micro_row', []),
      ),
      cleanRows: cleanRowsFinal.map(r =>
        toDiagnosticRow(
          r,
          frame,
          rowStatusById.get(r.id) ?? 'unpaired',
          removedByRowId.get(r.id) ?? [],
        ),
      ),
      pairs: diagnosticPairs,
      unpairedRows: unpairedRowsDiag,
      rejectedAssumedSlots,
      counts: {
        rawJoints: joints.length,
        rawDirect: directObjects.length,
        finalTotal: detections.length,
        aiDetectedTables,
        assumedNoAiTables,
        rejectedAssumedTables: rejectedAssumedSlots.length,
        directObjects: cleanDirectObjects.length,
      },
    },
  };
}

/**
 * Pipeline completo de filtragem espacial 3D:
 * 1) Descobre orientação dominante das filas (qualquer ângulo);
 * 2) Agrupa `table_joint` em filas sem cruzamento e elimina duplicatas na fila;
 * 3) Pareia filas de `table_joint` pela regra de distância normalizada por altura/ângulo;
 * 4) Calcula/prediz o centro da mesa inteira e gera âncoras de linha guia a partir das boxes invisíveis.
 */
export function filtrarEParearDeteccoes(
  rawDetections: Detection[],
  options: FilterRowOptions = {},
): Detection[] {
  return filtrarEParearDeteccoesComDiagnostico(rawDetections, options).detections;
}
