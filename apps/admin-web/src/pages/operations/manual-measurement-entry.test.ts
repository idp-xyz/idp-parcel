import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { buildGuidedPayload } from '../../components/guided-form/guided-forms';
import {
  manualMeasurementForm,
  manualMeasurementInvalidationForm,
  manualMeasurementInvalidationOutcomeLabels,
  manualMeasurementInvalidationProblemNote,
  manualMeasurementOutcomeLabels,
  manualMeasurementProblemNote,
} from './manual-measurement-entry';

const bag = {
  sourceId: 'MANUAL-MEAS-1',
  node: 'SYN-NODE-SHA-HUB',
  objectKind: 'CONSOLIDATION_UNIT',
  objectId: 'SYN-CU-1',
  location: 'SYN-BENCH-2',
  basis: 'SYN-SEAL-1',
  performedBy: 'SYN-OPERATOR-1',
  evidenceRef: 'SYN-WEIGH-SHEET-1',
  occurredAt: '2026-12-09T10:00:00+08:00',
  weightValue: '12.40',
  weightUnit: 'KG',
  length: '60',
  width: '40',
  height: '40',
  dimensionUnit: 'CM',
  originalDocument: 'SYN-WEIGH-SHEET-1',
};

// Covers: 照称量单给袋子登一次称重量方，组装成手工测量口的载荷，格名就是载荷的键，一格不多一格不少。
test('袋子的称重量方组装成手工测量口的载荷', () => {
  const built = buildGuidedPayload(manualMeasurementForm, bag);
  equal(built.ok, true);
  if (!built.ok) return;
  deepEqual(built.payload, bag);
});

// Covers: 重量与长宽高都必填、所凭原件必填——缺一格在表单上就拦下，与口上「缺一样不收」同一组。
test('缺毛重、缺一边或缺原件都拦下', () => {
  for (const key of ['weightValue', 'weightUnit', 'width', 'dimensionUnit', 'originalDocument', 'objectKind']) {
    equal(buildGuidedPayload(manualMeasurementForm, { ...bag, [key]: '' }).ok, false, key);
  }
});

// Covers: 答案按登记口的原名译出；不收的那一格说到要改什么，含「不能晚于此刻」；没授予时指到去哪里授。
test('答案与问题码说到去改什么', () => {
  ok(manualMeasurementOutcomeLabels.NOT_ACCEPTED.includes('不能晚于此刻'));
  ok(manualMeasurementOutcomeLabels.MEASUREMENT_RECORDED.includes('重算'));
  ok(manualMeasurementProblemNote('OPERATOR_NOT_GRANTED').includes('录入称重量方'));
});

const voiding = {
  sourceId: 'MANUAL-VOID-1',
  targetSourceId: 'MANUAL-MEAS-1',
  reason: '称量时间录错',
  performedBy: 'SYN-OPERATOR-1',
  evidenceRef: 'SYN-CORRECTION-1',
  occurredAt: '2026-12-09T11:00:00+08:00',
  originalDocument: 'SYN-CORRECTION-1',
};

// Covers: 作废只指回被作废那一笔的来源标识、不带数字，组装成手工作废口的载荷；指向哪一笔与所凭原件缺一格就拦下。
test('作废一笔称重量方组装成手工作废口的载荷', () => {
  const built = buildGuidedPayload(manualMeasurementInvalidationForm, voiding);
  equal(built.ok, true);
  if (!built.ok) return;
  deepEqual(built.payload, voiding);
  for (const key of ['targetSourceId', 'reason', 'originalDocument']) {
    equal(buildGuidedPayload(manualMeasurementInvalidationForm, { ...voiding, [key]: '' }).ok, false, key);
  }
});

// Covers: 作废口的每一种答案都译成中文；记下时说清费用照仍有效的那一笔重算，不收时说到「不能晚于此刻」。
test('作废的答案都有中文、说到下一步', () => {
  for (const outcome of ['INVALIDATION_RECORDED', 'EXISTING_RESULT', 'SOURCE_CONFLICT', 'NOT_ACCEPTED', 'TARGET_MISSING', 'ALREADY_VOID', 'TARGET_AT_ANOTHER_NODE']) {
    ok(manualMeasurementInvalidationOutcomeLabels[outcome], outcome);
  }
  ok(manualMeasurementInvalidationOutcomeLabels.INVALIDATION_RECORDED.includes('重算'));
  ok(manualMeasurementInvalidationOutcomeLabels.NOT_ACCEPTED.includes('不能晚于此刻'));
  ok(manualMeasurementInvalidationProblemNote('OPERATOR_NOT_GRANTED').includes('录入称重量方'));
});
