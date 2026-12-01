import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, {useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useDevAnalysisOptions } from '../../core/ai/devLabConfig';
import { CLASS_NAMES } from '../../core/ai/modelConfig';
import { container } from '../../core/di/container';
import { theme } from '../../core/theme';
import {
  estaDentroHorarioPermitido,
  formatarJanelaHorario,
} from '../../data/datasources/AppConfigDataSource';
import { DetectionEditor, DetectionPreview } from '../components/DetectionEditor';
import { PlacarDeteccoes } from '../components/PlacarDeteccoes';
import { PrimaryButton } from '../components/PrimaryButton';
import { useContagemFlow } from '../hooks/useContagemFlow';
import { RootStackParamList } from '../navigation/types';
import {DENSITY_LABELS, MODEL_LABELS} from '../utils/analysisLabels';

type Props = NativeStackScreenProps<RootStackParamList, 'Resultado'>;

export function ResultScreen({ route, navigation }: Props) {
  const { imageUri, cameraPitch, cameraRoll, latitude, longitude, endereco, tarefa } = route.params;
  const [devOptions] = useDevAnalysisOptions();
  const [editorOpen, setEditorOpen] = useState(false);
  const [showMarkers, setShowMarkers] = useState(true);

  const {
    state,
    confirmado,
    salvar,
    saving,
    justificativa,
    setJustificativa,
    divergenciaPercentual,
    exigeJustificativa,
    excedeLimiteManual,
    foraDoHorario,
    regra,
    detections,
    aplicarDeteccoes,
    porClasseConfirmada,
  } = useContagemFlow(imageUri, cameraPitch);

  const onSalvar = async () => {
    if (!estaDentroHorarioPermitido(regra)) {
      Alert.alert(
        'Fora do Horário Permitido',
        `A regra operacional vigente permite registros apenas no horário: ${formatarJanelaHorario(regra)}.`,
      );
      return;
    }

    if (excedeLimiteManual) {
      Alert.alert(
        'Limite de Edição Excedido',
        `O ajuste manual foi de ${divergenciaPercentual.toFixed(1)}%, ultrapassando o limite máximo de ${regra.limiteEdicaoManualPct}% com trava ativa.`,
      );
      return;
    }

    if (exigeJustificativa && !justificativa.trim()) {
      Alert.alert(
        'Justificativa Obrigatória',
        `O ajuste manual foi de ${divergenciaPercentual.toFixed(1)}%, excedendo a margem para auditoria de ${regra.toleranciaErroIaPct}%. Por favor, descreva o motivo da alteração antes de salvar.`,
      );
      return;
    }

    try {
      await salvar(cameraPitch, cameraRoll, latitude, longitude, endereco, tarefa);
      const syncRes = container.repo.ultimoResultadoSync;
      if (syncRes && !syncRes.sucesso) {
        const detalhe =
          syncRes.statusCode === 403 && syncRes.status === 'PENDENTE'
            ? 'Este dispositivo está PENDENTE de homologação. Aprove em /dispositivos/ no Web Admin e toque em "Sincronizar Pendentes" no Histórico.'
            : syncRes.mensagem || 'Servidor indisponível no momento.';
        Alert.alert(
          'Salvo localmente (Pendente)',
          detalhe,
          [{ text: 'Ir para o Histórico', onPress: () => navigation.replace('Historico') }],
        );
        return;
      }
      navigation.replace('Historico');
    } catch (e) {
      Alert.alert('Não foi possível salvar', String(e));
    }
  };

  if (state.status === 'processing') {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
        <Text style={styles.muted}>Analisando imagem...</Text>
      </View>
    );
  }

  if (state.status === 'error') {
    return (
      <View style={styles.center}>
        <Text style={styles.error}>{state.message}</Text>
        <PrimaryButton label="Voltar" onPress={() => navigation.goBack()} />
      </View>
    );
  }

  const { resultado } = state;
  const houveAlteracao = divergenciaPercentual > 0;
  const classesEditor = CLASS_NAMES.map((label, classId) => ({label, classId})).filter(
    c => c.label !== 'table_joint',
  );
  const methodActive = resultado.method ?? devOptions.method;
  const density =
    methodActive === 'sahi'
      ? resultado.sahiMode ?? devOptions.sahi.mode
      : 'standard';

  return (
    <GestureHandlerRootView style={styles.containerFlex}>
      <ScrollView contentContainerStyle={styles.content}>
        {tarefa && <Text style={styles.muted}>{tarefa.etapa} · {tarefa.titulo}</Text>}

        <Text style={styles.muted}>
          {MODEL_LABELS[resultado.modelKey ?? devOptions.modelKey]} · Densidade {DENSITY_LABELS[density].toLowerCase()}
        </Text>
        <View style={styles.imageWrapper}>
          <DetectionPreview
            uri={imageUri}
            detections={detections}
            cameraPitch={cameraPitch}
            frame={resultado.frame}
            layoutMode={devOptions.markerLayoutMode}
            showMarkers={showMarkers}
            onOpen={() => setEditorOpen(true)}
          />
        </View>
        <View style={styles.markerControl}>
          <Text style={styles.muted}>Mostrar marcadores</Text>
          <Switch accessibilityLabel="Mostrar marcadores" value={showMarkers} onValueChange={setShowMarkers} />
        </View>
        <Text style={styles.muted}>
          Toque na imagem para revisar as detecções.
        </Text>
        {editorOpen && (
          <DetectionEditor
            uri={imageUri}
            detections={detections}
            aiDetections={resultado.detections}
            cameraPitch={cameraPitch}
            frame={resultado.frame}
            layoutMode={devOptions.markerLayoutMode}
            classes={classesEditor}
            onCancel={() => setEditorOpen(false)}
            onSave={next => {
              aplicarDeteccoes(next);
              setEditorOpen(false);
            }}
          />
        )}

        {foraDoHorario && (
          <View style={[styles.cardAlerta, styles.bordaPerigo]}>
            <Text style={[styles.tituloAlerta, { color: theme.colors.danger }]}>
              Fora do horário operacional permitido
            </Text>
            <Text style={styles.subtituloAlerta}>
              Janela vigente (Regra v{regra.versao}): {formatarJanelaHorario(regra)}
            </Text>
          </View>
        )}

        {houveAlteracao && (
          <View
            style={[
              styles.cardAlerta,
              exigeJustificativa || excedeLimiteManual ? styles.bordaPerigo : styles.bordaAviso,
            ]}>
            <Text
              style={[
                styles.tituloAlerta,
                {
                  color:
                    exigeJustificativa || excedeLimiteManual
                      ? theme.colors.danger
                      : theme.colors.text,
                },
              ]}>
              Maior ajuste por classe: {divergenciaPercentual.toFixed(1)}%
              {excedeLimiteManual
                ? ` (Excede limite máximo de ${regra.limiteEdicaoManualPct}% — envio bloqueado)`
                : exigeJustificativa
                  ? ` (Excede margem para auditoria de ${regra.toleranciaErroIaPct}%)`
                  : ''}
            </Text>

            {exigeJustificativa && !excedeLimiteManual && (
              <Text style={styles.subtituloAlerta}>
                * O SIGA Web Admin exige uma justificativa para auditoria desta contagem.
              </Text>
            )}

            <TextInput
              style={[
                styles.input,
                exigeJustificativa && !justificativa.trim() && styles.inputInvalido,
              ]}
              placeholder="Ex: Peças sobrepostas na pilha, baixa iluminação..."
              placeholderTextColor={theme.colors.muted}
              multiline
              numberOfLines={3}
              value={justificativa}
              onChangeText={setJustificativa}
            />
          </View>
        )}

        <PrimaryButton
          label={saving ? 'Salvando...' : 'Salvar contagem'}
          onPress={onSalvar}
          disabled={saving}
        />
        <PlacarDeteccoes
          resultado={{
            ...resultado,
            total: confirmado,
            porClasse: {
              ...Object.fromEntries(Object.keys(resultado.porClasse).map(label => [label, 0])),
              ...porClasseConfirmada,
            },
          }}
        />
      </ScrollView>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  markerControl: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'},
  containerFlex: { flex: 1 },
  content: { padding: theme.spacing.md, gap: theme.spacing.md, paddingBottom: 40 },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: theme.spacing.md,
    padding: theme.spacing.lg,
  },
  imageWrapper: {
    position: 'relative',
    width: '100%',
    marginBottom: theme.spacing.md,
  },
  muted: { color: theme.colors.muted, fontSize: 14 },
  error: { color: theme.colors.danger, textAlign: 'center' },
  cardAlerta: {
    backgroundColor: theme.colors.surface,
    padding: theme.spacing.md,
    borderRadius: theme.radius.md,
    borderWidth: 1.5,
    gap: theme.spacing.sm,
  },
  bordaAviso: { borderColor: theme.colors.warning },
  bordaPerigo: { borderColor: theme.colors.danger },
  tituloAlerta: { fontSize: 15, fontWeight: '700' },
  subtituloAlerta: { fontSize: 13, color: theme.colors.danger },
  input: {
    backgroundColor: theme.colors.background,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.sm,
    color: theme.colors.text,
    fontSize: 14,
    textAlignVertical: 'top',
  },
  inputInvalido: {
    borderColor: theme.colors.danger,
  },
});
