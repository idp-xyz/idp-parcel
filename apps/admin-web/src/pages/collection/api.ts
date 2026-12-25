import { exchangeMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CataloguePage } from '../catalogue-query';

export type { ApiResult } from '../catalogue-api';

// 代收分户账的读口（GET /collection-subledgers）。形状以 internal/collectionremittance/adapters/http 的 query_cod_subledgers.go
// 为准；收哪些检索、排序与筛选键见 ports.CodSubledgerPages。

/** 各处余额，币种最小单位的十进制串。全由记账派生，账上没有能改的余额。 */
export interface SubledgerPositionBalances {
  /** 渠道已代收，还没回到运营企业。 */
  inTransitAtChannel: string;
  /** 资金已回，还没落到具体客户应付。 */
  awaitingAllocation: string;
  /** 只能由已接受的真实到账经清分形成。 */
  payableToCustomer: string;
  /** 已依回汇批次记出。 */
  remitted: string;
  /** 实收少于指令、差额经差异事项确认后落在这里。 */
  shortfall: string;
  /** 实收多于指令的差额。 */
  surplus: string;
  /** settlement-accounting 认可的协议抵扣：不是渠道还欠的，也不付给客户。 */
  offsetApplied: string;
}

/** 一个回汇批次；state 只有 COLLECTED 与 HANDED_FOR_PAYMENT，只朝后一个走。 */
export interface RemittanceBatchRecord {
  batch: string;
  state: string;
  collectedThrough: string;
  formedAt: string;
}

/** 一本代收分户账：货主客户、责任法人、币种、代收渠道四样齐了才是一本。 */
export interface CodSubledgerRecord {
  customer: string;
  legalEntity: string;
  currency: string;
  channel: string;
  /** party-commercial 代收商业责任依据的标识引用。 */
  custodyBasis: string;
  openedAt: string;
  /** 记过几笔账：各处都是零时，只有它分得开「从没记过」与「记过、相抵成零」。 */
  postingCount: number;
  balances: SubledgerPositionBalances;
  remittanceBatches: RemittanceBatchRecord[];
}

export interface CodSubledgerListResponseBody {
  outcome: 'COD_SUBLEDGERS_LISTED';
  subledgers: CodSubledgerRecord[];
  page: CataloguePage;
}

export function listCodSubledgers(conditions: CatalogueConditions = {}, after: string | null = null): Promise<ApiResult<CodSubledgerListResponseBody>> {
  return exchangeMasterData<CodSubledgerListResponseBody>(catalogueRequestPath('/collection-subledgers', conditions, after));
}
