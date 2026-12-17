import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { labelFor, scopeLabels } from '../../vocabulary/status';
import type { ClaimCheckRecord, ClaimHandlingRecord } from './claim-api';
import {
  claimCheckLabels,
  claimCheckScope,
  claimCheckText,
  claimDecisionText,
  claimEntryBlockedReason,
  claimKey,
  claimMaterialLines,
  claimMoved,
  claimNextStep,
  claimReceiptText,
  claimTimeline,
  emptyClaimEntryForm,
  inCheckOrder,
  needsSupplementDeadline,
  recordedOnBehalf,
  rulingDenies,
  screenProposal,
  type ClaimWords,
} from './claim-handling';
import { claimStageCodes, claimStageScope } from './claim-stages';

const words: ClaimWords = {
  kind: (code) => (code === 'LOSS' ? '丢失' : code),
  material: (reference) => (reference === 'M1' ? '索赔函' : reference),
  startEvent: (reference) => (reference === 'E1' ? '妥投' : reference),
  operator: (identity) => (identity === 'op-1' ? '合成操作员' : identity),
  claim: (reference) => (reference.item === 'I2' ? 'CLM-0002' : reference.item),
};
const claim = { kind: 'LOSS', applicant: 'SYN-APPLICANT-01', submittedAt: '2026-12-10T02:00:00Z' };
const check = (patch: Partial<ClaimCheckRecord>): ClaimCheckRecord => ({ dimension: 'CONTRACT_SCOPE', outcome: 'PASSED', finding: 'CONTRACT_SCOPE_COVERS_KIND', ...patch });
const latin = /[A-Z_]{4,}/;

test('每一步与每种核对结果都有中文词', () => {
  deepEqual(Object.keys(scopeLabels(claimStageScope)).sort(), [...claimStageCodes].sort());
  for (const outcome of ['PASSED', 'DENIED', 'SHORT_OF_MATERIALS', 'UNDECIDED', 'REFUSED']) ok(scopeLabels(claimCheckScope)[outcome], outcome);
  for (const decision of ['CLAIM_RECORD_ON_BEHALF', 'CLAIM_ELIGIBILITY_SCREENING', 'CLAIM_ELIGIBILITY_RULING', 'CLAIM_LIABILITY_CONCLUSION', 'CLAIM_LIABILITY_REVIEW'])
    ok(labelFor(decision) !== decision, decision);
});

test('下一步说轮到谁；复核期过了就不再说客户可申请', () => {
  const now = new Date('2026-12-16T00:00:00Z');
  equal(claimNextStep({ stage: 'AWAITING_SCREEN' }, now), '核资格');
  equal(claimNextStep({ stage: 'AWAITING_SCREEN', supplementDeadline: '2026-12-20T00:00:00Z' }, now), '材料收齐，重核资格');
  ok(claimNextStep({ stage: 'AWAITING_SUPPLEMENT', supplementDeadline: '2026-12-20T00:00:00Z' }, now).startsWith('等客户补材料'));
  ok(claimNextStep({ stage: 'CONCLUDED', reviewBy: '2026-12-20T00:00:00Z' }, now).startsWith('客户可申请复核'));
  equal(claimNextStep({ stage: 'CONCLUDED', reviewBy: '2026-12-15T00:00:00Z' }, now), '复核期已过');
  equal(claimNextStep({ stage: 'AWAITING_COMPENSATION', reviewBy: '2026-12-20T00:00:00Z' }, now), '核定赔多少');
  equal(claimNextStep({ stage: 'INELIGIBLE' }, now), '—');
});

test('五件事按先认人再认合同的次序摆，每种结果词都说得成话', () => {
  const dimensions = ['MINIMUM_MATERIALS', 'DUPLICATE_RELATION', 'FILING_DEADLINE', 'CONTRACT_SCOPE', 'APPLICANT_AUTHORIZATION'];
  deepEqual(
    inCheckOrder(dimensions.map((dimension) => check({ dimension }))).map((item) => claimCheckLabels[item.dimension]),
    ['谁提的', '合同保不保', '是否按期提出', '有没有重复', '材料齐不齐'],
  );
  const findings = [
    'CONTRACT_SCOPE_COVERS_KIND',
    'CLAIM_KIND_NOT_IN_CONTRACT_SCOPE',
    'FILING_DEADLINE_MET',
    'FILING_DEADLINE_EXCEEDED',
    'FILING_DEADLINE_RULE_NOT_REGISTERED',
    'FILING_DEADLINE_UNDERIVABLE',
    'FILING_START_NOT_RECORDED',
    'FILING_START_UNAVAILABLE',
    'DUPLICATE_NONE',
    'DUPLICATE_FOUND',
    'DUPLICATE_LOOKUP_UNAVAILABLE',
    'MATERIALS_COMPLETE',
    'MATERIALS_SHORT',
    'MATERIALS_RULE_NOT_REGISTERED',
    'MATERIALS_RECEIPT_UNKNOWN',
    'APPLICANT_AUTHORIZED',
    'APPLICANT_NOT_AUTHORIZED',
    'AUTHORIZATION_CATALOGUE_NOT_REGISTERED',
    'AUTHORIZATION_APPLICANT_NOT_CARRIED',
  ];
  for (const finding of findings) {
    const text = claimCheckText(check({ finding, startEvent: 'E1', startedAt: '2026-12-01T00:00:00Z', deadline: '2026-12-09T00:00:00Z', missing: ['M1'], others: [{ batch: 'B', item: 'I2' }] }), { ...claim, applicant: '合成申请人' }, words);
    ok(!text.includes(finding), finding);
    ok(!latin.test(text.replace('CLM-0002', '').replace(/UTC/g, '')), `${finding}: ${text}`);
  }
});

test('核对的话里带上来由：缺哪件、和哪项重复、谁裁定的', () => {
  equal(claimCheckText(check({ finding: 'MATERIALS_SHORT', missing: ['M1'] }), claim, words), '还缺索赔函。');
  ok(claimCheckText(check({ finding: 'DUPLICATE_FOUND', others: [{ batch: 'B', item: 'I2' }] }), claim, words).includes('CLM-0002'));
  equal(claimCheckText(check({ finding: 'NOT_DUPLICATE', ruledBy: 'op-1', others: [{ batch: 'B', item: 'I2' }] }), claim, words), '看过 CLM-0002。合成操作员 裁定：不是重复索赔。');
});

test('只有裁成不予受理的几种要先确认', () => {
  deepEqual(
    ['WITHIN_DEADLINE', 'AFTER_DEADLINE', 'NOT_DUPLICATE', 'DUPLICATE', 'MATERIALS_SUFFICIENT', 'MATERIALS_NOT_SUPPLIED', 'APPLICANT_VERIFIED'].filter(rulingDenies),
    ['AFTER_DEADLINE', 'DUPLICATE', 'MATERIALS_NOT_SUPPLIED'],
  );
});

test('核资格的按钮只在按下去有变化时出现', () => {
  equal(screenProposal({ outcome: 'CLAIM_SCREENED', screen: 'ELIGIBLE' }, false).action, '确认受理');
  equal(screenProposal({ outcome: 'CLAIM_SCREENED', screen: 'INELIGIBLE' }, false).action, '定为不予受理');
  equal(screenProposal({ outcome: 'CLAIM_AWAITING_SUPPLEMENT', supplementBy: '2026-12-20T00:00:00Z' }, false).action, '要客户补材料');
  equal(screenProposal({ outcome: 'CLAIM_AWAITING_SUPPLEMENT', supplementBy: '2026-12-20T00:00:00Z' }, true).action, undefined);
  equal(screenProposal({ outcome: 'UNDECIDED', reason: 'ELIGIBILITY_DUPLICATE_UNRESOLVED' }, false).action, undefined);
  const noDeadline = { outcome: 'UNDECIDED', reason: 'ELIGIBILITY_SUPPLEMENT_DEADLINE_NOT_REGISTERED' };
  ok(needsSupplementDeadline(noDeadline));
  equal(screenProposal(noDeadline, false).action, '要客户补材料');
  equal(screenProposal({ outcome: 'NOT_ACCEPTED', reason: 'APPLICANT_NOT_AUTHORIZED' }, false).action, undefined);
});

test('裁定的答复接着说索赔因此走到哪一步；没落下的不算往前走', () => {
  equal(
    claimDecisionText({ outcome: 'RULING_RECORDED', screening: { outcome: 'CLAIM_SCREENED', screen: 'INELIGIBLE' } }),
    '判断已记下。资格审核：不予受理。',
  );
  ok(claimDecisionText({ outcome: 'CLAIM_CONCLUDED', handoffPending: true }).includes('还没有转给账务'));
  ok(claimMoved('RULING_RECORDED'));
  ok(claimMoved('CONCLUSION_UPHELD'));
  for (const outcome of ['CLAIM_CONCURRENTLY_CHANGED', 'NOT_ACCEPTED', 'UNDECIDED', 'CLAIM_EXISTING_RESULT', 'SCREEN_ALREADY_RECORDED']) ok(!claimMoved(outcome), outcome);
});

test('材料单：规则要的在前，多寄的在后；撤销过的不算在手', () => {
  const lines = claimMaterialLines(
    [check({ dimension: 'MINIMUM_MATERIALS', required: ['M1', 'M2'] })],
    [
      { material: 'M1', receivedAt: '2026-12-11T00:00:00Z', receivedBy: 'op-1', revokedAt: '2026-12-12T00:00:00Z', revokedBy: 'op-1' },
      { material: 'M3', receivedAt: '2026-12-11T00:00:00Z', receivedBy: 'op-1' },
    ],
  );
  deepEqual(
    lines.map((line) => [line.material, line.required, line.inHand !== undefined, line.revoked.length]),
    [
      ['M1', true, false, 1],
      ['M2', true, false, 0],
      ['M3', false, true, 0],
    ],
  );
  ok(claimReceiptText({ outcome: 'REFUSED', refusalReason: 'RECEIPT_NOT_FOUND' }).startsWith('没有保存。'));
});

test('办理记录新的在前；客户自己提的与撤的由索赔行补上，客服代撤的不说成客户经系统撤的', () => {
  const record = (patch: Partial<ClaimHandlingRecord>): ClaimHandlingRecord => ({ action: 'ELIGIBILITY_SCREENED', screen: 'ELIGIBLE', recordedBy: 'op-1', recordedAt: '2026-12-11T00:00:00Z', ...patch });
  const own = claimTimeline({ batch: 'B', submittedAt: claim.submittedAt, withdrawnAt: '2026-12-13T00:00:00Z' }, [record({})], words);
  deepEqual(
    own.map((entry) => [entry.title, entry.by]),
    [
      ['客户撤回索赔', '客户'],
      ['资格审核：符合条件', '合成操作员'],
      ['客户提出索赔', '客户'],
    ],
  );
  const onBehalf = claimTimeline(
    { batch: 'ON-BEHALF', submittedAt: claim.submittedAt, withdrawnAt: '2026-12-13T00:00:00Z' },
    [record({ action: 'WITHDRAWN_ON_BEHALF', screen: undefined, note: 'SYN-TICKET-1', recordedAt: '2026-12-13T00:00:00Z' })],
    words,
  );
  deepEqual(
    onBehalf.map((entry) => entry.title),
    ['凭客户的要求撤回', '客户提出索赔'],
  );
  equal(onBehalf[0].note, '客户原件：SYN-TICKET-1');
});

test('登记索赔逐格拦没填的，客户提出的时间不能晚于现在', () => {
  const now = new Date('2026-12-16T00:00:00Z');
  const full = { contract: 'SYN-CONTRACT-01', kind: 'LOSS', applicant: 'SYN-APPLICANT-01', submittedAt: '2026-12-15T00:00:00Z', original: 'SYN-TICKET-1' };
  equal(claimEntryBlockedReason(full, now), null);
  equal(claimEntryBlockedReason(emptyClaimEntryForm, now), '请选客户合同。');
  equal(claimEntryBlockedReason({ ...full, submittedAt: '2026-12-17T00:00:00Z' }, now), '客户提出的时间晚于现在，请核对。');
  equal(claimEntryBlockedReason({ ...full, original: ' ' }, now), '请填客户原件的编号。');
});

test('同号的项落在两个批次里不是同一项；客服代登记的认得出', () => {
  ok(claimKey({ batch: 'B1', item: 'I' }) !== claimKey({ batch: 'B2', item: 'I' }));
  ok(recordedOnBehalf({ batch: 'ON-BEHALF' }));
  ok(!recordedOnBehalf({ batch: 'B1' }));
});
