import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { viewStorage } from '../../templates/view-memory';
import type { BusinessPartyRecord, RegistrationNumberTypeRecord } from './api';
import { onboardingRelationshipDrafts, updateChoice, onboardingPlanText, type PartyOnboardingDraft } from './business-party-onboarding';
import { partyRelationshipPayloadOf } from './party-relationship-form';
import {
  creationIssues,
  emptyFirstProfile,
  firstProfileOf,
  identityIssues,
  profileIssues,
  relationshipPhase,
  submissionTime,
  validTypes,
} from './party-create';
import { creationDraftKey, newSession, restoredCreation, storeCreation } from './party-creation-session';

const now = Date.parse('2026-01-15T08:00:00Z');
const zone = 'Asia/Shanghai';
const companies = ['SYN-A', 'SYN-B'].map((partyId) => ({ partyId, effectiveFrom: '2026-01-01T00:00:00Z' }) as BusinessPartyRecord);
function unit(): PartyOnboardingDraft {
  return {
    ...newSession().draft,
    partyId: 'SYN-S',
    name: 'SYN 合成单位',
    basis: 'SYN-IN',
    ourCompanies: companies.map((c) => c.partyId),
    roles: ['SUPPLIER', 'CARRIER_AGENT'],
    effectiveFrom: submissionTime(now, zone),
  };
}
function issues(draft: PartyOnboardingDraft) {
  return creationIssues({
    draft,
    profile: emptyFirstProfile(),
    companies,
    types: [],
    countries: ['CN'],
    relations: onboardingRelationshipDrafts(draft),
    zone,
    now,
  });
}

test('多公司角色矩阵只提交实际选择的组合，单条确认不影响其余关系', () => {
  const d = unit();
  d.choices = updateChoice(d, 'SYN-A', 'CARRIER_AGENT', { excluded: true });
  d.choices = updateChoice(d, 'SYN-B', 'SUPPLIER', { excluded: true });
  d.choices = updateChoice(d, 'SYN-A', 'SUPPLIER', {
    scope: 'SYN-SCOPE',
    confirmation: 'confirmed',
    reference: 'SYN-YES',
    approvedAt: '2026-01-13T10:00',
    end: '2027-02-01T09:00',
  });
  const entries = onboardingRelationshipDrafts(d);
  deepEqual(issues(d), {});
  deepEqual(
    entries.map((r) => [r.counterparty, r.role, r.approved]),
    [
      ['SYN-A', 'SUPPLIER', true],
      ['SYN-B', 'CARRIER_AGENT', false],
    ],
  );
  const [a, b] = entries.map((r) => partyRelationshipPayloadOf(r, zone).relationships[0]);
  equal(a.scope, 'SYN-SCOPE');
  equal(a.effectiveEndsAt, '2027-02-01T01:00:00Z');
  deepEqual(a.approval, { reference: 'SYN-YES', approvedAt: '2026-01-13T02:00:00Z' });
  equal(b.approval, undefined);
  equal(b.scope, '全部业务');
  equal(onboardingPlanText(d, entries), '2 家合作公司 · 2 条关系 · 1 条待确认');
  d.choices = updateChoice(d, 'SYN-B', 'CARRIER_AGENT', { excluded: true });
  ok(issues(d).matrix);
});

test('批准必须有依据和时间，生效、待确认和已结束按区间独立判读', () => {
  const d = unit();
  equal(d.pendingApproval, true);
  equal(newSession(true).draft.pendingApproval, false);
  equal(relationshipPhase(onboardingRelationshipDrafts(d)[0], now, zone), '待确认');
  d.pendingApproval = false;
  ok(issues(d)['relation.0']);
  d.approvalReference = 'SYN-REF';
  d.approvedAt = '2026-01-16T10:00';
  ok(issues(d)['relation.0']);
  d.approvedAt = '2026-01-15T10:00';
  deepEqual(issues(d), {});
  equal(relationshipPhase(onboardingRelationshipDrafts(d)[0], now, zone), '合作中');
  d.effectiveFrom = '2026-02-01T10:00';
  equal(relationshipPhase(onboardingRelationshipDrafts(d)[0], now, zone), '待生效');
  d.choices = updateChoice(d, 'SYN-A', 'SUPPLIER', { start: '2026-01-14T12:00' });
  ok(issues(d)['relation.0']);
  d.choices = updateChoice(d, 'SYN-A', 'SUPPLIER', { start: d.effectiveFrom, end: d.effectiveFrom });
  ok(issues(d)['relation.0']);
  equal(relationshipPhase(onboardingRelationshipDrafts(d)[0], Date.parse('2026-02-01T02:00Z'), zone), '已结束');
});

test('首版只包含输入的资料，不传租户，不把单位身份当资料，语言不能重复', () => {
  const profile = emptyFirstProfile();
  const d = unit();
  equal(firstProfileOf(profile, d, zone), null);
  profile.english = ' SYN Company ';
  profile.commonName = ' SYN ';
  profile.names = [{ language: 'EN', name: 'SYN 2' }];
  ok(profileIssues(profile)['names.0']);
  profile.names = [{ language: 'ja', name: 'SYN 運輸' }];
  profile.services = ['AIR_LINEHAUL'];
  deepEqual(firstProfileOf(profile, d, zone), {
    partyId: 'SYN-S',
    revision: 1,
    basis: 'SYN-IN',
    effectiveFrom: '2026-01-15T08:00:00Z',
    names: [
      { language: 'en', name: 'SYN Company' },
      { language: 'ja', name: 'SYN 運輸' },
    ],
    commonName: 'SYN',
    serviceCategories: ['AIR_LINEHAUL'],
  });
});

test('无注册信息可建档；登记国家与号码成组，预先检查类型、校验位和外部编码', () => {
  const d = unit();
  const type = {
    countryCode: 'CN',
    typeCode: 'USCC',
    layer: 'IDENTITY',
    effectiveFrom: '2026-01-01T00:00Z',
    formatPattern: '[0-9A-HJ-NPQRTUWXY]{18}',
    checkDigit: 'CN_UNIFIED_SOCIAL_CREDIT',
  } as RegistrationNumberTypeRecord;
  const key = 'businessParties[0].registrationCountry';
  deepEqual(identityIssues(d, null, null), {});
  d.registrationCountry = 'US';
  ok(identityIssues(d, [], ['US'])[key]);
  d.registrationCountry = 'CN';
  ok(identityIssues(d, [type], ['CN'])[key]);
  d.lifetimeNumbers = [{ typeCode: 'USCC', number: '91000000000000001X' }];
  ok(identityIssues(d, [type], ['CN'])['number.0']);
  d.lifetimeNumbers[0].number = '91000000000000001N';
  deepEqual(identityIssues(d, [type], ['CN']), {});
  d.externalReferences = [{ system: 'ERP', purpose: 'SUPPLIER', code: '' }];
  ok(identityIssues(d, [type], ['CN'])['external.0']);
  d.externalReferences[0].code = 'SYN-A';
  d.externalReferences.push({ ...d.externalReferences[0], code: 'SYN-B' });
  ok(identityIssues(d, [type], ['CN'])['external.1']);
  deepEqual(
    validTypes([type, { ...type, deactivatedAt: '2026-01-02T00:00Z' }, { ...type, effectiveFrom: '2028-01-01T00:00Z' }], 'CN', now),
    [type],
  );
});

test('草稿限当前账号与浏览器标签，过期或损坏不恢复，明确清除后不复现', () => {
  const mem = new Map<string, string>();
  const store = (prefix: string) => ({
    getItem: (k: string) => mem.get(prefix + k) ?? null,
    setItem: (k: string, v: string) => mem.set(prefix + k, v),
    removeItem: (k: string) => mem.delete(prefix + k),
  });
  const s = newSession();
  s.draft = unit();
  const a = store('SYN-T1-A'),
    b = store('SYN-T1-B');
  ok(storeCreation(a, s, now));
  deepEqual(restoredCreation(a, now + 10), s);
  equal(restoredCreation(b, now), null);
  equal(restoredCreation(store('SYN-T2-A'), now), null);
  equal(restoredCreation(a, now + 86400000), null);
  a.setItem(creationDraftKey, '{');
  equal(restoredCreation(a, now), null);
  storeCreation(a, s, now);
  storeCreation(a, null);
  equal(restoredCreation(a, now), null);
  equal(storeCreation(viewStorage('sessionStorage', null), s, now), false);
});
