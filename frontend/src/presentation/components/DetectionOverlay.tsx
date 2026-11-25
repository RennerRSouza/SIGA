import React, { useState } from 'react';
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
import { calcularTamanhoMarcadorProgressivo } from '../../core/ai/markerScale';

interface DetectionOverlayProps {
  uri: string;
  detections: Detection[];
  rawDetections?: Detection[];
  diagnostics?: TableRowFilterDiagnostics;
  showRawBoxes?: boolean;
  showRowDiagnostics?: boolean;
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
      const indice = encontrarMarcadorNoToque(detections, e.x, e.y, scaleX, scaleY, raio);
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

        {/* Camada de linhas guia (a partir das boxes invisíveis) e números escalados por profundidade */}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          {detections.map((det, index) => {
            const color = det.predictedCenter
              ? PREDICTED_ALGO_COLOR
              : COLOR_MAP[det.label] || DEFAULT_COLOR;
            const centerNormX = det.box.x + det.box.width / 2;
            const centerNormY = det.box.y + det.box.height / 2;
            const centerX = centerNormX * scaleX;
            const centerY = centerNormY * scaleY;

            const fontSize = calcularTamanhoMarcadorProgressivo(centerNormY, cameraPitch);
            const lineThickness = Math.max(1, Math.round(fontSize / 7));
            const dotSize = Math.max(3, Math.round(fontSize * 0.42));
            const pillHeight = Math.round(fontSize * 1.15);
            const pillMinWidth = Math.round(fontSize * 1.35);

            const anchors =
              det.guideFrom && det.guideFrom.length > 0
                ? det.guideFrom
                : [{ x: det.box.x, y: det.box.y }];

            return (
              <React.Fragment key={index}>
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
                            width: dotSize,
                            height: dotSize,
                            borderRadius: dotSize / 2,
                            left: ax - dotSize / 2,
                            top: ay - dotSize / 2,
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
                              height: lineThickness,
                              left: midX - length / 2,
                              top: midY - lineThickness / 2,
                              backgroundColor: color,
                              transform: [{ rotate: `${angleRad}rad` }],
                            },
                          ]}
                        />
                      )}
                    </React.Fragment>
                  );
                })}

                <View
                  style={[
                    styles.numberBadge,
                    det.predictedCenter && styles.assumedBadgeRing,
                    {
                      height: pillHeight,
                      minWidth: pillMinWidth,
                      borderRadius: pillHeight / 2,
                      paddingHorizontal: Math.max(1, Math.round(fontSize * 0.18)),
                      left: centerX - pillMinWidth / 2,
                      top: centerY - pillHeight / 2,
                      borderColor: det.predictedCenter ? '#FF00FF' : color,
                    },
                  ]}
                >
                  <Text style={[styles.numberText, { fontSize, lineHeight: Math.round(fontSize * 1.1) }]}>
                    {index + 1}
                  </Text>
                </View>
              </React.Fragment>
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
    opacity: 0.9,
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
