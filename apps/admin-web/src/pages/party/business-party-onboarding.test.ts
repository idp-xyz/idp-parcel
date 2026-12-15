import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import type { BusinessPartyDraft } from './business-party-form';
import type { PartyRelationshipDraft } from './party-relationship-form';
import {
  effectiveOnboardingDraft,
  emptyPartyOnboardingDraft,
  nextPartyCode,
  onboardingCompaniesOf,
  onboardingDefaultBasis,
  onboardingGapPaths,
  onboardingPartyDraftOf,
  onboardingPlanText,
  onboardingRelationshipDrafts,
  onboardingRoleCodes,
  onboardingSubmitGaps,
  partyCodePrefixOf,
  partyCodeQueryOf,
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
const refused: ApiResult<RegistrationResponseBody> = { kind: 'callerProblem', status: 422, detail: 'SYN refusal' } as ApiResult<RegistrationResponseBody>;

// Covers: 可选的角色是词表去掉授权交付方、次序同词表；前缀——客户 CUS、别的角色 SUP、没选 PTY，同时选了客户与供应商按词表
// 次序取客户，与点选先后无关。
test('可选角色与建议编码的前缀', () => {
  deepEqual([...onboardingRoleCodes], ['CUSTOMER', 'SUPPLIER', 'CARRIER_AGENT', 'RESELLER', 'ACCOUNT_HOLDER']);
  equal(partyCodePrefixOf([]), 'PTY');
  equal(partyCodePrefixOf(['CUSTOMER']), 'CUS');
  equal(partyCodePrefixOf(['CARRIER_AGENT']), 'SUP');
  equal(partyCodePrefixOf(['SUPPLIER', 'CUSTOMER']), 'CUS');
  // 转售商站在买我们服务的一侧，与客户同前缀；同时又是供应方时照词表次序取头一个。
  equal(partyCodePrefixOf(['RESELLER']), 'CUS');
  equal(partyCodePrefixOf(['SUPPLIER', 'RESELLER']), 'SUP');
});

// Covers: 下一个编码是已有最大流水号加一、定宽五位；只认「前缀-纯数字」——别的前缀、手起的写法、名称里碰巧带这几个字的都不算；
// 一个都没有从 1 起；超过五位照样往上数。问登记册的那一问带前缀与连字符、按编码倒序。
test('nextPartyCode 取已有最大号加一', () => {
  equal(nextPartyCode('SUP', []), 'SUP-00001');
  equal(nextPartyCode('SUP', ['SUP-00007', 'SUP-00012', 'CUS-00090', 'SUP-OLD', 'SYN-SUP-00099', 'SUP-00003A']), 'SUP-00013');
  equal(nextPartyCode('CUS', ['CUS-99999']), 'CUS-100000');
  deepEqual(partyCodeQueryOf('SUP'), { q: 'SUP-', sort: '-partyId', pageSize: 200 });
});

// Covers: 我方公司的缺省——没动过时只有一家就选它、有几家一家不选；动过照人选的，且只留还在候选里的、次序同候选。
test('onboardingCompaniesOf 的缺省与落实', () => {
  deepEqual(onboardingCompaniesOf(draft(), ['SYN-LE-01']), ['SYN-LE-01']);
  deepEqual(onboardingCompaniesOf(draft(), ['SYN-LE-01', 'SYN-LE-02']), []);
  deepEqual(onboardingCompaniesOf(draft(), []), []);
  deepEqual(onboardingCompaniesOf(draft({ ourCompanies: [] }), ['SYN-LE-01']), []);
  deepEqual(onboardingCompaniesOf(draft({ ourCompanies: ['SYN-LE-02', 'SYN-LE-GONE', 'SYN-LE-01'] }), ['SYN-LE-01', 'SYN-LE-02']), ['SYN-LE-01', 'SYN-LE-02']);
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
// 缺省带批准（批准单据取来源单据、批准时间取保存那一刻）；勾了待确认就不带批准。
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
  const relationships = onboardingRelationshipDrafts(filled, '2026-12-15T10:05:00', []);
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
  deepEqual([first.approved, first.approvalReference, first.approvedAt], [true, 'SYN-CONTRACT-9', '2026-12-15T10:05:00']);
  const pending = onboardingRelationshipDrafts({ ...filled, pendingApproval: true }, '2026-12-15T10:05:00', [])[0];
  deepEqual([pending.approved, pending.approvalReference, pending.approvedAt], [false, '', '']);
  deepEqual(onboardingRelationshipDrafts({ ...filled, roles: [] }, '2026-12-15T10:05:00', []), []);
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
  ok(onboardingSubmitGaps(roleOnly, 2)[onboardingGapPaths.ourCompanies][0].includes('哪家我方公司'));
  ok(onboardingSubmitGaps(effectiveOnboardingDraft(draft({ roles: ['SUPPLIER'] }), 'SUP-00001', []), 0)[onboardingGapPaths.ourCompanies][0].includes('公司主体'));
});

function recorder(answers: { party?: ApiResult<RegistrationResponseBody>; relationship?: (id: string) => ApiResult<RegistrationResponseBody> }) {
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
  const filled = effectiveOnboardingDraft(draft({ roles: ['SUPPLIER'], ourCompanies: ['SYN-LE-01', 'SYN-LE-02'] }), 'SUP-00001', ['SYN-LE-01', 'SYN-LE-02']);
  return { filled, relationships: onboardingRelationshipDrafts(filled, opened, []) };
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

// Covers: 预告那一句——没选角色或没选公司只说登单位；选了说对谁担任什么、立即生效还是待确认；公司名查不到的由调用方给的函数兜。
test('onboardingPlanText 预告保存会登记什么', () => {
  const nameOf = (id: string) => (id === 'SYN-LE-01' ? '合成我方公司一号' : id);
  equal(onboardingPlanText(effectiveOnboardingDraft(draft(), 'PTY-00001', []), nameOf), '保存后登记往来单位 PTY-00001；合作关系以后在它的页上再登。');
  const filled = effectiveOnboardingDraft(draft({ roles: ['CUSTOMER', 'SUPPLIER'] }), 'CUS-00002', ['SYN-LE-01']);
  equal(onboardingPlanText(filled, nameOf), '保存后登记往来单位 CUS-00002，并登记它对 合成我方公司一号 担任客户、供应商（立即生效）。');
  ok(onboardingPlanText({ ...filled, pendingApproval: true }, nameOf).includes('先登为待确认'));
});
