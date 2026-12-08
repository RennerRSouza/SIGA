import {ModelKey} from './devLabConfig';

/**
 * Mantém require() dentro de função lazy (nunca no escopo de módulo) para
 * compatibilidade com Jest (App.test.tsx). Usado em iOS e fallback não-Android.
 */
export function getBundledModelAsset(modelKey: ModelKey): number | null {
  if (modelKey === 'yolo26n') {
    return require('../../../assets/models/yolo26n.tflite');
  }
  return require('../../../assets/models/yolo.tflite');
}
