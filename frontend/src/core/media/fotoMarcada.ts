import {fromByteArray} from 'base64-js';
import jpeg from 'jpeg-js';
import {decodeImageRgbaForSahi, type DecodedRgbaImage} from '../ai/imagePreprocess';
import {boxOnImage} from '../utils/imageCoordinates';
import type {EvidenciaContagem} from '../../domain/entities/Contagem';

type Marcacoes = NonNullable<EvidenciaContagem['marcacoes']>;

export function marcarFoto(image: DecodedRgbaImage, marcacoes: Marcacoes): void {
  const {data, width, height} = image;
  const stroke = Math.max(1, Math.round(Math.max(width, height) / 384));
  for (const marcacao of marcacoes) {
    const inferida = marcacao.maskBox === null;
    const rect = boxOnImage(marcacao.maskBox ?? marcacao.box, image);
    if (!rect) continue;

    const left = Math.floor(rect.x);
    const top = Math.floor(rect.y);
    const right = Math.min(width, Math.ceil(rect.x + rect.width));
    const bottom = Math.min(height, Math.ceil(rect.y + rect.height));
    for (let y = top; y < bottom; y++) {
      const horizontal = y - top < stroke || bottom - y <= stroke;
      for (let x = left; x < right; x++) {
        if (!horizontal && x - left >= stroke && right - x > stroke) {
          x = right - stroke;
        }
        const pixel = (y * width + x) * 4;
        data[pixel] = inferida ? 255 : 0;
        data[pixel + 1] = inferida ? 193 : 201;
        data[pixel + 2] = inferida ? 7 : 255;
      }
    }
  }
}

export async function fotoMarcadaBase64(uri: string, marcacoes: Marcacoes): Promise<string> {
  // Mesmo redimensionador e tratamento EXIF usados na inferência.
  const image = await decodeImageRgbaForSahi(uri, 1024);
  marcarFoto(image, marcacoes);
  return fromByteArray(jpeg.encode(image, 82).data);
}
