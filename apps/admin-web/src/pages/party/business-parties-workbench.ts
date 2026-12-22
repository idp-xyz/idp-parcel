// 往来单位的几个小判读：在用的合作有几段、行首图标块取哪一种、数怎么写；以及从读口答复的分面里取数（索赔、报价那几页也用）。
// 全部是纯函数，node:test 钉着。

import type { CatalogueFacets } from '../catalogue-query';
import type { BusinessPartyRecord } from './api';
import { partyIsOurCompany, partyRolesOf } from './business-party-list';
import { partyRoleLabels, type PartyRoleCode } from './presentation';

/** 分面里一维各值的行数。 */
type FacetCounts = ReadonlyMap<string, number>;

/** 从答复的分面里取一维。这一维没有答（答复还没到、读口没给这一格）交 null——不拿一张空表冒充「各值都是零」。 */
export function facetCountsOf(facets: CatalogueFacets | null | undefined, dimension: string): FacetCounts | null {
  const entries = facets?.[dimension];
  return entries ? new Map(entries.map((entry) => [entry.value, entry.count])) : null;
}

/** 单值维各值之和：一行只落在一个值上，和就是「这一维不筛时」当前别的条件下的行数，状态的「全部」那一项用它。多值维不能这么加。 */
export function facetTotal(counts: FacetCounts | null): number | null {
  if (counts === null) return null;
  let total = 0;
  for (const count of counts.values()) total += count;
  return total;
}

/**
 * 一家单位名下在用的合作关系共几段、其中待确认几段，两侧都算：右栏那句「还没有合作关系」、停用对话框的说明与我方公司右栏
 * 用它。数是读口在行上答的。
 */
export function partyLiveRelationshipsOf(row: Pick<BusinessPartyRecord, 'relationshipCounts'>): { live: number; candidates: number } {
  const { asHolder, asCounterparty } = row.relationshipCounts;
  return { live: asHolder.live + asCounterparty.live, candidates: asHolder.candidate + asCounterparty.candidate };
}

/** 行首图标块有哪几种：每个角色一种，我方公司一种，都不是的一种。 */
export type PartyTileKind = PartyRoleCode | 'OURS' | 'NONE';

/** 这一行的图标块取哪一种：我方公司优先；否则取它持有的角色里词表序最前的一个；一个都没有、或码不在词表里的是 NONE。 */
export function partyTileKindOf(ours: boolean, roles: readonly string[]): PartyTileKind {
  if (ours) return 'OURS';
  const known = (Object.keys(partyRoleLabels) as PartyRoleCode[]).find((role) => roles.includes(role));
  return known ?? 'NONE';
}

/** 一行的图标块，照读口在这一行上答的类别取。 */
export function partyTileKindOfRow(row: Pick<BusinessPartyRecord, 'categories'>): PartyTileKind {
  return partyTileKindOf(partyIsOurCompany(row), partyRolesOf(row));
}

/** 千位分节的数：往来单位册上万家是常事。 */
export function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}
