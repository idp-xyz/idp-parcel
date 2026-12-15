// 「新增往来单位」一张表单办完的那一件事的纯逻辑：登记这家单位，并登记它对我方公司担任的角色。全部是纯函数，node:test
// 钉着；组件 BusinessPartyRegistrationForm.tsx 只负责摆与接线。
//
// 为什么并成一张：新增一家供应商原来要先登单位、再到另一张表单登合作关系，其间还要各起一个编码、各填一遍时间与来源单据。
// 人要办的是一件事——「这是我们的新供应商」——所以表单只问名称、它是我们的什么、对哪家我方公司；编码与关系编号按下面的
// 规则生成，时间预填此刻，来源单据不填就记一句缺省的话。登记口仍是原来那两个，一步一步串着发（runOnboardingSave）。
//
// **本文件不判领域规则**（伞票 admin-write-faces/07 硬句）：双方是否在册、角色是否成立、编码是否撞上，都由登记册答。这里
// 做的是编码层与呈现层的事：生成建议的编码、把一张表单拆成几笔登记、点名还空着的必填格。

import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions } from '../catalogue-query';
import type { RegistrationResponseBody } from '../../components/registration';
import { authorizedDeliveringPartyRole } from './authorized-delivery-scope';
import { emptyBusinessPartyDraft, type BusinessPartyDraft } from './business-party-form';
import {
  defaultRelationshipScope,
  emptyPartyRelationshipDraft,
  relationshipIdFor,
  type PartyRelationshipDraft,
} from './party-relationship-form';
import { customerSideRoles, partyRoleLabels } from './presentation';

export interface PartyOnboardingDraft extends BusinessPartyDraft {
  /** 它对我方公司担任的角色，可以几个；空即这次只登单位。 */
  roles: string[];
  /** 对哪几家我方公司；null 即人还没动过这一组，按 onboardingCompaniesOf 的缺省走。 */
  ourCompanies: string[] | null;
  /** 勾上即合作关系先登为待确认；缺省不勾，保存后立即生效。 */
  pendingApproval: boolean;
  /** 单位那一步已落册时登记成的编码；空串即还没落。之后的保存只发没落的合作关系。 */
  registeredPartyId: string;
  /** 已落册的合作关系编号。 */
  registeredRelationshipIds: string[];
}

export function emptyPartyOnboardingDraft(effectiveFrom: string): PartyOnboardingDraft {
  return {
    ...emptyBusinessPartyDraft(),
    revision: '1',
    effectiveFrom,
    roles: [],
    ourCompanies: null,
    pendingApproval: false,
    registeredPartyId: '',
    registeredRelationshipIds: [],
  };
}

/**
 * 表单上可选的角色：词表里除授权交付方以外的那几个，次序同词表。授权交付方的范围要钉到客户账户与网点，新单位还没有这些，
 * 留给「建立合作关系」那张表单。
 */
export const onboardingRoleCodes: readonly string[] = Object.keys(partyRoleLabels).filter(
  (code) => code !== authorizedDeliveringPartyRole,
);

/** 选中的角色按词表次序排：点选的先后不该改变生成出来的编码与登记的次序。 */
export function orderedOnboardingRoles(roles: readonly string[]): string[] {
  return onboardingRoleCodes.filter((code) => roles.includes(code));
}

/** 来源单据没填时登记的那一句。来源单据是给以后查「凭什么登的」用的，没有单据的日常新增不该被这一格拦住。 */
export const onboardingDefaultBasis = '新增往来单位';

/**
 * 建议编码的前缀：买我们服务的一侧（客户、转售商，customerSideRoles）CUS，其余角色（都是供应一方）SUP，没选角色 PTY。编码登记后不能改，而角色以后会变，所以前缀只是
 * 让人在名录里一眼分得开，系统不按它判断任何事；想用自己的编码规则，在「高级」里直接改。
 */
export function partyCodePrefixOf(roles: readonly string[]): string {
  const ordered = orderedOnboardingRoles(roles);
  if (ordered.length === 0) return 'PTY';
  return customerSideRoles.includes(ordered[0]) ? 'CUS' : 'SUP';
}

/** 流水号的位数：定宽，按文本排序时大的号排在后面，取最大的那一个才不必把整册读回来。 */
export const partyCodeDigits = 5;

/**
 * 问登记册「这个前缀已经用到第几号」的那一问：检索词取前缀连同连字符，按编码倒序取一页。检索是包含匹配，名称里带这几个字
 * 的别家也会回来，由 nextPartyCode 只认形状对的那些。
 */
export function partyCodeQueryOf(prefix: string): CatalogueConditions {
  return { q: `${prefix}-`, sort: '-partyId', pageSize: 200 };
}

/** 这个前缀的下一个编码：已有的最大流水号加一，一个都没有就从 1 起。只认「前缀-纯数字」的编码，手起的别的写法不算。 */
export function nextPartyCode(prefix: string, takenIds: readonly string[]): string {
  let highest = 0;
  for (const id of takenIds) {
    if (!id.startsWith(`${prefix}-`)) continue;
    const digits = id.slice(prefix.length + 1);
    if (!/^\d+$/.test(digits)) continue;
    highest = Math.max(highest, Number(digits));
  }
  return `${prefix}-${String(highest + 1).padStart(partyCodeDigits, '0')}`;
}

/**
 * 这次对哪几家我方公司登记：人动过就照人选的（只留此刻还在候选里的）；没动过时只有一家就默认选它——只有一家公司的租户不必
 * 每次点一下；有几家则一家都不选，由人指明。
 */
export function onboardingCompaniesOf(draft: PartyOnboardingDraft, candidateIds: readonly string[]): string[] {
  if (draft.ourCompanies === null) return candidateIds.length === 1 ? [candidateIds[0]] : [];
  return candidateIds.filter((id) => draft.ourCompanies?.includes(id));
}

/**
 * 送出与校验用的草稿：编码没填用建议的那一个，来源单据没填用缺省那一句，我方公司按 onboardingCompaniesOf 落实。单位那一步
 * 已经落册时编码钉在落册的那一个上——之后建议值再变也不能把合作关系登到另一个编码上去。
 */
export function effectiveOnboardingDraft(
  draft: PartyOnboardingDraft,
  suggestedCode: string | null,
  candidateIds: readonly string[],
): PartyOnboardingDraft {
  return {
    ...draft,
    partyId: draft.registeredPartyId !== '' ? draft.registeredPartyId : draft.partyId !== '' ? draft.partyId : (suggestedCode ?? ''),
    basis: draft.basis.trim() === '' ? onboardingDefaultBasis : draft.basis,
    roles: orderedOnboardingRoles(draft.roles),
    ourCompanies: onboardingCompaniesOf(draft, candidateIds),
  };
}

/** 单位那一笔：表单上属于单位身份的那几格，原样取。 */
export function onboardingPartyDraftOf(draft: PartyOnboardingDraft): BusinessPartyDraft {
  const { roles: _roles, ourCompanies: _companies, pendingApproval: _pending, registeredPartyId: _party, registeredRelationshipIds: _ids, ...party } = draft;
  return party;
}

/**
 * 这张表单要登的各段合作关系：每个角色对每家选中的我方公司一段，新单位是担任角色的一方。开始时间与单位的生效时间是同一刻
 * ——登记册要求双方在关系开始时都已生效，早一秒就登不上。不勾「待确认」时带上批准：批准单据取来源单据，批准时间取保存的
 * 这一刻（`approvedAt`，墙钟）。`draft` 要是 effectiveOnboardingDraft 落实过的那一份。
 */
export function onboardingRelationshipDrafts(
  draft: PartyOnboardingDraft,
  approvedAt: string,
  takenRelationshipIds: readonly string[],
): PartyRelationshipDraft[] {
  const drafts: PartyRelationshipDraft[] = [];
  for (const role of draft.roles) {
    for (const company of draft.ourCompanies ?? []) {
      drafts.push({
        ...emptyPartyRelationshipDraft(),
        relationshipId: relationshipIdFor(draft.partyId, role, company, takenRelationshipIds),
        revision: '1',
        holder: draft.partyId,
        counterparty: company,
        role,
        scope: defaultRelationshipScope,
        basis: draft.basis,
        effectiveStartsAt: draft.effectiveFrom,
        approved: !draft.pendingApproval,
        approvalReference: draft.pendingApproval ? '' : draft.basis,
        approvedAt: draft.pendingApproval ? '' : approvedAt,
      });
    }
  }
  return drafts;
}

export const onboardingGapPaths = {
  name: 'businessParties[0].name',
  partyId: 'businessParties[0].partyId',
  effectiveFrom: 'businessParties[0].effectiveFrom',
  ourCompanies: 'onboarding.ourCompanies',
} as const;

/**
 * 点保存时才露出的必填空格（表单刚打开不先标红）：名称、编码（建议值取不到又没手填）、生效时间；选了角色却没选我方公司。
 * `draft` 要是落实过的那一份。别的——编码撞没撞上、名称重不重——仍由登记册答。
 */
export function onboardingSubmitGaps(draft: PartyOnboardingDraft, candidateCount: number): Record<string, string[]> {
  const gaps: Record<string, string[]> = {};
  if (draft.name.trim() === '') gaps[onboardingGapPaths.name] = ['必填，不能留空'];
  if (draft.partyId.trim() === '') gaps[onboardingGapPaths.partyId] = ['没有取到建议的编码，请在这里填一个'];
  if (draft.effectiveFrom.trim() === '') gaps[onboardingGapPaths.effectiveFrom] = ['必填，不能留空'];
  if (draft.roles.length > 0 && (draft.ourCompanies ?? []).length === 0) {
    gaps[onboardingGapPaths.ourCompanies] = [
      candidateCount === 0 ? '还没有已生效的我方公司：先去「公司主体」新增，或把上面的角色取消、这次只登单位' : '选了角色，要指明是对哪家我方公司',
    ];
  }
  return gaps;
}

/** 一步算不算落了：答「已登记」或「同内容已在册」。后一种是重放——上一轮落了、答复没回来，再发一遍。 */
export function onboardingStepLanded(answer: ApiResult<RegistrationResponseBody>): boolean {
  return answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED');
}

export interface OnboardingSenders {
  party: (draft: BusinessPartyDraft) => Promise<ApiResult<RegistrationResponseBody>>;
  relationship: (draft: PartyRelationshipDraft) => Promise<ApiResult<RegistrationResponseBody>>;
}

export interface OnboardingSaveResult {
  /** 这一轮之后的草稿：落了的那几步记在上面，下一轮保存只发没落的。 */
  draft: PartyOnboardingDraft;
  /** 没过的那一步的答复；全都落了为 null。 */
  stopped: { step: 'party' } | { step: 'relationship'; relationship: PartyRelationshipDraft } | null;
  /** 最后发出的那一步的答复；一步都没发（全都早已落册）为 null。 */
  answer: ApiResult<RegistrationResponseBody> | null;
}

/**
 * 串着发：先登单位，落了再一段一段登合作关系；哪一步没过就停在那里，后面的不发。已经落过的步骤不重发——它们记在草稿上
 * （registeredPartyId、registeredRelationshipIds），所以合作关系那一步没过、人改了再保存时，单位不会被再登一遍。
 * 发送函数由组件注入，这一层不碰网络，也不解答复里的领域含义。
 */
export async function runOnboardingSave(
  draft: PartyOnboardingDraft,
  relationships: readonly PartyRelationshipDraft[],
  send: OnboardingSenders,
): Promise<OnboardingSaveResult> {
  let current = draft;
  let answer: ApiResult<RegistrationResponseBody> | null = null;
  if (current.registeredPartyId === '') {
    answer = await send.party(onboardingPartyDraftOf(current));
    if (!onboardingStepLanded(answer)) return { draft: current, stopped: { step: 'party' }, answer };
    current = { ...current, registeredPartyId: current.partyId };
  }
  for (const relationship of relationships) {
    if (current.registeredRelationshipIds.includes(relationship.relationshipId)) continue;
    answer = await send.relationship(relationship);
    if (!onboardingStepLanded(answer)) return { draft: current, stopped: { step: 'relationship', relationship }, answer };
    current = { ...current, registeredRelationshipIds: [...current.registeredRelationshipIds, relationship.relationshipId] };
  }
  return { draft: current, stopped: null, answer };
}

/** 页脚那一句预告：保存会登记什么。`companyNameOf` 查不到名字的照编码显。 */
export function onboardingPlanText(draft: PartyOnboardingDraft, companyNameOf: (partyId: string) => string): string {
  const code = draft.partyId === '' ? '' : ` ${draft.partyId}`;
  const companies = draft.ourCompanies ?? [];
  if (draft.roles.length === 0 || companies.length === 0) {
    return `保存后登记往来单位${code}；合作关系以后在它的页上再登。`;
  }
  const roles = draft.roles.map((role) => (partyRoleLabels as Record<string, string>)[role] ?? role).join('、');
  const state = draft.pendingApproval ? '先登为待确认' : '立即生效';
  return `保存后登记往来单位${code}，并登记它对 ${companies.map(companyNameOf).join('、')} 担任${roles}（${state}）。`;
}
