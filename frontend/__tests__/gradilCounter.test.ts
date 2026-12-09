import {
  countGradilAlongGuideLine,
  countGradilAutomatic,
  detectAdaptivePeaks1D,
} from '../src/core/ai/gradilCounter';
import type {ImageRgbaBuffer} from '../src/core/ai/screwScanner';

function makeSyntheticBarsImage(
  width: number,
  height: number,
  barPositions: number[],
  barHalfWidth = 3,
  orientation: 'vertical' | 'horizontal' = 'vertical',
): ImageRgbaBuffer {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const coord = orientation === 'vertical' ? x : y;
      const inBar = barPositions.some(p => Math.abs(coord - p) <= barHalfWidth);
      const v = inBar ? 235 : 30;
      const off = (y * width + x) * 4;
      data[off] = v;
      data[off + 1] = v;
      data[off + 2] = v;
      data[off + 3] = 255;
    }
  }
  return {data, width, height};
}

describe('gradilCounter (100% CV sem YOLO)', () => {
  it('detectAdaptivePeaks1D centraliza picos brilhantes entre vales escuros', () => {
    const n = 200;
    const sig = new Float32Array(n).fill(25);
    const centers = [20, 45, 70, 95, 120, 145, 170];
    for (const c of centers) {
      for (let d = -4; d <= 4; d++) {
        sig[c + d] = 230 - Math.abs(d) * 20;
      }
    }
    const peaks = detectAdaptivePeaks1D(sig, {minDist: 10, minProm: 20});
    expect(peaks).toHaveLength(centers.length);
    peaks.forEach((p, idx) => {
      expect(Math.abs(p.pos - centers[idx])).toBeLessThanOrEqual(1);
    });
  });

  it('countGradilAlongGuideLine conta exatamente barras ao longo de um risco horizontal', () => {
    const positions = [30, 52, 74, 96, 118, 140, 162, 184, 206, 228];
    const rgba = makeSyntheticBarsImage(260, 140, positions, 3, 'vertical');

    const res = countGradilAlongGuideLine(rgba, {x: 0.05, y: 0.5}, {x: 0.95, y: 0.5});
    expect(res.modeUsed).toBe('GUIDE_LINE');
    expect(res.detections).toHaveLength(positions.length);
    expect(res.detections.every(d => d.label === 'Gradil' && d.classId === 2)).toBe(true);
    expect(res.detections.every(d => d.guideFrom && d.guideFrom.length === 1)).toBe(true);
  });

  it('countGradilAlongGuideLine conta barras empilhadas ao longo de um risco vertical', () => {
    const positions = [24, 48, 72, 96, 120, 144, 168, 192];
    const rgba = makeSyntheticBarsImage(160, 220, positions, 3, 'horizontal');

    const res = countGradilAlongGuideLine(rgba, {x: 0.5, y: 0.05}, {x: 0.5, y: 0.95});
    expect(res.modeUsed).toBe('GUIDE_LINE');
    expect(res.detections).toHaveLength(positions.length);
  });

  it('countGradilAlongGuideLine adapta-se a barras comprimidas em perspectiva', () => {
    // Espaçamento crescendo de ~10px (esquerda) para ~26px (direita)
    const positions = [20, 31, 43, 57, 73, 91, 112, 136, 162, 190, 220];
    const rgba = makeSyntheticBarsImage(260, 140, positions, 2, 'vertical');

    const res = countGradilAlongGuideLine(rgba, {x: 0.04, y: 0.5}, {x: 0.92, y: 0.5});
    expect(res.modeUsed).toBe('GUIDE_LINE');
    expect(res.detections.length).toBeGreaterThanOrEqual(positions.length - 1);
    expect(res.detections.length).toBeLessThanOrEqual(positions.length + 1);
  });

  it('countGradilAutomatic conta pilha direta vertical sem YOLO', () => {
    const positions = [40, 62, 84, 106, 128, 150, 172, 194, 216, 238];
    const rgba = makeSyntheticBarsImage(280, 180, positions, 3, 'vertical');

    const res = countGradilAutomatic(rgba);
    expect(res.detections.length).toBeGreaterThanOrEqual(positions.length - 1);
    expect(res.detections.length).toBeLessThanOrEqual(positions.length + 1);
    expect(res.detections.every(d => d.label === 'Gradil')).toBe(true);
  });

  it('ContarObjetos NÃO chama o detector YOLO quando apenas Gradil é selecionado no modo Risco / Linha-Guia', async () => {
    const {ContarObjetos} = require('../src/domain/usecases/ContarObjetos');
    const detectSpy = jest.fn().mockResolvedValue([]);
    const uc = new ContarObjetos({detect: detectSpy});
    const res = await uc.execute(
      'file://gradil.jpg',
      null,
      {gradilMode: 'guide_line'},
      [{codigo: 'gradil', nome: 'Gradil', rotulo: 'Gradil', modelo: 'yolo', indice: 2}],
    );
    expect(detectSpy).not.toHaveBeenCalled();
    expect(res.gradilModeUsed).toBe('GUIDE_LINE');
    expect(res.porClasse).toEqual({Gradil: 0});
  });
});
