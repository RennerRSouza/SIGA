import type {Detection} from '../../domain/entities/Detection';
import type {ImageRgbaBuffer} from './screwScanner';

export type GradilCountMode = 'auto' | 'guide_line';

export interface NormalizedPoint {
  x: number;
  y: number;
}

export interface GradilCountResult {
  detections: Detection[];
  modeUsed: 'FEET_APEX' | 'PERSP_ADAPTIVE' | 'DIRECT_STACK' | 'GUIDE_LINE';
  guideLine?: {start: NormalizedPoint; end: NormalizedPoint};
  durationMs: number;
}

interface Peak1D {
  pos: number;
  val: number;
  prom: number;
  lv: number;
  rv: number;
}

const GRADIL_CLASS_ID = 2;
const GRADIL_LABEL = 'Gradil';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function makeGradilDetection(
  nx: number,
  ny: number,
  boxW: number,
  boxH: number,
  score = 0.95,
): Detection {
  const cx = clamp(nx, 0.005, 0.995);
  const cy = clamp(ny, 0.005, 0.995);
  const w = clamp(boxW, 0.014, 0.08);
  const h = clamp(boxH, 0.014, 0.08);
  return {
    box: {
      x: clamp(cx - w / 2, 0, 1 - w),
      y: clamp(cy - h / 2, 0, 1 - h),
      width: w,
      height: h,
    },
    score,
    classId: GRADIL_CLASS_ID,
    label: GRADIL_LABEL,
    guideFrom: [{x: cx, y: cy}],
  };
}

/**
 * Converte RGBA para canais metálicos (luminância, saturação HSV, valor HSV e metalLum = clamp(V - 0.55*S)).
 */
function extractMetalChannels(rgba: ImageRgbaBuffer): {
  gray: Float32Array;
  val: Float32Array;
  sat: Float32Array;
  metalLum: Float32Array;
} {
  const {data, width, height} = rgba;
  const n = width * height;
  const gray = new Float32Array(n);
  const val = new Float32Array(n);
  const sat = new Float32Array(n);
  const metalLum = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const off = i * 4;
    const r = data[off];
    const g = data[off + 1];
    const b = data[off + 2];
    gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    const s = mx > 0 ? ((mx - mn) * 255) / mx : 0;
    val[i] = mx;
    sat[i] = s;
    const ml = mx - 0.55 * s;
    metalLum[i] = ml > 0 ? ml : 0;
  }
  return {gray, val, sat, metalLum};
}

function gaussianSmooth1D(signal: Float32Array, sigma: number): Float32Array {
  const n = signal.length;
  const out = new Float32Array(n);
  const radius = Math.max(1, Math.min(8, Math.ceil(sigma * 2.5)));
  const ker = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp(-(k * k) / (2 * sigma * sigma));
    ker[k + radius] = w;
    sum += w;
  }
  for (let i = 0; i < ker.length; i++) ker[i] /= sum;

  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      const idx = clamp(i + k, 0, n - 1);
      acc += signal[idx] * ker[k + radius];
    }
    out[i] = acc;
  }
  return out;
}

function rollingMin1D(signal: Float32Array, win: number): Float32Array {
  const n = signal.length;
  const out = new Float32Array(n);
  const half = Math.floor(win / 2);
  for (let i = 0; i < n; i++) {
    let mn = Infinity;
    const lo = Math.max(0, i - half);
    const hi = Math.min(n - 1, i + half);
    for (let j = lo; j <= hi; j++) {
      if (signal[j] < mn) mn = signal[j];
    }
    out[i] = mn;
  }
  return out;
}

function rollingMax1D(signal: Float32Array, win: number): Float32Array {
  const n = signal.length;
  const out = new Float32Array(n);
  const half = Math.floor(win / 2);
  for (let i = 0; i < n; i++) {
    let mx = -Infinity;
    const lo = Math.max(0, i - half);
    const hi = Math.min(n - 1, i + half);
    for (let j = lo; j <= hi; j++) {
      if (signal[j] > mx) mx = signal[j];
    }
    out[i] = mx;
  }
  return out;
}

/**
 * Detector adaptativo de picos centralizados entre vales escuros (1D).
 * Funciona tanto sob espaçamento uniforme quanto sob perspectiva forte via `minDistFn`.
 */
export function detectAdaptivePeaks1D(
  signal: Float32Array,
  opts: {
    minDist?: number;
    minProm?: number;
    relPromThr?: number;
    blurSigma?: number;
    minDistFn?: (pos: number) => number;
  } = {},
): Peak1D[] {
  const n = signal.length;
  if (n < 10) return [];

  const minDist = opts.minDist ?? 5;
  const minProm = opts.minProm ?? 15.0;
  const relPromThr = opts.relPromThr ?? 0.15;
  const blurSigma = opts.blurSigma ?? 0.85;
  const minDistFn = opts.minDistFn;

  const sig = gaussianSmooth1D(signal, blurSigma);
  const win = Math.max(9, Math.min(35, (Math.floor(n / 8) | 1)));
  const localBase = rollingMin1D(sig, win);
  const localTop = rollingMax1D(sig, win);

  const rawPeaks: Peak1D[] = [];
  for (let i = 1; i < n - 1; i++) {
    if (sig[i] >= sig[i - 1] && sig[i] > sig[i + 1]) {
      let lv = i;
      while (lv > 0 && sig[lv - 1] <= sig[lv]) lv--;
      let rv = i;
      while (rv < n - 1 && sig[rv + 1] <= sig[rv]) rv++;

      const prom = Math.min(sig[i] - sig[lv], sig[i] - sig[rv]);
      const localDyn = Math.max(localTop[i] - localBase[i], 1.0);
      const relProm = prom / localDyn;

      if (prom >= minProm && relProm >= relPromThr && sig[i] > localBase[i] + minProm * 0.75) {
        let center = Math.round(0.5 * (lv + rv));
        if (sig[center] < 0.5 * (sig[i] + Math.min(sig[lv], sig[rv]))) {
          center = i;
        }
        rawPeaks.push({pos: center, val: sig[i], prom, lv, rv});
      }
    }
  }

  if (rawPeaks.length === 0) return [];

  rawPeaks.sort((a, b) => b.prom - a.prom);
  const selected: Peak1D[] = [];
  for (const cand of rawPeaks) {
    const md = minDistFn ? minDistFn(cand.pos) : minDist;
    let ok = true;
    for (const s of selected) {
      const mdS = minDistFn ? minDistFn(s.pos) : minDist;
      if (Math.abs(cand.pos - s.pos) < Math.max(md, mdS)) {
        ok = false;
        break;
      }
    }
    if (ok) selected.push(cand);
  }

  selected.sort((a, b) => a.pos - b.pos);
  return selected;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? 0.5 * (sorted[mid - 1] + sorted[mid]) : sorted[mid];
}

function percentile(arr: Float32Array, p: number): number {
  if (arr.length === 0) return 0;
  const copy = Array.from(arr);
  copy.sort((a, b) => a - b);
  const idx = clamp(Math.floor((p / 100) * (copy.length - 1)), 0, copy.length - 1);
  return copy[idx];
}

function trimEndpointIslands(
  pts: Array<{x: number; y: number}>,
  axis: 'x' | 'y',
  maxGapMult = 2.6,
): Array<{x: number; y: number}> {
  if (pts.length < 8) return pts;
  const coords = pts.map(p => (axis === 'x' ? p.x : p.y));
  const gaps: number[] = [];
  for (let i = 1; i < coords.length; i++) gaps.push(Math.abs(coords[i] - coords[i - 1]));
  const med = median(gaps);
  if (med < 3) return pts;

  let res = [...pts];
  for (let pass = 0; pass < 2; pass++) {
    if (res.length < 8) break;
    const cs = res.map(p => (axis === 'x' ? p.x : p.y));
    let trimmed = false;
    for (const k of [3, 2, 1]) {
      if (Math.abs(cs[k] - cs[k - 1]) > med * maxGapMult) {
        res = res.slice(k);
        trimmed = true;
        break;
      }
    }
    if (!trimmed) break;
  }
  for (let pass = 0; pass < 2; pass++) {
    if (res.length < 8) break;
    const cs = res.map(p => (axis === 'x' ? p.x : p.y));
    let trimmed = false;
    for (const k of [3, 2, 1]) {
      if (Math.abs(cs[cs.length - k] - cs[cs.length - k - 1]) > med * maxGapMult) {
        res = res.slice(0, res.length - k);
        trimmed = true;
        break;
      }
    }
    if (!trimmed) break;
  }
  return res;
}

/**
 * MODO 1 — RISCO / LINHA-GUIA INTERATIVA (100% CV, zero YOLO).
 * Amostra o perfil metálico ao longo da linha traçada pelo operador (início -> fim)
 * e conta cada tubo/pé centralizado entre vales escuros, com adaptação automática de perspectiva.
 */
export function countGradilAlongGuideLine(
  rgba: ImageRgbaBuffer,
  start: NormalizedPoint,
  end: NormalizedPoint,
): GradilCountResult {
  const t0 = Date.now();
  const {width, height} = rgba;
  const x0 = clamp(start.x, 0, 1) * (width - 1);
  const y0 = clamp(start.y, 0, 1) * (height - 1);
  const x1 = clamp(end.x, 0, 1) * (width - 1);
  const y1 = clamp(end.y, 0, 1) * (height - 1);

  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 16) {
    return {
      detections: [],
      modeUsed: 'GUIDE_LINE',
      guideLine: {start, end},
      durationMs: Date.now() - t0,
    };
  }

  const steps = Math.max(20, Math.round(len));
  const tx = dx / len;
  const ty = dy / len;
  const nx = -ty;
  const ny = tx;

  const {metalLum} = extractMetalChannels(rgba);
  const profile = new Float32Array(steps);
  const halfBand = 3;

  for (let i = 0; i < steps; i++) {
    const f = i / (steps - 1);
    const cx = x0 + dx * f;
    const cy = y0 + dy * f;
    let sum = 0;
    let cnt = 0;
    for (let b = -halfBand; b <= halfBand; b++) {
      const sx = Math.round(cx + nx * b);
      const sy = Math.round(cy + ny * b);
      if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
        sum += metalLum[sy * width + sx];
        cnt++;
      }
    }
    profile[i] = cnt > 0 ? sum / cnt : 0;
  }

  // Detecta se há compressão de perspectiva comparando densidade de bordas nas duas metades da linha
  const half = Math.floor(steps / 2);
  let leftEdge = 0;
  let rightEdge = 0;
  for (let i = 1; i < half; i++) leftEdge += Math.abs(profile[i] - profile[i - 1]);
  for (let i = half + 1; i < steps; i++) rightEdge += Math.abs(profile[i] - profile[i - 1]);
  leftEdge /= Math.max(1, half - 1);
  rightEdge /= Math.max(1, steps - half - 1);

  const ratio = Math.max(leftEdge, rightEdge) / Math.max(1e-3, Math.min(leftEdge, rightEdge));
  const baseMinDist = Math.max(4.5, Math.min(width, height) * 0.0085);

  let minDistFn: ((pos: number) => number) | undefined;
  if (ratio >= 1.25) {
    const dTight = baseMinDist;
    const dWide = Math.min(22, baseMinDist * Math.min(2.4, ratio * 1.15));
    const leftDenser = leftEdge >= rightEdge;
    minDistFn = (pos: number) => {
      const t = pos / Math.max(1, steps - 1);
      return leftDenser ? dTight + (dWide - dTight) * t : dWide - (dWide - dTight) * t;
    };
  }

  const peaks = detectAdaptivePeaks1D(profile, {
    minDist: baseMinDist,
    minProm: 12.0,
    relPromThr: 0.13,
    blurSigma: 0.75,
    minDistFn,
  });

  const boxW = Math.max(0.018, Math.min(0.035, 16 / Math.max(1, width)));
  const boxH = Math.max(0.018, Math.min(0.035, 16 / Math.max(1, height)));

  const detections: Detection[] = peaks.map(p => {
    const f = p.pos / Math.max(1, steps - 1);
    const px = (x0 + dx * f) / width;
    const py = (y0 + dy * f) / height;
    return makeGradilDetection(px, py, boxW, boxH, 0.96);
  });

  return {
    detections,
    modeUsed: 'GUIDE_LINE',
    guideLine: {start, end},
    durationMs: Date.now() - t0,
  };
}

// --- Utilitários 2D leves para o Modo Automático (v4.3 Apex-on-Shadow + Perspectiva + Pilha Direta) ---

function boxFilter2D(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const r = Math.max(1, radius);

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let cnt = 0;
    for (let x = 0; x <= Math.min(w - 1, r); x++) {
      sum += src[row + x];
      cnt++;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / cnt;
      const addX = x + r + 1;
      const remX = x - r;
      if (addX < w) {
        sum += src[row + addX];
        cnt++;
      }
      if (remX >= 0) {
        sum -= src[row + remX];
        cnt--;
      }
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let cnt = 0;
    for (let y = 0; y <= Math.min(h - 1, r); y++) {
      sum += tmp[y * w + x];
      cnt++;
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / cnt;
      const addY = y + r + 1;
      const remY = y - r;
      if (addY < h) {
        sum += tmp[addY * w + x];
        cnt++;
      }
      if (remY >= 0) {
        sum -= tmp[remY * w + x];
        cnt--;
      }
    }
  }
  return out;
}

function morphExtrema2D(src: Float32Array, w: number, h: number, radius: number, isMax: boolean): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const r = Math.max(1, radius);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let best = isMax ? -Infinity : Infinity;
      const lo = Math.max(0, x - r);
      const hi = Math.min(w - 1, x + r);
      for (let k = lo; k <= hi; k++) {
        const v = src[row + k];
        if (isMax ? v > best : v < best) best = v;
      }
      tmp[row + x] = best;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      let best = isMax ? -Infinity : Infinity;
      const lo = Math.max(0, y - r);
      const hi = Math.min(h - 1, y + r);
      for (let k = lo; k <= hi; k++) {
        const v = tmp[k * w + x];
        if (isMax ? v > best : v < best) best = v;
      }
      out[y * w + x] = best;
    }
  }
  return out;
}

function morphBinary2D(src: Uint8Array, w: number, h: number, rx: number, ry: number, dilate: boolean): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const lo = Math.max(0, x - rx);
      const hi = Math.min(w - 1, x + rx);
      let flag = dilate ? 0 : 1;
      for (let k = lo; k <= hi; k++) {
        if (dilate ? src[row + k] === 1 : src[row + k] === 0) {
          flag = dilate ? 1 : 0;
          break;
        }
      }
      tmp[row + x] = flag;
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const lo = Math.max(0, y - ry);
      const hi = Math.min(h - 1, y + ry);
      let flag = dilate ? 0 : 1;
      for (let k = lo; k <= hi; k++) {
        if (dilate ? tmp[k * w + x] === 1 : tmp[k * w + x] === 0) {
          flag = dilate ? 1 : 0;
          break;
        }
      }
      out[y * w + x] = flag;
    }
  }
  return out;
}

interface ComponentStat {
  label: number;
  x: number;
  y: number;
  w: number;
  h: number;
  area: number;
}

function connectedComponents(bw: Uint8Array, w: number, h: number): {labels: Int32Array; stats: ComponentStat[]} {
  const labels = new Int32Array(w * h);
  const stats: ComponentStat[] = [];
  const queue = new Int32Array(w * h);
  let nextLabel = 1;

  for (let i = 0; i < w * h; i++) {
    if (bw[i] === 0 || labels[i] !== 0) continue;
    const lbl = nextLabel++;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    labels[i] = lbl;

    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    let area = 0;

    while (head < tail) {
      const idx = queue[head++];
      const cy = Math.floor(idx / w);
      const cx = idx - cy * w;
      area++;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      const neighbors = [
        cx > 0 ? idx - 1 : -1,
        cx + 1 < w ? idx + 1 : -1,
        cy > 0 ? idx - w : -1,
        cy + 1 < h ? idx + w : -1,
      ];
      for (const nb of neighbors) {
        if (nb >= 0 && bw[nb] === 1 && labels[nb] === 0) {
          labels[nb] = lbl;
          queue[tail++] = nb;
        }
      }
    }
    stats.push({label: lbl, x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, area});
  }
  return {labels, stats};
}

function downsampleRgba(rgba: ImageRgbaBuffer, maxSide = 480): ImageRgbaBuffer {
  const {width, height, data} = rgba;
  const maxDim = Math.max(width, height);
  if (maxDim <= maxSide) return rgba;
  const sc = maxSide / maxDim;
  const nw = Math.max(32, Math.round(width * sc));
  const nh = Math.max(32, Math.round(height * sc));
  const out = new Uint8Array(nw * nh * 4);
  for (let y = 0; y < nh; y++) {
    const sy = Math.min(height - 1, Math.floor(y / sc));
    for (let x = 0; x < nw; x++) {
      const sx = Math.min(width - 1, Math.floor(x / sc));
      const si = (sy * width + sx) * 4;
      const di = (y * nw + x) * 4;
      out[di] = data[si];
      out[di + 1] = data[si + 1];
      out[di + 2] = data[si + 2];
      out[di + 3] = 255;
    }
  }
  return {data: out, width: nw, height: nh};
}

/**
 * MODO 2 — AUTOMÁTICO (v4.3 Apex-on-Shadow + Perspectiva Adaptativa + Pilha Direta — 100% CV, zero YOLO).
 * Preserva pilhas diretas (como 36575) e resolve ângulos 3/4 travando nos pés brilhantes na sombra.
 */
export function countGradilAutomatic(rgba: ImageRgbaBuffer): GradilCountResult {
  const t0 = Date.now();
  const work = downsampleRgba(rgba, 720);
  const w = work.width;
  const h = work.height;
  const {gray, val, sat, metalLum} = extractMetalChannels(work);

  // 1. Mapa Apex-on-Shadow (metal claro de baixa saturação vizinho de sombra profunda)
  const rad = Math.max(5, Math.round(w * 0.014));
  const localMax = morphExtrema2D(val, w, h, rad, true);
  const localMin = morphExtrema2D(val, w, h, rad, false);
  const metalApexMask = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    metalApexMask[i] = sat[i] < 65 && val[i] > 155 ? 1 : 0;
  }
  const metalFrac = boxFilter2D(metalApexMask, w, h, rad);
  const apexShadow = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const lRange = (localMax[i] - localMin[i]) / 255.0;
    const shadowDepth = clamp((105.0 - localMin[i]) / 80.0, 0, 1);
    const brightApex = clamp((localMax[i] - 140.0) / 100.0, 0, 1);
    const mf = clamp(metalFrac[i] * 4.0, 0, 1);
    apexShadow[i] = lRange * shadowDepth * brightApex * mf;
  }

  // 2. Energia de bordas diagonais (12°..62° — isola pés inclinados, ignora barras verticais 0° da frente)
  const diagRaw = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const gx =
        -gray[idx - w - 1] + gray[idx - w + 1] -
        2 * gray[idx - 1] + 2 * gray[idx + 1] -
        gray[idx + w - 1] + gray[idx + w + 1];
      const gy =
        -gray[idx - w - 1] - 2 * gray[idx - w] - gray[idx - w + 1] +
        gray[idx + w - 1] + 2 * gray[idx + w] + gray[idx + w + 1];
      let ang = (Math.atan2(gy, gx) * 180) / Math.PI;
      if (ang < 0) ang += 180;
      if ((ang >= 12 && ang <= 62) || (ang >= 118 && ang <= 168)) {
        diagRaw[idx] = apexShadow[idx];
      }
    }
  }
  const diagEnergy = boxFilter2D(diagRaw, w, h, Math.max(5, Math.round(w * 0.015)));

  const yBotStart = Math.floor(h * 0.54);
  const botSliceAS = apexShadow.subarray(Math.floor(h * 0.5) * w);
  const botSliceDG = diagEnergy.subarray(yBotStart * w);
  const botC = percentile(botSliceAS, 95);
  const diagBot = percentile(botSliceDG, 98);

  const boxW = Math.max(0.018, Math.min(0.035, 14 / Math.max(1, w)));
  const boxH = Math.max(0.018, Math.min(0.035, 14 / Math.max(1, h)));

  // --- RAMO A: FEET_APEX (Pés metálicos na sombra — Desafios 1, 2, 3, 4; NÃO dispara na 36575) ---
  if (diagBot >= 0.30 && botC >= 0.65) {
    const thr = Math.max(0.1, diagBot * 0.3);
    const bw = new Uint8Array(w * h);
    for (let y = yBotStart; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (diagEnergy[y * w + x] >= thr) bw[y * w + x] = 1;
      }
    }
    const rxC = Math.max(6, Math.round(w * 0.02));
    const ryC = Math.max(3, Math.round(h * 0.008));
    let closed = morphBinary2D(bw, w, h, rxC, ryC, true);
    closed = morphBinary2D(closed, w, h, rxC, ryC, false);
    closed = morphBinary2D(closed, w, h, 2, 2, false);
    closed = morphBinary2D(closed, w, h, 2, 2, true);

    const {labels, stats} = connectedComponents(closed, w, h);
    let best: ComponentStat | null = null;
    let bestScore = -1;
    for (const st of stats) {
      if (st.area < 140 || Math.max(st.w, st.h) < 28) continue;
      let sumAS = 0;
      let sumDG = 0;
      let cnt = 0;
      for (let y = st.y; y < st.y + st.h; y++) {
        for (let x = st.x; x < st.x + st.w; x++) {
          if (labels[y * w + x] === st.label) {
            sumAS += apexShadow[y * w + x];
            sumDG += diagEnergy[y * w + x];
            cnt++;
          }
        }
      }
      if (cnt === 0) continue;
      const meanAS = sumAS / cnt;
      const meanDG = sumDG / cnt;
      const span = Math.max(st.w, st.h);
      const elong = span / Math.max(8, Math.min(st.w, st.h));
      const sc = span * Math.pow(meanAS, 0.7) * Math.pow(meanDG, 0.5) * Math.min(2.5, 0.7 + 0.3 * elong);
      if (sc > bestScore) {
        bestScore = sc;
        best = st;
      }
    }

    if (best) {
      let activeComp = best;
      let activeLabels = labels;
      const horiz = best.w >= best.h * 0.85;

      // Se coluna vertical de pés (ex. palete horizontal), expande para cima até y = 18%
      if (!horiz) {
        const fullBw = new Uint8Array(w * h);
        const yUp = Math.floor(h * 0.18);
        for (let y = yUp; y < h; y++) {
          for (let x = 0; x < w; x++) {
            if (diagEnergy[y * w + x] >= thr * 0.78) fullBw[y * w + x] = 1;
          }
        }
        let fc = morphBinary2D(fullBw, w, h, rxC, Math.max(4, Math.round(h * 0.015)), true);
        fc = morphBinary2D(fc, w, h, rxC, Math.max(4, Math.round(h * 0.015)), false);
        const cc2 = connectedComponents(fc, w, h);
        let bestOv = 0;
        let best2: ComponentStat | null = null;
        for (const st2 of cc2.stats) {
          let ov = 0;
          const xLo = Math.max(st2.x, best.x);
          const xHi = Math.min(st2.x + st2.w, best.x + best.w);
          const yLo = Math.max(st2.y, best.y);
          const yHi = Math.min(st2.y + st2.h, best.y + best.h);
          for (let y = yLo; y < yHi; y++) {
            for (let x = xLo; x < xHi; x++) {
              if (cc2.labels[y * w + x] === st2.label && labels[y * w + x] === best.label) ov++;
            }
          }
          if (ov > bestOv) {
            bestOv = ov;
            best2 = st2;
          }
        }
        if (best2) {
          activeComp = best2;
          activeLabels = cc2.labels;
        }
      }

      const pts: Array<{x: number; y: number}> = [];
      if (horiz) {
        const ext = Math.min(36, Math.round(w * 0.09));
        const xStart = Math.max(0, activeComp.x - 8);
        const xEnd = Math.min(w - 1, activeComp.x + activeComp.w + ext);
        const len = xEnd - xStart + 1;
        const ys = new Float32Array(len);
        const valid = new Uint8Array(len);

        for (let i = 0; i < len; i++) {
          const x = xStart + i;
          let sumY = 0;
          let sumW = 0;
          for (let y = activeComp.y; y < activeComp.y + activeComp.h; y++) {
            if (activeLabels[y * w + x] === activeComp.label) {
              const wt = apexShadow[y * w + x] + 1e-4;
              sumY += y * wt;
              sumW += wt;
            }
          }
          if (sumW > 0) {
            ys[i] = sumY / sumW;
            valid[i] = 1;
          }
        }
        // Interpolar lacunas e suavizar linha central
        let lastV = -1;
        for (let i = 0; i < len; i++) {
          if (valid[i]) {
            if (lastV >= 0 && i - lastV > 1) {
              for (let k = lastV + 1; k < i; k++) {
                ys[k] = ys[lastV] + ((ys[i] - ys[lastV]) * (k - lastV)) / (i - lastV);
              }
            } else if (lastV < 0) {
              for (let k = 0; k < i; k++) ys[k] = ys[i];
            }
            lastV = i;
          }
        }
        if (lastV >= 0) {
          for (let k = lastV + 1; k < len; k++) ys[k] = ys[lastV];
          const ysSmooth = gaussianSmooth1D(ys, Math.max(4, len * 0.05));
          const prof = new Float32Array(len);
          for (let i = 0; i < len; i++) {
            const x = xStart + i;
            const yc = Math.round(clamp(ysSmooth[i], 2, h - 3));
            let s = 0;
            for (let dy = -2; dy <= 2; dy++) s += metalLum[(yc + dy) * w + x];
            prof[i] = s / 5;
          }
          const peaks = detectAdaptivePeaks1D(prof, {
            minDist: Math.max(4, Math.round(w * 0.0085)),
            minProm: 14.0,
            relPromThr: 0.14,
          });
          for (const p of peaks) {
            const px = xStart + p.pos;
            const py = Math.round(clamp(ysSmooth[p.pos], 2, h - 3));
            const inside = px <= activeComp.x + activeComp.w;
            let maxAS = 0;
            let maxDG = 0;
            for (let dy = -5; dy <= 5; dy++) {
              for (let dx = -4; dx <= 4; dx++) {
                const yy = clamp(py + dy, 0, h - 1);
                const xx = clamp(px + dx, 0, w - 1);
                if (apexShadow[yy * w + xx] > maxAS) maxAS = apexShadow[yy * w + xx];
                if (diagEnergy[yy * w + xx] > maxDG) maxDG = diagEnergy[yy * w + xx];
              }
            }
            if (inside ? maxAS >= 0.22 && maxDG >= 0.13 : maxAS >= 0.08 && maxDG >= 0.02) {
              pts.push({x: px, y: py});
            }
          }
        }
        const cleaned = trimEndpointIslands(pts, 'x', 2.5);
        if (cleaned.length >= 6) {
          return {
            detections: cleaned.map(p => makeGradilDetection(p.x / w, p.y / h, boxW, boxH, 0.94)),
            modeUsed: 'FEET_APEX',
            durationMs: Date.now() - t0,
          };
        }
      } else {
        const yStart = Math.max(Math.floor(h * 0.16), activeComp.y);
        const yEnd = Math.min(h - 1, activeComp.y + activeComp.h + 6);
        const len = yEnd - yStart + 1;
        const xs = new Float32Array(len);
        const valid = new Uint8Array(len);

        for (let i = 0; i < len; i++) {
          const y = yStart + i;
          let sumX = 0;
          let sumW = 0;
          for (let x = activeComp.x; x < activeComp.x + activeComp.w; x++) {
            if (activeLabels[y * w + x] === activeComp.label) {
              const wt = apexShadow[y * w + x] + 1e-4;
              sumX += x * wt;
              sumW += wt;
            }
          }
          if (sumW > 0) {
            xs[i] = sumX / sumW;
            valid[i] = 1;
          }
        }
        let lastV = -1;
        for (let i = 0; i < len; i++) {
          if (valid[i]) {
            if (lastV >= 0 && i - lastV > 1) {
              for (let k = lastV + 1; k < i; k++) {
                xs[k] = xs[lastV] + ((xs[i] - xs[lastV]) * (k - lastV)) / (i - lastV);
              }
            } else if (lastV < 0) {
              for (let k = 0; k < i; k++) xs[k] = xs[i];
            }
            lastV = i;
          }
        }
        if (lastV >= 0) {
          for (let k = lastV + 1; k < len; k++) xs[k] = xs[lastV];
          const xsSmooth = gaussianSmooth1D(xs, Math.max(4, len * 0.05));
          const prof = new Float32Array(len);
          for (let i = 0; i < len; i++) {
            const y = yStart + i;
            const xc = Math.round(clamp(xsSmooth[i], 2, w - 3));
            let s = 0;
            for (let dx = -2; dx <= 2; dx++) s += metalLum[y * w + (xc + dx)];
            prof[i] = s / 5;
          }
          const peaks = detectAdaptivePeaks1D(prof, {
            minDist: Math.max(6, Math.round(h * 0.018)),
            minProm: 15.0,
            relPromThr: 0.15,
          });
          for (const p of peaks) {
            const py = yStart + p.pos;
            const px = Math.round(clamp(xsSmooth[p.pos], 2, w - 3));
            pts.push({x: px, y: py});
          }
        }
        const cleaned = trimEndpointIslands(pts, 'y', 2.6);
        if (cleaned.length >= 6) {
          return {
            detections: cleaned.map(p => makeGradilDetection(p.x / w, p.y / h, boxW, boxH, 0.94)),
            modeUsed: 'FEET_APEX',
            durationMs: Date.now() - t0,
          };
        }
      }
    }
  }

  // --- RAMO B/C: Pilha Direta (v3.3) ou Perspectiva Adaptativa (Desafio 5) ---
  const p95 = percentile(apexShadow, 95);
  const bwMain = new Uint8Array(w * h);
  const mainThr = Math.max(0.14, p95 * 0.42);
  for (let i = 0; i < w * h; i++) {
    if (apexShadow[i] >= mainThr) bwMain[i] = 1;
  }
  const rxM = Math.max(8, Math.round(w * 0.025));
  const ryM = Math.max(6, Math.round(h * 0.025));
  let mainClosed = morphBinary2D(bwMain, w, h, rxM, ryM, true);
  mainClosed = morphBinary2D(mainClosed, w, h, rxM, ryM, false);
  const mainCC = connectedComponents(mainClosed, w, h);

  let mainComp: ComponentStat | null = null;
  for (const st of mainCC.stats) {
    if (!mainComp || st.area > mainComp.area) mainComp = st;
  }

  const rx = mainComp ? mainComp.x : Math.floor(w * 0.1);
  const ry = mainComp ? mainComp.y : Math.floor(h * 0.15);
  const cw = mainComp ? mainComp.w : Math.floor(w * 0.8);
  const ch = mainComp ? mainComp.h : Math.floor(h * 0.7);

  // Decide eixo dominante (tubos verticais -> varrer X; tubos horizontais -> varrer Y)
  let sumGX = 0;
  let sumGY = 0;
  for (let y = Math.max(1, ry); y < Math.min(h - 1, ry + ch); y++) {
    for (let x = Math.max(1, rx); x < Math.min(w - 1, rx + cw); x++) {
      const idx = y * w + x;
      sumGX += Math.abs(gray[idx + 1] - gray[idx - 1]);
      sumGY += Math.abs(gray[idx + w] - gray[idx - w]);
    }
  }
  const sweepX = sumGX >= sumGY;

  if (sweepX) {
    // Avalia se há forte perspectiva (largura grande + forte assimetria de densidade de bordas)
    const yMid = Math.round(ry + ch * 0.42);
    const profMid = new Float32Array(cw);
    for (let i = 0; i < cw; i++) {
      let s = 0;
      for (let dy = -3; dy <= 3; dy++) {
        const yy = clamp(yMid + dy, 0, h - 1);
        s += metalLum[yy * w + (rx + i)];
      }
      profMid[i] = s / 7;
    }
    const half = Math.floor(cw / 2);
    let eL = 0;
    let eR = 0;
    for (let i = 1; i < half; i++) eL += Math.abs(profMid[i] - profMid[i - 1]);
    for (let i = half + 1; i < cw; i++) eR += Math.abs(profMid[i] - profMid[i - 1]);
    const asym = Math.max(eL, eR) / Math.max(1e-3, Math.min(eL, eR));
    const isPersp = asym >= 1.35 && cw > w * 0.55;

    const ySample = Math.round(ry + ch * (isPersp ? 0.16 : 0.46));
    const prof = new Float32Array(cw);
    for (let i = 0; i < cw; i++) {
      let s = 0;
      for (let dy = -3; dy <= 3; dy++) {
        const yy = clamp(ySample + dy, 0, h - 1);
        s += metalLum[yy * w + (rx + i)];
      }
      prof[i] = s / 7;
    }

    const dTight = Math.max(4.5, w * 0.008);
    const dWide = Math.max(11.0, w * 0.02);
    const peaks = detectAdaptivePeaks1D(prof, {
      minDist: Math.max(5, Math.round(w * 0.014)),
      minProm: isPersp ? 10.0 : 14.0,
      relPromThr: isPersp ? 0.11 : 0.15,
      blurSigma: isPersp ? 0.6 : 0.85,
      minDistFn: isPersp
        ? pos => {
            const t = pos / Math.max(1, cw - 1);
            return eL >= eR
              ? dTight + (dWide - dTight) * Math.pow(t, 1.15)
              : dWide - (dWide - dTight) * Math.pow(t, 1.15);
          }
        : undefined,
    });

    const pts = trimEndpointIslands(
      peaks.map(p => ({x: rx + p.pos, y: ySample})),
      'x',
      2.8,
    );
    return {
      detections: pts.map(p => makeGradilDetection(p.x / w, p.y / h, boxW, boxH, 0.92)),
      modeUsed: isPersp ? 'PERSP_ADAPTIVE' : 'DIRECT_STACK',
      durationMs: Date.now() - t0,
    };
  } else {
    const xSample = Math.round(rx + cw * 0.5);
    const prof = new Float32Array(ch);
    for (let i = 0; i < ch; i++) {
      let s = 0;
      for (let dx = -3; dx <= 3; dx++) {
        const xx = clamp(xSample + dx, 0, w - 1);
        s += metalLum[(ry + i) * w + xx];
      }
      prof[i] = s / 7;
    }
    const peaks = detectAdaptivePeaks1D(prof, {
      minDist: Math.max(5, Math.round(h * 0.015)),
      minProm: 14.0,
      relPromThr: 0.15,
    });
    const pts = trimEndpointIslands(
      peaks.map(p => ({x: xSample, y: ry + p.pos})),
      'y',
      2.8,
    );
    return {
      detections: pts.map(p => makeGradilDetection(p.x / w, p.y / h, boxW, boxH, 0.92)),
      modeUsed: 'DIRECT_STACK',
      durationMs: Date.now() - t0,
    };
  }
}
