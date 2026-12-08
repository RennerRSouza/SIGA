import ImageResizer from '@bam.tech/react-native-image-resizer';
import { toByteArray } from 'base64-js';
import jpeg from 'jpeg-js';
import RNFS from 'react-native-fs';
import { nowMs, roundMs } from './perfTelemetry';
import type {LetterboxMeta} from './sahiInference';

export interface DecodedRgbaImage {
  data: Uint8Array;
  width: number;
  height: number;
  decodeMs?: number;
}

export async function decodeImageRgbaForSahi(
  uri: string,
  maxDimension = 1280,
): Promise<DecodedRgbaImage> {
  const t0 = nowMs();
  const resized = await ImageResizer.createResizedImage(
    uri,
    maxDimension,
    maxDimension,
    'JPEG',
    100,
    0,
    undefined,
    false,
    { mode: 'contain', onlyScaleDown: true },
  );

  const path = resized.path || resized.uri?.replace(/^file:\/\//, '');
  if (!path) {
    throw new Error('O redimensionador não retornou o caminho da imagem.');
  }
  try {
    const b64 = await RNFS.readFile(path, 'base64');
    const decoded = jpeg.decode(toByteArray(b64), { useTArray: true, formatAsRGBA: true });
    return {
      data: decoded.data,
      width: decoded.width,
      height: decoded.height,
      decodeMs: roundMs(nowMs() - t0),
    };
  } finally {
    RNFS.unlink(path).catch(() => undefined);
  }
}

export async function preprocessImage(
  uri: string,
  size: number,
  isNHWC: boolean,
  padValue = 0,
): Promise<{
  tensor: Float32Array;
  meta: LetterboxMeta;
  decodeMs: number;
  tensorPrepMs: number;
}> {
  const tDecode0 = nowMs();
  const resized = await ImageResizer.createResizedImage(
    uri, size, size, 'JPEG', 100, 0, undefined, false, 
    { mode: 'contain', onlyScaleDown: false }
  );

  try {
    const b64 = await RNFS.readFile(resized.path, 'base64');
    
    // Pegamos a largura e altura REAIS da imagem após o 'contain'
    const { data, width, height } = jpeg.decode(toByteArray(b64), { useTArray: true, formatAsRGBA: true });
    const decodeMs = roundMs(nowMs() - tDecode0);

    const tTensor0 = nowMs();
    const floatArray = new Float32Array(size * size * 3);
    if (padValue !== 0) {
      floatArray.fill(padValue);
    }
    
    // Calculamos a margem para centralizar a imagem menor dentro do quadrado 640x640
    const offsetX = Math.floor((size - width) / 2);
    const offsetY = Math.floor((size - height) / 2);
    
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Posição do pixel na imagem menor
        const srcPixelIdx = (y * width + x) * 4;
        
        const r = data[srcPixelIdx] / 255.0;
        const g = data[srcPixelIdx + 1] / 255.0;
        const b = data[srcPixelIdx + 2] / 255.0;
        
        // Posição final dentro do nosso tensor 640x640 (Letterbox)
        const destX = x + offsetX;
        const destY = y + offsetY;
        const destPixelIdx = destY * size + destX;
        
        if (isNHWC) {
          floatArray[destPixelIdx * 3 + 0] = r;
          floatArray[destPixelIdx * 3 + 1] = g;
          floatArray[destPixelIdx * 3 + 2] = b;
        } else {
          floatArray[destPixelIdx] = r;
          floatArray[destPixelIdx + size * size] = g;
          floatArray[destPixelIdx + size * size * 2] = b;
        }
      }
    }
    const tensorPrepMs = roundMs(nowMs() - tTensor0);
    
    return {
      tensor: floatArray,
      meta: {scale: 1, offsetX, offsetY, resizedW: width, resizedH: height},
      decodeMs,
      tensorPrepMs,
    };
  } finally {
    RNFS.unlink(resized.path).catch(() => undefined);
  }
}
