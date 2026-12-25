// 供应商账单与审核应付在各页共用的说法（UC-SA-004）：账单号怎么取、应付单号怎么显示、没有号时说什么、操作证据说成谁、账单没登上时
// 说的那一句。纯函数，node:test 直接跑；按金额范围审核的判读在 supplier-bill-audit.ts，页面在 pages/supplier-bills。
//
// 答复的业务判别由服务端给（outcome），这里只把它译成一句操作者看得懂的话，不另判业务。

import { withNotAcceptedTail } from '../../components/registration/answer-rows';
import { noOperatorNames, operatorOfEvidence, type OperatorNames } from '../operator-access/operator-names';
import { shortPrincipalRef } from '../../components/principal-ref';
import { documentNumberAbsenceNote } from '../../vocabulary/document-numbering';
import type { SupplierBillLinePayableRecord, SupplierBillReceptionRecord, SupplierBillReceptionResponseBody } from './api';

// —— 账单号与主张标识 ——

/**
 * 票 11 期间，接收口还没有放供应商账单号的格，页面把主张标识生成为「供应商/账单号」、再从里面取回账单号显示。这种主张标识永久
 * 留在册上（接收行、审核应付与交接信封都引用它），账单号册不从它拆号回填（ADR-0357 决定一）；这里只为显示取回，不进检索与查重。
 * 不是这种形状的（随机生成的、接口送入的）取不到，答 undefined。
 */
export function legacyBillNumberOf(claim: string, supplier: string): string | undefined {
  const prefix = `${supplier}/`;
  if (!claim.startsWith(prefix) || claim.length === prefix.length) return undefined;
  return claim.slice(prefix.length);
}

/** 一份账单的供应商账单号：服务端账单号册上的那个；没有（旧行）再从主张标识里取回；都没有答 undefined。 */
export function billNumberOf(row: Pick<SupplierBillReceptionRecord, 'claim' | 'supplier' | 'supplierBillNumber'>): string | undefined {
  return row.supplierBillNumber ?? legacyBillNumberOf(row.claim, row.supplier);
}

/**
 * 操作证据 `OPERATOR/<发行方>#<sub>` 示成谁：登了姓名示姓名，没登示 sub 的短名；缺席即那一份不记提交方。审核授权上登的审核人
 * 是不带前缀的「发行方#sub」，同样走这里。
 */
export function operatorWords(evidence: string | undefined, names: OperatorNames = noOperatorNames): string {
  if (!evidence) return '不记提交方';
  const operator = operatorOfEvidence(evidence);
  return names.get(operator) ?? shortPrincipalRef(operator);
}

// —— 应付单号 ——

/** 一笔应付在页面上的主标识：应付单号（ADR-0355 决定十一）；没有号的照旧显应付标识，为什么没号由 payableNumberAbsenceNote 注明。 */
export function payableLabel(payable: Pick<SupplierBillLinePayableRecord, 'payable' | 'documentNumber'>): string {
  return payable.documentNumber ?? payable.payable;
}

/** 没有应付单号时注明的那一句，按应付上记下的原因说，不一律写成「上线前开立」；有号时没有这一句。 */
export function payableNumberAbsenceNote(
  payable: Pick<SupplierBillLinePayableRecord, 'documentNumber' | 'documentNumberAbsence'>,
): string | undefined {
  if (payable.documentNumber || !payable.documentNumberAbsence) return undefined;
  return documentNumberAbsenceNote(payable.documentNumberAbsence);
}

// —— 登记供应商账单的答复 ——

/** 接收答复里这几格说明库上已有这份账单或刚落了一份：重读账单册。 */
export const receptionSettled = new Set(['BILL_RECEIVED', 'EXISTING_RESULT']);

/** 未受理点名的那一格在账单接收表上的名字。 */
const receptionFieldLabels: Record<string, string> = { claim: '账单主张', version: '版本', directives: '逐行对上方式' };

/** 没登上时说的那一句。supplierName、costName 把供应商、一版成本说成人看得懂的，由调用方交进来。 */
export function receptionRefusalText(body: SupplierBillReceptionResponseBody, billNumber: string, supplierName: (supplier: string) => string = (supplier) => supplier, costName: (version: string) => string = (version) => version): string {
  switch (body.outcome) {
    case 'VERSION_CONFLICT':
      return `没有登上：就在刚才，账单 ${billNumber.trim()} 的同一版有人登了，内容不一样。先看登上的那份；供应商真是又改了一次的，再按一次，登成下一版。`;
    case 'SOURCE_NOT_ACCEPTED':
      return withNotAcceptedTail('没有登上：有一行对的成本不在册上，或者金额和「对上」「不符」说的不一致。', body, receptionFieldLabels);
    case 'BILL_UNDECIDED':
      return body.undecidedReason === 'CONVERSION_UNCONFIGURED' ? '没有登上：账单的币种和成本的币种不一样，公司还没登怎么换算。' : '没有登上：系统这一次没有答出结果，过一会儿再按一次。';
    case 'SUPPLIER_BILL_NUMBER_CONFLICT':
      return body.registeredSupplierBillNumber
        ? `没有登上：这张账单登过，账单号是 ${body.registeredSupplierBillNumber}。更正版不能换账单号，照原件核对。`
        : `没有登上：这家的账单号 ${billNumber.trim()} 登过了。供应商改了重发的，打开登过的那张点「登更正版」。`;
    case 'CLAIM_SUPPLIER_CONFLICT':
      return `没有登上：原来那一版是${body.registeredSupplier ? supplierName(body.registeredSupplier) : '另一家供应商'}的，更正版不能换供应商。真是另一家的账单，另登一张。`;
    case 'EXPECTED_COST_SUPPLIER_MISMATCH': {
      const wrong = body.expectedCostSupplier;
      return `没有登上：${wrong ? costName(wrong.version) : '有一笔成本'}是${wrong?.supplier ? supplierName(wrong.supplier) : '别家供应商'}的成本，不是这家的。先去掉这一行。`;
    }
    case 'EXPECTED_COST_SUPPLIER_UNRECORDED':
      return `没有登上：${body.expectedCostSupplier ? costName(body.expectedCostSupplier.version) : '有一笔成本'}早先没记是哪家供应商的，核不了是不是这家的。先去掉这一行。`;
    case 'EXPECTED_COST_NOT_CURRENT': {
      const stale = body.notCurrent;
      return `没有登上：${stale ? costName(stale.version) : '有一笔成本'}${stale?.withdrawn ? '刚被撤下' : '刚改过'}。关掉再打开，照现在的成本对。`;
    }
    default:
      return `系统答复 ${body.outcome}。`;
  }
}
