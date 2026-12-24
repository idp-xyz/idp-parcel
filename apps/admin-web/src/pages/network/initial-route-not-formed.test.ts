import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { evidenceGapStep, initialRouteNotFormedReasonLabels, notFormedSteps, pendingCostStep, redrivenOnceFixed } from './initial-route-not-formed';

const line = (reference: string) => (reference === 'SYN-LINE-CN-SG-01@1' ? '深圳 → 新加坡' : reference);

// Covers: 词表就是读口 reason 筛选维的那几个词（并列的等人定，不在里面），每格都有白话、都说得出补什么。
test('原因词表照读口的筛选维，每格都说得出补什么', () => {
  const reasons = Object.keys(initialRouteNotFormedReasonLabels);
  deepEqual(reasons, [
    'ROUTE_EVIDENCE_NOT_CONFIGURED',
    'CANDIDATE_SPACE_NOT_ESTABLISHED',
    'CANDIDATE_EVIDENCE_INCOMPLETE',
    'RANKING_FORM_NOT_CONFIGURED',
    'CANDIDATE_COSTS_PENDING',
    'CANDIDATE_COSTS_UNPRICEABLE',
    'CANDIDATE_COST_CURRENCIES_DIFFER',
    'COST_SOURCE_NOT_CONFIGURED',
  ]);
  for (const reason of reasons) {
    const steps = notFormedSteps({ reason }, line);
    ok(steps.length > 0 && !steps[0].text.includes('不认得'), reason);
    // 补得了的都带着去哪一页；补不了的不给一条走不通的路。
    equal(steps.every((step) => step.to), redrivenOnceFixed({ reason }), reason);
  }
  match(notFormedSteps({ reason: 'SYN-UNKNOWN' }, line)[0].text, /SYN-UNKNOWN/);
});

test('成本算不出的说出哪条线路第几段缺什么，并带着去那一页', () => {
  const card = pendingCostStep({ candidate: 'SYN-LINE-CN-SG-01@1', ordinal: 2, cause: 'PLAN_NOT_REGISTERED', plan: 'SYN-PC-COST/1' }, line);
  equal(card.text, '「深圳 → 新加坡」第 2 段引用的价格表 SYN-PC-COST/1 还没登。');
  equal(card.to?.hash, '#/price-card-catalog');
  const rate = pendingCostStep({ candidate: 'SYN-LINE-CN-SG-01@1', ordinal: 1, cause: 'EVALUATION_PENDING', plan: 'SYN-PC-COST/1', issues: ['EXCHANGE_RATE_UNRESOLVED'] }, line);
  match(rate.text, /EXCHANGE_RATE_UNRESOLVED/);
  equal(rate.to?.hash, '#/reference-series');
  equal(pendingCostStep({ candidate: 'SYN-LINE-A@1', ordinal: 1, cause: 'LEG_BASIS_MISSING' }, line).to?.hash, '#/network-catalog?show=lines&q=SYN-LINE-A');
  // 重量要客户补报或称出来，没有哪一页能登它。
  equal(pendingCostStep({ candidate: 'SYN-LINE-A@1', ordinal: 1, cause: 'PARCEL_FACTS_MISSING' }, line).to, undefined);
});

test('有缺口明细的逐条说，没有明细的只说大类', () => {
  const pendingCosts = [1, 2].map((ordinal) => ({ candidate: 'SYN-LINE-A@1', ordinal, cause: 'PLAN_NOT_REGISTERED', plan: 'SYN-PC/1' }));
  equal(notFormedSteps({ reason: 'CANDIDATE_COSTS_PENDING', pendingCosts }, line).length, 2);
  match(notFormedSteps({ reason: 'CANDIDATE_COSTS_PENDING' }, line)[0].text, /还没记明细/);
});

test('地址缺要素的说缺哪几样，不给去登记的路；口岸的带着去清关设置', () => {
  const gap = (reference: string) => evidenceGapStep({ reference, scope: 'CANDIDATE', reassessment: 'X' });
  match(gap('GEO_ELEMENTS_MISSING/SENDER_POSTAL_CODE+DELIVERY_COUNTRY').text, /^地址缺寄件邮编、收件国家。/);
  match(gap('CUSTOMS_ENDPOINT_COUNTRY_MISSING/DESTINATION').text, /^地址缺收件国家。/);
  equal(gap('GEO_ELEMENTS_MISSING/DELIVERY_COUNTRY').to, undefined);
  match(gap('CUSTOMS_PORT_COUNTRY_MISSING/SYN-PORT-01').text, /SYN-PORT-01 没登是哪个国家/);
  match(gap('CUSTOMS_PORT_MISSING/SYN-PORT-02').text, /SYN-PORT-02 还没登/);
  match(gap('CUSTOMS_PORT_PATH_CATALOG_EMPTY/IMPORT').text, /^进口申报路径一条都没登/);
  match(gap('CUSTOMS_PORT_PATH_CATALOG_EMPTY').text, /^申报路径一条都没登/);
  equal(gap('CUSTOMS_PORT_MISSING/SYN-PORT-02').to?.hash, '#/compliance-rules');
  match(gap('SYN-GAP').text, /SYN-GAP/);
});

// Covers: 缺的全是地址或重量的，登什么都补不上，不说「补好以后系统会自动再定」；还缺别的就照说。
test('补好以后会不会自动再定', () => {
  const gap = (reference: string) => ({ reference, scope: 'S', reassessment: 'R' });
  const incomplete = (...references: string[]) => redrivenOnceFixed({ reason: 'CANDIDATE_EVIDENCE_INCOMPLETE', gaps: references.map(gap) });
  equal(incomplete('GEO_ELEMENTS_MISSING/DELIVERY_POSTAL_CODE', 'GEO_PROJECTION_NOT_CARRIED'), false);
  equal(incomplete('GEO_ELEMENTS_MISSING/DELIVERY_POSTAL_CODE', 'CUSTOMS_PORT_MISSING/SYN-PORT'), true);
  const costs = (...causes: string[]) => redrivenOnceFixed({ reason: 'CANDIDATE_COSTS_PENDING', pendingCosts: causes.map((cause) => ({ candidate: 'A@1', ordinal: 1, cause })) });
  equal(costs('PARCEL_FACTS_MISSING'), false);
  equal(costs('PARCEL_FACTS_MISSING', 'LEG_BASIS_MISSING'), true);
});
