import {
  computeBadgeOverlapStats,
  computeMarkerLayout,
} from '../src/core/ai/markerLayout';
import { calcularEscalaProfundidade3D } from '../src/core/ai/markerScale';
import { Detection } from '../src/domain/entities/Detection';

const makePairedTable = (
  cx: number,
  cy: number,
  anchorX: number,
  anchorY: number,
  label = 'table_joint',
): Detection => ({
  box: { x: cx - 0.02, y: cy - 0.01, width: 0.04, height: 0.02 },
  score: 0.85,
  classId: label === 'table_joint' ? 3 : 0,
  label,
  guideFrom: [{ x: anchorX, y: anchorY }],
  predictedCenter: false,
});

describe('markerLayout (v3 simples: apenas pares ilegíveis para o lado da linha guia)', () => {
  it('mantém legíveis e ímpares fixos na reta central e move apenas pares de trechos ilegíveis para o lado da linha guia', () => {
    const pitch = 75;
    // Itens 1..5 bem espaçados (dy >= 40px); 6..9 legíveis se encostando na borda (~11.5px >= 0.68*15=10.2px);
    // Itens 10..21 ilegíveis no fundo (dy ~5..7px < 0.68*15=10.2px), com linha guia à direita (0.5 + offset).
    const ys = [
      0.86, 0.80, 0.74, 0.68, 0.62,
      0.48, 0.467, 0.454, 0.441,
      0.34, 0.333, 0.326, 0.319, 0.312, 0.305, 0.298, 0.291, 0.284, 0.277, 0.270, 0.263,
    ];
    const dets: Detection[] = ys.map(y => {
      const s = calcularEscalaProfundidade3D(y, pitch);
      return makePairedTable(0.5, y, 0.5 + 0.095 * s, y);
    });

    const straight = computeMarkerLayout(dets, {
      canvasWidth: 720,
      canvasHeight: 960,
      cameraPitch: pitch,
      mode: 'straight',
    });
    const layout = computeMarkerLayout(dets, {
      canvasWidth: 720,
      canvasHeight: 960,
      cameraPitch: pitch,
      mode: 'zigzag',
    });

    const straightStats = computeBadgeOverlapStats(straight, 720, 960);
    const v3Stats = computeBadgeOverlapStats(layout, 720, 960);

    expect(straightStats.unreadablePairs).toBeGreaterThanOrEqual(8);
    expect(v3Stats.unreadablePairs).toBe(0);

    // Itens espaçados (1..5) e apenas encostando legivelmente na borda (6..9) ficam no centro (lane=0)
    for (let i = 0; i < 8; i++) {
      expect(layout[i].lane).toBe(0);
      expect(layout[i].badgeX).toBeCloseTo(layout[i].objectX, 3);
      expect(layout[i].badgeY).toBeCloseTo(layout[i].objectY, 3);
    }

    // No trecho ilegível: TODOS os ímpares permanecem no centro; pares movem para direita (+1) em direção à linha guia
    for (const item of layout.slice(9)) {
      if (item.labelNumber % 2 === 1) {
        expect(item.lane).toBe(0);
        expect(item.badgeX).toBeCloseTo(item.objectX, 3);
      } else {
        expect(item.lane).toBe(1);
        expect(item.badgeX).toBeGreaterThan(item.objectX);
        expect((item.badgeX - item.objectX) * 720).toBeLessThanOrEqual(item.pillWidthPx * 1.06);
      }
      expect(item.badgeY).toBeCloseTo(item.objectY, 4);
    }
  });

  it('em pilhas inclinadas a ~45° mantém diagonal legível e ímpares fixos, e move apenas pares comprimidos horizontalmente sem inversão', () => {
    const pitch = 75;
    const uL = { x: -Math.SQRT1_2, y: -Math.SQRT1_2 };
    const uT = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
    const dets: Detection[] = [];
    // Primeiros 5 em diagonal legível (passo 0.011); últimos 9 comprimidos no fundo (y~0.45..0.39, passo 0.0065)
    for (let i = 0; i < 5; i++) {
      const cx = 0.50 - i * 0.011;
      const cy = 0.50 - i * 0.011;
      dets.push(makePairedTable(cx, cy, cx + 0.09, cy));
    }
    const baseTail = 0.50 - 4 * 0.011;
    for (let i = 1; i <= 9; i++) {
      const cx = baseTail - i * 0.0065;
      const cy = baseTail - i * 0.0065;
      dets.push(makePairedTable(cx, cy, cx + 0.09, cy));
    }

    const layout = computeMarkerLayout(dets, {
      canvasWidth: 768,
      canvasHeight: 1024,
      cameraPitch: pitch,
      frame: { uL, uT },
      mode: 'zigzag',
    });

    const stats = computeBadgeOverlapStats(layout, 768, 1024);
    expect(stats.unreadablePairs).toBe(0);

    // Trecho diagonal legível (itens 1..4) permanece intocado no centro
    for (let i = 0; i < 4; i++) {
      expect(layout[i].lane).toBe(0);
    }

    for (let i = 0; i < layout.length; i++) {
      const item = layout[i];
      expect(item.badgeY).toBeCloseTo(item.objectY, 4);
      if (i >= 5 && item.labelNumber % 2 === 0) {
        expect(item.lane).toBe(1);
        expect(item.badgeX).toBeGreaterThan(item.objectX);
      } else {
        expect(item.lane).toBe(0);
        expect(item.badgeX).toBeCloseTo(item.objectX, 3);
      }
      if (i > 0) {
        expect(item.badgeY).toBeLessThanOrEqual(layout[i - 1].badgeY);
      }
    }
  });

  it('em pilhas horizontais move apenas pares na vertical para o lado da linha guia', () => {
    const pitch = 75;
    const frame = { uL: { x: 1, y: 0 }, uT: { x: 0, y: 1 } };
    const dets: Detection[] = [];
    for (let i = 0; i < 10; i++) {
      const x = 0.25 + i * 0.011;
      dets.push(makePairedTable(x, 0.55, x, 0.35));
    }

    const layout = computeMarkerLayout(dets, {
      canvasWidth: 960,
      canvasHeight: 720,
      cameraPitch: pitch,
      frame,
      mode: 'zigzag',
    });

    const stats = computeBadgeOverlapStats(layout, 960, 720);
    expect(stats.unreadablePairs).toBe(0);
    for (const item of layout) {
      expect(item.badgeX).toBeCloseTo(item.objectX, 4);
      if (item.labelNumber % 2 === 1) {
        expect(item.lane).toBe(0);
        expect(item.badgeY).toBeCloseTo(item.objectY, 4);
      } else {
        expect(item.lane).toBe(-1);
        expect(item.badgeY).toBeLessThan(item.objectY);
      }
    }
  });

  it('em objetos diretos largos (Black-Fold-Table) ilegíveis move suavemente apenas pares sem perda de legibilidade', () => {
    const pitch = 75;
    const dets: Detection[] = [];
    for (let i = 0; i < 12; i++) {
      const y = 0.36 - i * 0.008;
      dets.push({
        box: { x: 0.68, y: y - 0.007, width: 0.16, height: 0.014 },
        score: 0.9,
        classId: 0,
        label: 'Black-Fold-Table',
        guideFrom: [{ x: 0.70, y: y - 0.004 }],
        predictedCenter: false,
      });
    }

    const layout = computeMarkerLayout(dets, {
      canvasWidth: 768,
      canvasHeight: 1024,
      cameraPitch: pitch,
      mode: 'zigzag',
    });

    const stats = computeBadgeOverlapStats(layout, 768, 1024);
    expect(stats.unreadablePairs).toBe(0);
    for (const item of layout) {
      if (item.labelNumber % 2 === 1) {
        expect(item.lane).toBe(0);
      } else {
        expect(item.lane).toBe(-1);
      }
    }
  });

  it('mantém todos os badges centralizados quando espaçamento é legível (estilo Caso 1)', () => {
    const pitch = 75;
    const ys = [0.88, 0.70, 0.52, 0.34, 0.16];
    const dets = ys.map(y => makePairedTable(0.5, y, 0.25, y));

    const layout = computeMarkerLayout(dets, {
      canvasWidth: 720,
      canvasHeight: 960,
      cameraPitch: pitch,
      mode: 'zigzag',
    });

    const stats = computeBadgeOverlapStats(layout, 720, 960);
    expect(stats.shiftedBadges).toBe(0);
    for (const item of layout) {
      expect(item.lane).toBe(0);
      expect(item.badgeX).toBeCloseTo(item.objectX, 3);
      expect(item.badgeY).toBeCloseTo(item.objectY, 3);
    }
  });

  it('mantém marcador manual fixo exatamente onde o usuário tocou', () => {
    const manual: Detection = {
      box: { x: 0.49, y: 0.49, width: 0.02, height: 0.02 },
      score: 1,
      classId: -1,
      label: 'manual',
      guideFrom: [{ x: 0.475, y: 0.485 }],
    };

    const layout = computeMarkerLayout([manual], {
      canvasWidth: 720,
      canvasHeight: 960,
      cameraPitch: 75,
      mode: 'zigzag',
    });

    expect(layout).toHaveLength(1);
    expect(layout[0].lane).toBe(0);
    expect(layout[0].badgeX).toBeCloseTo(0.5, 4);
    expect(layout[0].badgeY).toBeCloseTo(0.5, 4);
  });
});
