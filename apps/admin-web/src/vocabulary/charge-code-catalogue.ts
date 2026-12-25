// 计价费用代码目录（parcel-pricing，GET /pricing-charge-codes）的界面那一半。代码只在「账务 → 费用代码」一页定义，由财务统一维护；
// 价卡编辑器、导入检查、试算、仓储计费方案与结算的费用项目映射都从这里取候选、取名称，别处只选不填。
//
// 名称以租户在目录上起的为准；随产品发布的参考译法（status.ts 的 'charge-code' 一册）只在租户还没起名时兜底，也给「费用代码」
// 页登记新代码时预填名称。目录没读回（没有授予、依赖故障）时各页照旧按参考译法显示，不拿空目录当「没有这个码」。
//
// 本文件是纯函数，不引组件库、不取数，node:test 钉着；取数与订阅在 pages/pricing/use-charge-code-catalogue.ts。

export interface ChargeCodeRecord {
  chargeCode: string;
  /** 缺席：迁移收进来、还没起名的代码。 */
  name?: string;
  /** 内置码没登过时缺席。 */
  revision?: number;
  registeredAt?: string;
  /** 产品内置的最低、最高收费：不必登，价卡设了总价下限、上限时由系统补那一行。 */
  builtIn?: boolean;
  /** 此刻用到这个码的在用价卡数（按方案算）。 */
  priceCardsInUse?: number;
  /** 其中向客户收费的几张；后台还没升级时缺席。 */
  sellPriceCardsInUse?: number;
  /** 此刻用到这个码的在用仓储计费方案数（每个范围生效的那一版）。 */
  warehousePlansInUse?: number;
}

export interface ChargeCodeListResponseBody {
  outcome: string;
  items: ChargeCodeRecord[];
}

export interface ChargeCodeCatalogue {
  /** 读回过一次。没读回时页面不拦人，只是没有候选。 */
  loaded: boolean;
  entries: readonly ChargeCodeRecord[];
}

export const emptyChargeCodeCatalogue: ChargeCodeCatalogue = { loaded: false, entries: [] };

let current: ChargeCodeCatalogue = emptyChargeCodeCatalogue;

export function currentChargeCodeCatalogue(): ChargeCodeCatalogue {
  return current;
}

export function setCurrentChargeCodeCatalogue(next: ChargeCodeCatalogue): void {
  current = next;
}

export function chargeCodeCatalogueFromBody(body: ChargeCodeListResponseBody): ChargeCodeCatalogue {
  return { loaded: true, entries: body.items };
}

export function catalogueEntry(code: string, catalogue: ChargeCodeCatalogue = current): ChargeCodeRecord | undefined {
  return catalogue.entries.find((entry) => entry.chargeCode === code);
}

/** 价卡上可选的码：目录里登过的，不含内置的最低、最高收费——那两行由总价上下限补，不是一条规则。 */
export function cardChargeCodes(catalogue: ChargeCodeCatalogue = current): string[] {
  return catalogue.entries.filter((entry) => !entry.builtIn).map((entry) => entry.chargeCode);
}

/** 映射上可选的码：目录里的全部，含内置两码——补出来的最低收费那一行也要映到一个费用项目。 */
/**
 * 卡上一格费用代码的下拉选项：目录里可选的码，再加上这一格眼下的值——旧卡或示例带来的码不在目录里时照样留着，标明不在目录，
 * 免得人到点了下一步才知道要先去登记；目录没读回时不标，不冤枉谁。
 */
export function cardChargeCodeOptions(
  catalogue: ChargeCodeCatalogue,
  current: string,
  taken: readonly string[],
  labelOf: (code: string) => string,
): { value: string; label: string }[] {
  const options = cardChargeCodes(catalogue)
    .filter((code) => code === current || !taken.includes(code))
    .map((code) => ({ value: code, label: labelOf(code) }));
  const code = current.trim();
  if (code === '' || options.some((option) => option.value === code)) return options;
  return [{ value: code, label: catalogue.loaded ? `${labelOf(code)}（不在「费用代码」目录里）` : labelOf(code) }, ...options];
}

export function mappableChargeCodes(catalogue: ChargeCodeCatalogue = current): string[] {
  return catalogue.entries.map((entry) => entry.chargeCode);
}
