// 版本壳各册（服务产品、客户合同、供应商协议、授权规则、接受前财务控制、客户服务规则）的一版此刻在不在用。页面与上线向导共用
// 这一句，各写一份会有一天一处说齐了、另一处说缺。零依赖：向导由工作台引着，不能经这里把各域的 api 带进入口块。

/** 判「在用」要的几格。 */
export interface VersionInUseFacts {
  status: string;
  effectiveEndsAt?: string;
  /** 截止过的版本，读面交回更正后的终点。状态不随截止变，过了这一刻就不再参选。 */
  selectionEndsAt?: string;
  retiredAt?: string;
}

const inUseStatuses: ReadonlySet<string> = new Set(['PUBLISHED', 'EFFECTIVE']);

/**
 * 版本壳的一版此刻算不算在用：状态是已发布或生效，没退役，截止点与适用期终点都还没过。收尾不改状态——截止只记一条区间更正、
 * 退役只记一个时刻——所以只看状态会把已经让位的旧版也数进去。还没到起点的也算，要不要另看起点由调用方定。
 */
export function versionInUse(row: VersionInUseFacts, now: Date): boolean {
  const passed = (value: string | undefined) => value !== undefined && !Number.isNaN(Date.parse(value)) && Date.parse(value) <= now.getTime();
  return inUseStatuses.has(row.status) && !passed(row.retiredAt) && !passed(row.selectionEndsAt) && !passed(row.effectiveEndsAt);
}
