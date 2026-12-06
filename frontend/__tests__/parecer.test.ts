import {fromRow, toRow} from '../src/data/models/ContagemDto';
import type {Contagem} from '../src/domain/entities/Contagem';
import {parecerConhecido, permiteRevogar} from '../src/presentation/utils/parecer';

const lote: Contagem = {id: 'lote', imageUri: '', totalConfirmado: 1, totalDetectado: 1,
  porClasse: {}, modeloVersao: 'v1', criadoEm: 1, sincronizado: true};
it.each([
  ['EM_ANALISE', 'Em análise', true], ['DIVERGENTE', 'Divergente', true],
  ['REJEITADO', 'Rejeitado', false], ['APROVADO', 'Aprovado', false], ['REVOGADO', 'Revogado', false],
] as const)('apresenta o último parecer conhecido %s', (status, texto, revogavel) => {
  const item = fromRow({...toRow(lote), recibo: JSON.stringify({id: lote.id, status})});
  expect(parecerConhecido(item)).toBe(texto);
  expect(permiteRevogar(item)).toBe(revogavel);
});
it('não infere aprovação a partir do transporte', () => {
  expect(parecerConhecido(lote)).toBe('Parecer indisponível');
});
