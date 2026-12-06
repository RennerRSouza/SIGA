import type {TarefaCampo} from '../../data/datasources/DjangoSyncDataSource';
import type {Contagem, ContextoTarefa} from '../../domain/entities/Contagem';

export function impedimentoDeEtapa(tarefa: TarefaCampo | undefined, etapa: ContextoTarefa['etapa'], lotes: Contagem[]) {
  if (!tarefa?.aceita_em || tarefa.aberta || !tarefa.solicitacao) return 'A tarefa ou o pedido está indisponível.';
  const pedido = tarefa.solicitacao;
  if (pedido.status_logistica === 'RETIRADA_REALIZADA') return 'O pedido já concluiu a retirada.';
  const estados = etapa === 'Entrega' ? ['AGUARDANDO', 'ENTREGA_CAMINHO'] : ['ENTREGA_REALIZADA', 'RETIRADA_CAMINHO'];
  if (!estados.includes(pedido.status_logistica ?? '')) return 'A etapa não está disponível no estado atual do pedido.';
  const ocupado = lotes.some(lote => {
    const contexto = lote.evidencia?.tarefa;
    if (contexto?.pedidoId !== pedido.id || contexto?.etapa !== etapa || lote.estadoEnvio === 'revogado') return false;
    return !lote.sincronizado || ['EM_ANALISE', 'DIVERGENTE'].includes(lote.recibo?.status ?? '');
  });
  return ocupado ? 'Já existe uma conferência desta etapa na fila ou aguardando parecer. Consulte o Histórico.' : null;
}
