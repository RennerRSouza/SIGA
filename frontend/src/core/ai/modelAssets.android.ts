import {ModelKey} from './devLabConfig';

/**
 * No Android (Debug e Release), os modelos são empacotados uma única vez em `assets/`
 * via `android/app/build.gradle` (`sourceSets.main.assets.srcDirs += ['../../assets/models']`)
 * e carregados por `RNFS.copyFileAssets`. Retornar null impede o Metro de incluir
 * uma segunda cópia (~48 MB) em `res/raw/`.
 */
export function getBundledModelAsset(_modelKey: ModelKey): number | null {
  return null;
}
