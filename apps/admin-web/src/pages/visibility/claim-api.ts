// 办理一项索赔的读写口：替客户登记、资格审核与裁定、补充延期、责任认定与复核、撤回，材料收讫，以及租户自己的索赔类型与材料目录。
// 列表那一册（GET /claims-recovery-records）在 case-api.ts。
//
// 形状以 internal/visibilityexception/adapters/http 的 claim_handling_decisions.go、query_claim_handling.go 与 claim_terms.go 为准，
// 此处只做镜像。办的人一律取登录身份，载荷里没有经办人那一格。

import { invalidateWhenAnswered } from '../../query/answers';
import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import type { ClaimItemRecord } from './case-api';

/** 指名一项索赔：批次只在租户内唯一，项只在批次内唯一。 */
export interface ClaimReference {
  batch: string;
  item: string;
}

/** 资格审核核的一件事核出什么。finding 是结果词，其余各格是给人看的来由；rulings 是此刻可以由人裁定成哪几种。 */
export interface ClaimCheckRecord {
  dimension: string;
  outcome: string;
  finding: string;
  ruleVersion?: string;
  startEvent?: string;
  startedAt?: string;
  deadline?: string;
  required?: string[];
  missing?: string[];
  others?: ClaimReference[];
  ruledBy?: string;
  rulings?: string[];
}

/** 此刻按「核资格」会得到什么，不落库先算一遍。 */
export interface ClaimProposalRecord {
  outcome: string;
  reason?: string;
  screen?: string;
  supplementBy?: string;
}

/** 此刻下责任结论，复核截止会是哪一刻；算不出时 deadline 缺席、reason 说为什么。 */
export interface ClaimReviewProposalRecord {
  deadline?: string;
  ruleVersion?: string;
  reason?: string;
}

export interface ClaimReceiptRecord {
  material: string;
  receivedAt: string;
  receivedBy: string;
  revokedBy?: string;
  revokedAt?: string;
}

/** 办理记录的一笔。 */
export interface ClaimHandlingRecord {
  action: string;
  note?: string;
  screen?: string;
  checks?: ClaimCheckRecord[];
  ruling?: string;
  against?: ClaimReference[];
  conclusion?: string;
  deadline?: string;
  ruleVersion?: string;
  recordedBy: string;
  recordedAt: string;
}

export interface ClaimHandlingResponseBody {
  outcome: string;
  claim?: ClaimItemRecord;
  deadlineHistory?: string[];
  checks?: ClaimCheckRecord[];
  proposal?: ClaimProposalRecord;
  review?: ClaimReviewProposalRecord;
  receipts?: ClaimReceiptRecord[];
  records?: ClaimHandlingRecord[];
  related?: ClaimItemRecord[];
}

export function describeClaim(claim: ClaimReference): Promise<ApiResult<ClaimHandlingResponseBody>> {
  return exchangeMasterData<ClaimHandlingResponseBody>(`/claim-handling?${new URLSearchParams({ batch: claim.batch, item: claim.item })}`);
}

// ---- 替客户登记 ----

export interface ClaimScopeOption {
  contract: string;
  ruleVersion: string;
  coveredKinds: string[];
}

/** 一件包裹登记索赔时能选的。applicantsRegistered 为假即这个客户的授权名单还没登记，与名单为空不是一回事。 */
export interface ClaimEntryOptionsResponseBody {
  outcome: string;
  customer?: string;
  contracts?: ClaimScopeOption[];
  applicantsRegistered: boolean;
  applicants?: string[];
}

export function listClaimEntryOptions(parcel: string): Promise<ApiResult<ClaimEntryOptionsResponseBody>> {
  return exchangeMasterData<ClaimEntryOptionsResponseBody>(`/claim-entry-options?${new URLSearchParams({ parcel })}`);
}

/** entryId 由页面为这一次登记生成：重发同一份答原项，不会多出一项。 */
export interface ClaimEntryDraft {
  entryId: string;
  parcel: string;
  contract: string;
  kind: string;
  applicant: string;
  submittedAt: string;
  original: string;
}

/** 各决定口共用的答复。screening 只在记下裁定时在场，是照这次裁定当场重核得到的。 */
export interface ClaimDecisionResponseBody {
  outcome: string;
  reason?: string;
  batch?: string;
  item?: string;
  documentNumber?: string;
  screen?: string;
  screening?: { outcome: string; reason?: string; screen?: string };
  handoffPending?: boolean;
}

export type ClaimDecisionAnswer = ApiResult<ClaimDecisionResponseBody>;

const decide = (path: string, payload: unknown): Promise<ClaimDecisionAnswer> => postMasterData<ClaimDecisionResponseBody>(path, payload);

export const recordClaimOnBehalf = (draft: ClaimEntryDraft) => decide('/claim-manual-entries', draft);

/** supplementBy 只在材料不齐、而适用规则算不出补充期限时带。 */
export const screenClaim = (claim: ClaimReference, supplementBy?: string) =>
  decide('/claim-eligibility-screens', supplementBy ? { ...claim, supplementBy } : claim);

export const ruleClaim = (claim: ClaimReference, ruling: string, reason: string) => decide('/claim-eligibility-rulings', { ...claim, ruling, reason });

export const extendClaimSupplement = (claim: ClaimReference, deadline: string, reason: string) =>
  decide('/claim-supplement-extensions', { ...claim, deadline, reason });

/** reviewBy 只在适用规则算不出结论复核期限时带。 */
export const concludeClaim = (claim: ClaimReference, conclusion: string, basis: string, reviewBy?: string) =>
  decide('/claim-liability-conclusions', { ...claim, conclusion, basis, ...(reviewBy ? { reviewBy } : {}) });

export const reviewClaim = (claim: ClaimReference, conclusion: string, basis: string) => decide('/claim-liability-reviews', { ...claim, conclusion, basis });

export const withdrawClaim = (claim: ClaimReference, original: string) => decide('/claim-withdrawals', { ...claim, original });

// ---- 材料收讫 ----

export interface ClaimReceiptResponseBody {
  outcome: string;
  refusalReason?: string;
}

export const receiveClaimMaterial = (claim: ClaimReference, material: string, receivedAt: string): Promise<ApiResult<ClaimReceiptResponseBody>> =>
  postMasterData<ClaimReceiptResponseBody>('/claim-material-receipt-registrations', { ...claim, material, receivedAt });

/** receivedAt 原样带回登记时的那一刻：撤销靠它指认是哪一笔，差一秒就指不到。 */
export const revokeClaimMaterial = (
  claim: ClaimReference,
  material: string,
  receivedAt: string,
  revokedAt: string,
): Promise<ApiResult<ClaimReceiptResponseBody>> =>
  postMasterData<ClaimReceiptResponseBody>('/claim-material-receipt-revocations', { ...claim, material, receivedAt, revokedAt });

// ---- 租户自己的索赔类型与材料 ----

export type ClaimTermKind = 'CLAIM_KIND' | 'CLAIM_MATERIAL';

/** ref 由系统生成，各处引用的是它；人认的是 name，改名不动引用。 */
export interface ClaimTermRecord {
  kind: ClaimTermKind;
  ref: string;
  name: string;
}

export interface ClaimTermListResponseBody {
  outcome: string;
  terms: ClaimTermRecord[];
}

export interface ClaimTermSaveResponseBody {
  outcome: string;
  term?: ClaimTermRecord;
}

/** 取数层里本区各读口共用的域名；目录的写口答到后整域作废，开着的挑选框随之换上新名字。 */
export const visibilityAnswersDomain = 'visibility';

export function listClaimTerms(): Promise<ApiResult<ClaimTermListResponseBody>> {
  return exchangeMasterData<ClaimTermListResponseBody>('/claim-terms');
}

/** 不带 ref 即新登，带 ref 即给那一项改名。 */
export function registerClaimTerm(kind: ClaimTermKind, name: string, ref?: string): Promise<ApiResult<ClaimTermSaveResponseBody>> {
  return invalidateWhenAnswered(
    [visibilityAnswersDomain],
    postMasterData<ClaimTermSaveResponseBody>('/claim-term-registrations', ref ? { kind, ref, name } : { kind, name }),
  );
}
