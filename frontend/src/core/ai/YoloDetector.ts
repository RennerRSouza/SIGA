import { loadTensorflowModel, TensorflowModel } from 'react-native-fast-tflite';
import { Image, Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { Detection } from '../../domain/entities/Detection';
import { DetectOptions, ObjectDetector } from '../../domain/repositories/ObjectDetector';
import { getDemoAnalysisOptions } from './demoAnalysisConfig';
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
  remapTileDetectionsToFullImage,
  stitchSahiDetections,
} from './sahiInference';
import { decodeYolo } from './yoloPostprocess';

function getDefaultModelAsset(): number {
  return require('../../../assets/models/yolo.tflite');
}

export class YoloDetector implements ObjectDetector {
  private model: TensorflowModel | null = null;
  private loading: Promise<TensorflowModel> | null = null;

  private load(): Promise<TensorflowModel> {
    if (this.model) return Promise.resolve(this.model);

    this.loading ??= (async () => {
      let finalSource = '';
      const modelAsset = getDefaultModelAsset();

      if (__DEV__) {
        const assetInfo = Image.resolveAssetSource(modelAsset);
        if (!assetInfo?.uri) throw new Error('Modelo não resolvido no Debug.');
        finalSource = assetInfo.uri;
      } else if (Platform.OS === 'android') {
        const destPath = `${RNFS.DocumentDirectoryPath}/yolo.tflite`;
        if (await RNFS.exists(destPath)) {
          await RNFS.unlink(destPath);
        }
        await RNFS.copyFileAssets('yolo.tflite', destPath);
        finalSource = `file://${destPath}`;
      } else {
        const m = await loadTensorflowModel(modelAsset, []);
        this.model = m;
        return m;
      }

      if (!finalSource) throw new Error('Caminho do modelo vazio.');

      const m = await loadTensorflowModel({ url: finalSource }, []);
      this.model = m;
      return m;
    })();

    return this.loading;
  }

  private runTensorInference(
    model: TensorflowModel,
    inputFloats: Float32Array,
    inputSize: number,
    outputShape: number[],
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
        scoreThreshold: SCORE_THRESHOLD,
        iouThreshold: IOU_THRESHOLD,
        inputSize,
        normalizedCoords: NORMALIZED_COORDS,
      },
      outputShape,
    );
  }

  async detect(imageUri: string, options?: DetectOptions): Promise<Detection[]> {
    if (!__DEV__) {
      const readinessErrors = getProductionReadinessErrors(INVENTORY_CONTRACT);
      if (readinessErrors.length > 0) {
        throw new Error(`Inventory model is not production-ready: ${readinessErrors.join(' ')}`);
      }
    }

    const useSahi2x2 = options?.useSahi2x2 ?? getDemoAnalysisOptions().useSahi2x2;
    const model = await this.load();
    const inputTensor = model.inputs[0];
    const outputShape = model.outputs[0].shape;
    const inputShape = inputTensor.shape;
    const isNHWC = inputShape[inputShape.length - 1] === 3;
    const inputSize = inputShape[isNHWC ? 1 : inputShape.length - 1];

    if (!useSahi2x2) {
      const {tensor, meta} = await preprocessImage(imageUri, inputSize, isNHWC);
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
        this.runTensorInference(model, tensor, inputSize, outputShape),
        fullImage,
        meta,
        fullImage.width,
        fullImage.height,
        inputSize,
      );
    }

    const decoded = await decodeImageRgbaForSahi(imageUri, 1280);
    const tiles = computeSahiTiles(decoded.width, decoded.height, {
      gridRows: 2,
      gridCols: 2,
      overlapRatio: 0.2,
      includeFullImage: true,
    });
    const collected: Detection[] = [];

    const fullTile = {
      index: -1,
      row: -1,
      col: -1,
      x: 0,
      y: 0,
      width: decoded.width,
      height: decoded.height,
    };
    const fullPrepared = buildLetterboxTensorFromRgba(
      decoded.data,
      decoded.width,
      decoded.height,
      fullTile,
      inputSize,
      isNHWC,
    );
    collected.push(
      ...remapTileDetectionsToFullImage(
        this.runTensorInference(model, fullPrepared.tensor, inputSize, outputShape),
        fullTile,
        fullPrepared.meta,
        decoded.width,
        decoded.height,
        inputSize,
      ),
    );

    for (const tile of tiles) {
      const { tensor, meta } = buildLetterboxTensorFromRgba(
        decoded.data,
        decoded.width,
        decoded.height,
        tile,
        inputSize,
        isNHWC,
      );
      const tileDets = this.runTensorInference(model, tensor, inputSize, outputShape);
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

    return stitchSahiDetections(collected, IOU_THRESHOLD);
  }
}
