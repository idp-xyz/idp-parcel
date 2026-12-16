// 客户与合同页上几种「只有编号的对象」怎么让人认得出来。
//
// 接受前财务控制策略、接单规则包没有登记名称，选单与列表里只写编号，人看不出选的是哪一份。这里拿它们自己的正文说：控制策略说它
// 做什么、不通过怎么办，规则包说它给哪个产品、哪份合同。计价范围写在价卡上，候选从价卡目录里来。
//
// 同一对象有几版时说现在在用的那一版，没有在用的说最后一版：合同指名的是对象，哪一版适用由接单那一刻定。
// 纯函数，node:test 直接跑。

import type { PriceCardRecord } from '../pricing/api';
import type {
  CommercialPolicyListResponseBody,
  PreAcceptanceControlRecord,
  PreAcceptanceFinancialControlPolicyRecord,
  RulePackageRecord,
} from './api';
import type { PickerOption } from './PublicationFormFields';
import { controlFailureDispositionLabels, controlKindLabels, labelOf } from './presentation';
import { nameWithId, type NameDirectory } from './ref-links';
import { versionStanding } from './version-period';

/** 一份控制策略做什么：「预付冻结，不通过就拒绝」。几项按判断顺序排；没登正文的说没登。 */
export function controlPolicyText(policy: PreAcceptanceFinancialControlPolicyRecord): string {
  const controls = [...(policy.content?.controls ?? [])].sort((a, b) => a.order - b.order);
  if (controls.length === 0) return '还没登控制内容';
  const failures = new Set(controls.map((item) => item.onFailure));
  const kind = (code: string) => labelOf(controlKindLabels, code);
  const failure = (code: string) => `不通过就${labelOf(controlFailureDispositionLabels, code)}`;
  return failures.size === 1
    ? `${controls.map((item) => kind(item.control)).join('、')}，${failure(controls[0]!.onFailure)}`
    : controls.map((item) => `${kind(item.control)}，${failure(item.onFailure)}`).join('；');
}

/** 控制策略标识 → 它做什么。 */
export function controlPolicyTexts(body: CommercialPolicyListResponseBody | undefined): ReadonlyMap<string, string> {
  const policies = body?.kind === 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY' ? body.policies : [];
  const oldestFirst = [...policies].sort((a, b) => Date.parse(a.effectiveStartsAt) - Date.parse(b.effectiveStartsAt));
  const shown = new Map<string, PreAcceptanceFinancialControlPolicyRecord>();
  for (const policy of oldestFirst) {
    const known = shown.get(policy.objectId);
    if (known === undefined || versionStanding(known) !== 'EFFECTIVE' || versionStanding(policy) === 'EFFECTIVE') {
      shown.set(policy.objectId, policy);
    }
  }
  return new Map([...shown].map(([objectId, policy]) => [objectId, controlPolicyText(policy)]));
}

/** 一版合同在「接单前要不要做财务控制」那本册里的键。 */
export function contractVersionKey(objectId: string, version: string): string {
  return `${objectId}@${version}`;
}

/** 合同版本 → 它整份要不要做接单前财务控制的声明。声明另册存放，合同行上没有。 */
export function declaredControls(body: CommercialPolicyListResponseBody | undefined): ReadonlyMap<string, PreAcceptanceControlRecord> {
  const declared = body?.kind === 'PRE_ACCEPTANCE_CONTROL' ? body.policies : [];
  return new Map(declared.map((record) => [contractVersionKey(record.contractObjectId, record.contractVersion), record]));
}

/** 接单规则包标识 → 它给哪个产品、哪份合同。 */
export function rulePackageTexts(
  body: CommercialPolicyListResponseBody | undefined,
  names: NameDirectory,
): ReadonlyMap<string, string> {
  const packages = body?.kind === 'ACCEPTANCE_RULE_PACKAGE' ? body.policies : [];
  const oldestFirst = [...packages].sort((a, b) => Date.parse(a.effectiveStartsAt) - Date.parse(b.effectiveStartsAt));
  return new Map(oldestFirst.map((record) => [record.objectId, rulePackageText(record, names)]));
}

function rulePackageText(record: RulePackageRecord, names: NameDirectory): string {
  const product = names.serviceProducts.get(record.serviceProduct) ?? record.serviceProduct;
  return record.contract === '' ? `${product}，各合同通用` : `${product}，只给合同 ${record.contract}`;
}

/** 编号 → 说明 的表变成选单候选：说明在前，编号在后。 */
export function describedOptions(texts: ReadonlyMap<string, string>): PickerOption[] {
  return [...texts].map(([objectId, text]) => ({ value: objectId, label: `${text} · ${objectId}` }));
}

/**
 * 合同能取价的计价范围：向客户收费的卖价卡用着的那些，一个范围一项，标签写它下面有几个价格方案。已退役的卡不算；还没到生效时间
 * 的算——合同常常先于新价签好。
 */
export function sellPriceScopeOptions(cards: readonly PriceCardRecord[], names: NameDirectory): PickerOption[] {
  const plans = new Map<string, Set<string>>();
  for (const card of cards) {
    if (card.direction !== 'SELL' || card.purpose !== 'CUSTOMER_CHARGE' || card.retiredAt !== undefined) continue;
    plans.set(card.scope, (plans.get(card.scope) ?? new Set<string>()).add(card.planId));
  }
  return [...plans]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([scope, planIds]) => {
      const name = nameWithId(names.scopes, scope);
      return { value: scope, label: `${name === scope ? '' : `${name}，`}下面有 ${planIds.size} 个价格方案` };
    });
}
