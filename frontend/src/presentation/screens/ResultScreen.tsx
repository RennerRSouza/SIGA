import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { container } from '../../core/di/container';
import { MODEL_CATALOG, useDevAnalysisOptions } from '../../core/ai/devLabConfig';
import { theme } from '../../core/theme';
import { formatarJanelaHorario } from '../../data/datasources/AppConfigDataSource';
import { DetectionOverlay } from '../components/DetectionOverlay';
import { DevLabControls } from '../components/DevLabControls';
import { PlacarDeteccoes } from '../components/PlacarDeteccoes';
import { PrimaryButton } from '../components/PrimaryButton';
import { useContagemFlow } from '../hooks/useContagemFlow';
import { RootStackParamList } from '../navigation/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Resultado'>;

export function ResultScreen({ route, navigation }: Props) {
  const { imageUri, cameraPitch, cameraRoll, latitude, longitude, endereco } = route.params;
  const {
    state,
    confirmado,
    ajustar,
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
    adicionarMarcador,
    removerMarcador,
    reanalisar,
  } = useContagemFlow(imageUri, cameraPitch);
  const [devOptions, updateDevOptions] = useDevAnalysisOptions();
  const [showLabDrawer, setShowLabDrawer] = useState(false);

  const onSalvar = async () => {
    if (foraDoHorario) {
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
      await salvar(cameraPitch, cameraRoll, latitude, longitude, endereco);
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
  const houveAlteracao = confirmado !== resultado.total;

  return (
    <GestureHandlerRootView style={styles.containerFlex}>
      <ScrollView contentContainerStyle={styles.content}>
        {/* Barra de telemetria e alternância rápida do Dev Lab */}
        <View style={styles.labBar}>
          <View style={styles.labMeta}>
            <Text style={styles.labMetaTitle}>
              {MODEL_CATALOG[resultado.modelKey ?? devOptions.modelKey].shortLabel} •{' '}
              {(resultado.method ?? devOptions.method).toUpperCase()}
              {resultado.tileCount && resultado.tileCount > 1 ? ` (${resultado.tileCount} passes)` : ''}
            </Text>
            <Text style={styles.labMetaSub}>
              IA: {resultado.inferenceMs ?? resultado.duracaoMs} ms | Pós: {resultado.postprocessMs ?? 0} ms |{' '}
              Brutas: {resultado.rawDetections?.length ?? resultado.total} | Assumidas s/ IA:{' '}
              {resultado.assumedNoAiCount ?? 0}
            </Text>
          </View>
          <View style={styles.labActions}>
            <PrimaryButton
              label={devOptions.markerLayoutMode === 'zigzag' ? 'Zigzag' : 'Reta'}
              onPress={() =>
                updateDevOptions({
                  markerLayoutMode:
                    devOptions.markerLayoutMode === 'zigzag' ? 'straight' : 'zigzag',
                })
              }
              variant="ghost"
            />
            <PrimaryButton
              label={showLabDrawer ? 'Ocultar Lab' : 'Trocar IA/SAHI'}
              onPress={() => setShowLabDrawer(v => !v)}
              variant="ghost"
            />
          </View>
        </View>

        {showLabDrawer && (
          <View style={styles.labDrawer}>
            <DevLabControls options={devOptions} onChange={updateDevOptions} compact />
            <PrimaryButton
              label="Reanalisar esta imagem"
              onPress={() => reanalisar(devOptions)}
            />
          </View>
        )}

        {/* Contêiner da Imagem + Caixas + Placar */}
        <View style={styles.imageWrapper}>
          <DetectionOverlay 
            uri={imageUri} 
            detections={detections}
            rawDetections={resultado.rawDetections}
            diagnostics={resultado.diagnostics}
            showRawBoxes={devOptions.showRawBoxes}
            showRowDiagnostics={devOptions.showRowDiagnostics}
            layoutMode={devOptions.markerLayoutMode}
            onAdicionarMarcador={adicionarMarcador}
            onRemoverMarcador={removerMarcador}
            cameraPitch={cameraPitch} 
            cameraRoll={cameraRoll} 
          />
        </View>
        <Text style={styles.muted}>
          Toque em um número para removê-lo ou em uma área vazia para adicionar.
        </Text>
        <Text style={styles.label}>Ajuste manual da contagem total:</Text>
        <View style={styles.row}>
          <PrimaryButton label="−" onPress={() => ajustar(-1)} variant="ghost" />
          <Text style={styles.big}>{confirmado}</Text>
          <PrimaryButton label="+" onPress={() => ajustar(1)} variant="ghost" />
        </View>

        {/* Bloco de Horário Operacional */}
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

        {/* Bloco de Divergência e Justificativa */}
        {houveAlteracao && (
          <View
            style={[
              styles.cardAlerta,
              exigeJustificativa || excedeLimiteManual ? styles.bordaPerigo : styles.bordaAviso,
            ]}>
            <Text
              style={[
                styles.tituloAlerta,
                { color: exigeJustificativa || excedeLimiteManual ? theme.colors.danger : theme.colors.text },
              ]}>
              Ajuste manual: {divergenciaPercentual.toFixed(1)}%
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
        <PlacarDeteccoes resultado={resultado} />
        
      </ScrollView>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  containerFlex: { flex: 1 },
  content: { padding: theme.spacing.md, gap: theme.spacing.md, paddingBottom: 40 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: theme.spacing.md, padding: theme.spacing.lg },
  imageWrapper: {
    position: 'relative',
    width: '100%',
    marginBottom: theme.spacing.md,
  },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: theme.colors.surface, borderRadius: theme.radius.md, paddingHorizontal: theme.spacing.sm },
  label: { color: theme.colors.text, fontSize: theme.font.body, fontWeight: '600' },
  muted: { color: theme.colors.muted, fontSize: 14 },
  error: { color: theme.colors.danger, textAlign: 'center' },
  big: { color: theme.colors.text, fontSize: theme.font.big, fontWeight: '700' },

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
  labBar: {
    backgroundColor: '#0F172A',
    borderRadius: 10,
    padding: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  labMeta: {
    flex: 1,
  },
  labMetaTitle: {
    color: '#F8FAFC',
    fontSize: 13,
    fontWeight: '700',
  },
  labMetaSub: {
    color: '#94A3B8',
    fontSize: 11,
    marginTop: 2,
  },
  labDrawer: {
    gap: 8,
  },
  labActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
});