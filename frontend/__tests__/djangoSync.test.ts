import jpeg from 'jpeg-js';
import {fromByteArray} from 'base64-js';
import ImageResizer from '@bam.tech/react-native-image-resizer';
import RNFS from 'react-native-fs';
import {gerarId} from '../src/core/utils/id';
import {
  AppConfigDataSource,
  estaDentroHorarioPermitido,
  RegraOperacionalLocal,
} from '../src/data/datasources/AppConfigDataSource';
import {DjangoSyncDataSource, montarItensPayload} from '../src/data/datasources/DjangoSyncDataSource';
import {Contagem} from '../src/domain/entities/Contagem';

describe('gerarId', () => {
  it('gera UUID v4 valido para Django UUIDField', () => {
    const id1 = gerarId();
    const id2 = gerarId();
    const uuidV4Regex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    expect(id1).toMatch(uuidV4Regex);
    expect(id2).toMatch(uuidV4Regex);
    expect(id1).not.toBe(id2);
  });
});

describe('montarItensPayload', () => {
  const baseContagem = (overrides: Partial<Contagem> = {}): Contagem => ({
    id: '550e8400-e29b-41d4-a716-446655440000',
    imageUri: 'file:///foto.jpg',
    totalDetectado: 10,
    totalConfirmado: 10,
    porClasse: {'Black-Fold-Table': 6, Gradil: 4},
    modeloVersao: 'event-rental-inventory-v14',
    criadoEm: 1700000000000,
    sincronizado: false,
    ...overrides,
  });

  it('separa oito detectados de duas unidades exclusivamente manuais', () => {
    const itens = montarItensPayload(baseContagem({porClasse: {Gradil: 8},
      porClasseConfirmada: {Gradil: 8, Toalha: 2}, totalDetectado: 8, totalConfirmado: 10}));
    expect(itens).toEqual([
      {classe_codigo: 'Gradil', qtd_detectada_ia: 8, qtd_confirmada_humano: 8, justificativa: ''},
      {classe_codigo: 'Toalha', qtd_detectada_ia: 0, qtd_confirmada_humano: 2, justificativa: ''},
    ]);
  });

  it('mantem quantidades exatas quando multi-classe nao sofre ajuste manual', () => {
    const itens = montarItensPayload(baseContagem());
    expect(itens).toEqual([
      {
        classe_codigo: 'Black-Fold-Table',
        qtd_detectada_ia: 6,
        qtd_confirmada_humano: 6,
        justificativa: '',
      },
      {
        classe_codigo: 'Gradil',
        qtd_detectada_ia: 4,
        qtd_confirmada_humano: 4,
        justificativa: '',
      },
    ]);
  });

  it('distribui ajuste manual proporcionalmente entre multiplas classes sem repetir totalConfirmado', () => {
    const itens = montarItensPayload(
      baseContagem({
        totalDetectado: 10,
        totalConfirmado: 15,
        justificativa: '5 itens extras empilhados',
      }),
    );
    const somaHumano = itens.reduce((acc, it) => acc + it.qtd_confirmada_humano, 0);
    expect(somaHumano).toBe(15);
    expect(itens[0].qtd_confirmada_humano).toBe(9);
    expect(itens[1].qtd_confirmada_humano).toBe(6);
  });

  it('usa fallback mesa_bistro quando porClasse esta vazio', () => {
    const itens = montarItensPayload(
      baseContagem({porClasse: {}, totalDetectado: 3, totalConfirmado: 3}),
    );
    expect(itens).toHaveLength(1);
    expect(itens[0].classe_codigo).toBe('mesa_bistro');
    expect(itens[0].qtd_confirmada_humano).toBe(3);
  });
});

describe('DjangoSyncDataSource', () => {
  const mockFetch = jest.fn();
  const fotoTeste = fromByteArray(jpeg.encode({width: 2, height: 2, data: new Uint8Array(16).fill(255)}, 80).data);

  beforeEach(() => {
    (globalThis as any).fetch = mockFetch;
    mockFetch.mockReset();
    (RNFS.readFile as jest.Mock).mockResolvedValue(fotoTeste);
    (ImageResizer.createResizedImage as jest.Mock).mockResolvedValue({
      uri: 'file:///mock/resized.jpg',
      path: '/mock/resized.jpg',
      width: 640,
      height: 640,
      size: 100,
    });
  });

  const criarConfigMock = () =>
    ({
      carregarConfig: jest.fn().mockResolvedValue({
        serverUrl: 'http://192.168.1.78:8000',
        username: 'funcionario1',
        password: 'senha123',
        deviceUuid: 'ANDROID-AABBCC11',
        deviceModel: 'Pixel Demo',
      }),
      carregarRegraOperacional: jest.fn().mockResolvedValue({
        tipoOperadorAlvo: 'FUNCIONARIO',
        toleranciaErroIaPct: 10,
        limiteEdicaoManualPct: 20,
        exigeJustificativa: true,
        bloquearExcessoEdicao: false,
        horarioInicio: null,
        horarioFim: null,
        versao: 1,
      }),
      salvarRegraOperacional: jest.fn().mockImplementation(async (r: RegraOperacionalLocal) => r),
    }) as unknown as AppConfigDataSource;

  it.each([8, undefined])('envia foto, dispositivo e a versão capturada %s no upload', async versao => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify([{codigo_yolo: 'black_fold_table', nome_classe: 'Mesa Preta'}]),
    }).mockResolvedValueOnce({
      status: 201,
      text: async () => JSON.stringify({status: 'EM_ANALISE', message: 'OK'}),
    });

    const config = criarConfigMock();
    const politica = await config.carregarRegraOperacional();
    const ds = new DjangoSyncDataSource(config);
    const res = await ds.sincronizarContagem({
      id: '550e8400-e29b-41d4-a716-446655440000',
      imageUri: 'file:///contagem.jpg',
      totalDetectado: 4,
      totalConfirmado: 4,
      porClasse: {'Black-Fold-Table': 4},
      modeloVersao: 'v14',
      criadoEm: 1700000000000,
      sincronizado: false,
      latitude: -23.55052,
      longitude: -46.633308,
      evidencia: versao === undefined ? undefined : {politicaLocal: {...politica, versao}},
    });

    expect(res.sucesso).toBe(true);
    expect(res.statusCode).toBe(201);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0][0]).toBe('http://192.168.1.78:8000/api/catalogo/?incluir_manuais=1');

    const [url, init] = mockFetch.mock.calls[1];
    expect(url).toBe('http://192.168.1.78:8000/api/sincronizar/');
    expect(init.headers['X-Device-UUID']).toBe('ANDROID-AABBCC11');

    const body = JSON.parse(init.body);
    expect(body.regra_versao).toBe(versao);
    expect(body.lat_long).toBe('-23.550520,-46.633308');
    expect(body.itens[0].foto_base64).toBe(fotoTeste);
    expect(body.itens[0].classe_codigo).toBe('black_fold_table');
  });

  it('retorna statusCode 403 quando dispositivo esta PENDENTE', async () => {
    mockFetch.mockResolvedValue({
      status: 403,
      text: async () => JSON.stringify({error: 'Dispositivo pendente'}),
    });

    const ds = new DjangoSyncDataSource(criarConfigMock());
    const res = await ds.sincronizarContagem({
      id: '550e8400-e29b-41d4-a716-446655440000',
      imageUri: '',
      totalDetectado: 2,
      totalConfirmado: 2,
      porClasse: {Gradil: 2},
      modeloVersao: 'v14',
      criadoEm: 1700000000000,
      sincronizado: false,
    });

    expect(res.sucesso).toBe(false);
    expect(res.statusCode).toBe(403);
  });

  it('retorna statusCode 422 quando viola regra operacional', async () => {
    mockFetch.mockResolvedValue({
      status: 422,
      text: async () => JSON.stringify({error: 'Violação', detalhes: {justificativa: 'obrigatória'}}),
    });

    const ds = new DjangoSyncDataSource(criarConfigMock());
    const res = await ds.sincronizarContagem({
      id: '550e8400-e29b-41d4-a716-446655440000',
      imageUri: '',
      totalDetectado: 2,
      totalConfirmado: 5,
      porClasse: {Gradil: 2},
      modeloVersao: 'v14',
      criadoEm: 1700000000000,
      sincronizado: false,
    });

    expect(res.sucesso).toBe(false);
    expect(res.statusCode).toBe(422);
    expect(res.mensagem).toContain('422');
  });

  it('testarLogin persiste regra_operacional retornada pelo backend', async () => {
    const cfgMock = criarConfigMock();
    mockFetch.mockResolvedValue({
      status: 200,
      text: async () =>
        JSON.stringify({
          message: 'Conectado!',
          dispositivo: {status_autorizacao: 'AUTORIZADO'},
          dentro_horario_permitido: true,
          regra_operacional: {
            tipo_operador_alvo: 'FUNCIONARIO',
            tolerancia_erro_ia_pct: 15,
            limite_edicao_manual_pct: 30,
            exige_justificativa: true,
            bloquear_excesso_edicao: true,
            horario_inicio: '08:00',
            horario_fim: '18:00',
            versao: 3,
          },
        }),
    });

    const ds = new DjangoSyncDataSource(cfgMock);
    const res = await ds.testarLogin();

    expect(res.sucesso).toBe(true);
    expect(res.regraOperacional?.toleranciaErroIaPct).toBe(15);
    expect(res.regraOperacional?.bloquearExcessoEdicao).toBe(true);
    expect(res.regraOperacional?.versao).toBe(3);
    expect((cfgMock as any).salvarRegraOperacional).toHaveBeenCalledWith(
      expect.objectContaining({
        toleranciaErroIaPct: 15,
        limiteEdicaoManualPct: 30,
        horarioInicio: '08:00',
        horarioFim: '18:00',
        versao: 3,
      }),
      undefined,
    );
  });

  it('sincronizarRegraOperacional busca GET /api/regras/ e faz fallback local quando offline', async () => {
    const cfgMock = criarConfigMock();
    mockFetch.mockResolvedValueOnce({
      status: 200,
      text: async () =>
        JSON.stringify({
          tipo_operador_alvo: 'TERCEIRIZADO',
          tolerancia_erro_ia_pct: 12,
          limite_edicao_manual_pct: 5,
          exige_justificativa: true,
          bloquear_excesso_edicao: true,
          horario_inicio: '22:00',
          horario_fim: '06:00',
          versao: 5,
        }),
    });

    const ds = new DjangoSyncDataSource(cfgMock);
    const regra = await ds.sincronizarRegraOperacional();
    expect(mockFetch).toHaveBeenCalledWith(
      'http://192.168.1.78:8000/api/regras/',
      expect.objectContaining({method: 'GET'}),
    );
    expect(regra?.versao).toBe(5);
    expect((cfgMock as any).salvarRegraOperacional).toHaveBeenCalledTimes(1);

    // Offline fallback
    mockFetch.mockRejectedValueOnce(new Error('Network request failed'));
    const fallback = await ds.sincronizarRegraOperacional();
    expect((cfgMock as any).carregarRegraOperacional).toHaveBeenCalledTimes(1);
    expect(fallback?.versao).toBe(1);
  });

  it('sincronizarContagem atualiza cache da regra operacional quando servidor retorna regra_operacional', async () => {
    const cfgMock = criarConfigMock();
    mockFetch.mockResolvedValue({
      status: 201,
      text: async () =>
        JSON.stringify({
          status: 'EM_ANALISE',
          message: 'OK',
          regra_operacional: {
            tipo_operador_alvo: 'FUNCIONARIO',
            tolerancia_erro_ia_pct: 8,
            limite_edicao_manual_pct: 16,
            exige_justificativa: false,
            bloquear_excesso_edicao: false,
            horario_inicio: null,
            horario_fim: null,
            versao: 2,
          },
        }),
    });

    const ds = new DjangoSyncDataSource(cfgMock);
    await ds.sincronizarContagem({
      id: '550e8400-e29b-41d4-a716-446655440000',
      imageUri: '',
      totalDetectado: 2,
      totalConfirmado: 2,
      porClasse: {Gradil: 2},
      modeloVersao: 'v14',
      criadoEm: 1700000000000,
      sincronizado: false,
    });
    expect((cfgMock as any).salvarRegraOperacional).toHaveBeenCalledWith(
      expect.objectContaining({toleranciaErroIaPct: 8, versao: 2}),
      undefined,
    );
  });

  it('retorna mensagem amigavel em portugues quando envio atinge AbortError', async () => {
    const cfgMock = criarConfigMock();
    const abortErr = Object.assign(new Error('Aborted'), {name: 'AbortError'});
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => JSON.stringify([{codigo_yolo: 'gradil', nome_classe: 'Gradil'}]),
    }).mockRejectedValueOnce(abortErr);

    const ds = new DjangoSyncDataSource(cfgMock);
    const res = await ds.sincronizarContagem({
      id: '550e8400-e29b-41d4-a716-446655440000',
      imageUri: '',
      totalDetectado: 2,
      totalConfirmado: 2,
      porClasse: {Gradil: 2},
      modeloVersao: 'v14',
      criadoEm: 1700000000000,
      sincronizado: false,
    });
    expect(res.sucesso).toBe(false);
    expect(res.mensagem).toContain('Tempo limite excedido ao enviar para http://192.168.1.78:8000');
  });
});

describe('estaDentroHorarioPermitido', () => {
  const baseRegra: RegraOperacionalLocal = {
    tipoOperadorAlvo: 'FUNCIONARIO',
    toleranciaErroIaPct: 10,
    limiteEdicaoManualPct: 20,
    exigeJustificativa: true,
    bloquearExcessoEdicao: false,
    horarioInicio: null,
    horarioFim: null,
    versao: 1,
  };

  it('permite qualquer horario quando janela esta vazia (24h)', () => {
    expect(estaDentroHorarioPermitido(baseRegra, new Date(2026, 10, 21, 3, 15))).toBe(true);
  });

  it('valida janela diurna corretamente', () => {
    const diurna = {...baseRegra, horarioInicio: '08:00', horarioFim: '18:00'};
    expect(estaDentroHorarioPermitido(diurna, new Date('2026-11-21T10:30:00-03:00'))).toBe(true);
    expect(estaDentroHorarioPermitido(diurna, new Date('2026-11-21T18:00:00-03:00'))).toBe(true);
    expect(estaDentroHorarioPermitido(diurna, new Date('2026-11-21T18:00:00.001-03:00'))).toBe(false);
    expect(estaDentroHorarioPermitido(diurna, new Date('2026-11-21T20:00:00-03:00'))).toBe(false);
  });

  it('valida turno noturno cruzando meia-noite corretamente', () => {
    const noturna = {...baseRegra, horarioInicio: '22:00', horarioFim: '06:00'};
    expect(estaDentroHorarioPermitido(noturna, new Date('2026-11-21T23:30:00-03:00'))).toBe(true);
    expect(estaDentroHorarioPermitido(noturna, new Date('2026-11-21T02:15:00-03:00'))).toBe(true);
    expect(estaDentroHorarioPermitido(noturna, new Date('2026-11-21T12:00:00-03:00'))).toBe(false);
  });
});
