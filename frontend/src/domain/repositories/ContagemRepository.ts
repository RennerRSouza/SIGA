import {Contagem} from '../entities/Contagem';

export interface SyncPendentesResumo {
  enviados: number;
  falhas: number;
  ultimoErro?: string;
}

export interface ContagemRepository {
  salvar(contagem: Contagem): Promise<void>;
  listar(): Promise<Contagem[]>;
  sincronizarPendentes?(): Promise<SyncPendentesResumo>;
}
