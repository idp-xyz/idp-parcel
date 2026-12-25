import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { configureVocabularyWarnings, labelFor } from '../../vocabulary/status';
import {
  casePhaseCodes,
  claimConclusionCodes,
  claimScreenCodes,
  dispositionCancellationCodes,
  dispositionJudgmentCodes,
  handlerLabel,
  notificationMilestoneCodes,
  notificationScope,
  recoveryMilestoneCodes,
  triageOutcomeCodes,
} from './case-presentation';
import { recoveryAnswerCodes, recoveryAnswerScope, recoveryMilestoneScope } from './recovery-handling';
import { recoveryStageCodes, recoveryStageScope } from './recovery-stages';
import { dispositionStatus } from './exception-list';

// 本文件钉异常与索赔区的两件事：各封闭集的码在词典里全部有中文（含分册），以及行状态取哪一步——还没答的格给派生词，
// 不演成任何一个已答的值。

const hasChinese = (code: string, scope?: string) => {
  const warnings: string[] = [];
  configureVocabularyWarnings((unknown) => warnings.push(unknown));
  const label = labelFor(code, scope);
  configureVocabularyWarnings(null);
  deepEqual(warnings, [], `${scope ?? '总表'}/${code} 查不到中文`);
  equal(/[A-Za-z]/.test(label), false, `${code} 的词「${label}」含英文`);
};

// Covers: 案件、分诊、处置、索赔、通知、追偿各封闭集的码都有中文，查不到的码不上屏。
test('各封闭集的码全部有中文', () => {
  for (const code of casePhaseCodes) hasChinese(code);
  for (const code of triageOutcomeCodes) hasChinese(code);
  for (const code of dispositionJudgmentCodes) hasChinese(code, 'disposition-judgment');
  for (const code of dispositionCancellationCodes) hasChinese(code);
  for (const code of claimScreenCodes) hasChinese(code);
  for (const code of claimConclusionCodes) hasChinese(code);
  for (const code of notificationMilestoneCodes) hasChinese(code, notificationScope);
  for (const code of recoveryMilestoneCodes) hasChinese(code, recoveryMilestoneScope);
  for (const code of recoveryStageCodes) hasChinese(code, recoveryStageScope);
  for (const code of recoveryAnswerCodes) hasChinese(code, recoveryAnswerScope);
  for (const code of ['LOSS', 'DAMAGE']) hasChinese(code, 'claim-kind');
  for (const code of ['DELIVERY_FAILED', 'CUSTOMS_HOLD', 'ETA_GAP', 'SOURCE_FACT_CONFLICT', 'DEPARTURE_GATE_BLOCKED']) {
    hasChinese(code, 'exception-signal');
  }
});

// Covers: 同一个码在本区的意思与总表不同的几处，按分册取词。
test('本区分册的译法', () => {
  equal(labelFor('DELIVERED', notificationScope), '已送达');
  equal(labelFor('DELIVERED'), '已签收');
  equal(labelFor('DELIVERY_FAILED', recoveryMilestoneScope), '没送到');
  equal(labelFor('SUBMITTED', recoveryMilestoneScope), '已发出');
  equal(labelFor('ACCEPTED', 'disposition-judgment'), '已接受');
  equal(labelFor('MERGED', 'case-conclusion'), '已并入其他案件');
  equal(handlerLabel('CUSTOMS_COMPLIANCE'), '清关');
  equal(handlerLabel('SOMETHING_NEW'), 'SOMETHING_NEW');
});

// Covers: 处置请求被替代优先于判断；没有判断是「等对方答复」。
test('处置请求状态', () => {
  equal(dispositionStatus({}).label, '等对方答复');
  equal(dispositionStatus({ judgment: 'ACCEPTED' }).label, '已接受');
  equal(dispositionStatus({ judgment: 'ACCEPTED', supersededBy: 'REQ-2' }).label, '已替代');
});
