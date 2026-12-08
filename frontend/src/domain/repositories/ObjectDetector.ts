import { Detection } from '../entities/Detection';
import type { DevAnalysisOptions } from '../../core/ai/devLabConfig';
import type { DetectorPerfMetrics } from '../../core/ai/perfTelemetry';

export interface ObjectDetector {
  detect(imageUri: string, options?: Partial<DevAnalysisOptions>): Promise<Detection[]>;
  getLastPerf?: () => DetectorPerfMetrics | undefined;
}
