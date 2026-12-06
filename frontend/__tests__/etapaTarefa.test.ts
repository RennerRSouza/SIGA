import {impedimentoDeEtapa} from '../src/presentation/utils/etapaTarefa';
import type {TarefaCampo} from '../src/data/datasources/DjangoSyncDataSource';
import type {Contagem} from '../src/domain/entities/Contagem';

const tarefa: TarefaCampo = {id: 't', titulo: 'teste', mensagem: '', aberta: false, aceita_em: 'data',
  solicitacao: {id: 'p', cliente: 'c', endereco: '', cep: '', inicio: '', fim: '', itens: [], status_logistica: 'AGUARDANDO'}};
const lote = {evidencia: {tarefa: {pedidoId: 'p', etapa: 'Entrega'}}, sincronizado: true,
  recibo: {status: 'EM_ANALISE'}} as Contagem;

it('consulta validade e impede duplicata de etapa aguardando parecer', () => {
  expect(impedimentoDeEtapa(undefined, 'Entrega', [])).toMatch(/indisponível/);
  expect(impedimentoDeEtapa(tarefa, 'Entrega', [lote])).toMatch(/parecer/);
  expect(impedimentoDeEtapa(tarefa, 'Entrega', [{...lote, estadoEnvio: 'revogado'}])).toBeNull();
  expect(impedimentoDeEtapa({...tarefa, solicitacao: {...tarefa.solicitacao!, status_logistica: 'RETIRADA_REALIZADA'}}, 'Retirada', [])).toMatch(/concluiu/);
});
