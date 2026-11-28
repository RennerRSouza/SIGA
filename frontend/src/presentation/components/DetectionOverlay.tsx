import React, { useMemo, useState } from 'react';
import { View, StyleSheet, Image, Text } from 'react-native';
import { GestureDetector, Gesture } from 'react-native-gesture-handler';
import Animated, { useSharedValue, useAnimatedStyle } from 'react-native-reanimated';
import { Detection } from '../../domain/entities/Detection';
import { TableRowFilterDiagnostics } from '../../core/ai/tableRowFilter';
import {
  RAIO_TOQUE_PX,
  encontrarMarcadorNoToque,
  normalizarToque,
} from '../../core/utils/marcadores';
import { MarkerLayoutMode, computeMarkerLayout } from '../../core/ai/markerLayout';

interface DetectionOverlayProps {
  uri: string;
  detections: Detection[];
  rawDetections?: Detection[];
  diagnostics?: TableRowFilterDiagnostics;
  showRawBoxes?: boolean;
  showRowDiagnostics?: boolean;
  layoutMode?: MarkerLayoutMode;
  cameraPitch?: number | null;
  cameraRoll?: number | null;
  /** Toque em área vazia: coordenadas normalizadas [0,1]. */
  onAdicionarMarcador?: (x: number, y: number) => void;
  /** Toque em marcador existente: índice na lista `detections`. */
  onRemoverMarcador?: (index: number) => void;
}

const COLOR_MAP: Record<string, string> = {
  'table_joint': '#32CD32',
  'Black-Fold-Table': '#FF3B30',
  'Brown-Fold-Table': '#007AFF',
  'Gradil': '#FF9500',
  'manual': '#AF52DE',
};

const ROW_STATUS_COLOR: Record<string, string> = {
  paired_primary: '#22C55E',
  paired_secondary: '#38BDF8',
  unpaired: '#F97316',
  discarded_micro_row: '#EF4444',
};

/** Cor exclusiva para objetos não detectados pela IA e preditos geometricamente pelo algoritmo. */
const PREDICTED_ALGO_COLOR = '#00E5FF';
const DEFAULT_COLOR = '#FFD700';

export const DetectionOverlay: React.FC<DetectionOverlayProps> = ({
  uri,
  detections,
  rawDetections,
  diagnostics,
  showRawBoxes = false,
  showRowDiagnostics = false,
  layoutMode = 'zigzag',
  onAdicionarMarcador,
  onRemoverMarcador,
  cameraPitch,
}) => {
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const [imgLayout, setImgLayout] = useState({ width: 0, height: 0 });

  const pinchGesture = Gesture.Pinch()
    .onUpdate((e) => {
      scale.value = savedScale.value * e.scale;
    })
    .onEnd(() => {
      if (scale.value < 1) scale.value = 1;
      if (scale.value > 4) scale.value = 4;
      savedScale.value = scale.value;
    });

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  const scaleX = imgLayout.width > 0 ? imgLayout.width : 400;
  const scaleY = imgLayout.height > 0 ? imgLayout.height : 400;

  const layoutItems = useMemo(
    () =>
      computeMarkerLayout(detections, {
        canvasWidth: scaleX,
        canvasHeight: scaleY,
        cameraPitch,
        frame: diagnostics?.frame,
        mode: layoutMode,
      }),
    [detections, scaleX, scaleY, cameraPitch, diagnostics?.frame, layoutMode],
  );

  const badgePositions = useMemo(
    () => layoutItems.map(item => ({ x: item.badgeX, y: item.badgeY })),
    [layoutItems],
  );

  // Toque simples: remove o número sob o dedo ou, em área vazia, adiciona um novo.
  // Race com o pinch: se dois dedos entram e o zoom ativa, o toque é cancelado.
  const tapGesture = Gesture.Tap()
    .runOnJS(true)
    .maxDuration(250)
    .maxDistance(12)
    .onEnd((e, success) => {
      if (!success) {
        return;
      }
      const raio = RAIO_TOQUE_PX / Math.max(scale.value, 1);
      const indice = encontrarMarcadorNoToque(
        detections,
        e.x,
        e.y,
        scaleX,
        scaleY,
        raio,
        badgePositions,
      );
      if (indice >= 0) {
        onRemoverMarcador?.(indice);
        return;
      }
      const ponto = normalizarToque(e.x, e.y, scaleX, scaleY);
      if (ponto) {
        onAdicionarMarcador?.(ponto.x, ponto.y);
      }
    });

  const gesture = Gesture.Race(pinchGesture, tapGesture);
  const allDiagnosticRows = diagnostics
    ? [...diagnostics.cleanRows, ...diagnostics.discardedMicroRows]
    : [];

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View
        style={[styles.container, animatedStyle]}
        onLayout={(e) => {
          setImgLayout({
            width: e.nativeEvent.layout.width,
            height: e.nativeEvent.layout.height,
          });
        }}
      >
        <Image
          source={{ uri }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
        />

        {/* Camada opcional de boxes brutas da IA (SAHI/Standard pós-NMS) */}
        {showRawBoxes && rawDetections && (
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            {rawDetections.map((det, idx) => {
              const color = COLOR_MAP[det.label] || DEFAULT_COLOR;
              return (
                <View
                  key={`raw-${idx}`}
                  style={[
                    styles.rawBox,
                    {
                      left: det.box.x * scaleX,
                      top: det.box.y * scaleY,
                      width: Math.max(4, det.box.width * scaleX),
                      height: Math.max(4, det.box.height * scaleY),
                      borderColor: color,
                    },
                  ]}
                />
              );
            })}
          </View>
        )}

        {/* Camada opcional de diagnóstico de filas interpretadas pelo algoritmo */}
        {showRowDiagnostics && diagnostics && (
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            {allDiagnosticRows.map((row, idx) => {
              const x1 = row.lineStart.x * scaleX;
              const y1 = row.lineStart.y * scaleY;
              const x2 = row.lineEnd.x * scaleX;
              const y2 = row.lineEnd.y * scaleY;
              const dx = x2 - x1;
              const dy = y2 - y1;
              const length = Math.hypot(dx, dy);
              const angleRad = Math.atan2(dy, dx);
              const midX = (x1 + x2) / 2;
              const midY = (y1 + y2) / 2;
              const color = ROW_STATUS_COLOR[row.status] ?? '#FFFFFF';

              return (
                <React.Fragment key={`diag-row-${row.id}-${idx}`}>
                  {length >= 2 && (
                    <View
                      style={[
                        styles.rowDiagLine,
                        {
                          width: length,
                          left: midX - length / 2,
                          top: midY - 1,
                          backgroundColor: color,
                          transform: [{ rotate: `${angleRad}rad` }],
                        },
                      ]}
                    />
                  )}
                  <View
                    style={[
                      styles.rowTag,
                      {
                        left: Math.max(2, x1 - 12),
                        top: Math.max(2, y1 - 14),
                        borderColor: color,
                      },
                    ]}>
                    <Text style={[styles.rowTagText, { color }]}>
                      {row.status === 'discarded_micro_row' ? `X${Math.abs(row.id)}` : `R${row.id}`}
                    </Text>
                  </View>
                </React.Fragment>
              );
            })}
          </View>
        )}

        {/* Renderização em 2 passes: Pass 1 (linhas guia + âncoras) embaixo; Pass 2 (pílulas) no topo */}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          {detections.map((det, index) => {
            const item = layoutItems[index];
            if (!item) {
              return null;
            }
            const color = det.predictedCenter
              ? PREDICTED_ALGO_COLOR
              : COLOR_MAP[det.label] || DEFAULT_COLOR;
            const centerX = item.badgeX * scaleX;
            const centerY = item.badgeY * scaleY;
            const anchors =
              det.guideFrom && det.guideFrom.length > 0
                ? det.guideFrom
                : [{ x: det.box.x, y: det.box.y }];

            return (
              <React.Fragment key={`guides-${index}`}>
                {anchors.map((anchor, aIdx) => {
                  const ax = anchor.x * scaleX;
                  const ay = anchor.y * scaleY;
                  const dx = centerX - ax;
                  const dy = centerY - ay;
                  const length = Math.hypot(dx, dy);
                  const angleRad = Math.atan2(dy, dx);
                  const midX = (ax + centerX) / 2;
                  const midY = (ay + centerY) / 2;

                  return (
                    <React.Fragment key={`g-${index}-${aIdx}`}>
                      <View
                        style={[
                          styles.anchorDot,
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
                            styles.guideLine,
                            {
                              width: length,
                              height: item.lineThicknessPx,
                              left: midX - length / 2,
                              top: midY - item.lineThicknessPx / 2,
                              backgroundColor: color,
                              transform: [{ rotate: `${angleRad}rad` }],
                            },
                          ]}
                        />
                      )}
                    </React.Fragment>
                  );
                })}
              </React.Fragment>
            );
          })}

          {detections.map((det, index) => {
            const item = layoutItems[index];
            if (!item) {
              return null;
            }
            const color = det.predictedCenter
              ? PREDICTED_ALGO_COLOR
              : COLOR_MAP[det.label] || DEFAULT_COLOR;
            const centerX = item.badgeX * scaleX;
            const centerY = item.badgeY * scaleY;

            return (
              <View
                key={`badge-${index}`}
                style={[
                  styles.numberBadge,
                  det.predictedCenter && styles.assumedBadgeRing,
                  {
                    width: item.pillWidthPx,
                    height: item.pillHeightPx,
                    borderRadius: item.pillHeightPx / 2,
                    left: centerX - item.pillWidthPx / 2,
                    top: centerY - item.pillHeightPx / 2,
                    borderColor: det.predictedCenter ? '#FF00FF' : color,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.numberText,
                    {
                      fontSize: item.fontSizePx,
                      lineHeight: Math.round(item.fontSizePx * 1.1),
                    },
                  ]}
                >
                  {item.labelNumber}
                </Text>
              </View>
            );
          })}
        </View>
      </Animated.View>
    </GestureDetector>
  );
};

const styles = StyleSheet.create({
  container: {
    width: '100%',
    aspectRatio: 1,
    backgroundColor: '#000',
    overflow: 'hidden',
    borderRadius: 8,
  },
  rawBox: {
    position: 'absolute',
    borderWidth: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    zIndex: 980,
  },
  rowDiagLine: {
    position: 'absolute',
    height: 2,
    opacity: 0.85,
    zIndex: 985,
  },
  rowTag: {
    position: 'absolute',
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 3,
    zIndex: 986,
  },
  rowTagText: {
    fontSize: 9,
    fontWeight: '800',
  },
  anchorDot: {
    position: 'absolute',
    zIndex: 992,
  },
  guideLine: {
    position: 'absolute',
    opacity: 0.72,
    zIndex: 990,
  },
  numberBadge: {
    position: 'absolute',
    backgroundColor: 'rgba(15, 23, 42, 0.86)',
    borderWidth: 1,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 999,
    elevation: 10,
  },
  assumedBadgeRing: {
    borderWidth: 2,
    backgroundColor: 'rgba(88, 28, 135, 0.92)',
  },
  numberText: {
    color: '#FFFFFF',
    fontWeight: '800',
    textAlign: 'center',
  },
});
