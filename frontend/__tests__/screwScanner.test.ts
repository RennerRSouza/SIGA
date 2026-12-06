import {
  ImageRgbaBuffer,
  calibrateScrewSignature,
  scanForScrewInRoi,
} from '../src/core/ai/screwScanner';
import { Detection } from '../src/domain/entities/Detection';

function makeRgbaCanvas(width: number, height: number, r: number, g: number, b: number): ImageRgbaBuffer {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = 255;
  }
  return { data, width, height };
}

function paintDisc(
  img: ImageRgbaBuffer,
  cxNorm: number,
  cyNorm: number,
  radiusPx: number,
  r: number,
  g: number,
  b: number,
): void {
  const cx = Math.round(cxNorm * img.width);
  const cy = Math.round(cyNorm * img.height);
  for (let y = Math.max(0, cy - radiusPx); y <= Math.min(img.height - 1, cy + radiusPx); y++) {
    for (let x = Math.max(0, cx - radiusPx); x <= Math.min(img.width - 1, cx + radiusPx); x++) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= radiusPx * radiusPx) {
        const idx = (y * img.width + x) * 4;
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
      }
    }
  }
}

describe('screwScanner (parafuso cinza brilhante da table_joint)', () => {
  it('calibra e detecta parafuso cinza-prata sobre madeira escura fazendo snap no centro exato', () => {
    // Madeira marrom escura (R=85, G=55, B=35)
    const img = makeRgbaCanvas(200, 200, 85, 55, 35);
    // Juntas reais usadas para calibração em (0.25, 0.25) e (0.25, 0.75)
    paintDisc(img, 0.25, 0.25, 3, 215, 218, 220);
    paintDisc(img, 0.25, 0.75, 3, 210, 212, 215);
    // Parafuso faltante deslocado levemente do centro previsto (0.52, 0.51)
    paintDisc(img, 0.52, 0.51, 3, 220, 222, 225);

    const joints: Detection[] = [
      { box: { x: 0.22, y: 0.22, width: 0.06, height: 0.06 }, score: 0.9, classId: 3, label: 'table_joint' },
      { box: { x: 0.22, y: 0.72, width: 0.06, height: 0.06 }, score: 0.88, classId: 3, label: 'table_joint' },
    ];
    const sig = calibrateScrewSignature(img, joints);
    const res = scanForScrewInRoi(img, 0.50, 0.50, 0.04, 0.04, sig);

    expect(res.found).toBe(true);
    expect(res.snapX).toBeCloseTo(0.52, 2);
    expect(res.snapY).toBeCloseTo(0.51, 2);
    expect(res.pixelCount).toBeGreaterThanOrEqual(3);
  });

  it('rejeita ROI de madeira/preto uniforme sem parafuso', () => {
    const img = makeRgbaCanvas(200, 200, 60, 40, 28);
    paintDisc(img, 0.25, 0.25, 3, 220, 220, 220);
    const sig = calibrateScrewSignature(img, [
      { box: { x: 0.22, y: 0.22, width: 0.06, height: 0.06 }, score: 0.9, classId: 3, label: 'table_joint' },
    ]);

    const res = scanForScrewInRoi(img, 0.70, 0.70, 0.04, 0.04, sig);
    expect(res.found).toBe(false);
  });

  it('rejeita fundo branco uniforme sem contraste local (evita falso positivo em parede clara)', () => {
    const img = makeRgbaCanvas(200, 200, 240, 240, 240);
    const sig = { minV: 145, maxS: 70, minContrast: 18, refPeakV: 210 };

    const res = scanForScrewInRoi(img, 0.50, 0.50, 0.04, 0.04, sig);
    expect(res.found).toBe(false);
    expect(res.contrast).toBe(0);
  });

  it('ignora parafuso vizinho mascarado por excludePoints e rejeita tábua larga sem pico compacto', () => {
    // Tábua escura (70,45,30) com parafuso vizinho brilhante na borda (0.47, 0.50) e centro vazio (0.50, 0.50)
    const img = makeRgbaCanvas(240, 240, 70, 45, 30);
    paintDisc(img, 0.47, 0.50, 3, 225, 228, 230);
    const sig = { minV: 145, maxS: 75, minContrast: 18, refPeakV: 215 };

    // Sem máscara o scanner seria atraído para o parafuso vizinho; com excludePoints rejeita vazio
    const masked = scanForScrewInRoi(img, 0.50, 0.50, 0.05, 0.05, sig, {
      excludePoints: [{ x: 0.47, y: 0.50, radius: 0.025 }],
    });
    expect(masked.found).toBe(false);

    // Superfície extensa uniformemente clara (ex: tábua larga ao sol cobrindo quase toda a ROI) também deve ser rejeitada
    const sunlitBoard = makeRgbaCanvas(240, 240, 70, 45, 30);
    paintDisc(sunlitBoard, 0.50, 0.50, 14, 222, 222, 218);
    const broadRes = scanForScrewInRoi(sunlitBoard, 0.50, 0.50, 0.04, 0.04, sig);
    expect(broadRes.found).toBe(false);
  });
});
