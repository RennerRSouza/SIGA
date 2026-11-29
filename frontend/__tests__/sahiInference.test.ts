import {
  buildLetterboxTensorFromRgba,
  computeSahiTiles,
  computeSahiTop3x2Tiles,
  remapTileDetectionsToFullImage,
  stitchSahiDetections,
} from '../src/core/ai/sahiInference';
import { Detection } from '../src/domain/entities/Detection';

describe('sahiInference (SAHI slicing + remapping + stitch NMS)', () => {
  it('gera grade 2x2 com sobreposição cobrindo 100% da imagem sem ultrapassar bordas', () => {
    const tiles = computeSahiTiles(1000, 800, {
      gridRows: 2,
      gridCols: 2,
      overlapRatio: 0.2,
      includeFullImage: true,
    });

    expect(tiles).toHaveLength(4);
    expect(tiles[0].x).toBe(0);
    expect(tiles[0].y).toBe(0);
    expect(tiles[3].x + tiles[3].width).toBe(1000);
    expect(tiles[3].y + tiles[3].height).toBe(800);
    expect(tiles[0].x + tiles[0].width).toBeGreaterThan(tiles[1].x);
    expect(tiles[0].y + tiles[0].height).toBeGreaterThan(tiles[2].y);
  });

  it('gera grade híbrida Topo 3x2 com 8 tiles (3x2 topo 0..58% + 1x2 base 45..100%) em paridade com run_eval.py', () => {
    const imgW = 3000;
    const imgH = 4000;
    const tiles = computeSahiTop3x2Tiles(imgW, imgH, 0.2);

    expect(tiles).toHaveLength(8);
    // Primeiros 6 tiles cobrem a região superior 0..58% (2320 px) em 3 linhas x 2 colunas
    expect(tiles[0].y).toBe(0);
    expect(tiles[5].y + tiles[5].height).toBe(Math.round(imgH * 0.58));
    expect(tiles[5].x + tiles[5].width).toBe(imgW);

    // Últimos 2 tiles cobrem a região inferior 45%..100% (1800..4000 px) em 1 linha x 2 colunas
    expect(tiles[6].row).toBe(3);
    expect(tiles[6].col).toBe(0);
    expect(tiles[6].y).toBe(Math.round(imgH * 0.45));
    expect(tiles[7].x + tiles[7].width).toBe(imgW);
    expect(tiles[7].y + tiles[7].height).toBe(imgH);
  });

  it('constrói tensor letterboxed com padding configurável (0 ou 114/255) e tamanho exato', () => {
    const imgW = 100;
    const imgH = 50;
    const rgba = new Uint8Array(imgW * imgH * 4).fill(255);
    const tile = { index: 0, row: 0, col: 0, x: 0, y: 0, width: 100, height: 50 };
    const padGray = 114 / 255;

    const { tensor, meta } = buildLetterboxTensorFromRgba(
      rgba,
      imgW,
      imgH,
      tile,
      64,
      false,
      padGray,
    );

    expect(tensor).toHaveLength(64 * 64 * 3);
    expect(meta.resizedW).toBe(64);
    expect(meta.resizedH).toBe(32);
    expect(meta.offsetX).toBe(0);
    expect(meta.offsetY).toBe(16);
    expect(tensor[0]).toBeCloseTo(padGray, 4);
    expect(tensor[32 * 64 + 32]).toBeCloseTo(1.0, 4);
  });

  it('reprojeta detecção de um tile letterboxed para coordenadas normalizadas da imagem inteira', () => {
    const imgW = 1000;
    const imgH = 1000;
    const tile = { index: 3, row: 1, col: 1, x: 500, y: 500, width: 500, height: 500 };
    const meta = { scale: 640 / 500, offsetX: 0, offsetY: 0, resizedW: 640, resizedH: 640 };

    const tileDets: Detection[] = [
      {
        box: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 },
        score: 0.9,
        classId: 3,
        label: 'table_joint',
      },
    ];

    const remapped = remapTileDetectionsToFullImage(tileDets, tile, meta, imgW, imgH, 640);
    expect(remapped).toHaveLength(1);
    const cx = remapped[0].box.x + remapped[0].box.width / 2;
    const cy = remapped[0].box.y + remapped[0].box.height / 2;
    expect(cx).toBeCloseTo(0.75, 2);
    expect(cy).toBeCloseTo(0.75, 2);
  });

  it('deduplica detecções sobrepostas entre tiles usando stitch NMS global', () => {
    const dets: Detection[] = [
      { box: { x: 0.48, y: 0.48, width: 0.04, height: 0.04 }, score: 0.91, classId: 3, label: 'table_joint' },
      { box: { x: 0.485, y: 0.485, width: 0.04, height: 0.04 }, score: 0.75, classId: 3, label: 'table_joint' },
      { box: { x: 0.10, y: 0.10, width: 0.04, height: 0.04 }, score: 0.88, classId: 3, label: 'table_joint' },
    ];

    const stitched = stitchSahiDetections(dets, 0.45);
    expect(stitched).toHaveLength(2);
    expect(stitched[0].score).toBe(0.91);
  });
});
