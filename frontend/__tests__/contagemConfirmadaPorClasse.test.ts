import {montarItensPayload} from '../src/data/datasources/DjangoSyncDataSource';
import {fromRow, toRow} from '../src/data/models/ContagemDto';
import type {Contagem} from '../src/domain/entities/Contagem';
import {SalvarContagem} from '../src/domain/usecases/SalvarContagem';

const base: Contagem = {
  id: 'contagem-teste', imageUri: 'file:///foto.jpg', totalDetectado: 10, totalConfirmado: 10,
  porClasse: {'Black-Fold-Table': 5, Gradil: 5}, porClasseConfirmada: {'Black-Fold-Table': 4, Gradil: 6},
  criadoEm: 1, modeloVersao: 'teste', sincronizado: false, justificativa: 'Correção por classe',
};

describe('persistência das correções por classe', () => {
  it('preserva a quantidade original da IA e a quantidade humana de cada classe', () => {
    const itens = montarItensPayload(base);
    expect(itens.map(i => [i.classe_codigo, i.qtd_detectada_ia, i.qtd_confirmada_humano])).toEqual([
      ['Black-Fold-Table', 5, 4], ['Gradil', 5, 6],
    ]);
  });
  it('sincroniza uma classe adicionada manualmente e uma classe removida por inteiro', () => {
    const c = {...base, porClasse: {'Black-Fold-Table': 5}, totalDetectado: 5, totalConfirmado: 2, porClasseConfirmada: {Gradil: 2}};
    expect(montarItensPayload(c).map(i => [i.classe_codigo, i.qtd_detectada_ia, i.qtd_confirmada_humano])).toEqual([
      ['Black-Fold-Table', 5, 0], ['Gradil', 0, 2],
    ]);
  });
  it('mantem ambas as contagens ao converter SQLite e aceita registros legados', () => {
    const row = toRow(base);
    expect(fromRow(row).porClasseConfirmada).toEqual(base.porClasseConfirmada);
    expect(fromRow(row).porClasse).toEqual(base.porClasse);
    expect(fromRow({...row, por_classe_confirmada: null}).porClasseConfirmada).toBeUndefined();
  });
  it('rejeita total incompatível com as classes corrigidas', async () => {
    const salvar = jest.fn();
    const uc = new SalvarContagem({salvar, listar: async () => []}, () => 'id', 'teste');
    await expect(uc.execute({imageUri: base.imageUri, resultado: {detections: [], porClasse: base.porClasse, total: 10, duracaoMs: 0}, totalConfirmado: 10, porClasseConfirmada: {Gradil: 2}})).rejects.toThrow();
    expect(salvar).not.toHaveBeenCalled();
  });
});
