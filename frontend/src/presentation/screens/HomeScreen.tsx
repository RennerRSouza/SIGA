import {useFocusEffect} from '@react-navigation/native';
import {NativeStackScreenProps} from '@react-navigation/native-stack';
import React, {useCallback, useEffect, useState} from 'react';
import {
  Image,
  PermissionsAndroid,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Geolocation from '@react-native-community/geolocation';
import {container} from '../../core/di/container';
import {pickImage} from '../../core/gallery/pickImage';
import {
  DEFAULT_REGRA_OPERACIONAL,
  RegraOperacionalLocal,
  estaDentroHorarioPermitido,
  formatarJanelaHorario,
} from '../../data/datasources/AppConfigDataSource';
import {ServidorConfigModal} from '../components/ServidorConfigModal';
import {useHistorico} from '../hooks/useHistorico';
import {formatarDataHoraPtBr} from '../utils/dateFormat';
import {groupObjectCounts, objectDisplayName} from '../utils/objectCounts';
import {RootStackParamList} from '../navigation/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Home'>;

export function HomeScreen({navigation}: Props) {
  const {items: itemsHistorico, recarregar} = useHistorico();
  const contagensRecentes = itemsHistorico.slice(0, 3);
  const [configVisible, setConfigVisible] = useState(false);
  const [conectado, setConectado] = useState<boolean | null>(null);
  const [statusDispositivo, setStatusDispositivo] = useState<string | undefined>();
  const [regra, setRegra] = useState<RegraOperacionalLocal>(DEFAULT_REGRA_OPERACIONAL);

  const atualizarRegra = useCallback(async () => {
    try {
      const empresa = Boolean((await container.configDs.carregarConfig()).escopo);
      setConectado(empresa);
      const local = await container.configDs.carregarRegraOperacional();
      setRegra(local);
      if (!empresa) return;
    } catch {
      // ignora em ambiente sem DB
    }
    try {
      const remota = await container.syncApi.sincronizarRegraOperacional();
      if (remota) {
        setRegra(remota);
      }
    } catch {
      // offline mantém regra local
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      atualizarRegra();
    }, [atualizarRegra]),
  );

  useEffect(() => {
    async function solicitarPermissoesIniciais() {
      try {
        if (Platform.OS === 'android') {
          const locationPermission = await PermissionsAndroid.check(
            PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
          );
          if (!locationPermission) {
            await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
          }
        } else {
          Geolocation.requestAuthorization();
        }
      } catch (error) {
        console.warn('Erro ao solicitar permissões iniciais:', error);
      }
    }

    solicitarPermissoesIniciais();
  }, []);

  const handleOpenGallery = async () => {
    try {
      const uri = await pickImage();
      if (uri) {
        navigation.navigate('Camera', {initialImageUri: uri, imagemRecebidaEm: Date.now()});
      }
    } catch (error) {
      console.error('Erro ao abrir galeria:', error);
    }
  };

  const labelServidor =
    conectado === true
      ? 'Empresa'
      : statusDispositivo === 'PENDENTE'
        ? 'Pendente'
        : 'Entrar na empresa';

  const badgeServidorStyle =
    conectado === true
      ? styles.serverPillOk
      : statusDispositivo === 'PENDENTE'
        ? styles.serverPillWarn
        : styles.serverPillNeutral;

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="dark-content" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.header}>
          <View style={styles.brandRow}>
            <Image
              source={require('../../../assets/branding/siga-logo.png')}
              style={styles.brandLogo}
              accessibilityLabel="Logo SIGA"
            />
            <View>
              <Text style={styles.greeting}>SIGA</Text>
              <Text style={styles.subtitle}>Gestão inteligente de ativos</Text>
            </View>
          </View>
          <TouchableOpacity
            style={styles.configButton}
            activeOpacity={0.8}
            onPress={() => setConfigVisible(true)}>
            <View style={styles.avatarContainer}>
              <Text style={styles.avatarText}>⚙️</Text>
            </View>
            <View style={[styles.serverPill, badgeServidorStyle]}>
              <Text style={styles.serverPillText}>{labelServidor}</Text>
            </View>
          </TouchableOpacity>
        </View>

        {conectado !== true && <Text style={styles.subtitle}>Auditoria Livre</Text>}
        {conectado === true && <TouchableOpacity style={styles.actionCard} onPress={() => navigation.navigate('Tarefas')}>
          <Text style={styles.actionTitle}>Tarefas de campo</Text>
          <Text style={styles.actionDesc}>Consultar tarefas, entregas e retiradas</Text>
        </TouchableOpacity>}
        {conectado === true && <TouchableOpacity accessibilityRole="button" style={styles.logoutButton} onPress={async () => {
          await container.configDs.sairDaEmpresa();
          setStatusDispositivo(undefined);
          await Promise.all([atualizarRegra(), recarregar()]);
        }}>
          <Text style={styles.logoutText}>Sair da empresa</Text>
        </TouchableOpacity>}

        <Text style={styles.sectionTitle}>Nova Contagem</Text>
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={styles.actionCard}
            activeOpacity={0.8}
            onPress={() => navigation.navigate('Camera')}>
            <Text style={styles.actionIcon}>📷</Text>
            <Text style={styles.actionTitle}>Câmera</Text>
            <Text style={styles.actionDesc}>Tirar foto com a câmera</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.actionCard} activeOpacity={0.8} onPress={handleOpenGallery}>
            <Text style={styles.actionIcon}>🖼️</Text>
            <Text style={styles.actionTitle}>Galeria</Text>
            <Text style={styles.actionDesc}>Analisar foto salva</Text>
          </TouchableOpacity>
        </View>

        {conectado === true && <View
          style={[
            styles.ruleCard,
            !estaDentroHorarioPermitido(regra) && styles.ruleCardWarn,
          ]}>
          <View style={styles.ruleHeader}>
            <Text style={styles.ruleTitle}>Regra Operacional (v{regra.versao})</Text>
            <Text style={styles.ruleBadge}>{regra.tipoOperadorAlvo}</Text>
          </View>
          <Text style={styles.ruleMeta}>
            Auditoria: {regra.toleranciaErroIaPct}% • Edição máx.: {regra.limiteEdicaoManualPct}%
            {regra.bloquearExcessoEdicao ? ' (Trava ativa)' : ''}
          </Text>
          <Text style={styles.ruleMeta}>
            Justificativa: {regra.exigeJustificativa ? 'Obrigatória acima da margem' : 'Opcional'} • Horário:{' '}
            {formatarJanelaHorario(regra)}
          </Text>
          {!estaDentroHorarioPermitido(regra) && (
            <Text style={styles.ruleWarnText}>
              Fora da janela de horário permitida para envio ({formatarJanelaHorario(regra)}).
            </Text>
          )}
        </View>}

        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitleNoMargin}>Últimas Contagens</Text>
          <TouchableOpacity onPress={() => navigation.navigate('Historico')}>
            <Text style={styles.linkText}>Ver tudo</Text>
          </TouchableOpacity>
        </View>

        {contagensRecentes.length === 0 ? (
          <Text style={styles.emptyText}>Nenhuma contagem salva ainda.</Text>
        ) : (
          contagensRecentes.map(item => {
            const dataFormatada = formatarDataHoraPtBr(item.criadoEm);
            const local = item.endereco
              ? item.endereco
              : item.latitude && item.longitude
                ? `${item.latitude.toFixed(5)}, ${item.longitude.toFixed(5)}`
                : 'Local não identificado';

            const resumoItens = groupObjectCounts(item.porClasseConfirmada ?? item.porClasse)
              .map(([classe, qtd]) => `${qtd}x ${objectDisplayName(classe)}`)
              .join(', ');

            const textoFinal = `Total: ${item.totalConfirmado} (${resumoItens})`;
            const badge = conectado !== true
              ? {label: 'Neste aparelho', box: styles.syncLocal, text: styles.syncTextLocal}
              : item.estadoEnvio === 'revogado'
                ? {label: 'Desincronizado', box: styles.syncRevogado, text: styles.syncTextRevogado}
                : item.sincronizado
                  ? {label: 'Sincronizado', box: styles.syncOk, text: styles.syncTextOk}
                  : item.estadoEnvio === 'incerto'
                    ? {label: 'Envio a confirmar', box: styles.syncPendente, text: styles.syncTextPendente}
                    : {label: 'Pendente', box: styles.syncPendente, text: styles.syncTextPendente};

            return (
              <View key={item.id} style={styles.historyCard}>
                <View style={styles.historyInfo}>
                  <View style={styles.historyTopRow}>
                    <Text style={styles.historyDate}>{dataFormatada}</Text>
                    <View style={[styles.syncBadge, badge.box]}>
                      <Text style={[styles.syncText, badge.text]}>
                        {badge.label}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.historyLocal} numberOfLines={1}>
                    📍 {local}
                  </Text>
                  <Text style={styles.historyItems} numberOfLines={1}>
                    {textoFinal}
                  </Text>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      <ServidorConfigModal
        visible={configVisible}
        onClose={() => {
          setConfigVisible(false);
          atualizarRegra();
        }}
        onStatusChanged={(ok, status) => {
          setConectado(ok);
          setStatusDispositivo(status);
          atualizarRegra();
          recarregar();
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {flex: 1, backgroundColor: '#F4F6F9'},
  scroll: {padding: 24},
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 32,
    marginTop: 16,
  },
  brandRow: {flexDirection: 'row', alignItems: 'center', gap: 12},
  brandLogo: {width: 46, height: 46, borderRadius: 12},
  greeting: {fontSize: 24, fontWeight: 'bold', color: '#1A1A1A'},
  subtitle: {fontSize: 13, color: '#64748B', marginTop: 4},
  logoutButton: {alignSelf: 'flex-start', paddingVertical: 6, marginTop: 6, marginBottom: 16},
  logoutText: {fontSize: 13, color: '#64748B', fontWeight: '600'},
  configButton: {alignItems: 'center'},
  avatarContainer: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: '#E0E7FF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarText: {fontSize: 22},
  serverPill: {
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  serverPillNeutral: {backgroundColor: '#E2E8F0'},
  serverPillOk: {backgroundColor: '#DCFCE7'},
  serverPillWarn: {backgroundColor: '#FEF3C7'},
  serverPillText: {fontSize: 11, fontWeight: '700', color: '#0F172A'},
  sectionTitle: {fontSize: 18, fontWeight: '600', color: '#1A1A1A', marginBottom: 16},
  ruleCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 14,
    marginBottom: 24,
    borderLeftWidth: 4,
    borderLeftColor: '#0D6EFD',
  },
  ruleCardWarn: {
    borderLeftColor: '#DC2626',
    backgroundColor: '#FEF2F2',
  },
  ruleHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  ruleTitle: {fontSize: 14, fontWeight: '700', color: '#0F172A'},
  ruleBadge: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1E40AF',
    backgroundColor: '#DBEAFE',
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  ruleMeta: {fontSize: 12, color: '#475569', marginTop: 2},
  ruleWarnText: {fontSize: 12, fontWeight: '700', color: '#B91C1C', marginTop: 6},
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  sectionTitleNoMargin: {fontSize: 18, fontWeight: '600', color: '#1A1A1A'},
  emptyText: {color: '#999', fontSize: 14, fontStyle: 'italic', textAlign: 'center', marginTop: 16},
  actionRow: {flexDirection: 'row', justifyContent: 'space-between', marginBottom: 16},
  actionCard: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    padding: 20,
    borderRadius: 16,
    marginHorizontal: 4,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  actionIcon: {fontSize: 32, marginBottom: 12},
  actionTitle: {fontSize: 16, fontWeight: 'bold', color: '#1A1A1A'},
  actionDesc: {fontSize: 12, color: '#666', textAlign: 'center', marginTop: 4},
  historyCard: {
    backgroundColor: '#FFFFFF',
    padding: 16,
    borderRadius: 12,
    marginBottom: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 1},
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 1,
  },
  historyInfo: {flex: 1},
  historyTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  historyDate: {fontSize: 12, color: '#999'},
  historyLocal: {fontSize: 14, fontWeight: '500', color: '#1A1A1A', marginBottom: 4},
  historyItems: {fontSize: 14, color: '#0056b3', fontWeight: '600'},
  syncBadge: {paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999},
  syncOk: {backgroundColor: '#DCFCE7'},
  syncPendente: {backgroundColor: '#FEF3C7'},
  syncRevogado: {backgroundColor: '#FEE2E2'},
  syncLocal: {backgroundColor: '#E2E8F0'},
  syncText: {fontSize: 11, fontWeight: '700'},
  syncTextOk: {color: '#166534'},
  syncTextPendente: {color: '#92400E'},
  syncTextRevogado: {color: '#B91C1C'},
  syncTextLocal: {color: '#334155'},
  linkText: {color: '#007AFF', fontWeight: 'bold'},
});
