import { Detection } from '../entities/Detection';
import type { DevAnalysisOptions } from '../../core/ai/devLabConfig';

export interface ObjectDetector {
  detect(imageUri: string, options?: Partial<DevAnalysisOptions>): Promise<Detection[]>;
}
