import {NativeModules, Platform} from 'react-native';
import {db} from '../../core/database/database';

export interface AppServerConfig {
  serverUrl: string;
  username: string;
  password: string;
  deviceUuid: string;
  deviceModel: string;
  escopo?: string;
}

export interface RegraOperacionalLocal {
  tipoOperadorAlvo: string;
  toleranciaErroIaPct: number;
  limiteEdicaoManualPct: number;
  exigeJustificativa: boolean;
  bloquearExcessoEdicao: boolean;
  horarioInicio: string | null;
  horarioFim: string | null;
  versao: number;
}

export const DEFAULT_REGRA_OPERACIONAL: RegraOperacionalLocal = {
  tipoOperadorAlvo: 'FUNCIONARIO',
  toleranciaErroIaPct: 10.0,
  limiteEdicaoManualPct: 20.0,
  exigeJustificativa: true,
  bloquearExcessoEdicao: false,
  horarioInicio: null,
  horarioFim: null,
  versao: 1,
};

export const REGRA_LIVRE = {...DEFAULT_REGRA_OPERACIONAL, exigeJustificativa: false};

function parseHoraParaMinutos(hhmm: string | null | undefined): number | null {
  if (!hhmm || typeof hhmm !== 'string') {
    return null;
  }
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) {
    return null;
  }
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

// Mesmo fuso usado pelo Django ao validar data_hora_inicio.
const horarioDjango = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function estaDentroHorarioPermitido(
  regra: RegraOperacionalLocal,
  agora: Date = new Date(),
): boolean {
  const minInicio = parseHoraParaMinutos(regra.horarioInicio);
  const minFim = parseHoraParaMinutos(regra.horarioFim);
  if (minInicio === null || minFim === null) {
    return true;
  }
  const partes = Object.fromEntries(horarioDjango.formatToParts(agora).map(({type, value}) => [type, value]));
  const minAtual = Number(partes.hour) * 60 + Number(partes.minute) +
    (Number(partes.second) + agora.getUTCMilliseconds() / 1000) / 60;
  if (minInicio <= minFim) {
    return minAtual >= minInicio && minAtual <= minFim;
  }
  return minAtual >= minInicio || minAtual <= minFim;
}

export function formatarJanelaHorario(regra: RegraOperacionalLocal): string {
  const minInicio = parseHoraParaMinutos(regra.horarioInicio);
  const minFim = parseHoraParaMinutos(regra.horarioFim);
  if (minInicio === null || minFim === null) {
    return 'Sem restrição (24h)';
  }
  const iniStr = regra.horarioInicio!.trim().slice(0, 5);
  const fimStr = regra.horarioFim!.trim().slice(0, 5);
  return minInicio > minFim ? `${iniStr} às ${fimStr} (turno noturno)` : `${iniStr} às ${fimStr}`;
}

export const DEFAULT_SERVER_CONFIG: Omit<AppServerConfig, 'deviceUuid'> = {
  serverUrl: 'https://siga-web-admin-demo.onrender.com',
  username: '',
  password: '',
  deviceModel: Platform.OS === 'ios' ? 'iPhone SIGA' : 'Smartphone Android',
};

function normalizarUrl(url: string): string {
  const limpa = url.trim().replace(/\/+$/, '');
  if (!limpa) {
    return DEFAULT_SERVER_CONFIG.serverUrl;
  }
  if (!/^https?:\/\//i.test(limpa)) {
    return `https://${limpa}`;
  }
  return limpa;
}

function gerarDeviceUuid(): string {
  const prefixo = Platform.OS === 'ios' ? 'IOS' : 'ANDROID';
  let hex = '';
  for (let i = 0; i < 8; i++) {
    hex += Math.floor(Math.random() * 16).toString(16).toUpperCase();
  }
  return `${prefixo}-${hex}`;
}

export class AppConfigDataSource {
  private cachedDeviceUuid: string | null = null;
  private passwordInMemory = '';
  private configQueue: Promise<unknown> = Promise.resolve();

  private serializarConfig<T>(work: () => Promise<T>): Promise<T> {
    const result = this.configQueue.then(work);
    this.configQueue = result.catch(() => undefined);
    return result;
  }

  private get credentials(): {getPassword(): Promise<string | null>; setPassword(value: string): Promise<void>} | undefined {
    return Platform.OS === 'android' ? NativeModules.SigaCredentials : undefined;
  }

  private async loadPassword(legacy: string | undefined): Promise<string> {
    const credentials = this.credentials;
    if (!credentials) {
      return this.passwordInMemory;
    }
    let stored: string | null;
    try {
      stored = await credentials.getPassword();
    } catch {
      return '';
    }
    if (legacy !== undefined) {
      if (stored === null && legacy) {
        await credentials.setPassword(legacy);
      }
      await db.execute("DELETE FROM app_config WHERE chave = 'password'");
    }
    return stored ?? legacy ?? '';
  }

  private async upsert(chave: string, valor: string): Promise<void> {
    await db.execute(
      'INSERT OR REPLACE INTO app_config (chave, valor) VALUES (?, ?)',
      [chave, valor],
    );
  }

  carregarConfig(): Promise<AppServerConfig> {
    return this.serializarConfig(() => this.lerConfig());
  }

  private async lerConfig(): Promise<AppServerConfig> {
    const mapa: Record<string, string> = {};
    try {
      const res: any = await db.execute('SELECT chave, valor FROM app_config');
      const rows: Array<{chave?: string; valor?: string}> = Array.isArray(res.rows)
        ? res.rows
        : res.rows?._array ?? [];
      for (const row of rows) {
        if (row.chave && typeof row.valor === 'string') {
          mapa[row.chave] = row.valor;
        }
      }
    } catch {
      // Fallback silencioso quando o banco ainda não foi inicializado em testes
    }

    let deviceUuid = mapa.device_uuid || this.cachedDeviceUuid;
    if (!deviceUuid) {
      deviceUuid = gerarDeviceUuid();
      this.cachedDeviceUuid = deviceUuid;
      try {
        await this.upsert('device_uuid', deviceUuid);
      } catch {
        // Ignora erro de persistência em ambiente de mock
      }
    } else {
      this.cachedDeviceUuid = deviceUuid;
    }

    return {
      serverUrl: mapa.server_url || DEFAULT_SERVER_CONFIG.serverUrl,
      username: mapa.username || DEFAULT_SERVER_CONFIG.username,
      password: await this.loadPassword(mapa.password),
      deviceUuid,
      deviceModel: mapa.device_model || DEFAULT_SERVER_CONFIG.deviceModel,
      escopo: mapa.sessao_empresa || undefined,
    };
  }

  salvarConfig(partial: Partial<Omit<AppServerConfig, 'deviceUuid'>>): Promise<AppServerConfig> {
    return this.serializarConfig(() => this.gravarConfig(partial));
  }

  private async gravarConfig(partial: Partial<Omit<AppServerConfig, 'deviceUuid'>>): Promise<AppServerConfig> {
    if (partial.serverUrl !== undefined || partial.username !== undefined || partial.password !== undefined) {
      await this.upsert('sessao_empresa', '');
    }
    if (partial.serverUrl !== undefined) {
      await this.upsert('server_url', normalizarUrl(partial.serverUrl));
    }
    if (partial.username !== undefined) {
      await this.upsert('username', partial.username.trim());
    }
    if (partial.password !== undefined) {
      if (this.credentials) {
        await this.credentials.setPassword(partial.password);
      } else {
        this.passwordInMemory = partial.password;
      }
      await db.execute("DELETE FROM app_config WHERE chave = 'password'");
    }
    if (partial.deviceModel !== undefined) {
      await this.upsert('device_model', partial.deviceModel.trim() || DEFAULT_SERVER_CONFIG.deviceModel);
    }
    return this.lerConfig();
  }

  ativarEmpresa(cfg: AppServerConfig, empresa: string, usuario: string): Promise<void> {
    return this.serializarConfig(async () => {
      const atual = await this.lerConfig();
      if (cfg.serverUrl !== atual.serverUrl || cfg.username !== atual.username || cfg.password !== atual.password) {
        throw new Error('A configuração mudou durante o login.');
      }
      await this.upsert('sessao_empresa', JSON.stringify([cfg.serverUrl, empresa, usuario]));
    });
  }

  async sairDaEmpresa(): Promise<void> {
    await this.salvarConfig({username: '', password: ''});
  }

  async gravarCache(chave: string, valor: unknown): Promise<void> {
    await this.upsert(chave, JSON.stringify(valor));
  }

  async lerCache<T>(chave: string): Promise<T | undefined> {
    const res = await db.execute('SELECT valor FROM app_config WHERE chave = ?', [chave]);
    const valor = res.rows[0]?.valor;
    return typeof valor === 'string' ? JSON.parse(valor) : undefined;
  }

  async carregarRegraOperacional(escopo?: string): Promise<RegraOperacionalLocal> {
    escopo ??= (await this.carregarConfig()).escopo;
    if (!escopo) return {...REGRA_LIVRE};
    try {
      const res: any = await db.execute(
        'SELECT valor FROM app_config WHERE chave = ?',
        [`regra_operacional_json:${escopo}`],
      );
      const rows: Array<{valor?: string}> = Array.isArray(res.rows)
        ? res.rows
        : res.rows?._array ?? [];
      if (rows[0]?.valor) {
        const parsed = JSON.parse(rows[0].valor);
        const regra: RegraOperacionalLocal = {
          ...DEFAULT_REGRA_OPERACIONAL,
          ...parsed,
        };
        return regra;
      }
    } catch {
      // Mantém o padrão quando não há regra para esta sessão.
    }
    return {...DEFAULT_REGRA_OPERACIONAL};
  }

  async salvarRegraOperacional(regra: RegraOperacionalLocal, escopo?: string): Promise<RegraOperacionalLocal> {
    const normalizada: RegraOperacionalLocal = {
      ...DEFAULT_REGRA_OPERACIONAL,
      ...regra,
    };
    escopo ??= (await this.carregarConfig()).escopo;
    if (!escopo) return normalizada;
    try {
      await this.upsert(`regra_operacional_json:${escopo}`, JSON.stringify(normalizada));
    } catch {
      // Ignora erro de persistência em ambiente de mock
    }
    return normalizada;
  }
}
