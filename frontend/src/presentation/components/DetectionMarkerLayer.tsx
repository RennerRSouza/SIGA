import React, {useEffect, useMemo} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {computeMarkerLayout, MarkerLayoutMode} from '../../core/ai/markerLayout';
import {nowMs, roundMs} from '../../core/ai/perfTelemetry';
import type {OrientationFrame} from '../../core/ai/tableRowFilter';
import type {Detection} from '../../domain/entities/Detection';
import {
  buildMarkerColorMap,
  isManualDetection,
  MANUAL_ACCENT_COLOR,
  markerColor,
  PREDICTED_CENTER_COLOR,
} from '../utils/markerColors';

export {buildMarkerColorMap, isManualDetection, MANUAL_ACCENT_COLOR, markerColor};

export function DetectionMarkerLayer({
  detections,
  width,
  height,
  cameraPitch,
  frame,
  layoutMode = 'zigzag',
  markerScale = 1,
  colorMap,
  onLayoutMeasured,
}: {
  detections: readonly Detection[];
  width: number;
  height: number;
  cameraPitch?: number | null;
  frame?: OrientationFrame;
  layoutMode?: MarkerLayoutMode;
  markerScale?: number;
  colorMap?: ReadonlyMap<string, string>;
  onLayoutMeasured?: (layoutMs: number) => void;
}) {
  const resolvedColorMap = useMemo(
    () => colorMap ?? buildMarkerColorMap(detections.map(d => d.label)),
    [colorMap, detections],
  );

  const {layout, layoutMs} = useMemo(() => {
    if (width <= 0 || height <= 0 || detections.length === 0) {
      return {layout: [], layoutMs: 0};
    }
    const t0 = nowMs();
    const computed = computeMarkerLayout(detections as Detection[], {
      canvasWidth: width,
      canvasHeight: height,
      cameraPitch,
      frame,
      mode: layoutMode,
      markerScale,
    });
    return {layout: computed, layoutMs: roundMs(nowMs() - t0)};
  }, [detections, width, height, cameraPitch, frame, layoutMode, markerScale]);

  useEffect(() => {
    if (onLayoutMeasured && layout.length > 0) {
      onLayoutMeasured(layoutMs);
    }
  }, [onLayoutMeasured, layout, layoutMs]);

  if (layout.length === 0) {
    return null;
  }

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {layout.map(item => {
        const det = detections[item.index];
        const isManual = isManualDetection(det);
        const color = det.predictedCenter
          ? PREDICTED_CENTER_COLOR
          : markerColor(det.label, resolvedColorMap);
        const bx = item.badgeX * width;
        const by = item.badgeY * height;
        const anchors = det.guideFrom?.length
          ? det.guideFrom
          : [{x: det.box.x, y: det.box.y}];
        const haloPad = Math.max(2, Math.round(item.pillHeightPx * 0.16));
        const haloWidth = item.pillWidthPx + haloPad * 2;
        const haloHeight = item.pillHeightPx + haloPad * 2;
        const haloBorder = Math.max(1.5, Math.min(2.5, item.lineThicknessPx + 0.5));

        return (
          <React.Fragment key={item.index}>
            {anchors.map((anchor, aIdx) => {
              const ax = anchor.x * width;
              const ay = anchor.y * height;
              const dx = bx - ax;
              const dy = by - ay;
              const length = Math.hypot(dx, dy);
              return (
                <React.Fragment key={aIdx}>
                  <View
                    style={[
                      styles.anchor,
                      {
                        width: item.dotSizePx,
                        height: item.dotSizePx,
                        borderRadius: item.dotSizePx / 2,
                        left: ax - item.dotSizePx / 2,
                        top: ay - item.dotSizePx / 2,
                        backgroundColor: color,
                      },
                      isManual && styles.manualAnchor,
                    ]}
                  />
                  {length >= 2 && (
                    <View
                      style={[
                        styles.guide,
                        {
                          width: length,
                          height: item.lineThicknessPx,
                          left: (ax + bx - length) / 2,
                          top: (ay + by - item.lineThicknessPx) / 2,
                          backgroundColor: color,
                          transform: [{rotate: `${Math.atan2(dy, dx)}rad`}],
                        },
                      ]}
                    />
                  )}
                </React.Fragment>
              );
            })}
            {isManual && (
              <View
                testID={`manual-marker-ring-${item.index}`}
                style={[
                  styles.manualHalo,
                  {
                    width: haloWidth,
                    height: haloHeight,
                    borderRadius: haloHeight / 2,
                    left: bx - haloWidth / 2,
                    top: by - haloHeight / 2,
                    borderWidth: haloBorder,
                    borderColor: MANUAL_ACCENT_COLOR,
                  },
                ]}
              />
            )}
            <View
              testID={`marker-badge-${item.index}`}
              style={[
                styles.badge,
                {
                  height: item.pillHeightPx,
                  width: item.pillWidthPx,
                  borderRadius: item.pillHeightPx / 2,
                  left: bx - item.pillWidthPx / 2,
                  top: by - item.pillHeightPx / 2,
                  borderColor: color,
                  borderWidth: isManual ? Math.max(1.5, Math.min(2, item.lineThicknessPx)) : 1,
                },
                isManual && styles.manualBadge,
              ]}>
              <Text
                style={[
                  styles.number,
                  {
                    fontSize: item.fontSizePx,
                    lineHeight: Math.round(item.fontSizePx * 1.12),
                  },
                ]}>
                {item.labelNumber}
              </Text>
            </View>
          </React.Fragment>
        );
      })}
    </View>
  );
}
const styles = StyleSheet.create({
  anchor: {position: 'absolute', zIndex: 2},
  manualAnchor: {borderWidth: 1, borderColor: MANUAL_ACCENT_COLOR},
  guide: {position: 'absolute', zIndex: 1, opacity: 0.9},
  manualHalo: {
    position: 'absolute',
    zIndex: 3,
    backgroundColor: 'rgba(217,70,239,0.22)',
  },
  badge: {
    position: 'absolute',
    zIndex: 4,
    backgroundColor: 'rgba(15,23,42,0.86)',
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  manualBadge: {
    backgroundColor: 'rgba(15,23,42,0.94)',
  },
  number: {color: '#fff', fontWeight: '800', textAlign: 'center'},
});
