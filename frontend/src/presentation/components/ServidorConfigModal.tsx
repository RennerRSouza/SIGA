import React, {useEffect, useState} from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {container} from '../../core/di/container';
import {
  DEFAULT_SERVER_CONFIG,
  formatarJanelaHorario,
} from '../../data/datasources/AppConfigDataSource';
import {SyncResult} from '../../data/datasources/DjangoSyncDataSource';

interface Props {
  visible: boolean;
  onClose: () => void;
  onStatusChanged?: (conectado: boolean, status?: string) => void;
}

export function ServidorConfigModal({visible, onClose, onStatusChanged}: Props) {
  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER_CONFIG.serverUrl);
  const [username, setUsername] = useState(DEFAULT_SERVER_CONFIG.username);
  const [password, setPassword] = useState(DEFAULT_SERVER_CONFIG.password);
  const [deviceUuid, setDeviceUuid] = useState('');
  const [testando, setTestando] = useState(false);
  const [resultado, setResultado] = useState<SyncResult | null>(null);

  useEffect(() => {
    if (!visible) {
      return;
    }
    let ativo = true;
    container.configDs.carregarConfig().then(cfg => {
      if (!ativo) {
        return;
      }
      setServerUrl(cfg.serverUrl);
      setUsername(cfg.username);
      setPassword(cfg.password);
      setDeviceUuid(cfg.deviceUuid);
    });
    return () => {
      ativo = false;
    };
  }, [visible]);

  const handleSalvarETestar = async () => {
    setTestando(true);
    setResultado(null);
    try {
      const cfgAtualizada = await container.configDs.salvarConfig({
        serverUrl,
        username,
        password,
      });
      setServerUrl(cfgAtualizada.serverUrl);
      setDeviceUuid(cfgAtualizada.deviceUuid);

      const res = await container.syncApi.testarLogin();
      setResultado(res);
      onStatusChanged?.(res.sucesso, res.status);
    } catch (err) {
      setResultado({
        sucesso: false,
        mensagem: `Erro ao salvar configuração: ${String(err)}`,
      });
      onStatusChanged?.(false);
    } finally {
      setTestando(false);
    }
  };

  const isPendente = resultado?.statusCode === 403 && resultado?.status === 'PENDENTE';
  const bannerStyle = resultado?.sucesso
    ? styles.bannerSucesso
    : isPendente
      ? styles.bannerPendente
      : styles.bannerErro;

  const regraSincronizada = resultado?.sucesso ? resultado.regraOperacional : undefined;
  const resumoRegra = regraSincronizada
    ? `\nRegra v${regraSincronizada.versao} (${regraSincronizada.tipoOperadorAlvo}): ` +
      `Auditoria ${regraSincronizada.toleranciaErroIaPct}% | ` +
      `Edição máx. ${regraSincronizada.limiteEdicaoManualPct}%` +
      `${regraSincronizada.bloquearExcessoEdicao ? ' (Trava ativa)' : ''} | ` +
      `Horário: ${formatarJanelaHorario(regraSincronizada)}` +
      `${resultado?.dentroHorarioPermitido === false ? ' [Fora do horário]' : ''}`
    : '';

  const bannerTexto =
    isPendente
      ? `Dispositivo PENDENTE (${deviceUuid}). Aprove este aparelho em /dispositivos/ no Web Admin e toque em testar novamente.`
      : `${resultado?.mensagem || ''}${resumoRegra}`;

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.card}>
          <ScrollView showsVerticalScrollIndicator={false}>
            <Text style={styles.titulo}>Servidor SIGA (Rede Local)</Text>
            <Text style={styles.subtitulo}>
              Configure o IP do notebook rodando o Django e o usuário operador.
            </Text>

            <Text style={styles.label}>URL do Servidor Django</Text>
            <TextInput
              style={styles.input}
              value={serverUrl}
              onChangeText={setServerUrl}
              placeholder="http://192.168.1.78:8000"
              placeholderTextColor="#94A3B8"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />

            <Text style={styles.label}>Usuário (Operador)</Text>
            <TextInput
              style={styles.input}
              value={username}
              onChangeText={setUsername}
              placeholder="funcionario1"
              placeholderTextColor="#94A3B8"
              autoCapitalize="none"
              autoCorrect={false}
            />

            <Text style={styles.label}>Senha</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              placeholder="senha123"
              placeholderTextColor="#94A3B8"
              secureTextEntry
              autoCapitalize="none"
            />

            <View style={styles.uuidBox}>
              <Text style={styles.uuidLabel}>UUID deste Dispositivo</Text>
              <Text style={styles.uuidValor}>{deviceUuid || 'Gerando...'}</Text>
            </View>

            {resultado && (
              <View style={[styles.banner, bannerStyle]}>
                <Text style={styles.bannerText}>{bannerTexto}</Text>
              </View>
            )}

            <View style={styles.actions}>
              <TouchableOpacity style={styles.btnSecundario} onPress={onClose} disabled={testando}>
                <Text style={styles.btnSecTexto}>Fechar</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.btnPrimario, testando && styles.btnDesabilitado]}
                onPress={handleSalvarETestar}
                disabled={testando}>
                {testando ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <Text style={styles.btnPriTexto}>Salvar e Testar Conexão</Text>
                )}
              </TouchableOpacity>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.55)',
    justifyContent: 'center',
    padding: 20,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 20,
    maxHeight: '90%',
  },
  titulo: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#0F172A',
  },
  subtitulo: {
    fontSize: 13,
    color: '#475569',
    marginTop: 4,
    marginBottom: 16,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1E293B',
    marginBottom: 6,
  },
  input: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: '#0F172A',
    marginBottom: 12,
  },
  uuidBox: {
    backgroundColor: '#F1F5F9',
    borderRadius: 10,
    padding: 12,
    marginTop: 4,
    marginBottom: 14,
  },
  uuidLabel: {
    fontSize: 12,
    color: '#475569',
    fontWeight: '600',
  },
  uuidValor: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0F172A',
    marginTop: 2,
  },
  banner: {
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    marginBottom: 14,
  },
  bannerSucesso: {
    backgroundColor: '#DCFCE7',
    borderColor: '#16A34A',
  },
  bannerPendente: {
    backgroundColor: '#FEF3C7',
    borderColor: '#D97706',
  },
  bannerErro: {
    backgroundColor: '#FEE2E2',
    borderColor: '#DC2626',
  },
  bannerText: {
    fontSize: 13,
    color: '#0F172A',
    fontWeight: '600',
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  btnSecundario: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    justifyContent: 'center',
    alignItems: 'center',
  },
  btnSecTexto: {
    color: '#334155',
    fontWeight: '600',
  },
  btnPrimario: {
    flex: 1,
    backgroundColor: '#0D6EFD',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  btnDesabilitado: {
    opacity: 0.7,
  },
  btnPriTexto: {
    color: '#FFFFFF',
    fontWeight: '700',
  },
});
