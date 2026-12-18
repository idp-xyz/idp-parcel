import { moduleInfoById } from '../../navigation';
import type { TemplateViewState } from '../../templates/state-slot';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import type { CustomerAccountListResponseBody } from '../party/api';
import { partyContractsViewHash } from '../party/party-contracts-address';

export type OwnerAnswer = ApiResult<CustomerAccountListResponseBody> | null;

export function ownerPlaceholder(answer: OwnerAnswer): string {
  if (!answer) return '正在读取货主账户';
  return answer.kind === 'outcome' ? '没有货主客户账户' : '未能读取货主账户';
}

/** 货主尚未选定时依据账户读口判断。下拉候选为空也可能是读取失败或没有授予。 */
export function ownerAccountState(subject: string, answer: OwnerAnswer, reload: () => void): TemplateViewState {
  // 库存页在名册回来后的下一帧选中第一位货主。
  if (answer?.kind === 'outcome' && answer.body.accounts?.length) return { kind: 'loading', shape: 'table' };
  return catalogueViewState(answer, 0, reload, {
    module: moduleInfoById['party-contracts'],
    endpoint: 'GET /commercial-customer-accounts',
    emptyTitle: '还没有货主客户账户',
    emptyDescription: `${subject}按货主归属。请先在「客户与合同」登记货主的客户账户。`,
    emptyAction: {
      label: '查看客户账户',
      onClick: () => { window.location.hash = partyContractsViewHash('#/party-contracts', 'accounts'); },
    },
  });
}
