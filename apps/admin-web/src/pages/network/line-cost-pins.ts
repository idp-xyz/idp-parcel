// 线路逐段的成本依据指名到价卡的某一版（`方案/版本`），找路比成本时照那一版取价，价卡收了尾也照取：没有「随价卡调价」的写法。
// 所以收尾一版价卡时，引着它的线路不会出错，只会一直按旧价比下去。本文件给价卡收尾预览挑出这几条线路。
import type { ApiResult } from '../catalogue-api';
import { listNetworkCatalog, networkCatalogConditions, type NetworkVersionRecord } from './api';

/** 一条还会用到的线路版本，它有几段照这一版价卡取成本。 */
export interface LineCostPin {
  line: string;
  version: number;
  /** 段号，从 0 起，同读口。 */
  segments: number[];
}

/** 已经到期的线路版本不再参加找路，不列；还没到起点的会用到，照列。 */
export function linesCostedBy(planId: string, planVersion: string, rows: readonly NetworkVersionRecord[], now: Date): LineCostPin[] {
  const reference = `${planId}/${planVersion}`;
  return rows.flatMap((row) => {
    if (row.effectiveTo !== undefined && row.effectiveTo !== '' && Date.parse(row.effectiveTo) <= now.getTime()) return [];
    const segments = (row.costBases ?? []).filter((basis) => basis.reference === reference).map((basis) => basis.segmentIndex);
    return segments.length === 0 ? [] : [{ line: row.code ?? '', version: row.version, segments }];
  });
}

export interface LineCostPins {
  lines: LineCostPin[];
  /** 线路不止一页，后面的没查；页面据它说「可能不止这些」。 */
  truncated: boolean;
}

/** 读口的检索词不覆盖成本依据，按方案检索会漏，所以取线路一页在本地逐条比。 */
export async function loadLinesCostedBy(planId: string, planVersion: string): Promise<ApiResult<LineCostPins>> {
  const listed = await listNetworkCatalog(networkCatalogConditions('line', { pageSize: 200 }));
  if (listed.kind !== 'outcome') return listed;
  return {
    kind: 'outcome',
    status: listed.status,
    body: { lines: linesCostedBy(planId, planVersion, listed.body.versions, new Date()), truncated: listed.body.page.next !== null },
  };
}
