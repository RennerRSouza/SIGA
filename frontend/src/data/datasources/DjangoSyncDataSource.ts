/* eslint-disable no-bitwise */
import ImageResizer from '@bam.tech/react-native-image-resizer';
import {NativeModules} from 'react-native';
import RNFS from 'react-native-fs';
import {Contagem} from '../../domain/entities/Contagem';
import {
  AppConfigDataSource,
  AppServerConfig,
  DEFAULT_SERVER_CONFIG,
  RegraOperacionalLocal,
} from './AppConfigDataSource';

export interface TarefaCampo {
  id: string;
  titulo: string;
  mensagem: string;
  aberta: boolean;
  aceita_em: string | null;
  solicitacao: {
    id: string;
    cliente: string;
    endereco: string;
    cep: string;
    inicio: string;
    fim: string;
    itens: string[];
    status_logistica?: string;
  } | null;
}

interface ClasseCatalogo {
  nome_classe: string;
  codigo_yolo: string;
}

function mobileHeaders(cfg: AppServerConfig) {
  return {
    Authorization: `Basic ${toBase64(`${cfg.username}:${cfg.password}`)}`,
    'X-Device-UUID': cfg.deviceUuid,
    'X-Device-Model': cfg.deviceModel,
  };
}

export interface SyncResult {
  sucesso: boolean;
  recibo?: Contagem['recibo'];
  antesDoUpload?: boolean;
  statusCode?: number;
  status?: string;
  mensagem?: string;
  regraOperacional?: RegraOperacionalLocal;
  dentroHorarioPermitido?: boolean;
}

export function parseRegraOperacional(raw: any): RegraOperacionalLocal | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  if (
    raw.tolerancia_erro_ia_pct === undefined &&
    raw.limite_edicao_manual_pct === undefined &&
    raw.tipo_operador_alvo === undefined
  ) {
    return null;
  }
  const tolerancia = Number(raw.tolerancia_erro_ia_pct);
  const limite = Number(raw.limite_edicao_manual_pct);
  const versao = Number(raw.versao);
  const normHora = (v: any): string | null =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, 5) : null;

  return {
    tipoOperadorAlvo:
      typeof raw.tipo_operador_alvo === 'string' ? raw.tipo_operador_alvo : 'FUNCIONARIO',
    toleranciaErroIaPct: Number.isFinite(tolerancia) ? tolerancia : 10.0,
    limiteEdicaoManualPct: Number.isFinite(limite) ? limite : 20.0,
    exigeJustificativa: raw.exige_justificativa !== false,
    bloquearExcessoEdicao: Boolean(raw.bloquear_excesso_edicao),
    horarioInicio: normHora(raw.horario_inicio),
    horarioFim: normHora(raw.horario_fim),
    versao: Number.isFinite(versao) && versao > 0 ? versao : 1,
  };
}

export interface ItemSyncPayload {
  classe_codigo: string;
  qtd_detectada_ia: number;
  qtd_confirmada_humano: number;
  justificativa: string;
  foto_base64?: string;
}

function toBase64(str: string): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
  let output = '';
  for (let i = 0; i < str.length; i += 3) {
    const a = str.charCodeAt(i);
    const b = str.charCodeAt(i + 1);
    const c = str.charCodeAt(i + 2);

    const enc1 = a >> 2;
    const enc2 = ((a & 3) << 4) | (b >> 4);
    let enc3 = ((b & 15) << 2) | (c >> 6);
    let enc4 = c & 63;

    if (isNaN(b)) {
      enc3 = enc4 = 64;
    } else if (isNaN(c)) {
      enc4 = 64;
    }
    output += chars.charAt(enc1) + chars.charAt(enc2) + chars.charAt(enc3) + chars.charAt(enc4);
  }
  return output;
}

export function montarItensPayload(c: Contagem): ItemSyncPayload[] {
  if (c.porClasseConfirmada !== undefined) {
    const labels = [...new Set([...Object.keys(c.porClasse), ...Object.keys(c.porClasseConfirmada)])];
    if (labels.length > 0) {
      return labels.map(codigo => ({
        classe_codigo: codigo,
        qtd_detectada_ia: c.porClasse[codigo] ?? 0,
        qtd_confirmada_humano: c.porClasseConfirmada?.[codigo] ?? 0,
        justificativa: c.justificativa || '',
      }));
    }
  }
  // Compatibilidade com registros antigos que não têm a confirmação por classe.
  const entries = Object.entries(c.porClasse);
  if (entries.length === 0) {
    return [
      {
        classe_codigo: 'mesa_bistro',
        qtd_detectada_ia: c.totalDetectado,
        qtd_confirmada_humano: c.totalConfirmado,
        justificativa: c.justificativa || '',
      },
    ];
  }

  if (entries.length === 1) {
    const [codigo, qtd] = entries[0];
    return [
      {
        classe_codigo: codigo,
        qtd_detectada_ia: qtd,
        qtd_confirmada_humano: c.totalConfirmado,
        justificativa: c.justificativa || '',
      },
    ];
  }

  if (c.totalConfirmado === c.totalDetectado) {
    return entries.map(([codigo, qtd]) => ({
      classe_codigo: codigo,
      qtd_detectada_ia: qtd,
      qtd_confirmada_humano: qtd,
      justificativa: c.justificativa || '',
    }));
  }

  const somaIA = entries.reduce((acc, [, qtd]) => acc + qtd, 0);
  if (somaIA <= 0) {
    return entries.map(([codigo, qtd], idx) => ({
      classe_codigo: codigo,
      qtd_detectada_ia: qtd,
      qtd_confirmada_humano: idx === 0 ? c.totalConfirmado : 0,
      justificativa: c.justificativa || '',
    }));
  }

  const itens: ItemSyncPayload[] = entries.map(([codigo, qtd]) => ({
    classe_codigo: codigo,
    qtd_detectada_ia: qtd,
    qtd_confirmada_humano: Math.max(0, Math.round((qtd / somaIA) * c.totalConfirmado)),
    justificativa: c.justificativa || '',
  }));

  const somaAtual = itens.reduce((acc, it) => acc + it.qtd_confirmada_humano, 0);
  const diff = c.totalConfirmado - somaAtual;
  if (diff !== 0) {
    let bestIdx = 0;
    for (let i = 1; i < itens.length; i++) {
      if (itens[i].qtd_detectada_ia > itens[bestIdx].qtd_detectada_ia) {
        bestIdx = i;
      }
    }
    const ajustado = itens[bestIdx].qtd_confirmada_humano + diff;
    if (ajustado >= 0) {
      itens[bestIdx].qtd_confirmada_humano = ajustado;
    } else {
      let restante = -diff;
      for (const it of itens) {
        const tirar = Math.min(it.qtd_confirmada_humano, restante);
        it.qtd_confirmada_humano -= tirar;
        restante -= tirar;
      }
    }
  }

  return itens;
}

async function lerFotoBase64(imageUri: string): Promise<string | undefined> {
  if (!imageUri) {
    return undefined;
  }
  try {
    const resized = await ImageResizer.createResizedImage(
      imageUri,
      1024,
      1024,
      'JPEG',
      75,
      0,
      undefined,
      false,
      {mode: 'contain', onlyScaleDown: true},
    );
    try {
      const targetPath = resized.path || resized.uri.replace('file://', '');
      if (!targetPath) {
        return undefined;
      }
      const b64 = await RNFS.readFile(targetPath, 'base64');
      return b64 || undefined;
    } finally {
      if (resized.path) {
        RNFS.unlink(resized.path).catch(() => undefined);
      }
    }
  } catch {
    return undefined;
  }
}

async function lerJsonSeguro(response: Response): Promise<any> {
  const text = await response.text();
  if (!text) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    return {raw: text.slice(0, 200)};
  }
}

const DEFAULT_TIMEOUT_MS = 20_000;
const UPLOAD_TIMEOUT_MS = 45_000;

async function fetchComTimeout(url: string, options: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {...options, signal: controller.signal});
  } finally {
    clearTimeout(timer);
  }
}

function formatarErroConexao(serverUrl: string, error: unknown, acao: 'login' | 'sync'): string {
  const isAbort = (error as {name?: string} | null)?.name === 'AbortError' || String(error).includes('AbortError');
  if (isAbort) {
    return acao === 'sync'
      ? `Tempo limite excedido ao enviar para ${serverUrl}. Tente novamente pelo Histórico.`
      : `Tempo limite excedido ao conectar com ${serverUrl}. Tente novamente em alguns segundos.`;
  }
  return acao === 'sync'
    ? `Falha de conexão com ${serverUrl}: ${String(error)}`
    : `Não foi possível alcançar ${serverUrl}: ${String(error)}`;
}

export class DjangoSyncDataSource {
  private catalogo?: {servidor: string; usuario: string; escopo?: string; expira: number; classes: ClasseCatalogo[]};
  constructor(
    private readonly configDs?: AppConfigDataSource,
    private readonly deviceUuidFallback: string = 'ANDROID-LOCAL-01',
    private readonly exigirSessao = false,
  ) {}

  private async obterConfig(login = false, escopo?: string): Promise<AppServerConfig> {
    if (this.configDs) {
      const cfg = await this.configDs.carregarConfig();
      if (!login && this.exigirSessao && (!cfg.escopo || (escopo && escopo !== cfg.escopo))) {
        throw new Error('Entre na conta da empresa para continuar.');
      }
      return cfg;
    }
    return {
      ...DEFAULT_SERVER_CONFIG,
      deviceUuid: this.deviceUuidFallback,
    };
  }

  async listarTarefas(): Promise<TarefaCampo[]> {
    const cfg = await this.obterConfig();
    const response = await fetchComTimeout(`${cfg.serverUrl}/api/tarefas/`, {
      method: 'GET',
      headers: mobileHeaders(cfg),
    });
    const data = await lerJsonSeguro(response);
    if (!response.ok || !Array.isArray(data)) {
      throw new Error(data.detail || data.error || `Falha ao consultar tarefas (HTTP ${response.status}).`);
    }
    return data;
  }

  async revogarInventario(id: string, escopo?: string): Promise<void> {
    const cfg = await this.obterConfig(false, escopo);
    const response = await fetchComTimeout(
      `${cfg.serverUrl}/api/inventarios/${encodeURIComponent(id)}/revogar/`,
      {method: 'POST', headers: mobileHeaders(cfg)},
    );
    const data = await lerJsonSeguro(response);
    if (!response.ok || data.status !== 'REVOGADO') {
      throw new Error(data.error || data.detail || `Falha ao revogar envio (HTTP ${response.status}).`);
    }
  }

  private async carregarCatalogo(cfg: AppServerConfig): Promise<ClasseCatalogo[] | undefined> {
    if (!this.configDs) return undefined;
    const cache = this.catalogo;
    if (cache?.servidor === cfg.serverUrl && cache.usuario === cfg.username && cache.escopo === cfg.escopo && cache.expira > Date.now()) {
      return cache.classes;
    }
    try {
      const response = await fetchComTimeout(`${cfg.serverUrl}/api/catalogo/`, {
        headers: mobileHeaders(cfg),
      });
      const classes = await lerJsonSeguro(response);
      if (response.ok && Array.isArray(classes)) {
        this.catalogo = {servidor: cfg.serverUrl, usuario: cfg.username, escopo: cfg.escopo, expira: Date.now() + 60_000, classes};
        return classes;
      }
    } catch {
      // O envio usa os códigos originais quando o catálogo está indisponível.
    }
    return undefined;
  }

  async listarAtivosDetectaveis(escopo: string): Promise<ClasseCatalogo[]> {
    const cfg = await this.obterConfig(false, escopo);
    const chave = `catalogo:${escopo}`;
    const classes = await this.carregarCatalogo(cfg);
    if (classes) {
      await this.configDs?.gravarCache(chave, classes);
      return classes;
    }
    const cache = await this.configDs?.lerCache<ClasseCatalogo[]>(chave);
    if (!cache) throw new Error('Conecte-se à empresa para carregar o catálogo de ativos.');
    return cache;
  }

  async aceitarTarefa(id: string): Promise<{aceitaEm: string} | 'conflito'> {
    const cfg = await this.obterConfig();
    const response = await fetchComTimeout(
      `${cfg.serverUrl}/api/tarefas/${encodeURIComponent(id)}/aceitar/`,
      {method: 'POST', headers: mobileHeaders(cfg)},
    );
    if (response.status === 409) return 'conflito';
    const data = await lerJsonSeguro(response);
    if (!response.ok || typeof data.aceita_em !== 'string') {
      throw new Error(data.detail || data.error || `Falha ao aceitar tarefa (HTTP ${response.status}).`);
    }
    return {aceitaEm: data.aceita_em};
  }

  async testarLogin(): Promise<SyncResult> {
    const cfg = await this.obterConfig(true);
    const url = `${cfg.serverUrl}/api/login/`;
    try {
      const response = await fetchComTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Device-UUID': cfg.deviceUuid,
          'X-Device-Model': cfg.deviceModel,
        },
        body: JSON.stringify({
          username: cfg.username,
          password: cfg.password,
        }),
      });
      const data = await lerJsonSeguro(response);

      if (response.status === 200) {
        const regra = parseRegraOperacional(data.regra_operacional);
        if (this.exigirSessao) {
          if (!data.empresa_id || !data.usuario_id || data.empresa_id === 'None') {
            return {sucesso: false, mensagem: 'O servidor não identificou a conta da empresa.'};
          }
          await this.configDs?.ativarEmpresa(cfg, data.empresa_id, data.usuario_id);
        }
        if (regra) {
          const escopo = this.exigirSessao ? JSON.stringify([cfg.serverUrl, data.empresa_id, data.usuario_id]) : undefined;
          await this.configDs?.salvarRegraOperacional?.(regra, escopo);
        }
        return {
          sucesso: true,
          statusCode: 200,
          status: data.dispositivo?.status_autorizacao || 'AUTORIZADO',
          mensagem: data.message || 'Conectado ao servidor SIGA e dispositivo autorizado!',
          regraOperacional: regra ?? undefined,
          dentroHorarioPermitido: data.regra_operacional?.dentro_horario_permitido !== false,
        };
      }

      return {
        sucesso: false,
        statusCode: response.status,
        status: data.status_autorizacao,
        mensagem: data.error || data.detail || `Erro HTTP ${response.status}`,
      };
    } catch (error) {
      return {
        sucesso: false,
        mensagem: formatarErroConexao(cfg.serverUrl, error, 'login'),
      };
    }
  }

  async sincronizarRegraOperacional(escopo?: string): Promise<RegraOperacionalLocal | null> {
    const cfg = await this.obterConfig(false, escopo);
    const url = `${cfg.serverUrl}/api/regras/`;
    try {
      const response = await fetchComTimeout(url, {
        method: 'GET',
        headers: mobileHeaders(cfg),
      });
      if (response.status === 200) {
        const data = await lerJsonSeguro(response);
        const regra = parseRegraOperacional(data);
        if (regra) {
          await this.configDs?.salvarRegraOperacional?.(regra, cfg.escopo);
          return regra;
        }
      }
    } catch {
      // Offline ou servidor inacessível: mantém regra salva localmente
    }
    return (await this.configDs?.carregarRegraOperacional?.(cfg.escopo)) ?? null;
  }

  async sincronizarContagem(c: Contagem, escopo?: string): Promise<SyncResult> {
    const cfg = await this.obterConfig(false, escopo);
    const url = `${cfg.serverUrl}/api/sincronizar/`;

    if (await NativeModules.SigaNetwork?.hasActiveNetwork() === false) {
      return {sucesso: false, antesDoUpload: true, mensagem: 'Aparelho sem rede. Reconecte e tente novamente.'};
    }

    const itens = montarItensPayload(c);
    const catalogo = await this.carregarCatalogo(cfg);
    if (catalogo) {
      const normalize = (value: string) => value.toLowerCase().replace(/-/g, '_');
      for (const item of itens) {
        const code = normalize(item.classe_codigo);
        const asset = catalogo.find(classe => normalize(classe.codigo_yolo) === code)
          ?? catalogo.find(classe => normalize(classe.nome_classe) === code);
        if (asset) item.classe_codigo = asset.codigo_yolo;
      }
    }
    let fotoB64: string | undefined;
    try {
      fotoB64 = c.evidencia?.fotoResultadoUri
        ? await RNFS.readFile(c.evidencia.fotoResultadoUri.replace(/^file:\/\//, ''), 'base64')
        : await lerFotoBase64(c.imageUri);
      if (c.evidencia?.fotoResultadoUri && !fotoB64) {
        throw new Error('A captura do resultado está vazia.');
      }
    } catch {
      return {sucesso: false, antesDoUpload: true, mensagem: 'Não foi possível preparar a foto marcada. A contagem permanece pendente.'};
    }
    if (fotoB64 && itens.length > 0) {
      if (fotoB64.length > 6_990_508) {
        return {sucesso: false, antesDoUpload: true, mensagem: 'A foto excede o limite de 5 MB. A contagem permanece pendente.'};
      }
      itens[0].foto_base64 = fotoB64;
    }

    const dataHoraIso = new Date(c.criadoEm).toISOString();
    const latLong =
      c.latitude !== null &&
      c.latitude !== undefined &&
      c.longitude !== null &&
      c.longitude !== undefined
        ? `${c.latitude.toFixed(6)},${c.longitude.toFixed(6)}`
        : '';

    const tarefa = c.evidencia?.tarefa;
    const payload = {
      id: c.id,
      data_hora_inicio: dataHoraIso,
      data_hora_fim: dataHoraIso,
      lat_long: latLong,
      itens,
      ...(tarefa?.pedidoId && {
        tarefa_id: tarefa.tarefaId,
        etapa_locacao: tarefa.etapa === 'Entrega' ? 'ENTREGA' : 'DEVOLUCAO',
      }),
    };

    try {
      const response = await fetchComTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...mobileHeaders(cfg),
        },
        body: JSON.stringify(payload),
      }, UPLOAD_TIMEOUT_MS);

      const responseJson = await lerJsonSeguro(response);
      const regraAtualizada = parseRegraOperacional(responseJson?.regra_operacional);
      if (regraAtualizada) {
        await this.configDs?.salvarRegraOperacional?.(regraAtualizada, cfg.escopo);
      }

      if (response.status === 201) {
        return {
          sucesso: true,
          statusCode: 201,
          status: responseJson.status,
          recibo: responseJson.id === c.id && typeof responseJson.status === 'string'
            ? {id: c.id, status: responseJson.status, timestamp: responseJson.timestamp} : undefined,
          mensagem: responseJson.message,
          regraOperacional: regraAtualizada ?? undefined,
        };
      }

      if (response.status === 422) {
        return {
          sucesso: false,
          statusCode: 422,
          mensagem: `Regra operacional (422): ${JSON.stringify(responseJson.detalhes || responseJson.error)}`,
          regraOperacional: regraAtualizada ?? undefined,
        };
      }

      return {
        sucesso: false,
        statusCode: response.status,
        status: responseJson.status_autorizacao,
        mensagem: responseJson.error || responseJson.detail || `Erro HTTP ${response.status}: ${JSON.stringify(responseJson)}`,
      };
    } catch (error) {
      return {
        sucesso: false,
        mensagem: formatarErroConexao(cfg.serverUrl, error, 'sync'),
      };
    }
  }
}
