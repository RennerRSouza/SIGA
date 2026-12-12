import type {Detection} from '../../domain/entities/Detection';

/** Cor exclusiva para diferenciar objetos adicionados manualmente pelo operador humano (IA × Humano). */
export const MANUAL_ACCENT_COLOR = '#D946EF';

/** Cor exclusiva para centros preditos geometricamente pelo algoritmo. */
export const PREDICTED_CENTER_COLOR = '#00E5FF';

const FIXED_COLORS: Record<string, string> = {
  table_joint: '#32CD32',
  'Black-Fold-Table': '#FF3B30',
  'Brown-Fold-Table': '#007AFF',
  Gradil: '#FF9500',
  manual: '#AF52DE',
};

/**
 * Paleta de alto contraste com 16 cores perceptualmente distintas para classes dinâmicas.
 * Evita sobreposição com MANUAL_ACCENT_COLOR (#D946EF) e PREDICTED_CENTER_COLOR (#00E5FF)
 * e evita tons próximos do laranja de Gradil (#FF9500) nas primeiras posições.
 */
export const OBJECT_PALETTE = [
  '#3B82F6', // Azul Royal
  '#FDE047', // Amarelo Canário (bem distante do laranja #FF9500)
  '#8B5CF6', // Violeta
  '#14B8A6', // Turquesa / Teal
  '#FB7185', // Rosa Coral
  '#38BDF8', // Azul Celeste
  '#A3E635', // Lima Claro
  '#6366F1', // Índigo
  '#F43F5E', // Carmesim Rosado
  '#10B981', // Verde Esmeralda
  '#60A5FA', // Azul Claro
  '#EC4899', // Rosa Pink
  '#2DD4BF', // Menta
  '#7C3AED', // Roxo Profundo
  '#0284C7', // Azul Oceano
  '#FACC15', // Amarelo Ouro
] as const;

/** Distância perceptual mínima (redmean RGB, 0..765) entre cores na mesma cena. */
export const MIN_PERCEPTUAL_COLOR_DISTANCE = 110;

export function isManualDetection(det: Pick<Detection, 'manual' | 'label'>): boolean {
  return Boolean(det.manual) || det.label === 'manual';
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Distância perceptual aproximada (redmean) entre duas cores hex #RRGGBB. */
export function perceptualColorDistance(hexA: string, hexB: string): number {
  const a = parseHexRgb(hexA);
  const b = parseHexRgb(hexB);
  if (!a || !b) return 999;
  const rMean = (a[0] + b[0]) / 2;
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(
    (2 + rMean / 256) * dr * dr +
      4 * dg * dg +
      (2 + (255 - rMean) / 256) * db * db,
  );
}

function minDistanceToSet(candidate: string, existing: readonly string[]): number {
  let minDist = Infinity;
  for (const color of existing) {
    const d = perceptualColorDistance(candidate, color);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

function fnv1aHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function preferredPaletteIndex(label: string): number {
  const numericMatch = /_(\d+)$/.exec(label);
  if (numericMatch) {
    const num = Number.parseInt(numericMatch[1], 10);
    if (Number.isFinite(num)) {
      // Passo coprimo (7) com 16 espalha índices próximos por toda a paleta.
      return (Math.abs(num) * 7) % OBJECT_PALETTE.length;
    }
  }
  return fnv1aHash(label) % OBJECT_PALETTE.length;
}

function hslToHex(h: number, s: number, l: number): string {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function overflowColor(slot: number, used: Set<string>): string {
  let step = slot;
  for (let tries = 0; tries < 64; tries++) {
    let hue = (step * 137.508 + 25) % 360;
    // Evita faixa do ciano predito (~180-198°) e do fúcsia manual (~288-318°)
    if (hue >= 178 && hue <= 200) hue = (hue + 28) % 360;
    if (hue >= 286 && hue <= 320) hue = (hue + 38) % 360;
    const candidate = hslToHex(hue, 82, 58);
    if (!used.has(candidate)) return candidate;
    step++;
  }
  return '#E2E8F0';
}

/**
 * Gera um mapa de cores determinístico, sem colisões e com separação perceptual garantida
 * entre todos os rótulos ativos na mesma cena/tela.
 */
export function buildMarkerColorMap(labels: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  const used = new Set<string>([MANUAL_ACCENT_COLOR, PREDICTED_CENTER_COLOR]);
  const usedList: string[] = [MANUAL_ACCENT_COLOR, PREDICTED_CENTER_COLOR];
  const uniqueLabels = [...new Set(labels.filter(Boolean))];

  // 1) Reserva primeiro as cores fixas das classes canônicas presentes
  for (const label of uniqueLabels) {
    const fixed = FIXED_COLORS[label];
    if (fixed) {
      map.set(label, fixed);
      const upper = fixed.toUpperCase();
      if (!used.has(upper)) {
        used.add(upper);
        usedList.push(upper);
      }
    }
  }

  // 2) Distribui cores sem colisão e respeitando distância perceptual mínima
  let overflowSlot = 0;
  for (const label of uniqueLabels) {
    if (map.has(label)) continue;
    const startIdx = preferredPaletteIndex(label);
    let chosen: string | null = null;
    let bestFallback: string | null = null;
    let bestFallbackDist = -1;

    for (let offset = 0; offset < OBJECT_PALETTE.length; offset++) {
      const candidate = OBJECT_PALETTE[(startIdx + offset) % OBJECT_PALETTE.length];
      const upper = candidate.toUpperCase();
      if (used.has(upper)) continue;
      const dist = minDistanceToSet(upper, usedList);
      if (dist >= MIN_PERCEPTUAL_COLOR_DISTANCE) {
        chosen = candidate;
        break;
      }
      if (dist > bestFallbackDist) {
        bestFallbackDist = dist;
        bestFallback = candidate;
      }
    }

    if (!chosen) {
      chosen = bestFallback ?? overflowColor(overflowSlot++, used);
    }
    map.set(label, chosen);
    const upper = chosen.toUpperCase();
    used.add(upper);
    usedList.push(upper);
  }

  return map;
}

export function markerColor(label: string, colorMap?: ReadonlyMap<string, string>): string {
  const mapped = colorMap?.get(label);
  if (mapped) return mapped;
  if (FIXED_COLORS[label]) return FIXED_COLORS[label];
  return OBJECT_PALETTE[preferredPaletteIndex(label)];
}
