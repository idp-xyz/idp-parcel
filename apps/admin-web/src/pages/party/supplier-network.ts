// 「供应商与采购」工作台的底：把签约主体、合作关系、供应商协议、在途审批稿、价格表与渠道产品几本册对成一张网，答出每份协议离
// 能算成本还差哪几样、有哪几件事等人办、一次拖放该做什么。协议状态、计价核对与签约资格的判法各在原处
// （agreement-management.ts），这里只把结论拼起来。纯函数，node:test 直接跑。
//
// 没读到的册一律说「没读到」，不当成缺：价格表归计价，读它要另一种授予，没有那种授予的人不该看到满屏的「缺价格表」。

import type { PriceCardRecord } from '../pricing/api';
import { agreementChoices, agreementDue, agreementEnd, agreementStart, agreementState, checkPlan, serviceNames, termination, type AgreementDirectory } from './agreement-management';
import { shortName } from './agreement-options';
import { endLabel, startLabel } from './agreement-period';
import { planRefs } from './agreement-terms';
import type { BusinessPartyRecord, ChannelProductRecord, GroupLegalEntityRecord, PartyRelationshipRecord, SupplierAgreementRecord } from './api';
import { channelProductOfferedAt } from './channel-product-form';
import { labelOf, orderedServiceCategories, partyServiceCategoryLabels } from './presentation';
import type { PublicationDraftRecord } from './publication-draft-api';

/** 能作为签约依据的两种角色；渠道账号持有方只说明账号归谁，不能凭它签采购协议。 */
export const purchasingRoles: readonly string[] = ['SUPPLIER', 'CARRIER_AGENT'];

export interface SupplyRegisters {
  agreements: readonly SupplierAgreementRecord[];
  drafts: readonly PublicationDraftRecord[];
  directory: AgreementDirectory;
  cards: readonly PriceCardRecord[] | null;
  channels: readonly ChannelProductRecord[] | null;
  scopes: ReadonlyMap<string, string>;
}

export interface SupplyCompany {
  entityId: string;
  partyId: string;
  name: string;
  short: string;
  party?: BusinessPartyRecord;
  /** 不能签约的缘由；空串是可以。停用了的主体名下还有协议要看，所以留在表上。 */
  closed: '' | '已停用' | '还没生效';
}

export interface SupplyUnit {
  partyId: string;
  name: string;
  short: string;
  party?: BusinessPartyRecord;
  closed: boolean;
}

/** 供应商对一家签约主体此刻的合作情形。 */
export type CooperationState = 'EFFECTIVE' | 'SCHEDULED' | 'CANDIDATE' | 'ENDED' | 'NONE';

export interface Cooperation {
  supplierId: string;
  companyId: string;
  state: CooperationState;
  relationship?: PartyRelationshipRecord;
}

export type ReadyStepKey = 'cooperation' | 'agreement' | 'evidence' | 'pricing' | 'channel';

export interface ReadyStep {
  key: ReadyStepKey;
  label: string;
  state: 'ready' | 'missing' | 'unread';
  /** 右栏里那一句：现在是什么样。 */
  text: string;
  /** 列表格里那几个字：差什么。只有 missing 时有。 */
  gap?: string;
}

export interface SupplyAgreement {
  /** 协议编号@版本。 */
  key: string;
  record: SupplierAgreementRecord;
  /** 在途审批稿；已发布的版本没有。 */
  draft?: PublicationDraftRecord;
  /** 这一版已经发布，同一版的审批稿却还没办结。它挂着的时候，这份协议续签和变更都开不了。 */
  stray?: PublicationDraftRecord;
  name: string;
  companyId: string;
  supplierId: string;
  services: string[];
  state: string;
  due: boolean;
  /** 已到期而没有后续版本。 */
  lapsed: boolean;
  /** 已经用不上的版本：终止、被替代，或到期后已有后续版本。 */
  ended: boolean;
  startsAt: string;
  endsAt?: string;
  plans: string[];
  /** 与 plans 逐张对应：空串是已发布、范围也对得上，其余是差在哪；价格表那本册没读到时为 null。 */
  planNotes: string[] | null;
  steps: ReadyStep[];
}

export interface SupplyNetwork {
  companies: SupplyCompany[];
  units: ReadonlyMap<string, SupplyUnit>;
  agreements: SupplyAgreement[];
  cooperations: ReadonlyMap<string, Cooperation>;
  scopes: ReadonlyMap<string, string>;
}

export const pairKey = (supplierId: string, companyId: string) => supplierId + '\u0000' + companyId;

const inForce = (from: string, until: string | undefined, now: number) => Date.parse(from) <= now && (!until || Date.parse(until) > now);

function companyOf(entity: GroupLegalEntityRecord, parties: ReadonlyMap<string, BusinessPartyRecord>, closed: SupplyCompany['closed']): SupplyCompany {
  const party = parties.get(entity.partyId);
  const name = entity.partyName ?? party?.partyName ?? entity.legalEntityId;
  return { entityId: entity.legalEntityId, partyId: entity.partyId, name, short: shortName(party) ?? name, party, closed };
}

// 同一对双方可能先后登过几段：有一段在用就按在用说，其次是定了日子还没开始的、待确认的，都没有才说已结束。
function cooperationOf(supplierId: string, company: SupplyCompany, registers: SupplyRegisters, now: number, qualified: boolean): Cooperation {
  const base = { supplierId, companyId: company.entityId };
  const rows = registers.directory.relations.filter(
    (r) => r.holderId === supplierId && r.counterpartyId === company.partyId && purchasingRoles.includes(r.role),
  );
  if (!rows.length) return { ...base, state: 'NONE' };
  // 停用的主体上没有还在用、还能确认的合作，照册上的状态说会把人引去办一件办不成的事。
  if (company.closed === '已停用') return { ...base, state: 'ENDED', relationship: rows[0] };
  const live = (r: PartyRelationshipRecord) => r.status === 'EFFECTIVE' && !(r.endedAt && Date.parse(r.endedAt) <= now);
  const current = rows.find((r) => live(r) && inForce(r.effectiveStartsAt, r.effectiveEndsAt, now));
  if (current && qualified) return { ...base, state: 'EFFECTIVE', relationship: current };
  const scheduled = rows.find((r) => live(r) && Date.parse(r.effectiveStartsAt) > now);
  if (scheduled) return { ...base, state: 'SCHEDULED', relationship: scheduled };
  const candidate = rows.find((r) => r.status === 'CANDIDATE');
  if (candidate) return { ...base, state: 'CANDIDATE', relationship: candidate };
  return { ...base, state: 'ENDED', relationship: rows[0] };
}

const cooperationGaps: Record<Exclude<CooperationState, 'EFFECTIVE'>, [string, string]> = {
  SCHEDULED: ['合作还没开始', '合作未开始'],
  CANDIDATE: ['合作关系还没确认', '合作待确认'],
  ENDED: ['合作关系已结束', '合作已结束'],
  NONE: ['还没有合作关系', '没有合作关系'],
};

export function cooperationStep(cooperation: Cooperation): ReadyStep {
  const { state, relationship } = cooperation;
  if (state === 'EFFECTIVE')
    return { key: 'cooperation', label: '合作关系', state: 'ready', text: startLabel(relationship!.effectiveStartsAt).slice(0, 10) + ' 起合作' };
  const [text, gap] = cooperationGaps[state];
  const since = state === 'SCHEDULED' ? '，' + startLabel(relationship!.effectiveStartsAt).slice(0, 10) + ' 起' : '';
  return { key: 'cooperation', label: '合作关系', state: 'missing', text: text + since, gap };
}

function agreementStep(a: Pick<SupplyAgreement, 'state' | 'startsAt' | 'endsAt'>): ReadyStep {
  const base = { key: 'agreement', label: '协议' } as const;
  if (a.state === '已生效') return { ...base, state: 'ready', text: '已发布' };
  // 日子没到不是差什么，到那天自己生效。
  if (a.state === '待生效') return { ...base, state: 'ready', text: '已发布，' + startLabel(a.startsAt).slice(0, 10) + ' 起生效' };
  return { ...base, state: 'missing', text: '协议' + a.state, gap: a.state };
}

function evidenceStep(a: Pick<SupplyAgreement, 'record' | 'draft'>): ReadyStep {
  const base = { key: 'evidence', label: '签署凭证' } as const;
  // 审批稿的列表答复里没有凭证这一格，要进审批稿看。
  if (a.draft) return { ...base, state: 'unread', text: '签署凭证在审批稿里核对' };
  return a.record.signingEvidenceRegistered
    ? { ...base, state: 'ready', text: '签署凭证已登记' }
    : { ...base, state: 'missing', text: '还没登记签署凭证', gap: '缺签署凭证' };
}

const warehousingOnly = (services: readonly string[]) => services.length === 1 && services[0] === 'WAREHOUSING';

function planNotesOf(record: SupplierAgreementRecord, plans: readonly string[], cards: readonly PriceCardRecord[] | null, now: number): string[] | null {
  if (cards === null) return null;
  const at = Math.max(now, Date.parse(agreementStart(record)));
  return plans.map((ref) => checkPlan(ref, record.agreementScope ?? record.scope, at, cards as PriceCardRecord[]));
}

function pricingStep(a: Pick<SupplyAgreement, 'record' | 'draft' | 'plans' | 'planNotes' | 'services'>): ReadyStep {
  const base = { key: 'pricing', label: '价格表' } as const;
  if (!a.plans.length) return { ...base, state: 'missing', text: '还没选采购价格表', gap: '没选价格表' };
  const notes = a.planNotes;
  if (notes === null) return { ...base, state: 'unread', text: '没能读到价格表，没有核对' };
  const ready = notes.filter((note) => !note).length;
  const wrong = notes.find((note) => note && note !== '待配置价格表');
  if (wrong) return { ...base, state: 'missing', text: wrong, gap: '价格表要核对' };
  if (ready < a.plans.length) return { ...base, state: 'missing', text: `采购价格表 ${ready}/${a.plans.length} 张已发布`, gap: '缺价格表' };
  if (!a.draft && !a.record.chargeConditions?.length && !warehousingOnly(a.services))
    return { ...base, state: 'missing', text: '还没约定什么时候计费', gap: '没约定计费' };
  return { ...base, state: 'ready', text: `采购价格表 ${a.plans.length} 张已发布` };
}

function channelStep(supplierId: string, channels: readonly ChannelProductRecord[] | null, now: number): ReadyStep {
  const base = { key: 'channel', label: '渠道产品' } as const;
  if (channels === null) return { ...base, state: 'unread', text: '没能读到渠道产品，没有核对' };
  const count = channels.filter((c) => c.providerPartyId === supplierId && channelProductOfferedAt(c, new Date(now))).length;
  return count
    ? { ...base, state: 'ready', text: `已登记 ${count} 个渠道产品` }
    : { ...base, state: 'missing', text: '还没登记渠道产品', gap: '缺渠道产品' };
}

function draftAsRecord(d: PublicationDraftRecord): SupplierAgreementRecord {
  return {
    objectId: d.objectId,
    version: d.version,
    status: d.status,
    scope: d.scope,
    effectiveStartsAt: d.effectiveStartsAt,
    effectiveEndsAt: d.effectiveEndsAt,
    publishedAt: d.submittedAt,
    contentRegistered: !!d.supplierSummary,
    ...d.supplierSummary,
  };
}

const draftState = (d: PublicationDraftRecord) => (d.returnReason ? '已退回' : d.status === 'APPROVED' ? '待发布' : '待审批');

export function supplyNetworkOf(registers: SupplyRegisters, now: number): SupplyNetwork {
  const { directory } = registers;
  const parties = new Map(directory.parties.map((p) => [p.partyId, p]));
  const stopped = (item: { deactivatedAt?: string } | undefined) => !!item?.deactivatedAt && Date.parse(item.deactivatedAt) <= now;
  // 能不能签约与协议表单同一个判法，免得这里给了入口、那边却选不出这家主体。
  const signing = new Set(agreementChoices(directory, now, now, '').companies.map((e) => e.legalEntityId));
  const companies = directory.entities
    .filter((e) => !stopped(e) || registers.agreements.some((r) => r.legalEntity === e.legalEntityId))
    .map((e) => companyOf(e, parties, signing.has(e.legalEntityId) ? '' : stopped(e) || stopped(parties.get(e.partyId)) ? '已停用' : '还没生效'))
    .sort((a, b) => a.entityId.localeCompare(b.entityId, 'en', { numeric: true }));

  const cooperations = new Map<string, Cooperation>();
  for (const company of companies) {
    const qualified = new Set(agreementChoices(directory, now, now, company.entityId).suppliers.map((p) => p.partyId));
    const holders = new Set([
      ...directory.relations.filter((r) => r.counterpartyId === company.partyId && purchasingRoles.includes(r.role)).map((r) => r.holderId),
      ...registers.agreements.filter((r) => r.legalEntity === company.entityId && r.supplier).map((r) => r.supplier!),
      ...registers.drafts.filter((d) => d.supplierSummary?.legalEntity === company.entityId).map((d) => d.supplierSummary!.supplier),
    ]);
    for (const holder of holders)
      if (holder !== company.partyId)
        cooperations.set(pairKey(holder, company.entityId), cooperationOf(holder, company, registers, now, qualified.has(holder)));
  }

  const units = new Map<string, SupplyUnit>();
  for (const party of directory.parties) units.set(party.partyId, { partyId: party.partyId, name: party.partyName, short: shortName(party) ?? party.partyId, party, closed: stopped(party) });

  // 同一版既已发布又有审批稿的，以已发布的那份为准，审批稿挂在它名下，不另成一行。
  const versionKey = (r: { objectId: string; version: string }) => r.objectId + '@' + r.version;
  const pending = new Map(registers.drafts.map((d) => [versionKey(d), d]));
  const published = new Set(registers.agreements.map(versionKey));
  const drafts = registers.drafts.filter((d) => !published.has(versionKey(d)));
  const versions = new Map<string, SupplierAgreementRecord[]>();
  for (const r of registers.agreements) versions.set(r.objectId, [...(versions.get(r.objectId) ?? []), r]);
  const later = (r: SupplierAgreementRecord) =>
    (versions.get(r.objectId) ?? []).filter((o) => Date.parse(agreementStart(o)) > Date.parse(agreementStart(r)) && agreementState(o, now) !== '已终止');
  const node = (record: SupplierAgreementRecord, draft?: PublicationDraftRecord, stray?: PublicationDraftRecord): SupplyAgreement => {
    const following = draft ? [] : later(record);
    // 后续版本只有发布了才算接上；还在审批的不解除到期提醒。
    const renewed = following.some((o) => ['已生效', '待生效'].includes(agreementState(o, now)));
    const own = draft ? draftState(draft) : agreementState(record, now);
    const due = !draft && !renewed && agreementDue(record, now);
    const plans = planRefs(record);
    const head = {
      key: versionKey(record),
      record,
      draft,
      stray,
      name: record.profile?.name || record.objectId,
      companyId: record.legalEntity ?? '',
      supplierId: record.supplier ?? '',
      services: orderedServiceCategories(record.profile?.services ?? []),
      state: own,
      due,
      lapsed: own === '已到期' && !following.length,
      ended: own === '已终止' || own === '已替代' || (own === '已到期' && following.length > 0),
      startsAt: agreementStart(record),
      endsAt: termination(record)?.at ?? agreementEnd(record),
      plans,
      planNotes: planNotesOf(record, plans, registers.cards, now),
    };
    const cooperation = cooperations.get(pairKey(head.supplierId, head.companyId)) ?? { supplierId: head.supplierId, companyId: head.companyId, state: 'NONE' as const };
    const steps = [
      cooperationStep(cooperation),
      agreementStep(head),
      evidenceStep(head),
      pricingStep(head),
      ...(head.services.includes('CHANNEL_PROVIDER') ? [channelStep(head.supplierId, registers.channels, now)] : []),
    ];
    return { ...head, steps };
  };
  const agreements = [...registers.agreements.map((r) => node(r, undefined, pending.get(versionKey(r)))), ...drafts.map((d) => node(draftAsRecord(d), d))];
  return { companies, units, agreements, cooperations, scopes: registers.scopes };
}

/** 列表格与分组汇总用的结论：差哪几样、齐没齐。没核到的不算齐，也不说缺。 */
export function readinessOf(steps: readonly ReadyStep[]): { state: 'ready' | 'missing' | 'unread'; text: string } {
  const gaps = steps.flatMap((s) => (s.gap ? [s.gap] : []));
  if (gaps.length) return { state: 'missing', text: gaps.slice(0, 2).join('、') + (gaps.length > 2 ? ` 等 ${gaps.length} 项` : '') };
  const unread = steps.filter((s) => s.state === 'unread');
  return unread.length ? { state: 'unread', text: unread.map((s) => s.label).join('、') + '没核对' } : { state: 'ready', text: '已齐' };
}

export const agreementStateWord = (a: Pick<SupplyAgreement, 'state' | 'due'>) => (a.due ? '即将到期' : a.state);
/** 小卡片第二行：到哪天为止，不是正常在用的再说一句。日期在前——卡片窄的时候截掉的是后面那几个字，前面的图标和提示还说着。 */
export function untilText(a: Pick<SupplyAgreement, 'state' | 'due' | 'lapsed' | 'draft' | 'startsAt' | 'endsAt'>): string {
  const day = (at?: string) => endLabel(at).slice(0, 10);
  const end = a.endsAt ? '至 ' + day(a.endsAt) : '长期有效';
  if (a.draft) return a.state + ' · ' + end;
  if (a.lapsed) return day(a.endsAt) + ' 已到期';
  if (a.due) return end + ' 即将到期';
  if (a.state === '待生效') return startLabel(a.startsAt).slice(0, 10) + ' 起生效';
  return a.state === '已生效' ? end : a.state + ' · ' + end;
}
/** 离截止还有几天，今天算一天；长期有效的没有。 */
export const daysLeft = (a: Pick<SupplyAgreement, 'endsAt'>, now: number) => (a.endsAt ? Math.ceil((Date.parse(a.endsAt) - now) / 86400000) : null);
export const companyById = (network: SupplyNetwork, companyId: string) => network.companies.find((c) => c.entityId === companyId);
export const serviceName = (code: string) => (code ? labelOf(partyServiceCategoryLabels, code) : '未写明服务');
export const unitName = (network: SupplyNetwork, partyId: string) => network.units.get(partyId)?.short ?? partyId;
export const cooperationBetween = (network: SupplyNetwork, supplierId: string, companyId: string): Cooperation =>
  network.cooperations.get(pairKey(supplierId, companyId)) ?? { supplierId, companyId, state: 'NONE' };

// ── 能不能办 ────────────────────────────────────────────────
// 菜单、右栏、快捷键与拖放都问这几个，一处放行另一处拦下的话，人不知道该信哪个。

/** 这一对可以新建一段合作：双方都在用，眼下没有在用、待开始或待确认的合作。 */
export const mayCooperate = (network: SupplyNetwork, supplierId: string, company: SupplyCompany) =>
  !company.closed && company.partyId !== supplierId && !network.units.get(supplierId)?.closed && ['NONE', 'ENDED'].includes(cooperationBetween(network, supplierId, company.entityId).state);
export const mayDraft = (network: SupplyNetwork, supplierId: string, company: SupplyCompany) =>
  !company.closed && ['EFFECTIVE', 'SCHEDULED'].includes(cooperationBetween(network, supplierId, company.entityId).state);

/** 不能建立合作的缘由；空串是可以。 */
export function cooperateIssue(network: SupplyNetwork, parties: { supplierId?: string; companyId?: string }): string {
  const company = parties.companyId ? companyById(network, parties.companyId) : undefined;
  if (company?.closed) return `${company.short} ${company.closed}，不能建立合作`;
  return parties.supplierId && network.units.get(parties.supplierId)?.closed ? `${unitName(network, parties.supplierId)} 已停用，不能建立合作` : '';
}

/** 不能起草协议的缘由；空串是可以。供应商在哪家主体下能签都算能。 */
export function draftIssue(network: SupplyNetwork, parties: { supplierId?: string; companyId?: string }): string {
  const { supplierId } = parties;
  const company = parties.companyId ? companyById(network, parties.companyId) : undefined;
  if (!supplierId && company?.closed) return `${company.short} ${company.closed}，不能起草协议`;
  const able = supplierId
    ? network.companies.some((c) => mayDraft(network, supplierId, c))
    : !company || [...network.cooperations.values()].some((c) => c.companyId === company.entityId && mayDraft(network, c.supplierId, company));
  return able ? '' : '先建立合作关系，才能起草协议';
}

/** 合作是这一天之内才开始或还没开始的，答它的起始时刻：协议早于它生效的话，协议表单认不出这家供应商。早就开始的答空串。 */
export function recentCooperationStart(network: SupplyNetwork, supplierId: string, companyId: string, now: number): string {
  const start = cooperationBetween(network, supplierId, companyId).relationship?.effectiveStartsAt ?? '';
  return Date.parse(start) > now - 86400000 ? start : '';
}

// ── 等人办的事 ──────────────────────────────────────────────

export const supplyTasks = ['review', 'stray', 'lapsed', 'due', 'cooperation', 'evidence', 'pricing', 'channel'] as const;
export type SupplyTask = (typeof supplyTasks)[number];
export const isSupplyTask = (value: string): value is SupplyTask => (supplyTasks as readonly string[]).includes(value);

const stepMissing = (a: SupplyAgreement, key: ReadyStepKey) => a.steps.some((s) => s.key === key && s.state === 'missing');
const running = (a: SupplyAgreement) => !a.draft && !a.ended && !a.lapsed;

export function agreementHasTask(network: SupplyNetwork, a: SupplyAgreement, task: SupplyTask): boolean {
  // 结束了的旧版挂着审批稿，照样挡着后面那一版续签。
  if (task === 'stray') return !!a.stray;
  if (a.ended) return false;
  if (task === 'review') return !!a.draft;
  if (task === 'lapsed') return a.lapsed;
  if (task === 'due') return a.due;
  if (task === 'cooperation') return cooperationBetween(network, a.supplierId, a.companyId).state === 'CANDIDATE';
  return running(a) && stepMissing(a, task);
}

const taskText: Record<SupplyTask, (count: number) => string> = {
  review: (n) => `${n} 份协议在走审批`,
  stray: (n) => `${n} 份已发布的协议还有没办结的审批稿`,
  lapsed: (n) => `${n} 份协议已到期，还没续签`,
  due: (n) => `${n} 份协议即将到期`,
  cooperation: (n) => `${n} 段合作还没确认`,
  evidence: (n) => `${n} 份协议没登记签署凭证`,
  pricing: (n) => `${n} 份协议的采购价格表没配好`,
  channel: (n) => `${n} 家渠道商还没登记渠道产品`,
};

/** 有事才列；数是该去办的件数——合作按段数，渠道产品按家数，其余按份数。 */
export function supplyTaskList(network: SupplyNetwork, companyId: string): { task: SupplyTask; count: number; text: string }[] {
  const scoped = network.agreements.filter((a) => !companyId || a.companyId === companyId);
  return supplyTasks.flatMap((task) => {
    const hits = scoped.filter((a) => agreementHasTask(network, a, task));
    const count =
      task === 'cooperation'
        ? [...network.cooperations.values()].filter((c) => c.state === 'CANDIDATE' && (!companyId || c.companyId === companyId)).length
        : task === 'channel'
          ? new Set(hits.map((a) => a.supplierId)).size
          : hits.length;
    return count ? [{ task, count, text: taskText[task](count) }] : [];
  });
}

// ── 拖放 ────────────────────────────────────────────────────

export type SupplyDragSource =
  | { kind: 'supplier'; id: string; from: string }
  | { kind: 'agreement'; id: string; from: string }
  | { kind: 'company'; id: string; from: string };

/** 放到哪：一家签约主体；服务覆盖里还带着是哪个环节，空串是「未写明服务」那一行。 */
export interface SupplyPlace {
  companyId: string;
  service?: string;
  /** 关系图里的一家供应商。 */
  supplierId?: string;
  /** 关系图里协议那一列，companyId 是正筛着的主体，没筛是空串。 */
  drafting?: boolean;
}

/** 带 service 的是冲着某个环节去的：起草时先勾上这项服务，合作办完回到那一格接着办。没说齐双方的，缺的那一方在表单里选。 */
export type SupplyAction =
  | { kind: 'cooperate'; supplierId?: string; companyId?: string; service?: string }
  | { kind: 'confirm'; supplierId: string; companyId: string; service?: string }
  | { kind: 'draft'; supplierId?: string; companyId?: string; service?: string }
  | { kind: 'copy'; key: string; companyId: string };

export interface DropVerdict {
  /** go：放下就办；first：放得下，但要先办前一步，或那里已经有一份；no：放不了。 */
  tone: 'go' | 'first' | 'no';
  text: string;
  action?: SupplyAction;
}

/**
 * 拖到一家签约主体上会怎样。放在原来那家主体里答 null——手一抖松开不该弹出一张表单。放下只打开填好双方的表单，不直接写册。
 * 起草协议要求双方已有在用的合作（agreementChoices 的口径），所以还没合作的先登合作，待确认的先确认。
 *
 * 带 service 是放进服务覆盖的一格。协议买什么服务写在条款里，换一格不等于改条款，所以只认它自己那几行。
 */
export function dropVerdict(network: SupplyNetwork, source: SupplyDragSource, companyId: string, service?: string): DropVerdict | null {
  const agreement = source.kind === 'agreement' ? network.agreements.find((a) => a.key === source.id) : undefined;
  if (source.kind === 'agreement' && !agreement) return null;
  if (agreement && service !== undefined && !(agreement.services.length ? agreement.services : ['']).includes(service))
    return {
      tone: 'no',
      text: companyId !== agreement.companyId ? `这份协议${agreement.services.length ? '买的是' + serviceNames(agreement.services) : serviceName('')}，放到那一行` : agreement.draft ? '还在审批，服务要在审批稿里改' : '买什么服务写在条款里，要改请发一版新条款',
    };
  if (companyId === source.from) return null;
  const company = companyById(network, companyId);
  if (!company) return null;
  if (company.closed) return { tone: 'no', text: `${company.short} ${company.closed}` };
  if (agreement?.draft) return { tone: 'no', text: '还在审批，发布后才能照着起草' };
  if (agreement && !agreement.record.contentRegistered) return { tone: 'no', text: '这份协议没有登记条款，照不了' };
  const supplierId = agreement?.supplierId ?? (source.kind === 'company' ? (companyById(network, source.id)?.partyId ?? '') : source.id);
  if (!supplierId || supplierId === company.partyId) return { tone: 'no', text: '同一家单位不能和自己合作' };
  const supplier = unitName(network, supplierId);
  const { state } = cooperationBetween(network, supplierId, companyId);
  const parties = { supplierId, companyId, ...(service ? { service } : {}) };
  if (state === 'CANDIDATE') return { tone: 'first', text: `和 ${company.short} 的合作还没确认，先去确认`, action: { kind: 'confirm', ...parties } };
  if (state === 'EFFECTIVE' || state === 'SCHEDULED') {
    if (agreement) return { tone: 'go', text: `照 ${agreement.record.objectId} 为 ${company.short} 起草一份`, action: { kind: 'copy', key: agreement.key, companyId } };
    if (!service) return { tone: 'go', text: `为 ${company.short} 起草 ${supplier} 的协议`, action: { kind: 'draft', ...parties } };
    const own = network.agreements.find((a) => !a.ended && a.supplierId === supplierId && a.companyId === companyId && a.services.includes(service));
    if (own) return { tone: 'first', text: `已有${serviceName(service)}协议 ${own.record.objectId}，放下会再起草一份`, action: { kind: 'draft', ...parties } };
    const registered = network.units.get(supplierId)?.party?.serviceCategories?.includes(service);
    return { tone: 'go', text: `为 ${company.short} 起草${serviceName(service)}协议` + (registered ? '' : '。它没登记过这项服务'), action: { kind: 'draft', ...parties } };
  }
  const issue = cooperateIssue(network, { supplierId });
  if (issue) return { tone: 'no', text: issue };
  return agreement || service
    ? { tone: 'first', text: `${supplier} 还没和 ${company.short} 合作，先建立合作`, action: { kind: 'cooperate', ...parties } }
    : { tone: 'go', text: `建立合作：${supplier} → ${company.short}`, action: { kind: 'cooperate', ...parties } };
}

/** 放到协议那一列会怎样。主体没筛定时，这家供应商只和一家主体能签就替人填上，不止一家留给表单选。 */
function draftVerdict(network: SupplyNetwork, source: SupplyDragSource, companyId: string): DropVerdict | null {
  if (source.kind === 'agreement') return null;
  if (source.kind === 'company') {
    const company = companyById(network, source.id);
    if (!company) return null;
    if (company.closed) return { tone: 'no', text: `${company.short} ${company.closed}` };
    return draftIssue(network, { companyId: source.id })
      ? { tone: 'first', text: `${company.short} 还没有能签约的供应商，先建立合作`, action: { kind: 'cooperate', companyId: source.id } }
      : { tone: 'go', text: `为 ${company.short} 起草协议`, action: { kind: 'draft', companyId: source.id } };
  }
  const supplierId = source.id;
  const supplier = unitName(network, supplierId);
  const buyers = network.companies.filter((c) => !companyId || c.entityId === companyId);
  const able = buyers.filter((c) => mayDraft(network, supplierId, c));
  if (able.length)
    return {
      tone: 'go',
      text: able.length > 1 ? `起草 ${supplier} 的协议` : `为 ${able[0].short} 起草 ${supplier} 的协议`,
      action: { kind: 'draft', supplierId, ...(able.length > 1 ? {} : { companyId: able[0].entityId }) },
    };
  const waiting = buyers.find((c) => !c.closed && cooperationBetween(network, supplierId, c.entityId).state === 'CANDIDATE');
  if (waiting) return { tone: 'first', text: `和 ${waiting.short} 的合作还没确认，先去确认`, action: { kind: 'confirm', supplierId, companyId: waiting.entityId } };
  const issue = cooperateIssue(network, { supplierId, companyId: companyId || undefined });
  if (issue) return { tone: 'no', text: issue };
  return { tone: 'first', text: `${supplier} 还没有合作关系，先建立合作`, action: { kind: 'cooperate', supplierId, ...(companyId ? { companyId } : {}) } };
}

/** 一次拖放的结论，各视图的落点都从这里问。主体拉到供应商与供应商拉到主体是同一件事；别的拉到供应商身上多半是路过，不出声。 */
export function placeVerdict(network: SupplyNetwork, source: SupplyDragSource, place: SupplyPlace): DropVerdict | null {
  if (place.drafting) return draftVerdict(network, source, place.companyId);
  if (place.supplierId === undefined) return dropVerdict(network, source, place.companyId, place.service);
  return source.kind === 'company' ? dropVerdict(network, { kind: 'supplier', id: place.supplierId, from: '' }, source.id) : null;
}

// ── 检索 ────────────────────────────────────────────────────

const words = (...parts: (string | undefined)[]) => parts.filter(Boolean).join('\n').toLowerCase();
export function unitWords(network: SupplyNetwork, partyId: string): string {
  const unit = network.units.get(partyId);
  return words(partyId, unit?.name, unit?.short, unit?.party?.directory?.englishName);
}
export function companyWords(network: SupplyNetwork, companyId: string): string {
  const company = companyById(network, companyId);
  return words(companyId, company?.name, company?.short, company?.party?.directory?.englishName);
}
/** 每敲一个字都要过一遍全部协议，拼好的留着用。协议对象随名册重读而换新，不会拿到旧的。 */
const searchable = new WeakMap<SupplyAgreement, string>();
export function agreementWords(network: SupplyNetwork, a: SupplyAgreement): string {
  const known = searchable.get(a);
  if (known !== undefined) return known;
  const scope = a.record.agreementScope ?? a.record.scope;
  const text = words(
    a.key,
    a.name,
    a.record.profile?.contractNumber,
    serviceNames(a.services),
    scope,
    network.scopes.get(scope),
    agreementStateWord(a),
    endLabel(a.endsAt),
    ...a.plans,
    unitWords(network, a.supplierId),
    companyWords(network, a.companyId),
  );
  searchable.set(a, text);
  return text;
}
