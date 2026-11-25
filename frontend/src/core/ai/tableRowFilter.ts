/**
 * Algoritmo standalone (100% TypeScript puro, sem dependências de React Native)
 * para identificação de filas em qualquer orientação (vertical, horizontal ou oblíqua),
 * eliminação de marcações repetidas, pareamento de filas de `table_joint` por distância
 * com compensação de profundidade geométrica 3D e predição do centro do objeto inteiro.
 */

import {Detection, GuideAnchor} from '../../domain/entities/Detection';
import {calcularEscalaProfundidade3D} from './markerScale';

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
  counts: {
    rawJoints: number;
    rawDirect: number;
    finalTotal: number;
    aiDetectedTables: number;
    assumedNoAiTables: number;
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
    ? Math.max(-0.45, Math.min(0.45, (0.5 - meanT) * 0.45))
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

  const rawSlope = den > 1e-4 ? Math.max(-0.60, Math.min(0.60, num / den)) : priorSlope;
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
              if (conflicts > 1) {
                break;
              }
            }
          }
          if (conflicts > 1) {
            break;
          }
        }
        if (conflicts > 1) {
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

        const globalAligned = maxRes < 0.036 && meanRes < 0.017;
        const smoothJoin = joinDiff < 0.028 && slopeDiff < 0.25 && meanRes < 0.028;

        if (globalAligned || smoothJoin) {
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

    for (const pt of projected) {
      let bestIdx = -1;
      let bestDiff = Infinity;
      for (let r = 0; r < clusters.length; r++) {
        const diff = Math.abs(pt.t - fits[r].evalAt(pt.l));
        if (diff <= 0.015 && diff < bestDiff) {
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
          const lOverlapMid =
            0.5 *
            (Math.max(clusters[i][0].l, clusters[j][0].l) +
              Math.min(
                clusters[i][clusters[i].length - 1].l,
                clusters[j][clusters[j].length - 1].l,
              ));
          if (
            Math.abs(fA.evalAt(0.5) - fB.evalAt(0.5)) < 0.022 ||
            Math.abs(fA.evalAt(lOverlapMid) - fB.evalAt(lOverlapMid)) < 0.022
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
        const maxDl = cluster.length < 3 ? 0.16 : 0.26;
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
  // e reabsorve pontos isolados que pertençam geometricamente a uma fila principal.
  const maxRowLen = mergedClusters.reduce((m, c) => Math.max(m, c.length), 0);
  let finalClusters: ProjectedJoint[][];
  const discardedClusters: ProjectedJoint[][] = [];
  if (maxRowLen >= 6) {
    const minValidLen = Math.max(3, Math.round(maxRowLen * 0.28));
    const major = mergedClusters.filter(c => c.length >= minValidLen);
    const minor = mergedClusters.filter(c => c.length < minValidLen);

    if (major.length > 0) {
      for (const mc of minor) {
        const unabsorbed: ProjectedJoint[] = [];
        for (const pt of mc) {
          let bestMajIdx = -1;
          let bestDist = Infinity;
          const absorbTol = Math.max(0.022, 0.036 * pt.scale);

          for (let mIdx = 0; mIdx < major.length; mIdx++) {
            const maj = major[mIdx];
            const majMinL = maj[0].l;
            const majMaxL = maj[maj.length - 1].l;
            if (pt.l < majMinL - 0.08 || pt.l > majMaxL + 0.08) {
              continue;
            }
            const near = [...maj].sort((a, b) => Math.abs(a.l - pt.l) - Math.abs(b.l - pt.l)).slice(0, 6);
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
          } else {
            unabsorbed.push(pt);
          }
        }
        if (unabsorbed.length > 0) {
          discardedClusters.push(unabsorbed);
        }
      }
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
      if (dl >= 0.011 && dl <= 0.18) {
        samples.push({l: lMid, dl, scale});
      }
    }
  }

  if (samples.length === 0) {
    return (_lQuery: number, yQuery = 0.5) =>
      cfg.minDuplicateStepBase * calcularEscalaProfundidade3D(yQuery, pitch);
  }

  return (lQuery: number, yQuery?: number): number => {
    const queryScale =
      yQuery !== undefined ? calcularEscalaProfundidade3D(yQuery, pitch) : undefined;
    const near = [...samples]
      .sort((a, b) => Math.abs(a.l - lQuery) - Math.abs(b.l - lQuery))
      .slice(0, Math.min(10, samples.length));

    const projectedDls = near
      .map(s => {
        const targetScale = queryScale ?? s.scale;
        return s.dl * (targetScale / Math.max(0.25, s.scale));
      })
      .sort((a, b) => a - b);

    const med = median(projectedDls);
    const valid = projectedDls.filter(x => x >= 0.5 * med);
    const ref = valid.length > 0 ? valid[Math.floor(valid.length * 0.4)] : med;
    const unit = valid.filter(x => x <= 1.5 * ref);
    return Math.max(0.011, unit.length > 0 ? median(unit) : ref);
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

function eliminarRepetidasNaFilaDetalhado(
  row: DetectedRow,
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
  allRowsContext?: DetectedRow[],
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
  );

  const deduped: ProjectedJoint[] = [ordered[0]];
  const removedDuplicates: ProjectedJoint[] = [];
  for (let i = 1; i < ordered.length; i++) {
    const prev = deduped[deduped.length - 1];
    const curr = ordered[i];
    const lMid = (prev.l + curr.l) / 2;
    const avgY = (prev.cy + curr.cy) / 2;
    const localStep = stepAtHeight(lMid, avgY);
    const minLocalStep = Math.max(0.011, 0.62 * localStep);

    if (Math.abs(curr.l - prev.l) < minLocalStep) {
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

  const candidates: Array<EdgeCandidate | null> = [];
  for (let i = 0; i < rows.length - 1; i++) {
    const rA = rows[i];
    const rB = rows[i + 1];
    const normWidth = estimateNormalizedRowDistance(rA, rB, frame, pitch);

    if (
      normWidth < effectiveMinPairWidth ||
      normWidth > cfg.maxPairWidthBase ||
      hasForeignObjectBetween(rA, rB, foreignProj)
    ) {
      candidates.push(null);
      continue;
    }

    const support = Math.min(rA.joints.length, rB.joints.length);
    // Prioriza maximizar pares disjuntos e prefere a largura consistente de mesa sobre vãos menores entre pilhas
    const score = 1000 + support * 10 + normWidth * 200;
    candidates.push({index: i, normWidth, score});
  }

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
export function alinharEPreverFaltantesNaFila(
  primaryRow: DetectedRow,
  secondaryRow: DetectedRow | null,
  frame: OrientationFrame,
  pitch: number | null | undefined,
  cfg: TableRowFilterConfig,
): ProjectedJoint[] {
  const ordered = [...primaryRow.joints].sort((a, b) => a.l - b.l);
  if (ordered.length === 0) {
    return [];
  }

  const reta = construirRetaAlinhamentoExtremos(primaryRow);
  const stepAtHeight = criarEstimadorPassoPorAltura([primaryRow, secondaryRow], pitch, cfg);
  const resultSlots: ProjectedJoint[] = [];
  const secOrdered = secondaryRow ? [...secondaryRow.joints].sort((a, b) => a.l - b.l) : [];

  const createPredictedSlotAt = (
    lPos: number,
    template: ProjectedJoint,
    slotReason: 'internal_gap' | 'lead_partner' | 'trail_partner',
  ): ProjectedJoint => {
    const tPos = reta.evalAt(lPos);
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
      const expectedStep = stepAtHeight(lMid, avgY);

      if (gap >= 1.65 * expectedStep) {
        const numSteps = Math.min(4, Math.round(gap / expectedStep));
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
          resultSlots.push(createPredictedSlotAt(lPred, template, 'internal_gap'));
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
  const retaL = construirRetaAlinhamentoExtremos(rowL);
  const retaR = construirRetaAlinhamentoExtremos(rowR);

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
      const kc = projectPoint(getDetectionCenter(k), frame);
      return Math.abs(kc.l - p.l) < minDistL && Math.abs(kc.t - p.t) < minDistT;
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

/**
 * Executa o pipeline completo de filtragem espacial 3D retornando também os metadados
 * diagnósticos de todas as filas interpretadas, pares, micro-filas descartadas e slots
 * assumidos sem anotação direta da IA.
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
        counts: {
          rawJoints: 0,
          rawDirect: 0,
          finalTotal: 0,
          aiDetectedTables: 0,
          assumedNoAiTables: 0,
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
  const frame = estimarOrientacaoDominante(orientationSource);
  const orientationDeg = ((Math.atan2(frame.uL.y, frame.uL.x) * 180) / Math.PI + 360) % 360;

  const {rows: rawRows, discardedMicroRows} = identificarFilasTableJointDetalhado(
    joints,
    frame,
    pitch,
    cfg,
  );

  const dedupedResults = rawRows.map(r =>
    eliminarRepetidasNaFilaDetalhado(r, frame, pitch, cfg, rawRows),
  );
  const cleanRows = dedupedResults.map(res => res.row);
  const removedByRowId = new Map<number, ProjectedJoint[]>();
  dedupedResults.forEach(res => removedByRowId.set(res.row.id, res.removedDuplicates));

  const {pairs, unpaired} = parearFilasDeMesas(cleanRows, directObjects, frame, pitch, cfg);

  const rowStatusById = new Map<number, DiagnosticRowStatus>();
  for (const r of cleanRows) {
    rowStatusById.set(r.id, 'unpaired');
  }

  const tableObjects: Detection[] = [];
  const diagnosticPairs: DiagnosticPair[] = [];
  let aiDetectedTables = 0;
  let assumedNoAiTables = 0;

  pairs.forEach(([rowL, rowR], pairIndex) => {
    const paired = buildPairedTableObjects(rowL, rowR, frame, pitch, cfg);
    tableObjects.push(...paired.detections);
    rowStatusById.set(paired.primaryRowId, 'paired_primary');
    rowStatusById.set(paired.secondaryRowId, 'paired_secondary');

    for (const s of paired.diagnosticSlots) {
      if (s.source === 'assumed_no_ai') {
        assumedNoAiTables++;
      } else {
        aiDetectedTables++;
      }
    }

    diagnosticPairs.push({
      pairIndex,
      rowLId: rowL.id,
      rowRId: rowR.id,
      primaryRowId: paired.primaryRowId,
      secondaryRowId: paired.secondaryRowId,
      normWidth: estimateNormalizedRowDistance(rowL, rowR, frame, pitch),
      slots: paired.diagnosticSlots,
    });
  });

  // Filas isoladas de table_joint (sem fila parceira visível): mantém detecções reais e só prevê lacunas
  const unpairedRowsDiag: Array<{rowId: number; slots: DiagnosticSlot[]}> = [];
  for (const row of unpaired) {
    const slots = alinharEPreverFaltantesNaFila(row, null, frame, pitch, cfg);
    const reta = construirRetaAlinhamentoExtremos(row);
    const rowDiagSlots: DiagnosticSlot[] = [];

    for (const slot of slots) {
      const anchor: GuideAnchor = {
        x: clamp01(slot.cx),
        y: clamp01(slot.cy),
      };
      const offsetT = (row.tAtMid < 0.5 ? 1 : -1) * cfg.minPairWidthBase * 0.5 * slot.scale;
      const estimatedCenter = unprojectPoint(slot.l, reta.evalAt(slot.l) + offsetT, frame);
      const predictedCenter = Boolean(slot.isPredictedSlot);
      const det = makeCenteredObjectDetection(estimatedCenter, slot.det, [anchor], predictedCenter);
      tableObjects.push(det);

      if (predictedCenter) {
        assumedNoAiTables++;
      } else {
        aiDetectedTables++;
      }

      rowDiagSlots.push({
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
      cleanRowCount: cleanRows.length,
      discardedMicroRows: discardedMicroRows.map(r =>
        toDiagnosticRow(r, frame, 'discarded_micro_row', []),
      ),
      cleanRows: cleanRows.map(r =>
        toDiagnosticRow(
          r,
          frame,
          rowStatusById.get(r.id) ?? 'unpaired',
          removedByRowId.get(r.id) ?? [],
        ),
      ),
      pairs: diagnosticPairs,
      unpairedRows: unpairedRowsDiag,
      counts: {
        rawJoints: joints.length,
        rawDirect: directObjects.length,
        finalTotal: detections.length,
        aiDetectedTables,
        assumedNoAiTables,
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
