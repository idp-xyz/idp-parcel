import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { existingCooperation, cooperationCategory, sameRoleCooperations } from './cooperation';
import { emptyPartyRelationshipDraft, partyRelationshipAmendable } from './party-relationship-form';
import type { PartyRelationshipRecord } from './api';

test('历史外部关系禁止改版，代送授权自成一类', () => {
  equal(partyRelationshipAmendable({ status: 'EFFECTIVE', category: 'LEGACY' }), false);
  equal(cooperationCategory({ role: 'AUTHORIZED_DELIVERING_PARTY' }), 'DELIVERY');
});
test('同一对单位相同角色与范围存在时间重叠时提示已有关系，允许相邻区间、不同范围和已撤销关系', () => {
  const d = {
    ...emptyPartyRelationshipDraft(),
    holder: 'A',
    counterparty: 'B',
    role: 'CUSTOMER',
    scope: 'SYN',
    effectiveStartsAt: '2026-04-01T00:00:00',
  };
  const row: PartyRelationshipRecord = {
    tenantId: 'SYN',
    relationshipId: 'SYN-01',
    revision: 1,
    holderId: 'A',
    counterpartyId: 'B',
    role: d.role,
    scope: d.scope,
    basis: 'SYN',
    holderNameKnown: false,
    counterpartyNameKnown: false,
    status: 'CANDIDATE',
    effectiveStartsAt: '2026-03-01T00:00:00Z',
    registeredAt: '2026-03-01T00:00:00Z',
  };
  equal(existingCooperation(d, [row], 'UTC'), row);
  for (const patch of [
    { status: 'REVOKED' },
    { role: 'SUPPLIER' },
    { scope: 'SYN2' },
    { counterpartyId: 'C' },
    { effectiveEndsAt: '2026-04-01T00:00:00Z' },
  ])
    equal(existingCooperation(d, [{ ...row, ...patch }], 'UTC'), undefined);
  // 范围不同的同角色合作不拦，只提醒；范围一样的由上面那条拦，已撤销的与别的角色都不提。
  equal(sameRoleCooperations(d, [{ ...row, scope: 'SYN2' }]).length, 1);
  for (const patch of [{}, { scope: 'SYN2', status: 'REVOKED' }, { scope: 'SYN2', role: 'SUPPLIER' }, { scope: 'SYN2', counterpartyId: 'C' }])
    equal(sameRoleCooperations(d, [{ ...row, ...patch }]).length, 0);
});
