import {db, runMigrations} from '../src/core/database/database';
import {SqliteContagemDataSource} from '../src/data/datasources/SqliteContagemDataSource';
import {ContagemRepositoryImpl} from '../src/data/repositories/ContagemRepositoryImpl';

it('recupera dois registros pré-sessão após upgrade sem incluí-los na fila de outra conta', async () => {
  const {DatabaseSync} = require('node:sqlite');
  const sqlite = new DatabaseSync(':memory:');
  const execute = async (sql: string, params: unknown[] = []) => {
    const stmt = sqlite.prepare(sql);
    return {rows: stmt.all(...params)};
  };
  const transaction = jest.spyOn(db, 'transaction').mockImplementation(async callback =>
    callback({execute} as never));
  const query = jest.spyOn(db, 'execute').mockImplementation(execute as never);
  try {
    sqlite.exec(`CREATE TABLE contagens (id TEXT PRIMARY KEY, image_uri TEXT NOT NULL, total_detectado INTEGER,
      total_confirmado INTEGER, por_classe TEXT, modelo_versao TEXT, criado_em INTEGER, sincronizado INTEGER);
      PRAGMA user_version = 1;
      INSERT INTO contagens VALUES ('antigo', 'privada.jpg', 1, 1, '{}', 'v1', 1, 1),
        ('pendente', 'privada2.jpg', 2, 2, '{}', 'v1', 2, 0);`);
    await runMigrations();
    const ds = new SqliteContagemDataSource();
    let escopo = 'livre';
    const repo = new ContagemRepositoryImpl(ds, async uri => uri, undefined, async () => escopo);
    expect(await repo.listarLegadosLocais()).toEqual([
      {id: 'pendente', total_confirmado: 2, criado_em: 2, sincronizado: 0},
      {id: 'antigo', total_confirmado: 1, criado_em: 1, sincronizado: 1},
    ]);
    expect(await repo.listar()).toEqual([]);
    escopo = 'empresa-a';
    expect(await repo.listarLegadosLocais()).toEqual([]);
    expect(await repo.listar()).toEqual([]);
    expect(await ds.selectPendentes(escopo)).toEqual([]);
    expect(await ds.excluirPendente('pendente', escopo)).toBe(false);
  } finally {
    query.mockRestore();
    transaction.mockRestore();
    sqlite.close();
  }
});
