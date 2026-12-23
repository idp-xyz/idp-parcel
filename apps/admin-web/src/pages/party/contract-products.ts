// 签合同时能勾哪些产品：接单时产品与合同要在同一个业务范围里才对得上，所以只摆这个范围里在用的，加上合同已经写了的。
import type { ServiceProductRecord } from './api';
import { versionStanding } from './version-period';

/** 两份合同各写明了可用产品、又没有一个相同的：各管各的，接单时选得出是哪一份。有一份不限就分不开。 */
export const productsApart = (one: readonly string[] | undefined, other: readonly string[] | undefined): boolean =>
  !!one?.length && !!other?.length && !one.some((id) => other.includes(id));

export interface ContractProductChoice {
  id: string;
  /** 这个业务范围里此刻有没有在用的版本。没有的只因为合同已经写了它才摆出来，好让人看见、去掉。 */
  inUse: boolean;
}

export function contractProductChoices(records: readonly ServiceProductRecord[], scope: string, chosen: readonly string[]): ContractProductChoice[] {
  const inUse = new Set(records.filter((r) => scope !== '' && r.scope === scope && versionStanding(r) === 'EFFECTIVE').map((r) => r.objectId));
  return [...new Set([...inUse, ...chosen])].sort((a, b) => a.localeCompare(b)).map((id) => ({ id, inUse: inUse.has(id) }));
}
