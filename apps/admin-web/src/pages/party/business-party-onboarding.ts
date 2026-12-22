// 新建单位的身份、资料与逐条合作关系按顺序保存。每次都先固定办理内容，收到明确结果后才推进。
import type { ApiResult } from '../catalogue-api';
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

export interface RelationChoice {
  company: string;
  role: string;
  excluded?: boolean;
  scope?: string;
  start?: string;
  end?: string;
  confirmation?: 'inherit' | 'pending' | 'confirmed';
  reference?: string;
  approvedAt?: string;
}

export interface PartyOnboardingDraft extends BusinessPartyDraft {
  /** 它对我方公司担任的角色，可以几个；空即这次只登单位。 */
  roles: string[];
  /** 对哪几家我方公司；null 即人还没动过这一组，按 onboardingCompaniesOf 的缺省走。 */
  ourCompanies: string[] | null;
  specified: boolean;
  choices: RelationChoice[];
  approvalReference: string;
  approvedAt: string;
  profileSaved: boolean;
  /** 默认待确认。登记已有的批准事实必须单独提供依据。 */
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
    pendingApproval: true,
    approvalReference: '',
    approvedAt: '',
    profileSaved: false,
    specified: !!effectiveFrom,
    choices: [],
    registeredPartyId: '',
    registeredRelationshipIds: [],
  };
}

/**
 * 表单上可选的角色：词表里除授权交付方以外的那几个，次序同词表。授权交付方的范围要钉到客户账户与网点，新单位还没有这些，
 * 留给「建立合作关系」那张表单。
 */
export const onboardingRoleCodes: readonly string[] = Object.keys(partyRoleLabels).filter((code) => code !== authorizedDeliveringPartyRole);

/** 选中的角色按词表次序排：点选的先后不该改变生成出来的编码与登记的次序。 */
export function orderedOnboardingRoles(roles: readonly string[]): string[] {
  return onboardingRoleCodes.filter((code) => roles.includes(code));
}

/** 来源单据没填时登记的那一句。来源单据是给以后查「凭什么登的」用的，没有单据的日常新增不该被这一格拦住。 */
export const onboardingDefaultBasis = '新增往来单位';

// 角色只在首次建档时选择编码规则，后续变更角色不换码。
export function partyCodeKindOf(roles: readonly string[]) {
  const ordered = orderedOnboardingRoles(roles);
  if (ordered.length === 0) return 'BUSINESS_PARTY';
  return customerSideRoles.includes(ordered[0]) ? 'CUSTOMER' : 'SUPPLIER';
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
  const {
    partyId,
    name,
    revision,
    basis,
    effectiveFrom,
    registrationCountry,
    lifetimeNumbers,
    identityCorrectionBasis,
    externalReferences,
  } = draft;
  return {
    partyId,
    name,
    revision,
    basis,
    effectiveFrom,
    registrationCountry,
    lifetimeNumbers,
    identityCorrectionBasis,
    externalReferences,
  };
}

export function choiceOf(draft: PartyOnboardingDraft, company: string, role: string) {
  return draft.choices.find((c) => c.company === company && c.role === role);
}

export function updateChoice(draft: PartyOnboardingDraft, company: string, role: string, changes: Partial<RelationChoice>) {
  const prior = choiceOf(draft, company, role);
  return [...draft.choices.filter((c) => c !== prior), { ...prior, ...changes, company, role }];
}

/** 预览、校验、提交都使用同一份组合。覆盖设置只对该公司、角色生效，不能冒用来源单据。 */
export function onboardingRelationshipDrafts(
  draft: PartyOnboardingDraft,
  takenRelationshipIds: readonly string[] = [],
): PartyRelationshipDraft[] {
  const drafts: PartyRelationshipDraft[] = [];
  for (const role of draft.roles) {
    for (const company of draft.ourCompanies ?? []) {
      const choice = choiceOf(draft, company, role);
      if (choice?.excluded) continue;
      const local = choice?.confirmation === 'confirmed';
      const approved = local || (!draft.pendingApproval && choice?.confirmation !== 'pending');
      drafts.push({
        ...emptyPartyRelationshipDraft(),
        relationshipId: relationshipIdFor(draft.partyId, role, company, takenRelationshipIds),
        revision: '1',
        holder: draft.partyId,
        counterparty: company,
        role,
        scope: choice?.scope?.trim() || defaultRelationshipScope,
        basis: draft.basis,
        effectiveStartsAt: choice?.start || draft.effectiveFrom,
        effectiveEndsAt: choice?.end || '',
        approved,
        approvalReference: approved ? (local ? (choice.reference ?? '') : draft.approvalReference).trim() : '',
        approvedAt: approved ? (local ? (choice.approvedAt ?? '') : draft.approvedAt) : '',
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
      candidateCount === 0 ? '还没有已生效的我方公司：先去「公司主体」新增，或把上面的角色取消、这次只登单位' : '请选择合作公司',
    ];
  }
  return gaps;
}

/** 一步算不算落了：答「已登记」或「同内容已在册」。后一种是重放——上一轮落了、答复没回来，再发一遍。 */
export function onboardingStepLanded(answer: ApiResult<RegistrationResponseBody>): boolean {
  return answer.kind === 'outcome' && (answer.body.outcome === 'REGISTERED' || answer.body.outcome === 'ALREADY_REGISTERED');
}

export interface OnboardingSenders {
  profile?: () => Promise<ApiResult<RegistrationResponseBody>>;
  checkpoint?: (draft: PartyOnboardingDraft, step: string) => void;
  party: (draft: BusinessPartyDraft) => Promise<ApiResult<RegistrationResponseBody>>;
  relationship: (draft: PartyRelationshipDraft) => Promise<ApiResult<RegistrationResponseBody>>;
}

export interface OnboardingSaveResult {
  /** 这一轮之后的草稿：落了的那几步记在上面，下一轮保存只发没落的。 */
  draft: PartyOnboardingDraft;
  /** 没过的那一步的答复；全都落了为 null。 */
  stopped: { step: 'party' | 'profile' } | { step: 'relationship'; relationship: PartyRelationshipDraft } | null;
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
    send.checkpoint?.(current, 'party');
    answer = await send.party(onboardingPartyDraftOf(current));
    if (!onboardingStepLanded(answer)) return { draft: current, stopped: { step: 'party' }, answer };
    current = { ...current, registeredPartyId: current.partyId };
  }
  if (send.profile && !current.profileSaved) {
    send.checkpoint?.(current, 'profile');
    answer = await send.profile();
    if (!onboardingStepLanded(answer)) return { draft: current, stopped: { step: 'profile' }, answer };
    current = { ...current, profileSaved: true };
  }
  for (const relationship of relationships) {
    if (current.registeredRelationshipIds.includes(relationship.relationshipId)) continue;
    send.checkpoint?.(current, relationship.relationshipId);
    answer = await send.relationship(relationship);
    if (!onboardingStepLanded(answer)) return { draft: current, stopped: { step: 'relationship', relationship }, answer };
    current = { ...current, registeredRelationshipIds: [...current.registeredRelationshipIds, relationship.relationshipId] };
  }
  return { draft: current, stopped: null, answer };
}

export function onboardingPlanText(draft: PartyOnboardingDraft, relations: readonly PartyRelationshipDraft[]) {
  if (!draft.roles.length) return '仅建立单位档案';
  if (!draft.ourCompanies?.length) return '请选择合作公司';
  if (!relations.length) return '请至少保留一条合作关系';
  const pending = relations.filter((r) => !r.approved).length;
  return [
    new Set(relations.map((r) => r.counterparty)).size + ' 家合作公司',
    relations.length + ' 条关系',
    pending ? pending + ' 条待确认' : '按已确认方式登记',
  ].join(' · ');
}
