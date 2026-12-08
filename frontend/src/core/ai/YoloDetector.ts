import { loadTensorflowModel, TensorflowModel } from 'react-native-fast-tflite';
import { Image, Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { Detection } from '../../domain/entities/Detection';
import { ObjectDetector } from '../../domain/repositories/ObjectDetector';
import {
  DEFAULT_DEV_ANALYSIS_OPTIONS,
  DevAnalysisOptions,
  InferenceExecutionMode,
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
  DetectorPerfMetrics,
  TilePerfMetrics,
  nowMs,
  roundMs,
} from './perfTelemetry';
import {
  buildLetterboxTensorFromRgba,
  computeSahiTiles,
  computeSahiTop3x2Tiles,
  remapTileDetectionsToFullImage,
  stitchSahiDetections,
} from './sahiInference';
import { decodeYolo } from './yoloPostprocess';
import { getBundledModelAsset } from './modelAssets';

interface LoadedModelResult {
  model: TensorflowModel;
  coldStart: boolean;
  modelLoadMs: number;
  modelAssetCopyMs: number;
  modelInitMs: number;
}

export class YoloDetector implements ObjectDetector {
  private models = new Map<ModelKey, TensorflowModel>();
  private loading = new Map<ModelKey, Promise<LoadedModelResult>>();
  private lastPerf?: DetectorPerfMetrics;

  getLastPerf(): DetectorPerfMetrics | undefined {
    return this.lastPerf;
  }

  private load(modelKey: ModelKey): Promise<LoadedModelResult> {
    const cached = this.models.get(modelKey);
    if (cached) {
      return Promise.resolve({
        model: cached,
        coldStart: false,
        modelLoadMs: 0,
        modelAssetCopyMs: 0,
        modelInitMs: 0,
      });
    }

    const existingPromise = this.loading.get(modelKey);
    if (existingPromise) return existingPromise;

    const promise = (async (): Promise<LoadedModelResult> => {
      const tLoad0 = nowMs();
      let modelAssetCopyMs = 0;
      let modelInitMs = 0;
      let finalSource = '';
      const assetMeta = MODEL_CATALOG[modelKey];

      if (Platform.OS === 'android') {
        const tCopy0 = nowMs();
        const destPath = `${RNFS.DocumentDirectoryPath}/${assetMeta.assetName}`;
        if (await RNFS.exists(destPath)) {
          await RNFS.unlink(destPath);
        }
        await RNFS.copyFileAssets(assetMeta.assetName, destPath);
        modelAssetCopyMs = roundMs(nowMs() - tCopy0);
        finalSource = `file://${destPath}`;
      } else {
        const modelAsset = getBundledModelAsset(modelKey);
        if (modelAsset == null) {
          throw new Error(`Modelo ${modelKey} não resolvido para ${Platform.OS}.`);
        }
        if (__DEV__) {
          const assetInfo = Image.resolveAssetSource(modelAsset);
          if (!assetInfo?.uri) throw new Error(`Modelo ${modelKey} não resolvido no Debug.`);
          finalSource = assetInfo.uri;
        } else {
          const tInit0 = nowMs();
          const m = await loadTensorflowModel(modelAsset, []);
          modelInitMs = roundMs(nowMs() - tInit0);
          this.models.set(modelKey, m);
          return {
            model: m,
            coldStart: true,
            modelLoadMs: roundMs(nowMs() - tLoad0),
            modelAssetCopyMs: 0,
            modelInitMs,
          };
        }
      }

      if (!finalSource) throw new Error(`Caminho do modelo ${modelKey} vazio.`);

      const tInit0 = nowMs();
      const m = await loadTensorflowModel({ url: finalSource }, []);
      modelInitMs = roundMs(nowMs() - tInit0);
      this.models.set(modelKey, m);
      return {
        model: m,
        coldStart: true,
        modelLoadMs: roundMs(nowMs() - tLoad0),
        modelAssetCopyMs,
        modelInitMs,
      };
    })();

    const loading = promise.catch(error => {
      this.loading.delete(modelKey);
      throw error;
    });
    this.loading.set(modelKey, loading);
    return loading;
  }

  private async runTensorInference(
    model: TensorflowModel,
    inputFloats: Float32Array,
    inputSize: number,
    outputShape: number[],
    scoreThreshold: number,
    iouThreshold: number,
    executionMode: InferenceExecutionMode,
  ): Promise<{ detections: Detection[]; tfliteRunMs: number; yoloDecodeMs: number }> {
    const clonedBuffer = inputFloats.buffer.slice(0) as ArrayBuffer;
    const tRun0 = nowMs();
    const result =
      executionMode === 'async' && typeof model.run === 'function'
        ? await model.run([clonedBuffer])
        : model.runSync([clonedBuffer]);
    const tfliteRunMs = roundMs(nowMs() - tRun0);

    const tDecode0 = nowMs();
    const outputBuffer = result[0] as ArrayBuffer;
    const outputFloats = new Float32Array(outputBuffer);

    const detections = decodeYolo(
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
    const yoloDecodeMs = roundMs(nowMs() - tDecode0);

    return { detections, tfliteRunMs, yoloDecodeMs };
  }

  async detect(imageUri: string, optionsPatch?: Partial<DevAnalysisOptions>): Promise<Detection[]> {
    if (!__DEV__) {
      const readinessErrors = getProductionReadinessErrors(INVENTORY_CONTRACT);
      if (readinessErrors.length > 0) {
        throw new Error(`Inventory model is not production-ready: ${readinessErrors.join(' ')}`);
      }
    }

    const tDetector0 = nowMs();
    const activeBase = getDevAnalysisOptions() ?? DEFAULT_DEV_ANALYSIS_OPTIONS;
    const opts = mergeDevAnalysisOptions(activeBase, optionsPatch);
    const executionMode: InferenceExecutionMode = opts.inferenceExecution ?? 'sync';

    const loaded = await this.load(opts.modelKey);
    const model = loaded.model;
    const inputTensor = model.inputs[0];
    const outputShape = model.outputs[0].shape;
    const inputShape = inputTensor.shape;
    const isNHWC = inputShape[inputShape.length - 1] === 3;
    const inputSize = inputShape[isNHWC ? 1 : inputShape.length - 1];
    const padValue = opts.letterboxGray114 ? 114 / 255 : 0;
    const scoreThreshold = opts.scoreThreshold ?? SCORE_THRESHOLD;
    const iouThreshold = opts.iouThreshold ?? IOU_THRESHOLD;

    if (opts.method === 'standard') {
      const { tensor, meta, decodeMs, tensorPrepMs } = await preprocessImage(
        imageUri,
        inputSize,
        isNHWC,
        padValue,
      );
      const fullImage = {
        index: -1,
        row: -1,
        col: -1,
        x: 0,
        y: 0,
        width: meta.resizedW,
        height: meta.resizedH,
      };
      const inf = await this.runTensorInference(
        model,
        tensor,
        inputSize,
        outputShape,
        scoreThreshold,
        iouThreshold,
        executionMode,
      );
      const tRemap0 = nowMs();
      const remapped = remapTileDetectionsToFullImage(
        inf.detections,
        fullImage,
        meta,
        fullImage.width,
        fullImage.height,
        inputSize,
      );
      const remapMs = roundMs(nowMs() - tRemap0);
      const tileMetric: TilePerfMetrics = {
        index: -1,
        row: -1,
        col: -1,
        isFullImage: true,
        tensorPrepMs,
        tfliteRunMs: inf.tfliteRunMs,
        yoloDecodeMs: inf.yoloDecodeMs,
        remapMs,
        totalMs: roundMs(tensorPrepMs + inf.tfliteRunMs + inf.yoloDecodeMs + remapMs),
        detectionCount: remapped.length,
      };
      this.lastPerf = {
        modelKey: opts.modelKey,
        method: 'standard',
        inferenceExecution: executionMode,
        coldStart: loaded.coldStart,
        modelLoadMs: loaded.modelLoadMs,
        modelAssetCopyMs: loaded.modelAssetCopyMs,
        modelInitMs: loaded.modelInitMs,
        photoDecodeMs: decodeMs,
        tensorPrepMs,
        tfliteRunMs: inf.tfliteRunMs,
        yoloDecodeMs: inf.yoloDecodeMs,
        sahiStitchMs: remapMs,
        totalDetectorMs: roundMs(nowMs() - tDetector0),
        tiles: [tileMetric],
      };
      return remapped;
    }

    // SAHI: decodifica RGBA uma vez e executa tiles em sequência + stitch NMS global
    const decoded = await decodeImageRgbaForSahi(imageUri, 1280);
    const photoDecodeMs = decoded.decodeMs ?? 0;
    const tiles =
      opts.sahi.mode === 'top3x2'
        ? computeSahiTop3x2Tiles(decoded.width, decoded.height, opts.sahi.overlapRatio)
        : computeSahiTiles(decoded.width, decoded.height, opts.sahi);
    const collected: Detection[] = [];
    const tileMetrics: TilePerfMetrics[] = [];
    let totalTensorPrepMs = 0;
    let totalTfliteRunMs = 0;
    let totalYoloDecodeMs = 0;
    let totalRemapMs = 0;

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
      const tTile0 = nowMs();
      const tPrep0 = nowMs();
      const { tensor, meta } = buildLetterboxTensorFromRgba(
        decoded.data,
        decoded.width,
        decoded.height,
        fullTile,
        inputSize,
        isNHWC,
        padValue,
      );
      const prepMs = roundMs(nowMs() - tPrep0);
      const fullInf = await this.runTensorInference(
        model,
        tensor,
        inputSize,
        outputShape,
        scoreThreshold,
        iouThreshold,
        executionMode,
      );
      const tRemap0 = nowMs();
      const remapped = remapTileDetectionsToFullImage(
        fullInf.detections,
        fullTile,
        meta,
        decoded.width,
        decoded.height,
        inputSize,
      );
      const remapMs = roundMs(nowMs() - tRemap0);
      collected.push(...remapped);

      totalTensorPrepMs += prepMs;
      totalTfliteRunMs += fullInf.tfliteRunMs;
      totalYoloDecodeMs += fullInf.yoloDecodeMs;
      totalRemapMs += remapMs;
      tileMetrics.push({
        index: -1,
        row: -1,
        col: -1,
        isFullImage: true,
        tensorPrepMs: prepMs,
        tfliteRunMs: fullInf.tfliteRunMs,
        yoloDecodeMs: fullInf.yoloDecodeMs,
        remapMs,
        totalMs: roundMs(nowMs() - tTile0),
        detectionCount: remapped.length,
      });
    }

    for (const tile of tiles) {
      const tTile0 = nowMs();
      const tPrep0 = nowMs();
      const { tensor, meta } = buildLetterboxTensorFromRgba(
        decoded.data,
        decoded.width,
        decoded.height,
        tile,
        inputSize,
        isNHWC,
        padValue,
      );
      const prepMs = roundMs(nowMs() - tPrep0);
      const tileInf = await this.runTensorInference(
        model,
        tensor,
        inputSize,
        outputShape,
        scoreThreshold,
        iouThreshold,
        executionMode,
      );
      const tRemap0 = nowMs();
      const remapped = remapTileDetectionsToFullImage(
        tileInf.detections,
        tile,
        meta,
        decoded.width,
        decoded.height,
        inputSize,
      );
      const remapMs = roundMs(nowMs() - tRemap0);
      collected.push(...remapped);

      totalTensorPrepMs += prepMs;
      totalTfliteRunMs += tileInf.tfliteRunMs;
      totalYoloDecodeMs += tileInf.yoloDecodeMs;
      totalRemapMs += remapMs;
      tileMetrics.push({
        index: tile.index,
        row: tile.row,
        col: tile.col,
        isFullImage: false,
        tensorPrepMs: prepMs,
        tfliteRunMs: tileInf.tfliteRunMs,
        yoloDecodeMs: tileInf.yoloDecodeMs,
        remapMs,
        totalMs: roundMs(nowMs() - tTile0),
        detectionCount: remapped.length,
      });
    }

    const tStitch0 = nowMs();
    const stitched = stitchSahiDetections(collected, iouThreshold);
    const stitchMs = roundMs(nowMs() - tStitch0);

    this.lastPerf = {
      modelKey: opts.modelKey,
      method: 'sahi',
      sahiMode: opts.sahi.mode,
      inferenceExecution: executionMode,
      coldStart: loaded.coldStart,
      modelLoadMs: loaded.modelLoadMs,
      modelAssetCopyMs: loaded.modelAssetCopyMs,
      modelInitMs: loaded.modelInitMs,
      photoDecodeMs,
      tensorPrepMs: roundMs(totalTensorPrepMs),
      tfliteRunMs: roundMs(totalTfliteRunMs),
      yoloDecodeMs: roundMs(totalYoloDecodeMs),
      sahiStitchMs: roundMs(totalRemapMs + stitchMs),
      totalDetectorMs: roundMs(nowMs() - tDetector0),
      tiles: tileMetrics,
    };

    return stitched;
  }
}
