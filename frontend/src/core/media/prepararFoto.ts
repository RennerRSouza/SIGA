import ImageResizer from '@bam.tech/react-native-image-resizer';
import {toByteArray} from 'base64-js';
import jpeg from 'jpeg-js';
import RNFS from 'react-native-fs';

const LIMITE_BYTES = 5 * 1024 * 1024;
const caminho = (uri: string) => uri.replace(/^file:\/\//, '');

export async function prepararFoto(original: string, marcada?: string): Promise<string | undefined> {
  const uri = marcada || original;
  if (!uri) return undefined; // Lotes históricos podem não ter referência fotográfica.
  const origem = caminho(uri);
  if (!await RNFS.exists(origem)) {
    throw new Error('Foto ausente no aparelho. Restaure o arquivo antes de reenviar o mesmo lote.');
  }
  let temporario: string | undefined;
  try {
    const tamanho = Number((await RNFS.stat(origem)).size);
    if (!tamanho) throw new Error('Foto vazia');
    let arquivo = origem;
    if (!marcada || tamanho > LIMITE_BYTES) {
      const reduzida = await ImageResizer.createResizedImage(uri, 1024, 1024, 'JPEG', 85, 0,
        undefined, false, {mode: 'contain', onlyScaleDown: true});
      arquivo = caminho(reduzida.path || reduzida.uri);
      if (arquivo !== origem && arquivo !== caminho(original)) temporario = arquivo;
    }
    const base64 = await RNFS.readFile(arquivo, 'base64');
    if (!base64 || base64.length > Math.ceil(LIMITE_BYTES / 3) * 4) throw new Error('Tamanho inválido');
    const bytes = toByteArray(base64);
    if (bytes.length > LIMITE_BYTES || bytes[0] !== 255 || bytes[1] !== 216 ||
        bytes[bytes.length - 2] !== 255 || bytes[bytes.length - 1] !== 217) throw new Error('JPEG inválido');
    jpeg.decode(bytes, {useTArray: true, tolerantDecoding: false, maxResolutionInMP: 20, maxMemoryUsageInMB: 160});
    return base64;
  } catch {
    throw new Error('Não foi possível preparar um JPEG válido de até 5 MB. Verifique ou restaure a foto e reenvie o lote pelo Histórico.');
  } finally {
    if (temporario) await RNFS.unlink(temporario).catch(() => undefined);
  }
}
