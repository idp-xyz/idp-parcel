import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { GroupLegalEntityRecord, LegalEntityProfileRevisionRecord } from './api';
import { companySummary, lastCompanyChange, matchesCompanyTask } from './company-directory';
import type { ProfileStatusCell } from './legal-entity-references';

const today = '2026-11-01';
const row: GroupLegalEntityRecord = {
  tenantId: 'SYN-T', legalEntityId: 'SYN-L', partyId: 'SYN-P', partyNameKnown: true,
  status: 'EFFECTIVE', kind: 'RESPONSIBLE_LEGAL_ENTITY', registeredAt: today, effectiveFrom: today,
  identityLayerRegistered: true, basis: 'SYN', revision: 1,
};
const profile: LegalEntityProfileRevisionRecord = {
  tenantId: row.tenantId, legalEntityId: row.legalEntityId, registeredAt: today, revision: 2,
  basis: 'SYN', effectiveFrom: today, registeredAddress: { country: 'CN', lines: ['SYN'] },
  invoicingRegistered: true, invoiceTitle: 'SYN', contacts: [{ name: 'SYN', phone: '001' }],
  representative: { kind: 'LEGAL_REPRESENTATIVE', name: 'SYN' }, taxRegistrationNumbers: [],
};
const ready: ProfileStatusCell = {
  kind: 'status', effectiveRevision: 2, status: { label: '可开票', tone: 'good', description: '' },
};

test('可开票也可以缺收款账户，维护建议与开票待补各自判断', () => {
  const s = companySummary(ready, profile, today);
  equal(matchesCompanyTask('bank', row, s), true);
  equal(matchesCompanyTask('invoice', row, s), false);
  equal(matchesCompanyTask('maintenance', row, s), true);
  equal(s.notes[0].kind, 'bank');
  equal(s.maintenance, '待完善');
  const account = { holderName: 'SYN', bankName: 'SYN', accountNumber: '0001', currency: 'USD' };
  const complete = companySummary(ready, { ...profile, bankAccounts: [account, account, { ...account, currency: 'CNY' }] }, today);
  equal(complete.bankCount, 3);
  deepEqual(complete.currencies, ['CNY', 'USD']);
  equal(complete.count, 0);
});

test('无资料版本、读取中、读取失败和版本不对应时不误报缺少收款账户', () => {
  const statuses: ProfileStatusCell[] = [
    { kind: 'pending' }, { kind: 'unavailable' }, { ...ready, effectiveRevision: undefined }, { ...ready, effectiveRevision: 3 },
  ];
  for (const cell of statuses) {
    const summary = companySummary(cell, profile, today);
    equal(summary.profile, undefined);
    equal(matchesCompanyTask('bank', row, summary), false);
    equal(matchesCompanyTask('maintenance', row, summary), false);
  }
  const missing = companySummary({ ...ready, effectiveRevision: undefined, needsInvoice: true }, undefined, today);
  equal(missing.count, 1);
  equal(matchesCompanyTask('invoice', row, missing), true);
});

test('过期优先于临期，到期当天仍属临期，保留原证照编辑位置', () => {
  const summary = companySummary(ready, { ...profile, taxRegistrationNumbers: [
    { typeCode: 'SYN', number: 'A', validUntil: today },
    { typeCode: 'SYN', number: 'B', validUntil: '2026-10-31' },
  ] }, today);
  equal(summary.maintenance, '证照已过期');
  equal(summary.expired, 1);
  equal(summary.soon, 1);
  equal(summary.notes[0].edit.focus?.row, 1);
  equal(matchesCompanyTask('soon', row, summary), true);
  equal(matchesCompanyTask('expired', row, summary), true);
  equal(matchesCompanyTask('identity', row, summary), false);
  equal(matchesCompanyTask('identity', { ...row, partyNameKnown: false }, summary), true);
});

test('代表人与联系人各有一件；联系人没指定主要的也算联系人待完善', () => {
  const whole = { ...profile, bankAccounts: [{ holderName: 'SYN', bankName: 'SYN', accountNumber: '1', currency: 'CNY' }] };
  const of = (over: Partial<LegalEntityProfileRevisionRecord>) => companySummary(ready, { ...whole, ...over }, today);
  const both = (over: Partial<LegalEntityProfileRevisionRecord>) => [matchesCompanyTask('representative', row, of(over)), matchesCompanyTask('contact', row, of(over))];
  deepEqual(both({}), [false, false]);
  deepEqual(both({ representative: undefined }), [true, false]);
  deepEqual(both({ contacts: [] }), [false, true]);
  deepEqual(both({ contacts: [{ name: 'SYN' }] }), [false, true]);
  deepEqual(both({ contacts: [{ name: 'SYN', phone: '1', purposes: ['FINANCE'] }] }), [false, true]);
  deepEqual(both({ contacts: [{ name: 'SYN', phone: '1', purposes: ['FINANCE'], primaryFor: ['FINANCE'] }] }), [false, false]);
});

test('最近操作比较身份与资料的登记时间，排除其他公司', () => {
  const newer = { ...profile, revision: 4, registeredBy: 'SYN-A', registeredAt: '2026-11-02T10:00:00Z' };
  const unrelated = { ...profile, revision: 8, legalEntityId: 'SYN-OTHER' };
  equal(lastCompanyChange([newer, unrelated, profile], row.legalEntityId), newer);
  const corrected = { ...row, registeredAt: '2026-11-03T06:00:00Z', registeredBy: 'SYN-B' };
  equal(lastCompanyChange([corrected, newer], row.legalEntityId), corrected);
  equal(lastCompanyChange([unrelated], row.legalEntityId), undefined);
});
