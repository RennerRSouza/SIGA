import React from 'react';
import {Alert, Text} from 'react-native';
import renderer from 'react-test-renderer';
import {container} from '../src/core/di/container';
import type {TarefaCampo} from '../src/data/datasources/DjangoSyncDataSource';
import {PrimaryButton} from '../src/presentation/components/PrimaryButton';
import {TarefasScreen} from '../src/presentation/screens/TarefasScreen';

jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
}));

it('mostra o pedido atribuído, inicia a entrega e recarrega após conflito ou aceite', async () => {
  const pedido = {
    id: 'pedido', cliente: 'Cliente Teste', endereco: 'Rua Teste', cep: '12345',
    inicio: '2026-11-30', fim: '2026-12-01', itens: ['Gradil × 4'], status_logistica: 'AGUARDANDO',
  };
  const aberta: TarefaCampo = {id: 'aberta', aberta: true, titulo: 'Tarefa aberta', mensagem: '', aceita_em: null, solicitacao: null};
  const atribuida: TarefaCampo = {...aberta, id: 'atribuida', aberta: false, titulo: 'Tarefa direta', solicitacao: pedido};
  const aceitaEm = '2026-11-30T12:00:00Z';
  const listar = jest.spyOn(container.syncApi, 'listarTarefas')
    .mockResolvedValueOnce([aberta, atribuida])
    .mockResolvedValueOnce([atribuida])
    .mockResolvedValue([{...atribuida, aceita_em: aceitaEm}]);
  const aceitar = jest.spyOn(container.syncApi, 'aceitarTarefa')
    .mockResolvedValueOnce('conflito').mockResolvedValueOnce({aceitaEm});
  const lotes = jest.spyOn(container.repo, 'listar').mockResolvedValue([]);
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const navigate = jest.fn();
  const props = {route: {name: 'Tarefas', key: 'tarefas'}, navigation: {navigate}} as unknown as
    React.ComponentProps<typeof TarefasScreen>;
  let tree!: renderer.ReactTestRenderer;
  try {
    await renderer.act(async () => { tree = renderer.create(<TarefasScreen {...props} />); });
    const buttons = (label: string) => tree.root.findAllByType(PrimaryButton).filter(button => button.props.label === label);
    const text = () => tree.root.findAllByType(Text).flatMap(node => node.props.children).filter(child => typeof child === 'string').join(' ');
    expect(text()).toContain('Aberta à equipe');
    expect(text()).toContain('Atribuída a você');
    expect(text()).toContain(pedido.cliente);
    expect(text()).toContain(pedido.endereco);
    expect(text()).toContain(pedido.itens[0]);
    expect(text()).toMatch(/30\/11\/2026\s+até\s+01\/12\/2026/);
    expect(buttons('Contar entrega')).toHaveLength(0);

    await renderer.act(async () => { await buttons('Aceitar tarefa')[0].props.onPress(); });
    expect(aceitar).toHaveBeenNthCalledWith(1, 'aberta');
    expect(alert).toHaveBeenCalledWith('Tarefa já aceita', 'Outro operador aceitou esta tarefa.');
    expect(text()).not.toContain('Tarefa aberta');

    await renderer.act(async () => { await buttons('Aceitar tarefa')[0].props.onPress(); });
    expect(aceitar).toHaveBeenNthCalledWith(2, 'atribuida');
    expect(listar).toHaveBeenCalledTimes(3);
    expect(text()).toContain('Aceita por você');
    expect(buttons('Aceitar tarefa')).toHaveLength(0);
    expect(buttons('Contar entrega')).toHaveLength(1);
    await renderer.act(async () => { await buttons('Contar entrega')[0].props.onPress(); });
    expect(navigate).toHaveBeenCalledWith('Camera', {
      tarefa: {tarefaId: 'atribuida', pedidoId: 'pedido', titulo: 'Tarefa direta', etapa: 'Entrega'},
    });
  } finally {
    await renderer.act(async () => { tree?.unmount(); });
    lotes.mockRestore();
    alert.mockRestore();
    aceitar.mockRestore();
    listar.mockRestore();
  }
});
