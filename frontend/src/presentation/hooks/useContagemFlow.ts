import {useCallback, useEffect, useState} from 'react';
import {container} from '../../core/di/container';
import {countByClass, maxDivergence, totalOf} from '../../core/utils/detectionEditorState';
import {
  DEFAULT_REGRA_OPERACIONAL,
  RegraOperacionalLocal,
  estaDentroHorarioPermitido,
  formatarJanelaHorario,
} from '../../data/datasources/AppConfigDataSource';
import type {ContextoTarefa} from '../../domain/entities/Contagem';
import {Detection} from '../../domain/entities/Detection';
import {ResultadoContagem} from '../../domain/usecases/ContarObjetos';

type State =
  | {status: 'processing'}
  | {status: 'done'; resultado: ResultadoContagem}
  | {status: 'error'; message: string};

export function useContagemFlow(
  imageUri: string,
  cameraPitch?: number | null,
  useSahi2x2?: boolean,
) {
  const [state, setState] = useState<State>({status: 'processing'});
  const [justificativa, setJustificativa] = useState('');
  const [saving, setSaving] = useState(false);
  const [regra, setRegra] = useState<RegraOperacionalLocal>(DEFAULT_REGRA_OPERACIONAL);
  // Marcadores editáveis na tela (começam com o que o YOLO detectou)
  const [detections, setDetections] = useState<Detection[]>([]);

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
      .execute(
        imageUri,
        cameraPitch,
        useSahi2x2 === undefined ? undefined : {useSahi2x2},
      )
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
  }, [imageUri, cameraPitch, useSahi2x2]);

  const aplicarDeteccoes = useCallback((next: Detection[]) => setDetections([...next]), []);
  const porClasseConfirmada = countByClass(detections);
  const confirmado = totalOf(porClasseConfirmada);
  const divergenciaPercentual = maxDivergence(state.status === 'done' ? state.resultado.porClasse : {}, porClasseConfirmada);
  const exigeJustificativa = regra.exigeJustificativa && divergenciaPercentual > regra.toleranciaErroIaPct;
  const excedeLimiteManual = regra.bloquearExcessoEdicao && divergenciaPercentual > regra.limiteEdicaoManualPct;
  const foraDoHorario = !estaDentroHorarioPermitido(regra);

  const salvar = useCallback(async (pitchCaptura?: number | null, cameraRoll?: number | null, latitude?: number | null,
    longitude?: number | null, endereco?: string | null, tarefa?: ContextoTarefa) => {
    if (state.status !== 'done') {
      return;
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
        evidencia: {tarefa, marcacoes: detections.map(({box, maskBox}) => ({box, maskBox}))},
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
      });
    } finally {
      setSaving(false);
    }
  }, [
    state,
    detections,
    imageUri,
    confirmado,
    porClasseConfirmada,
    justificativa,
    regra,
    exigeJustificativa,
    excedeLimiteManual,
    divergenciaPercentual,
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
    porClasseConfirmada,
  };
}
