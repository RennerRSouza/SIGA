import {launchCamera, launchImageLibrary} from 'react-native-image-picker';

/** Retorna a URI da imagem escolhida ou null se o usuário cancelou. */
export async function pickImage(): Promise<string | null> {
  const res = await launchImageLibrary({mediaType: 'photo', selectionLimit: 1});
  if (res.errorCode) {
    throw new Error(`Falha ao abrir galeria: ${res.errorMessage ?? res.errorCode}`);
  }
  return res.assets?.[0]?.uri ?? null;
}

/** Abre o app de Câmera nativo do dispositivo e retorna a URI da foto ou null se cancelado. */
export async function captureNativePhoto(): Promise<string | null> {
  const res = await launchCamera({
    mediaType: 'photo',
    cameraType: 'back',
    saveToPhotos: false,
    includeBase64: false,
    quality: 1,
  });
  if (res.didCancel) {
    return null;
  }
  if (res.errorCode) {
    throw new Error(`Falha ao abrir câmera: ${res.errorMessage ?? res.errorCode}`);
  }
  return res.assets?.[0]?.uri ?? null;
}
