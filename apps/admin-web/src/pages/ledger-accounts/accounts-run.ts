// 会计科目页几张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。

import type { LedgerAccountTemplateEntry } from '../../vocabulary/ledger-account-templates';
import { registerSettlementParameter } from '../settlement/api';
import { ledgerSideLabels, registerLedgerAccount, reviseLedgerAccount, type LedgerAccountDraft, type LedgerAccountRow, type MappedChargeCode } from '../settlement/ledger-accounts';
import { readRegistration } from '../settlement/registration-reading';
import type { ShipmentJob } from '../shipment-request/shipment-draft';

/** 登的都是册上还没有的：别人刚用同一个编码登了的，不改它的名。 */
export const registerJob = (draft: LedgerAccountDraft): ShipmentJob => ({ key: draft.code, name: `${draft.code} ${draft.name.trim()}`, content: draft, run: async () => readRegistration(await registerLedgerAccount(draft, { seen: 0 }), `${draft.code} ${draft.name.trim()} 登上了`) });
export const renameJob = (row: LedgerAccountRow, name: string): ShipmentJob => ({ key: `name/${row.code}`, content: name.trim(), run: async () => readRegistration(await reviseLedgerAccount(row, { name: name.trim() }), `${row.code} 改叫「${name.trim()}」了`) });
export const standJob = (row: LedgerAccountRow, active: boolean): ShipmentJob => ({ key: `stand/${row.code}`, content: active, run: async () => readRegistration(await reviseLedgerAccount(row, { active }), `${row.code} ${row.name}${active ? '又能用了' : '停用了'}`) });
/** 一个费用代码的一头改记到别的科目；以后出的凭证照新的记，出过的不动。 */
export const repickJob = ({ chargeCode, side, revision }: MappedChargeCode, account: string, name = chargeCode): ShipmentJob => ({
  key: `${side}/${chargeCode}`,
  name: `${name}（${ledgerSideLabels[side]}）`,
  content: account,
  run: async () => readRegistration(await registerSettlementParameter('charge-code-ledger-account', { pricingChargeCode: chargeCode, side, ledgerAccount: account, ...(revision === undefined ? {} : { seenRevision: revision }) }), `改记到 ${account} 了`),
});
/** 照模板的次序一个个登，上级在前。 */
export const templateJobs = (entries: readonly LedgerAccountTemplateEntry[]): ShipmentJob[] =>
  entries.map(({ code, name, category, direction, parent = '' }) => ({ ...registerJob({ code, name, category, direction, parent }), run: async () => readRegistration(await registerLedgerAccount({ code, name, category, direction, parent }, { seen: 0 }), '登上了') }));
