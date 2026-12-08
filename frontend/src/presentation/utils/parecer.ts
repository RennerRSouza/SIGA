import type {Contagem} from '../../domain/entities/Contagem';

const pareceres: Record<string, string> = {
  EM_ANALISE: 'Em análise', DIVERGENTE: 'Divergente', APROVADO: 'Aprovado',
  REJEITADO: 'Rejeitado', REVOGADO: 'Revogado',
};

export function parecerConhecido(item: Contagem) {
  if (item.estadoEnvio === 'revogado') return pareceres.REVOGADO;
  return item.recibo ? pareceres[item.recibo.status] ?? 'Estado desconhecido' : 'Parecer indisponível';
}

export function permiteRevogar(item: Contagem) {
  if (item.estadoEnvio === 'revogado') return false;
  if (item.recibo) return item.recibo.podeRevogar ?? ['EM_ANALISE', 'DIVERGENTE'].includes(item.recibo.status);
  return item.estadoEnvio === 'incerto' || item.sincronizado;
}
