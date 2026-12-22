import { liabilityKey, chargeSummary, planRefs } from './agreement-terms';

import type { BusinessPartyRecord, GroupLegalEntityRecord, PartyRelationshipRecord, SupplierAgreementRecord } from './api';
import type { PriceCardRecord } from '../pricing/api';
import type { PublicationDraftRecord, SupplierAgreementBodyPayload } from './publication-draft-api';
import { labelOf, partyServiceCategoryLabels } from './presentation';
import { emptyChargeConditionChoices, type ChargeConditionChoices } from './charge-conditions';
import { localClock } from './agreement-period';
import { currentDisplayTimeZone } from '../moment';
import { supplierAgreementDraftFromRecord, type SupplierAgreementDraft } from './supplier-agreement-form';

export interface AgreementDocument {
  kind: 'CONTRACT' | 'ADDENDUM' | 'QUOTE';
  fileName: string;
  sha256: string;
  libraryIndex: string;
}
export interface AgreementProfile {
  name: string;
  contractNumber?: string;
  services: string[];
  reminderDays: number;
  documents?: AgreementDocument[];
}
export type AgreementEvent = { action: string; actor: string; at: string; reason?: string };
export const newProfile = (): AgreementProfile => ({ name: '', services: [], reminderDays: 30 });
export const attachmentLabels = { CONTRACT: '协议原件', ADDENDUM: '补充协议', QUOTE: '报价单' };
export const serviceNames = (items: string[] = []) => items.map((code) => labelOf(partyServiceCategoryLabels, code)).join('、');
export const agreementTemplates = [
  { name: '干线运输', service: 'AIR_LINEHAUL', charge: 'ACTUAL_FULFILLMENT', unit: 'PER_SEGMENT' },
  { name: '报关清关', service: 'CUSTOMS_BROKERAGE', charge: 'CUSTOMS_CLEARANCE', unit: 'PER_DECLARATION' },
  { name: '仓储服务', service: 'WAREHOUSING', charge: '', unit: '' },
  { name: '末端派送', service: 'LAST_MILE', charge: 'ACTUAL_FULFILLMENT', unit: 'PER_PIECE' },
];
export function applyTemplate(t: (typeof agreementTemplates)[number], profile: AgreementProfile) {
  const chargeConditions: ChargeConditionChoices = emptyChargeConditionChoices();
  if (t.charge) chargeConditions[t.charge] = t.unit;
  return { profile: { ...profile, name: profile.name || t.name + '协议', services: [t.service] }, chargeConditions };
}
export interface AgreementDirectory {
  parties: BusinessPartyRecord[];
  entities: GroupLegalEntityRecord[];
  relations: PartyRelationshipRecord[];
}
type Identity = { effectiveFrom: string; deactivatedAt?: string };
const active = (item: Identity | undefined, start: number, now: number) =>
  !!item && Date.parse(item.effectiveFrom) <= start && (!item.deactivatedAt || Date.parse(item.deactivatedAt) > Math.max(start, now));

// 以公司对应的参与方为相对方。不同公司、反向关系和未确认候选都不能作为签约依据。
export function agreementChoices(d: AgreementDirectory, start: number, now: number, entity: string) {
  const units = new Map(d.parties.map((p) => [p.partyId, p]));
  const companies = d.entities.filter((e) => active(e, start, now) && active(units.get(e.partyId), start, now));
  const company = companies.find((e) => e.legalEntityId === entity);
  const matches = (at: number) =>
    d.relations.filter(
      (r) =>
        company &&
        r.counterpartyId === company.partyId &&
        r.holderId !== company.partyId &&
        ['SUPPLIER', 'CARRIER_AGENT'].includes(r.role) &&
        (r.status === 'EFFECTIVE' || (['EXPIRED', 'REVOKED', 'SUPERSEDED'].includes(r.status) && !!r.endedAt)) &&
        Date.parse(r.effectiveStartsAt) <= at &&
        (!r.effectiveEndsAt || Date.parse(r.effectiveEndsAt) > at) &&
        (!r.endedAt || Date.parse(r.endedAt) > at),
    );
  const initial = new Set(matches(start).map((r) => r.holderId));
  const relations = matches(Math.max(now, start)).filter((r) => initial.has(r.holderId));
  const holders = new Set(relations.map((r) => r.holderId));
  const suppliers = d.parties.filter((p) => holders.has(p.partyId) && active(p, start, now));
  return { companies, suppliers, relations };
}

export function checkPlan(ref: string, scope: string, at: number, cards: PriceCardRecord[] | null) {
  if (!/^[^\s@]+(@[^\s@]+)?$/u.test(ref)) return '请填写方案编号或方案编号@版本';
  if (!cards) return '待核对';
  const [id, pin] = ref.split('@');
  const plans = cards.filter((c) => c.planId === id);
  if (!plans.length) return '待配置价格表';
  const versions = plans.filter((c) => !pin || c.planVersion === pin);
  if (!versions.length) return '指定版本不存在';
  const buy = versions.filter((c) => c.direction === 'BUY');
  if (!buy.length) return '请改选采购价格表';
  const matched = buy.filter((c) => c.scope === scope);
  if (!matched.length) return '价格表与协议范围不一致';
  const ready = matched.filter(
    (c) =>
      !c.retiredAt &&
      Date.parse(c.effectiveFrom) <= at &&
      (!c.selectionEndsAt || Date.parse(c.selectionEndsAt) > at) &&
      (!c.effectiveTo || Date.parse(c.effectiveTo) > at),
  );
  return !ready.length ? '价格表已停用或不在有效期' : ready.length > 1 ? '存在重叠版本，请指定价格表版本' : '';
}
export function agreementEnd(r: SupplierAgreementRecord) {
  return [r.selectionEndsAt, r.agreementEffectiveEndsAt, r.effectiveEndsAt]
    .filter((s): s is string => !!s)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
}
export function agreementStart(r: SupplierAgreementRecord) {
  return r.agreementEffectiveStartsAt && Date.parse(r.agreementEffectiveStartsAt) > Date.parse(r.effectiveStartsAt)
    ? r.agreementEffectiveStartsAt
    : r.effectiveStartsAt;
}
export const termination = (r: SupplierAgreementRecord) => r.events?.find((e) => e.action === 'TERMINATED');
export function agreementState(r: SupplierAgreementRecord, now: number) {
  if (termination(r)) return '已终止';
  if (r.retiredAt || r.status === 'RETIRED' || r.status === 'SUPERSEDED') return '已替代';
  const end = agreementEnd(r);
  if (r.status === 'EXPIRED' || (end && Date.parse(end) <= now)) return '已到期';
  if (r.status === 'PUBLISHED' || Date.parse(agreementStart(r)) > now) return '待生效';
  if (r.status !== 'EFFECTIVE') return '待核对';
  return '已生效';
}
export function agreementDue(r: SupplierAgreementRecord, now: number) {
  const end = agreementEnd(r);
  const days = r.profile?.reminderDays ?? 30;
  return !!end && days > 0 && agreementState(r, now) === '已生效' && Date.parse(end) - now <= days * 86400000;
}
/** 只说了编号时看哪一版：在用的优先，其次最近发布的。 */
export function versionToOpen(records: readonly SupplierAgreementRecord[], objectId: string, now: number): SupplierAgreementRecord | undefined {
  const versions = records.filter((r) => r.objectId === objectId).sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return versions.find((r) => agreementState(r, now) === '已生效') ?? versions[0];
}
export function agreementReadyToRenew(r: SupplierAgreementRecord, now: number) {
  return r.contentRegistered && ['已生效', '已到期'].includes(agreementState(r, now)) && !r.selectionEndsAt;
}
export function billingReadiness(r: SupplierAgreementRecord) {
  const conditions = r.chargeConditions ?? [];
  if (!conditions.length) return chargeSummary(r);
  return conditions.some((c) => c.charged) ? '已约定自动计费' : '已选项目不计费';
}
export function agreementPricing(r: SupplierAgreementRecord, cards: PriceCardRecord[] | null, now: number, qualified?: boolean) {
  if (agreementState(r, now) !== '已生效') return '未生效或已结束';
  if (!r.contentRegistered || !r.purchasePlan) return '缺少采购条款';
  if (qualified === false) return '供应关系失效';
  if (qualified === undefined) return '资格待核对';
  const notes = planRefs(r).map((ref) => checkPlan(ref, r.agreementScope ?? r.scope, now, cards));
  const invalid = notes.find((n) => n && n !== '待配置价格表');
  if (invalid) return invalid;
  if (notes.some(Boolean)) return '待配置价格表';
  if (!r.chargeConditions?.length)
    return r.profile?.services.length === 1 && r.profile.services[0] === 'WAREHOUSING' ? '按仓储清单核对' : '未约定计费';
  return r.chargeConditions.some((c) => c.charged) ? '已配置计价条件' : '已选项目不计费';
}
function timestamp(value?: string) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : value;
}
export function agreementFacts(r: SupplierAgreementRecord) {
  return {
    协议名称: r.profile?.name,
    外部合同号: r.profile?.contractNumber || undefined,
    签约主体: r.legalEntity,
    供应商: r.supplier,
    采购服务: serviceNames(r.profile?.services.slice().sort()),
    适用范围: r.agreementScope ?? r.scope,
    生效时间: timestamp(r.agreementEffectiveStartsAt ?? r.effectiveStartsAt),
    截止时间: timestamp(r.agreementEffectiveStartsAt ? r.agreementEffectiveEndsAt : r.effectiveEndsAt),
    采购价格表: [r.purchasePlan, ...(r.additionalPurchasePlans ?? [])].join('、'),
    计费条件: chargeSummary({ chargeConditions: r.chargeConditions?.slice().sort((a, b) => a.reason.localeCompare(b.reason)) }),
    责任与索赔条款: liabilityKey(r.liability),
    提醒天数: String(r.profile?.reminderDays ?? 30),
    凭证附件: (r.profile?.documents ?? [])
      ?.map((d) => attachmentLabels[d.kind] + ' · ' + d.fileName + ' · ' + d.libraryIndex + ' · ' + d.sha256)
      .sort()
      .join('、'),
  };
}

export function draftRecord(d: PublicationDraftRecord): SupplierAgreementRecord | null {
  const body = (d.content as { supplierAgreement?: SupplierAgreementBodyPayload } | undefined)?.supplierAgreement;
  if (!body || !d.readable) return null;
  return { ...body, objectId: d.objectId, version: d.version, status: d.status, publishedAt: '', contentRegistered: true };
}
export function revisedDraft(r: SupplierAgreementRecord): SupplierAgreementDraft {
  const zone = currentDisplayTimeZone();
  return {
    ...supplierAgreementDraftFromRecord(r),
    profile: r.profile,
    version: r.version,
    effectiveStartsAt: localClock(r.effectiveStartsAt, zone),
    effectiveEndsAt: r.effectiveEndsAt ? localClock(r.effectiveEndsAt, zone) : '',
  };
}
