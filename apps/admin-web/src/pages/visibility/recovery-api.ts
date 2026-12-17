// 向供应商（或别的责任方）追偿的读写口：一项追偿的全貌、为一件包裹立项之前能追谁，以及立项、期限、提出、答复与结束。列表那一册
// （GET /claims-recovery-records?registry=recovery-matter）在 case-api.ts，应追偿多少在 settlement/recovery-amount-api.ts。
//
// 形状以 internal/visibilityexception/adapters/http 的 recovery_handling.go 与 query_recovery.go 为准，此处只做镜像。办的人一律取登录身份。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import type { RecoveryDueRecord } from './case-api';

/** 一个期限版本。startsFrom、startedAt、days 只在照协议算出来的上在场；met 是按记下的动作看有没有赶上。 */
export interface RecoveryDeadlineRecord {
  kind: string;
  at: string;
  metBy: string;
  source: string;
  basis: string;
  startsFrom?: string;
  startedAt?: string;
  days?: number;
  met: boolean;
  recordedBy?: string;
  recordedAt?: string;
}

/** 一次通知或索赔的一步。同一次的几步 kind 与 attempt 相同；channel 与 content 只在发出（或没发出去）那一步上有。 */
export interface RecoveryActionRecord {
  kind: string;
  attempt: number;
  milestone: string;
  channel?: string;
  reference?: string;
  content?: string;
  occurredAt: string;
  recordedBy: string;
  recordedAt: string;
}

export interface RecoveryResponseRecord {
  answer: string;
  reference: string;
  note?: string;
  currency?: string;
  acceptedMinor?: string;
  replyBy?: string;
  respondedAt: string;
  recordedBy: string;
  recordedAt: string;
}

/** 一项追偿的全貌。deadlines、actions、responses 都按记下的先后，同一步的期限以最后一版为准。 */
export interface RecoveryDescriptionRecord {
  matterId: string;
  /** 办到第几笔；往下办时带回去，别人先办过一步就答已变化。 */
  revision: number;
  parcel: string;
  kind: string;
  counterparty: string;
  agreement?: string;
  grounds?: string;
  legalEntity: string;
  caseId?: string;
  claimBatch?: string;
  claimItem?: string;
  openedBy: string;
  openedAt: string;
  stage: string;
  nextDeadline?: RecoveryDueRecord;
  amount?: { sequence: number; currency: string; totalMinor: string; decidedAt: string };
  acceptedMinor?: string;
  collectedMinor: string;
  deadlines: RecoveryDeadlineRecord[];
  actions: RecoveryActionRecord[];
  responses: RecoveryResponseRecord[];
  closure?: { reason: string; closedBy: string; closedAt: string };
}

/** 照协议此刻算出来的期限。NOT_STATED 时其余缺席；AWAITING_DELIVERY 说得出约定了几天，还没有日子。 */
export interface AgreedDeadlinesRecord {
  state: string;
  startsFrom?: string;
  noticeDays?: number;
  claimDays?: number;
  metBy?: string;
  deadlines?: RecoveryDeadlineRecord[];
}

export interface RecoveryDescriptionResponseBody {
  outcome: string;
  matter?: RecoveryDescriptionRecord;
  agreed?: AgreedDeadlinesRecord;
}

export function describeRecovery(matter: string): Promise<ApiResult<RecoveryDescriptionResponseBody>> {
  return exchangeMasterData<RecoveryDescriptionResponseBody>(`/recovery-matter?${new URLSearchParams({ matter })}`);
}

/** 经手过这件包裹的一家：凭哪一版协议、哪几次服务，照协议最晚哪天要提。 */
export interface RecoveryCandidateRecord {
  supplier: string;
  agreement: string;
  legalEntity: string;
  services: { scope: string; at: string }[];
  agreed: AgreedDeadlinesRecord;
}

export interface RecoveryOptionsResponseBody {
  outcome: string;
  candidates?: RecoveryCandidateRecord[];
  /** 这件包裹名下已有的追偿，结束了的也在。 */
  matters?: RecoveryDescriptionRecord[];
}

/** kind 没选时只列经手的各家，不算期限。 */
export function listRecoveryOptions(parcel: string, kind: string): Promise<ApiResult<RecoveryOptionsResponseBody>> {
  return exchangeMasterData<RecoveryOptionsResponseBody>(`/recovery-options?${new URLSearchParams(kind === '' ? { parcel } : { parcel, kind })}`);
}

export interface EnteredRecoveryDeadline {
  kind: string;
  at: string;
  metBy: string;
  basis: string;
}

/** agreement 在场即凭供应商协议追，归哪个主体由那一版协议的成本给出；不在场即由 grounds 说明凭什么、legalEntity 说明归谁。 */
export interface RecoveryOpeningDraft {
  parcel: string;
  kind: string;
  counterparty: string;
  agreement: string;
  legalEntity: string;
  grounds: string;
  deadlines: EnteredRecoveryDeadline[];
  claimBatch: string;
  claimItem: string;
  case: string;
}

export interface RecoveryDecisionResponseBody {
  outcome: string;
  refusal?: string;
  matter?: RecoveryDescriptionRecord;
}

export type RecoveryDecisionAnswer = ApiResult<RecoveryDecisionResponseBody>;

const decide = (path: string, payload: unknown): Promise<RecoveryDecisionAnswer> => postMasterData<RecoveryDecisionResponseBody>(path, payload);

export const openRecovery = (draft: RecoveryOpeningDraft) => decide('/recovery-openings', draft);

/** 指名往下办的是哪一项、页面看到的是它的第几笔。 */
export interface RecoveryStepReference {
  matter: string;
  revision: number;
}

/** source 为 AGREEMENT 时只看 kind，日子由服务端照协议重算；EXTENDED 时 basis 写对方的确认，metBy 沿用原期限。 */
export const setRecoveryDeadline = (
  step: RecoveryStepReference,
  deadline: { kind: string; source: string; at: string; metBy: string; basis: string },
) => decide('/recovery-deadlines', { ...step, ...deadline });

/** 发出（或没发出去）的由服务端编次，attempt 给 0；接着往下记的给那一次的次序。 */
export const recordRecoveryAction = (
  step: RecoveryStepReference,
  action: { kind: string; milestone: string; attempt: number; channel: string; reference: string; content: string; occurredAt: string },
) => decide('/recovery-actions', { ...step, ...action });

/** acceptedMinor 只在部分认可时给，币种同应追偿金额；全部认可由服务端取应追偿金额。 */
export const recordRecoveryResponse = (
  step: RecoveryStepReference,
  response: { answer: string; reference: string; note: string; acceptedMinor: string; replyBy: string; respondedAt: string },
) => decide('/recovery-responses', { ...step, ...response });

export const closeRecovery = (step: RecoveryStepReference, reason: string) => decide('/recovery-closures', { ...step, reason });
