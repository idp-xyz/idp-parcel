// 费用范围在用清单。
//
// 费用范围没有自己的册，是写在四处的同一个字：客户合同按它约定接受前财务控制，控制策略按它列控制项，结算政策按它定怎么结，
// 账户的接单依据按它去找结算政策。四处要逐字相同才对得上，写错一个字不报错，只是接单时找不到依据——所以填的时候把别处已经在
// 用的列出来给人选。纯函数，node:test 直接跑。

import type { CommercialPolicyListResponseBody, CustomerContractListResponseBody, ResolutionKeyListResponseBody } from './api';
import type { PickerOption } from './PublicationFormFields';

export interface ChargeScopeSources {
  contracts?: CustomerContractListResponseBody;
  controlPolicies?: CommercialPolicyListResponseBody;
  settlementPolicies?: CommercialPolicyListResponseBody;
  resolutionKeys?: ResolutionKeyListResponseBody;
}

/** 各处用着的费用范围，一个范围一项，标签写它在哪几处用着、各有几份（同一对象的几版算一份）；哪一处没读到就不计。 */
export function chargeScopesInUse(sources: ChargeScopeSources): PickerOption[] {
  const uses = new Map<string, Map<string, Set<string>>>();
  const add = (scope: string, place: string, objectId: string) => {
    const places = uses.get(scope) ?? new Map<string, Set<string>>();
    places.set(place, (places.get(place) ?? new Set<string>()).add(objectId));
    uses.set(scope, places);
  };
  for (const contract of sources.contracts?.contracts ?? []) {
    for (const binding of contract.bindings) add(binding.chargeScope, '客户合同', contract.objectId);
  }
  if (sources.controlPolicies?.kind === 'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY') {
    for (const policy of sources.controlPolicies.policies) {
      for (const item of policy.content?.controls ?? []) add(item.chargeScope, '控制策略', policy.objectId);
    }
  }
  if (sources.settlementPolicies?.kind === 'SETTLEMENT_POLICY') {
    for (const policy of sources.settlementPolicies.policies) add(policy.chargeScope, '结算政策', policy.objectId);
  }
  // 让位给新版的旧版不算在用；登好了还没到起用时间的算。
  for (const key of sources.resolutionKeys?.keys ?? []) {
    for (const version of key.versions) {
      if (version.version >= key.currentVersion && version.settlement) add(version.settlement.chargeScope, '接单依据', key.customerAccountId);
    }
  }
  return [...uses.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([scope, places]) => ({
      value: scope,
      label: `已用在${[...places.entries()].map(([place, objects]) => `${place} ${objects.size} 份`).join('、')}`,
    }));
}

/** 格下那句说明：没在用的范围不拦，但说清它为什么可能对不上。 */
export function chargeScopeHint(value: string, options: readonly PickerOption[]): string {
  const typed = value.trim();
  if (typed !== '' && options.length > 0 && !options.some((option) => option.value === typed)) {
    return '别处还没有用这个费用范围。客户合同、控制策略、结算政策与接单依据要写同一个才对得上，先核对是不是写错了。';
  }
  return options.length > 0
    ? '从已在用的里选，或写一个新的；客户合同、控制策略、结算政策与接单依据要写同一个才对得上。'
    : '客户合同、控制策略、结算政策与接单依据要写同一个才对得上。';
}
