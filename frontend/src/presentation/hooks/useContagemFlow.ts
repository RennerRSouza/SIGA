import {useCallback, useEffect, useState} from 'react';
import {container} from '../../core/di/container';
import {DevAnalysisOptions, getDevAnalysisOptions} from '../../core/ai/devLabConfig';
import {criarMarcadorManual} from '../../core/utils/marcadores';
import {
  DEFAULT_REGRA_OPERACIONAL,
  RegraOperacionalLocal,
  estaDentroHorarioPermitido,
  formatarJanelaHorario,
} from '../../data/datasources/AppConfigDataSource';
import {Detection} from '../../domain/entities/Detection';
import {ResultadoContagem} from '../../domain/usecases/ContarObjetos';

type State =
  | {status: 'processing'}
  | {status: 'done'; resultado: ResultadoContagem}
  | {status: 'error'; message: string};

export function useContagemFlow(imageUri: string, cameraPitch?: number | null) {
  const [state, setState] = useState<State>({status: 'processing'});
  const [confirmado, setConfirmado] = useState(0);
  const [justificativa, setJustificativa] = useState('');
  const [saving, setSaving] = useState(false);
  const [regra, setRegra] = useState<RegraOperacionalLocal>(DEFAULT_REGRA_OPERACIONAL);
  // Marcadores editáveis na tela (começam com o que o YOLO detectou)
  const [detections, setDetections] = useState<Detection[]>([]);
  const [runNonce, setRunNonce] = useState(0);
  const [runOptions, setRunOptions] = useState<DevAnalysisOptions>(() => getDevAnalysisOptions());

  useEffect(() => {
    let ativo = true;
    container.configDs
      .carregarRegraOperacional()
      .then(r => {
        if (ativo) {
          setRegra(r);
        }
      })
      .catch(() => undefined);
    container.syncApi
      .sincronizarRegraOperacional()
      .then(r => {
        if (ativo && r) {
          setRegra(r);
        }
      })
      .catch(() => undefined);
    return () => {
      ativo = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false; // evita setState após desmontar
    setState({status: 'processing'});
    setDetections([]);
    container.contarObjetos
      .execute(imageUri, cameraPitch, runOptions)
      .then(resultado => {
        if (cancelled) {
          return;
        }
        setDetections(resultado.detections);
        setConfirmado(resultado.total);
        setState({status: 'done', resultado});
      })
      .catch(e => !cancelled && setState({status: 'error', message: String(e?.message ?? e)}));
    return () => {
      cancelled = true;
    };
  }, [imageUri, cameraPitch, runNonce, runOptions]);

  const reanalisar = useCallback((overrideOptions?: DevAnalysisOptions) => {
    setRunOptions(overrideOptions ?? getDevAnalysisOptions());
    setRunNonce(n => n + 1);
  }, []);

  const ajustar = useCallback((delta: number) => setConfirmado(v => Math.max(0, v + delta)), []);

  // Toque em área vazia (falso negativo): +1 marcador e +1 no total confirmado
  const adicionarMarcador = useCallback((x: number, y: number) => {
    setDetections(prev => [...prev, criarMarcadorManual(x, y)]);
    setConfirmado(v => v + 1);
  }, []);

  // Toque em marcador existente (falso positivo): -1 marcador e -1 no total confirmado
  const removerMarcador = useCallback((index: number) => {
    setDetections(prev => prev.filter((_, i) => i !== index));
    setConfirmado(v => Math.max(0, v - 1));
  }, []);

  // Cálculo da divergência percentual entre IA e operador aplicando a regra sincronizada
  const totalIA = state.status === 'done' ? state.resultado.total : 0;
  const delta = Math.abs(confirmado - totalIA);
  const divergenciaPercentual = totalIA > 0 ? (delta / totalIA) * 100 : (confirmado > 0 ? 100 : 0);
  const exigeJustificativa = regra.exigeJustificativa && divergenciaPercentual > regra.toleranciaErroIaPct;
  const excedeLimiteManual = regra.bloquearExcessoEdicao && divergenciaPercentual > regra.limiteEdicaoManualPct;
  const foraDoHorario = !estaDentroHorarioPermitido(regra);

  const salvar = useCallback(async (pitchCaptura?: number | null, cameraRoll?: number | null, latitude?: number | null,
    longitude?: number | null, endereco?: string | null) => {
    if (state.status !== 'done') {
      return;
    }
    if (!estaDentroHorarioPermitido(regra)) {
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
        resultado: state.resultado,
        totalConfirmado: confirmado,
        justificativa: justificativa.trim() || undefined,
        cameraPitch: pitchCaptura,
        cameraRoll,
        latitude,
        longitude,
        endereco,
      });
    } finally {
      setSaving(false);
    }
  }, [
    state,
    imageUri,
    confirmado,
    justificativa,
    regra,
    exigeJustificativa,
    excedeLimiteManual,
    divergenciaPercentual,
  ]);

  return {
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
  };
}
