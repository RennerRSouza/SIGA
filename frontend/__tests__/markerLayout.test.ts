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

describe('markerLayout (linha reta + (esquerda) || (direita) compacto)', () => {
  it('mantém itens folgados na linha reta central e abre apenas o trecho denso em (esquerda) || (direita) sem inversão de ordem', () => {
    const pitch = 75;
    // Primeiros 5 itens na frente bem espaçados (~0.045 -> 43px > pillH); últimos 17 no fundo densos (~0.008..0.014)
    const ys = [
      0.86, 0.80, 0.74, 0.68, 0.62,
      0.42, 0.405, 0.391, 0.378, 0.366, 0.355, 0.344, 0.334, 0.324, 0.314, 0.304, 0.295, 0.286,
      0.277, 0.268, 0.259, 0.250,
    ];
    const dets: Detection[] = ys.map(y => {
      const s = calcularEscalaProfundidade3D(y, pitch);
      return makePairedTable(0.5, y, 0.5 - 0.095 * s, y);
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
    const zigzagStats = computeBadgeOverlapStats(layout, 720, 960);

    expect(straightStats.overlappingPairs).toBeGreaterThan(8);
    expect(zigzagStats.overlappingPairs).toBe(0);

    // Primeiros itens folgados ficam exatamente na linha reta central (lane=0)
    for (let i = 0; i < 4; i++) {
      expect(layout[i].lane).toBe(0);
      expect(layout[i].badgeX).toBeCloseTo(layout[i].objectX, 3);
    }

    // Trecho denso alterna apenas em 2 faixas coladas (-1 e +1), sem deriva ampla nem inversão vertical
    const denseSlice = layout.slice(6);
    expect(new Set(denseSlice.map(it => it.lane))).toEqual(new Set([-1, 1]));
    for (const item of layout) {
      expect(Math.abs(item.badgeX - item.objectX) * 720).toBeLessThanOrEqual(
        item.pillWidthPx * 1.4,
      );
    }
    for (let i = 1; i < layout.length; i++) {
      expect(layout[i].badgeY).toBeLessThanOrEqual(layout[i - 1].badgeY);
    }
  });

  it('em pilhas inclinadas a ~45° abre em (esquerda) || (direita) horizontal mantendo monotonicidade vertical estrita', () => {
    const pitch = 75;
    const uL = { x: -Math.SQRT1_2, y: -Math.SQRT1_2 };
    const uT = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
    const dets: Detection[] = [];
    for (let i = 0; i < 12; i++) {
      const cx = 0.65 - i * 0.011;
      const cy = 0.65 - i * 0.011;
      dets.push(makePairedTable(cx, cy, cx - 0.08 * uT.x, cy - 0.08 * uT.y));
    }

    const layout = computeMarkerLayout(dets, {
      canvasWidth: 768,
      canvasHeight: 1024,
      cameraPitch: pitch,
      frame: { uL, uT },
      mode: 'zigzag',
    });

    const stats = computeBadgeOverlapStats(layout, 768, 1024);
    expect(stats.overlappingPairs).toBe(0);

    const lanes = new Set(layout.map(item => item.lane));
    expect(lanes).toEqual(new Set([-1, 1]));
    for (let i = 0; i < layout.length; i++) {
      const item = layout[i];
      expect(Math.sign(item.badgeX - item.objectX)).toBe(Math.sign(item.lane));
      if (i > 0) {
        expect(item.badgeY).toBeLessThanOrEqual(layout[i - 1].badgeY);
      }
    }
  });

  it('em pilhas horizontais alterna verticalmente ao longo de uT=(0,1)', () => {
    const pitch = 75;
    const frame = { uL: { x: 1, y: 0 }, uT: { x: 0, y: 1 } };
    const dets: Detection[] = [];
    for (let i = 0; i < 10; i++) {
      const x = 0.25 + i * 0.016;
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
    expect(stats.overlappingPairs).toBe(0);
    const yDiffs = layout.filter(it => Math.abs(it.badgeY - it.objectY) > 0.005);
    expect(yDiffs.length).toBeGreaterThanOrEqual(6);
  });

  it('espalha objetos diretos largos (Black-Fold-Table) ao longo da largura sem sobreposição', () => {
    const pitch = 75;
    const dets: Detection[] = [];
    for (let i = 0; i < 12; i++) {
      const y = 0.36 - i * 0.013;
      dets.push({
        box: { x: 0.68, y: y - 0.007, width: 0.16, height: 0.014 },
        score: 0.9,
        classId: 0,
        label: 'Black-Fold-Table',
        guideFrom: [{ x: 0.70, y: y - 0.004 }],
        predictedCenter: false,
      });
    }

    const zigzag = computeMarkerLayout(dets, {
      canvasWidth: 768,
      canvasHeight: 1024,
      cameraPitch: pitch,
      mode: 'zigzag',
    });

    const stats = computeBadgeOverlapStats(zigzag, 768, 1024);
    expect(stats.overlappingPairs).toBe(0);
  });

  it('mantém badges centralizados quando o espaçamento é folgado (estilo Caso 1)', () => {
    const pitch = 75;
    const ys = [0.88, 0.70, 0.52, 0.34, 0.16];
    const dets = ys.map(y => makePairedTable(0.5, y, 0.25, y));

    const layout = computeMarkerLayout(dets, {
      canvasWidth: 720,
      canvasHeight: 960,
      cameraPitch: pitch,
      mode: 'zigzag',
    });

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
