// 费用项目页几张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。

import { registerSettlementParameter } from '../settlement/api';
import { readRegistration } from '../settlement/registration-reading';
import type { ShipmentJob } from '../shipment-request/shipment-draft';
import { rateText, wordOf, type Attribution, type Confirmation, type Ending, type SplitForm } from './fee-items-words';

const job = (key: string, name: string, kind: string, document: Record<string, unknown>, done: string): ShipmentJob => ({ key, name, content: document, run: async () => readRegistration(await registerSettlementParameter(kind, document), done) });
/** `seen` 是照着哪一版登的，没给的是登一项册上还没有的：别人在这以后又登过的，服务端不收。 */
export const itemJob = (feeItem: string, name: string, seen = 0): ShipmentJob => job('item', name.trim(), 'fee-item', { feeItem, name: name.trim(), seenRevision: seen }, seen ? `${feeItem} 改叫「${name.trim()}」了` : `${name.trim()}登上了`);
export const confirmationJob = (feeItem: string, basisKind: Confirmation): ShipmentJob => job('confirmation', '几时算数', 'charge-confirmation-condition', { feeItem, basisKind }, `${wordOf(basisKind)}算数`);
export const attributionJob = (feeItem: string, form: Attribution): ShipmentJob => job('attribution', '归在哪天', 'charge-attribution', { feeItem, form }, `归在${wordOf(form)}`);
export const rateKey = (outcome: Ending): string => `rate/${outcome}`;
export const rateJob = (feeItem: string, outcome: Ending, rateBps: number, basis: string): ShipmentJob => job(rateKey(outcome), wordOf(outcome), 'final-outcome-charge-rate', { feeItem, outcome, rateBps, basis: basis.trim() }, rateText(rateBps));
export const splitFormJob = (ruleVersion: string, form: SplitForm): ShipmentJob => job('form', `规则 ${ruleVersion}`, 'allocation-form', { ruleVersion, form }, wordOf(form));
export const splitRuleJob = (feeItem: string, ruleVersion: string): ShipmentJob => job('rule', '这一项照它分', 'allocation-fee-item-rule', { feeItem, ruleVersion }, `照 ${ruleVersion} 分`);
