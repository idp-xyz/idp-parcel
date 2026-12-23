// 价卡要引一条授权规则证明「这个方向的价我们定得了」。服务端只认已发布、此刻在效力内、并且指名了同方向价格政策的那一版；候选照
// 同一套挑，人不用自己去对编号和版本。

import type { AuthorizationRuleRecord, PricePolicyRecord } from '../party/api';
import { versionInUse } from '../party/version-in-use';

export interface PriceAuthorization {
  id: string;
  version: string;
  /** 它指名的价格政策。 */
  policy: string;
}
const started = (at: string, now: Date) => Date.parse(at) <= now.getTime();

export function priceAuthorizations(rules: readonly AuthorizationRuleRecord[], policies: readonly PricePolicyRecord[], direction: string, now: Date): PriceAuthorization[] {
  // 旧服务端的价格政策行上不带状态，只按有效期看。
  const inForce = (row: { status?: string; effectiveStartsAt: string; effectiveEndsAt?: string; selectionEndsAt?: string; retiredAt?: string }) => versionInUse({ ...row, status: row.status ?? 'EFFECTIVE' }, now) && started(row.effectiveStartsAt, now);
  const directions = new Map<string, Set<string>>();
  for (const p of policies) if (inForce(p)) directions.set(p.objectId, (directions.get(p.objectId) ?? new Set()).add(p.direction));
  return rules.flatMap((r) => {
    const named = r.pricePolicy ? directions.get(r.pricePolicy) : undefined;
    // 指名的政策有几版方向不一的，服务端说不清授的是哪边，不认。
    return named?.size === 1 && named.has(direction) && inForce(r) ? [{ id: r.objectId, version: r.version, policy: r.pricePolicy! }] : [];
  });
}
export const authorizationKey = (a: { id: string; version: string }) => `${a.id}@${a.version}`;
