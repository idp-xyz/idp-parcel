import { test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import type { InitialRouteNotFormedRecord } from './api';
import { initialRouteNotFormedReasonLabels, notFormedGuidanceOf, pendingCostStep } from './initial-route-not-formed';

const row = (over: Partial<InitialRouteNotFormedRecord>): InitialRouteNotFormedRecord => ({
  customerAccountId: 'SYN-CUSTOMER-01',
  shipmentRequestId: 'SYN-REQ-01',
  acceptanceBaseline: 'SYN-VER-01',
  declaredParcelId: 'SYN-PARCEL-01',
  servicePurpose: 'NETWORK_SERVICE',
  reason: 'CANDIDATE_COSTS_PENDING',
  acceptedAt: '2026-12-10T08:00:00Z',
  settledAt: '2026-12-10T08:00:01Z',
  ...over,
});

// Covers: 词表就是读口 reason 筛选维的那几个词（并列不在本册），每格都有白话。
test('原因词表照读口的筛选维，并列不在本册', () => {
  deepEqual(Object.keys(initialRouteNotFormedReasonLabels), [
    'ROUTE_EVIDENCE_NOT_CONFIGURED',
    'CANDIDATE_SPACE_NOT_ESTABLISHED',
    'CANDIDATE_EVIDENCE_INCOMPLETE',
    'RANKING_FORM_NOT_CONFIGURED',
    'CANDIDATE_COSTS_PENDING',
    'CANDIDATE_COSTS_UNPRICEABLE',
    'CANDIDATE_COST_CURRENCIES_DIFFER',
    'COST_SOURCE_NOT_CONFIGURED',
  ]);
});

// Covers: 成本待判断逐处缺口说成一条：哪条线路第几段、缺哪张卡、去哪一页；问题码原样列出。
test('成本待判断的缺口说出线路、段、卡与该去的页', () => {
  const card = pendingCostStep({ candidate: 'SYN-LINE-CN-SG-01@1', ordinal: 2, cause: 'PLAN_NOT_REGISTERED', plan: 'SYN-PC-COST/1' });
  equal(card, '线路 SYN-LINE-CN-SG-01（第 1 版）第 2 段引用的价格表 SYN-PC-COST/1 还没登：到「价格表」登这张价格表。');
  const rate = pendingCostStep({
    candidate: 'SYN-LINE-CN-SG-01@1',
    ordinal: 1,
    cause: 'EVALUATION_PENDING',
    plan: 'SYN-PC-COST/1',
    issues: ['EXCHANGE_RATE_UNRESOLVED'],
  });
  match(rate, /EXCHANGE_RATE_UNRESOLVED/);
  match(rate, /「汇率与燃油费率」/);
  match(pendingCostStep({ candidate: 'SYN-LINE-A@1', ordinal: 1, cause: 'LEG_BASIS_MISSING' }), /「网络与网点」点开这条线路/);
  match(pendingCostStep({ candidate: 'SYN-LINE-A@1', ordinal: 2, cause: 'LEG_CURRENCIES_DIFFER' }), /「网络与网点」给这项服务的选线规则定比较币种/);
});

// Covers: 有缺口明细逐条说；没有明细（缺口开始记录之前停住的）只说大类，不编一条。
test('没有缺口明细时只说大类', () => {
  const detailed = notFormedGuidanceOf(row({
    pendingCosts: [{ candidate: 'SYN-LINE-A@1', ordinal: 1, cause: 'PLAN_NOT_REGISTERED', plan: 'SYN-PC/1' }],
  }));
  equal(detailed.steps.length, 1);
  match(detailed.steps[0], /SYN-PC\/1/);
  const bare = notFormedGuidanceOf(row({}));
  equal(bare.steps.length, 1);
  match(bare.steps[0], /还没记缺口明细/);
});

// Covers: 登记推得动的各格登好会自动再判，成本计算没接上那一格推不动、说去找系统管理员；网络没登指到选线规则。
test('登记推不动的那一格如实说', () => {
  ok(notFormedGuidanceOf(row({ reason: 'ROUTE_EVIDENCE_NOT_CONFIGURED' })).redrivenByRegistration);
  match(notFormedGuidanceOf(row({ reason: 'ROUTE_EVIDENCE_NOT_CONFIGURED' })).steps[0], /选线规则/);
  const unwired = notFormedGuidanceOf(row({ reason: 'COST_SOURCE_NOT_CONFIGURED' }));
  equal(unwired.redrivenByRegistration, false);
  match(unwired.steps[0], /系统管理员/);
});

// Covers: 证据不全按缺口说：地址缺要素受理后不再改，要人处理；口岸缺国家去口岸页。
test('证据不全按缺口说', () => {
  const guidance = notFormedGuidanceOf(row({
    reason: 'CANDIDATE_EVIDENCE_INCOMPLETE',
    gaps: [
      { reference: 'GEO_ELEMENTS_MISSING/DELIVERY_COUNTRY', scope: 'CANDIDATE', reassessment: 'GEO_ELEMENTS_SUPPLEMENTED/DELIVERY_COUNTRY' },
      { reference: 'CUSTOMS_PORT_COUNTRY_MISSING/SYN-PORT-01', scope: 'CANDIDATE', reassessment: 'X' },
      { reference: 'CUSTOMS_PORT_MISSING/SYN-PORT-02', scope: 'CANDIDATE', reassessment: 'X' },
      { reference: 'CUSTOMS_PORT_PATH_CATALOG_EMPTY/IMPORT', scope: 'CANDIDATE', reassessment: 'X' },
    ],
  }));
  match(guidance.steps[0], /受理后不再改/);
  match(guidance.steps[1], /「口岸与申报路径」/);
  match(guidance.steps[2], /口岸还没登（SYN-PORT-02）/);
  match(guidance.steps[3], /^进口申报路径一条都没登/);
});
