const OBJECT_NAMES = new Map([
  ['Black-Fold-Table', 'Mesa Preta'],
  ['Brown-Fold-Table', 'Mesa Marrom'],
  ['table_joint', 'Mesa Marrom'],
  ['Gradil', 'Gradil'],
  ['mesa_bistro', 'Mesa Bistrô'],
]);

export function objectDisplayName(label: string) {
  return OBJECT_NAMES.get(label) ?? label;
}

export function additionDisplayName(label: string) {
  return label === 'Brown-Fold-Table' ? 'Bistrô marrom' : objectDisplayName(label);
}

export function groupObjectCounts(counts: Record<string, number>, labels = Object.keys(counts)) {
  const grouped = new Map<string, number>();
  for (const label of new Set(labels)) {
    const object = label === 'Brown-Fold-Table' ? 'table_joint' : label;
    grouped.set(object, (grouped.get(object) ?? 0) + (counts[label] ?? 0));
  }
  return [...grouped];
}
