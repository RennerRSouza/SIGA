import {useCallback, useEffect, useState} from 'react';
import {
  DevAnalysisOptions,
  getDevAnalysisOptions,
  GradilCountMode,
} from '../../core/ai/devLabConfig';
import {container} from '../../core/di/container';
import {
  countByClass,
  maxDivergence,
  totalOf,
} from '../../core/utils/detectionEditorState';
import {criarMarcadorManual} from '../../core/utils/marcadores';
import {
  DEFAULT_REGRA_OPERACIONAL,
  REGRA_LIVRE,
  RegraOperacionalLocal,
  estaDentroHorarioPermitido,
  formatarJanelaHorario,
} from '../../data/datasources/AppConfigDataSource';
import type {ContextoTarefa} from '../../domain/entities/Contagem';
import type {AnalysisObject} from '../../core/ai/analysisCatalog';
import {Detection} from '../../domain/entities/Detection';
import {ResultadoContagem} from '../../domain/usecases/ContarObjetos';

type State =
  | {status: 'processing'}
  | {status: 'done'; resultado: ResultadoContagem}
  | {status: 'error'; message: string};

export function useContagemFlow(
  imageUri: string,
  cameraPitch: number | null | undefined,
  objetos: readonly AnalysisObject[] | null,
  escopo: string,
  quantidadesManuais: Record<string, number>,
  gradilMode: GradilCountMode = 'auto',
) {
  const [state, setState] = useState<State>({status: 'processing'});
  const [justificativa, setJustificativa] = useState('');
  const [saving, setSaving] = useState(false);
  const [regra, setRegra] = useState<RegraOperacionalLocal>(REGRA_LIVRE);
  const [escopoDaRegra, setEscopoDaRegra] = useState('livre');
  const [detections, setDetections] = useState<Detection[]>([]);
  const [runNonce, setRunNonce] = useState(0);
  const [runOptions, setRunOptions] = useState<DevAnalysisOptions>(() => getDevAnalysisOptions());
  const objetosKey = objetos?.map(o => o.codigo).join('|') ?? '';

  useEffect(() => {
    if (escopo === 'livre') {
      setRegra(REGRA_LIVRE);
      setEscopoDaRegra('livre');
      return;
    }
    let ativo = true;
    const carregar = async () => {
      const local = await container.configDs.carregarRegraOperacional(escopo)
        .catch(() => DEFAULT_REGRA_OPERACIONAL);
      if (!ativo) return;
      setRegra(local);
      setEscopoDaRegra(escopo);

      const remota = await container.syncApi.sincronizarRegraOperacional(escopo)
        .catch(() => null);
      if (ativo && remota) setRegra(remota);
    };
    void carregar();
    return () => {
      ativo = false;
    };
  }, [escopo]);

  const apenasManual = objetos?.length === 0;
  useEffect(() => {
    if (!objetos) return;
    if (apenasManual) {
      setDetections([]);
      setState({status: 'done', resultado: {detections: [], porClasse: {}, total: 0, duracaoMs: 0, modeloVersao: 'manual'}});
      return;
    }
    let cancelled = false;
    setState({status: 'processing'});
    setDetections([]);
    const activeOptions: DevAnalysisOptions = {
      ...(runNonce > 0 ? runOptions : getDevAnalysisOptions()),
      gradilMode,
    };
    container.contarObjetos
      .execute(imageUri, cameraPitch, activeOptions, objetos)
      .then(resultado => {
        if (cancelled) {
          return;
        }
        setDetections(resultado.detections);
        setState({status: 'done', resultado});
      })
      .catch(e => !cancelled && setState({status: 'error', message: String(e?.message ?? e)}));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageUri, cameraPitch, runNonce, runOptions, objetosKey, apenasManual, gradilMode]);

  const reanalisar = useCallback((overrideOptions?: DevAnalysisOptions) => {
    setJustificativa('');
    setRunOptions(overrideOptions ?? getDevAnalysisOptions());
    setRunNonce(n => n + 1);
  }, []);

  const aplicarDeteccoes = useCallback((next: Detection[]) => setDetections([...next]), []);

  const aplicarContagemGradil = useCallback((gradilDetections: Detection[]) => {
    setDetections(prev => {
      const others = prev.filter(d => d.label !== 'Gradil');
      const next = [...others, ...gradilDetections];
      setState(curr => {
        if (curr.status !== 'done') return curr;
        const nextPorClasse = {...curr.resultado.porClasse, Gradil: gradilDetections.length};
        const nextTotal = totalOf(nextPorClasse);
        return {
          status: 'done',
          resultado: {
            ...curr.resultado,
            detections: next,
            porClasse: nextPorClasse,
            total: nextTotal,
            gradilModeUsed: 'GUIDE_LINE',
          },
        };
      });
      return next;
    });
  }, []);

  const adicionarMarcador = useCallback((x: number, y: number) => {
    setDetections(prev => [...prev, criarMarcadorManual(x, y)]);
  }, []);

  const removerMarcador = useCallback((index: number) => {
    setDetections(prev => prev.filter((_, i) => i !== index));
  }, []);

  const confirmadasIA = countByClass(detections);
  const porClasseConfirmada = {...confirmadasIA, ...Object.fromEntries(Object.entries(quantidadesManuais).filter(([, qtd]) => qtd > 0))};
  const confirmado = totalOf(porClasseConfirmada);
  const divergenciaPercentual = maxDivergence(
    state.status === 'done' ? state.resultado.porClasse : {},
    confirmadasIA,
  );
  const exigeJustificativa =
    regra.exigeJustificativa && divergenciaPercentual > regra.toleranciaErroIaPct;
  const excedeLimiteManual =
    regra.bloquearExcessoEdicao && divergenciaPercentual > regra.limiteEdicaoManualPct;
  const foraDoHorario = !estaDentroHorarioPermitido(regra);

  const salvar = useCallback(async (pitchCaptura?: number | null, cameraRoll?: number | null, latitude?: number | null,
    longitude?: number | null, endereco?: string | null, tarefa?: ContextoTarefa,
    fotoResultadoUri?: string, imagemRecebidaEm?: number) => {
    if (state.status !== 'done') {
      return;
    }
    if (escopoDaRegra !== escopo) {
      throw new Error('Aguarde o carregamento da política desta conta.');
    }
    const criadoEm = Date.now();
    if (!estaDentroHorarioPermitido(regra, new Date(criadoEm))) {
      throw new Error(
        `Contagem bloqueada fora do horário operacional permitido (${formatarJanelaHorario(regra)}).`,
      );
    }
    if (excedeLimiteManual) {
      throw new Error(
        `O ajuste manual de ${divergenciaPercentual.toFixed(1)}% excede o limite máximo de ${regra.limiteEdicaoManualPct}% configurado para seu perfil.`,
      );
    }
    if (exigeJustificativa && !justificativa.trim()) {
      throw new Error(
        `O ajuste manual supera a margem para auditoria de ${regra.toleranciaErroIaPct}%. Justificativa obrigatória.`,
      );
    }
    setSaving(true);
    try {
      await container.salvarContagem.execute({
        imageUri,
        evidencia: {tarefa, fotoResultadoUri, imagemRecebidaEm, quantidadesManuais, politicaLocal: escopo === 'livre' ? undefined : {...regra}},
        resultado: state.resultado,
        totalConfirmado: confirmado,
        porClasseConfirmada,
        criadoEm,
        justificativa: justificativa.trim() || undefined,
        cameraPitch: pitchCaptura,
        cameraRoll,
        latitude,
        longitude,
        endereco,
      }, escopo);
    } finally {
      setSaving(false);
    }
  }, [
    state,
    imageUri,
    confirmado,
    porClasseConfirmada,
    quantidadesManuais,
    justificativa,
    regra,
    exigeJustificativa,
    excedeLimiteManual,
    divergenciaPercentual,
    escopo,
    escopoDaRegra,
  ]);

  return {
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
    adicionarMarcador,
    removerMarcador,
    reanalisar,
  };
}
