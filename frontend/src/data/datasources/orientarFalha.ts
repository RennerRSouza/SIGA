import type {SyncResult} from './DjangoSyncDataSource';

const acoes: Record<number, string> = {
  401: 'Entre novamente na conta da empresa.',
  403: 'Confira a autorização do aparelho e da conta com o gestor.',
  404: 'Atualize as tarefas e confira se a tarefa e o pedido continuam disponíveis.',
  409: 'Confira com o gestor o lote existente e a etapa do pedido.',
  422: 'Confira as quantidades, a justificativa e a regra vigente com o gestor.',
};

export function orientarFalha(resultado: SyncResult): string {
  const detalhe = resultado.mensagem || 'Falha ao enviar a contagem.';
  if (resultado.antesDoUpload) return detalhe;
  const codigo = resultado.statusCode;
  if (codigo && acoes[codigo]) return `HTTP ${codigo} · ${detalhe}\n${acoes[codigo]}`;
  return `${detalhe}\nO recebimento precisa ser confirmado. A retentativa usa o mesmo identificador.`;
}
