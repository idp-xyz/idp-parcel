import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { BusinessPartyRecord } from './api';
import { facetCountsOf, facetTotal, formatCount, partyLiveRelationshipsOf, partyTileKindOf, partyTileKindOfRow } from './business-parties-workbench';

/** 一行上与类型有关的两格：读口答的类别，与两侧的关系段数（在用的、其中待确认的）。 */
function row(
  categories: string[],
  held: [number, number] = [0, 0],
  faced: [number, number] = [0, 0],
): Pick<BusinessPartyRecord, 'categories' | 'relationshipCounts'> {
  return {
    categories,
    relationshipCounts: { asHolder: { live: held[0], candidate: held[1] }, asCounterparty: { live: faced[0], candidate: faced[1] } },
  };
}

// Covers: 从答复的分面里取一维——答了的交各值的数（零也在）；这一维没答、整格分面没有、答复还没到，都交 null，不交空表。
test('facetCountsOf 取一维，没答交 null', () => {
  const facets = { status: [{ value: 'EFFECTIVE', count: 22 }, { value: 'DEACTIVATED', count: 0 }] };
  deepEqual([...(facetCountsOf(facets, 'status') ?? [])], [['EFFECTIVE', 22], ['DEACTIVATED', 0]]);
  equal(facetCountsOf(facets, 'categories'), null);
  equal(facetCountsOf(undefined, 'status'), null);
  equal(facetCountsOf(null, 'status'), null);
});

// Covers: 单值维各值之和；这一维没答交 null，不拿 0 占位。数按千位分节写。
test('facetTotal 与 formatCount', () => {
  equal(facetTotal(new Map([['REGISTERED', 1], ['EFFECTIVE', 22]])), 23);
  equal(facetTotal(new Map()), 0);
  equal(facetTotal(null), null);
  equal(formatCount(1286), '1,286');
});

// Covers: 一家单位名下在用的段数两侧都算——右栏的「还没有合作关系」与停用对话框说的是「名下还有没有」，不分它站哪一侧。
test('partyLiveRelationshipsOf 两侧都算', () => {
  deepEqual(partyLiveRelationshipsOf(row(['NO_ROLE'], [0, 0], [3, 1])), { live: 3, candidates: 1 });
  deepEqual(partyLiveRelationshipsOf(row(['CUSTOMER'], [2, 1], [1, 0])), { live: 3, candidates: 1 });
  deepEqual(partyLiveRelationshipsOf(row(['NO_ROLE'])), { live: 0, candidates: 0 });
});

// Covers: 图标块——我方公司优先；否则取持有的角色里词表序最前的；没有角色或码不在词表里的是 NONE。
test('partyTileKindOf 取图标块的种类', () => {
  equal(partyTileKindOf(true, ['CUSTOMER']), 'OURS');
  equal(partyTileKindOf(false, ['SUPPLIER', 'CUSTOMER']), 'CUSTOMER');
  equal(partyTileKindOf(false, ['CARRIER_AGENT']), 'CARRIER_AGENT');
  equal(partyTileKindOf(false, []), 'NONE');
  equal(partyTileKindOf(false, ['FUTURE_ROLE']), 'NONE');
});

// Covers: 一行的图标块照读口答的类别——我方公司优先，其次角色里词表序最前的，一类都不属于是 NONE。
test('partyTileKindOfRow 照行上的类别', () => {
  equal(partyTileKindOfRow(row(['OUR_COMPANY', 'CUSTOMER'])), 'OURS');
  equal(partyTileKindOfRow(row(['SUPPLIER', 'CUSTOMER'])), 'CUSTOMER');
  equal(partyTileKindOfRow(row(['NO_ROLE'])), 'NONE');
});
