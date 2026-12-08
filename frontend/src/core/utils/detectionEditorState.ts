import type {Detection} from '../../domain/entities/Detection';
import {computeMarkerLayout, MarkerLayoutMode} from '../ai/markerLayout';
import {calcularTamanhoMarcadorProgressivo} from '../ai/markerScale';
import type {OrientationFrame} from '../ai/tableRowFilter';
import {imageToViewport, viewportToImage} from './imageCoordinates';
import type {ImageRect, ImageTransform, Point} from './imageCoordinates';

export type EditorTool = 'navigate' | 'remove' | 'add';
export interface EditorClass {classId: number; label: string; name?: string}
export interface EditorHistory {past: readonly Detection[][]; present: Detection[]; future: readonly Detection[][]}
export type EditorAction = {type: 'replace'; detections: Detection[]} | {type: 'undo'} | {type: 'redo'} |
  {type: 'tap'; tool: EditorTool; point: Point; rect: ImageRect; transform: ImageTransform; selectedClass: EditorClass | null; cameraPitch?: number | null; frame?: OrientationFrame; layoutMode?: MarkerLayoutMode; markerScale?: number};
export type ClassCounts = Record<string, number>;

export function createEditorHistory(detections: readonly Detection[]): EditorHistory {
  return {past: [], present: [...detections], future: []};
}

export function editorReducer(state: EditorHistory, action: EditorAction): EditorHistory {
  switch (action.type) {
    case 'tap':
      return editorReducer(state, {
        type: 'replace',
        detections: editAtPoint(
          state.present,
          action.tool,
          action.point,
          action.rect,
          action.transform,
          action.selectedClass,
          action.cameraPitch,
          action.frame,
          action.layoutMode,
          action.markerScale,
        ),
      });
    case 'replace':
      if (action.detections.length === state.present.length && action.detections.every((d, i) => d === state.present[i])) return state;
      return {past: [...state.past, state.present], present: [...action.detections], future: []};
    case 'undo':
      if (!state.past.length) return state;
      return {past: state.past.slice(0, -1), present: state.past[state.past.length - 1], future: [state.present, ...state.future]};
    case 'redo':
      if (!state.future.length) return state;
      return {past: [...state.past, state.present], present: state.future[0], future: state.future.slice(1)};
  }
}

export function countByClass(detections: readonly Detection[]): ClassCounts {
  const counts = new Map<string, number>();
  for (const d of detections) counts.set(d.label, (counts.get(d.label) ?? 0) + 1);
  return Object.fromEntries(counts);
}

export function totalOf(counts: ClassCounts): number {
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}

/** Same per-item rule as the Django serializer, including a zero IA baseline. */
export function divergenceByClass(original: ClassCounts, confirmed: ClassCounts): ClassCounts {
  return Object.fromEntries([...new Set([...Object.keys(original), ...Object.keys(confirmed)])].map(label => {
    const ia = original[label] ?? 0;
    const human = confirmed[label] ?? 0;
    return [label, ia > 0 ? Math.abs(human - ia) * 100 / ia : human > 0 ? 100 : 0];
  }));
}

export function maxDivergence(original: ClassCounts, confirmed: ClassCounts): number {
  return Math.max(0, ...Object.values(divergenceByClass(original, confirmed)));
}

export function makeManualDetection(point: Point, cls: EditorClass): Detection {
  const {x, y} = point;
  // Shrink near edges instead of changing the requested center or exceeding [0,1].
  const halfW = Math.min(0.01, x, 1 - x);
  const halfH = Math.min(0.01, y, 1 - y);
  return {box: {x: x - halfW, y: y - halfH, width: 2 * halfW, height: 2 * halfH}, score: 1,
    classId: cls.classId, label: cls.label, manual: true};
}

/** Only a deliberate tap in an explicit editing mode can mutate the detection list. */
export function editAtPoint(
  detections: Detection[],
  tool: EditorTool,
  point: Point,
  rect: ImageRect,
  transform: ImageTransform,
  selectedClass: EditorClass | null,
  cameraPitch?: number | null,
  frame?: OrientationFrame,
  layoutMode: MarkerLayoutMode = 'zigzag',
  markerScale = 1,
): Detection[] {
  if (tool === 'navigate') return detections;
  const normalized = viewportToImage(point, rect, transform);
  if (!normalized) return detections;
  if (tool === 'add') {
    if (!selectedClass || !selectedClass.label || !Number.isInteger(selectedClass.classId) || selectedClass.classId < 0) return detections;
    return [...detections, makeManualDetection(normalized, selectedClass)];
  }
  const layout =
    rect.width > 0 && rect.height > 0 && detections.length > 0
      ? computeMarkerLayout(detections, {
          canvasWidth: rect.width,
          canvasHeight: rect.height,
          cameraPitch,
          frame,
          mode: layoutMode,
          markerScale,
        })
      : [];
  // Pílulas sobrepostas são pintadas em ordem crescente; testa primeiro nas coordenadas visuais reais.
  for (let i = detections.length - 1; i >= 0; i--) {
    const item = layout[i];
    const normX = item ? item.badgeX : detections[i].box.x + detections[i].box.width / 2;
    const normY = item ? item.badgeY : detections[i].box.y + detections[i].box.height / 2;
    const center = imageToViewport({x: normX, y: normY}, rect, transform);
    const badgeW = item ? item.pillWidthPx : markerBadge(normY, i + 1, cameraPitch, markerScale).width;
    const badgeH = item ? item.pillHeightPx : markerBadge(normY, i + 1, cameraPitch, markerScale).height;
    const dx = Math.abs(point.x - center.x) / transform.scale;
    const dy = Math.abs(point.y - center.y) / transform.scale;
    const radius = badgeH / 2;
    if (Math.hypot(Math.max(0, dx - (badgeW / 2 - radius)), dy) <= radius) {
      return detections.filter((_, index) => index !== i);
    }
  }
  let closest = -1;
  let distance = Infinity;
  detections.forEach((d, i) => {
    const item = layout[i];
    const normX = item ? item.badgeX : d.box.x + d.box.width / 2;
    const normY = item ? item.badgeY : d.box.y + d.box.height / 2;
    const center = imageToViewport({x: normX, y: normY}, rect, transform);
    const dist = Math.hypot(center.x - point.x, center.y - point.y);
    if (dist <= 22 && dist < distance) {closest = i; distance = dist;}
  });
  return closest < 0 ? detections : detections.filter((_, i) => i !== closest);
}

export function markerBadge(centerY: number, number: number, cameraPitch?: number | null, markerScale = 1) {
  const scale = Number.isFinite(markerScale) && markerScale > 0 ? markerScale : 1;
  const fontSize = Math.max(scale < 1 ? 3 : 5, calcularTamanhoMarcadorProgressivo(centerY, cameraPitch) * scale);
  return {
    fontSize,
    height: Math.round(fontSize * 1.15),
    width: Math.max(Math.round(fontSize * 1.35), Math.ceil(fontSize * (String(number).length * 0.65 + 0.36))),
  };
}
