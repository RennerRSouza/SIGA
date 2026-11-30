import React, {useState} from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {container} from '../../core/di/container';
import {theme} from '../../core/theme';
import {maxDivergence} from '../../core/utils/detectionEditorState';
import {groupObjectCounts, objectDisplayName} from '../utils/objectCounts';
import {useHistorico} from '../hooks/useHistorico';

export function HistoryScreen() {
  const {items, recarregar} = useHistorico();
  const [sincronizando, setSincronizando] = useState(false);

  const pendentesCount = items.filter(i => !i.sincronizado).length;

  const abrirNoMaps = (lat?: number | null, lng?: number | null) => {
    if (lat && lng) {
      const url = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
      Linking.openURL(url).catch(() => console.log('Erro ao abrir o Google Maps'));
    }
  };

  const handleSincronizarPendentes = async () => {
    setSincronizando(true);
    try {
      if (pendentesCount === 0) {
        const regra = await container.syncApi.sincronizarRegraOperacional();
        const detalheRegra = regra
          ? `\nRegra v${regra.versao}: auditoria ${regra.toleranciaErroIaPct}% | máx. ${regra.limiteEdicaoManualPct}%.`
          : '';
        Alert.alert(
          'Tudo em dia',
          `Todas as contagens já estão sincronizadas com o servidor SIGA.${detalheRegra}`,
        );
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
      <View style={styles.syncHeader}>
        <TouchableOpacity
          style={[
            styles.syncButton,
            pendentesCount === 0 && styles.syncButtonOk,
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
                : 'Tudo Sincronizado'}
            </Text>
          )}
        </TouchableOpacity>
      </View>

      <FlatList
        data={items}
        keyExtractor={i => i.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Text style={styles.muted}>Nenhuma contagem salva ainda.</Text>}
        renderItem={({item}) => (
          <View style={styles.card}>
            <Image source={{uri: item.imageUri}} style={styles.thumb} />
            <View style={styles.flex}>
              <View style={styles.cardTopRow}>
                <Text style={styles.total}>{item.totalConfirmado}</Text>
                <View style={[styles.badge, item.sincronizado ? styles.badgeOk : styles.badgePendente]}>
                  <Text style={[styles.badgeText, item.sincronizado ? styles.badgeTextOk : styles.badgeTextPendente]}>
                    {item.sincronizado ? (item.evidencia?.tarefa ? 'Contagem enviada' : 'Sincronizado') : 'Pendente'}
                  </Text>
                </View>
              </View>
              <Text style={styles.muted}>
                {new Date(item.criadoEm).toLocaleString()} • modelo {item.modeloVersao}
              </Text>

              {item.evidencia?.tarefa && (
                <Text style={styles.muted}>
                  {item.evidencia.tarefa.etapa} · {item.evidencia.tarefa.titulo}
                  {item.evidencia.tarefa.pedidoId
                    ? '\nPedido ' + item.evidencia.tarefa.pedidoId + ' · vínculo pela auditoria web'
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
                    .map(([label, count]) => `${objectDisplayName(label)}: ${count}`)
                    .join(' • ')}
                </Text>
              )}
              {(item.totalConfirmado !== item.totalDetectado ||
                (item.porClasseConfirmada && maxDivergence(item.porClasse, item.porClasseConfirmada) > 0)) && (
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
  syncButtonDisabled: {
    opacity: 0.7,
  },
  syncButtonText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 15,
  },
  list: {padding: theme.spacing.md, gap: theme.spacing.sm},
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
