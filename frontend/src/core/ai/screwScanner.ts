import { Detection } from '../../domain/entities/Detection';

export interface ImageRgbaBuffer {
  data: Uint8Array;
  width: number;
  height: number;
}

export interface ScrewSignature {
  minV: number;
  maxS: number;
  minContrast: number;
  refPeakV: number;
}

export interface ScrewScanResult {
  found: boolean;
  snapX: number;
  snapY: number;
  score: number;
  pixelCount: number;
  contrast: number;
}

export interface ScrewScanOptions {
  excludePoints?: Array<{ x: number; y: number; radius: number }>;
  maxMatchRatio?: number;
}

function rgbToSatVal(r: number, g: number, b: number): { s: number; v: number } {
  const max = r > g ? (r > b ? r : b) : g > b ? g : b;
  const min = r < g ? (r < b ? r : b) : g < b ? g : b;
  const v = max;
  const s = max === 0 ? 0 : ((max - min) * 255) / max;
  return { s, v };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Calibra a assinatura HSV do parafuso metálico cinza-brilhante a partir das caixas
 * `table_joint` reais detectadas pela IA na mesma imagem.
 */
export function calibrateScrewSignature(
  image: ImageRgbaBuffer,
  realJoints: Detection[],
): ScrewSignature {
  const defaultSig: ScrewSignature = {
    minV: 145,
    maxS: 70,
    minContrast: 18,
    refPeakV: 205,
  };

  if (image.width <= 0 || image.height <= 0 || realJoints.length === 0) {
    return defaultSig;
  }

  const highConf = realJoints.filter(j => j.score >= 0.4);
  const pool = (highConf.length >= 3 ? highConf : realJoints).slice(0, 30);

  const peakVs: number[] = [];
  const lowSs: number[] = [];

  for (const det of pool) {
    const x1 = Math.max(0, Math.floor(det.box.x * image.width));
    const y1 = Math.max(0, Math.floor(det.box.y * image.height));
    const x2 = Math.min(image.width, Math.ceil((det.box.x + det.box.width) * image.width));
    const y2 = Math.min(image.height, Math.ceil((det.box.y + det.box.height) * image.height));
    if (x2 <= x1 || y2 <= y1) continue;

    const vs: number[] = [];
    const ss: number[] = [];
    const stepX = Math.max(1, Math.floor((x2 - x1) / 16));
    const stepY = Math.max(1, Math.floor((y2 - y1) / 16));

    for (let y = y1; y < y2; y += stepY) {
      for (let x = x1; x < x2; x += stepX) {
        const idx = (y * image.width + x) * 4;
        const { s, v } = rgbToSatVal(image.data[idx], image.data[idx + 1], image.data[idx + 2]);
        vs.push(v);
        ss.push(s);
      }
    }

    if (vs.length > 0) {
      vs.sort((a, b) => a - b);
      ss.sort((a, b) => a - b);
      peakVs.push(percentile(vs, 0.9));
      lowSs.push(percentile(ss, 0.2));
    }
  }

  if (peakVs.length === 0) {
    return defaultSig;
  }

  const refPeakV = median(peakVs);
  const refLowS = median(lowSs);
  const minV = Math.max(95, Math.min(205, refPeakV * 0.72));
  const maxS = Math.max(55, Math.min(90, refLowS + 30));

  return {
    minV,
    maxS,
    minContrast: 18,
    refPeakV,
  };
}

/**
 * Escaneia uma ROI normalizada [centerX ± halfW, centerY ± halfH] em busca do brilho
 * cinza-metálico de um parafuso de `table_joint` sobre madeira/preto/marrom.
 * Exige contraste local para evitar falsos positivos em fundos brancos uniformes.
 */
export function scanForScrewInRoi(
  image: ImageRgbaBuffer,
  centerX: number,
  centerY: number,
  halfW: number,
  halfH: number,
  signature: ScrewSignature,
  options?: ScrewScanOptions,
): ScrewScanResult {
  const empty: ScrewScanResult = {
    found: false,
    snapX: centerX,
    snapY: centerY,
    score: 0,
    pixelCount: 0,
    contrast: 0,
  };

  if (image.width <= 0 || image.height <= 0) {
    return empty;
  }

  const x1 = Math.max(0, Math.floor((centerX - halfW) * image.width));
  const y1 = Math.max(0, Math.floor((centerY - halfH) * image.height));
  const x2 = Math.min(image.width - 1, Math.ceil((centerX + halfW) * image.width));
  const y2 = Math.min(image.height - 1, Math.ceil((centerY + halfH) * image.height));

  const roiW = x2 - x1 + 1;
  const roiH = y2 - y1 + 1;
  if (roiW < 3 || roiH < 3) {
    return empty;
  }

  const n = roiW * roiH;
  const vs = new Float32Array(n);
  const matchScores = new Float32Array(n);
  const allVs: number[] = [];
  const excludePoints = options?.excludePoints ?? [];

  const cxPx = centerX * image.width;
  const cyPx = centerY * image.height;
  const maxDist = Math.max(1, Math.hypot(roiW * 0.5, roiH * 0.5));

  let pixelCount = 0;
  let unmaskedPixels = 0;

  for (let py = y1; py <= y2; py++) {
    const ry = py - y1;
    const normY = (py + 0.5) / image.height;
    for (let px = x1; px <= x2; px++) {
      const rx = px - x1;
      const normX = (px + 0.5) / image.width;
      const imgIdx = (py * image.width + px) * 4;
      const { s, v } = rgbToSatVal(
        image.data[imgIdx],
        image.data[imgIdx + 1],
        image.data[imgIdx + 2],
      );
      const localIdx = ry * roiW + rx;
      vs[localIdx] = v;

      if (
        excludePoints.length > 0 &&
        excludePoints.some(ep => Math.hypot(normX - ep.x, normY - ep.y) <= ep.radius)
      ) {
        continue;
      }

      unmaskedPixels++;
      allVs.push(v);

      if (v >= signature.minV && s <= signature.maxS) {
        pixelCount++;
        const vFactor = (v - signature.minV) / Math.max(1, 255 - signature.minV);
        const sFactor = 1 - s / Math.max(1, signature.maxS);
        const distNorm = Math.min(1, Math.hypot(px - cxPx, py - cyPx) / maxDist);
        const centerWeight = 1.0 - 0.35 * distNorm;
        matchScores[localIdx] = (0.55 + 0.30 * vFactor + 0.15 * sFactor) * centerWeight;
      }
    }
  }

  if (unmaskedPixels < 3) {
    return empty;
  }

  allVs.sort((a, b) => a - b);
  const p15V = percentile(allVs, 0.15);
  const p95V = percentile(allVs, 0.95);
  const contrast = p95V - p15V;

  if (pixelCount < 3 || contrast < signature.minContrast) {
    return {
      ...empty,
      pixelCount,
      contrast,
    };
  }

  // Rejeita superfícies extensas e claras (ex: tábua de mesa iluminada pelo sol sem parafuso pontual)
  const maxMatchRatio = options?.maxMatchRatio ?? 0.68;
  if (pixelCount / unmaskedPixels > maxMatchRatio) {
    return {
      ...empty,
      pixelCount,
      contrast,
    };
  }

  // Encontra o pico de aglomeração (soma em vizinhança 3x3) para ignorar ruído isolado
  let bestClusterSum = 0;
  let bestRx = Math.floor(roiW / 2);
  let bestRy = Math.floor(roiH / 2);

  for (let ry = 0; ry < roiH; ry++) {
    for (let rx = 0; rx < roiW; rx++) {
      const centerVal = matchScores[ry * roiW + rx];
      if (centerVal <= 0) continue;

      let sum3x3 = 0;
      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = ry + dy;
        if (ny < 0 || ny >= roiH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = rx + dx;
          if (nx < 0 || nx >= roiW) continue;
          const val = matchScores[ny * roiW + nx];
          if (val > 0) {
            sum3x3 += val;
            neighbors++;
          }
        }
      }

      if (neighbors >= 2 && sum3x3 > bestClusterSum) {
        bestClusterSum = sum3x3;
        bestRx = rx;
        bestRy = ry;
      }
    }
  }

  if (bestClusterSum <= 0) {
    return {
      ...empty,
      pixelCount,
      contrast,
    };
  }

  // Centróide ponderado ao redor do pico encontrado
  const clusterRadius = Math.max(2, Math.round(Math.min(roiW, roiH) * 0.25));
  const ringVs: number[] = [];
  const outerRingRadius = clusterRadius + 3;
  for (let ry = Math.max(0, bestRy - outerRingRadius); ry <= Math.min(roiH - 1, bestRy + outerRingRadius); ry++) {
    for (let rx = Math.max(0, bestRx - outerRingRadius); rx <= Math.min(roiW - 1, bestRx + outerRingRadius); rx++) {
      const dist = Math.max(Math.abs(rx - bestRx), Math.abs(ry - bestRy));
      if (dist > clusterRadius) {
        ringVs.push(vs[ry * roiW + rx]);
      }
    }
  }
  const peakV = vs[bestRy * roiW + bestRx];
  if (
    ringVs.length >= 6 &&
    peakV - median(ringVs) < Math.max(12, signature.minContrast * 0.7)
  ) {
    return {
      ...empty,
      pixelCount,
      contrast,
    };
  }
  let sumW = 0;
  let sumX = 0;
  let sumY = 0;
  let clusterPixels = 0;

  for (let ry = Math.max(0, bestRy - clusterRadius); ry <= Math.min(roiH - 1, bestRy + clusterRadius); ry++) {
    for (let rx = Math.max(0, bestRx - clusterRadius); rx <= Math.min(roiW - 1, bestRx + clusterRadius); rx++) {
      const wVal = matchScores[ry * roiW + rx];
      if (wVal > 0) {
        sumW += wVal;
        sumX += (x1 + rx + 0.5) * wVal;
        sumY += (y1 + ry + 0.5) * wVal;
        clusterPixels++;
      }
    }
  }

  if (clusterPixels < 3 || sumW <= 0) {
    return {
      ...empty,
      pixelCount,
      contrast,
    };
  }

  const snapX = Math.max(0.005, Math.min(0.995, sumX / sumW / image.width));
  const snapY = Math.max(0.005, Math.min(0.995, sumY / sumW / image.height));

  return {
    found: true,
    snapX,
    snapY,
    score: bestClusterSum / 9.0,
    pixelCount: clusterPixels,
    contrast,
  };
}
