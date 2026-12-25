// 记账凭证与账套设置的 fetch 出口。形状以 internal/settlementaccounting/adapters/http 的 voucher.go 与 adapters/ledgerbookjson 为准，
// 此处只做镜像。金额一律是最小币单位的整数串。凭证怎么编只在服务端有一份，页面改了起始凭证号就再问一次。

import type { RegistrationResponseBody } from '../../components/registration';
import type { VoucherLayout } from '../../vocabulary/voucher-layouts';
import { exchangeMasterData, exchangeMasterDataFile, postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueRequestPath, type CatalogueConditions, type CatalogueFacets, type CataloguePage } from '../catalogue-query';
import { registerSettlementParameter } from './api';

export type VoucherKind = 'RECEIVABLE' | 'COMPENSATION' | 'PAYABLE' | 'RECOVERY' | 'FUNDS';

export type PostingRole =
  | 'RECEIVABLE'
  | 'PAYABLE'
  | 'ADVANCE_RECEIPT'
  | 'ADVANCE_PAYMENT'
  | 'BANK'
  | 'COMPENSATION_EXPENSE'
  | 'COMPENSATION_PAYABLE'
  | 'RECOVERY_RECEIVABLE'
  | 'RECOVERY_INCOME';

export interface PostingAccount {
  role: PostingRole;
  /** 缺席即所有币种。 */
  currency?: string;
  /** 只有银行存款有：哪一个资金来源（哪个银行户）。 */
  fundsSource?: string;
  account: string;
}

/** 账套设置除法人之外的全部格；读到的改几格再交回去，是同一个形状。 */
export interface LedgerBookDocument {
  bookCurrency: string;
  timezone: string;
  kinds: { kind: VoucherKind; from: string }[];
  voucherWord: string;
  externalSystem?: string;
  postings: PostingAccount[];
  feeItemCosts: { feeItem: string; account: string }[];
  rates: { currency: string; series: string }[];
  /** 几套导出版式，头一套是默认的；下载时按名称点。 */
  layouts: VoucherLayout[];
}

export interface LedgerBookRecord extends LedgerBookDocument {
  legalEntity: string;
  revision: number;
  registeredAt: string;
}

export function listLedgerBooks(): Promise<ApiResult<{ outcome: string; books: LedgerBookRecord[] }>> {
  return exchangeMasterData('/settlement-ledger-books');
}

export function registerLedgerBook(legalEntity: string, document: LedgerBookDocument): Promise<ApiResult<RegistrationResponseBody>> {
  return registerSettlementParameter('ledger-book', { legalEntity, ...document });
}

export interface VoucherEntryRecord {
  debit: boolean;
  account: string;
  accountName: string;
  party?: string;
  originalMinor: string;
  bookMinor: string;
}

export interface VoucherRecord {
  number: number;
  kind: VoucherKind;
  date: string;
  summary: string;
  party: string;
  partyName: string;
  partyCode: string;
  partySide: string;
  document?: string;
  currency: string;
  rate: string;
  series?: string;
  seriesVersion?: string;
  sources: number;
  bookMinor: string;
  entries: VoucherEntryRecord[];
}

export interface VoucherGapRecord {
  cause: string;
  subject?: string;
  subjectName?: string;
  sources: number;
  samples: string[];
}

export interface VoucherPreviewResponseBody {
  outcome: string;
  bookRevision?: number;
  bookCurrency?: string;
  firstNumber?: number;
  /** 这一期算到哪一天：没到月底时是账套时区的今天。 */
  closing?: string;
  digest?: string;
  sources: number;
  /** 被缺口挡住的来源条数。 */
  blocked: number;
  /** 期末之后才发生、留到下一期的条数。 */
  deferred: number;
  /** 业务日在这个月以前、这次出就记进这个月的条数，与其中最早的一天。后台还是旧的那一版时缺席。 */
  earlier?: number;
  earlierSince?: string;
  vouchers: VoucherRecord[];
  gaps: VoucherGapRecord[];
}

export function previewVouchers(legalEntity: string, period: string, firstNumber?: number): Promise<ApiResult<VoucherPreviewResponseBody>> {
  const query = new URLSearchParams({ legalEntity, period });
  if (firstNumber !== undefined) query.set('firstNumber', String(firstNumber));
  return exchangeMasterData(`/settlement-voucher-preview?${query.toString()}`);
}

export type VoucherBatchState = 'GENERATED' | 'POSTED' | 'VOIDED';

export interface VoucherBatchRecord {
  batch: string;
  legalEntity: string;
  period: string;
  sequence: number;
  bookRevision: number;
  bookCurrency: string;
  firstNumber: number;
  lastNumber: number;
  vouchers: number;
  sources: number;
  bookMinor: string;
  state: VoucherBatchState;
  events: { event: string; at: string; operator: string; reason?: string }[];
}

/** 一家公司没作废的批次里最晚的那一期，与几批等着登入账；一批都没出过的不在其中。 */
export interface VoucherStandingRecord {
  legalEntity: string;
  lastPeriod: string;
  waiting: number;
}
export interface VoucherBatchListResponseBody {
  outcome: string;
  batches: VoucherBatchRecord[];
  standings: VoucherStandingRecord[];
  page: CataloguePage;
  facets?: CatalogueFacets;
}

/** 凭证批次册的一页：legalEntity、period、state 可筛，state 带分面，检索词覆盖批号。 */
export function listVoucherBatches(conditions: CatalogueConditions = {}, after: string | null = null): Promise<ApiResult<VoucherBatchListResponseBody>> {
  return exchangeMasterData(catalogueRequestPath('/settlement-voucher-batches', conditions, after));
}

export function listVouchers(batch: string): Promise<ApiResult<{ outcome: string; batch: VoucherBatchRecord; vouchers: VoucherRecord[] }>> {
  return exchangeMasterData(`/settlement-vouchers?${new URLSearchParams({ batch }).toString()}`);
}

export interface VouchedSourceRecord {
  key: string;
  kind: string;
  /** 对账单、账单一类的单据号；费用自身没有单据。 */
  document?: string;
  date: string;
  currency: string;
  amountMinor: string;
}

export function listVoucherSources(
  batch: string,
  voucher: number,
): Promise<ApiResult<{ outcome: string; sources: VouchedSourceRecord[]; truncated: boolean }>> {
  return exchangeMasterData(`/settlement-voucher-sources?${new URLSearchParams({ batch, voucher: String(voucher) }).toString()}`);
}

/** layout 是账套里一套版式的名称，空着用默认的那一套。 */
export function downloadVoucherFile(batch: string, layout: string) {
  return exchangeMasterDataFile(`/settlement-voucher-file?${new URLSearchParams(layout ? { batch, layout } : { batch }).toString()}`);
}

export interface VoucherGenerationPayload {
  legalEntity: string;
  period: string;
  firstNumber: number;
  digest: string;
  /** 只出预览里的哪几张，写预览上的号；不带就是全部。 */
  vouchers?: number[];
}

export interface VoucherGenerationResponseBody {
  outcome: string;
  /** 没生成、因为这一期此刻编不出预览时，是预览的哪一种结论。 */
  refusal?: string;
  batch?: VoucherBatchRecord;
}

export function generateVouchers(payload: VoucherGenerationPayload): Promise<ApiResult<VoucherGenerationResponseBody>> {
  return postMasterData('/settlement-voucher-generations', payload);
}

export type VoucherBatchMove = 'void' | 'post' | 'withdraw';

const movePaths: Record<VoucherBatchMove, string> = {
  void: '/settlement-voucher-voidings',
  post: '/settlement-voucher-postings',
  withdraw: '/settlement-voucher-posting-withdrawals',
};

export function moveVoucherBatch(move: VoucherBatchMove, batch: string, reason: string): Promise<ApiResult<{ outcome: string }>> {
  return postMasterData(movePaths[move], { batch, reason });
}
