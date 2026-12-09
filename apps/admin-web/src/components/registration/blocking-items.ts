/**
 * 关闭清关单被挡时，响应体逐项列出挡着的事项（未解决与冲突）。续办是逐项处置，不是重试，所以要在答复里看得见是哪几项，
 * 不让人去技术详情里翻 JSON。缺席或为空即没有被挡，不补一句。
 */
export interface BlockingItem {
  obligation: string;
  scope: string;
  state: string;
  basis: string;
  conflictsWith?: string[];
}

const stateWords: Record<string, string> = { UNRESOLVED: '未解决', CONFLICT: '冲突' };

export function blockingItemLines(items: BlockingItem[] | undefined): string[] {
  if (!items || items.length === 0) return [];
  return items.map((item) => {
    const state = stateWords[item.state] ?? item.state;
    const conflicts = item.conflictsWith?.length ? `；相互矛盾：${item.conflictsWith.join('、')}` : '';
    return `${item.obligation}（${item.scope}）——${state}，依据 ${item.basis}${conflicts}`;
  });
}
