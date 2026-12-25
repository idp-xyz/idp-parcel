// 供应商账单与应付页几张表单送出去的是什么、答回来怎么说（纯逻辑，node:test 直接跑）。

import type { RegistrationResponseBody } from '../../components/registration';
import type { ApiResult } from '../catalogue-api';
import { auditSupplierBillLine, readSupplierBillNumbering, receiveSupplierBill, type SupplierBillNumberingBody, type SupplierBillReceptionResponseBody } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { rangedAuditAnswerText, rangedAuditSettled, type AuditVerdict, type RangedAuditAnswer, type RangedAuditPayload } from '../settlement/supplier-bill-audit';
import { receptionRefusalText, receptionSettled } from '../settlement/supplier-bills';
import { adjustmentNameOf, adjustmentRefusalText, registerSupplierCostAdjustment, withdrawSupplierCostAdjustment, type SupplierCostAdjustmentPayload } from '../settlement/supplier-cost-adjustments';
import { good, read, unread, type Reading, type ShipmentJob } from '../shipment-request/shipment-draft';
import { billKey } from './supplier-bills-address';
import type { EntryContent } from './supplier-bills-entry';

// ── 登账单 ──

/** 没登上时点名的那家供应商、那笔成本各叫什么。 */
export interface BillNames {
  supplier: (supplier: string) => string;
  cost: (version: string) => string;
}

export function readEntry(answer: ApiResult<SupplierBillReceptionResponseBody>, { claim, version }: { claim: string; version: string }, number: string, names: BillNames): Reading {
  if (answer.kind !== 'outcome') return unread(answer);
  const { body } = answer;
  if (!receptionSettled.has(body.outcome)) return { done: false, text: receptionRefusalText(body, number, names.supplier, names.cost) };
  const text = body.outcome === 'EXISTING_RESULT' ? '刚才那次已经登上了' : body.auditAuthority === 'UNCONFIGURED' ? '登上了。这家由谁审还没登，登好审核人才审得了' : '登上了，等登记的审核人审';
  return { ...good(text), opens: billKey({ claim, claimVersion: version }) };
}
/** 登成哪一份主张的第几版。 */
export interface BillNumbering {
  claim: string;
  version: string;
}
/**
 * 照账单号排：没登过的是头一版；登过的只有更正才往下排，当成新的一张来登就拦下来——多半是登重了，真是重发的要照上一版改，各行审过的
 * 结果才跟得上。
 */
export function numberingFor(answer: ApiResult<SupplierBillNumberingBody>, fresh: string, again: boolean): BillNumbering | Reading {
  if (answer.kind !== 'outcome') return unread(answer);
  const { claim, nextVersion, takenVersions } = answer.body;
  if (!again && claim) return { done: false, text: `这家的这个账单号登过了（第 ${takenVersions[takenVersions.length - 1] ?? '1'} 版）。供应商改了重发的，照上一版改；不是的话核一下账单号` };
  return { claim: claim ?? fresh, version: nextVersion };
}
/**
 * 登的是哪一份主张、第几版，头一次送的时候定下；`held` 按内容记着：没等到答复再按一次，送的是同一份。不记的话，那一次其实已经登上，
 * 再送就会被当成登重了。
 */
export const entryJob = (content: EntryContent, { fresh, again, held, names }: { /** 新账单用的主张标识。 */ fresh: string; again: boolean; held: Map<string, BillNumbering>; names: BillNames }): ShipmentJob => ({
  key: 'bill',
  content,
  run: async () => {
    const slot = JSON.stringify(content);
    const as = held.get(slot) ?? numberingFor(await readSupplierBillNumbering(content.supplier, content.supplierBillNumber ?? ''), fresh, again);
    if ('done' in as) return as;
    held.set(slot, as);
    const answer = await receiveSupplierBill({ ...content, ...as });
    // 有了定论、没登上的，下一次照那时排的版本送。
    if (answer.kind === 'outcome' && !receptionSettled.has(answer.body.outcome)) held.delete(slot);
    return readEntry(answer, as, content.supplierBillNumber ?? '', names);
  },
});

// ── 审核 ──

const verdictWords: Readonly<Record<AuditVerdict, string>> = { PASSED: '付', DISPUTED: '争议', REJECTED: '拒绝' };
const minorOf = ({ rangeFrom, rangeTo }: Pick<RangedAuditPayload, 'rangeFrom' | 'rangeTo'>) => BigInt(rangeTo) - BigInt(rangeFrom);
export const segmentName = (payload: Pick<RangedAuditPayload, 'verdict' | 'rangeFrom' | 'rangeTo'>, currency: string): string => `${verdictWords[payload.verdict]} ${formatMoney(minorOf(payload).toString(), currency)}`;
/** 这一段已经有别的结果了：再送多少次都一样。 */
const settledElsewhere = new Set(['RANGE_ALREADY_DECIDED', 'PAYABLE_CONFLICT', 'DECISION_CONFLICT']);
export function readAudit(answer: ApiResult<RangedAuditAnswer>, currency: string, nameOf: (operator: string) => string): Reading {
  if (answer.kind !== 'outcome') return unread(answer);
  const { body } = answer;
  const text = rangedAuditAnswerText(body, currency, formatMoney, nameOf);
  return rangedAuditSettled.has(body.outcome) ? good(text) : { done: false, text, ...(settledElsewhere.has(body.outcome) ? { over: true } : {}) };
}
export const auditJob = (payload: RangedAuditPayload, name: string, currency: string, nameOf: (operator: string) => string): ShipmentJob => ({
  key: payload.decision,
  name: `${name}，${segmentName(payload, currency)}`,
  content: payload,
  run: async () => readAudit(await auditSupplierBillLine(payload), currency, nameOf),
});
/** 一张账单审下来一共怎样：付、争、拒各几行、多少。 */
export function auditSummary(payloads: readonly RangedAuditPayload[], currency: string): string {
  return (Object.keys(verdictWords) as AuditVerdict[])
    .flatMap((verdict) => {
      const mine = payloads.filter((each) => each.verdict === verdict);
      return mine.length ? [`${verdictWords[verdict]} ${new Set(mine.map(({ line }) => line)).size} 行，${formatMoney(mine.reduce((sum, each) => sum + minorOf(each), 0n).toString(), currency)}`] : [];
    })
    .join('；');
}

// ── 人工登记的成本 ──

const refused = (body: RegistrationResponseBody): Reading => ({ done: false, text: adjustmentRefusalText(body) });
export const readManual = (answer: ApiResult<RegistrationResponseBody>): Reading =>
  read(answer, {
    ADJUSTMENT_REGISTERED: good('登上了，收到这家的账单时对得上它'),
    ALREADY_REGISTERED: good('刚才那次已经登上了'),
    CONTENT_CONFLICT: refused,
    INPUT_NOT_ACCEPTED: refused,
  });
export const manualJob = (payload: SupplierCostAdjustmentPayload): ShipmentJob => ({ key: payload.adjustment, content: payload, run: async () => readManual(await registerSupplierCostAdjustment(payload)) });
export const readWithdrawal = (answer: ApiResult<RegistrationResponseBody>): Reading =>
  read(answer, {
    ADJUSTMENT_WITHDRAWN: good('撤下了'),
    ALREADY_WITHDRAWN: good('已经撤下过了'),
    INPUT_NOT_ACCEPTED: refused,
    ADJUSTMENT_NOT_FOUND: refused,
    PAYABLE_ALREADY_FORMED: (body) => ({ ...refused(body), over: true }),
  });
export const withdrawJob = (version: string, reason: string): ShipmentJob => ({ key: version, content: { version, reason: reason.trim() }, run: async () => readWithdrawal(await withdrawSupplierCostAdjustment(adjustmentNameOf(version), reason.trim())) });
