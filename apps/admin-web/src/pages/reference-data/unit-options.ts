import type { UnitRecord } from './api';

// 同一单位的两种代码在目录中各自保留。不能根据系数判断别名，例如 1 mL 和 1 cm³ 需要互换。
export function unitFamily(code: string) {
  if (code === 'CBM') return 'M3';
  if (code === 'PIECE') return 'PCS';
  return code;
}

export function unitTargets(source: UnitRecord, rows: readonly UnitRecord[]) {
  const unique = new Map<string, UnitRecord>();
  for (const row of rows) {
    const code = unitFamily(row.code);
    if (row.category !== source.category || row.baseUnit !== source.baseUnit || code === unitFamily(source.code)) continue;
    if (!unique.has(code) || row.code === code) unique.set(code, row);
  }
  return [...unique.values()];
}

const shortcuts = [
  ['KG', 'LB'],
  ['KG', 'G'],
  ['LB', 'OZ'],
  ['CM', 'IN'],
  ['CM', 'FT'],
  ['MM', 'IN'],
  ['M3', 'FT3'],
  ['M3', 'L'],
  ['CM3', 'ML'],
  ['DZ', 'PCS'],
  ['PR', 'PCS'],
] as const;

export function unitPairs(rows: readonly UnitRecord[]) {
  const entries = new Map(rows.map((row) => [row.code, row]));
  const pairs: [UnitRecord, UnitRecord][] = [];
  for (const [a, b] of shortcuts) {
    const from = entries.get(a);
    const to = entries.get(b);
    if (from && to && from.category === to.category && from.baseUnit === to.baseUnit) pairs.push([from, to]);
  }
  return pairs;
}

export function chooseTarget(source: UnitRecord, rows: readonly UnitRecord[], requested?: string) {
  const choices = unitTargets(source, rows);
  const family = unitFamily(source.code);
  const pair = shortcuts.find(([a, b]) => a === family || b === family);
  const preferred = pair && (pair[0] === family ? pair[1] : pair[0]);
  return (
    choices.find((row) => row.code === (requested && unitFamily(requested))) ?? choices.find((row) => row.code === preferred) ?? choices[0]
  );
}
