// 往来关系里哪几家是供应商。零依赖、不引 React：node:test 直接跑。

/** 持有供应商角色的那几家。关系过期、终止的也算：合作停了，最后几张账单照样要登。 */
export function supplierIdsOf(relationships: readonly { holderId: string; role: string }[]): ReadonlySet<string> {
  return new Set(relationships.filter((relationship) => relationship.role === 'SUPPLIER').map((relationship) => relationship.holderId));
}
