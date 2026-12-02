import {fromByteArray} from 'base64-js';
import jpeg from 'jpeg-js';
import RNFS from 'react-native-fs';
import {preprocessImage} from '../src/core/ai/imagePreprocess';
import {remapTileDetectionsToFullImage} from '../src/core/ai/sahiInference';
import {DjangoSyncDataSource} from '../src/data/datasources/DjangoSyncDataSource';
import type {SqliteContagemDataSource} from '../src/data/datasources/SqliteContagemDataSource';
import type {ContagemRow} from '../src/data/models/ContagemDto';
import {ContagemRepositoryImpl} from '../src/data/repositories/ContagemRepositoryImpl';
import type {Contagem} from '../src/domain/entities/Contagem';

const response = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(body),
});

const mockFetch = jest.fn();
const fetchOriginal = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = mockFetch;
  mockFetch.mockReset();
});
afterEach(() => { globalThis.fetch = fetchOriginal; });

it('consulta abertas e atribuídas, autentica o aceite e diferencia conflito', async () => {
  const api = new DjangoSyncDataSource();
  const abertasEAtribuidas = [
    {id: 'aberta', aberta: true, aceita_em: null, solicitacao: null},
    {id: 'atribuida', aberta: false, aceita_em: null, solicitacao: {id: 'pedido'}},
  ];
  mockFetch.mockResolvedValueOnce(response(200, abertasEAtribuidas))
    .mockResolvedValueOnce(response(200, {id: 'atribuida', aceita_em: '2026-11-30'}))
    .mockResolvedValueOnce(response(409, {detail: 'Tarefa já aceita.'}));

  expect(await api.listarTarefas()).toEqual(abertasEAtribuidas);
  expect(await api.aceitarTarefa('atribuida')).toEqual({aceitaEm: '2026-11-30'});
  expect(await api.aceitarTarefa('aberta')).toBe('conflito');
  expect(mockFetch.mock.calls.map(([url, options]) => [new URL(url).pathname, options.method])).toEqual([
    ['/api/tarefas/', 'GET'],
    ['/api/tarefas/atribuida/aceitar/', 'POST'],
    ['/api/tarefas/aberta/aceitar/', 'POST'],
  ]);
  const headers = mockFetch.mock.calls[0][1].headers;
  expect(headers).toEqual(expect.objectContaining({
    Authorization: expect.stringMatching(/^Basic /),
    'X-Device-UUID': 'ANDROID-LOCAL-01',
    'X-Device-Model': expect.any(String),
  }));
  expect(mockFetch.mock.calls[2][1].headers).toEqual(headers);
});

it('codifica uma foto JPEG sem o Buffer do Node, como no Hermes', () => {
  const nodeBuffer = Object.getOwnPropertyDescriptor(globalThis, 'Buffer');
  let encoded: Uint8Array | undefined;
  try {
    Reflect.deleteProperty(globalThis, 'Buffer');
    encoded = jpeg.encode({width: 2, height: 2, data: new Uint8Array(16).fill(255)}, 82).data;
  } finally {
    if (nodeBuffer) Object.defineProperty(globalThis, 'Buffer', nodeBuffer);
  }
  expect(encoded).toBeInstanceOf(Uint8Array);
  expect(jpeg.decode(encoded!, {useTArray: true}).width).toBe(2);
});

it.each(['Entrega', 'Retirada'] as const)('reenvia %s com o mesmo ID e foto marcada, preservando o contexto local', async etapa => {
  const width = etapa === 'Entrega' ? 160 : 80;
  const height = etapa === 'Entrega' ? 80 : 160;
  const foto = jpeg.encode({width, height, data: new Uint8Array(width * height * 4).fill(255)}, 90);
  const captureBase64 = fromByteArray(foto.data);
  (RNFS.readFile as jest.Mock).mockResolvedValue(captureBase64);
  const api = new DjangoSyncDataSource();
  const insert = jest.fn<Promise<void>, [ContagemRow]>().mockResolvedValue(undefined);
  const ds = {
    insert,
    selectPendentes: jest.fn(async () => JSON.parse(JSON.stringify([insert.mock.calls[0][0]]))),
    marcarSincronizado: jest.fn().mockResolvedValue(undefined),
    atualizarEnvio: jest.fn().mockResolvedValue(undefined),
    iniciarEnvio: jest.fn().mockResolvedValue(true),
  } as unknown as SqliteContagemDataSource;
  const persistir = jest.fn(async (_uri: string, id: string) => `file:///${id}.jpg`);
  const repo = new ContagemRepositoryImpl(ds, persistir, api);
  const tarefa = {tarefaId: 'tarefa', pedidoId: 'pedido', titulo: 'Evento', etapa};
  const contagem: Contagem = {
    id: '550e8400-e29b-41d4-a716-446655440000',
    imageUri: 'file:///temporaria.jpg',
    totalDetectado: 1,
    totalConfirmado: 1,
    porClasse: {Gradil: 1},
    modeloVersao: 'teste',
    criadoEm: 1700000000000,
    sincronizado: false,
    evidencia: {tarefa, fotoResultadoUri: 'file:///cache/resultado.jpg'},
  };
  mockFetch.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(response(201, {}));
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await repo.salvar(contagem);
  } finally {
    warn.mockRestore();
  }
  expect(ds.marcarSincronizado).not.toHaveBeenCalled();
  expect(persistir).toHaveBeenCalledWith('file:///cache/resultado.jpg', `${contagem.id}-resultado`);
  expect(JSON.parse(insert.mock.calls[0][0].evidencia ?? '')).toEqual({
    tarefa, fotoResultadoUri: `file:///${contagem.id}-resultado.jpg`,
  });

  // Reabre o repositório e lê apenas a linha persistida.
  expect(await new ContagemRepositoryImpl(ds, persistir, api).sincronizarPendentes()).toEqual({
    enviados: 1, falhas: 0, ultimoErro: undefined,
  });
  expect(ds.marcarSincronizado).toHaveBeenCalledWith(contagem.id);
  const body = JSON.parse(mockFetch.mock.calls[1][1].body);
  expect(body).toEqual(JSON.parse(mockFetch.mock.calls[0][1].body));
  expect(body).toMatchObject({
    tarefa_id: tarefa.tarefaId,
    etapa_locacao: etapa === 'Entrega' ? 'ENTREGA' : 'DEVOLUCAO',
  });
  expect(body.solicitacao_id).toBeUndefined();
  expect(body.itens[0].qtd_confirmada_humano).toBe(1);
  expect(body.itens[0].foto_base64).toBe(captureBase64);
  expect(RNFS.readFile).toHaveBeenLastCalledWith(`/${contagem.id}-resultado.jpg`, 'base64');
});

it.each([[160, 80], [80, 160]])('remove as margens do tensor Standard em foto %ix%i', async (width, height) => {
  const foto = jpeg.encode({width, height, data: new Uint8Array(width * height * 4).fill(255)}, 90);
  (RNFS.readFile as jest.Mock).mockResolvedValue(fromByteArray(foto.data));
  const size = 160;
  const {meta} = await preprocessImage('file:///foto.jpg', size, true);
  const box = {
    x: (meta.offsetX + width / 4) / size,
    y: (meta.offsetY + height / 4) / size,
    width: width / 2 / size,
    height: height / 2 / size,
  };
  const [det] = remapTileDetectionsToFullImage(
    [{box, label: 'Gradil', score: 1, classId: 0}],
    {index: -1, row: -1, col: -1, x: 0, y: 0, width, height},
    meta, width, height, size,
  );
  expect(det.box).toEqual({x: 0.25, y: 0.25, width: 0.5, height: 0.5});
});
