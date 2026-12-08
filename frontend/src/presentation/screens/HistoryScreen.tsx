import React, {useState} from 'react';
import {useFocusEffect} from '@react-navigation/native';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Linking,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {container} from '../../core/di/container';
import {theme} from '../../core/theme';
import {maxDivergence} from '../../core/utils/detectionEditorState';
import {formatarDataHoraPtBr, formatarDataPtBr} from '../utils/dateFormat';
import {groupObjectCounts, objectDisplayName} from '../utils/objectCounts';
import {ArquivoLegado} from '../components/ArquivoLegado';
import {parecerConhecido, permiteRevogar} from '../utils/parecer';
import {useHistorico} from '../hooks/useHistorico';

export function HistoryScreen() {
  const {items, recarregar} = useHistorico();
  const [sincronizando, setSincronizando] = useState(false);
  const [classe, setClasse] = useState('');
  const [status, setStatus] = useState('');
  const [data, setData] = useState('');
  const [empresa, setEmpresa] = useState<boolean | null>(null);
  useFocusEffect(React.useCallback(() => {
    let ativo = true;
    container.configDs.carregarConfig().then(cfg => {
      if (!ativo) return;
      const conectado = Boolean(cfg.escopo);
      setEmpresa(conectado);
      if (!conectado) setStatus('');
      else void container.repo.atualizarPareceres().then(mudou => { if (ativo && mudou) return recarregar(); }).catch(() => undefined);
    }).catch(() => undefined);
    return () => { ativo = false; };
  }, [recarregar]));

  const classes = [...new Set(items.flatMap(item =>
    groupObjectCounts(item.porClasse, [...Object.keys(item.porClasse), ...Object.keys(item.porClasseConfirmada ?? {})])
      .map(([label]) => label),
  ))].sort((a, b) => objectDisplayName(a).localeCompare(objectDisplayName(b)));
  const filtrados = items.filter(item => {
    const dia = formatarDataPtBr(item.criadoEm);
    const itemStatus = item.estadoEnvio === 'revogado' ? 'revogado' : item.sincronizado ? 'enviado' : 'pendente';
    const temClasse = !classe || groupObjectCounts(item.porClasse, [
      ...Object.keys(item.porClasse), ...Object.keys(item.porClasseConfirmada ?? {}),
    ]).some(([label]) => label === classe);
    return temClasse && (!status || status === itemStatus) && dia.includes(data.trim());
  });

  const pendentesCount = items.filter(i => !i.sincronizado && i.estadoEnvio !== 'revogado').length;
  const revogadosCount = items.filter(i => i.estadoEnvio === 'revogado').length;

  const alterarEnvio = (id: string, revogar: boolean) => {
    Alert.alert(revogar ? 'Cancelar envio?' : 'Excluir contagem?', revogar
      ? 'O lote continuará registrado no Histórico e na auditoria web.'
      : 'A contagem será removida do Histórico deste aparelho.', [
      {text: 'Voltar', style: 'cancel'},
      {text: revogar ? 'Cancelar envio' : 'Excluir', style: 'destructive', onPress: async () => {
        try {
          if (revogar) await container.repo.revogarEnvio(id);
          else if (!await container.repo.excluirPendente(id)) throw new Error('O estado do envio mudou.');
        } catch (error) {
          Alert.alert('Não foi possível concluir', error instanceof Error ? error.message : String(error));
        } finally {
          await recarregar();
        }
      }},
    ]);
  };

  const abrirNoMaps = (lat?: number | null, lng?: number | null) => {
    if (lat && lng) {
      const url = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
      Linking.openURL(url).catch(() => console.log('Erro ao abrir o Google Maps'));
    }
  };

  const reenviar = async (id: string) => {
    setSincronizando(true);
    try {
      const resultado = await container.repo.reenviar(id);
      if (!resultado.sucesso) Alert.alert('Envio pendente', resultado.mensagem);
    } catch (error) {
      Alert.alert('Falha ao reenviar', String(error));
    } finally {
      await recarregar();
      setSincronizando(false);
    }
  };

  const handleSincronizarPendentes = async () => {
    setSincronizando(true);
    try {
      if (pendentesCount === 0) {
        if (empresa) {
          await container.repo.atualizarPareceres();
          await recarregar();
        }
        const regra = await container.syncApi.sincronizarRegraOperacional();
        const detalheRegra = regra
          ? `\nRegra v${regra.versao}: auditoria ${regra.toleranciaErroIaPct}% | máx. ${regra.limiteEdicaoManualPct}%.`
          : '';
        if (revogadosCount > 0) {
          Alert.alert(
            'Sem envios pendentes',
            `Não há contagens pendentes de envio (${revogadosCount} envio(s) desincronizado(s) permanece(m) no histórico).${detalheRegra}`,
          );
        } else {
          Alert.alert(
            'Tudo em dia',
            `Todas as contagens já estão sincronizadas com o servidor SIGA.${detalheRegra}`,
          );
        }
        return;
      }

      const res = await container.repo.sincronizarPendentes();
      await container.syncApi.sincronizarRegraOperacional();
      await recarregar();

      if (res.falhas === 0) {
        Alert.alert(
          'Sincronização concluída',
          `${res.enviados} contagem(ns) enviada(s) para o SIGA Web Admin com sucesso.`,
        );
      } else {
        Alert.alert(
          'Sincronização parcial',
          `Enviadas: ${res.enviados} | Falhas: ${res.falhas}\n\n${res.ultimoErro || 'Verifique a conexão ou autorização do dispositivo.'}`,
        );
      }
    } catch (err) {
      Alert.alert('Erro ao sincronizar', String(err));
    } finally {
      setSincronizando(false);
    }
  };

  return (
    <View style={styles.container}>
      {empresa && <View style={styles.syncHeader}>
        <TouchableOpacity
          style={[
            styles.syncButton,
            pendentesCount === 0 && (revogadosCount > 0 ? styles.syncButtonNeutral : styles.syncButtonOk),
            sincronizando && styles.syncButtonDisabled,
          ]}
          onPress={handleSincronizarPendentes}
          disabled={sincronizando}>
          {sincronizando ? (
            <ActivityIndicator color="#FFFFFF" size="small" />
          ) : (
            <Text style={styles.syncButtonText}>
              {pendentesCount > 0
                ? `Sincronizar Pendentes (${pendentesCount})`
                : revogadosCount > 0
                  ? `Sem pendências (${revogadosCount} ${revogadosCount === 1 ? 'desincronizado' : 'desincronizados'})`
                  : 'Tudo Sincronizado'}
            </Text>
          )}
        </TouchableOpacity>
      </View>}

      <FlatList
        data={filtrados}
        keyExtractor={i => i.id}
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          <View style={styles.filters}>
            {empresa === false && <ArquivoLegado />}
            <Text style={styles.muted}>Data da contagem</Text>
            <TextInput
              accessibilityLabel="Filtrar por data"
              value={data}
              onChangeText={setData}
              placeholder="dd/mm/aaaa"
              placeholderTextColor={theme.colors.muted}
              style={styles.dateInput}
            />
            <Text style={styles.muted}>Classe do ativo</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              {['', ...classes].map(value => (
                <TouchableOpacity key={value} style={[styles.filter, classe === value && styles.filterActive]}
                  accessibilityRole="button" accessibilityState={{selected: classe === value}} onPress={() => setClasse(value)}>
                  <Text style={styles.filterText}>{value ? objectDisplayName(value) : 'Todas as classes'}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            {empresa && (
              <>
                <Text style={styles.muted}>Status do envio</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  {[['', 'Todos'], ['pendente', 'Pendentes'], ['enviado', 'Enviados'], ['revogado', 'Desincronizados']].map(([value, label]) => (
                    <TouchableOpacity key={value} style={[styles.filter, status === value && styles.filterActive]}
                      accessibilityRole="button" accessibilityState={{selected: status === value}} onPress={() => setStatus(value)}>
                      <Text style={styles.filterText}>{label}</Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </>
            )}
          </View>
        }
        ListEmptyComponent={<Text style={styles.muted}>{items.length ? 'Nenhuma contagem corresponde aos filtros.' : 'Nenhuma contagem salva ainda.'}</Text>}
        renderItem={({item}) => (
          <View style={styles.card}>
            <Image source={{uri: item.imageUri}} style={styles.thumb} />
            <View style={styles.flex}>
              <View style={styles.cardTopRow}>
                <Text style={styles.total}>{item.totalConfirmado}</Text>
                <View style={[styles.badge, item.estadoEnvio === 'revogado' ? styles.badgeRevogado : item.sincronizado ? styles.badgeOk : styles.badgePendente]}>
                  <Text style={[styles.badgeText, item.estadoEnvio === 'revogado' ? styles.danger : item.sincronizado ? styles.badgeTextOk : styles.badgeTextPendente]}>
                    {!empresa ? 'Neste aparelho' : item.estadoEnvio === 'revogado' ? 'Desincronizado' : item.sincronizado ? 'Enviado' : item.estadoEnvio === 'incerto' ? 'Envio a confirmar' : 'Pendente'}
                  </Text>
                </View>
              </View>
              <Text style={styles.muted}>
                {formatarDataHoraPtBr(item.criadoEm)} • modelo {item.modeloVersao}
              </Text>
              {empresa && !!item.falhaEnvio && <View>
                <Text style={styles.danger}>{item.falhaEnvio}</Text>
                <TouchableOpacity accessibilityRole="button" disabled={sincronizando} onPress={() => reenviar(item.id)}>
                  <Text style={styles.filterText}>Tentar reenviar este lote</Text>
                </TouchableOpacity>
              </View>}
              {empresa && (item.sincronizado || item.estadoEnvio === 'revogado') && <Text style={styles.muted}>
                Auditoria · {parecerConhecido(item)}
                {item.recibo?.parecer ? `\n${item.recibo.parecer}` : ''}
                {item.recibo?.podeNovaTentativa ? '\nNova conferência autorizada.' : ''}
              </Text>}
              {(item.estadoEnvio === 'pendente' || (empresa && permiteRevogar(item))) && (
                <TouchableOpacity accessibilityRole="button" disabled={sincronizando} onPress={() => alterarEnvio(item.id, item.estadoEnvio !== 'pendente')}>
                  <Text style={styles.danger}>{item.estadoEnvio === 'pendente' ? 'Excluir contagem' : 'Cancelar envio'}</Text>
                </TouchableOpacity>
              )}

              {item.evidencia?.politicaLocal && <Text style={styles.muted}>
                Política local na confirmação · v{item.evidencia.politicaLocal.versao}
              </Text>}
              {item.evidencia?.tarefa && (
                <Text style={styles.muted}>
                  {item.evidencia.tarefa.etapa} · {item.evidencia.tarefa.titulo}
                  {item.evidencia.tarefa.pedidoId
                    ? '\nPedido ' + item.evidencia.tarefa.pedidoId
                    : ''}
                </Text>
              )}

              {(item.endereco || (item.latitude && item.longitude)) && (
                <TouchableOpacity
                  activeOpacity={0.7}
                  onPress={() => abrirNoMaps(item.latitude, item.longitude)}
                  style={styles.botaoLocalizacao}>
                  <Text style={styles.localizacao} numberOfLines={3}>
                    {item.endereco ? `📍 ${item.endereco}\n` : ''}
                    {item.latitude && item.longitude
                      ? `🗺️ ${item.latitude.toFixed(6)}, ${item.longitude.toFixed(6)}`
                      : ''}
                  </Text>
                </TouchableOpacity>
              )}

              {item.porClasseConfirmada && (
                <Text style={styles.muted}>
                  {groupObjectCounts(item.porClasseConfirmada, [...Object.keys(item.porClasse), ...Object.keys(item.porClasseConfirmada)])
                    .map(([label, count]) => `${objectDisplayName(label)}: ${count}${item.evidencia?.quantidadesManuais?.[label] ? ' (manual)' : ''}`)
                    .join(' • ')}
                </Text>
              )}
              {(item.porClasseConfirmada ? maxDivergence(item.porClasse, Object.fromEntries(
                Object.entries(item.porClasseConfirmada).filter(([label]) => !item.evidencia?.quantidadesManuais?.[label]),
              )) > 0 : item.totalConfirmado !== item.totalDetectado) && (
                <Text style={styles.muted}>corrigido (IA: {item.totalDetectado})</Text>
              )}
            </View>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: theme.colors.bg},
  syncHeader: {
    paddingHorizontal: theme.spacing.md,
    paddingTop: theme.spacing.md,
    paddingBottom: theme.spacing.sm,
  },
  syncButton: {
    backgroundColor: theme.colors.primary,
    paddingVertical: 12,
    borderRadius: theme.radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  syncButtonOk: {
    backgroundColor: '#198754',
  },
  syncButtonNeutral: {
    backgroundColor: '#475569',
  },
  syncButtonDisabled: {
    opacity: 0.7,
  },
  syncButtonText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 15,
  },
  list: {padding: theme.spacing.md, gap: theme.spacing.sm},
  filters: {gap: 6, marginBottom: theme.spacing.sm},
  dateInput: {backgroundColor: theme.colors.surface, color: theme.colors.text, borderRadius: theme.radius.sm, paddingHorizontal: 10, paddingVertical: 7},
  filter: {paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: theme.colors.surface, marginRight: 6, borderWidth: 1, borderColor: 'transparent'},
  filterActive: {borderColor: theme.colors.primary},
  filterText: {color: theme.colors.text},
  flex: {flex: 1},
  card: {
    flexDirection: 'row',
    gap: theme.spacing.md,
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.md,
    padding: theme.spacing.sm,
  },
  cardTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  thumb: {width: 72, height: 72, borderRadius: theme.radius.sm},
  total: {color: theme.colors.text, fontSize: theme.font.title, fontWeight: '700'},
  muted: {color: theme.colors.muted, fontSize: 13},
  badge: {paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999},
  badgeOk: {backgroundColor: '#DCFCE7'},
  badgePendente: {backgroundColor: '#FEF3C7'},
  badgeRevogado: {backgroundColor: '#FEE2E2'},
  danger: {color: '#B91C1C', fontWeight: '700'},
  badgeText: {fontSize: 11, fontWeight: '700'},
  badgeTextOk: {color: '#166534'},
  badgeTextPendente: {color: '#92400E'},
  botaoLocalizacao: {
    marginTop: 4,
    paddingVertical: 2,
  },
  localizacao: {
    color: '#0D6EFD',
    fontSize: 11,
    fontStyle: 'italic',
  },
});
