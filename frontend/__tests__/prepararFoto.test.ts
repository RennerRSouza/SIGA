import RNFS from 'react-native-fs';
import ImageResizer from '@bam.tech/react-native-image-resizer';
import {fromByteArray} from 'base64-js';
import jpeg from 'jpeg-js';
import {prepararFoto} from '../src/core/media/prepararFoto';

it('mantém o arquivo original e a foto marcada enquanto reduz apenas a cópia para envio', async () => {
  const foto = fromByteArray(jpeg.encode({width: 1, height: 1, data: new Uint8Array(4)}, 80).data);
  (RNFS.stat as jest.Mock).mockResolvedValueOnce({size: 6 * 1024 * 1024});
  (RNFS.readFile as jest.Mock).mockResolvedValueOnce(foto);
  await expect(prepararFoto('/original.jpg', '/marcada.jpg')).resolves.toBe(foto);
  expect(ImageResizer.createResizedImage).toHaveBeenCalledWith('/marcada.jpg', 1024, 1024, 'JPEG', 85, 0,
    undefined, false, {mode: 'contain', onlyScaleDown: true});
  expect(RNFS.unlink).not.toHaveBeenCalledWith('/original.jpg');
  expect(RNFS.unlink).not.toHaveBeenCalledWith('/marcada.jpg');
});
it('impede upload de uma referência ausente ou de JPEG truncado', async () => {
  (RNFS.exists as jest.Mock).mockResolvedValueOnce(false);
  await expect(prepararFoto('/antiga.jpg')).rejects.toThrow('ausente');
  (RNFS.readFile as jest.Mock).mockResolvedValueOnce('/9j/');
  await expect(prepararFoto('/orig.jpg', '/resultado.jpg')).rejects.toThrow('JPEG válido');
});
