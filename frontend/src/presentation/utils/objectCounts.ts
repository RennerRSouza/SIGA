import {findAnalysisObject} from '../../core/ai/analysisCatalog';

const OBJECT_NAMES = new Map([
  ['Black-Fold-Table', 'Bistrô Preto'],
  ['black_fold_table', 'Bistrô Preto'],
  ['Brown-Fold-Table', 'Bistrô Marrom'],
  ['table_joint', 'Bistrô Marrom'],
  ['Gradil', 'Gradil'],
  ['mesa_bistro', 'Bistrô Marrom'],
]);

export function objectDisplayName(label: string) {
  return OBJECT_NAMES.get(label) ?? findAnalysisObject(label)?.nome ?? label;
}

export function additionDisplayName(label: string) {
  return objectDisplayName(label);
}

export function groupObjectCounts(counts: Record<string, number>, labels = Object.keys(counts)) {
  const grouped = new Map<string, number>();
  for (const label of new Set(labels)) {
    const object = label === 'Brown-Fold-Table' ? 'table_joint' : label;
    grouped.set(object, (grouped.get(object) ?? 0) + (counts[label] ?? 0));
  }
  return [...grouped];
}
