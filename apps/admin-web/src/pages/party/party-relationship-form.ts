// 参与方关系登记表单的纯逻辑（票 admin-web-group-legal-entities/10 第 2 条）。全部是纯函数，node:test 钉着；
// 组件 PartyRelationshipRegistrationForm.tsx 只负责摆。
//
// **本文件不算摘要、不裁任何门、不判领域规则**（伞票 admin-write-faces/07 硬句）：双方是否在册、角色与双方是否
// 匹配、区间是否倒置、修订是否连续，一律送上去让服务端答。这里只做编码层：修订号编成整数、各墙钟时刻换成
// RFC 3339、**可缺键缺席而不是零值**。
//
// 缺席为什么不能用零值顶：partyRelationshipDocument 用指针表达 effectiveEndsAt 与 approval 的缺席——缺终点即开
// 区间、缺批准即登为候选关系；零时刻在 NewEffectiveInterval 里恰是「无终点」，一个显式给出的坏时刻也会解成零值，
// 两者就分不开了，所以键在场解不出时刻是形状错。表单这一层把「操作者没填」编成缺键，把「填了但换不出来」拦在
// 本地，两种情形都不让一个零时刻过线。
//
// 各格不裁首尾空白、载荷不带租户格，理由同 business-party-form.ts。
//
// 适用范围一格原样带，只有授权交付方例外：它的范围服务端只认一种拼法，手写查询串容易拼成第二种写法而被拒，所以
// 这一角色改填客户账户与节点两格，由 authorized-delivery-scope.ts 拼；拼不出（如账户空）是编码失败，与修订号编不出
// 同办。
//
// 标了必填却留空的格子不在编码层里判：表单刚打开不先标红。点保存时由 partyRelationshipSubmitGaps 按格拦下、请求不发出。
// 服务端仍退回并点名到路径时，由 partyRelationshipServerProblems 把原话挂回那一格。

import type { CustomerAccountRecord, PartyRelationshipRecord } from './api';
import { pointedFieldProblem } from './caller-problem-facing';
import { authorizedDeliveringPartyRole, readAuthorizedDeliveryScope, spellAuthorizedDeliveryScope } from './authorized-delivery-scope';
import { wallTimeOf } from './party-relationship-end-form';
import { wallTimeToRfc3339 } from '../moment';
import { partyRoleLabels } from './presentation';
import { revisionOf, suggestedNextRevision } from './registration-form';
import type { PickerOption } from './PublicationFormFields';

export interface PartyRelationshipDraft {
  relationshipId: string;
  /** 文本框原值；编成整数在组载荷时做。 */
  revision: string;
  holder: string;
  counterparty: string;
  /** partyRoleLabels 的键之一；空串是「未选」，照送让服务端点名，表单不预选。 */
  role: string;
  /** 适用范围原值，授权交付方以外的角色用；选授权交付方时不进载荷，切回别的角色时原值还在。 */
  scope: string;
  /** 授权交付方的适用范围收到的客户账户原值；只在选了这一角色时用。 */
  scopeCustomerAccount: string;
  /** 授权交付方的适用范围可再收到的节点原值；留空即不收窄到节点。 */
  scopeNode: string;
  basis: string;
  /** `datetime-local` 原值（操作者本地墙钟）。 */
  effectiveStartsAt: string;
  /** 留空即开区间——键缺席。 */
  effectiveEndsAt: string;
  /** 「已批准」勾选框：不勾即候选关系，批准引用与批准时刻不进载荷，残字也不进。 */
  approved: boolean;
  approvalReference: string;
  approvedAt: string;
}

/** 键名逐字取 relationshipApprovalDocument 的 json 标签。 */
export interface PartyRelationshipApprovalItem {
  reference: string;
  approvedAt?: string;
}

/** 键名逐字取 partyRelationshipDocument 的 json 标签。 */
export interface PartyRelationshipRegistrationItem {
  relationshipId: string;
  revision?: number;
  holder: string;
  counterparty: string;
  role: string;
  /** 授权交付方的两格拼不出时缺席，由 partyRelationshipLocalProblems 拦在送之前。 */
  scope?: string;
  basis: string;
  effectiveStartsAt?: string;
  effectiveEndsAt?: string;
  approval?: PartyRelationshipApprovalItem;
}

export interface PartyRelationshipRegistrationPayload {
  relationships: PartyRelationshipRegistrationItem[];
}

/**
 * 授权交付方以外的角色，合作范围没人填时登记的那一句。这些角色的合作范围是一段给人看的说明，登记册要它非空、却不拿它做
 * 判断——一格系统不用的必填项，人答不出该填什么。所以表单不在主区问它：缺省登这一句，要备注「只管某条线路」的在「高级」里改。
 * 授权交付方的范围另由客户账户与网点两格拼，进授权判断，不用它。
 */
export const defaultRelationshipScope = '全部业务';

/**
 * 关系编号的生成规则：`REL-担任角色一方的编码-角色码-对方的编码`。一段关系说的就是这三样，编号照着它们拼，看编号就知道是
 * 哪一段；同样三样已经登过（撤销之后重新合作），在后面接 -2、-3。「新增往来单位」与「建立合作关系」两张表单共用这一条。
 */
export function relationshipIdFor(holder: string, role: string, counterparty: string, takenIds: readonly string[]): string {
  const base = `REL-${holder}-${role}-${counterparty}`;
  if (!takenIds.includes(base)) return base;
  let serial = 2;
  while (takenIds.includes(`${base}-${serial}`)) serial += 1;
  return `${base}-${serial}`;
}

/**
 * 送出与校验用的草稿：关系编号没填、而双方与角色都有了，就照 relationshipIdFor 生成一个。人自己起了编号的照人的。
 */
export function withGeneratedRelationshipId(draft: PartyRelationshipDraft, takenIds: readonly string[]): PartyRelationshipDraft {
  if (draft.relationshipId !== '' || draft.holder === '' || draft.role === '' || draft.counterparty === '') return draft;
  return { ...draft, relationshipId: relationshipIdFor(draft.holder, draft.role, draft.counterparty, takenIds) };
}

export function emptyPartyRelationshipDraft(): PartyRelationshipDraft {
  return {
    relationshipId: '',
    revision: '',
    holder: '',
    counterparty: '',
    role: '',
    scope: '',
    scopeCustomerAccount: '',
    scopeNode: '',
    basis: '',
    effectiveStartsAt: '',
    effectiveEndsAt: '',
    approved: false,
    approvalReference: '',
    approvedAt: '',
  };
}

/** 表单认领的 JSON 路径；一项一批，下标固定 0；批准那几格带嵌套路径。 */
export const partyRelationshipFieldPaths = [
  'relationships[0].relationshipId',
  'relationships[0].revision',
  'relationships[0].holder',
  'relationships[0].counterparty',
  'relationships[0].role',
  'relationships[0].scope',
  'relationships[0].basis',
  'relationships[0].effectiveStartsAt',
  'relationships[0].effectiveEndsAt',
  'relationships[0].approval.reference',
  'relationships[0].approval.approvedAt',
] as const;

export type PartyRelationshipFieldPath = (typeof partyRelationshipFieldPaths)[number];

/**
 * 表单开头的那段说明。单列在这里是因为它有两处可摆：表单自己的开头，或调用方的表头上（往来单位的右栏把它摆在表头，表单那一
 * 处就不再摆）——两处用的是同一句。
 */
export const partyRelationshipFormIntro =
  '选择往来单位、合作公司和业务角色。合作关系默认待确认。';

/** 角色下拉的选项：只从 partyRoleLabels 派生，码是它的键、顺序同它——不在这里再抄一份封闭集。选项上只写中文，码是送上去的值。 */
export function partyRoleOptions(): PickerOption[] {
  return Object.entries(partyRoleLabels).map(([code, label]) => ({ value: code, label }));
}

/** 授权交付方那两格的拼法结果；组件拿它显「将送的适用范围」，载荷与问题表也从它取，三处不各拼一遍。 */
export function deliveryScopeSpellingOf(draft: PartyRelationshipDraft) {
  return spellAuthorizedDeliveryScope({ customerAccount: draft.scopeCustomerAccount, node: draft.scopeNode });
}

/**
 * 本草稿送出去的适用范围：授权交付方由两格拼，拼不出 → undefined（键缺席）；其余角色原样带 scope，空着就登
 * defaultRelationshipScope。
 */
function scopeOf(draft: PartyRelationshipDraft): string | undefined {
  if (draft.role !== authorizedDeliveringPartyRole) return draft.scope.trim() === '' ? defaultRelationshipScope : draft.scope;
  const spelled = deliveryScopeSpellingOf(draft);
  return spelled.ok ? spelled.scope : undefined;
}

// 墙钟留空 → undefined（键缺席）；换出来 → RFC 3339；换不出来也 → undefined，由问题表拦住不送。
function momentOf(wallTime: string, timeZone: string): string | undefined {
  if (wallTime.trim() === '') return undefined;
  return wallTimeToRfc3339(wallTime, timeZone) ?? undefined;
}

/**
 * 草稿 → 载荷。身份串与引用串原样带；修订号与各时刻编不出时**该键缺席**；终点留空与不勾已批准也缺席——
 * 前者是编码失败、后者是操作者的声明，落到载荷上同为缺键，由 partyRelationshipLocalProblems 把前者拦在送之前。
 */
export function partyRelationshipPayloadOf(
  draft: PartyRelationshipDraft,
  timeZone: string,
): PartyRelationshipRegistrationPayload {
  const item: PartyRelationshipRegistrationItem = {
    relationshipId: draft.relationshipId,
    holder: draft.holder,
    counterparty: draft.counterparty,
    role: draft.role,
    basis: draft.basis,
  };
  const scope = scopeOf(draft);
  if (scope !== undefined) item.scope = scope;
  const revision = revisionOf(draft.revision);
  if (revision !== undefined) item.revision = revision;
  const startsAt = momentOf(draft.effectiveStartsAt, timeZone);
  if (startsAt !== undefined) item.effectiveStartsAt = startsAt;
  const endsAt = momentOf(draft.effectiveEndsAt, timeZone);
  if (endsAt !== undefined) item.effectiveEndsAt = endsAt;
  if (draft.approved) {
    // 批准单据留空即取来源单据：日常登记里凭的就是同一张单据，不让人把它抄第二遍；另有审批单号的在「高级」里填。
    const approval: PartyRelationshipApprovalItem = {
      reference: draft.approvalReference.trim() === '' ? draft.basis : draft.approvalReference,
    };
    const approvedAt = momentOf(draft.approvedAt, timeZone);
    if (approvedAt !== undefined) approval.approvedAt = approvedAt;
    item.approval = approval;
  }
  return { relationships: [item] };
}

/**
 * 本地能判的**编码层**问题，按 JSON 路径归组；空对象即可送。修订号编不进正整数、各时刻填了却换不成 RFC 3339、
 * 授权交付方的两格拼不成那一种适用范围；批准时间只在勾了立即生效时才看——不勾时批准那两格根本不进载荷。勾了就要有批准
 * 时间：缺着时用例答的是笼统的状态迁移不成立，不点名是哪一格，所以在这里按格拦下。批准单据不在这里判：留空即取来源单据
 * （partyRelationshipPayloadOf），来源单据也空着是必填空格的事。角色未选、双方为空、合作范围留空这些必填空格不在这里——表单刚打开不标红，点保存才由
 * partyRelationshipSubmitGaps 拦下。区间倒置仍是服务端的话。
 */
export function partyRelationshipLocalProblems(
  draft: PartyRelationshipDraft,
  timeZone: string,
): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  if (revisionOf(draft.revision) === undefined) {
    problems['relationships[0].revision'] = ['修订号要填正整数'];
  }
  if (draft.role === authorizedDeliveringPartyRole) {
    const spelled = deliveryScopeSpellingOf(draft);
    if (!spelled.ok) problems['relationships[0].scope'] = spelled.problems;
  }
  const unparseable = (wallTime: string) => wallTime.trim() !== '' && wallTimeToRfc3339(wallTime, timeZone) === null;
  if (unparseable(draft.effectiveStartsAt)) {
    problems['relationships[0].effectiveStartsAt'] = ['生效起点要是可解析的日期时间'];
  }
  if (unparseable(draft.effectiveEndsAt)) {
    problems['relationships[0].effectiveEndsAt'] = ['生效终点要是可解析的日期时间'];
  }
  if (draft.approved) {
    if (unparseable(draft.approvedAt)) problems['relationships[0].approval.approvedAt'] = ['批准时刻要是可解析的日期时间'];
  }
  return problems;
}

/** 册上「待确认」那一格的状态码：登记时没带批准的关系。 */
export const candidateRelationshipStatus = 'CANDIDATE';

/**
 * 批准一段待确认的关系时带进表单的内容：册上那一笔的各格原样带出、标成已确认；批准依据与批准时间留空，由确认的人填。
 *
 * 批准不是另一个口：同一个关系编号再登一笔带批准的更新，内容不变。让人照着右栏把七八格重抄一遍，抄错一格登进去的就是
 * 另一段关系；所以由这里照册带出。更新序号不带——表单按已登的记录自己算下一号。各时刻换成操作者时区的墙钟，送出时再换回去，
 * 往返是同一秒。授权交付方的范围拆回两格；拆不开（不是那一种拼法）就把原串留在范围格里，保存时由服务端去答。
 */
export function partyRelationshipApprovalPrefill(row: PartyRelationshipRecord, timeZone: string): Partial<PartyRelationshipDraft> {
  const prefill: Partial<PartyRelationshipDraft> = {
    relationshipId: row.relationshipId,
    holder: row.holderId,
    counterparty: row.counterpartyId,
    role: row.role,
    scope: row.scope,
    basis: row.basis,
    effectiveStartsAt: wallTimeOf(row.effectiveStartsAt, timeZone),
    effectiveEndsAt: row.effectiveEndsAt ? wallTimeOf(row.effectiveEndsAt, timeZone) : '',
    approved: true,
  };
  if (row.role === authorizedDeliveringPartyRole) {
    const scope = readAuthorizedDeliveryScope(row.scope);
    if (scope !== null) {
      prefill.scopeCustomerAccount = scope.customerAccount;
      prefill.scopeNode = scope.node;
    }
  }
  return prefill;
}

/** 册上「已生效」那一格的状态码。 */
export const effectiveRelationshipStatus = 'EFFECTIVE';

/**
 * 这段关系能不能「修改」：只有生效中的。待确认的走「批准」，那时各格都还能更正；已结束的登记册不再收新修订，要恢复就登
 * 一段新关系。结束时间已过、还没登记到期的仍是生效中，可以改——续期正是这种时候要办的。
 */
export function partyRelationshipAmendable(row: Pick<PartyRelationshipRecord, 'status'|'category'>): boolean {
  return row.category!=='LEGACY'&&row.status === effectiveRelationshipStatus;
}

/**
 * 修改一段生效中的关系时带进表单的内容，与批准同一份（partyRelationshipApprovalPrefill）：修改也是同一个关系编号再登一笔
 * 带批准的更新，各格照册带出，批准依据与批准时间留空——这一版凭什么定下，由改的人填。
 *
 * 表单在修改时只放开结束时间、合作范围的那句说明与来源单据（PartyRelationshipRegistrationForm 的 `amending`）：谁对谁、
 * 什么角色、从何时起、授权代送放开的是哪个账户哪个网点，登记册不收改了这几样的新一版（PartyRelationship.CheckRevisionOf），
 * 要换就结束这一段、另登一段。按期结束也走这里：登一版带结束时间的更新，到期之后再登记到期。
 */
export function partyRelationshipAmendPrefill(row: PartyRelationshipRecord, timeZone: string): Partial<PartyRelationshipDraft> {
  return partyRelationshipApprovalPrefill(row, timeZone);
}

/** 修改表单开头的那句说明；授权代送方多说一样锁着的范围。 */
export function partyRelationshipAmendIntro(role: string): string {
  const fixed = role === authorizedDeliveringPartyRole ? '双方、角色、开始时间和授权的客户账户与网点' : '双方、角色和开始时间';
  return `可以改结束时间${role === authorizedDeliveringPartyRole ? '' : '、合作范围'}和来源单据，保存即生效，原来那一版留在历史里。${fixed}不能改：要换，先结束这一段，再登一段新的。`;
}

/**
 * 送货交接单送来的那四样事实（DeliveryAuthorizationPreset）带进表单：送货的单位担任授权交付方，范围收到那个客户账户与
 * 开单的网点，开始时间取交接单的开单时间。
 *
 * 开始时间不取此刻：授权判断问的是「开单那一刻这段关系生效没有」，从此刻起算的关系登得再对，那张单还是确认不了。网点照带：
 * 只放开撞上的这一个网点是收得紧的那一头，要不限网点由登记的人自己清空这一格。相对方不带，见 deliveryCounterpartyAdvice。
 */
export function deliveryAuthorizationPrefill(
  preset: { deliveringParty: string; customerAccount: string; node: string; since: string },
  timeZone: string,
): Partial<PartyRelationshipDraft> {
  return {
    holder: preset.deliveringParty,
    role: authorizedDeliveringPartyRole,
    scopeCustomerAccount: preset.customerAccount,
    scopeNode: preset.node,
    ...(preset.since === '' ? {} : { effectiveStartsAt: wallTimeOf(preset.since, timeZone) }),
  };
}

/** 一个客户账户所属的单位；名称册上没答就只有编码。 */
export interface AccountOwner {
  partyId: string;
  name: string | null;
}

/** 在一页账户里按编码逐字找（不裁空白，同本表单各格）；找不到答 null——可能只是不在这一页，调用方再按编码去问。 */
export function accountOwnerIn(accounts: readonly CustomerAccountRecord[], accountId: string): AccountOwner | null {
  const account = accounts.find((row) => row.accountId === accountId);
  if (!account) return null;
  return { partyId: account.customerPartyId, name: account.customerPartyNameKnown ? (account.customerPartyName ?? null) : null };
}

/**
 * 授权交付方这段关系的对方该是谁。授权是客户账户所属的单位给的：登记册只收「对方就是账户所属单位」的授权交付关系，
 * 对方选了别家，保存时会被拒（RegisterRelationship 的账户门）。表单不等到保存才让人知道——按账户把所属单位查出来，对方
 * 还空着就替人填上（fill），填了别家就先提醒（mismatch）。只提醒不拦：拦不拦是登记册的事。
 */
export function deliveryCounterpartyAdvice(
  draft: Pick<PartyRelationshipDraft, 'role' | 'counterparty'>,
  owner: AccountOwner | null,
): 'fill' | 'mismatch' | null {
  if (draft.role !== authorizedDeliveringPartyRole || owner === null) return null;
  if (draft.counterparty === '') return 'fill';
  return draft.counterparty === owner.partyId ? null : 'mismatch';
}

/**
 * 修订号建议值（规则在 suggestedNextRevision，这里只交本册取键的字段）；按原串比不裁空白，理由同
 * suggestedBusinessPartyRevision。
 */
export function suggestedPartyRelationshipRevision(
  rows: readonly PartyRelationshipRecord[] | null,
  relationshipId: string,
): number {
  return suggestedNextRevision(rows, relationshipId, (row) => row.relationshipId);
}

/** 点保存时才说的那一句。与发布表单把 blank value 译成的话是同一句，避免两处各写各的。 */
export const partyRelationshipRequiredBlank = '必填，不能留空';

/** 页脚点名用的格子名字。句子里「哪一方」随本单位锁在哪一侧而变，由摆表单的那一层改这两格。 */
export const partyRelationshipGapLabels: Record<string, string> = {
  'relationships[0].relationshipId': '关系编号',
  'relationships[0].holder': '哪一方',
  'relationships[0].counterparty': '对哪一方',
  'relationships[0].role': '角色',
  'relationships[0].scope': '合作范围',
  'relationships[0].basis': '来源单据',
  'relationships[0].effectiveStartsAt': '开始时间',
  'relationships[0].effectiveEndsAt': '结束时间',
  'relationships[0].approval.reference': '批准依据',
  'relationships[0].approval.approvedAt': '批准时间',
};

/**
 * 点保存时才露出的必填空格。表单打开时不调用，所以空表不会先红一片。关系编号不在其内：没填由 withGeneratedRelationshipId
 * 照双方与角色生成，那三格空着时已经各自点了名。合作范围也不在其内：授权交付方的另有拼法，空账户已在
 * 编码层报；其余角色空着就登 defaultRelationshipScope。区间倒置、角色词不在封闭集里，仍留给服务端。
 */
export function partyRelationshipSubmitGaps(draft: PartyRelationshipDraft): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  const blank = (path: string, value: string) => {
    if (value.trim() === '') problems[path] = [partyRelationshipRequiredBlank];
  };
  blank('relationships[0].holder', draft.holder);
  blank('relationships[0].counterparty', draft.counterparty);
  blank('relationships[0].role', draft.role);
  blank('relationships[0].basis', draft.basis);
  blank('relationships[0].effectiveStartsAt', draft.effectiveStartsAt);
  // 登记已确认的关系要明确填写批准依据与批准时间。缺着时用例答的是笼统的状态迁移不成立，不点名是哪一格，所以在这里按格拦下。
  if (draft.approved) {
    blank('relationships[0].approval.reference', draft.approvalReference);
    blank('relationships[0].approval.approvedAt', draft.approvedAt);
  }
  return problems;
}

// 页脚点名和焦点都按人在表单上遇到格子的顺序，不按载荷键的顺序。关系编号在表单最后一格，载荷里却排在最前。
const partyRelationshipBlankOrder = [
  'relationships[0].holder',
  'relationships[0].counterparty',
  'relationships[0].role',
  'relationships[0].scope',
  'relationships[0].effectiveStartsAt',
  'relationships[0].basis',
  'relationships[0].relationshipId',
  'relationships[0].effectiveEndsAt',
  'relationships[0].approval.reference',
  'relationships[0].approval.approvedAt',
] as const;

/** 第一处还空着的格子；没有就 null。 */
export function firstPartyRelationshipGapPath(gaps: Record<string, string[]>): string | null {
  return partyRelationshipBlankOrder.find((path) => (gaps[path]?.length ?? 0) > 0) ?? null;
}

/** 页脚那一句。没有空格就没有这句话。 */
export function partyRelationshipGapSummary(
  gaps: Record<string, string[]>,
  labelOf: (path: string) => string = (path) => partyRelationshipGapLabels[path] ?? path,
): string | null {
  const names = partyRelationshipBlankOrder.flatMap((path) => ((gaps[path]?.length ?? 0) > 0 ? [labelOf(path)] : []));
  if (names.length === 0) return null;
  return `还有 ${names.length} 项要填：${names.join('、')}`;
}

/**
 * 服务端退回里点名到路径的那一句，挂回格子。必填空格已经在页上标着时不再挂第二遍。空值类的原话在人把格子填上之后
 * 撤下；其余原话留到下一次保存，人改了什么服务端还没再看过。
 */
export function partyRelationshipServerProblems(
  detail: string | undefined,
  draft: PartyRelationshipDraft,
  alreadyShown: Record<string, string[]>,
): Record<string, string[]> {
  if (detail === undefined || detail.trim() === '') return {};
  const pointed = pointedFieldProblem(detail);
  if (pointed === null) return {};
  const problems: Record<string, string[]> = {};
  for (const path of pointed.paths) {
    if ((alreadyShown[path]?.length ?? 0) > 0) continue;
    if (pointed.raw.startsWith('party commercial: blank value') && draftValue(draft, path).trim() !== '') continue;
    problems[path] = [pointed.raw];
  }
  return problems;
}

function draftValue(draft: PartyRelationshipDraft, path: string): string {
  switch (path) {
    case 'relationships[0].relationshipId':
      return draft.relationshipId;
    case 'relationships[0].holder':
      return draft.holder;
    case 'relationships[0].counterparty':
      return draft.counterparty;
    case 'relationships[0].role':
      return draft.role;
    case 'relationships[0].scope':
      return draft.role === authorizedDeliveringPartyRole ? draft.scopeCustomerAccount : draft.scope;
    case 'relationships[0].basis':
      return draft.basis;
    case 'relationships[0].effectiveStartsAt':
      return draft.effectiveStartsAt;
    case 'relationships[0].effectiveEndsAt':
      return draft.effectiveEndsAt;
    case 'relationships[0].approval.reference':
      return draft.approvalReference;
    case 'relationships[0].approval.approvedAt':
      return draft.approvedAt;
    default:
      return '';
  }
}
