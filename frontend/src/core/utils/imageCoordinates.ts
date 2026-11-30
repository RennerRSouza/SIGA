/** Geometry in viewport pixels, with normalized image coordinates. */
import type {BoundingBox, Detection} from '../../domain/entities/Detection';

export interface Point { x: number; y: number }
export interface Size { width: number; height: number }
export interface ImageRect extends Point, Size {}
export interface ImageTransform { scale: number; x: number; y: number }

export const INITIAL_TRANSFORM: ImageTransform = {scale: 1, x: 0, y: 0};
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;

export function detectionMaskOnImage(detection: Detection, size: Size): ImageRect | null {
  if (detection.maskBox === null) return null;
  return boxOnImage(detection.maskBox ?? detection.box, size);
}

export function boxOnImage(box: BoundingBox, size: Size): ImageRect | null {
  if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) return null;
  const right = Math.min(1, box.x + box.width);
  const bottom = Math.min(1, box.y + box.height);
  const left = Math.max(0, box.x);
  const top = Math.max(0, box.y);
  if (right <= left || bottom <= top) {
    return null;
  }
  return {x: left * size.width, y: top * size.height, width: (right - left) * size.width, height: (bottom - top) * size.height};
}

export function containImage(viewport: Size, image: Size): ImageRect | null {
  'worklet';
  if (![viewport.width, viewport.height, image.width, image.height].every(v => Number.isFinite(v) && v > 0)) {
    return null;
  }
  const scale = Math.min(viewport.width / image.width, viewport.height / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  return {x: (viewport.width - width) / 2, y: (viewport.height - height) / 2, width, height};
}

/** Translation relative to the center of the fitted image. At zoom 1 the image stays centered. */
export function clampTransform(transform: ImageTransform, viewport: Size, rect: ImageRect, bottomInset = 0): ImageTransform {
  'worklet';
  const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, transform.scale));
  const maxX = Math.max(0, (rect.width * scale - viewport.width) / 2);
  const maxY = Math.max(0, (rect.height * scale - viewport.height) / 2);
  const minY = scale > MIN_ZOOM
    ? Math.min(-maxY, (viewport.height - rect.height * scale) / 2 - bottomInset)
    : 0;
  return {scale, x: Math.max(-maxX, Math.min(maxX, transform.x)), y: Math.max(minY, Math.min(maxY, transform.y))};
}

/** Keep the initial focal point under the current fingers, allowing two-finger translation. */
export function focalZoom(start: ImageTransform, startFocal: Point, focal: Point, ratio: number, viewport: Size, rect: ImageRect, bottomInset = 0): ImageTransform {
  'worklet';
  const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, start.scale * ratio));
  const k = scale / start.scale;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return clampTransform({
    scale,
    x: focal.x - cx - (startFocal.x - cx - start.x) * k,
    y: focal.y - cy - (startFocal.y - cy - start.y) * k,
  }, viewport, rect, bottomInset);
}

export function imageToViewport(point: Point, rect: ImageRect, t: ImageTransform): Point {
  'worklet';
  return {x: rect.x + rect.width / 2 + t.x + (point.x - 0.5) * rect.width * t.scale,
    y: rect.y + rect.height / 2 + t.y + (point.y - 0.5) * rect.height * t.scale};
}

export function viewportToImage(point: Point, rect: ImageRect, t: ImageTransform): Point | null {
  'worklet';
  if (rect.width <= 0 || rect.height <= 0 || t.scale <= 0) return null;
  const x = (point.x - rect.x - rect.width / 2 - t.x) / (rect.width * t.scale) + 0.5;
  const y = (point.y - rect.y - rect.height / 2 - t.y) / (rect.height * t.scale) + 0.5;
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && x <= 1 && y >= 0 && y <= 1 ? {x, y} : null;
}
