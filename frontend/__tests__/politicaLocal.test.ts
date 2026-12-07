import {DEFAULT_REGRA_OPERACIONAL, estaDentroHorarioPermitido} from '../src/data/datasources/AppConfigDataSource';
import {fromRow, toRow} from '../src/data/models/ContagemDto';
import type {Contagem} from '../src/domain/entities/Contagem';

it('preserva a política e o horário local do recebimento da imagem após mudanças de regra', () => {
  const politica = {...DEFAULT_REGRA_OPERACIONAL, versao: 2, horarioInicio: '22:00', horarioFim: '02:00'};
  const imagemRecebidaEm = Date.parse('2026-12-06T04:00:00Z');
  const lote: Contagem = {id: 'teste', imageUri: '/foto.jpg', evidencia: {imagemRecebidaEm, politicaLocal: politica},
    sincronizado: false, criadoEm: imagemRecebidaEm + 90000, totalDetectado: 1, totalConfirmado: 1,
    modeloVersao: 'teste', porClasse: {gradil: 1}};
  const stored = toRow(lote);
  politica.versao++;
  expect(fromRow(stored).evidencia).toMatchObject({imagemRecebidaEm, politicaLocal: {versao: 2}});
  expect(estaDentroHorarioPermitido(politica, new Date(imagemRecebidaEm))).toBe(true);
  expect(estaDentroHorarioPermitido(politica, new Date('2026-12-06T05:01:00Z'))).toBe(false);
});
