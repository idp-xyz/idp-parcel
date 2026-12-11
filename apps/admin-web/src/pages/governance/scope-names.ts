// 范围版本的名称（纯 TypeScript，node:test 直接测）。范围版本在各本册上是一串要逐字相等的引用，人认不出哪一串是哪个范围；
// 名称只挂在它旁边给人读，系统判断照旧只认那一串。没起名的范围照旧显示引用本身。

export interface ScopeNameRecord {
  scope: string;
  name: string;
  note: string;
  namedBy: string;
  namedAt: string;
}

export type ScopeNames = ReadonlyMap<string, ScopeNameRecord>;

export function scopeNamesOf(records: readonly ScopeNameRecord[]): ScopeNames {
  return new Map(records.map((record) => [record.scope, record]));
}

/** 一个范围在一行字里的写法：有名字的写「名字（引用）」，没起名的只有引用。 */
export function scopeText(names: ScopeNames, scope: string): string {
  const named = names.get(scope);
  return named ? `${named.name}（${scope}）` : scope;
}

/** 页上要列出的范围：各处出现过的引用去重，按出现次序；起过名而此刻哪里都没用着的排在最后。 */
export function knownScopes(names: ScopeNames, ...lists: readonly (readonly (string | undefined)[])[]): string[] {
  const scopes: string[] = [];
  for (const scope of [...lists.flat(), ...names.keys()]) {
    if (scope !== undefined && scope !== '' && !scopes.includes(scope)) scopes.push(scope);
  }
  return scopes;
}

export const scopeNameLimit = 40;
export const scopeNoteLimit = 200;

/** 一次起名的载荷。范围引用原样送（它要与册上的串逐字相等）；名称必填，长度与服务端同一个上限。答 problem 时不提交。 */
export function scopeNamingOf(draft: { scope: string; name: string; note: string }): { payload: { scope: string; name: string; note: string } } | { problem: string } {
  if (draft.scope.trim() === '') return { problem: '请填写范围编号。' };
  const name = draft.name.trim();
  const note = draft.note.trim();
  if (name === '') return { problem: '请填写名称。' };
  if ([...name].length > scopeNameLimit) return { problem: `名称不超过 ${scopeNameLimit} 个字。` };
  if ([...note].length > scopeNoteLimit) return { problem: `说明不超过 ${scopeNoteLimit} 个字。` };
  return { payload: { scope: draft.scope, name, note } };
}
