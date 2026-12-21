import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import type { BusinessPartyDraft } from './business-party-form';
import type { PartyRelationshipDraft } from './party-relationship-form';
import {
  effectiveOnboardingDraft,
  emptyPartyOnboardingDraft,
  onboardingCompaniesOf,
  onboardingDefaultBasis,
  onboardingGapPaths,
  onboardingPartyDraftOf,
  onboardingPlanText,
  onboardingRelationshipDrafts,
  onboardingRoleCodes,
  onboardingSubmitGaps,
  partyCodeKindOf,
  runOnboardingSave,
  type PartyOnboardingDraft,
} from './business-party-onboarding';

// 本文件钉的是「新增往来单位」一张表单拆成几笔登记的拆法、建议编码与关系编号的生成规则、以及串着发时的次序与停止条件。
// 不钉任何一步答复的领域含义——那是登记册的话。

const opened = '2026-12-15T10:00:00';

function draft(over: Partial<PartyOnboardingDraft> = {}): PartyOnboardingDraft {
  return { ...emptyPartyOnboardingDraft(opened), name: '合成货运代理七号', ...over };
}

const landed = (outcome = 'REGISTERED'): ApiResult<RegistrationResponseBody> =>
  ({ kind: 'outcome', body: { outcome } }) as ApiResult<RegistrationResponseBody>;
const refused: ApiResult<RegistrationResponseBody> = {
  kind: 'callerProblem',
  status: 422,
  detail: 'SYN refusal',
} as ApiResult<RegistrationResponseBody>;

test('往来单位按首次选择的角色匹配规则，同时为客户和供应商时优先客户', () => {
  deepEqual([...onboardingRoleCodes], ['CUSTOMER', 'SUPPLIER', 'CARRIER_AGENT', 'RESELLER', 'ACCOUNT_HOLDER']);
  equal(partyCodeKindOf([]), 'BUSINESS_PARTY');
  equal(partyCodeKindOf(['CUSTOMER']), 'CUSTOMER');
  equal(partyCodeKindOf(['CARRIER_AGENT']), 'SUPPLIER');
  equal(partyCodeKindOf(['SUPPLIER', 'CUSTOMER']), 'CUSTOMER');
  // 转售商站在买我们服务的一侧，与客户同前缀；同时又是供应方时照词表次序取头一个。
  equal(partyCodeKindOf(['RESELLER']), 'CUSTOMER');
  equal(partyCodeKindOf(['SUPPLIER', 'RESELLER']), 'SUPPLIER');
});

// Covers: 我方公司的缺省——没动过时只有一家就选它、有几家一家不选；动过照人选的，且只留还在候选里的、次序同候选。
test('onboardingCompaniesOf 的缺省与落实', () => {
  deepEqual(onboardingCompaniesOf(draft(), ['SYN-LE-01']), ['SYN-LE-01']);
  deepEqual(onboardingCompaniesOf(draft(), ['SYN-LE-01', 'SYN-LE-02']), []);
  deepEqual(onboardingCompaniesOf(draft(), []), []);
  deepEqual(onboardingCompaniesOf(draft({ ourCompanies: [] }), ['SYN-LE-01']), []);
  deepEqual(onboardingCompaniesOf(draft({ ourCompanies: ['SYN-LE-02', 'SYN-LE-GONE', 'SYN-LE-01'] }), ['SYN-LE-01', 'SYN-LE-02']), [
    'SYN-LE-01',
    'SYN-LE-02',
  ]);
});

// Covers: 落实——编码没填用建议值、填了用填的、单位已落册钉在落册的那一个上；来源单据没填记缺省那一句；角色按词表次序。
test('effectiveOnboardingDraft 把没填的格落实', () => {
  const filled = effectiveOnboardingDraft(draft({ roles: ['SUPPLIER', 'CUSTOMER'] }), 'CUS-00004', ['SYN-LE-01']);
  equal(filled.partyId, 'CUS-00004');
  equal(filled.basis, onboardingDefaultBasis);
  deepEqual(filled.roles, ['CUSTOMER', 'SUPPLIER']);
  deepEqual(filled.ourCompanies, ['SYN-LE-01']);
  equal(effectiveOnboardingDraft(draft({ partyId: 'SYN-OWN-CODE', basis: 'SYN-CONTRACT-9' }), 'PTY-00001', []).partyId, 'SYN-OWN-CODE');
  equal(effectiveOnboardingDraft(draft({ basis: 'SYN-CONTRACT-9' }), null, []).basis, 'SYN-CONTRACT-9');
  equal(effectiveOnboardingDraft(draft(), null, []).partyId, '');
  equal(effectiveOnboardingDraft(draft({ registeredPartyId: 'SUP-00002', partyId: '' }), 'SUP-00003', []).partyId, 'SUP-00002');
});

// Covers: 单位那一笔只带单位身份的格；合作关系每个角色对每家公司一段，新单位担任角色，开始时间与单位生效时间同一刻，
// 默认待确认。已确认须有独立的批准依据和时间。
test('一张表单拆成单位一笔与各段合作关系', () => {
  const filled = effectiveOnboardingDraft(
    draft({ roles: ['SUPPLIER', 'CUSTOMER'], ourCompanies: ['SYN-LE-01', 'SYN-LE-02'], basis: 'SYN-CONTRACT-9' }),
    'CUS-00004',
    ['SYN-LE-01', 'SYN-LE-02'],
  );
  const party = onboardingPartyDraftOf(filled);
  deepEqual(Object.keys(party).sort(), [
    'basis',
    'effectiveFrom',
    'externalReferences',
    'identityCorrectionBasis',
    'lifetimeNumbers',
    'name',
    'partyId',
    'registrationCountry',
    'revision',
  ]);
  equal(party.revision, '1');
  const relationships = onboardingRelationshipDrafts({
    ...filled,
    pendingApproval: false,
    approvalReference: 'SYN-APPROVAL',
    approvedAt: '2026-12-15T10:05:00',
  });
  deepEqual(
    relationships.map((entry) => [entry.relationshipId, entry.holder, entry.role, entry.counterparty]),
    [
      ['REL-CUS-00004-CUSTOMER-SYN-LE-01', 'CUS-00004', 'CUSTOMER', 'SYN-LE-01'],
      ['REL-CUS-00004-CUSTOMER-SYN-LE-02', 'CUS-00004', 'CUSTOMER', 'SYN-LE-02'],
      ['REL-CUS-00004-SUPPLIER-SYN-LE-01', 'CUS-00004', 'SUPPLIER', 'SYN-LE-01'],
      ['REL-CUS-00004-SUPPLIER-SYN-LE-02', 'CUS-00004', 'SUPPLIER', 'SYN-LE-02'],
    ],
  );
  const first = relationships[0];
  equal(first.effectiveStartsAt, opened);
  equal(first.effectiveEndsAt, '');
  equal(first.scope, '全部业务');
  equal(first.basis, 'SYN-CONTRACT-9');
  deepEqual([first.approved, first.approvalReference, first.approvedAt], [true, 'SYN-APPROVAL', '2026-12-15T10:05:00']);
  const pending = onboardingRelationshipDrafts(filled)[0];
  deepEqual([pending.approved, pending.approvalReference, pending.approvedAt], [false, '', '']);
  deepEqual(onboardingRelationshipDrafts({ ...filled, roles: [] }), []);
});

// Covers: 点保存才露的空格——名称、编码（建议值没取到又没填）、生效时间；选了角色没选公司点名到那一组，没有候选时话不同；
// 没选角色不要求选公司。
test('onboardingSubmitGaps 点名还空着的格', () => {
  const none = effectiveOnboardingDraft(draft({ partyId: 'SYN-P-1' }), null, []);
  deepEqual(onboardingSubmitGaps(none, 0), {});
  const blank = effectiveOnboardingDraft(draft({ name: ' ', effectiveFrom: '' }), null, []);
  deepEqual(Object.keys(onboardingSubmitGaps(blank, 0)).sort(), [
    onboardingGapPaths.effectiveFrom,
    onboardingGapPaths.name,
    onboardingGapPaths.partyId,
  ]);
  const roleOnly = effectiveOnboardingDraft(draft({ roles: ['SUPPLIER'] }), 'SUP-00001', ['SYN-LE-01', 'SYN-LE-02']);
  ok(onboardingSubmitGaps(roleOnly, 2)[onboardingGapPaths.ourCompanies][0].includes('合作公司'));
  ok(
    onboardingSubmitGaps(effectiveOnboardingDraft(draft({ roles: ['SUPPLIER'] }), 'SUP-00001', []), 0)[
      onboardingGapPaths.ourCompanies
    ][0].includes('公司主体'),
  );
});

function recorder(answers: {
  party?: ApiResult<RegistrationResponseBody>;
  relationship?: (id: string) => ApiResult<RegistrationResponseBody>;
}) {
  const sent: string[] = [];
  return {
    sent,
    send: {
      party: async (party: BusinessPartyDraft) => {
        sent.push(`party:${party.partyId}`);
        return answers.party ?? landed();
      },
      relationship: async (relationship: PartyRelationshipDraft) => {
        sent.push(`relationship:${relationship.relationshipId}`);
        return answers.relationship?.(relationship.relationshipId) ?? landed();
      },
    },
  };
}

function plan() {
  const filled = effectiveOnboardingDraft(draft({ roles: ['SUPPLIER'], ourCompanies: ['SYN-LE-01', 'SYN-LE-02'] }), 'SUP-00001', [
    'SYN-LE-01',
    'SYN-LE-02',
  ]);
  return { filled, relationships: onboardingRelationshipDrafts(filled) };
}

// Covers: 都过——先单位、再各段关系，按次序各发一次；草稿上记下落了的编码与关系编号；没有停下的那一步。
test('runOnboardingSave 先登单位再登各段关系', async () => {
  const { filled, relationships } = plan();
  const { sent, send } = recorder({});
  const result = await runOnboardingSave(filled, relationships, send);
  deepEqual(sent, ['party:SUP-00001', 'relationship:REL-SUP-00001-SUPPLIER-SYN-LE-01', 'relationship:REL-SUP-00001-SUPPLIER-SYN-LE-02']);
  equal(result.stopped, null);
  equal(result.draft.registeredPartyId, 'SUP-00001');
  deepEqual(result.draft.registeredRelationshipIds, ['REL-SUP-00001-SUPPLIER-SYN-LE-01', 'REL-SUP-00001-SUPPLIER-SYN-LE-02']);
});

// Covers: 单位没过就停，关系一段不发，草稿不记任何落册。
test('单位那一步没过，后面的不发', async () => {
  const { filled, relationships } = plan();
  const { sent, send } = recorder({ party: refused });
  const result = await runOnboardingSave(filled, relationships, send);
  deepEqual(sent, ['party:SUP-00001']);
  deepEqual(result.stopped, { step: 'party' });
  equal(result.answer, refused);
  equal(result.draft.registeredPartyId, '');
});

// Covers: 第二段关系没过——停在那一段、交回它的答复，草稿记着单位与第一段已落；带着这份草稿再保存，只发没落的那一段，
// 单位与第一段不重发。「同内容已在册」也算落了。
test('关系没过停在那一段，再保存只发没落的', async () => {
  const { filled, relationships } = plan();
  const second = 'REL-SUP-00001-SUPPLIER-SYN-LE-02';
  const failing = recorder({ relationship: (id) => (id === second ? refused : landed('ALREADY_REGISTERED')) });
  const stopped = await runOnboardingSave(filled, relationships, failing.send);
  deepEqual(stopped.stopped, { step: 'relationship', relationship: relationships[1] });
  equal(stopped.draft.registeredPartyId, 'SUP-00001');
  deepEqual(stopped.draft.registeredRelationshipIds, ['REL-SUP-00001-SUPPLIER-SYN-LE-01']);

  const retry = recorder({});
  const done = await runOnboardingSave(stopped.draft, relationships, retry.send);
  deepEqual(retry.sent, [`relationship:${second}`]);
  equal(done.stopped, null);
});

test('角色和公司选择未完成时不预告成功', () => {
  equal(onboardingPlanText(draft(), []), '仅建立单位档案');
  equal(onboardingPlanText(draft({ roles: ['CUSTOMER'] }), []), '请选择合作公司');
  const { filled, relationships } = plan();
  equal(onboardingPlanText(filled, relationships), '2 家合作公司 · 2 条关系 · 2 条待确认');
});

test('首版资料失败后先重试资料，已登记身份不再发送', async () => {
  const { filled, relationships } = plan();
  const trace = recorder({});
  const result = await runOnboardingSave(filled, relationships, { ...trace.send, profile: async () => refused });
  equal(result.stopped?.step, 'profile');
  deepEqual(trace.sent, ['party:SUP-00001']);
  const done = await runOnboardingSave(result.draft, relationships, {
    ...trace.send,
    profile: async () => {
      trace.sent.push('profile');
      return landed('ALREADY_REGISTERED');
    },
  });
  equal(done.draft.profileSaved, true);
  deepEqual(trace.sent, ['party:SUP-00001', 'profile', ...relationships.map((r) => 'relationship:' + r.relationshipId)]);
});
