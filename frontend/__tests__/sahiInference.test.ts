import {
  buildLetterboxTensorFromRgba,
  computeSahiTiles,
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
    // Deve haver sobreposição entre col 0 e col 1
    expect(tiles[0].x + tiles[0].width).toBeGreaterThan(tiles[1].x);
    expect(tiles[0].y + tiles[0].height).toBeGreaterThan(tiles[2].y);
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
    // Linha 0 é área de padding superior
    expect(tensor[0]).toBeCloseTo(padGray, 4);
    // Centro (y=32, x=32) pertence à imagem branca (1.0)
    expect(tensor[32 * 64 + 32]).toBeCloseTo(1.0, 4);
  });

  it('reprojeta detecção de um tile letterboxed para coordenadas normalizadas da imagem inteira', () => {
    const imgW = 1000;
    const imgH = 1000;
    const tile = { index: 3, row: 1, col: 1, x: 500, y: 500, width: 500, height: 500 };
    const meta = { scale: 640 / 500, offsetX: 0, offsetY: 0, resizedW: 640, resizedH: 640 };

    const tileDets: Detection[] = [
      {
        box: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 }, // centro (0.5, 0.5) no tile
        score: 0.9,
        classId: 3,
        label: 'table_joint',
      },
    ];

    const remapped = remapTileDetectionsToFullImage(tileDets, tile, meta, imgW, imgH, 640);
    expect(remapped).toHaveLength(1);
    // Centro no tile (0.5, 0.5) de [500..1000] = (750, 750) na imagem 1000x1000 => (0.75, 0.75)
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
