// 送人去一张登记表单的地址（`#/<模块>?entry=<哪一口>&set.<格>=…&list.<格>=…`）：运单详情上「手工建派送任务」「出面单」这类动作
// 把这一票已知的标识带过去，到了那一页开对应那一口、把这几格填上，人核对之后再交。零依赖、不引 React，节点测试直接加载。
// 标量格写 `set.`，数组格写 `list.`（一个值的数组也是数组，不能靠重复次数猜）；值只是标识与时刻，不带租户取值。

/** 地址上指名开哪一口的键。 */
export const ENTRY_TARGET_PARAM = 'entry';
const SCALAR_PREFIX = 'set.';
const LIST_PREFIX = 'list.';

export interface EntryLink {
  targetId: string;
  values: Record<string, string | string[]>;
}

/** 送到某一页某一口的地址。空串与空数组不写进去：那一格让那一页按自己的规矩起值（自动编号、留空待填）。 */
export function entryLinkHash(moduleId: string, link: EntryLink): string {
  const params = new URLSearchParams();
  params.set(ENTRY_TARGET_PARAM, link.targetId);
  for (const [field, value] of Object.entries(link.values)) {
    if (Array.isArray(value)) {
      for (const item of value) if (item !== '') params.append(LIST_PREFIX + field, item);
    } else if (value !== '') {
      params.set(SCALAR_PREFIX + field, value);
    }
  }
  return `#/${moduleId}?${params.toString()}`;
}

function querySegment(hash: string): string {
  const at = hash.indexOf('?');
  return at < 0 ? '' : hash.slice(at + 1);
}

/** 地址上带的表单链接；没有 entry 键即没有。认不得的键不进 values。 */
export function entryLinkOf(hash: string): EntryLink | null {
  const params = new URLSearchParams(querySegment(hash));
  const targetId = params.get(ENTRY_TARGET_PARAM) ?? '';
  if (targetId === '') return null;
  const values: Record<string, string | string[]> = {};
  for (const [key, value] of params) {
    if (key.startsWith(SCALAR_PREFIX)) values[key.slice(SCALAR_PREFIX.length)] = value;
    else if (key.startsWith(LIST_PREFIX)) {
      const field = key.slice(LIST_PREFIX.length);
      const held = values[field];
      values[field] = Array.isArray(held) ? [...held, value] : [value];
    }
  }
  return { targetId, values };
}

/**
 * 用过之后的地址：去掉 entry 与各格，别的键原样。页面读到链接就把地址换成这一份——标签切走再回来时壳层落回的是干净的地址，
 * 不会再按旧链接把人改过的格冲掉。
 */
export function hashWithoutEntryLink(hash: string): string {
  const at = hash.indexOf('?');
  if (at < 0) return hash;
  const params = new URLSearchParams(hash.slice(at + 1));
  for (const key of [...params.keys()]) {
    if (key === ENTRY_TARGET_PARAM || key.startsWith(SCALAR_PREFIX) || key.startsWith(LIST_PREFIX)) params.delete(key);
  }
  const rest = params.toString();
  return rest === '' ? hash.slice(0, at) : `${hash.slice(0, at)}?${rest}`;
}

/**
 * 链接上的值落成某一口表单的预填：只收那一口有的格（别的页多带的键不写进去）；一行一项的格把数组摆成一行一个，
 * 其余格只收标量。字段只看路径与种类，不引表单件，节点测试照样加载。
 */
export function entryLinkPrefill(
  fields: readonly { path: string; kind: string }[],
  values: Record<string, string | string[]>,
): Record<string, string> {
  const prefill: Record<string, string> = {};
  for (const field of fields) {
    const value = values[field.path];
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (field.kind === 'string-list') prefill[field.path] = value.join('\n');
    } else {
      prefill[field.path] = value;
    }
  }
  return prefill;
}
