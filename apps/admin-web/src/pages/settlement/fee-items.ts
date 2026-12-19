// 「账务 → 费用项目」一页的纯函数。费用项目是结算与经营核算用的费用归类：每个费用代码归入一项，确认条件、归属日、分摊规则
// 按项登，经营结果按项归拢。它不是会计科目：记账的科目在「会计科目」页，费用代码另选收入科目与成本科目。目录登在结算参数的 fee-item 册上（POST /settlement-parameter-registrations）：编码登了不改，改名照同一个
// 编码再登一次、追加一版。纯函数，node:test 钉着；组件只负责摆。

import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import type { ChargeCodeCatalogue } from '../../vocabulary/charge-code-catalogue';
import { registerSettlementParameter } from './api';
import { rowsOfRegister, type SettlementParameterRow } from './parameters';

/** 与结算领域 feeItemCodePattern 同一条：大写字母或数字开头，其后只有大写字母、数字、点、横线与下划线，至多 64 位。 */
export const feeItemShape = /^[A-Z0-9][A-Z0-9._-]{0,63}$/;
const maxNameLength = 40;

export interface FeeItemRow {
  feeItem: string;
  name?: string;
  revision?: string;
  registeredAt?: string;
  /** 归入这一项的费用代码，按代码升序。 */
  codes: string[];
  /** 其中此刻有在用的价卡或仓储计费方案出的那些。 */
  codesInUse: string[];
  /** 确认条件册上这一项要等的事；没登缺席。 */
  confirmation?: string;
  /** 归属日册上这一项的归属日；没登缺席。 */
  attribution?: string;
  /** 共享金额分摊规则册上这一项的规则版本；没登缺席。 */
  allocation?: string;
  /** 有在用的码归入了这一项，却缺的那几格：缺确认条件的费用确认不了，缺归属日的进不了账期。 */
  gaps: string[];
}

/**
 * 目录上每一项连同归入的代码与按项登的参数。缺格只在有在用的码归入时才算——没有码在用的项缺什么都还不挡事；排序把有缺格的
 * 提到前面，其余按编码。
 */
export function feeItemRows(parameterRows: readonly SettlementParameterRow[], catalogue: ChargeCodeCatalogue): FeeItemRow[] {
  const rows = [...parameterRows];
  const inUse = new Set(
    catalogue.entries.filter((entry) => (entry.priceCardsInUse ?? 0) + (entry.warehousePlansInUse ?? 0) > 0).map((entry) => entry.chargeCode),
  );
  const fieldOf = (register: string, item: string, field: string) =>
    rowsOfRegister(rows, register).find((row) => row.fields.fee_item === item)?.fields[field];
  const mappings = rowsOfRegister(rows, 'fee-item-mapping');
  return rowsOfRegister(rows, 'fee-item')
    .filter((row) => row.fields.fee_item)
    .map((row): FeeItemRow => {
      const feeItem = row.fields.fee_item ?? '';
      const codes = mappings
        .filter((mapping) => mapping.fields.fee_item === feeItem)
        .map((mapping) => mapping.fields.pricing_charge_code ?? '')
        .sort();
      const codesInUse = codes.filter((code) => inUse.has(code));
      const confirmation = fieldOf('charge-confirmation-condition', feeItem, 'required_basis_kind');
      const attribution = fieldOf('charge-attribution', feeItem, 'form');
      const gaps = codesInUse.length === 0 ? [] : [confirmation ? '' : '确认条件', attribution ? '' : '归属日'].filter(Boolean);
      return {
        feeItem,
        name: row.fields.name || undefined,
        revision: row.fields.revision,
        registeredAt: row.fields.registered_at,
        codes,
        codesInUse,
        confirmation,
        attribution,
        allocation: fieldOf('allocation-fee-item-rule', feeItem, 'rule_version'),
        gaps,
      };
    })
    .sort((left, right) => Number(right.gaps.length > 0) - Number(left.gaps.length > 0) || left.feeItem.localeCompare(right.feeItem));
}

export interface FeeItemDraft {
  feeItem: string;
  name: string;
}

/** 输入时就规整成编码的写法：小写转大写，空格换成横线。 */
export function normalizeFeeItem(text: string): string {
  return text.toUpperCase().replace(/\s+/g, '-');
}

export function feeItemDraftProblems(draft: FeeItemDraft): string[] {
  const problems: string[] = [];
  if (!feeItemShape.test(draft.feeItem.trim())) problems.push('编码只能是大写字母、数字、点、横线和下划线，以字母或数字开头，最多 64 位');
  const name = draft.name.trim();
  if (name === '') problems.push('请填写名称');
  else if ([...name].length > maxNameLength) problems.push(`名称最多 ${maxNameLength} 个字`);
  return problems;
}

/** 一笔登记的答复写成一句话。 */
export function feeItemAnswerText(answer: ApiResult<RegistrationResponseBody>): string {
  switch (answer.kind) {
    case 'outcome':
      switch (answer.body.outcome) {
        case 'REGISTERED':
          return '已登记';
        case 'ALREADY_REGISTERED':
          return '这个编码已经是这个名称，没有变化';
        case 'INPUT_NOT_ACCEPTED':
          return `没有登记：${answer.body.cause ?? '编码或名称不合规'}`;
        default:
          return `没有登记：${answer.body.cause ?? answer.body.outcome}`;
      }
    case 'loginRequired':
      return '没有登记：登录已失效，请重新登录';
    case 'notGranted':
      return '没有登记：没有登记册配置写授予';
    case 'unconfigured':
      return '没有登记：访问通道尚未配置';
    case 'callerProblem':
      return `没有登记：${answer.detail ?? answer.code}`;
    case 'noAnswer':
      return '这次没处理完，登没登上还不确定；稍后刷新确认';
    default:
      return '连不上系统，没有登记';
  }
}

export function registerFeeItem(draft: FeeItemDraft): Promise<ApiResult<RegistrationResponseBody>> {
  return registerSettlementParameter('fee-item', { feeItem: draft.feeItem.trim(), name: draft.name.trim() });
}
