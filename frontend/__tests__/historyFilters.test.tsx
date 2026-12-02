import React from 'react';
import {FlatList, Text, TextInput, TouchableOpacity} from 'react-native';
import renderer from 'react-test-renderer';
import {container} from '../src/core/di/container';
import type {Contagem} from '../src/domain/entities/Contagem';
import {useHistorico} from '../src/presentation/hooks/useHistorico';
import {HistoryScreen} from '../src/presentation/screens/HistoryScreen';
import {formatarDataHoraPtBr} from '../src/presentation/utils/dateFormat';

jest.mock('../src/presentation/hooks/useHistorico');
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (effect: () => void) => require('react').useEffect(effect, [effect]),
}));

const baseConfig = {
  serverUrl: 'https://siga.test',
  username: 'operador1',
  password: 'secret',
  deviceUuid: 'ANDROID-TEST',
  deviceModel: 'Pixel',
};

function textosDe(tree: renderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(node => {
    const children = node.props.children;
    return Array.isArray(children) ? children.join('') : String(children);
  });
}

it('combina classe e situação de envio e permite limpar os filtros', async () => {
  const carregarConfig = jest.spyOn(container.configDs, 'carregarConfig')
    .mockResolvedValue({...baseConfig, escopo: 'empresa-1'});
  const base: Contagem = {
    id: 'base',
    imageUri: 'file:///contagem.jpg',
    criadoEm: new Date(2026, 10, 30, 12).getTime(),
    totalDetectado: 1,
    totalConfirmado: 1,
    porClasse: {Gradil: 1},
    modeloVersao: 'teste',
    sincronizado: true,
  };
  const items: Contagem[] = [
    {...base, id: 'gradil-enviado'},
    {...base, id: 'gradil-revogado', estadoEnvio: 'revogado'},
    {...base, id: 'mesa-incerta', sincronizado: false, estadoEnvio: 'incerto', porClasse: {table_joint: 1}},
    {...base, id: 'mesa-enviada', criadoEm: new Date(2026, 11, 1, 12).getTime(), porClasse: {'Brown-Fold-Table': 1}},
  ];
  const recarregar = jest.fn();
  jest.mocked(useHistorico).mockReturnValue({items, recarregar});
  const sincronizar = jest.spyOn(container.repo, 'sincronizarPendentes').mockRejectedValue(new Error('Offline'));
  let tree!: renderer.ReactTestRenderer;
  await renderer.act(async () => { tree = renderer.create(<HistoryScreen />); });
  try {
    const ids = () => (tree.root.findByType(FlatList).props.data as Contagem[]).map(item => item.id);
    const selecionar = async (label: string) => {
      const button = tree.root.findAllByType(TouchableOpacity).find(node =>
        node.findAllByType(Text).some(texto => texto.props.children === label),
      );
      expect(button).toBeDefined();
      await renderer.act(async () => { button!.props.onPress(); });
    };

    expect(ids()).toHaveLength(4);
    await selecionar('Bistrô Marrom');
    expect(ids()).toEqual(['mesa-incerta', 'mesa-enviada']);
    await selecionar('Pendentes');
    expect(ids()).toEqual(['mesa-incerta']);
    await selecionar('Desincronizados');
    expect(ids()).toEqual([]);
    expect(tree.root.findAllByType(Text).some(node =>
      node.props.children === 'Nenhuma contagem corresponde aos filtros.',
    )).toBe(true);
    await selecionar('Todas as classes');
    expect(ids()).toEqual(['gradil-revogado']);
    await selecionar('Enviados');
    expect(ids()).toEqual(['gradil-enviado', 'mesa-enviada']);
    await selecionar('Todos');
    await renderer.act(async () => {
      tree.root.findByType(TextInput).props.onChangeText('01/12/2026');
    });
    expect(ids()).toEqual(['mesa-enviada']);
    await selecionar('Gradil');
    expect(ids()).toEqual([]);
    await renderer.act(async () => {
      tree.root.findByType(TextInput).props.onChangeText('');
    });
    expect(ids()).toEqual(['gradil-enviado', 'gradil-revogado']);
    expect(recarregar).not.toHaveBeenCalled();
    expect(sincronizar).not.toHaveBeenCalled();
  } finally {
    carregarConfig.mockRestore();
    sincronizar.mockRestore();
    await renderer.act(async () => { tree.unmount(); });
  }
}, 15000);

it('exibe banner neutro de desincronizados em vez de Tudo Sincronizado apos revogacao', async () => {
  const carregarConfig = jest.spyOn(container.configDs, 'carregarConfig')
    .mockResolvedValue({...baseConfig, escopo: 'empresa-1'});
  const item: Contagem = {
    id: 'rev-1',
    imageUri: 'file:///contagem.jpg',
    criadoEm: new Date(2026, 11, 1, 19, 11, 16).getTime(),
    totalDetectado: 102,
    totalConfirmado: 102,
    porClasse: {table_joint: 102},
    modeloVersao: 'event-rental-inventory-v14',
    sincronizado: false,
    estadoEnvio: 'revogado',
  };
  jest.mocked(useHistorico).mockReturnValue({items: [item], recarregar: jest.fn()});
  let tree!: renderer.ReactTestRenderer;
  await renderer.act(async () => { tree = renderer.create(<HistoryScreen />); });
  try {
    const textos = textosDe(tree);
    expect(textos).toContain('Sem pendências (1 desincronizado)');
    expect(textos).not.toContain('Tudo Sincronizado');
    expect(textos).toContain('Desincronizado');
    expect(textos.some(t => t.startsWith(formatarDataHoraPtBr(item.criadoEm)))).toBe(true);
  } finally {
    carregarConfig.mockRestore();
    await renderer.act(async () => { tree.unmount(); });
  }
});

it('oculta filtros de envio em Auditoria Livre e usa data pt-BR com badge local', async () => {
  const carregarConfig = jest.spyOn(container.configDs, 'carregarConfig')
    .mockResolvedValue(baseConfig);
  const criadoEm = new Date(2026, 11, 1, 5, 44, 16).getTime();
  const item: Contagem = {
    id: 'local-1',
    imageUri: 'file:///contagem.jpg',
    criadoEm,
    totalDetectado: 1,
    totalConfirmado: 1,
    porClasse: {efficientdet_lite2_0: 1},
    modeloVersao: 'efficientdet-lite2-fp16-v1',
    sincronizado: false,
    estadoEnvio: 'pendente',
  };
  jest.mocked(useHistorico).mockReturnValue({items: [item], recarregar: jest.fn()});
  let tree!: renderer.ReactTestRenderer;
  await renderer.act(async () => { tree = renderer.create(<HistoryScreen />); });
  try {
    const textos = textosDe(tree);
    expect(textos).not.toContain('Status do envio');
    expect(textos).not.toContain('Tudo Sincronizado');
    expect(textos).toContain('Neste aparelho');
    expect(textos.some(t => t.startsWith('01/12/2026, 05:44:16'))).toBe(true);
  } finally {
    carregarConfig.mockRestore();
    await renderer.act(async () => { tree.unmount(); });
  }
});
