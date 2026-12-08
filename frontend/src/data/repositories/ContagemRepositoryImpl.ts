import {Contagem} from '../../domain/entities/Contagem';
import {ContagemRepository, SyncPendentesResumo} from '../../domain/repositories/ContagemRepository';
import {SqliteContagemDataSource} from '../datasources/SqliteContagemDataSource';
import {DjangoSyncDataSource, SyncResult} from '../datasources/DjangoSyncDataSource';
import {orientarFalha} from '../datasources/orientarFalha';
import {fromRow, toRow} from '../models/ContagemDto';

export class ContagemRepositoryImpl implements ContagemRepository {
  public ultimoResultadoSync: SyncResult | null = null;
  private readonly emEnvio = new Set<string>();

  constructor(
    private readonly ds: SqliteContagemDataSource,
    private readonly persistImage: (uri: string, id: string) => Promise<string>,
    private readonly api?: DjangoSyncDataSource,
    private readonly obterEscopo?: () => Promise<string>,
  ) {}

  async salvar(c: Contagem, escopoEsperado?: string): Promise<void> {
    const escopo = await this.obterEscopo?.();
    if (escopoEsperado !== undefined && escopoEsperado !== escopo) {
      throw new Error('A sessão mudou. Abra uma nova contagem.');
    }
    const imageUri = await this.persistImage(c.imageUri, c.id);
    const evidencia = c.evidencia?.fotoResultadoUri ? {
      ...c.evidencia,
      fotoResultadoUri: await this.persistImage(c.evidencia.fotoResultadoUri, `${c.id}-resultado`),
    } : c.evidencia;
    const saved = {...c, imageUri, evidencia};
    this.ultimoResultadoSync = null;

    // 1. Persistência offline local imediata no SQLite
    if (escopo === undefined) await this.ds.insert(toRow(saved));
    else await this.ds.insert(toRow(saved), escopo);

    // 2. Tentativa de sincronização imediata com o backend Django
    if (this.api && escopo !== 'livre') {
      try {
        const res = await this.enviar(saved, escopo);
        this.ultimoResultadoSync = res;
        if (!res.sucesso) {
          console.warn('[SIGA Sync] Resposta do servidor:', res.mensagem);
        }
      } catch (err) {
        this.ultimoResultadoSync = {
          sucesso: false,
          mensagem: String(err),
        };
        console.warn('[SIGA Sync] Dispositivo offline, sincronização pendente:', err);
      }
    }
  }

  private async enviar(item: Contagem, escopo?: string): Promise<SyncResult> {
    if (!this.api || this.emEnvio.has(item.id)) return {sucesso: false, mensagem: 'Envio já em andamento ou indisponível.'};
    this.emEnvio.add(item.id);
    try {
      if (item.estadoEnvio === 'incerto' && escopo) {
        try {
          const recibo = await this.api.consultarInventario(item.id, escopo);
          if (recibo) {
            await this.ds.registrarRecibo(recibo);
            return {sucesso: true, recibo, status: recibo.status};
          }
        } catch (erro) {
          return {sucesso: false, mensagem: String(erro)};
        }
      }
      if (!await this.ds.iniciarEnvio(item.id, escopo)) return {sucesso: false, mensagem: 'O registro local não está mais pendente.'};
      const result = await this.api.sincronizarContagem(item, escopo);
      if (result.sucesso) {
        if (result.recibo) await this.ds.registrarRecibo(result.recibo);
        else if (result.status === 'REVOGADO') await this.ds.atualizarEnvio(item.id, 'revogado');
        else await this.ds.marcarSincronizado(item.id);
      } else {
        const rejeitado = [400, 401, 403, 404, 409, 422].includes(result.statusCode ?? 0);
        const pendente = item.estadoEnvio !== 'incerto' && (result.antesDoUpload || rejeitado);
        const mensagem = orientarFalha(result);
        await this.ds.atualizarEnvio(item.id, pendente ? 'pendente' : 'incerto', mensagem);
        return {...result, mensagem};
      }
      return result;
    } finally {
      this.emEnvio.delete(item.id);
    }
  }

  async excluirPendente(id: string): Promise<boolean> {
    if (this.emEnvio.has(id)) return false;
    return this.ds.excluirPendente(id, await this.obterEscopo?.());
  }

  async revogarEnvio(id: string): Promise<void> {
    if (!this.api || this.emEnvio.has(id)) throw new Error('A revogação exige conexão com a empresa.');
    this.emEnvio.add(id);
    try {
      const escopo = await this.obterEscopo?.();
      if (escopo === 'livre' || (escopo && !(await this.ds.selectAll(escopo)).some(item => item.id === id))) {
        throw new Error('A contagem não pertence à sessão atual.');
      }
      await this.api.revogarInventario(id, escopo);
      await this.ds.atualizarEnvio(id, 'revogado');
    } finally {
      this.emEnvio.delete(id);
    }
  }

  async reenviar(id: string): Promise<SyncResult> {
    const escopo = await this.obterEscopo?.();
    if (!this.api || !escopo || escopo === 'livre') throw new Error('Entre na conta de origem do lote.');
    const linha = (await this.ds.selectPendentes(escopo)).find(row => row.id === id);
    if (!linha) throw new Error('Este lote não está na fila da sessão atual.');
    return this.enviar(fromRow(linha), escopo);
  }

  async sincronizarPendentes(): Promise<SyncPendentesResumo> {
    const escopo = await this.obterEscopo?.();
    if (!this.api || escopo === 'livre') {
      return {enviados: 0, falhas: 0};
    }

    const pendentes = (await this.ds.selectPendentes(escopo)).map(fromRow);
    let enviados = 0;
    let falhas = 0;
    let ultimoErro: string | undefined;

    for (const item of pendentes) {
      try {
        const res = await this.enviar(item, escopo);
        if (res.sucesso) {
          enviados++;
        } else {
          falhas++;
          if (res.mensagem) {
            ultimoErro = res.mensagem;
          }
        }
      } catch (err) {
        falhas++;
        ultimoErro = String(err);
      }
    }

    return {enviados, falhas, ultimoErro};
  }

  async listarLegadosLocais() {
    if (await this.obterEscopo?.() !== 'livre') return [];
    return this.ds.listarResumosLegados();
  }

  async atualizarPareceres(): Promise<boolean> {
    const escopo = await this.obterEscopo?.();
    if (!this.api || !escopo || escopo === 'livre') return false;
    let mudou = false;
    for (const row of await this.ds.selectAll(escopo)) {
      const lote = fromRow(row);
      if (!lote.sincronizado && lote.estadoEnvio !== 'revogado') continue;
      const recibo = await this.api.consultarInventario(lote.id, escopo);
      if (recibo && JSON.stringify(lote.recibo) !== JSON.stringify({...lote.recibo, ...recibo})) {
        await this.ds.registrarRecibo({...lote.recibo, ...recibo});
        mudou = true;
      }
    }
    return mudou;
  }

  async listar(): Promise<Contagem[]> {
    return (await this.ds.selectAll(await this.obterEscopo?.())).map(fromRow);
  }
}
