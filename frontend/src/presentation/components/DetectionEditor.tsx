import React, {useEffect, useMemo, useReducer, useState} from 'react';
import {ActivityIndicator, Alert, Image, Modal, Pressable, ScrollView, StyleSheet, Text, View} from 'react-native';
import {Gesture, GestureDetector, GestureHandlerRootView} from 'react-native-gesture-handler';
import Animated, {runOnJS, useAnimatedStyle, useSharedValue} from 'react-native-reanimated';
import {SafeAreaView} from 'react-native-safe-area-context';
import type {Detection} from '../../domain/entities/Detection';
import type {MarkerLayoutMode} from '../../core/ai/markerLayout';
import type {
  OrientationFrame,
  TableRowFilterDiagnostics,
} from '../../core/ai/tableRowFilter';
import {countByClass, createEditorHistory, editorReducer} from '../../core/utils/detectionEditorState';
import type {EditorClass, EditorTool} from '../../core/utils/detectionEditorState';
import {boxOnImage, clampTransform, containImage, focalZoom, INITIAL_TRANSFORM} from '../../core/utils/imageCoordinates';
import type {ImageTransform, Point, Size} from '../../core/utils/imageCoordinates';
import {DetectionDiagnosticLayer} from './DetectionDiagnosticLayer';
import {classDisplayName, DetectionMarkerLayer, markerColor} from './DetectionMarkerLayer';

interface PhotoProps {
  uri: string;
  detections: Detection[];
  cameraPitch?: number | null;
  frame?: OrientationFrame;
  layoutMode?: MarkerLayoutMode;
  rawDetections?: Detection[];
  diagnostics?: TableRowFilterDiagnostics;
  showRawBoxes?: boolean;
  showRowDiagnostics?: boolean;
}
interface EditorProps extends PhotoProps {aiDetections: Detection[]; classes: EditorClass[]; onCancel: () => void; onSave: (detections: Detection[]) => void}

function usePhotoSize(uri: string) {
  const [size, setSize] = useState<Size | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    setSize(null); setError(false);
    Image.getSize(uri, (width, height) => {if (active) setSize({width, height});}, () => {if (active) setError(true);});
    return () => {active = false;};
  }, [uri]);
  return {size, error};
}

export function DetectionPreview({
  uri,
  detections,
  cameraPitch,
  frame,
  layoutMode = 'zigzag',
  rawDetections,
  diagnostics,
  showRawBoxes = false,
  showRowDiagnostics = false,
  onOpen,
}: PhotoProps & {onOpen: () => void}) {
  const {size} = usePhotoSize(uri);
  const [viewport, setViewport] = useState<Size>({width: 0, height: 0});
  const rect = size ? containImage(viewport, size) : null;
  return <Pressable accessibilityRole="button" accessibilityLabel="Abrir editor de detecções" onPress={onOpen} style={styles.preview} onLayout={e => setViewport(e.nativeEvent.layout)}>
    <Image source={{uri}} style={StyleSheet.absoluteFill} resizeMode="contain" />
    {rect && <View pointerEvents="none" style={[styles.imageLayer, {left: rect.x, top: rect.y, width: rect.width, height: rect.height}]}>
      <DetectionDiagnosticLayer
        width={rect.width}
        height={rect.height}
        rawDetections={rawDetections}
        diagnostics={diagnostics}
        showRawBoxes={showRawBoxes}
        showRowDiagnostics={showRowDiagnostics}
      />
      <DetectionMarkerLayer detections={detections} width={rect.width} height={rect.height} cameraPitch={cameraPitch} frame={frame} layoutMode={layoutMode}/>
    </View>}
  </Pressable>;
}

function ToolButton({glyph, label, active = false, disabled = false, onPress}: {glyph: string; label: string; active?: boolean; disabled?: boolean; onPress: () => void}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{selected: active, disabled}} disabled={disabled} onPress={onPress} style={[styles.tool, active && styles.toolActive, disabled && styles.disabled]}>
    <Text style={styles.glyph}>{glyph}</Text>
  </Pressable>;
}

export function DetectionEditor({
  uri,
  detections,
  aiDetections,
  cameraPitch,
  frame,
  layoutMode = 'zigzag',
  rawDetections,
  diagnostics,
  showRawBoxes = false,
  showRowDiagnostics = false,
  classes,
  onCancel,
  onSave,
}: EditorProps) {
  const [history, dispatch] = useReducer(editorReducer, detections, createEditorHistory);
  const [tool, setTool] = useState<EditorTool>('navigate');
  const [selected, setSelected] = useState<EditorClass | null>(null);
  const [hideDetected, setHideDetected] = useState(false);
  const [viewport, setViewport] = useState<Size>({width: 0, height: 0});
  const {size, error} = usePhotoSize(uri);
  const rect = useMemo(() => size ? containImage(viewport, size) : null, [viewport, size]);
  const aiDetectionSet = useMemo(() => new Set(aiDetections), [aiDetections]);
  const masks = useMemo(() => {
    if (!rect) return [];
    return history.present.flatMap((detection, index) => {
      if (!aiDetectionSet.has(detection)) return [];
      const box = boxOnImage(detection.box, rect);
      return box ? [{index, box}] : [];
    });
  }, [aiDetectionSet, history.present, rect]);
  const transform = useSharedValue(INITIAL_TRANSFORM);
  const panStart = useSharedValue(INITIAL_TRANSFORM);
  const pinchStart = useSharedValue(INITIAL_TRANSFORM);
  const startFocal = useSharedValue<Point>({x: 0, y: 0});
  const pinching = useSharedValue(false);
  const panInterrupted = useSharedValue(false);
  const suppressTap = useSharedValue(false);
  const controlHeight = useSharedValue(0);
  useEffect(() => {transform.value = INITIAL_TRANSFORM;}, [rect, transform]);
  const counts = countByClass(history.present);
  const scoreboardLabels = new Set([...classes.map(c => c.label), ...detections.map(d => d.label)]);
  const dirty = history.present.length !== detections.length || history.present.some((d, i) => d !== detections[i]);
  const close = () => {
    if (!dirty) {onCancel(); return;}
    Alert.alert('Descartar alterações?', 'As correções desta sessão não serão aplicadas.', [
      {text: 'Continuar editando', style: 'cancel'}, {text: 'Descartar', style: 'destructive', onPress: onCancel},
    ]);
  };

  const applyTap = (x: number, y: number, currentTransform: ImageTransform) => {
    if (rect) dispatch({type: 'tap', tool, point: {x, y}, rect, transform: currentTransform, selectedClass: selected, cameraPitch, frame, layoutMode});
  };

  const pinch = Gesture.Pinch().onStart(e => {
    pinching.value = true; suppressTap.value = true; panInterrupted.value = true;
    pinchStart.value = transform.value; startFocal.value = {x: e.focalX, y: e.focalY};
  }).onUpdate(e => {
    if (rect) transform.value = focalZoom(pinchStart.value, startFocal.value, {x: e.focalX, y: e.focalY}, e.scale, viewport, rect, controlHeight.value + 16);
  }).onFinalize(() => {pinching.value = false;});
  const pan = Gesture.Pan().minDistance(10).maxPointers(1).enabled(tool === 'navigate').onStart(() => {
    panStart.value = transform.value; suppressTap.value = true; panInterrupted.value = pinching.value;
  }).onUpdate(e => {
    if (!rect || panInterrupted.value || e.numberOfPointers !== 1) return;
    transform.value = clampTransform({...panStart.value, x: panStart.value.x + e.translationX, y: panStart.value.y + e.translationY}, viewport, rect, controlHeight.value + 16);
  });
  const tap = Gesture.Tap().maxDuration(250).maxDistance(8).enabled(tool !== 'navigate')
    .onTouchesDown((e, manager) => {
      if (e.numberOfTouches > 1) {suppressTap.value = true; manager.fail();}
      else suppressTap.value = false;
    }).onEnd((e, success) => {
      if (success && !suppressTap.value && !pinching.value) runOnJS(applyTap)(e.x, e.y, transform.value);
    });
  const gesture = Gesture.Race(Gesture.Simultaneous(pinch, pan), tap);
  const animatedStyle = useAnimatedStyle(() => ({transform: [{translateX: transform.value.x}, {translateY: transform.value.y}, {scale: transform.value.scale}]}));
  const controlsStyle = useAnimatedStyle(() => {
    if (!rect || transform.value.scale > 1) return {bottom: 8};
    return {bottom: Math.max(8, Math.min(viewport.height - rect.y - rect.height + 8, viewport.height - controlHeight.value - 8))};
  });
  const changeZoom = (factor: number) => {
    if (!rect) return;
    const center = {x: viewport.width / 2, y: viewport.height / 2};
    transform.value = focalZoom(transform.value, center, center, factor, viewport, rect, controlHeight.value + 16);
  };

  return <Modal visible animationType="fade" transparent={false} presentationStyle="fullScreen" onRequestClose={close}>
    <GestureHandlerRootView style={styles.full}>
      <SafeAreaView style={styles.full}>
        <View style={styles.full}>
        <GestureDetector gesture={gesture}>
          <View style={styles.viewport} onLayout={e => {const {width, height} = e.nativeEvent.layout; setViewport({width, height});}} collapsable={false}>
            {rect ? <Animated.View pointerEvents="none" style={[styles.imageLayer, {left: rect.x, top: rect.y, width: rect.width, height: rect.height}, animatedStyle]}>
              <Image source={{uri}} resizeMode="stretch" style={StyleSheet.absoluteFill}/>
              {hideDetected && masks.map(({index, box}) => (
                <View key={index} style={[styles.detectionMask, {left: box.x, top: box.y, width: box.width, height: box.height}]} />
              ))}
              <DetectionDiagnosticLayer
                width={rect.width}
                height={rect.height}
                rawDetections={rawDetections}
                diagnostics={diagnostics}
                showRawBoxes={showRawBoxes}
                showRowDiagnostics={showRowDiagnostics}
              />
              <DetectionMarkerLayer detections={history.present} width={rect.width} height={rect.height} cameraPitch={cameraPitch} frame={frame} layoutMode={layoutMode}/>
            </Animated.View> : <View style={styles.loading}>{error ? <Text style={styles.white}>Não foi possível abrir a imagem.</Text> : <ActivityIndicator color="#fff"/>}</View>}
          </View>
        </GestureDetector>
        <Animated.View style={[styles.bottomControls, controlsStyle]} pointerEvents="box-none" onLayout={e => {controlHeight.value = e.nativeEvent.layout.height;}}>
          {tool === 'add' && <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.classBar} contentContainerStyle={styles.classContent}>
            {classes.map(cls => <Pressable key={cls.label} accessibilityRole="button" accessibilityState={{selected: selected?.label === cls.label}} accessibilityLabel={`Adicionar ${classDisplayName(cls.label)}`} onPress={() => setSelected(cls)} style={[styles.classChip, selected?.label === cls.label && styles.toolActive]}>
              <View style={[styles.dot, {backgroundColor: markerColor(cls.label)}]}/><Text style={styles.white}>{classDisplayName(cls.label)}</Text>
            </Pressable>)}
          </ScrollView>}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.classBar} contentContainerStyle={styles.classContent}>
            {[...scoreboardLabels].map(label => <View key={label} style={styles.classChip}><View style={[styles.dot, {backgroundColor: markerColor(label)}]}/><Text style={styles.white}>{classDisplayName(label)}: {counts[label] ?? 0}</Text></View>)}
          </ScrollView>
          <View style={styles.toolbar}>
            <ToolButton glyph="✋" label="Navegar" active={tool === 'navigate'} onPress={() => setTool('navigate')}/>
            <ToolButton glyph="⌫" label="Excluir detecção" active={tool === 'remove'} onPress={() => setTool('remove')}/>
            <ToolButton glyph="⊕" label="Adicionar por classe" active={tool === 'add'} disabled={!classes.length} onPress={() => {setSelected(null); setTool('add');}}/>
            <ToolButton glyph="↶" label="Desfazer alteração" disabled={!history.past.length} onPress={() => dispatch({type: 'undo'})}/>
            <ToolButton glyph="↷" label="Refazer alteração" disabled={!history.future.length} onPress={() => dispatch({type: 'redo'})}/>
          </View>
          <View style={styles.toolbar}>
            <ToolButton glyph="▧" label={hideDetected ? 'Mostrar áreas detectadas pela IA' : 'Ocultar áreas detectadas pela IA'} active={hideDetected} disabled={!hideDetected && masks.length === 0} onPress={() => setHideDetected(value => !value)}/>
            <ToolButton glyph="−" label="Diminuir zoom" disabled={!rect} onPress={() => changeZoom(1 / 1.5)}/>
            <ToolButton glyph="+" label="Aumentar zoom" disabled={!rect} onPress={() => changeZoom(1.5)}/>
            <ToolButton glyph="×" label="Sair sem salvar" onPress={close}/>
            <ToolButton glyph="✓" label="Salvar e sair" disabled={!rect} onPress={() => onSave(history.present)}/>
          </View>
        </Animated.View>
        </View>
      </SafeAreaView>
    </GestureHandlerRootView>
  </Modal>;
}

const styles = StyleSheet.create({
  full: {flex: 1, backgroundColor: '#000'},
  preview: {width: '100%', aspectRatio: 1, backgroundColor: '#000', overflow: 'hidden', borderRadius: 8},
  viewport: {flex: 1, backgroundColor: '#000', overflow: 'hidden'},
  imageLayer: {position: 'absolute'},
  detectionMask: {position: 'absolute', backgroundColor: '#0f172a'},
  loading: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  bottomControls: {position: 'absolute', left: 12, right: 12, gap: 6},
  classBar: {flexGrow: 0, backgroundColor: 'rgba(15,23,42,0.78)', borderRadius: 12},
  classContent: {padding: 5, gap: 6},
  classChip: {flexDirection: 'row', alignItems: 'center', gap: 6, padding: 8, borderRadius: 9},
  dot: {width: 8, height: 8, borderRadius: 4},
  toolbar: {flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'center', backgroundColor: 'rgba(15,23,42,0.78)', borderRadius: 14, padding: 4},
  tool: {minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10, borderWidth: 1, borderColor: 'transparent'},
  toolActive: {backgroundColor: 'rgba(13,110,253,0.45)', borderWidth: 1, borderColor: '#60a5fa'},
  disabled: {opacity: 0.3},
  glyph: {fontSize: 26, fontWeight: '600', color: '#fff'},
  white: {color: '#fff', fontSize: 14},
});
