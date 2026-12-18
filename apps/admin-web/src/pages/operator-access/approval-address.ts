import { hashQueryValue } from '../../templates/address-query';

// 三项业务共享一个工作区标签。只把业务类型写进地址，草稿留在当前标签里。
export const kinds = ['commercial', 'priceCardApproval', 'referenceReview'] as const;
export type Kind = (typeof kinds)[number];

export function approvalRulesHash(kind: Kind = 'commercial'): string {
  return kind === 'commercial' ? '#/approval-rules' : `#/approval-rules?kind=${kind}`;
}

export function approvalKindFromHash(hash: string): Kind {
  const value = hashQueryValue(hash, 'kind');
  return kinds.find((kind) => kind === value) ?? 'commercial';
}

// 只迁移旧的审批入口，不把操作者目录的搜索词、翻页信息带到新页。
export function migrateApprovalHash(hash: string): string {
  if (!/^#\/?operator-access\/?\?/.test(hash) || hashQueryValue(hash, 'tab') !== 'approval-rules') return hash;
  return approvalRulesHash(approvalKindFromHash(hash));
}
