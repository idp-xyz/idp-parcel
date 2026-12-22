// 停用一家往来单位之前要知道的那件事（2026-12-15 用户定）：停用只管这家单位自己——之后不能再同它新建合作关系、客户账户、
// 报价——它名下已有的客户账户与合作关系不跟着停。接单看的是客户账户自己的状态（parcel-shipment 那一侧的
// CustomerAccountStanding），不看账户所属的单位，所以只停单位、不停账户，这个账户照旧能下新单。服务端不因此拦停用；
// 停用对话框把名下还没停的列出来，让人知道还要一并处理哪些。
//
// 这里是读哪些、怎么列的那一半，纯函数，node:test 钉着；接上取数层的那一半在 BusinessPartyDeactivationDialog.tsx。

import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions } from '../catalogue-query';
import type { CustomerAccountListResponseBody, PartyRelationshipListResponseBody } from './api';
import { liveRelationshipStatuses, relationshipsOfParty } from './party-overview';
import { partyRoleLabels } from './presentation';

/** 对话框里每一类至多点名几条；多出来的只报数，列全了人也不会逐条读。 */
export const deactivationLeftoverShown = 5;

/**
 * 这家单位名下还没停用的客户账户：服务端按所属单位与状态筛（已登记、已生效都算——还没生效的到点也会开始接单）。
 * 每页取读口收的最大一档，一家单位名下超过这一档的只报「不止这些」。
 */
export function liveCustomerAccountConditionsOf(partyId: string): CatalogueConditions {
  return { pageSize: 200, filters: { customerPartyId: [partyId], status: ['REGISTERED', 'EFFECTIVE'] } };
}

/** 一类里列出来的那几条与总数。more 为真表示读口那一页之外还有，总数只是下限。 */
export interface DeactivationLeftoverGroup {
  shown: string[];
  count: number;
  more: boolean;
}

/** 两类各自的答案；哪一类读不到就是 'unknown'——不拿读不到当作没有。 */
export interface DeactivationLeftovers {
  accounts: DeactivationLeftoverGroup | 'unknown';
  relationships: DeactivationLeftoverGroup | 'unknown';
  deliveries: DeactivationLeftoverGroup | 'unknown';
}

function groupOf(lines: readonly string[], more: boolean): DeactivationLeftoverGroup {
  return { shown: lines.slice(0, deactivationLeftoverShown), count: lines.length, more };
}

function roleLabelOf(role: string): string {
  return (partyRoleLabels as Record<string, string>)[role] ?? role;
}

/**
 * 把两册的答案读成对话框要列的东西。还在读（null）交 null，对话框那一刻什么都不摆；读到了但没答成的那一类交 'unknown'。
 * 合作关系只列在用的（liveRelationshipStatuses，与名录那一格数的是同一批），每条说清它站哪一侧：「对 X 担任客户」或
 * 「X 对它担任供应商」。
 */
export function deactivationLeftoversOf(
  partyId: string,
  accounts: ApiResult<CustomerAccountListResponseBody> | null,
  relationships: ApiResult<PartyRelationshipListResponseBody> | null,
): DeactivationLeftovers | null {
  if (accounts === null || relationships === null) return null;
  return {
    accounts:
      accounts.kind !== 'outcome'
        ? 'unknown'
        : groupOf(
            accounts.body.accounts.map((row) => row.accountId),
            accounts.body.page.next !== null,
          ),
    deliveries:
      relationships.kind !== 'outcome'
        ? 'unknown'
        : groupOf(
            relationships.body.relationships
              .filter(
                (r) =>
                  r.role === 'AUTHORIZED_DELIVERING_PARTY' &&
                  liveRelationshipStatuses.has(r.status) &&
                  (r.holderId === partyId || r.counterpartyId === partyId),
              )
              .map((r) =>
                r.holderId === partyId
                  ? '替 ' + (r.counterpartyName || r.counterpartyId) + ' 送货'
                  : '委托 ' + (r.holderName || r.holderId) + ' 送货',
              ),
            relationships.body.page.next !== null,
          ),
    relationships:
      relationships.kind !== 'outcome'
        ? 'unknown'
        : groupOf(
            relationshipsOfParty(partyId, relationships.body.relationships)
              .filter((view) => liveRelationshipStatuses.has(view.status))
              .map((view) => {
                const other = view.otherPartyName ?? view.otherPartyId;
                return view.side === 'HOLDER'
                  ? `对 ${other} 担任${roleLabelOf(view.role)}`
                  : `${other} 对它担任${roleLabelOf(view.role)}`;
              }),
            relationships.body.page.next !== null,
          ),
  };
}

/** 一类的那一行数：「2 个」「不止 200 个」。 */
export function leftoverCountText(group: DeactivationLeftoverGroup, unit: string): string {
  return group.more ? `不止 ${group.count} ${unit}` : `${group.count} ${unit}`;
}

/** 两类都答出来了、而且都是空的：对话框说一句「名下没有要一并处理的」比什么都不摆更让人放心。 */
export function nothingLeftBehind(leftovers: DeactivationLeftovers): boolean {
  return (
    leftovers.accounts !== 'unknown' &&
    leftovers.relationships !== 'unknown' &&
    leftovers.deliveries !== 'unknown' &&
    leftovers.deliveries.count === 0 &&
    !leftovers.deliveries.more &&
    !leftovers.relationships.more &&
    !leftovers.accounts.more &&
    leftovers.accounts.count === 0 &&
    leftovers.relationships.count === 0
  );
}
