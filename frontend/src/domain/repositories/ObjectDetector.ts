import { Detection } from '../entities/Detection';

export interface DetectOptions {
  useSahi2x2?: boolean;
}

export interface ObjectDetector {
  detect(imageUri: string, options?: DetectOptions): Promise<Detection[]>;
}
