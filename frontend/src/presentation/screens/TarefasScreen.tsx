import {useFocusEffect} from '@react-navigation/native';
import type {NativeStackScreenProps} from '@react-navigation/native-stack';
import React, {useRef, useState} from 'react';
import {ActivityIndicator, Alert, RefreshControl, ScrollView, StyleSheet, Text, View} from 'react-native';
import {container} from '../../core/di/container';
import {theme} from '../../core/theme';
import type {TarefaCampo} from '../../data/datasources/DjangoSyncDataSource';
import {impedimentoDeEtapa} from '../utils/etapaTarefa';
import type {ContextoTarefa} from '../../domain/entities/Contagem';
import {PrimaryButton} from '../components/PrimaryButton';
import type {RootStackParamList} from '../navigation/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Tarefas'>;

function formatarData(data: string): string {
  const diaCivil = /^(\d{4})-(\d{2})-(\d{2})$/.exec(data);
  if (diaCivil) return `${diaCivil[3]}/${diaCivil[2]}/${diaCivil[1]}`;
  const date = new Date(data);
  return Number.isNaN(date.getTime()) ? data : date.toLocaleString('pt-BR');
}

export function TarefasScreen({navigation}: Props) {
  const [tarefas, setTarefas] = useState<TarefaCampo[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState('');
  const [aceitando, setAceitando] = useState(false);
  const requisicao = useRef(0);
  const emAceite = useRef(false);
  const verificandoEtapa = useRef(false);

  const carregar = React.useCallback(async () => {
    const atual = ++requisicao.current;
    setCarregando(true);
    setErro('');
    try {
      const lista = await container.syncApi.listarTarefas();
      if (atual === requisicao.current) setTarefas(lista);
    } catch (error) {
      if (atual === requisicao.current) {
        setTarefas([]);
        setErro(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (atual === requisicao.current) setCarregando(false);
    }
  }, []);

  useFocusEffect(React.useCallback(() => {
    carregar();
    return () => { requisicao.current++; };
  }, [carregar]));

  const aceitar = async (id: string) => {
    if (emAceite.current) return;
    emAceite.current = true;
    setAceitando(true);
    try {
      const resultado = await container.syncApi.aceitarTarefa(id);
      if (resultado === 'conflito') {
        setTarefas(lista => lista.filter(tarefa => tarefa.id !== id));
        Alert.alert('Tarefa já aceita', 'Outro operador aceitou esta tarefa.');
      } else {
        setTarefas(lista => lista.map(tarefa => tarefa.id === id
          ? {...tarefa, aberta: false, aceita_em: resultado.aceitaEm}
          : tarefa));
      }
      await carregar();
    } catch (error) {
      Alert.alert('Falha ao aceitar tarefa', error instanceof Error ? error.message : String(error));
    } finally {
      emAceite.current = false;
      setAceitando(false);
    }
  };

  const iniciar = async (tarefa: TarefaCampo, etapa: ContextoTarefa['etapa']) => {
    if (verificandoEtapa.current) return;
    verificandoEtapa.current = true;
    const atual = requisicao.current;
    setCarregando(true);
    try {
      const [lista, lotes] = await Promise.all([container.syncApi.listarTarefas(), container.repo.listar()]);
      if (atual !== requisicao.current) return;
      setTarefas(lista);
      const vigente = lista.find(item => item.id === tarefa.id);
      const motivo = impedimentoDeEtapa(vigente, etapa, lotes);
      if (motivo || vigente?.solicitacao?.id !== tarefa.solicitacao?.id) {
        Alert.alert('Conferência indisponível', motivo || 'O pedido mudou. Confira a tarefa atualizada.');
        return;
      }
      navigation.navigate('Camera', {
        tarefa: {tarefaId: tarefa.id, titulo: tarefa.titulo, pedidoId: tarefa.solicitacao?.id, etapa},
      });
    } catch {
      if (atual === requisicao.current) Alert.alert('Conferência indisponível', 'Reconecte para confirmar o estado da tarefa.');
    } finally {
      verificandoEtapa.current = false;
      if (atual === requisicao.current) setCarregando(false);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      refreshControl={<RefreshControl refreshing={carregando} onRefresh={carregar} />}>
      {carregando && tarefas.length === 0 && <ActivityIndicator />}
      {!!erro && (
        <View style={styles.card}>
          <Text style={styles.error}>{erro}</Text>
          <PrimaryButton label="Tentar novamente" onPress={carregar} disabled={carregando} />
        </View>
      )}
      {!carregando && !erro && tarefas.length === 0 && <Text style={styles.text}>Nenhuma tarefa disponível.</Text>}
      {tarefas.map(tarefa => {
        const pedido = tarefa.solicitacao;
        const entregaConcluida = ['ENTREGA_REALIZADA', 'RETIRADA_CAMINHO', 'RETIRADA_REALIZADA']
          .includes(pedido?.status_logistica ?? '');
        return (
          <View key={tarefa.id} style={styles.card}>
            <Text style={styles.status}>{tarefa.aberta ? 'Aberta à equipe' : tarefa.aceita_em ? 'Aceita por você' : 'Atribuída a você'}</Text>
            <Text style={styles.title}>{tarefa.titulo}</Text>
            {!!tarefa.mensagem && <Text style={styles.text}>{tarefa.mensagem}</Text>}
            {pedido && (
              <View style={styles.order}>
                <Text style={styles.title}>{pedido.cliente}</Text>
                <Text style={styles.text}>{[pedido.endereco, pedido.cep].filter(Boolean).join(' · ')}</Text>
                <Text style={styles.text}>{formatarData(pedido.inicio)} até {formatarData(pedido.fim)}</Text>
                {pedido.status_logistica === 'RETIRADA_REALIZADA' && <Text style={styles.status}>Retirada concluída · conferência encerrada</Text>}
                {pedido.itens.map((item, index) => <Text key={index} style={styles.text}>• {item}</Text>)}
              </View>
            )}
            {!tarefa.aceita_em && (
              <PrimaryButton label="Aceitar tarefa" onPress={() => aceitar(tarefa.id)} disabled={aceitando || carregando} />
            )}
            {!tarefa.aberta && tarefa.aceita_em && !pedido && (
              <PrimaryButton label="Conferir tarefa avulsa" onPress={() => iniciar(tarefa, 'Avulsa')} disabled={carregando || aceitando} />
            )}
            {!tarefa.aberta && tarefa.aceita_em && pedido && (
              <View style={styles.actions}>
                <PrimaryButton label="Contar entrega" onPress={() => iniciar(tarefa, 'Entrega')} disabled={carregando || aceitando || entregaConcluida} />
                <PrimaryButton label="Contar retirada" onPress={() => iniciar(tarefa, 'Retirada')} disabled={carregando || aceitando || (pedido.status_logistica !== undefined && (!entregaConcluida || pedido.status_logistica === 'RETIRADA_REALIZADA'))} variant="ghost" />
              </View>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {padding: theme.spacing.md, gap: theme.spacing.md},
  card: {padding: theme.spacing.md, gap: theme.spacing.sm, borderRadius: theme.radius.md, backgroundColor: theme.colors.surface},
  order: {gap: 4, paddingVertical: theme.spacing.sm},
  actions: {gap: theme.spacing.sm},
  title: {color: theme.colors.text, fontSize: theme.font.body, fontWeight: '700'},
  text: {color: theme.colors.text},
  status: {color: theme.colors.muted},
  error: {color: theme.colors.danger},
});
