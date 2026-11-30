import { loadTensorflowModel, TensorflowModel } from 'react-native-fast-tflite';
import { Image, Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { Detection } from '../../domain/entities/Detection';
import { ObjectDetector } from '../../domain/repositories/ObjectDetector';
import {
  DEFAULT_DEV_ANALYSIS_OPTIONS,
  DevAnalysisOptions,
  MODEL_CATALOG,
  ModelKey,
  getDevAnalysisOptions,
  mergeDevAnalysisOptions,
} from './devLabConfig';
import { decodeImageRgbaForSahi, preprocessImage } from './imagePreprocess';
import { getProductionReadinessErrors } from './inventoryContractValidator';
import {
  CLASS_NAMES,
  CLASS_SCORE_THRESHOLDS,
  INVENTORY_CONTRACT,
  IOU_THRESHOLD,
  NORMALIZED_COORDS,
  SCORE_THRESHOLD,
} from './modelConfig';
import {
  buildLetterboxTensorFromRgba,
  computeSahiTiles,
  computeSahiTop3x2Tiles,
  remapTileDetectionsToFullImage,
  stitchSahiDetections,
} from './sahiInference';
import { decodeYolo } from './yoloPostprocess';

function getModelAsset(modelKey: ModelKey): number {
  if (modelKey === 'yolo26n') {
    return require('../../../assets/models/yolo26n.tflite');
  }
  return require('../../../assets/models/yolo.tflite');
}

export class YoloDetector implements ObjectDetector {
  private models = new Map<ModelKey, TensorflowModel>();
  private loading = new Map<ModelKey, Promise<TensorflowModel>>();

  private load(modelKey: ModelKey): Promise<TensorflowModel> {
    const cached = this.models.get(modelKey);
    if (cached) return Promise.resolve(cached);

    const existingPromise = this.loading.get(modelKey);
    if (existingPromise) return existingPromise;

    const promise = (async () => {
      let finalSource = '';
      const assetMeta = MODEL_CATALOG[modelKey];
      const modelAsset = getModelAsset(modelKey);

      if (__DEV__) {
        const assetInfo = Image.resolveAssetSource(modelAsset);
        if (!assetInfo?.uri) throw new Error(`Modelo ${modelKey} não resolvido no Debug.`);
        finalSource = assetInfo.uri;
      } else if (Platform.OS === 'android') {
        const destPath = `${RNFS.DocumentDirectoryPath}/${assetMeta.assetName}`;
        if (await RNFS.exists(destPath)) {
          await RNFS.unlink(destPath);
        }
        await RNFS.copyFileAssets(assetMeta.assetName, destPath);
        finalSource = `file://${destPath}`;
      } else {
        const m = await loadTensorflowModel(modelAsset, []);
        this.models.set(modelKey, m);
        return m;
      }

      if (!finalSource) throw new Error(`Caminho do modelo ${modelKey} vazio.`);

      const m = await loadTensorflowModel({ url: finalSource }, []);
      this.models.set(modelKey, m);
      return m;
    })();

    const loading = promise.catch(error => {
      this.loading.delete(modelKey);
      throw error;
    });
    this.loading.set(modelKey, loading);
    return loading;
  }

  private runTensorInference(
    model: TensorflowModel,
    inputFloats: Float32Array,
    inputSize: number,
    outputShape: number[],
    scoreThreshold: number,
    iouThreshold: number,
  ): Detection[] {
    const clonedBuffer = inputFloats.buffer.slice(0) as ArrayBuffer;
    const result = model.runSync([clonedBuffer]);
    const outputBuffer = result[0] as ArrayBuffer;
    const outputFloats = new Float32Array(outputBuffer);

    return decodeYolo(
      outputFloats,
      {
        classNames: CLASS_NAMES,
        classScoreThresholds: CLASS_SCORE_THRESHOLDS,
        scoreThreshold,
        iouThreshold,
        inputSize,
        normalizedCoords: NORMALIZED_COORDS,
      },
      outputShape,
    );
  }

  async detect(imageUri: string, optionsPatch?: Partial<DevAnalysisOptions>): Promise<Detection[]> {
    if (!__DEV__) {
      const readinessErrors = getProductionReadinessErrors(INVENTORY_CONTRACT);
      if (readinessErrors.length > 0) {
        throw new Error(`Inventory model is not production-ready: ${readinessErrors.join(' ')}`);
      }
    }

    const activeBase = getDevAnalysisOptions() ?? DEFAULT_DEV_ANALYSIS_OPTIONS;
    const opts = mergeDevAnalysisOptions(activeBase, optionsPatch);

    const model = await this.load(opts.modelKey);
    const inputTensor = model.inputs[0];
    const outputShape = model.outputs[0].shape;
    const inputShape = inputTensor.shape;
    const isNHWC = inputShape[inputShape.length - 1] === 3;
    const inputSize = inputShape[isNHWC ? 1 : inputShape.length - 1];
    const padValue = opts.letterboxGray114 ? 114 / 255 : 0;
    const scoreThreshold = opts.scoreThreshold ?? SCORE_THRESHOLD;
    const iouThreshold = opts.iouThreshold ?? IOU_THRESHOLD;

    if (opts.method === 'standard') {
      const {tensor, meta} = await preprocessImage(imageUri, inputSize, isNHWC, padValue);
      const fullImage = {
        index: -1,
        row: -1,
        col: -1,
        x: 0,
        y: 0,
        width: meta.resizedW,
        height: meta.resizedH,
      };
      return remapTileDetectionsToFullImage(
        this.runTensorInference(model, tensor, inputSize, outputShape, scoreThreshold, iouThreshold),
        fullImage,
        meta,
        fullImage.width,
        fullImage.height,
        inputSize,
      );
    }

    // SAHI: decodifica RGBA uma vez e executa tiles fatiados (2x2, Topo 3x2 ou 3x3) + stitch NMS global
    const decoded = await decodeImageRgbaForSahi(imageUri, 1280);
    const tiles =
      opts.sahi.mode === 'top3x2'
        ? computeSahiTop3x2Tiles(decoded.width, decoded.height, opts.sahi.overlapRatio)
        : computeSahiTiles(decoded.width, decoded.height, opts.sahi);
    const collected: Detection[] = [];

    if (opts.sahi.includeFullImage) {
      const fullTile = {
        index: -1,
        row: -1,
        col: -1,
        x: 0,
        y: 0,
        width: decoded.width,
        height: decoded.height,
      };
      const { tensor, meta } = buildLetterboxTensorFromRgba(
        decoded.data,
        decoded.width,
        decoded.height,
        fullTile,
        inputSize,
        isNHWC,
        padValue,
      );
      const fullDets = this.runTensorInference(
        model,
        tensor,
        inputSize,
        outputShape,
        scoreThreshold,
        iouThreshold,
      );
      collected.push(
        ...remapTileDetectionsToFullImage(
          fullDets,
          fullTile,
          meta,
          decoded.width,
          decoded.height,
          inputSize,
        ),
      );
    }

    for (const tile of tiles) {
      const { tensor, meta } = buildLetterboxTensorFromRgba(
        decoded.data,
        decoded.width,
        decoded.height,
        tile,
        inputSize,
        isNHWC,
        padValue,
      );
      const tileDets = this.runTensorInference(
        model,
        tensor,
        inputSize,
        outputShape,
        scoreThreshold,
        iouThreshold,
      );
      collected.push(
        ...remapTileDetectionsToFullImage(
          tileDets,
          tile,
          meta,
          decoded.width,
          decoded.height,
          inputSize,
        ),
      );
    }

    return stitchSahiDetections(collected, iouThreshold);
  }
}
