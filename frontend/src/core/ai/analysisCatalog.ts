import efficientDetClasses from './efficientdet_classes.json';

export interface AnalysisObject {
  codigo: string;
  nome: string;
  rotulo: string;
  modelo: string;
  indice?: number;
}

export const ANALYSIS_OBJECTS: AnalysisObject[] = [
  {codigo: 'mesa_bistro', nome: 'Bistrô Marrom', rotulo: 'table_joint', modelo: 'yolo', indice: 3},
  {codigo: 'black_fold_table', nome: 'Bistrô Preto', rotulo: 'Black-Fold-Table', modelo: 'yolo', indice: 0},
  {codigo: 'gradil', nome: 'Gradil', rotulo: 'Gradil', modelo: 'yolo', indice: 2},
  ...efficientDetClasses,
];

export function filtrarObjetos(catalogo: AnalysisObject[], busca: string): AnalysisObject[] {
  const termo = busca.trim().toLowerCase();
  return catalogo.filter(({nome, codigo}) =>
    nome.toLowerCase().includes(termo) || codigo.toLowerCase().includes(termo));
}

export function findAnalysisObject(code: string): AnalysisObject | undefined {
  const normalized = code.toLowerCase().replace(/-/g, '_');
  return ANALYSIS_OBJECTS.find(item => item.codigo === (normalized === 'table_joint' ? 'mesa_bistro' : normalized));
}

export function companyAnalysisObjects(assets: readonly {codigo_yolo: string; nome_classe: string}[]): AnalysisObject[] {
  return assets.flatMap(asset => {
    const item = findAnalysisObject(asset.codigo_yolo);
    return item ? [{...item, nome: asset.nome_classe}] : [];
  });
}
