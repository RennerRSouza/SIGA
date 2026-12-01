import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import { Alert, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Camera, useCameraDevice, useCameraPermission, usePhotoOutput } from 'react-native-vision-camera';
import {useDevAnalysisOptions} from '../../core/ai/devLabConfig';
import { pickImage } from '../../core/gallery/pickImage';
import { theme } from '../../core/theme';
import { PrimaryButton } from '../components/PrimaryButton';
import { useAppLocation } from '../hooks/useAppLocation';
import { useCameraAngle } from '../hooks/useCameraAngle';
import { RootStackParamList } from '../navigation/types';
import {DENSITY_LABELS, MODEL_LABELS} from '../utils/analysisLabels';

type Props = NativeStackScreenProps<RootStackParamList, 'Camera'>;

export function CameraScreen({ navigation, route }: Props) {
  const { hasPermission, requestPermission } = useCameraPermission();
  const device = useCameraDevice('back');
  const photoOutput = usePhotoOutput({});

  const angleRef = useCameraAngle();
  const currentLocation = useAppLocation();
  const [devOptions, updateDevOptions] = useDevAnalysisOptions();

  const [busy, setBusy] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [capturedAngle, setCapturedAngle] = useState<{ pitch: number | null; roll: number | null }>({
    pitch: null,
    roll: null,
  });

  useEffect(() => {
    if (!hasPermission) {
      requestPermission();
    }
  }, [hasPermission, requestPermission]);

  const capturar = async () => {
    if (busy) return;
    setBusy(true);

    try {
      const { pitch, roll } = angleRef.current;
      setCapturedAngle({ pitch, roll });

      const foto = await photoOutput.capturePhotoToFile(
        {
          flashMode: 'off',
          enableShutterSound: false,
        },
        {},
      );

      setPreviewImage(`file://${foto.filePath}`);
    } catch (e) {
      Alert.alert('Erro ao capturar', String(e));
    } finally {
      setBusy(false);
    }
  };

  const galeria = async () => {
    try {
      const uri = await pickImage();
      if (uri) {
        setCapturedAngle({ pitch: null, roll: null });
        setPreviewImage(uri);
      }
    } catch (e) {
      Alert.alert('Erro', String(e));
    }
  };

  const descartarFoto = () => {
    setPreviewImage(null);
    setCapturedAngle({ pitch: null, roll: null });
  };

  const analisarFoto = () => {
    if (previewImage) {
      navigation.navigate('Resultado', {
        imageUri: previewImage,
        tarefa: route.params?.tarefa,
        cameraPitch: capturedAngle.pitch,
        cameraRoll: capturedAngle.roll,
        latitude: currentLocation.latitude,
        longitude: currentLocation.longitude,
        endereco: currentLocation.endereco,
      });
    }
  };

  const selectPreviewMode = (label: 'standard' | '2x2' | 'top3x2') => {
    if (label === 'standard') {
      updateDevOptions({ method: 'standard' });
      return;
    }
    const grid = label === 'top3x2'
      ? {gridRows: 3 as const, gridCols: 2 as const}
      : {gridRows: 2 as const, gridCols: 2 as const};
    updateDevOptions({
      method: 'sahi',
      sahi: { ...devOptions.sahi, mode: label, ...grid },
    });
  };

  // TELA DE PRÉ-VISUALIZAÇÃO (TSK-08)
  if (previewImage) {
    const activeKey = devOptions.method === 'standard' ? 'standard' : devOptions.sahi.mode;
    const densityOptions = ['standard', '2x2', 'top3x2'] as const;
    return (
      <View style={styles.previewContainer}>
        <Image source={{ uri: previewImage }} style={styles.previewImage} resizeMode="contain" />
        <View style={styles.previewModeBar}>
          <View style={styles.optionRow}>
            <Text style={styles.optionLabel}>Modelo</Text>
            <View style={styles.optionChips}>
              {(['yolo26s', 'yolo26n'] as const).map(key => {
                const active = devOptions.modelKey === key;
                return (
                  <TouchableOpacity
                    key={key}
                    accessibilityRole="button"
                    accessibilityState={{selected: active}}
                    style={[styles.modeChip, active && styles.modeChipActive]}
                    onPress={() => updateDevOptions({modelKey: key})}
                    activeOpacity={0.8}>
                    <Text style={[styles.modeChipText, active && styles.modeChipTextActive]}>
                      {MODEL_LABELS[key]}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
          <View style={styles.optionRow}>
            <Text style={styles.optionLabel}>Densidade de objetos</Text>
            <View style={styles.optionChips}>
              {densityOptions.map(key => {
                const active = activeKey === key;
                return (
                  <TouchableOpacity
                    key={key}
                    accessibilityRole="button"
                    accessibilityState={{selected: active}}
                    style={[styles.modeChip, active && styles.modeChipActive]}
                    onPress={() => selectPreviewMode(key)}
                    activeOpacity={0.8}>
                    <Text style={[styles.modeChipText, active && styles.modeChipTextActive]}>
                      {DENSITY_LABELS[key]}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>
        </View>
        <View style={styles.bar}>
          <PrimaryButton label="Descartar" onPress={descartarFoto} variant="ghost" />
          <PrimaryButton label="Analisar Imagem" onPress={analisarFoto} />
        </View>
      </View>
    );
  }

  if (!hasPermission) {
    return (
      <View style={styles.center}>
        <Text style={styles.text}>Precisamos da câmera para contar objetos.</Text>
        <PrimaryButton label="Permitir câmera" onPress={requestPermission} />
        <PrimaryButton label="Escolher da galeria" onPress={galeria} variant="ghost" />
      </View>
    );
  }
  if (!device) {
    return (
      <View style={styles.center}>
        <Text style={styles.text}>Nenhuma câmera disponível.</Text>
        <PrimaryButton label="Escolher da galeria" onPress={galeria} />
      </View>
    );
  }

  // TELA DA CÂMERA
  return (
    <View style={styles.flex}>
      <Camera style={styles.flex} device={device} isActive outputs={[photoOutput]} />
      <View style={styles.bar}>
        <PrimaryButton label="Galeria" onPress={galeria} variant="ghost" />
        <PrimaryButton label={busy ? '...' : 'Capturar'} onPress={capturar} disabled={busy} />
        <PrimaryButton label="Histórico" onPress={() => navigation.navigate('Historico')} variant="ghost" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, justifyContent: 'center', padding: theme.spacing.lg, gap: theme.spacing.md },
  text: { color: theme.colors.text, fontSize: theme.font.body, textAlign: 'center' },
  bar: {
    position: 'absolute',
    bottom: theme.spacing.lg,
    left: theme.spacing.md,
    right: theme.spacing.md,
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(255, 255, 255, 0.8)',
    borderRadius: 8,
    padding: 8,
  },
  previewContainer: { flex: 1, backgroundColor: '#000' },
  previewImage: { flex: 1, width: '100%' },
  previewModeBar: {
    position: 'absolute',
    bottom: 84,
    left: theme.spacing.md,
    right: theme.spacing.md,
    gap: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderRadius: 10,
    padding: 8,
  },
  optionRow: {flexDirection: 'row', alignItems: 'center', gap: 6},
  optionLabel: {color: '#CBD5E1', fontSize: 11, fontWeight: '700', width: 68},
  optionChips: {flex: 1, flexDirection: 'row', gap: 6},
  modeChip: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 7,
    alignItems: 'center',
    backgroundColor: '#1E293B',
  },
  modeChipActive: {
    backgroundColor: '#2563EB',
  },
  modeChipText: { color: '#CBD5E1', fontSize: 12, fontWeight: '700' },
  modeChipTextActive: { color: '#FFFFFF' },
});
