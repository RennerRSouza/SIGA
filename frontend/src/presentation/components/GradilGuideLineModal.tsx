import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  PanResponder,
  Pressable,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {
  countGradilAlongGuideLine,
  NormalizedPoint,
} from '../../core/ai/gradilCounter';
import {decodeImageRgbaForSahi} from '../../core/ai/imagePreprocess';
import type {ImageRgbaBuffer} from '../../core/ai/screwScanner';
import {containImage, Size} from '../../core/utils/imageCoordinates';
import type {Detection} from '../../domain/entities/Detection';
import {DetectionMarkerLayer} from './DetectionMarkerLayer';

interface Props {
  visible: boolean;
  uri: string;
  colorMap?: ReadonlyMap<string, string>;
  onCancel: () => void;
  onApply: (detections: Detection[]) => void;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function GradilGuideLineModal({
  visible,
  uri,
  colorMap,
  onCancel,
  onApply,
}: Props) {
  const [viewport, setViewport] = useState<Size>({width: 0, height: 0});
  const [imgSize, setImgSize] = useState<Size | null>(null);
  const [rgba, setRgba] = useState<ImageRgbaBuffer | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [line, setLine] = useState<{start: NormalizedPoint; end: NormalizedPoint} | null>(null);
  const [previewDetections, setPreviewDetections] = useState<Detection[]>([]);

  useEffect(() => {
    if (!visible) return;
    let active = true;
    setLoading(true);
    setLoadError('');
    setLine(null);
    setPreviewDetections([]);

    Image.getSize(
      uri,
      (width, height) => {
        if (active) setImgSize({width, height});
      },
      () => undefined,
    );

    decodeImageRgbaForSahi(uri, 800)
      .then(buf => {
        if (!active) return;
        setRgba(buf);
        setImgSize(prev => prev ?? {width: buf.width, height: buf.height});
        setLoading(false);
      })
      .catch(err => {
        if (!active) return;
        setLoadError(String(err?.message ?? err));
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [visible, uri]);

  const rect = useMemo(
    () => (imgSize && viewport.width > 0 && viewport.height > 0 ? containImage(viewport, imgSize) : null),
    [viewport, imgSize],
  );

  const rectRef = useRef(rect);
  rectRef.current = rect;
  const rgbaRef = useRef(rgba);
  rgbaRef.current = rgba;
  const lineStartRef = useRef<NormalizedPoint | null>(null);

  const toNormalized = (lx: number, ly: number): NormalizedPoint | null => {
    const r = rectRef.current;
    if (!r || r.width <= 0 || r.height <= 0) return null;
    return {
      x: clamp01((lx - r.x) / r.width),
      y: clamp01((ly - r.y) / r.height),
    };
  };

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: evt => {
          const pt = toNormalized(evt.nativeEvent.locationX, evt.nativeEvent.locationY);
          if (!pt) return;
          lineStartRef.current = pt;
          setLine({start: pt, end: pt});
          setPreviewDetections([]);
        },
        onPanResponderMove: evt => {
          const start = lineStartRef.current;
          const pt = toNormalized(evt.nativeEvent.locationX, evt.nativeEvent.locationY);
          if (!start || !pt) return;
          setLine({start, end: pt});
        },
        onPanResponderRelease: evt => {
          const start = lineStartRef.current;
          const end = toNormalized(evt.nativeEvent.locationX, evt.nativeEvent.locationY);
          const buf = rgbaRef.current;
          if (!start || !end || !buf) return;
          setLine({start, end});
          const res = countGradilAlongGuideLine(buf, start, end);
          setPreviewDetections(res.detections);
        },
      }),
    [],
  );

  const lineGeom = useMemo(() => {
    if (!line || !rect) return null;
    const x1 = line.start.x * rect.width;
    const y1 = line.start.y * rect.height;
    const x2 = line.end.x * rect.width;
    const y2 = line.end.y * rect.height;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    return {
      cx: (x1 + x2) / 2,
      cy: (y1 + y2) / 2,
      x1,
      y1,
      x2,
      y2,
      length,
      angleDeg,
    };
  }, [line, rect]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onCancel}>
      <StatusBar barStyle="light-content" />
      <SafeAreaView style={styles.root}>
        <View style={styles.header}>
          <View style={styles.headerTextWrap}>
            <Text style={styles.title}>Risco / Linha-Guia (Gradil)</Text>
            <Text style={styles.subtitle}>
              Arraste o dedo de ponta a ponta sobre os pés ou arcos dos gradis
            </Text>
          </View>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{previewDetections.length}</Text>
          </View>
        </View>

        <View
          style={styles.stage}
          onLayout={e => setViewport(e.nativeEvent.layout)}
          {...panResponder.panHandlers}>
          {rect && rect.width > 0 && rect.height > 0 ? (
            <View
              pointerEvents="none"
              style={[
                styles.imageLayer,
                {left: rect.x, top: rect.y, width: rect.width, height: rect.height},
              ]}>
              <Image source={{uri}} style={StyleSheet.absoluteFill} resizeMode="contain" />
              {lineGeom && lineGeom.length > 4 && (
                <>
                  <View
                    style={[
                      styles.guideLineShadow,
                      {
                        width: lineGeom.length,
                        left: lineGeom.cx - lineGeom.length / 2,
                        top: lineGeom.cy - 2.5,
                        transform: [{rotate: `${lineGeom.angleDeg}deg`}],
                      },
                    ]}
                  />
                  <View
                    style={[
                      styles.guideLine,
                      {
                        width: lineGeom.length,
                        left: lineGeom.cx - lineGeom.length / 2,
                        top: lineGeom.cy - 1.5,
                        transform: [{rotate: `${lineGeom.angleDeg}deg`}],
                      },
                    ]}
                  />
                  <View style={[styles.endpoint, {left: lineGeom.x1 - 6, top: lineGeom.y1 - 6}]} />
                  <View style={[styles.endpoint, {left: lineGeom.x2 - 6, top: lineGeom.y2 - 6}]} />
                </>
              )}
              {previewDetections.length > 0 && (
                <DetectionMarkerLayer
                  detections={previewDetections}
                  width={rect.width}
                  height={rect.height}
                  layoutMode="zigzag"
                  colorMap={colorMap}
                />
              )}
            </View>
          ) : (
            <Image source={{uri}} style={StyleSheet.absoluteFill} resizeMode="contain" />
          )}

          {loading && (
            <View style={styles.overlayCenter}>
              <ActivityIndicator size="large" color="#00E5A0" />
              <Text style={styles.overlayText}>Preparando imagem para risco…</Text>
            </View>
          )}
          {!!loadError && (
            <View style={styles.overlayCenter}>
              <Text style={styles.errorText}>{loadError}</Text>
            </View>
          )}
        </View>

        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancelar risco"
            onPress={onCancel}
            style={[styles.btn, styles.btnGhost]}>
            <Text style={styles.btnGhostText}>Cancelar</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Limpar risco"
            onPress={() => {
              setLine(null);
              setPreviewDetections([]);
            }}
            style={[styles.btn, styles.btnSecondary]}>
            <Text style={styles.btnSecondaryText}>Limpar</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Aplicar contagem do risco"
            disabled={previewDetections.length === 0}
            onPress={() => onApply(previewDetections)}
            style={[
              styles.btn,
              styles.btnPrimary,
              previewDetections.length === 0 && styles.btnDisabled,
            ]}>
            <Text style={styles.btnPrimaryText}>
              Aplicar ({previewDetections.length})
            </Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0E1419'},
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#25323D',
  },
  headerTextWrap: {flex: 1, paddingRight: 12},
  title: {color: '#FFFFFF', fontSize: 16, fontWeight: '700'},
  subtitle: {color: '#9FB0BD', fontSize: 12, marginTop: 2},
  badge: {
    minWidth: 44,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#108246',
    borderWidth: 1.5,
    borderColor: '#00E5A0',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  badgeText: {color: '#FFFFFF', fontSize: 16, fontWeight: '800'},
  stage: {flex: 1, position: 'relative', overflow: 'hidden'},
  imageLayer: {position: 'absolute'},
  guideLineShadow: {
    position: 'absolute',
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(0,0,0,0.75)',
  },
  guideLine: {
    position: 'absolute',
    height: 3,
    borderRadius: 2,
    backgroundColor: '#00E5FF',
  },
  endpoint: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#00E5FF',
    borderWidth: 2,
    borderColor: '#0E1419',
  },
  overlayCenter: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(14,20,25,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  overlayText: {color: '#FFFFFF', marginTop: 10, fontSize: 14},
  errorText: {color: '#FF6B6B', fontSize: 14, textAlign: 'center'},
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#25323D',
  },
  btn: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnGhost: {backgroundColor: '#1B252E'},
  btnGhostText: {color: '#C7D3DC', fontWeight: '600'},
  btnSecondary: {backgroundColor: '#233240'},
  btnSecondaryText: {color: '#FFFFFF', fontWeight: '600'},
  btnPrimary: {backgroundColor: '#108246'},
  btnPrimaryText: {color: '#FFFFFF', fontWeight: '700'},
  btnDisabled: {opacity: 0.45},
});
