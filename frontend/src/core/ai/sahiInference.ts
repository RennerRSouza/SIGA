import { BoundingBox, Detection } from '../../domain/entities/Detection';
import { nms } from './yoloPostprocess';

export interface SahiGridConfig {
  gridRows: number;
  gridCols: number;
  overlapRatio: number;
  includeFullImage?: boolean;
}

export interface SahiTile {
  index: number;
  row: number;
  col: number;
  /** Coordenadas em pixels na imagem fonte. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LetterboxMeta {
  scale: number;
  offsetX: number;
  offsetY: number;
  resizedW: number;
  resizedH: number;
}

/**
 * Divide uma imagem (imgWidth x imgHeight) em uma grade de tiles com sobreposição (SAHI).
 * Espelha o bloco Image Slicer do Roboflow Workflows para detecção de objetos pequenos.
 */
export function computeSahiTiles(
  imgWidth: number,
  imgHeight: number,
  config: SahiGridConfig,
): SahiTile[] {
  if (imgWidth <= 0 || imgHeight <= 0) {
    return [];
  }

  const rows = Math.max(1, config.gridRows);
  const cols = Math.max(1, config.gridCols);
  const overlap = Math.min(0.45, Math.max(0, config.overlapRatio));

  // Largura/altura do tile calculada de modo que (cols - (cols - 1)*overlap) cubra 100% da dimensão
  const denomX = cols - (cols - 1) * overlap;
  const denomY = rows - (rows - 1) * overlap;
  const tileW = Math.min(imgWidth, Math.max(1, Math.ceil(imgWidth / denomX)));
  const tileH = Math.min(imgHeight, Math.max(1, Math.ceil(imgHeight / denomY)));

  const stepX = cols > 1 ? Math.max(1, (imgWidth - tileW) / (cols - 1)) : 0;
  const stepY = rows > 1 ? Math.max(1, (imgHeight - tileH) / (rows - 1)) : 0;

  const tiles: SahiTile[] = [];
  let index = 0;

  for (let r = 0; r < rows; r++) {
    const rawY = r === rows - 1 && rows > 1 ? imgHeight - tileH : Math.round(r * stepY);
    const y = Math.max(0, Math.min(imgHeight - tileH, rawY));

    for (let c = 0; c < cols; c++) {
      const rawX = c === cols - 1 && cols > 1 ? imgWidth - tileW : Math.round(c * stepX);
      const x = Math.max(0, Math.min(imgWidth - tileW, rawX));

      tiles.push({
        index,
        row: r,
        col: c,
        x,
        y,
        width: tileW,
        height: tileH,
      });
      index++;
    }
  }

  return tiles;
}

/**
 * Grade SAHI híbrida Topo 3×2 (espelha compute_sahi_top3x2_tiles de run_eval.py):
 * - Região superior (y: 0..58%) fatiada em 3 linhas × 2 colunas (6 tiles) para maior resolução no fundo distante;
 * - Região inferior (y: 45%..100%) fatiada em 1 linha × 2 colunas (2 tiles) preservando continuidade vertical na base.
 */
export function computeSahiTop3x2Tiles(
  imgWidth: number,
  imgHeight: number,
  overlapRatio = 0.2,
): SahiTile[] {
  if (imgWidth <= 0 || imgHeight <= 0) {
    return [];
  }

  const topH = Math.max(1, Math.round(imgHeight * 0.58));
  const topTiles = computeSahiTiles(imgWidth, topH, {
    gridRows: 3,
    gridCols: 2,
    overlapRatio,
  });

  const botY = Math.min(imgHeight - 1, Math.max(0, Math.round(imgHeight * 0.45)));
  const botH = Math.max(1, imgHeight - botY);
  const botTiles = computeSahiTiles(imgWidth, botH, {
    gridRows: 1,
    gridCols: 2,
    overlapRatio,
  });

  const combined: SahiTile[] = topTiles.map((t, idx) => ({
    ...t,
    index: idx,
  }));

  for (const t of botTiles) {
    combined.push({
      index: combined.length,
      row: 3 + t.row,
      col: t.col,
      x: t.x,
      y: botY + t.y,
      width: t.width,
      height: t.height,
    });
  }

  return combined;
}

/**
 * Recorta um tile de um buffer RGBA em memória, aplica letterbox para inputSize x inputSize
 * e produz Float32Array normalizado [0..1] (NHWC ou NCHW), sem gravar arquivos temporários.
 */
export function buildLetterboxTensorFromRgba(
  rgba: Uint8Array,
  imgW: number,
  imgH: number,
  tile: SahiTile,
  inputSize: number,
  isNHWC: boolean,
  padValue = 0,
): { tensor: Float32Array; meta: LetterboxMeta } {
  const scale = Math.min(inputSize / tile.width, inputSize / tile.height);
  const resizedW = Math.max(1, Math.round(tile.width * scale));
  const resizedH = Math.max(1, Math.round(tile.height * scale));
  const offsetX = Math.floor((inputSize - resizedW) / 2);
  const offsetY = Math.floor((inputSize - resizedH) / 2);

  const tensor = new Float32Array(inputSize * inputSize * 3);
  if (padValue !== 0) {
    tensor.fill(padValue);
  }

  const planeSize = inputSize * inputSize;

  for (let dy = 0; dy < resizedH; dy++) {
    const srcY = Math.min(
      imgH - 1,
      Math.max(0, tile.y + Math.floor(((dy + 0.5) * tile.height) / resizedH)),
    );
    const destY = dy + offsetY;

    for (let dx = 0; dx < resizedW; dx++) {
      const srcX = Math.min(
        imgW - 1,
        Math.max(0, tile.x + Math.floor(((dx + 0.5) * tile.width) / resizedW)),
      );
      const destX = dx + offsetX;

      const srcIdx = (srcY * imgW + srcX) * 4;
      const r = rgba[srcIdx] / 255.0;
      const g = rgba[srcIdx + 1] / 255.0;
      const b = rgba[srcIdx + 2] / 255.0;

      const destPixelIdx = destY * inputSize + destX;
      if (isNHWC) {
        const base = destPixelIdx * 3;
        tensor[base] = r;
        tensor[base + 1] = g;
        tensor[base + 2] = b;
      } else {
        tensor[destPixelIdx] = r;
        tensor[destPixelIdx + planeSize] = g;
        tensor[destPixelIdx + planeSize * 2] = b;
      }
    }
  }

  return {
    tensor,
    meta: { scale, offsetX, offsetY, resizedW, resizedH },
  };
}

function clampBox01(b: BoundingBox): BoundingBox {
  const x1 = Math.max(0, Math.min(1, b.x));
  const y1 = Math.max(0, Math.min(1, b.y));
  const x2 = Math.max(0, Math.min(1, b.x + b.width));
  const y2 = Math.max(0, Math.min(1, b.y + b.height));
  return {
    x: x1,
    y: y1,
    width: Math.max(0, x2 - x1),
    height: Math.max(0, y2 - y1),
  };
}

/**
 * Converte detecções normalizadas [0..1] no espaço do tensor 640x640 do tile
 * de volta para coordenadas normalizadas [0..1] da imagem inteira, desfazendo o letterbox.
 */
export function remapTileDetectionsToFullImage(
  tileDets: Detection[],
  tile: SahiTile,
  meta: LetterboxMeta,
  imgW: number,
  imgH: number,
  inputSize: number,
): Detection[] {
  const mapped: Detection[] = [];

  for (const det of tileDets) {
    const tx1 = det.box.x * inputSize;
    const ty1 = det.box.y * inputSize;
    const tx2 = (det.box.x + det.box.width) * inputSize;
    const ty2 = (det.box.y + det.box.height) * inputSize;

    const rx1 = Math.max(0, Math.min(tile.width, (tx1 - meta.offsetX) / meta.scale));
    const ry1 = Math.max(0, Math.min(tile.height, (ty1 - meta.offsetY) / meta.scale));
    const rx2 = Math.max(0, Math.min(tile.width, (tx2 - meta.offsetX) / meta.scale));
    const ry2 = Math.max(0, Math.min(tile.height, (ty2 - meta.offsetY) / meta.scale));

    if (rx2 - rx1 <= 1 || ry2 - ry1 <= 1) {
      continue;
    }

    const box = clampBox01({
      x: (tile.x + rx1) / imgW,
      y: (tile.y + ry1) / imgH,
      width: (rx2 - rx1) / imgW,
      height: (ry2 - ry1) / imgH,
    });

    if (box.width > 0 && box.height > 0) {
      mapped.push({
        ...det,
        box,
      });
    }
  }

  return mapped;
}

/**
 * Junta as detecções de todos os tiles SAHI (+ passada full-image opcional) aplicando NMS global por classe.
 */
export function stitchSahiDetections(
  allDets: Detection[],
  iouThreshold: number,
): Detection[] {
  if (allDets.length === 0) {
    return [];
  }
  return nms(allDets, iouThreshold);
}
