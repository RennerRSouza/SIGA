import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity, View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import {captureRef, releaseCapture} from 'react-native-view-shot';
import { GradilCountMode, useDevAnalysisOptions } from '../../core/ai/devLabConfig';
import {ANALYSIS_OBJECTS, AnalysisObject, companyAnalysisObjects, filtrarObjetos} from '../../core/ai/analysisCatalog';
import {finalizePerfReportWithMarkers, nowMs} from '../../core/ai/perfTelemetry';
import { container } from '../../core/di/container';
import { theme } from '../../core/theme';
import {
  estaDentroHorarioPermitido,
  formatarJanelaHorario,
} from '../../data/datasources/AppConfigDataSource';
import { AnalysisOptionsBar } from '../components/AnalysisOptionsBar';
import { DetectionEditor, DetectionPreview } from '../components/DetectionEditor';
import { buildMarkerColorMap } from '../components/DetectionMarkerLayer';
import { GradilGuideLineModal } from '../components/GradilGuideLineModal';
import { PlacarDeteccoes } from '../components/PlacarDeteccoes';
import { PrimaryButton } from '../components/PrimaryButton';
import { useContagemFlow } from '../hooks/useContagemFlow';
import { RootStackParamList } from '../navigation/types';
import {DENSITY_LABELS, MODEL_LABELS} from '../utils/analysisLabels';

type Props = NativeStackScreenProps<RootStackParamList, 'Resultado'>;

export function ResultScreen({ route, navigation }: Props) {
  const { imageUri, imagemRecebidaEm, cameraRoll, latitude, longitude, endereco, tarefa } = route.params;
  const [devOptions] = useDevAnalysisOptions();
  const [editorOpen, setEditorOpen] = useState(false);
  const [showMarkers, setShowMarkers] = useState(true);
  const [markerScale, setMarkerScale] = useState(1);
  const photoRef = useRef<React.ComponentRef<typeof View>>(null);
  const [loadedPhoto, setLoadedPhoto] = useState<string | null>(null);
  const capturing = useRef(false);
  const [catalogo, setCatalogo] = useState<AnalysisObject[] | null>(null);
  const [falhaCatalogo, setFalhaCatalogo] = useState('');
  const [busca, setBusca] = useState('');
  const [manuais, setManuais] = useState<string[]>([]);
  const [quantidades, setQuantidades] = useState<Record<string, number>>({});
  const temManual = Object.values(quantidades).some(q => q > 0);
  const [selecionados, setSelecionados] = useState<AnalysisObject[]>([]);
  const [objetosConfirmados, setObjetosConfirmados] = useState<AnalysisObject[] | null>(null);
  const [escopo, setEscopo] = useState('livre');
  const [gradilMode, setGradilMode] = useState<GradilCountMode>('auto');
  const [guideLineOpen, setGuideLineOpen] = useState(false);
  const autoOpenedGuideRef = useRef(false);

  useEffect(() => {
    let ativo = true;
    (async () => {
      const cfg = await container.configDs.carregarConfig();
      const ativos = cfg.escopo ? await container.syncApi.listarAtivosDetectaveis(cfg.escopo) : undefined;
      const classes = ativos ? companyAnalysisObjects(ativos.filter(a => !a.somente_manual)) : ANALYSIS_OBJECTS;
      if (ativo) setManuais(ativos?.filter(a => a.somente_manual).map(a => a.nome_classe) ?? []);
      if (ativo) {
        setEscopo(cfg.escopo ?? 'livre');
        setCatalogo(classes);
      }
    })().catch(error => {
      if (ativo) setFalhaCatalogo(String(error.message ?? error));
    });
    return () => { ativo = false; };
  }, []);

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
    aplicarContagemGradil,
    porClasseConfirmada,
  } = useContagemFlow(imageUri, undefined, objetosConfirmados, escopo, quantidades, gradilMode);

  const gradilConfirmado = Boolean(objetosConfirmados?.some(o => o.codigo === 'gradil'));

  useEffect(() => {
    if (
      gradilConfirmado &&
      gradilMode === 'guide_line' &&
      state.status === 'done' &&
      !autoOpenedGuideRef.current
    ) {
      autoOpenedGuideRef.current = true;
      setGuideLineOpen(true);
    }
  }, [gradilConfirmado, gradilMode, state.status]);

  const markerColorMap = useMemo(() => {
    const selectedLabels = (objetosConfirmados ?? []).map(item =>
      item.modelo === 'yolo' ? item.rotulo : item.codigo,
    );
    const resultLabels = state.status === 'done' ? Object.keys(state.resultado.porClasse) : [];
    const catalogLabels = (catalogo ?? []).map(item =>
      item.modelo === 'yolo' ? item.rotulo : item.codigo,
    );
    return buildMarkerColorMap([
      ...selectedLabels,
      ...resultLabels,
      ...detections.map(d => d.label),
      ...catalogLabels,
    ]);
  }, [objetosConfirmados, state, detections, catalogo]);

  const lastMarkerLayoutMsRef = useRef(0);
  const finalizedRunIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (state.status !== 'done' || !state.resultado.perf) return;
    const perf = state.resultado.perf;
    if (finalizedRunIdRef.current === perf.runId) return;

    const tRender0 = nowMs();
    let cancelled = false;
    let raf1: number | null = null;
    let raf2: number | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = () => {
      if (cancelled || finalizedRunIdRef.current === perf.runId) return;
      finalizedRunIdRef.current = perf.runId;
      finalizePerfReportWithMarkers(perf, lastMarkerLayoutMsRef.current, nowMs() - tRender0);
    };

    if (typeof requestAnimationFrame === 'function') {
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(finish);
      });
    } else {
      fallbackTimer = setTimeout(finish, 0);
    }

    return () => {
      cancelled = true;
      if (raf1 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf1);
      if (raf2 !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf2);
      if (fallbackTimer !== null) clearTimeout(fallbackTimer);
    };
  }, [state]);

  const alternarObjeto = (item: AnalysisObject) => {
    setSelecionados(prev =>
      prev.some(o => o.codigo === item.codigo)
        ? prev.filter(o => o.codigo !== item.codigo)
        : [...prev, item],
    );
  };

  const onSalvar = async () => {
    if (capturing.current) return;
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

    const photo = photoRef.current;
    if (!photo || loadedPhoto !== imageUri) {
      Alert.alert('Aguarde a foto carregar para salvar a contagem.');
      return;
    }
    capturing.current = true;
    let captured: string | undefined;
    try {
      if (detections.length > 0) captured = await captureRef(photo, {format: 'jpg', quality: 0.9, result: 'tmpfile'});
      await salvar(null, cameraRoll, latitude, longitude, endereco, tarefa, captured, imagemRecebidaEm);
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
    } finally {
      capturing.current = false;
      if (captured) releaseCapture(captured);
    }
  };

  if (!objetosConfirmados) {
    const visiveis = catalogo && filtrarObjetos(catalogo, busca);
    const buttonLabel = selecionados.length === 0
      ? (temManual ? 'Confirmar quantidades manuais' : 'Selecione ao menos 1 objeto')
      : selecionados.length === 1
        ? 'Analisar (1 objeto)'
        : `Analisar (${selecionados.length} objetos)`;
    return (
      <View style={styles.containerFlex}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.selectListContent}>
          <Text style={styles.selectTitle}>Quais objetos você quer contar?</Text>
          <Text style={styles.muted}>Selecione um ou mais objetos para exibir no resultado.</Text>
          <AnalysisOptionsBar variant="light" />
          {falhaCatalogo ? <Text style={styles.error}>{falhaCatalogo}</Text> :
            !catalogo ? <ActivityIndicator accessibilityLabel="Carregando ativos" /> :
            <>
              <TextInput
                accessibilityLabel="Buscar objeto"
                placeholder="Buscar por nome ou código"
                placeholderTextColor={theme.colors.muted}
                value={busca}
                onChangeText={setBusca}
                style={styles.searchInput}
              />
              {manuais.filter(nome => nome.toLowerCase().includes(busca.toLowerCase())).map(nome => (
                <View key={nome}>
                  <Text style={styles.selectRowText}>{nome} · quantidade manual</Text>
                  <TextInput keyboardType="number-pad" accessibilityLabel={`Quantidade manual de ${nome}`}
                    style={styles.input} value={String(quantidades[nome] || '')}
                    onChangeText={valor => {
                      if (/^\d{0,9}$/.test(valor)) setQuantidades(prev => ({...prev, [nome]: Number(valor)}));
                    }} />
                </View>
              ))}
              {selecionados.length > 0 && (
                <View style={styles.selectionSummary}>
                  <Text style={styles.selectionSummaryText} numberOfLines={2}>
                    {selecionados.length} selecionado(s): {selecionados.map(o => o.nome).join(', ')}
                  </Text>
                  <TouchableOpacity accessibilityRole="button" onPress={() => setSelecionados([])}>
                    <Text style={styles.clearLink}>Limpar</Text>
                  </TouchableOpacity>
                </View>
              )}
              {!visiveis?.length && !manuais.some(nome => nome.toLowerCase().includes(busca.toLowerCase())) && <Text style={styles.muted}>
                {catalogo.length ? 'Nenhum objeto corresponde à busca.' : 'A empresa ainda não tem ativos vinculados à IA.'}
              </Text>}
              {visiveis?.map((item, index) => {
                const checked = selecionados.some(o => o.codigo === item.codigo);
                return (
                  <TouchableOpacity
                    key={`${item.codigo}-${index}`}
                    accessibilityRole="checkbox"
                    accessibilityState={{checked}}
                    onPress={() => alternarObjeto(item)}
                    style={[styles.selectRow, checked && styles.selectRowActive]}>
                    <Text style={[styles.selectRowText, checked && styles.selectRowTextActive]}>{item.nome}</Text>
                    <View style={[styles.checkbox, checked && styles.checkboxChecked]}>
                      {checked && <Text style={styles.checkboxMark}>✓</Text>}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </>}
        </ScrollView>
        {(!!catalogo?.length || manuais.length > 0) && (
          <View style={styles.selectFooter}>
            {selecionados.some(o => o.codigo === 'gradil') && (
              <View style={styles.gradilModeBox}>
                <Text style={styles.gradilModeTitle}>Modo de contagem do Gradil (CV sem YOLO):</Text>
                <View style={styles.gradilModeRow}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityState={{selected: gradilMode === 'auto'}}
                    onPress={() => setGradilMode('auto')}
                    style={[styles.gradilModeBtn, gradilMode === 'auto' && styles.gradilModeBtnActive]}>
                    <Text style={[styles.gradilModeBtnText, gradilMode === 'auto' && styles.gradilModeBtnTextActive]}>
                      Automático
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityState={{selected: gradilMode === 'guide_line'}}
                    onPress={() => setGradilMode('guide_line')}
                    style={[styles.gradilModeBtn, gradilMode === 'guide_line' && styles.gradilModeBtnActive]}>
                    <Text style={[styles.gradilModeBtnText, gradilMode === 'guide_line' && styles.gradilModeBtnTextActive]}>
                      Risco / Linha-Guia
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
            <PrimaryButton
              label={buttonLabel}
              onPress={() => {
                autoOpenedGuideRef.current = false;
                setObjetosConfirmados([...selecionados]);
              }}
              disabled={selecionados.length === 0 && !temManual}
            />
          </View>
        )}
      </View>
    );
  }

  const nomesSelecionados = [...objetosConfirmados.map(item => item.nome),
    ...Object.keys(quantidades).filter(nome => quantidades[nome] > 0).map(nome => `${nome} (manual)`)].join(', ');
  const possuiYolo = objetosConfirmados.some(
    item => item.modelo !== 'efficientdet_lite2' && item.codigo !== 'gradil',
  );

  if (state.status === 'processing') {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
        <Text style={styles.muted}>Preparando a análise de {nomesSelecionados}…</Text>
      </View>
    );
  }

  if (state.status === 'error') {
    return (
      <View style={styles.center}>
        <Text style={styles.error}>{state.message}</Text>
        <PrimaryButton label="Escolher outros objetos" onPress={() => setObjetosConfirmados(null)} />
        <PrimaryButton label="Voltar" onPress={() => navigation.goBack()} />
      </View>
    );
  }

  const { resultado } = state;
  const houveAlteracao = divergenciaPercentual > 0;
  const classesEditor = (catalogo ?? []).map(item => ({
    label: item.modelo === 'yolo' ? item.rotulo : item.codigo,
    classId: item.indice ?? 0,
    name: item.nome,
  }));
  const methodActive = resultado.method ?? devOptions.method;
  const density =
    methodActive === 'sahi'
      ? resultado.sahiMode ?? devOptions.sahi.mode
      : 'standard';

  return (
    <GestureHandlerRootView style={styles.containerFlex}>
      <ScrollView contentContainerStyle={styles.content} removeClippedSubviews={false}>
        {tarefa && <Text style={styles.muted}>{tarefa.etapa} · {tarefa.titulo}</Text>}

        <Text style={styles.muted}>
          {nomesSelecionados}{possuiYolo ? ` · ${MODEL_LABELS[resultado.modelKey ?? devOptions.modelKey]} · Densidade ${DENSITY_LABELS[density].toLowerCase()}` : ''}
        </Text>
        <View style={styles.imageWrapper}>
          <DetectionPreview
            uri={imageUri}
            detections={detections}
            frame={resultado.frame}
            layoutMode={devOptions.markerLayoutMode}
            markerScale={markerScale}
            colorMap={markerColorMap}
            showMarkers={showMarkers}
            photoRef={photoRef}
            onPhotoLoad={() => setLoadedPhoto(imageUri)}
            onMarkerLayoutMeasured={ms => {
              lastMarkerLayoutMsRef.current = ms;
            }}
            onOpen={() => setEditorOpen(true)}
          />
        </View>
        <View style={styles.markerControl}>
          <Text style={styles.muted}>Mostrar marcadores</Text>
          <Switch accessibilityLabel="Mostrar marcadores" value={showMarkers} onValueChange={setShowMarkers} />
        </View>
        {gradilConfirmado && (
          <View style={styles.gradilModeBox}>
            <Text style={styles.gradilModeTitle}>
              Gradil (100% CV sem YOLO){resultado.gradilModeUsed ? ` · ${resultado.gradilModeUsed}` : ''}
            </Text>
            <View style={styles.gradilModeRow}>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{selected: gradilMode === 'auto'}}
                onPress={() => {
                  setGradilMode('auto');
                  setGuideLineOpen(false);
                }}
                style={[styles.gradilModeBtn, gradilMode === 'auto' && styles.gradilModeBtnActive]}>
                <Text style={[styles.gradilModeBtnText, gradilMode === 'auto' && styles.gradilModeBtnTextActive]}>
                  Automático
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityState={{selected: gradilMode === 'guide_line'}}
                onPress={() => {
                  setGradilMode('guide_line');
                  setGuideLineOpen(true);
                }}
                style={[styles.gradilModeBtn, gradilMode === 'guide_line' && styles.gradilModeBtnActive]}>
                <Text style={[styles.gradilModeBtnText, gradilMode === 'guide_line' && styles.gradilModeBtnTextActive]}>
                  Risco / Linha-Guia
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
        <Text style={styles.muted}>
          Toque na imagem para revisar as detecções.
        </Text>
        <GradilGuideLineModal
          visible={guideLineOpen}
          uri={imageUri}
          colorMap={markerColorMap}
          onCancel={() => setGuideLineOpen(false)}
          onApply={nextGradil => {
            aplicarContagemGradil(nextGradil);
            setGuideLineOpen(false);
          }}
        />
        {editorOpen && (
          <DetectionEditor
            uri={imageUri}
            detections={detections}
            aiDetections={resultado.detections}
            frame={resultado.frame}
            layoutMode={devOptions.markerLayoutMode}
            markerScale={markerScale}
            colorMap={markerColorMap}
            onMarkerScaleChange={setMarkerScale}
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
          colorMap={markerColorMap}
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
  content: { padding: theme.spacing.md, gap: theme.spacing.md, paddingBottom: 56 },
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
  selectListContent: { padding: theme.spacing.md, gap: theme.spacing.sm, paddingBottom: 24 },
  selectTitle: { fontSize: 18, fontWeight: '700', color: theme.colors.text },
  searchInput: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: theme.colors.text,
    fontSize: 14,
  },
  selectionSummary: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    backgroundColor: '#EFF6FF',
    borderWidth: 1,
    borderColor: '#BFDBFE',
    borderRadius: theme.radius.sm,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  selectionSummaryText: { flex: 1, fontSize: 13, fontWeight: '600', color: '#1E3A8A' },
  clearLink: { fontSize: 13, fontWeight: '700', color: '#2563EB' },
  selectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: theme.colors.surface,
    padding: theme.spacing.md,
    borderRadius: theme.radius.md,
    borderWidth: 1.5,
    borderColor: theme.colors.border,
  },
  selectRowActive: {
    borderColor: theme.colors.primary,
    backgroundColor: '#EFF6FF',
  },
  selectRowText: { fontSize: 15, fontWeight: '700', color: theme.colors.text },
  selectRowTextActive: { color: '#1D4ED8' },
  checkbox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: '#94A3B8',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },
  checkboxChecked: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.primary,
  },
  checkboxMark: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },
  selectFooter: {
    padding: theme.spacing.md,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    backgroundColor: theme.colors.background,
    gap: theme.spacing.sm,
  },
  gradilModeBox: {
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radius.md,
    padding: 10,
    gap: 8,
  },
  gradilModeTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: theme.colors.text,
  },
  gradilModeRow: {
    flexDirection: 'row',
    gap: 8,
  },
  gradilModeBtn: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: theme.radius.sm,
    borderWidth: 1.5,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gradilModeBtnActive: {
    borderColor: theme.colors.primary,
    backgroundColor: '#EFF6FF',
  },
  gradilModeBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.text,
  },
  gradilModeBtnTextActive: {
    color: '#1D4ED8',
    fontWeight: '700',
  },
});
