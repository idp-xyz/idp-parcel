import type { PartyRelationshipRecord } from './api';
import type { PartyRelationshipDraft } from './party-relationship-form';
import { authorizedDeliveringPartyRole } from './authorized-delivery-scope';
import { instant } from './party-create';

export const cooperationCategories = { DIRECT: '直接合作', INTERNAL: '内部合作', DELIVERY: '代送授权', LEGACY: '历史外部关系' };
type CooperationCategory = keyof typeof cooperationCategories;
export function cooperationCategory(r: Pick<PartyRelationshipRecord, 'category' | 'role'>): CooperationCategory {
  return r.role === authorizedDeliveringPartyRole ? 'DELIVERY' : (r.category ?? 'DIRECT');
}
export function ordinaryCooperation(r: Pick<PartyRelationshipRecord, 'category' | 'role'>) {
  const kind = cooperationCategory(r);
  return kind === 'DIRECT' || kind === 'INTERNAL';
}
/** 同一对单位已经有的同角色合作，范围写得不同，所以不算重叠：再登一段是允许的，但多半是没看到已有的那一段。 */
export function sameRoleCooperations(r: PartyRelationshipDraft, rows: readonly PartyRelationshipRecord[]) {
  return rows.filter(
    (row) =>
      ordinaryCooperation(row) &&
      ['CANDIDATE', 'EFFECTIVE'].includes(row.status) &&
      row.holderId === r.holder &&
      row.counterpartyId === r.counterparty &&
      row.role === r.role &&
      row.scope.trim() !== r.scope.trim(),
  );
}
export function existingCooperation(r: PartyRelationshipDraft, rows: readonly PartyRelationshipRecord[], zone: string) {
  const start = instant(r.effectiveStartsAt, zone);
  const end = r.effectiveEndsAt ? instant(r.effectiveEndsAt, zone) : Infinity;
  return rows.find(
    (row) =>
      ordinaryCooperation(row) &&
      ['CANDIDATE', 'EFFECTIVE'].includes(row.status) &&
      row.holderId === r.holder &&
      row.counterpartyId === r.counterparty &&
      row.role === r.role &&
      row.scope.trim() === r.scope.trim() &&
      Date.parse(row.effectiveStartsAt) < end &&
      (!row.effectiveEndsAt || Date.parse(row.effectiveEndsAt) > start),
  );
}
