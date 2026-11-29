import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import { Alert, Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Camera, useCameraDevice, useCameraPermission, usePhotoOutput } from 'react-native-vision-camera';
import { SahiMode, useDevAnalysisOptions } from '../../core/ai/devLabConfig';
import { pickImage } from '../../core/gallery/pickImage';
import { theme } from '../../core/theme';
import { PrimaryButton } from '../components/PrimaryButton';
import { useAppLocation } from '../hooks/useAppLocation';
import { useCameraAngle } from '../hooks/useCameraAngle';
import { RootStackParamList } from '../navigation/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Camera'>;

export function CameraScreen({ navigation }: Props) {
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
        cameraPitch: capturedAngle.pitch,
        cameraRoll: capturedAngle.roll,
        latitude: currentLocation.latitude,
        longitude: currentLocation.longitude,
        endereco: currentLocation.endereco,
      });
    }
  };

  const selectPreviewMode = (label: 'standard' | SahiMode) => {
    if (label === 'standard') {
      updateDevOptions({ method: 'standard' });
      return;
    }
    const grid =
      label === '3x3'
        ? { gridRows: 3 as const, gridCols: 3 as const }
        : label === 'top3x2'
          ? { gridRows: 3 as const, gridCols: 2 as const }
          : { gridRows: 2 as const, gridCols: 2 as const };
    updateDevOptions({
      method: 'sahi',
      sahi: { ...devOptions.sahi, mode: label, ...grid },
    });
  };

  // TELA DE PRÉ-VISUALIZAÇÃO (TSK-08)
  if (previewImage) {
    const activeKey = devOptions.method === 'standard' ? 'standard' : devOptions.sahi.mode;
    const methodChips: Array<{ key: 'standard' | SahiMode; title: string }> = [
      { key: 'standard', title: 'Std' },
      { key: '2x2', title: '2×2' },
      { key: 'top3x2', title: 'Topo 3×2' },
      { key: '3x3', title: '3×3' },
    ];
    return (
      <View style={styles.previewContainer}>
        <Image source={{ uri: previewImage }} style={styles.previewImage} resizeMode="contain" />
        <View style={styles.previewModeBar}>
          {methodChips.map(chip => {
            const active = activeKey === chip.key;
            return (
              <TouchableOpacity
                key={chip.key}
                style={[styles.modeChip, active && styles.modeChipActive]}
                onPress={() => selectPreviewMode(chip.key)}
                activeOpacity={0.8}>
                <Text style={[styles.modeChipText, active && styles.modeChipTextActive]}>
                  {chip.title}
                </Text>
              </TouchableOpacity>
            );
          })}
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
    flexDirection: 'row',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderRadius: 10,
    padding: 6,
  },
  modeChip: {
    flex: 1,
    paddingVertical: 7,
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
