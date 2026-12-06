import {ANALYSIS_OBJECTS, companyAnalysisObjects, filtrarObjetos, findAnalysisObject} from '../src/core/ai/analysisCatalog';
import {decodeEfficientDet} from '../src/core/ai/EfficientDetDetector';
import {AppConfigDataSource} from '../src/data/datasources/AppConfigDataSource';
import {DjangoSyncDataSource} from '../src/data/datasources/DjangoSyncDataSource';
import {ContagemRepositoryImpl} from '../src/data/repositories/ContagemRepositoryImpl';
import {SqliteContagemDataSource} from '../src/data/datasources/SqliteContagemDataSource';

it('preserves all 80 named COCO indices and clean unique YOLO Bistro labels', () => {
  const classes = ANALYSIS_OBJECTS.filter(item => item.modelo === 'efficientdet_lite2');
  expect(classes).toHaveLength(80);
  expect(new Set(classes.map(item => item.indice)).size).toBe(80);
  expect(findAnalysisObject('efficientdet_lite2_61')?.rotulo).toBe('chair');
  expect(findAnalysisObject('table_joint')).toMatchObject({codigo: 'mesa_bistro', nome: 'Bistrô Marrom', rotulo: 'table_joint'});
  expect(findAnalysisObject('black_fold_table')).toMatchObject({codigo: 'black_fold_table', nome: 'Bistrô Preto', rotulo: 'Black-Fold-Table'});
  expect(findAnalysisObject('gradil')).toMatchObject({codigo: 'gradil', nome: 'Gradil', rotulo: 'Gradil'});
  expect(findAnalysisObject('brown_fold_table')).toBeUndefined();
});

it('exposes only supported assets mapped in the company catalog', () => {
  expect(companyAnalysisObjects([
    {codigo_yolo: 'mesa_bistro', nome_classe: 'Bistrô da locadora'},
    {codigo_yolo: 'legacy', nome_classe: 'Classe sem mapeamento'},
  ])).toEqual([expect.objectContaining({codigo: 'mesa_bistro', nome: 'Bistrô da locadora'})]);
});

it('busca por nome ou código dentro do catálogo da sessão', () => {
  const lista = companyAnalysisObjects([{codigo_yolo: 'mesa_bistro', nome_classe: 'Mesa Alta'}]);
  expect(filtrarObjetos(lista, 'SA_BI')).toEqual(lista);
  expect(filtrarObjetos(lista, ' aLt ')).toEqual(lista);
  expect(filtrarObjetos(lista, 'gradil')).toEqual([]);
  expect(filtrarObjetos(lista, '')).toEqual(lista);
});

it('decodes the top bicycle anchor recorded from the supplied Float16 model', () => {
  const scores = new Float32Array(37629 * 90);
  const boxes = new Float32Array(37629 * 4);
  const anchor = 37334;
  scores[anchor * 90 + 1] = 0.5615383386611938;
  scores[anchor * 90 + 61] = 0.95;
  boxes.set([-0.0079885926, -0.0946120098, 0.1448916048, -0.0583365224], anchor * 4);
  const objects = decodeEfficientDet(scores, boxes, findAnalysisObject('efficientdet_lite2_1')!);
  expect(objects).toHaveLength(1);
  expect(objects[0].classId).toBe(1);
  expect(objects[0].box.x).toBeCloseTo(0.47124892, 6);
  expect(objects[0].box.y).toBeCloseTo(0.28772040, 6);
  expect(objects[0].box.width).toBeCloseTo(0.28587290, 6);
  expect(objects[0].box.height).toBeCloseTo(0.70058984, 6);
});

it('blocks access from free mode and rejects a queue from an earlier company session', async () => {
  const config = new AppConfigDataSource();
  const api = new DjangoSyncDataSource(config, undefined, true);
  const device = {
    serverUrl: 'https://example.test', username: 'operador', password: 'teste',
    deviceUuid: 'device', deviceModel: 'Android',
  };
  const carregar = jest.spyOn(config, 'carregarConfig')
    .mockResolvedValueOnce(device)
    .mockResolvedValueOnce({...device, escopo: 'empresa-b'});
  await expect(api.listarTarefas()).rejects.toThrow('Entre na conta da empresa');
  await expect(api.revogarInventario('lote', 'empresa-a')).rejects.toThrow('Entre na conta da empresa');
  expect(carregar).toHaveBeenCalledTimes(2);
});

it('starts a company session and writes the returned policy under that account', async () => {
  const config = new AppConfigDataSource();
  const api = new DjangoSyncDataSource(config, undefined, true);
  const device = {
    serverUrl: 'https://example.test', username: 'operador', password: 'teste',
    deviceUuid: 'device', deviceModel: 'Android',
  };
  jest.spyOn(config, 'carregarConfig').mockResolvedValue(device);
  const ativar = jest.spyOn(config, 'ativarEmpresa').mockResolvedValue();
  const policy = jest.spyOn(config, 'salvarRegraOperacional');
  const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
    status: 200,
    text: async () => JSON.stringify({empresa_id: 'corp', usuario_id: 'user', regra_operacional: {
      tipo_operador_alvo: 'FUNCIONARIO', exige_justificativa: true, bloquear_excesso_edicao: true, versao: 3,
    }}),
  } as Response);
  try {
    await expect(api.testarLogin()).resolves.toMatchObject({sucesso: true});
    expect(ativar).toHaveBeenCalledWith(device, 'corp', 'user');
    expect(policy).toHaveBeenCalledWith(expect.objectContaining({versao: 3, bloquearExcessoEdicao: true}),
      JSON.stringify([device.serverUrl, 'corp', 'user']));
  } finally {
    fetchMock.mockRestore();
  }
});

it('saves accountless counts locally and refuses to transfer them on company login', async () => {
  const ds = new SqliteContagemDataSource();
  const insert = jest.spyOn(ds, 'insert').mockResolvedValue(undefined);
  const pending = jest.spyOn(ds, 'selectPendentes').mockResolvedValue([]);
  const api = new DjangoSyncDataSource();
  const sync = jest.spyOn(api, 'sincronizarContagem');
  let escopo = 'livre';
  const repo = new ContagemRepositoryImpl(ds, async uri => uri, api, async () => escopo);
  const count = {id: 'local', imageUri: 'file:///contagem.jpg', totalDetectado: 2, totalConfirmado: 2,
    porClasse: {Gradil: 2}, modeloVersao: 'teste', criadoEm: 1, sincronizado: false};
  await repo.salvar(count, 'livre');
  await repo.sincronizarPendentes();
  expect(insert).toHaveBeenCalledWith(expect.objectContaining({id: 'local'}), 'livre');
  expect(pending).not.toHaveBeenCalled();
  escopo = 'empresa-a';
  await expect(repo.salvar(count, 'livre')).rejects.toThrow('A sessão mudou');
  await repo.sincronizarPendentes();
  expect(pending).toHaveBeenCalledWith('empresa-a');
  expect(sync).not.toHaveBeenCalled();
});
