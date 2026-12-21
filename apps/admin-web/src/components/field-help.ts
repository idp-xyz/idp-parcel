// 兼容已有表单的必填标记。带序号的重复字段仍须为帮助按钮提供可区分的名称。
export function fieldCaption(label: string, required = false) {
  const text = label.replace(/\s*\*(?=\s*(?:（\d+）)?$)/u, '').trim();
  return { text, required: required || text !== label.trim() };
}

export type HelpState = 'closed' | 'hover' | 'focus' | 'pinned';
export type HelpAction = 'enter' | 'leave' | 'focus' | 'toggle' | 'dismiss';

export function nextHelpState(state: HelpState, action: HelpAction): HelpState {
  switch (action) {
    case 'enter':
      return state === 'closed' ? 'hover' : state;
    case 'leave':
      return state === 'hover' ? 'closed' : state;
    case 'focus':
      return state === 'pinned' ? state : 'focus';
    case 'toggle':
      return state === 'pinned' ? 'closed' : 'pinned';
    case 'dismiss':
      return 'closed';
  }
}
