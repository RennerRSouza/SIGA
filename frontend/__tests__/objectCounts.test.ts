import {groupObjectCounts, objectDisplayName} from '../src/presentation/utils/objectCounts';

describe('contagem exibida por objeto', () => {
  it('soma as junções e os bistrôs marrons em uma única linha e preserva o total', () => {
    const counts = {table_joint: 7, 'Brown-Fold-Table': 3, 'Black-Fold-Table': 2, Gradil: 1};
    expect(groupObjectCounts(counts).map(([label, count]) => [objectDisplayName(label), count]))
      .toEqual([['Bistrô Marrom', 10], ['Bistrô Preto', 2], ['Gradil', 1]]);
  });

  it('aceita uma única origem e não duplica classes repetidas no placar', () => {
    expect(groupObjectCounts({'Brown-Fold-Table': 2}, ['Brown-Fold-Table', 'table_joint', 'Brown-Fold-Table']))
      .toEqual([['table_joint', 2]]);
    expect(groupObjectCounts({table_joint: 7})).toEqual([['table_joint', 7]]);
    expect(groupObjectCounts({}, ['Brown-Fold-Table', 'table_joint'])).toEqual([['table_joint', 0]]);
  });
});
