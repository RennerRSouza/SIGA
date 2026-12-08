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
 * e prioriza matizes bem separados das cores fixas YOLO (verde, vermelho, laranja).
 */
export const OBJECT_PALETTE = [
  '#FACC15', // Amarelo Ouro
  '#3B82F6', // Azul Royal
  '#8B5CF6', // Violeta
  '#14B8A6', // Turquesa / Teal
  '#FB7185', // Rosa Coral
  '#38BDF8', // Azul Celeste
  '#A3E635', // Lima Claro
  '#F59E0B', // Âmbar
  '#6366F1', // Índigo
  '#10B981', // Verde Esmeralda
  '#EC4899', // Rosa Pink
  '#0284C7', // Azul Oceano
  '#EF4444', // Vermelho Vivo
  '#EAB308', // Mostarda
  '#7C3AED', // Roxo Profundo
  '#2DD4BF', // Menta
] as const;

export function isManualDetection(det: Pick<Detection, 'manual' | 'label'>): boolean {
  return Boolean(det.manual) || det.label === 'manual';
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
      // Passo coprimo (7) com 16 espalha índices próximos (ex.: 61, 62, 63, 66) por toda a paleta.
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
 * Gera um mapa de cores determinístico e sem colisões para todos os rótulos ativos na mesma cena/tela.
 */
export function buildMarkerColorMap(labels: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  const used = new Set<string>([MANUAL_ACCENT_COLOR, PREDICTED_CENTER_COLOR]);
  const uniqueLabels = [...new Set(labels.filter(Boolean))];

  // 1) Reserva primeiro as cores fixas das classes canônicas presentes
  for (const label of uniqueLabels) {
    const fixed = FIXED_COLORS[label];
    if (fixed) {
      map.set(label, fixed);
      used.add(fixed.toUpperCase());
    }
  }

  // 2) Distribui cores sem colisão para as demais classes
  let overflowSlot = 0;
  for (const label of uniqueLabels) {
    if (map.has(label)) continue;
    const startIdx = preferredPaletteIndex(label);
    let chosen: string | null = null;
    for (let offset = 0; offset < OBJECT_PALETTE.length; offset++) {
      const candidate = OBJECT_PALETTE[(startIdx + offset) % OBJECT_PALETTE.length];
      if (!used.has(candidate.toUpperCase())) {
        chosen = candidate;
        break;
      }
    }
    if (!chosen) {
      chosen = overflowColor(overflowSlot++, used);
    }
    map.set(label, chosen);
    used.add(chosen.toUpperCase());
  }

  return map;
}

export function markerColor(label: string, colorMap?: ReadonlyMap<string, string>): string {
  const mapped = colorMap?.get(label);
  if (mapped) return mapped;
  if (FIXED_COLORS[label]) return FIXED_COLORS[label];
  return OBJECT_PALETTE[preferredPaletteIndex(label)];
}
