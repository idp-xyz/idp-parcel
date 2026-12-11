// 治理登记的在线口。形状镜像 internal/pilotgovernance/adapters/http 的 registration_desk.go 头注（那里是契约，改那里须同改这里）：
// 开通与暂停一人即成；阶段评审、恢复、接管与改归范围一人提议、另一位操作者确认。每一种写是一种运营决定，逐人授予；提议列表挂查阅读。
// 执行人、决定人是载荷里声明的内容；谁送达的这一笔由服务端从认证信封取，载荷里不带。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import type { ScopeNameRecord } from './scope-names';

export type { ApiResult } from '../catalogue-api';

/** 登记链的一次答复。verdict 四格：已登记、输入被拒、治理答案（冲突或下游待续办）、未决。 */
export interface RegistrationAnswer {
  verdict: 'REGISTERED' | 'INPUT_REJECTED' | 'GOVERNANCE_ANSWER' | 'UNDECIDED' | string;
  outcome?: string;
  /** 与受控命令行打出的那一行同一句。 */
  message: string;
  reference?: string;
  /** 到没到登记册：阶段评审已落而区间或覆盖关系边没追加上时，verdict 是治理答案而这一格为真。 */
  landed: boolean;
  conflicts: string[];
  continuations: string[];
}

/** 走引导表单的三种提议。 */
export type ProposalCommand = 'stage-review' | 'resume' | 'takeover';

/** 改归范围也是一种提议，但不走引导表单：它从放行清单上勾选写入发起，载荷是 toScope、switchAt、basis 与各项坐标。 */
export type RescopeCommand = 'admission-rescope';

export interface ProposalRecord {
  proposalId: string;
  command: ProposalCommand | string;
  payload: Record<string, unknown>;
  /** 「OPERATOR/<发行方>#<sub>」。 */
  proposedBy: string;
  proposedAt: string;
  state: 'PENDING' | 'CONFIRMED' | 'WITHDRAWN' | 'REFUSED' | string;
  closedBy?: string;
  closedAt?: string;
  outcome?: string;
  outcomeDetail?: string;
}

export interface ProposalAnswerBody {
  outcome: 'PROPOSED' | 'ALREADY_PROPOSED' | 'PREVIEW_REFUSED' | 'CONFIRMED' | 'ALREADY_CONFIRMED' | 'REFUSED' | 'WITHDRAWN' | string;
  proposal?: ProposalRecord;
  registration?: RegistrationAnswer;
}

export interface ProposalListBody {
  outcome: 'PROPOSALS_LISTED';
  proposals: ProposalRecord[];
}

/** 开通里一步（对照或区间）的答复。 */
export interface OpeningStep {
  state: 'LANDED' | 'ALREADY_IN_PLACE' | 'REFUSED' | 'NOT_REACHED' | 'UNDECIDED' | string;
  outcome?: string;
  message?: string;
  conflicts: string[];
}

export interface OpeningItemAnswer {
  capability: string;
  factKind: string;
  mapping: OpeningStep;
  interval: OpeningStep;
}

export interface OpeningPayload {
  objectScope: string;
  startsAt: string;
  basis: string;
  items: Array<{ capability: string; factKind: string }>;
}

export interface OpeningBody {
  outcome: 'ADMISSION_OPENING_ANSWERED';
  items: OpeningItemAnswer[];
}

export interface RegistrationBody {
  outcome: 'REGISTRATION_ANSWERED';
  registration: RegistrationAnswer;
}

export function openAdmission(payload: OpeningPayload): Promise<ApiResult<OpeningBody>> {
  return postMasterData<OpeningBody>('/governance-admission-openings', payload);
}

export function registerSuspension(payload: Record<string, unknown>): Promise<ApiResult<RegistrationBody>> {
  return postMasterData<RegistrationBody>('/governance-suspensions', payload);
}

export function listProposals(): Promise<ApiResult<ProposalListBody>> {
  return exchangeMasterData<ProposalListBody>('/governance-proposals');
}

export function submitProposal(command: ProposalCommand | RescopeCommand, payload: Record<string, unknown>): Promise<ApiResult<ProposalAnswerBody>> {
  return postMasterData<ProposalAnswerBody>('/governance-proposals/submissions', { command, payload });
}

export function confirmProposal(proposalId: string): Promise<ApiResult<ProposalAnswerBody>> {
  return postMasterData<ProposalAnswerBody>('/governance-proposals/confirmations', { proposalId });
}

export interface ScopeNamesBody {
  outcome: 'SCOPE_NAMES_LISTED';
  names: ScopeNameRecord[];
}

export interface ScopeNamedBody {
  outcome: 'SCOPE_NAMED';
  name: ScopeNameRecord;
}

/** 范围版本的名称表。名称只供人读；谁能放行写入，谁就能起名。 */
export function listScopeNames(): Promise<ApiResult<ScopeNamesBody>> {
  return exchangeMasterData<ScopeNamesBody>('/governance-scope-names');
}

export function nameScope(payload: { scope: string; name: string; note: string }): Promise<ApiResult<ScopeNamedBody>> {
  return postMasterData<ScopeNamedBody>('/governance-scope-names/namings', payload);
}

export function withdrawProposal(proposalId: string): Promise<ApiResult<ProposalAnswerBody>> {
  return postMasterData<ProposalAnswerBody>('/governance-proposals/withdrawals', { proposalId });
}
