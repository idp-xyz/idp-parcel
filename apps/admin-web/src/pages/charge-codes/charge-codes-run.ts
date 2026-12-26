// 费用代码页几张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。

import { postMasterData } from '../catalogue-api';
import { registerSettlementParameter } from '../settlement/api';
import { ledgerSideLabels, type LedgerSide } from '../settlement/ledger-accounts';
import { readRegistration } from '../settlement/registration-reading';
import { good, read, type ShipmentJob } from '../shipment-request/shipment-draft';
import type { AccountChange } from './charge-codes-words';

interface CodeAnswer {
  outcome: string;
  field?: string;
  cause?: string;
}
/** 一个代码在一张表单里送的三样，各认各的。 */
export const jobKeys = { code: (code: string) => `code/${code}`, sort: (code: string) => `sort/${code}`, account: (code: string, side: LedgerSide) => `${side}/${code}` };
/** `seen` 是照着哪一版登的，零版即登一个目录上还没有的：别人在这以后又登过的，服务端不收。 */
export const codeJob = (code: string, name: string, seen = 0, done = `${name.trim()}登上了`): ShipmentJob => ({
  key: jobKeys.code(code),
  name: `${name.trim()}（${code}）`,
  content: [name.trim(), seen],
  run: async () =>
    read(await postMasterData<CodeAnswer>('/pricing-charge-code-registrations', { chargeCode: code, name: name.trim(), seenRevision: seen }), {
      REGISTERED: good(seen ? `${code} 改叫「${name.trim()}」了` : done),
      ALREADY_REGISTERED: good('本来就是这个名称，没有变化'),
      CONFLICT: ({ cause }) => `没有登上：${cause ?? '刚有人改过，关上再打开看看'}`,
      NOT_ACCEPTED: ({ field }) => `没有登上：${field === 'name' ? '名称不能空，最多 40 个字' : '代码只能用大写字母、数字和下划线，以字母开头'}`,
    }),
});
export const sortJob = ({ code, name }: { code: string; name: string }, feeItem: string, itemName: string, basis: string): ShipmentJob => ({
  key: jobKeys.sort(code),
  name,
  content: [feeItem, basis.trim()],
  run: async () => readRegistration(await registerSettlementParameter('fee-item-mapping', { pricingChargeCode: code, feeItem, basisRef: basis.trim() }), `归进「${itemName}」了`),
});
/** 以后出的凭证照新的记，出过的不动。 */
export const accountJob = ({ code, name, side, account, seen }: AccountChange): ShipmentJob => ({
  key: jobKeys.account(code, side),
  name: `${name}的${ledgerSideLabels[side]}`,
  content: account,
  run: async () => readRegistration(await registerSettlementParameter('charge-code-ledger-account', { pricingChargeCode: code, side, ledgerAccount: account, seenRevision: seen }), `记到 ${account}`),
});
