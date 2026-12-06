import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {computeMarkerLayout, MarkerLayoutMode} from '../../core/ai/markerLayout';
import type {OrientationFrame} from '../../core/ai/tableRowFilter';
import type {Detection} from '../../domain/entities/Detection';

const COLORS: Record<string, string> = {
  table_joint: '#32CD32',
  'Black-Fold-Table': '#FF3B30',
  'Brown-Fold-Table': '#007AFF',
  Gradil: '#FF9500',
  manual: '#AF52DE',
};
const EFFICIENTDET_PALETTE = ['#FFD700', '#38BDF8', '#F472B6', '#A78BFA', '#2DD4BF', '#FB7185', '#FACC15', '#4ADE80'];
export const markerColor = (label: string) => {
  if (COLORS[label]) return COLORS[label];
  let hash = 0;
  for (let i = 0; i < label.length; i++) hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  return EFFICIENTDET_PALETTE[hash % EFFICIENTDET_PALETTE.length];
};

export function DetectionMarkerLayer({
  detections,
  width,
  height,
  cameraPitch,
  frame,
  layoutMode = 'zigzag',
}: {
  detections: readonly Detection[];
  width: number;
  height: number;
  cameraPitch?: number | null;
  frame?: OrientationFrame;
  layoutMode?: MarkerLayoutMode;
}) {
  if (width <= 0 || height <= 0 || detections.length === 0) {
    return null;
  }

  const layout = computeMarkerLayout(detections as Detection[], {
    canvasWidth: width,
    canvasHeight: height,
    cameraPitch,
    frame,
    mode: layoutMode,
  });

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {layout.map(item => {
        const det = detections[item.index];
        const color = det.predictedCenter ? '#00E5FF' : markerColor(det.label);
        const bx = item.badgeX * width;
        const by = item.badgeY * height;
        const anchors = det.guideFrom?.length
          ? det.guideFrom
          : [{x: det.box.x, y: det.box.y}];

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
            <View
              style={[
                styles.badge,
                {
                  height: item.pillHeightPx,
                  width: item.pillWidthPx,
                  borderRadius: item.pillHeightPx / 2,
                  left: bx - item.pillWidthPx / 2,
                  top: by - item.pillHeightPx / 2,
                  borderColor: color,
                },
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
  guide: {position: 'absolute', zIndex: 1, opacity: 0.9},
  badge: {
    position: 'absolute',
    zIndex: 3,
    backgroundColor: 'rgba(15,23,42,0.86)',
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  number: {color: '#fff', fontWeight: '800', textAlign: 'center'},
});
