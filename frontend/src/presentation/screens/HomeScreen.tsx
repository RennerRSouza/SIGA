import {useFocusEffect} from '@react-navigation/native';
import {NativeStackScreenProps} from '@react-navigation/native-stack';
import React, {useCallback, useEffect, useState} from 'react';
import {
  PermissionsAndroid,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {useCameraPermission} from 'react-native-vision-camera';
import Geolocation from '@react-native-community/geolocation';
import {useDemoAnalysisOptions} from '../../core/ai/demoAnalysisConfig';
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
import {groupObjectCounts, objectDisplayName} from '../utils/objectCounts';
import {RootStackParamList} from '../navigation/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Home'>;

export function HomeScreen({navigation}: Props) {
  const {hasPermission, requestPermission} = useCameraPermission();
  const {items: itemsHistorico} = useHistorico();
  const contagensRecentes = itemsHistorico.slice(0, 3);
  const [configVisible, setConfigVisible] = useState(false);
  const [conectado, setConectado] = useState<boolean | null>(null);
  const [statusDispositivo, setStatusDispositivo] = useState<string | undefined>();
  const [regra, setRegra] = useState<RegraOperacionalLocal>(DEFAULT_REGRA_OPERACIONAL);
  const [demoOptions, updateDemoOptions] = useDemoAnalysisOptions();

  const atualizarRegra = useCallback(async () => {
    try {
      const local = await container.configDs.carregarRegraOperacional();
      setRegra(local);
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
        if (!hasPermission) {
          await requestPermission();
        }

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
  }, [hasPermission, requestPermission]);

  const handleOpenGallery = async () => {
    try {
      const uri = await pickImage();
      if (uri) {
        navigation.navigate('Resultado', {
          imageUri: uri,
          useSahi2x2: demoOptions.useSahi2x2,
        });
      }
    } catch (error) {
      console.error('Erro ao abrir galeria:', error);
    }
  };

  const labelServidor =
    conectado === true
      ? 'Online'
      : statusDispositivo === 'PENDENTE'
        ? 'Pendente'
        : 'Servidor';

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
          <View>
            <Text style={styles.greeting}>SIGA Mobile</Text>
            <Text style={styles.subtitle}>Gestão de Ativos Inteligente</Text>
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

        <TouchableOpacity style={styles.actionCard} onPress={() => navigation.navigate('Tarefas')}>
          <Text style={styles.actionTitle}>Tarefas de campo</Text>
          <Text style={styles.actionDesc}>Consultar tarefas, entregas e retiradas</Text>
        </TouchableOpacity>

        <Text style={styles.sectionTitle}>Nova Contagem</Text>
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={styles.actionCard}
            activeOpacity={0.8}
            onPress={() => navigation.navigate('Camera')}>
            <Text style={styles.actionIcon}>📷</Text>
            <Text style={styles.actionTitle}>Câmera</Text>
            <Text style={styles.actionDesc}>Contagem em tempo real</Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.actionCard} activeOpacity={0.8} onPress={handleOpenGallery}>
            <Text style={styles.actionIcon}>🖼️</Text>
            <Text style={styles.actionTitle}>Galeria</Text>
            <Text style={styles.actionDesc}>Analisar foto salva</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.sahiCard}>
          <View style={styles.sahiTextCol}>
            <Text style={styles.sahiTitle}>Análise detalhada (SAHI 2×2)</Text>
            <Text style={styles.sahiSub}>
              Maior precisão em pilhas distantes • Desative para análise rápida
            </Text>
          </View>
          <Switch
            value={demoOptions.useSahi2x2}
            onValueChange={val => updateDemoOptions({useSahi2x2: val})}
            accessibilityLabel="Análise detalhada SAHI 2x2"
          />
        </View>

        <View
          style={[
            styles.ruleCard,
            !estaDentroHorarioPermitido(regra) && styles.ruleCardWarn,
          ]}>
          <View style={styles.ruleHeader}>
            <Text style={styles.ruleTitle}>
              Regra Operacional (v{regra.versao})
            </Text>
            <Text style={styles.ruleBadge}>
              {regra.tipoOperadorAlvo}
            </Text>
          </View>
          <Text style={styles.ruleMeta}>
            Auditoria: {regra.toleranciaErroIaPct}% • Edição máx.: {regra.limiteEdicaoManualPct}%
            {regra.bloquearExcessoEdicao ? ' (Trava ativa)' : ''}
          </Text>
          <Text style={styles.ruleMeta}>
            Justificativa: {regra.exigeJustificativa ? 'Obrigatória acima da margem' : 'Opcional'} • Horário: {formatarJanelaHorario(regra)}
          </Text>
          {!estaDentroHorarioPermitido(regra) && (
            <Text style={styles.ruleWarnText}>
              Fora da janela de horário permitida para envio ({formatarJanelaHorario(regra)}).
            </Text>
          )}
        </View>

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
            const dataFormatada = new Date(item.criadoEm).toLocaleString();

            const local = item.endereco
              ? item.endereco
              : item.latitude && item.longitude
                ? `${item.latitude.toFixed(5)}, ${item.longitude.toFixed(5)}`
                : 'Local não identificado';

            const resumoItens = groupObjectCounts(item.porClasseConfirmada ?? item.porClasse)
              .map(([classe, qtd]) => `${qtd}x ${objectDisplayName(classe)}`)
              .join(', ');

            const textoFinal = `Total: ${item.totalConfirmado} (${resumoItens})`;

            return (
              <View key={item.id} style={styles.historyCard}>
                <View style={styles.historyInfo}>
                  <View style={styles.historyTopRow}>
                    <Text style={styles.historyDate}>{dataFormatada}</Text>
                    <View style={[styles.syncBadge, item.sincronizado ? styles.syncOk : styles.syncPendente]}>
                      <Text style={[styles.syncText, item.sincronizado ? styles.syncTextOk : styles.syncTextPendente]}>
                        {item.sincronizado ? 'Sincronizado' : 'Pendente'}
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
          if (ok) {
            atualizarRegra();
          }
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
  greeting: {fontSize: 24, fontWeight: 'bold', color: '#1A1A1A'},
  subtitle: {fontSize: 14, color: '#666', marginTop: 4},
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
  actionRow: {flexDirection: 'row', justifyContent: 'space-between', marginBottom: 14},
  sahiCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 20,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    gap: 12,
  },
  sahiTextCol: {flex: 1},
  sahiTitle: {fontSize: 13, fontWeight: '700', color: '#0F172A'},
  sahiSub: {fontSize: 11, color: '#64748B', marginTop: 2},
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
  syncText: {fontSize: 11, fontWeight: '700'},
  syncTextOk: {color: '#166534'},
  syncTextPendente: {color: '#92400E'},
  linkText: {color: '#007AFF', fontWeight: 'bold'},
});
