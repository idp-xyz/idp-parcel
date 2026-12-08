// 路线规划详情上逐段的成本出处（ADR-0148 决定四）：选路比价时这一段按哪张卡、比较金额多少。它是试算出处，不是这票货的费用——
// 运营拿它看这条路线为什么最便宜、各段花多少，账在计费记录里。
//
// 金额是读口给的全精度十进制串（取整只在比价合成那一步），这里不经浮点：显示时补到两位、多出的位照留；合计在缩放后的整数上精确相加。

import type { PlannedLegRecord } from './api';

/** 包裹事实依据（ParcelFactsBasis 原词）：这段价是按什么重量与外廓估的。 */
export const legCostFactsBasisLabels: Record<string, string> = {
  DECLARATION: '按客户申报的重量与尺寸估',
  DECLARATION_FALLBACK: '还没称重，按客户申报的重量与尺寸估',
  PHYSICAL: '按实测的重量与尺寸算',
};

interface ScaledAmount {
  units: bigint;
  scale: number;
}

function parseAmount(raw: string): ScaledAmount | null {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if (!match) return null;
  const fraction = match[3] ?? '';
  const units = BigInt(`${match[2]}${fraction}`);
  return { units: match[1] === '-' ? -units : units, scale: fraction.length };
}

function formatScaled({ units, scale }: ScaledAmount): string {
  const negative = units < 0n;
  const digits = (negative ? -units : units).toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = scale > 0 ? digits.slice(digits.length - scale) : '';
  return `${negative ? '-' : ''}${whole}.${fraction.padEnd(2, '0')}`;
}

function displayAmount(raw: string): string {
  const parsed = parseAmount(raw);
  return parsed ? formatScaled(parsed) : raw;
}

/** 一段的成本一句话；这一段没有成本出处（交付段没挂依据、旧计划）答 null。 */
export function legCostText(leg: PlannedLegRecord): string | null {
  if (!leg.costPlan || !leg.costAmount || !leg.costCurrency) return null;
  const plan = leg.costPolicy ? `${leg.costPlan}（内部政策 ${leg.costPolicy}）` : leg.costPlan;
  return `${plan} · ${displayAmount(leg.costAmount)} ${leg.costCurrency}`;
}

/**
 * 有成本出处的各段全精度相加。只在同一币种下合：币种不齐的路线选路时本就停下不比，这里也不编一个合计；一段成本都没有答 null。
 * 合计不取整，与比价合成按比较币种最小单位取整一次之后的那个数可能差在分以下。
 */
export function routeCostTotalText(legs: readonly PlannedLegRecord[] | undefined): string | null {
  const amounts: ScaledAmount[] = [];
  let currency: string | null = null;
  for (const leg of legs ?? []) {
    if (!leg.costAmount || !leg.costCurrency) continue;
    if (currency !== null && leg.costCurrency !== currency) return null;
    currency = leg.costCurrency;
    const parsed = parseAmount(leg.costAmount);
    if (!parsed) return null;
    amounts.push(parsed);
  }
  if (currency === null || amounts.length === 0) return null;
  const scale = Math.max(...amounts.map((amount) => amount.scale));
  const units = amounts.reduce((sum, amount) => sum + amount.units * 10n ** BigInt(scale - amount.scale), 0n);
  return `${formatScaled({ units, scale })} ${currency}`;
}
