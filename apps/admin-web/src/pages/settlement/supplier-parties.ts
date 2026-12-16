// 「供应商」那一格的候选怎么排：关系册上持有供应商角色的在前，其余往来单位在后一组。不把后一组去掉——先来账单、后补关系是常有的事，
// 去掉就登不了；也不混在一起——客户排在最前面，登记人容易选错对象。关系册读不到时交回一组不分的。零依赖、不引 React：node:test 直接跑。

export interface SupplierPartyGroup<Party> {
  label: string;
  parties: Party[];
}

/** suppliers 为 null 是关系册还没读回或读不到。 */
export function supplierPartyGroups<Party extends { partyId: string }>(
  parties: readonly Party[],
  suppliers: ReadonlySet<string> | null,
): SupplierPartyGroup<Party>[] {
  if (suppliers === null) return [{ label: '往来单位', parties: [...parties] }];
  return [
    { label: '供应商', parties: parties.filter((party) => suppliers.has(party.partyId)) },
    { label: '其他往来单位', parties: parties.filter((party) => !suppliers.has(party.partyId)) },
  ].filter((group) => group.parties.length > 0);
}

/** 持有供应商角色的那几家。关系过期、终止的也算：合作停了，最后几张账单照样要登。 */
export function supplierIdsOf(relationships: readonly { holderId: string; role: string }[]): ReadonlySet<string> {
  return new Set(relationships.filter((relationship) => relationship.role === 'SUPPLIER').map((relationship) => relationship.holderId));
}
