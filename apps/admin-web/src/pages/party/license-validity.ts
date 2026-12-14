// 监管登记号有效期的判读：还剩几天、算不算快到期。只提醒，不拦任何登记——证照过期之后公司还在、号也还是那个号，
// 该不该停用由人定；产品能做的是让人在过期之前看见。

/** 离到期不足这么多天就提醒：证照续办通常要走一两个月的流程。 */
export const validitySoonDays = 60;

export type ValidityState =
  /** 没标有效期：长期有效。 */
  | { kind: 'open' }
  /** 标了但读不成日历日：不猜。 */
  | { kind: 'unreadable' }
  | { kind: 'valid'; days: number }
  | { kind: 'soon'; days: number }
  | { kind: 'expired'; days: number };

/** 一个时刻在本机时区里的日历日（YYYY-MM-DD）：有效期按日算，「今天」取操作者眼前的这一天。 */
export function localDateOf(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function dayNumber(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const at = Date.UTC(year, month - 1, day);
  const back = new Date(at);
  if (back.getUTCFullYear() !== year || back.getUTCMonth() !== month - 1 || back.getUTCDate() !== day) return null;
  return Math.round(at / 86_400_000);
}

/** 有效期的最后一天相对今天的状态。到期日当天仍有效（还剩 0 天），次日起算过期。 */
export function validityStateOf(validUntil: string | undefined, today: string): ValidityState {
  if (validUntil === undefined || validUntil.trim() === '') return { kind: 'open' };
  const [until, now] = [dayNumber(validUntil), dayNumber(today)];
  if (until === null || now === null) return { kind: 'unreadable' };
  const days = until - now;
  if (days < 0) return { kind: 'expired', days: -days };
  return days <= validitySoonDays ? { kind: 'soon', days } : { kind: 'valid', days };
}

/** 读出里跟在有效期后面的那一句；没什么可说（长期有效、离到期还远）是 null。 */
export function validityNote(state: ValidityState): string | null {
  if (state.kind === 'expired') return `已过期 ${state.days} 天`;
  if (state.kind === 'soon') return state.days === 0 ? '今天到期' : `还有 ${state.days} 天到期`;
  return null;
}

/**
 * 一版资料里要提醒的证照，过期的在前、其次按到期先后。label 由调用方给（类型的目录译名加号码），这里只管挑与排。
 */
export function validityReminders<Row extends { validUntil?: string }>(
  rows: readonly Row[],
  today: string,
): { row: Row; state: Extract<ValidityState, { kind: 'soon' | 'expired' }> }[] {
  const due = rows.flatMap((row) => {
    const state = validityStateOf(row.validUntil, today);
    return state.kind === 'soon' || state.kind === 'expired' ? [{ row, state }] : [];
  });
  const rank = (state: { kind: 'soon' | 'expired'; days: number }) => (state.kind === 'expired' ? -state.days - 1 : state.days);
  return due.sort((left, right) => rank(left.state) - rank(right.state));
}
