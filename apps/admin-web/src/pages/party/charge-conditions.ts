// 供应商协议的「收费发生条件」一节：协议按收费发生项的原因逐一声明计不计费，计费的再声明按什么计数。四个原因是运输的
// （运输履约在段走完、订舱、到场时判），一个是报关的（关务在一个报关批次全部放行时判，由谁报关在「清关单」页声明）。
//
// 这一节决定供应商成本出不出得来：协议没声明，那件事就形成不了发生项，后面的采购评价、供应商预期成本与账单匹配全都没有。
// 所以表单把各个原因都摆出来，默认「协议没写」——
// 「写明不收费」是一句要人自己说的声明（协议之下这种事实不产生外部成本），与没写要人做的事相反，不拿它当默认。
//
// 每个原因能选的数量形照 party-commercial 领域那张表（`quantityFormsByReason`）：按件对每个原因都成立，另一形只配主要
// 范围就是那种东西的原因。这里只为摆选项抄一份，服务端照样逐条判，选错了的问题挂回这一格。

/** 载荷与读面同形（Go `ChargeConditionPayload` / `chargeConditionBody`）。 */
export interface ChargeConditionPayload {
  reason: string;
  charged: boolean;
  quantityForm?: string;
}

/** 每个原因在草稿里的一格：空串没声明，`NOT_CHARGED` 声明不计费，其余是计费并按这个数量形计数。 */
export type ChargeConditionChoices = Record<string, string>;

export const NOT_CHARGED = 'NOT_CHARGED';

export const transportChargeReasons = ['ACTUAL_FULFILLMENT', 'FAILED_ATTEMPT', 'BOOKING', 'CANCELLATION'] as const;

/** 报关的原因：一个报关批次全部放行时发生，与运输的四个分开摆。 */
export const customsChargeReason = 'CUSTOMS_CLEARANCE';

export const chargeReasons = [...transportChargeReasons, customsChargeReason] as const;

export const chargeReasonLabels: Record<string, string> = {
  ACTUAL_FULFILLMENT: '运完一段（实际履约）',
  FAILED_ATTEMPT: '上门揽收或派送没成功',
  BOOKING: '订舱',
  CANCELLATION: '订舱取消',
  CUSTOMS_CLEARANCE: '报关（海关全部放行）',
};

export const quantityFormLabels: Record<string, string> = {
  PER_SEGMENT: '按段收费',
  PER_PIECE: '按件收费',
  PER_ATTEMPT: '按趟收费',
  PER_BOOKING: '按订舱收费',
  PER_DECLARATION: '按报关批次收费（一票一次）',
};

const quantityFormsByReason: Record<string, readonly string[]> = {
  ACTUAL_FULFILLMENT: ['PER_SEGMENT', 'PER_PIECE'],
  FAILED_ATTEMPT: ['PER_ATTEMPT', 'PER_PIECE'],
  BOOKING: ['PER_BOOKING', 'PER_PIECE'],
  CANCELLATION: ['PER_BOOKING', 'PER_PIECE'],
  CUSTOMS_CLEARANCE: ['PER_DECLARATION', 'PER_PIECE'],
};

export function emptyChargeConditionChoices(): ChargeConditionChoices {
  return Object.fromEntries(chargeReasons.map((reason) => [reason, '']));
}

/** 一个原因的下拉选项：没声明、几种计费数量形、不计费。 */
export function chargeConditionOptions(reason: string): { value: string; label: string }[] {
  return [
    { value: '', label: '协议没写' },
    ...(quantityFormsByReason[reason] ?? []).map((form) => ({ value: form, label: quantityFormLabels[form] ?? form })),
    { value: NOT_CHARGED, label: '写明不收费' },
  ];
}

/** 草稿 → 载荷：只送声明了的原因，按固定顺序；一个都没声明时缺席（缺键即这一版没声明，空数组服务端拒）。 */
export function chargeConditionsPayloadOf(choices: ChargeConditionChoices): ChargeConditionPayload[] | undefined {
  const declared = chargeReasons
    .filter((reason) => (choices[reason] ?? '') !== '')
    .map((reason): ChargeConditionPayload => {
      const choice = choices[reason];
      return choice === NOT_CHARGED ? { reason, charged: false } : { reason, charged: true, quantityForm: choice };
    });
  return declared.length === 0 ? undefined : declared;
}

/** 读面 → 草稿：发新版时照上一版抄。集外的原因不进草稿，集外的数量形原样放进那一格让服务端答。 */
export function chargeConditionChoicesOf(conditions: readonly ChargeConditionPayload[] | undefined): ChargeConditionChoices {
  const choices = emptyChargeConditionChoices();
  for (const condition of conditions ?? []) {
    if (!(condition.reason in choices)) continue;
    choices[condition.reason] = condition.charged ? (condition.quantityForm ?? '') : NOT_CHARGED;
  }
  return choices;
}

/** 服务端逐条点名的路径是载荷里的下标；一个都没声明时不认领。 */
export function chargeConditionPaths(choices: ChargeConditionChoices): string[] {
  const declared = chargeConditionsPayloadOf(choices) ?? [];
  if (declared.length === 0) return [];
  return ['supplierAgreement.chargeConditions', ...declared.map((_, index) => `supplierAgreement.chargeConditions[${index}]`)];
}

/**
 * 协议既没写运完一段怎么收费、也没写报关怎么收费：照它一笔成本都自动算不出来。只写了报关的是报关行的协议，不提醒运输；
 * 「写明不收费」是写了，不算没写。
 */
export function missesEveryCost(conditions: readonly ChargeConditionPayload[] | undefined): boolean {
  return !(conditions ?? []).some((condition) => condition.reason === 'ACTUAL_FULFILLMENT' || condition.reason === customsChargeReason);
}

/**
 * 运输和报关写在同一份协议里、又按几张价格表付钱：报关那一笔选不到该用哪一张，成本停在「按哪张价格表算定不下来」。
 * 一张价格表时两样都照它算，不拦。
 */
export function customsSharesSeveralPlans(choices: ChargeConditionChoices, planCount: number): boolean {
  const customs = choices[customsChargeReason] ?? '';
  return planCount > 1 && customs !== '' && customs !== NOT_CHARGED;
}

/** 一行话说出协议写了什么；没写时照实说会怎样。 */
export function chargeConditionsText(conditions: readonly ChargeConditionPayload[] | undefined): string {
  if (!conditions || conditions.length === 0) return '没写：不会自动计成本';
  return conditions
    .map((condition) => {
      const reason = chargeReasonLabels[condition.reason] ?? condition.reason;
      if (!condition.charged) return `${reason}：不收费`;
      return `${reason}：${quantityFormLabels[condition.quantityForm ?? ''] ?? condition.quantityForm ?? ''}`;
    })
    .join('；');
}
