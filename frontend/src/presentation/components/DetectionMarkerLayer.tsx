import React from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {markerBadge} from '../../core/utils/detectionEditorState';
import type {Detection} from '../../domain/entities/Detection';

const COLORS: Record<string, string> = {
  table_joint: '#32CD32', 'Black-Fold-Table': '#FF3B30', 'Brown-Fold-Table': '#007AFF', Gradil: '#FF9500', manual: '#AF52DE',
};
export const markerColor = (label: string) => COLORS[label] || '#FFD700';
export function classDisplayName(label: string) {
  const names: Record<string, string> = {'Black-Fold-Table': 'Mesa preta', 'Brown-Fold-Table': 'Mesa marrom', Gradil: 'Gradil', table_joint: 'Mesa (junções)'};
  return names[label] || label;
}

export function DetectionMarkerLayer({detections, width, height, cameraPitch}: {
  detections: readonly Detection[]; width: number; height: number; cameraPitch?: number | null;
}) {
  return <View style={StyleSheet.absoluteFill} pointerEvents="none">
    {detections.map((det, index) => {
      const color = det.predictedCenter ? '#00E5FF' : markerColor(det.label);
      const centerNormX = det.box.x + det.box.width / 2;
      const centerNormY = det.box.y + det.box.height / 2;
      const cx = centerNormX * width;
      const cy = centerNormY * height;
      const {fontSize, height: badgeHeight, width: badgeWidth} = markerBadge(centerNormY, index + 1, cameraPitch);
      const thickness = Math.max(1, Math.round(fontSize / 7));
      const dotSize = Math.max(3, Math.round(fontSize * 0.42));
      const anchors = det.guideFrom?.length ? det.guideFrom : [{x: det.box.x, y: det.box.y}];
      return <React.Fragment key={index}>
        {anchors.map((anchor, aIdx) => {
          const ax = anchor.x * width;
          const ay = anchor.y * height;
          const dx = cx - ax;
          const dy = cy - ay;
          const length = Math.hypot(dx, dy);
          return <React.Fragment key={aIdx}>
            <View style={[styles.anchor, {width: dotSize, height: dotSize, borderRadius: dotSize / 2, left: ax - dotSize / 2, top: ay - dotSize / 2, backgroundColor: color}]} />
            {length >= 2 && <View style={[styles.guide, {width: length, height: thickness, left: (ax + cx - length) / 2, top: (ay + cy - thickness) / 2, backgroundColor: color, transform: [{rotate: `${Math.atan2(dy, dx)}rad`}]}]} />}
          </React.Fragment>;
        })}
        <View style={[styles.badge, {height: badgeHeight, width: badgeWidth, borderRadius: badgeHeight / 2, left: cx - badgeWidth / 2, top: cy - badgeHeight / 2, borderColor: color}]}>
          <Text style={[styles.number, {fontSize, lineHeight: Math.round(fontSize * 1.1)}]}>{index + 1}</Text>
        </View>
      </React.Fragment>;
    })}
  </View>;
}
const styles = StyleSheet.create({
  anchor: {position: 'absolute', zIndex: 2},
  guide: {position: 'absolute', zIndex: 1, opacity: 0.9},
  badge: {position: 'absolute', zIndex: 3, backgroundColor: 'rgba(15,23,42,0.86)', borderWidth: 1, justifyContent: 'center', alignItems: 'center'},
  number: {color: '#fff', fontWeight: '800', textAlign: 'center'},
});
