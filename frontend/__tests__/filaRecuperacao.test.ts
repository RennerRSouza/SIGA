import {orientarFalha} from '../src/data/datasources/orientarFalha';
import {ContagemRepositoryImpl} from '../src/data/repositories/ContagemRepositoryImpl';
import type {SqliteContagemDataSource} from '../src/data/datasources/SqliteContagemDataSource';
import type {DjangoSyncDataSource, SyncResult} from '../src/data/datasources/DjangoSyncDataSource';

it('confirma um lote incerto pelo UUID sem repetir o upload após timeout', async () => {
  const recibo = {id: 'uuid', status: 'APROVADO', parecer: 'Conferido', podeRevogar: false};
  const ds = {registrarRecibo: jest.fn(), selectPendentes: jest.fn().mockResolvedValue([
    {id: 'uuid', estado_envio: 'incerto', por_classe: '{}'},
  ])};
  const api = {consultarInventario: jest.fn().mockResolvedValue(recibo), sincronizarContagem: jest.fn()};
  const repo = new ContagemRepositoryImpl(ds as unknown as SqliteContagemDataSource,
    async uri => uri, api as unknown as DjangoSyncDataSource, async () => 'empresa');
  expect((await repo.reenviar('uuid')).sucesso).toBe(true);
  expect(ds.registrarRecibo).toHaveBeenCalledWith(recibo);
  expect(api.sincronizarContagem).not.toHaveBeenCalled();
});

it.each([
  [403, 'autorização'], [404, 'tarefa'], [409, 'etapa'], [422, 'justificativa'],
] as const)('orienta recuperação específica para HTTP %i', (statusCode, texto) => {
  expect(orientarFalha({sucesso: false, statusCode})).toContain(texto);
});

it.each([
  ['pendente', {antesDoUpload: true}, 'pendente'],
  ['incerto', {antesDoUpload: true}, 'incerto'],
  ['pendente', {mensagem: 'Timeout'}, 'incerto'],
  ['incerto', {statusCode: 409}, 'incerto'],
  ['pendente', {statusCode: 422}, 'pendente'],
] as const)('conserva o UUID e a incerteza anterior quando necessário', async (anterior, falha, posterior) => {
  const ds = {iniciarEnvio: jest.fn().mockResolvedValue(true), atualizarEnvio: jest.fn(),
    selectPendentes: jest.fn().mockResolvedValue([{id: 'uuid', estado_envio: anterior, por_classe: '{}'}])};
  const api = {consultarInventario: jest.fn().mockResolvedValue(null),
    sincronizarContagem: jest.fn().mockResolvedValue({sucesso: false, ...falha} as SyncResult)};
  const repo = new ContagemRepositoryImpl(ds as unknown as SqliteContagemDataSource,
    async uri => uri, api as unknown as DjangoSyncDataSource, async () => 'empresa');
  await repo.reenviar('uuid');
  expect(ds.atualizarEnvio).toHaveBeenCalledWith('uuid', posterior, expect.any(String));
  expect(api.sincronizarContagem).toHaveBeenCalledWith(expect.objectContaining({id: 'uuid'}), 'empresa');
});
