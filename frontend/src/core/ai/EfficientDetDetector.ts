import RNFS from 'react-native-fs';
import {loadTensorflowModel, TensorflowModel} from 'react-native-fast-tflite';
import type {Detection} from '../../domain/entities/Detection';
import type {AnalysisObject} from './analysisCatalog';
import {preprocessImage} from './imagePreprocess';
import {remapTileDetectionsToFullImage} from './sahiInference';
import {iou} from './yoloPostprocess';

const SIZE = 448;
const ANCHORS = 37629;
const CLASSES = 90;
const MODEL = {
  version: 'efficientdet-lite2-fp16-v1',
  url: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite2/float16/latest/efficientdet_lite2.tflite',
  bytes: 12138859,
  sha256: '5d4ebec1029bc9907aeadb9e7b4ac9cb1da6a19d01ad375210a9ae18ba173302',
};

async function installModel(): Promise<string> {
  const directory = `${RNFS.DocumentDirectoryPath}/models`;
  const path = `${directory}/${MODEL.version}.tflite`;
  const partial = `${path}.part`;
  const valid = async (file: string) => (await RNFS.exists(file)) &&
    Number((await RNFS.stat(file)).size) === MODEL.bytes &&
    (await RNFS.hash(file, 'sha256')).toLowerCase() === MODEL.sha256;
  if (await valid(path)) return path;
  await RNFS.mkdir(directory);
  try {
    const response = await RNFS.downloadFile({
      fromUrl: MODEL.url, toFile: partial, connectionTimeout: 15000, readTimeout: 60000,
    }).promise;
    if (response.statusCode !== 200 || !(await valid(partial))) {
      throw new Error('O arquivo do modelo não passou na verificação de integridade.');
    }
    if (await RNFS.exists(path)) await RNFS.unlink(path);
    await RNFS.moveFile(partial, path);
    return path;
  } finally {
    if (await RNFS.exists(partial)) await RNFS.unlink(partial);
  }
}

export function decodeEfficientDet(scores: Float32Array, boxes: Float32Array, object: AnalysisObject): Detection[] {
  const classId = object.indice;
  if (scores.length !== ANCHORS * CLASSES || boxes.length !== ANCHORS * 4 ||
      classId === undefined || classId < 0 || classId >= CLASSES) {
    throw new Error('Formato incompatível com o modelo EfficientDet Lite2.');
  }
  const candidates: Detection[] = [];
  let anchor = 0;
  for (const grid of [56, 28, 14, 7, 4]) {
    for (let y = 0; y < grid; y++) {
      for (let x = 0; x < grid; x++) {
        for (let scale = 0; scale < 3; scale++) {
          for (const aspect of [1, 2, 0.5]) {
            const idx = anchor++;
            const score = scores[idx * CLASSES + classId];
            if (!(score >= 0.4)) continue;
            const base = 3 * 2 ** (scale / 3) / grid;
            const aw = base * Math.sqrt(aspect);
            const ah = base / Math.sqrt(aspect);
            const k = idx * 4;
            const height = Math.exp(boxes[k + 2]) * ah;
            const width = Math.exp(boxes[k + 3]) * aw;
            const x0 = (x + 0.5) / grid + boxes[k + 1] * aw - width / 2;
            const y0 = (y + 0.5) / grid + boxes[k] * ah - height / 2;
            if (![x0, y0, width, height].every(Number.isFinite)) continue;
            candidates.push({classId, label: object.codigo, score, box: {x: x0, y: y0, width, height}});
          }
        }
      }
    }
  }
  const kept: Detection[] = [];
  for (const det of candidates.sort((a, b) => b.score - a.score).slice(0, 1000)) {
    if (kept.every(previous => iou(previous.box, det.box) <= 0.5)) kept.push(det);
    if (kept.length === 100) break;
  }
  return kept;
}

export class EfficientDetDetector {
  private loading?: Promise<TensorflowModel>;

  async detectMany(uri: string, objects: readonly AnalysisObject[]): Promise<Detection[]> {
    if (objects.length === 0) return [];
    this.loading ??= installModel()
      .then(path => loadTensorflowModel({url: `file://${path}`}, []))
      .catch(error => {
        this.loading = undefined;
        throw error;
      });
    const model = await this.loading;
    const {tensor, meta} = await preprocessImage(uri, SIZE, true, 0.5);
    for (let i = 0; i < tensor.length; i++) tensor[i] = tensor[i] * 2 - 1;
    const outputs = model.runSync([tensor.buffer as ArrayBuffer]).map(buffer => new Float32Array(buffer));
    const scores = outputs.find(output => output.length === ANCHORS * CLASSES);
    const boxes = outputs.find(output => output.length === ANCHORS * 4);
    if (!scores || !boxes) throw new Error('O modelo instalado não é compatível com esta versão do SIGA.');
    const combined: Detection[] = [];
    const tile = {index: -1, row: -1, col: -1, x: 0, y: 0, width: meta.resizedW, height: meta.resizedH};
    for (const object of objects) {
      combined.push(
        ...remapTileDetectionsToFullImage(
          decodeEfficientDet(scores, boxes, object),
          tile,
          meta,
          meta.resizedW,
          meta.resizedH,
          SIZE,
        ),
      );
    }
    return combined;
  }

  async detect(uri: string, object: AnalysisObject): Promise<Detection[]> {
    return this.detectMany(uri, [object]);
  }
}
