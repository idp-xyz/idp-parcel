// 货主客户账户登记表单的纯逻辑（票 business-parties-object-page/03）：形状照 business-party-form.ts——格少、低频、无矩阵，直接逐字段
// 表单（ADR-0101 决定八）。全部是纯函数，node:test 钉着；组件 OpenAccountForm.tsx 与 AccountFixForm 只负责摆。
//
// **不算摘要、不裁任何门、不判领域规则**（伞票 admin-write-faces/07 硬句）：账户编码与所属参与方是否为空、参与方在不在册、是不是同一
// 租户、修订号连不连续，一律原样送上去让服务端逐格答；这里只做编码层：修订号编成 JSON 整数、墙钟时刻换成 RFC 3339、可缺的键缺席。
// **各格不裁首尾空白**，理由同 business-party-form.ts 文件头；**载荷不带租户格**，镜像受控 CLI 输入里 `customerAccounts` 数组的一项。

import { wallTimeToRfc3339 } from '../moment';
import { revisionOf } from './registration-form';

export interface CustomerAccountDraft {
  accountId: string;
  customerPartyId: string;
  /** 文本框原值；编成整数在组载荷时做。 */
  revision: string;
  basis: string;
  /** `datetime-local` 原值（操作者本地墙钟），留空即缺席。 */
  effectiveFrom: string;
}

/** 键名逐字取登记快照提示（presentation.ts 的 customer-account）。 */
export interface CustomerAccountRegistrationItem {
  accountId: string;
  customerPartyId: string;
  revision?: number;
  basis: string;
  effectiveFrom?: string;
}

export interface CustomerAccountRegistrationPayload {
  customerAccounts: CustomerAccountRegistrationItem[];
}

export function emptyCustomerAccountDraft(): CustomerAccountDraft {
  return { accountId: '', customerPartyId: '', revision: '', basis: '', effectiveFrom: '' };
}

export function customerAccountPayloadOf(draft: CustomerAccountDraft, timeZone: string): CustomerAccountRegistrationPayload {
  const item: CustomerAccountRegistrationItem = {
    accountId: draft.accountId,
    customerPartyId: draft.customerPartyId,
    basis: draft.basis,
  };
  const revision = revisionOf(draft.revision);
  if (revision !== undefined) item.revision = revision;
  if (draft.effectiveFrom.trim() !== '') {
    const moment = wallTimeToRfc3339(draft.effectiveFrom, timeZone);
    if (moment !== null) item.effectiveFrom = moment;
  }
  return { customerAccounts: [item] };
}

