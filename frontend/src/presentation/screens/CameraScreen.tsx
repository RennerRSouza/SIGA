import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, StyleSheet, Text, View } from 'react-native';
import { captureNativePhoto, pickImage } from '../../core/gallery/pickImage';
import { theme } from '../../core/theme';
import { AnalysisOptionsBar } from '../components/AnalysisOptionsBar';
import { PrimaryButton } from '../components/PrimaryButton';
import { useAppLocation } from '../hooks/useAppLocation';
import { RootStackParamList } from '../navigation/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Camera'>;

export function CameraScreen({ navigation, route }: Props) {
  const currentLocation = useAppLocation();
  const cameFromGallery = Boolean(route.params?.initialImageUri);

  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const hasAutoLaunchedRef = useRef(false);
  const [foto, setFoto] = useState(() => route.params?.initialImageUri
    ? {uri: route.params.initialImageUri, recebidaEm: route.params.imagemRecebidaEm ?? Date.now()}
    : null);
  const previewImage = foto?.uri;

  const abrirCameraNativa = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);

    try {
      const uri = await captureNativePhoto();
      if (uri) {
        setFoto({uri, recebidaEm: Date.now()});
      }
    } catch (e) {
      Alert.alert('Erro ao capturar', e instanceof Error ? e.message : String(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!cameFromGallery && !hasAutoLaunchedRef.current) {
      hasAutoLaunchedRef.current = true;
      abrirCameraNativa();
    }
  }, [abrirCameraNativa, cameFromGallery]);

  const galeria = async () => {
    try {
      const uri = await pickImage();
      if (uri) {
        setFoto({uri, recebidaEm: Date.now()});
      }
    } catch (e) {
      Alert.alert('Erro', e instanceof Error ? e.message : String(e));
    }
  };

  const descartarFoto = () => {
    if (cameFromGallery) {
      navigation.goBack();
      return;
    }
    abrirCameraNativa();
  };

  const analisarFoto = () => {
    if (foto) {
      navigation.navigate('Resultado', {
        imageUri: foto.uri,
        imagemRecebidaEm: foto.recebidaEm,
        tarefa: route.params?.tarefa,
        cameraPitch: null,
        cameraRoll: null,
        latitude: currentLocation.latitude,
        longitude: currentLocation.longitude,
        endereco: currentLocation.endereco,
      });
    }
  };

  // TELA DE PRÉ-VISUALIZAÇÃO (TSK-08)
  if (previewImage) {
    return (
      <View style={styles.previewContainer}>
        <Image source={{ uri: previewImage }} style={styles.previewImage} resizeMode="contain" />
        <View style={styles.previewModeBar}>
          <AnalysisOptionsBar variant="dark" />
        </View>
        <View style={styles.bar}>
          <PrimaryButton
            label={cameFromGallery ? 'Voltar' : 'Nova foto'}
            onPress={descartarFoto}
            variant="ghost"
            disabled={busy}
          />
          <PrimaryButton label="Analisar Imagem" onPress={analisarFoto} disabled={busy} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.center}>
      {busy && <ActivityIndicator size="large" color={theme.colors.primary} />}
      <Text style={styles.text}>Tire uma foto usando a câmera do aparelho ou escolha da galeria.</Text>
      <PrimaryButton label={busy ? 'Abrindo câmera...' : 'Abrir câmera'} onPress={abrirCameraNativa} disabled={busy} />
      <PrimaryButton label="Escolher da galeria" onPress={galeria} variant="ghost" disabled={busy} />
      <PrimaryButton label="Voltar" onPress={() => navigation.goBack()} variant="ghost" disabled={busy} />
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
  },
});
