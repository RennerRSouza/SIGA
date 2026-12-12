import React from 'react';
import {StyleSheet} from 'react-native';
import renderer from 'react-test-renderer';
import {
  buildMarkerColorMap,
  DetectionMarkerLayer,
  MANUAL_ACCENT_COLOR,
  markerColor,
} from '../src/presentation/components/DetectionMarkerLayer';
import {
  MIN_PERCEPTUAL_COLOR_DISTANCE,
  perceptualColorDistance,
  PREDICTED_CENTER_COLOR,
} from '../src/presentation/utils/markerColors';
import {makeManualDetection} from '../src/core/utils/detectionEditorState';
import type {Detection} from '../src/domain/entities/Detection';

describe('markerColors e diferenciação IA × Humano', () => {
  it('atribui cores 100% distintas para 4 objetos simultâneos (YOLO + EfficientDet e só EfficientDet)', () => {
    const fourMixed = ['table_joint', 'Black-Fold-Table', 'Gradil', 'efficientdet_lite2_61'];
    const mixedMap = buildMarkerColorMap(fourMixed);
    expect(new Set(fourMixed.map(l => markerColor(l, mixedMap))).size).toBe(4);

    const fourDynamic = [
      'efficientdet_lite2_61',
      'efficientdet_lite2_62',
      'efficientdet_lite2_63',
      'efficientdet_lite2_66',
    ];
    const dynMap = buildMarkerColorMap(fourDynamic);
    const dynColors = fourDynamic.map(l => markerColor(l, dynMap));
    expect(new Set(dynColors).size).toBe(4);
    for (const c of dynColors) {
      expect(c).not.toBe(MANUAL_ACCENT_COLOR);
      expect(c).not.toBe(PREDICTED_CENTER_COLOR);
    }
  });

  it('garante separação perceptual entre Gradil, Bistrô Marrom, Bicicleta e Gato (regressão QA físico)', () => {
    // Caso exato apontado pelo Critic no Galaxy S23 Ultra: Gradil (#FF9500) vs Bicicleta (efficientdet_lite2_1)
    const qaFour = ['Gradil', 'table_joint', 'efficientdet_lite2_1', 'efficientdet_lite2_16'];
    const map = buildMarkerColorMap(qaFour);
    const colors = qaFour.map(l => markerColor(l, map));

    expect(new Set(colors).size).toBe(4);
    for (let i = 0; i < colors.length; i++) {
      expect(perceptualColorDistance(colors[i], MANUAL_ACCENT_COLOR)).toBeGreaterThanOrEqual(
        MIN_PERCEPTUAL_COLOR_DISTANCE,
      );
      expect(perceptualColorDistance(colors[i], PREDICTED_CENTER_COLOR)).toBeGreaterThanOrEqual(
        MIN_PERCEPTUAL_COLOR_DISTANCE,
      );
      for (let j = i + 1; j < colors.length; j++) {
        expect(perceptualColorDistance(colors[i], colors[j])).toBeGreaterThanOrEqual(
          MIN_PERCEPTUAL_COLOR_DISTANCE,
        );
      }
    }
  });

  it('evita colisões mesmo com mais de 16 objetos distintos na mesma análise', () => {
    const labels = Array.from({length: 24}, (_, i) => `efficientdet_lite2_${i}`);
    const map = buildMarkerColorMap(labels);
    const colors = labels.map(l => markerColor(l, map));
    expect(new Set(colors).size).toBe(24);
    expect(colors).not.toContain(MANUAL_ACCENT_COLOR);
    expect(colors).not.toContain(PREDICTED_CENTER_COLOR);
  });

  it('marca detecções manuais com manual=true preservando a classe original', () => {
    const det = makeManualDetection({x: 0.5, y: 0.5}, {classId: 2, label: 'Gradil', name: 'Gradil'});
    expect(det.manual).toBe(true);
    expect(det.label).toBe('Gradil');
  });

  it('renderiza marcador manual com duas cores (cor da classe + cor de destaque humano) e marcador de IA com cor única', async () => {
    const aiDet: Detection = {
      box: {x: 0.2, y: 0.2, width: 0.08, height: 0.08},
      score: 0.92,
      classId: 2,
      label: 'Gradil',
    };
    const humanDet = makeManualDetection({x: 0.6, y: 0.6}, {classId: 2, label: 'Gradil'});
    const colorMap = buildMarkerColorMap(['Gradil']);

    let tree!: renderer.ReactTestRenderer;
    await renderer.act(async () => {
      tree = renderer.create(
        <DetectionMarkerLayer
          detections={[aiDet, humanDet]}
          width={300}
          height={300}
          colorMap={colorMap}
        />,
      );
    });

    try {
      // IA: somente badge com cor da classe, sem anel manual
      expect(tree.root.findAllByProps({testID: 'manual-marker-ring-0'})).toHaveLength(0);
      const aiBadge = tree.root.findByProps({testID: 'marker-badge-0'});
      expect(StyleSheet.flatten(aiBadge.props.style).borderColor).toBe('#FF9500');

      // Humano: badge com cor original da classe + anel externo na cor de destaque humano
      const manualRing = tree.root.findByProps({testID: 'manual-marker-ring-1'});
      const manualBadge = tree.root.findByProps({testID: 'marker-badge-1'});
      expect(StyleSheet.flatten(manualRing.props.style).borderColor).toBe(MANUAL_ACCENT_COLOR);
      expect(StyleSheet.flatten(manualBadge.props.style).borderColor).toBe('#FF9500');
    } finally {
      await renderer.act(async () => {
        tree.unmount();
      });
    }
  });
});
