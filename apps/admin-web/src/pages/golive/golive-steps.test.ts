import { afterEach, test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { nextTargetOf, type CheckState } from './golive-judge';
import { effectiveAccountConditions, goLiveSteps, resolutionKeyVerdict } from './golive-steps';
import {
  absenceUnprovable,
  accountUseVerdict,
  amountRoundingVerdict,
  billingMomentVerdict,
  chargeCodesOf,
  deliveredSegmentAdoptionVerdict,
  deliveryConditionVerdict,
  estimateVerdict,
  productFormVerdict,
  productOverlapVerdict,
  versionInUse,
  feeItemMappingVerdict,
  ledgerBookVerdict,
  feeItemTermsVerdict,
  gateRulesVerdict,
  connectionTravelVerdict,
  inForceCountVerdict,
  lineCostBasisVerdict,
  nodeCalendarVerdict,
  nodeZoneVerdict,
  borderSidesInUse,
  caseRequirementSidesVerdict,
  declarationPathSidesVerdict,
  importJurisdictionVerdict,
  milestoneCoverageVerdict,
  disclosureCoverageVerdict,
  claimScopeVerdict,
  clearanceTrialVerdict,
  compensationTermsVerdict,
  decisionHoldersVerdict,
  releaseReadingVerdict,
  operatingConversionVerdict,
  policyInForceVerdict,
  prepaidBalanceVerdict,
  prepaidFreezeRequired,
  productChannelVerdict,
  routeStrategyVerdict,
  freezeFormVerdict,
  seriesFreshnessVerdict,
  settlementMomentVerdict,
  singleVersionVerdict,
  sourcingVerdict,
  statementVerdict,
  supplierCostTriggerVerdict,
  supplierPayableVerdict,
  triageRuleVerdict,
} from './golive-verdicts';
import type { NetworkVersionRecord } from '../network/api';
import type { SettlementParameterRow } from '../settlement/parameters';

const met: CheckState = { kind: 'met' };
const unmet: CheckState = { kind: 'unmet' };

function stepNumbered(number: number) {
  const step = goLiveSteps.find((candidate) => candidate.number === number);
  if (!step) throw new Error(`没有第 ${number} 步`);
  return step;
}

test('第 5 步的判据按依赖排：合同之后是结算政策与客户服务规则，接单依据在接单规则包之后、供应商协议之前，渠道两项殿后', () => {
  deepEqual(
    stepNumbered(5).checks.map((check) => [check.label, check.page, check.optional ?? false]),
    [
      ['至少一个服务产品已发布', 'service-products', false],
      ['每个在用的服务产品版本都已登记服务形态', 'service-products', false],
      ['每个在用的网络服务产品版本都已声明交付条件', 'service-products', false],
      ['同一服务产品没有两个版本同时在用', 'service-products', false],
      ['接受前财务控制已发布', 'commercial-policies', false],
      ['价格政策已登记', 'commercial-policies', false],
      ['授权规则已发布', 'commercial-policies', false],
      ['至少一份客户合同已生效', 'party-contracts', false],
      ['结算政策已发布', 'commercial-policies', false],
      ['客户服务规则已发布', 'commercial-policies', false],
      ['接单规则包已登记', 'commercial-policies', false],
      ['每个在用的客户账户都已登记接单依据', 'party-contracts', false],
      ['至少一份供应商协议已发布', 'supplier-workspace', false],
      ['每个要出面单的服务产品版本都有产品渠道设置', 'service-products', false],
      ['产品渠道设置中的每个渠道都有生效的账号使用授权', 'service-products', false],
    ],
  );
});

test('登完规则包、还没给账户登接单依据时，第 5 步领去合同页，不先去供应商与采购', () => {
  const checks = stepNumbered(5).checks.map((check) => ({
    page: check.page,
    optional: check.optional,
    state: ['每个在用的客户账户都已登记接单依据', '至少一份供应商协议已发布', '每个要出面单的服务产品版本都有产品渠道设置'].includes(check.label) ? unmet : met,
  }));
  equal(nextTargetOf(checks, stepNumbered(5).pages[0]).page, 'party-contracts');
});

const effective = (accountId: string) => ({ accountId, status: 'EFFECTIVE' });
const retired = (accountId: string) => ({ accountId, status: 'DEACTIVATED' });

test('接单依据要每个在用的客户账户都登了才算做到，一个在用账户都没有不算', () => {
  deepEqual(resolutionKeyVerdict([effective('SYN-ACCOUNT-01')], []), { met: false, fact: '1 个在用的客户账户中 0 个已登记接单依据' });
  deepEqual(resolutionKeyVerdict([effective('SYN-ACCOUNT-01'), effective('SYN-ACCOUNT-02')], [{ customerAccountId: 'SYN-ACCOUNT-01' }]), {
    met: false,
    fact: '2 个在用的客户账户中 1 个已登记接单依据',
  });
  deepEqual(
    resolutionKeyVerdict([effective('SYN-ACCOUNT-01'), effective('SYN-ACCOUNT-02')], [{ customerAccountId: 'SYN-ACCOUNT-01' }, { customerAccountId: 'SYN-ACCOUNT-02' }]),
    { met: true, fact: '2 个在用的客户账户中 2 个已登记接单依据' },
  );
  deepEqual(resolutionKeyVerdict([], []), { met: false, fact: '0 个在用的客户账户中 0 个已登记接单依据' });
});

test('停用的账户不计入：没登键的停用账户不卡这一步，停用账户登过的键也不顶在用账户的数', () => {
  deepEqual(resolutionKeyVerdict([effective('SYN-ACCOUNT-01'), retired('SYN-ACCOUNT-02')], [{ customerAccountId: 'SYN-ACCOUNT-01' }]), {
    met: true,
    fact: '1 个在用的客户账户中 1 个已登记接单依据',
  });
  deepEqual(resolutionKeyVerdict([effective('SYN-ACCOUNT-01'), retired('SYN-ACCOUNT-02')], [{ customerAccountId: 'SYN-ACCOUNT-02' }]), {
    met: false,
    fact: '1 个在用的客户账户中 0 个已登记接单依据',
  });
  deepEqual(effectiveAccountConditions.filters.status, ['EFFECTIVE']);
});

test('空租户做完规则、还没签合同时，第 5 步先领去合同页而不是去登规则包', () => {
  const checks = stepNumbered(5).checks.map((check) => ({
    page: check.page,
    optional: check.optional,
    state: [
      '至少一份客户合同已生效',
      '结算政策已发布',
      '客户服务规则已发布',
      '接单规则包已登记',
      '每个在用的客户账户都已登记接单依据',
      '至少一份供应商协议已发布',
      '每个要出面单的服务产品版本都有产品渠道设置',
      '产品渠道设置中的每个渠道都有生效的账号使用授权',
    ].includes(check.label)
      ? unmet
      : met,
  }));
  equal(nextTargetOf(checks, stepNumbered(5).pages[0]).page, 'party-contracts');
});

test('第 2 步要求三条审批与复核规则都登了，均直达对应的审批规则', () => {
  const step = stepNumbered(2);
  equal(step.checks[0].page, 'operator-access');
  const rules = step.checks.filter((check) => check.label.endsWith('规则已登记'));
  const checks = rules.map((rule, index) => ({ ...rule, state: { kind: index === 1 ? 'unmet' : 'met' } as CheckState }));
  deepEqual(nextTargetOf(checks, step.pages[0]), { page: 'approval-rules', hash: '#/approval-rules?kind=priceCardApproval' });
  deepEqual(
    rules.map((check) => [check.label, check.page, check.hash, check.optional ?? false]),
    [
      ['商业发布稿的审批规则已登记', 'approval-rules', '#/approval-rules', false],
      ['价卡发布的审批规则已登记', 'approval-rules', '#/approval-rules?kind=priceCardApproval', false],
      ['汇率、燃油费率与分区表的复核规则已登记', 'approval-rules', '#/approval-rules?kind=referenceReview', false],
    ],
  );
});

const labelsOf = (number: number) => stepNumbered(number).checks.map((check) => [check.label, check.page, check.optional ?? false]);

test('第 6、7、8、9 步各补的判据：方案单版、金额取整与择优取数排在成本价卡之后，网点日历与成本依据排在线路之后', () => {
  deepEqual(labelsOf(6).slice(0, 2), [
    ['汇率已登记', 'reference-series', false],
    ['汇率与费率都没过期', 'reference-series', true],
  ]);
  deepEqual(labelsOf(6).slice(4, 7), [
    ['同一价格方案没有两个版本同时在用', 'price-card-catalog', false],
    ['每张在用的价卡都已声明金额取整', 'price-card-catalog', false],
    ['产品能走的每个渠道都已参加比价', 'label-transactions', false],
  ]);
  deepEqual(labelsOf(7).slice(4), [
    ['每项服务都定了怎么选线路，而且只有一份', 'network-catalog', false],
    ['每份选线规则都定了还剩几段路时不再改道', 'network-catalog', false],
    ['在用线路经过的每个网点都写了处理多久', 'network-catalog', false],
    ['在用线路经过的每条运输都写了路上多久', 'network-catalog', false],
    ['每条在用线路的各段都挂了成本价', 'network-catalog', false],
  ]);
  deepEqual(labelsOf(8), [
    ['在用线路跨境的每一侧都有生效的申报路径', 'compliance-rules', false],
    ['在用线路跨境的每一侧都已登记「何时要立清关单」', 'compliance-rules', false],
    ['要立清关单的每个辖区都已登记放行结果的读法', 'compliance-rules', false],
    ['放行检查目录已登记', 'compliance-rules', false],
    ['需等待放行的每个作业步骤都已登记税费付款规则与毛重差异规则', 'compliance-rules', false],
    ['在用线路经过的每个网点都已登记关务区域', 'compliance-rules', false],
    ['有进口清关时，网点关务区域写国家码、进口辖区登了覆盖', 'compliance-rules', false],
  ]);
  // 关务区域与两条规则有了读口，不再留给人核。
  equal(stepNumbered(8).manual, undefined);
  deepEqual(labelsOf(9), [
    ['生效的状态归类收了主要动态', 'tracking-judgment-rules', false],
    ['定好了出了异常怎么处理', 'tracking-judgment-rules', false],
    ['有生效合同的每家客户都定了查件看得到什么', 'disclosure-policies', false],
    ['每份生效的客户合同都已设定可索赔范围', 'claim-prerequisites', false],
    ['合同保的每种索赔，在用的客户服务规则都写了怎么赔', 'commercial-policies', false],
    ['索赔从登记到核定赔付，每一步都有人能办', 'operator-access', false],
  ]);
});

test('第 10 步拆成逐本参数的判据，除账套只作提醒外每项都必做，信用状况没有读口留给人核', () => {
  deepEqual(labelsOf(10), [
    ['至少一台扫描设备在用', 'work-devices', false],
    ['至少开立一个结算账户', 'settlement-parameters', false],
    ['每个应收结算账户都已采用计费时点', 'settlement-parameters', false],
    ['做接受前财务控制的客户，其应收结算账户都已采用受理前估价', 'settlement-parameters', false],
    ['财务控制使用预付冻结时，已有到账记入客户余额', 'settlement-application', false],
    ['在用价卡上的每个计价费用代码都已映射到费用项目', 'charge-codes', false],
    ['在用销售价卡映射到的每个费用项目都定了几时算数与归在哪天', 'fee-items', false],
    ['结算时点「确认费用」与「截单出账」都已登记', 'settlement-parameters', false],
    ['每个应收结算账户都已登记对账安排与对账周期', 'settlement-parameters', false],
    ['每家有协议的供应商都已登记应付账户、审核授权与升级上限', 'settlement-parameters', false],
    ['协议里要收费的每种情形都已登记供应商成本触发', 'settlement-parameters', false],
    ['经营口径已采用', 'settlement-parameters', false],
    ['在用价卡涉及多种币种时，每种外币都已登记本位币换算', 'settlement-parameters', false],
    ['每家在用的公司主体都已登记账套', 'ledger-books', true],
  ]);
  equal(stepNumbered(10).manual?.some((line) => line.includes('信用状况')), true);
});

test('第 11 步从运单走到签收：出面单、收寄排在签收之前，签收之后看走过的段采用了运输委托或声明了自营', () => {
  deepEqual(labelsOf(11), [
    ['至少一票运单已受理并取得运单号', 'shipment-request-inquiry', false],
    ['至少一张面单已成功出单', 'label-transactions', false],
    ['至少一件包裹已收寄', 'node-operations-review', false],
    ['至少一件包裹已签收', 'transport-fulfillment-review', false],
    ['已签收包裹走过的运输段都定了是谁运的（委托或本公司自己运）', 'transport-fulfillment-review', false],
  ]);
});

const now = new Date('2026-12-10T08:00:00Z');
const since = '2026-11-01T00:00:00Z';

test('网点日历只看在用线路此刻那一版连接的两端；过期的日历、别的对象的日历不算', () => {
  const lines: NetworkVersionRecord[] = [
    { code: 'SYN-LINE-01', version: 1, effectiveFrom: since, segments: ['SYN-CONN-01', 'SYN-CONN-02'] },
    { code: 'SYN-LINE-02', version: 1, effectiveFrom: '2027-01-01T00:00:00Z', segments: ['SYN-CONN-03'] },
  ];
  const connections: NetworkVersionRecord[] = [
    { code: 'SYN-CONN-01', version: 1, effectiveFrom: since, fromNode: 'SYN-NODE-OLD', toNode: 'SYN-NODE-B' },
    { code: 'SYN-CONN-01', version: 2, effectiveFrom: since, fromNode: 'SYN-NODE-A', toNode: 'SYN-NODE-B' },
    { code: 'SYN-CONN-02', version: 1, effectiveFrom: since, fromNode: 'SYN-NODE-B', toNode: 'SYN-NODE-C' },
    { code: 'SYN-CONN-03', version: 1, effectiveFrom: since, fromNode: 'SYN-NODE-C', toNode: 'SYN-NODE-D' },
  ];
  const calendars: NetworkVersionRecord[] = [
    { version: 1, effectiveFrom: since, targetKind: 'NODE', targetCode: 'SYN-NODE-A', processingMinutes: 240 },
    { version: 1, effectiveFrom: since, effectiveTo: '2026-12-01T00:00:00Z', targetKind: 'NODE', targetCode: 'SYN-NODE-B', processingMinutes: 240 },
    { version: 1, effectiveFrom: since, targetKind: 'LINE', targetCode: 'SYN-NODE-C', processingMinutes: 240 },
  ];
  deepEqual(nodeCalendarVerdict(lines, connections, calendars, now), { met: false, fact: '缺：SYN-NODE-B、SYN-NODE-C' });
  // 在用那一版没登处理时长，同没登日历：路线规划排不出这个网点的时刻。
  const untimed = [...calendars, { version: 2, effectiveFrom: since, targetKind: 'NODE', targetCode: 'SYN-NODE-B', deliveryMinutes: 540 }];
  deepEqual(nodeCalendarVerdict(lines, connections, untimed, now), { met: false, fact: '缺：SYN-NODE-B、SYN-NODE-C' });
  const complete = [
    ...calendars,
    { version: 2, effectiveFrom: since, targetKind: 'NODE', targetCode: 'SYN-NODE-B', processingMinutes: 0 },
    { version: 1, effectiveFrom: since, targetKind: 'NODE', targetCode: 'SYN-NODE-C', processingMinutes: 120 },
  ];
  deepEqual(nodeCalendarVerdict(lines, connections, complete, now), { met: true, fact: '3 个在用线路经过的网点均已齐备' });
  deepEqual(nodeCalendarVerdict([], connections, complete, now), { met: false, fact: '暂无在用的线路' });
});

test('运输时长只看在用线路此刻经过的连接：连接日历要登运输时长，登成派送时长的、过期的不算', () => {
  const lines: NetworkVersionRecord[] = [
    { code: 'SYN-LINE-01', version: 1, effectiveFrom: since, segments: ['SYN-CONN-01', 'SYN-CONN-02'] },
    { code: 'SYN-LINE-02', version: 1, effectiveFrom: '2027-01-01T00:00:00Z', segments: ['SYN-CONN-03'] },
    { code: 'SYN-LINE-LM', version: 1, effectiveFrom: since, soleNode: 'SYN-NODE-LM' },
  ];
  const calendars: NetworkVersionRecord[] = [
    { version: 1, effectiveFrom: since, targetKind: 'CONNECTION', targetCode: 'SYN-CONN-01', bufferMinutes: 1440 },
    { version: 1, effectiveFrom: since, targetKind: 'CONNECTION', targetCode: 'SYN-CONN-02', deliveryMinutes: 2880 },
    { version: 1, effectiveFrom: since, effectiveTo: '2026-12-01T00:00:00Z', targetKind: 'CONNECTION', targetCode: 'SYN-CONN-03', bufferMinutes: 60 },
  ];
  deepEqual(connectionTravelVerdict(lines, calendars, now), { met: false, fact: '缺：SYN-CONN-02' });
  const complete = [...calendars, { version: 2, effectiveFrom: since, targetKind: 'CONNECTION', targetCode: 'SYN-CONN-02', bufferMinutes: 0 }];
  deepEqual(connectionTravelVerdict(lines, complete, now), { met: true, fact: '2 条在用线路经过的运输均已齐备' });
  deepEqual(connectionTravelVerdict([lines[2]], [], now), { met: true, fact: '在用线路都不经运输' });
  deepEqual(connectionTravelVerdict([], complete, now), { met: false, fact: '暂无在用的线路' });
});

test('至少一个在用的：同一编码几版只数一个，截止了的与还没生效的不数', () => {
  const nodes: NetworkVersionRecord[] = [
    { code: 'SYN-NODE-A', version: 1, effectiveFrom: since, effectiveTo: '2026-12-01T00:00:00Z' },
    { code: 'SYN-NODE-A', version: 2, effectiveFrom: '2026-12-01T00:00:00Z' },
    { code: 'SYN-NODE-B', version: 1, effectiveFrom: since, effectiveTo: '2026-12-01T00:00:00Z' },
    { code: 'SYN-NODE-C', version: 1, effectiveFrom: '2027-01-01T00:00:00Z' },
  ];
  deepEqual(inForceCountVerdict(nodes, '个', now), { met: true, fact: '在用 1 个' });
  deepEqual(inForceCountVerdict(nodes.slice(2), '个', now), { met: false, fact: '暂无在用的' });
});

test('成本依据逐段对：缺哪条线路的第几段就说哪一段', () => {
  const lines: NetworkVersionRecord[] = [
    { code: 'SYN-LINE-01', version: 1, effectiveFrom: since, segments: ['SYN-CONN-01', 'SYN-CONN-02'], costBases: [{ segmentIndex: 0, kind: 'PRICE_CARD', reference: 'SYN-PLAN-01' }] },
    { code: 'SYN-LINE-02', version: 1, effectiveFrom: since, segments: ['SYN-CONN-03'], costBases: [{ segmentIndex: 0, kind: 'PRICE_CARD', reference: 'SYN-PLAN-02' }] },
  ];
  deepEqual(lineCostBasisVerdict(lines, now), { met: false, fact: '缺：SYN-LINE-01 第 2 段' });
});

const card = (planId: string, planVersion: string, extra: Partial<{ effectiveTo: string; retiredAt: string; selectionEndsAt: string }> = {}) => ({
  planId,
  planVersion,
  effectiveFrom: since,
  ...extra,
});

test('同一方案两版同时在用要报；退役、截止或过期的那版不算', () => {
  deepEqual(singleVersionVerdict([card('SYN-PLAN-01', 'v1'), card('SYN-PLAN-01', 'v2'), card('SYN-PLAN-02', 'v1')], now), {
    met: false,
    fact: '多个版本同时在用：SYN-PLAN-01（v1、v2）',
  });
  deepEqual(
    singleVersionVerdict(
      [card('SYN-PLAN-01', 'v1', { retiredAt: '2026-12-01T00:00:00Z' }), card('SYN-PLAN-01', 'v2'), card('SYN-PLAN-02', 'v1', { effectiveTo: '2026-12-01T00:00:00Z' }), card('SYN-PLAN-02', 'v2')],
      now,
    ),
    { met: true, fact: '在用的 2 个方案均只有一个版本' },
  );
});

test('金额取整与费用项目映射都看价卡文档：缺取整的卡、没映射的计价费用代码逐个说出', () => {
  const documents = [
    { planId: 'SYN-PLAN-01', planVersion: 'v1', document: { baseChargeCode: 'SYN_FREIGHT', amountRounding: { mode: 'HALF_UP' }, surchargeRules: [{ code: 'SYN_FUEL' }], totalChargeBounds: { minimum: {} } } },
    { planId: 'SYN-PLAN-02', planVersion: 'v1', document: { baseChargeCode: 'SYN_FREIGHT', rules: [{ code: 'SYN_HANDLING' }] } },
    { planId: 'SYN-PLAN-03', planVersion: 'v1', document: undefined },
  ];
  deepEqual(amountRoundingVerdict(documents), { met: false, fact: '缺：SYN-PLAN-02@v1、SYN-PLAN-03@v1' });
  deepEqual(chargeCodesOf(documents[0].document), ['MINIMUM_CHARGE', 'SYN_FREIGHT', 'SYN_FUEL']);
  const mapping = (code: string, item: string): SettlementParameterRow => ({ register: 'fee-item-mapping', fields: { pricing_charge_code: code, fee_item: item } });
  deepEqual(feeItemMappingVerdict([mapping('SYN_FREIGHT', 'SYN-FEE-01'), mapping('SYN_FUEL', 'SYN-FEE-02')], documents), {
    met: false,
    fact: '缺：MINIMUM_CHARGE、SYN_HANDLING',
  });
  deepEqual(feeItemMappingVerdict([], []), { met: false, fact: '暂无在用的价卡' });
});

const row = (register: string, fields: Record<string, string>): SettlementParameterRow => ({ register, fields });
const receivable = (account: string, customer: string) => row('settlement-account', { account_id: account, direction: 'RECEIVABLE', counterparty_id: customer });

test('应收结算账户逐个对计费时点、对账安排与对账周期；应付账户不算', () => {
  const rows = [
    receivable('SYN-SA-01', 'SYN-ACCOUNT-01'),
    receivable('SYN-SA-02', 'SYN-ACCOUNT-02'),
    row('settlement-account', { account_id: 'SYN-SA-AP', direction: 'PAYABLE' }),
    row('shipment-billing-moment-adoption', { account_id: 'SYN-SA-01' }),
    row('statement-arrangement', { account_id: 'SYN-SA-01' }),
    row('statement-cycle', { account_id: 'SYN-SA-02' }),
  ];
  deepEqual(billingMomentVerdict(rows), { met: false, fact: '缺：SYN-SA-02' });
  deepEqual(statementVerdict(rows), { met: false, fact: '缺：SYN-SA-01（对账周期）、SYN-SA-02（对账安排）' });
  deepEqual(billingMomentVerdict([]), { met: false, fact: '暂无应收结算账户' });
});

test('在用销售价卡映射到的费用项目逐个对几时算数与归在哪天，结算时点两步都要登', () => {
  const rows = [
    row('fee-item-mapping', { pricing_charge_code: 'SYN_FREIGHT', fee_item: 'SYN-FEE-01' }),
    row('fee-item-mapping', { pricing_charge_code: 'SYN_FUEL', fee_item: 'SYN-FEE-01' }),
    row('fee-item-mapping', { pricing_charge_code: 'SYN_HANDLING', fee_item: 'SYN-FEE-02' }),
    row('fee-item-mapping', { pricing_charge_code: 'SYN_RETIRED_CODE', fee_item: 'SYN-FEE-09' }),
    row('charge-confirmation-condition', { fee_item: 'SYN-FEE-01' }),
    row('charge-attribution', { fee_item: 'SYN-FEE-01' }),
    row('charge-confirmation-condition', { fee_item: 'SYN-FEE-02' }),
    row('settlement-moment', { moment: 'CONFIRM' }),
  ];
  const cards = [
    { planId: 'SYN-PLAN-01', planVersion: 'v1', direction: 'SELL', document: { baseChargeCode: 'SYN_FREIGHT', rules: [{ code: 'SYN_HANDLING' }] } },
    { planId: 'SYN-PLAN-02', planVersion: 'v1', direction: 'BUY', document: { baseChargeCode: 'SYN_RETIRED_CODE', rules: [] } },
  ];
  // 只在供应商价卡上、只记成本的 SYN-FEE-09 不用定。
  deepEqual(feeItemTermsVerdict(rows, cards), { met: false, fact: '缺：SYN-FEE-02（归在哪天）' });
  deepEqual(feeItemTermsVerdict(rows, cards.slice(1)), { met: false, fact: '暂无在用的销售价卡' });
  deepEqual(feeItemTermsVerdict([], cards), { met: false, fact: '在用销售价卡的计价费用代码尚未映射到费用项目' });
  deepEqual(settlementMomentVerdict(rows), { met: false, fact: '缺：截单出账' });
  deepEqual(settlementMomentVerdict([...rows, row('settlement-moment', { moment: 'CUT_OFF' })]), { met: true, fact: '两个时点均已登记' });
});

test('受理前估价照接受时的作用域认账户：合同→属于它的结算政策→（法人、相对方、币种、政策）对上的应收账户；相对方是客户参与方，不是客户账户', () => {
  // 参与方、客户账户、合同三套标识各不相同：曾经拿客户账户去比账户的相对方，夹具两边用同一个值时看不出来。
  const contracts = [
    { objectId: 'SYN-CONTRACT-01', version: 'v1', customerAccountId: 'SYN-ACCOUNT-01', bindings: [{ policyId: 'SYN-FIN-CONTROL-01' }] },
    { objectId: 'SYN-CONTRACT-02', version: 'v1', customerAccountId: 'SYN-ACCOUNT-02', bindings: [{ policyId: 'SYN-FIN-CONTROL-02' }] },
    { objectId: 'SYN-CONTRACT-03', version: 'v1', customerAccountId: 'SYN-ACCOUNT-03', bindings: [{ policyId: 'SYN-FIN-CONTROL-03' }] },
    { objectId: 'SYN-CONTRACT-04', version: 'v1', customerAccountId: 'SYN-ACCOUNT-04', bindings: [{ inapplicabilityBasis: 'SYN-BASIS-01' }] },
  ];
  const policy = (objectId: string, contractLabel: string, counterparty: string) => ({ objectId, contractLabel, legalEntity: 'SYN-LE-01', counterparty, currency: 'SYN-CUR-A' });
  const policies = [
    policy('SYN-SETTLE-01', 'SYN-CONTRACT-01/v1', 'SYN-PARTY-01'),
    policy('SYN-SETTLE-02', 'SYN-CONTRACT-02/v1', 'SYN-PARTY-02'),
  ];
  const account = (id: string, policyId: string, counterparty: string, direction = 'RECEIVABLE') =>
    row('settlement-account', {
      account_id: id,
      direction,
      legal_entity_id: 'SYN-LE-01',
      counterparty_id: counterparty,
      currency: 'SYN-CUR-A',
      settlement_policy_id: policyId,
      responsibility_basis: 'SYN-CONTRACT-01',
    });
  const rows = [
    account('SYN-SA-01', 'SYN-SETTLE-01', 'SYN-PARTY-01'),
    // 相对方写成客户账户的那一行对不上政策，不算。
    account('SYN-SA-02', 'SYN-SETTLE-02', 'SYN-ACCOUNT-02'),
    account('SYN-SA-02-AP', 'SYN-SETTLE-02', 'SYN-PARTY-02', 'PAYABLE'),
    row('pre-acceptance-estimate-adoption', { account_id: 'SYN-SA-01' }),
  ];
  deepEqual(estimateVerdict(rows, contracts, policies), {
    met: false,
    fact: '缺：SYN-CONTRACT-02/v1（结算政策 SYN-SETTLE-02 尚无应收结算账户）、SYN-CONTRACT-03/v1（尚无所属的结算政策）',
  });
  deepEqual(estimateVerdict(rows, contracts.slice(0, 1), policies), { met: true, fact: '1 份做财务控制的合同均已采用' });
  deepEqual(estimateVerdict(rows.slice(0, 1), contracts.slice(0, 1), policies), { met: false, fact: '缺：SYN-SA-01（合同 SYN-CONTRACT-01/v1）' });
  deepEqual(estimateVerdict(rows, [contracts[3]], policies), { met: true, fact: '在用合同均不做接受前财务控制，无需配置' });
});

test('预付冻结只在合同指名的策略用到时才要到账', () => {
  const contracts = [{ customerAccountId: 'SYN-ACCOUNT-01', bindings: [{ policyId: 'SYN-FIN-CONTROL-01' }] }];
  const prepaid = { objectId: 'SYN-FIN-CONTROL-01', content: { controls: [{ control: 'PREPAID_FREEZE' }] } };
  const credit = { objectId: 'SYN-FIN-CONTROL-01', content: { controls: [{ control: 'CREDIT_CHECK' }] } };
  const unbound = { objectId: 'SYN-FIN-CONTROL-09', content: { controls: [{ control: 'PREPAID_FREEZE' }] } };
  equal(prepaidFreezeRequired(contracts, [prepaid]), true);
  equal(prepaidFreezeRequired(contracts, [credit, unbound]), false);
  deepEqual(prepaidBalanceVerdict(true, 0), { met: false, fact: '暂无记入客户余额的到账' });
  deepEqual(prepaidBalanceVerdict(false, 0), { met: true, fact: '在用的财务控制不使用预付冻结，无需配置' });
});

test('有协议的供应商按签约主体逐家对应付账户、审核授权与升级上限；正文没登的协议不算', () => {
  const pair = { supplier_id: 'SYN-SUPPLIER-01', legal_entity_id: 'SYN-LE-01' };
  const rows = [row('supplier-payable-account', pair), row('supplier-audit-authority', { ...pair, auditor_id: 'SYN-FIN-AP-01' })];
  deepEqual(
    supplierPayableVerdict(rows, [{ supplier: 'SYN-SUPPLIER-01', legalEntity: 'SYN-LE-01' }, { supplier: 'SYN-SUPPLIER-02', legalEntity: 'SYN-LE-01' }, {}]),
    { met: false, fact: '缺：SYN-SUPPLIER-01 / SYN-LE-01（升级上限）、SYN-SUPPLIER-02 / SYN-LE-01（应付账户、审核授权、升级上限）' },
  );
});

test('协议写了报关要收费而没登报关的成本触发，点名那一种；不收费的不要触发，没有协议写收费时照有没有登过答', () => {
  const triggers = [row('buy-evaluation-trigger', { occurrence_reason: 'ACTUAL_FULFILLMENT' })];
  const freight = { chargeConditions: [{ reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_PIECE' }, { reason: 'CANCELLATION', charged: false }] };
  const broker = { chargeConditions: [{ reason: 'CUSTOMS_CLEARANCE', charged: true, quantityForm: 'PER_DECLARATION' }] };
  equal(supplierCostTriggerVerdict(triggers, [freight]).met, true);
  deepEqual(supplierCostTriggerVerdict(triggers, [freight, broker]), { met: false, fact: '缺：报关（海关全部放行）' });
  equal(supplierCostTriggerVerdict(triggers, [{}]).met, true);
  equal(supplierCostTriggerVerdict([], [{}]).met, false);
});

test('每个在用的服务产品版本都要登形态，没登的照「产品@版本」点名；没登形态的不算网络服务、交付条件那项不替它报', () => {
  const products = [
    { objectId: 'SYN-PROD-CN-SG', version: 'v1', form: 'NETWORK_SERVICE', deliveryConditions: {} },
    { objectId: 'SYN-PROD-CN-SG', version: 'v2', deliveryConditions: {} },
    { objectId: 'SYN-PROD-LABEL', version: 'v1', form: 'LABEL_CHANNEL_SERVICE' },
  ];
  deepEqual(productFormVerdict(products), { met: false, fact: '缺：SYN-PROD-CN-SG@v2' });
  deepEqual(productFormVerdict(products.filter((product) => product.form)), { met: true, fact: '2 个在用的服务产品版本均已齐备' });
  deepEqual(productFormVerdict([]), { met: false, fact: '暂无在用的服务产品' });
  // v2 没登形态也没声明交付条件：交付条件那项只数登了网络服务的 v1，缺口由形态那项报。
  deepEqual(deliveryConditionVerdict([...products, { objectId: 'SYN-PROD-NEW', version: 'v1' }]), { met: true, fact: '1 个在用的网络服务产品版本均已齐备' });
});

test('同一服务产品两版同时在用要点名那一对；截止过、退役了或区间不相交的不算', () => {
  const now = new Date('2026-12-10T00:00:00Z');
  const v1 = { objectId: 'SYN-PROD-CN-SG', version: 'v1', scope: 'SYN-SCOPE-01', effectiveStartsAt: '2026-11-01T00:00:00Z' };
  const v2 = { objectId: 'SYN-PROD-CN-SG', version: 'v2', scope: 'SYN-SCOPE-01', effectiveStartsAt: '2026-12-11T03:50:00Z' };
  deepEqual(productOverlapVerdict([v1, v2], now), { met: false, fact: '重叠：SYN-PROD-CN-SG@v1 与 v2' });
  deepEqual(productOverlapVerdict([{ ...v1, selectionEndsAt: v2.effectiveStartsAt }, v2], now), {
    met: true,
    fact: '各服务产品当前及以后均只有一个版本在用',
  });
  deepEqual(productOverlapVerdict([{ ...v1, retiredAt: '2026-12-09T00:00:00Z' }, { ...v2, effectiveStartsAt: v1.effectiveStartsAt }], now).met, true);
  deepEqual(productOverlapVerdict([v1, { ...v2, scope: 'SYN-SCOPE-02' }], now).met, true, '另一范围的同号产品不算同一产品');
  deepEqual(productOverlapVerdict([{ ...v1, effectiveEndsAt: '2026-12-05T00:00:00Z' }, { ...v2, effectiveStartsAt: '2026-11-15T00:00:00Z' }], now).met, true, '过去的重叠不再冲突');
});

test('交付条件只问网络服务产品；要出面单的产品版本要有生效且列了渠道的设置，渠道再逐个对授权与取数', () => {
  const products = [
    { objectId: 'SYN-PROD-NET', version: 'v1', form: 'NETWORK_SERVICE' },
    { objectId: 'SYN-PROD-NET', version: 'v2', form: 'NETWORK_SERVICE', deliveryConditions: {} },
    { objectId: 'SYN-PROD-LABEL', version: 'v1', form: 'LABEL_CHANNEL_SERVICE' },
  ];
  deepEqual(deliveryConditionVerdict(products), { met: false, fact: '缺：SYN-PROD-NET@v1' });
  const mappings = [
    { productObjectId: 'SYN-PROD-LABEL', productVersionLabel: 'v1', channels: ['SYN-CHANNEL-01', 'SYN-CHANNEL-02'], effectiveStartsAt: since },
    { productObjectId: 'SYN-PROD-NET', productVersionLabel: 'v2', channels: ['SYN-CHANNEL-03'], effectiveStartsAt: since, effectiveEndsAt: '2026-12-01T00:00:00Z' },
  ];
  deepEqual(productChannelVerdict(products, mappings, now), { met: true, fact: '1 个要出面单的服务产品版本均已齐备' });
  deepEqual(productChannelVerdict(products, [{ ...mappings[0], channels: [] }], now), { met: false, fact: '缺：SYN-PROD-LABEL@v1' });
  const upcoming = { objectId: 'SYN-PROD-LABEL', version: 'v2', form: 'LABEL_CHANNEL_SERVICE', effectiveStartsAt: '2027-01-01T00:00:00Z' };
  deepEqual(productChannelVerdict([...products, upcoming], mappings, now), { met: false, fact: '缺：SYN-PROD-LABEL@v2' }, '旧版设过不代新版');
  const uses = [
    { channel: 'SYN-CHANNEL-01', status: 'PUBLISHED', effectiveStartsAt: since },
    { channel: 'SYN-CHANNEL-02', status: 'REVOKED', effectiveStartsAt: since },
  ];
  deepEqual(accountUseVerdict(mappings, uses, now), { met: false, fact: '缺：SYN-CHANNEL-02' });
  deepEqual(sourcingVerdict(mappings, [{ candidates: [{ candidate: 'SYN-CHANNEL-02' }] }], now), { met: false, fact: '缺：SYN-CHANNEL-01' });
  deepEqual(sourcingVerdict([], [], now), { met: true, fact: '产品渠道设置中暂无渠道，无需配置' });
});

test('分诊规则要有一版此刻生效且有条目', () => {
  deepEqual(triageRuleVerdict([{ effectiveFrom: '2027-01-01T00:00:00Z', entries: [{}] }], now), { met: false, fact: '已登记 1 版，当前均未生效' });
  deepEqual(triageRuleVerdict([{ effectiveFrom: since, entries: [{}] }], now), { met: true, fact: '当前生效 1 版' });
});

test('签收包裹走过的段没采用委托就点名那几段；没签收的包裹走的段不算', () => {
  const participations = [
    { segment: 'SYN-SEG-LH', object: 'SYN-PARCEL-01' },
    { segment: 'SYN-SEG-SG', object: 'SYN-PARCEL-02' },
  ];
  deepEqual(deliveredSegmentAdoptionVerdict(['SYN-SEG-LH', 'SYN-SEG-SG'], participations, new Set(['SYN-PARCEL-01'])), {
    met: false,
    fact: '缺：SYN-SEG-LH',
  });
  deepEqual(deliveredSegmentAdoptionVerdict([], [], new Set()), { met: true, fact: '各运输段均已采用运输委托或声明本公司自营' });
});

test('读到「还没有」时，看不全客户数据的会话判断不了：自查被挡或可见范围不是全部；没答出当不知道', () => {
  const grants = { faces: new Set<string>(), decisions: new Set<string>() };
  equal(absenceUnprovable(undefined), false);
  equal(absenceUnprovable({ ...grants, readProbeRefused: true }), true);
  equal(absenceUnprovable({ ...grants, customerVisibility: { all: false, accounts: new Set<string>() } }), true);
  equal(absenceUnprovable({ ...grants, customerVisibility: { all: false, accounts: new Set(['SYN-ACCOUNT-01']) } }), true);
  equal(absenceUnprovable({ ...grants, customerVisibility: { all: true, accounts: new Set<string>() } }), false);
  equal(absenceUnprovable(grants), false);
});

test('路线策略按在用线路与在用策略的适用范围对：服务形态看指名它的；产品先看指名它的、没有再看网络服务通用的；零份或两份都说出来', () => {
  const since = '2026-01-01T00:00:00Z';
  const lines: NetworkVersionRecord[] = [
    { code: 'SYN-LINE-01', version: 1, effectiveFrom: since, applicableScopes: ['NETWORK_SERVICE'] },
    { code: 'SYN-LINE-02', version: 1, effectiveFrom: since, applicableScopes: ['SYN-PRODUCT-EXPRESS'] },
    { code: 'SYN-LINE-03', version: 1, effectiveFrom: since, applicableScopes: ['SYN-PRODUCT-ECON', 'SYN-PRODUCT-EXPRESS'] },
    { code: 'SYN-LINE-OLD', version: 1, effectiveFrom: since, effectiveTo: '2026-06-01T00:00:00Z', applicableScopes: ['SYN-PRODUCT-OLD'] },
  ];
  const strategies: NetworkVersionRecord[] = [
    { code: 'SYN-RS-01', version: 1, effectiveFrom: since, applicableScopes: ['NETWORK_SERVICE'] },
    { code: 'SYN-RS-02', version: 1, effectiveFrom: since, applicableScopes: ['NETWORK_SERVICE'] },
    { code: 'SYN-RS-03', version: 1, effectiveFrom: since, applicableScopes: ['SYN-PRODUCT-EXPRESS'] },
    { code: 'SYN-RS-04', version: 1, effectiveFrom: since, effectiveTo: '2026-06-01T00:00:00Z', applicableScopes: ['SYN-PRODUCT-ECON'] },
  ];
  deepEqual(routeStrategyVerdict(lines, strategies, now), {
    met: false,
    fact: '缺：NETWORK_SERVICE（同时有 2 份生效：SYN-RS-01、SYN-RS-02）、SYN-PRODUCT-ECON（没有指名它的选线规则，网络服务通用的同时有 2 份生效：SYN-RS-01、SYN-RS-02）',
  });
  const settled = strategies.filter((strategy) => strategy.code !== 'SYN-RS-02');
  deepEqual(routeStrategyVerdict(lines, settled, now), { met: true, fact: '3 个在用的适用范围均已齐备' });
  // 只有策略指名的产品：线路都登网络服务形态，两份策略同时指名它，这个产品的包裹照样判不下去。
  const general: NetworkVersionRecord[] = [lines[0]];
  const twoNamingExpress: NetworkVersionRecord[] = [
    strategies[0],
    { code: 'SYN-RS-05', version: 1, effectiveFrom: since, applicableScopes: ['SYN-PRODUCT-EXPRESS'] },
    { code: 'SYN-RS-06', version: 1, effectiveFrom: since, applicableScopes: ['SYN-PRODUCT-EXPRESS'] },
  ];
  deepEqual(routeStrategyVerdict(general, twoNamingExpress, now), {
    met: false,
    fact: '缺：SYN-PRODUCT-EXPRESS（同时有 2 份生效：SYN-RS-05、SYN-RS-06）',
  });
  deepEqual(routeStrategyVerdict(general, twoNamingExpress.slice(0, 2), now), { met: true, fact: '2 个在用的适用范围均已齐备' });
  deepEqual(routeStrategyVerdict(lines.slice(2, 3), strategies.slice(2), now), {
    met: false,
    fact: '缺：SYN-PRODUCT-ECON（没有指名它的选线规则，网络服务通用的也没有）',
  });
  deepEqual(routeStrategyVerdict(lines.slice(0, 1), strategies.slice(2), now), {
    met: false,
    fact: '缺：NETWORK_SERVICE（没有生效的选线规则）',
  });
  deepEqual(routeStrategyVerdict([], strategies, now), { met: false, fact: '暂无在用的线路' });
});

test('在用价卡只有一种币不要换算；不止一种时每种外币都要登本位币换算', () => {
  const card = (planId: string, currency: string) => ({ planId, planVersion: 'v1', document: { rateTable: { currency } } });
  deepEqual(operatingConversionVerdict([], [card('SYN-PLAN-01', 'SYN-CUR-A')]), { met: true, fact: '在用价卡只有一种币种（SYN-CUR-A），无需配置' });
  const cards = [card('SYN-PLAN-01', 'SYN-CUR-A'), card('SYN-PLAN-02', 'SYN-CUR-B'), card('SYN-PLAN-03', 'SYN-CUR-C')];
  deepEqual(operatingConversionVerdict([], cards), { met: false, fact: '缺：本位币换算（在用价卡有 SYN-CUR-A、SYN-CUR-B、SYN-CUR-C）' });
  const rows = [row('operating-conversion', { from_currency: 'SYN-CUR-B', reporting_currency: 'SYN-CUR-A', series_id: 'SYN-SERIES-01' })];
  deepEqual(operatingConversionVerdict(rows, cards), { met: false, fact: '缺：SYN-CUR-C（折 SYN-CUR-A）' });
  const complete = [...rows, row('operating-conversion', { from_currency: 'SYN-CUR-C', reporting_currency: 'SYN-CUR-A', series_id: 'SYN-SERIES-02' })];
  deepEqual(operatingConversionVerdict(complete, cards), { met: true, fact: '2 种外币均已齐备' });
});

test('关务区域按在用线路经过的全部网点核：过期的区域版本不算，别的网点登的不顶', () => {
  const lines: NetworkVersionRecord[] = [{ code: 'SYN-LINE-01', version: 1, effectiveFrom: since, segments: ['SYN-CONN-01'] }];
  const connections: NetworkVersionRecord[] = [{ code: 'SYN-CONN-01', version: 1, effectiveFrom: since, fromNode: 'SYN-NODE-A', toNode: 'SYN-NODE-B' }];
  const zones = [
    { node: 'SYN-NODE-A', zone: 'SYN-ZONE-CN', appliesFrom: since },
    { node: 'SYN-NODE-B', zone: 'SYN-ZONE-CN', appliesFrom: since, appliesUntil: '2026-12-01T00:00:00Z' },
    { node: 'SYN-NODE-Z', zone: 'SYN-ZONE-SG', appliesFrom: since },
  ];
  deepEqual(nodeZoneVerdict(lines, connections, zones, now), { met: false, fact: '缺：SYN-NODE-B' });
  const complete = [...zones, { node: 'SYN-NODE-B', zone: 'SYN-ZONE-SG', appliesFrom: '2026-12-01T00:00:00Z' }];
  deepEqual(nodeZoneVerdict(lines, connections, complete, now), { met: true, fact: '2 个在用线路经过的网点均已齐备' });
  deepEqual(nodeZoneVerdict([], connections, complete, now), { met: false, fact: '暂无在用的线路' });
});

test('两条门禁规则逐份对要等放行的目录：不是前提也算登了，写明不受检查的那份不要规则，批次的目录只认批次自己的规则', () => {
  const words: Record<string, string> = { OUTBOUND_RELEASE: '出库', FINAL_DELIVERY: '交付', LOADING_DEPARTURE: '装载出发' };
  const label = (code: string) => words[code] ?? code;
  const gate = (scope: string, action: string, notGuarded = false) => ({ scope, action, boundary: 'SYN-PROC-IMPORT', notGuarded });
  const key = (scope: string, action: string) => ({ scope, action, boundary: 'SYN-PROC-IMPORT' });
  const gates = [gate('*', 'OUTBOUND_RELEASE'), gate('*', 'FINAL_DELIVERY'), gate('SYN-UNIT-01', 'OUTBOUND_RELEASE'), gate('*', 'LOADING_DEPARTURE', true)];
  // 程序那一份出库两条都登了（其中一条是「不是前提」，读口照样有一行）；交付只登了税费付款；批次那份一条都没登——程序那份不补它。
  const duty = [key('*', 'OUTBOUND_RELEASE'), key('*', 'FINAL_DELIVERY')];
  const weight = [key('*', 'OUTBOUND_RELEASE')];
  deepEqual(gateRulesVerdict(gates, duty, weight, label), {
    met: false,
    fact: '缺：交付·SYN-PROC-IMPORT 的毛重差异规则、出库·SYN-PROC-IMPORT·批次 SYN-UNIT-01 的两条规则',
  });
  const complete = gateRulesVerdict(
    gates,
    [...duty, key('SYN-UNIT-01', 'OUTBOUND_RELEASE')],
    [...weight, key('*', 'FINAL_DELIVERY'), key('SYN-UNIT-01', 'OUTBOUND_RELEASE')],
    label,
  );
  deepEqual(complete, { met: true, fact: '3 个要等放行的步骤均已齐备' });
  deepEqual(gateRulesVerdict([gate('*', 'LOADING_DEPARTURE', true)], [], [], label), {
    met: true,
    fact: '已登记的 1 份目录均注明无需检查，没有需要登记规则的步骤',
  });
  deepEqual(gateRulesVerdict([], duty, weight, label), { met: false, fact: '尚未登记放行检查目录' });
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** refused 里列的读口（路径连同 registry）答 403 没有授予，其余一律答空册。 */
function answerExcept(refused: readonly string[]) {
  const registryOf = (url: URL) => `${url.pathname}?registry=${url.searchParams.get('registry') ?? ''}`;
  const denied = new Set(refused.map((path) => registryOf(new URL(path, 'http://local'))));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (denied.has(registryOf(new URL(String(input), 'http://local')))) return json(403, { error: { code: 'OPERATOR_NOT_GRANTED' } });
    const page = { size: 200, next: null, total: 0 };
    return json(200, { outcome: 'LISTED', versions: [], zones: [], gates: [], rules: [], page });
  }) as typeof fetch;
}

test('第 8 步新加的两项读不到册时答看不到、判断不了，不答「缺」', async () => {
  const checks = new Map(stepNumbered(8).checks.map((check) => [check.label, check]));
  answerExcept(['/customs-ports-paths?registry=node-zone']);
  equal((await checks.get('在用线路经过的每个网点都已登记关务区域')?.judge())?.kind, 'denied');
  answerExcept(['/customs-gate-rules?registry=weight-discrepancy']);
  equal((await checks.get('需等待放行的每个作业步骤都已登记税费付款规则与毛重差异规则')?.judge())?.kind, 'denied');
  // 都读得到、目录一份都没登：答「缺」而不是判断不了。
  answerExcept([]);
  deepEqual(await checks.get('需等待放行的每个作业步骤都已登记税费付款规则与毛重差异规则')?.judge(), { kind: 'unmet', fact: '尚未登记放行检查目录' });
});

test('没有状态维的策略册按此刻在期认已发布：没到起点、已过终点的不算，行上不带区间的登了就算', () => {
  const at = new Date('2026-12-10T00:00:00Z');
  deepEqual(policyInForceVerdict([], at), { met: false, fact: '暂无' });
  deepEqual(
    policyInForceVerdict(
      [
        { effectiveStartsAt: '2027-01-01T00:00:00Z' },
        { effectiveStartsAt: '2026-01-01T00:00:00Z', effectiveEndsAt: '2026-06-01T00:00:00Z' },
      ],
      at,
    ),
    { met: false, fact: '已登记 2 条，当前均不在生效期内' },
  );
  deepEqual(policyInForceVerdict([{ effectiveStartsAt: '2026-01-01T00:00:00Z' }], at), { met: true, fact: '当前生效 1 条' });
  deepEqual(policyInForceVerdict([{}, {}], at), { met: true, fact: '已有 2 条' });
});

test('第 5 步的策略判据只送各册读口声明了的筛选维：结算政策不带 status，有状态维的照带', async () => {
  const seen: URL[] = [];
  let record: object = {};
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://local');
    seen.push(url);
    const kind = url.searchParams.get('kind');
    const policies = kind === 'SETTLEMENT_POLICY' ? [{ objectId: 'SYN-SETTLE-01', version: 'v1', effectiveStartsAt: '2026-01-01T00:00:00Z', ...record }] : [];
    return new Response(JSON.stringify({ outcome: 'COMMERCIAL_POLICIES_LISTED', kind, policies, page: { size: 200, next: null, total: policies.length } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  const checks = new Map(stepNumbered(5).checks.map((check) => [check.label, check]));
  deepEqual(await checks.get('结算政策已发布')?.judge(), { kind: 'met', fact: '当前生效 1 条' });
  const settlement = seen.filter((url) => url.searchParams.get('kind') === 'SETTLEMENT_POLICY');
  equal(settlement.length > 0 && settlement.every((url) => !url.searchParams.has('status')), true);
  // 带得回状态的服务端上，让了位、退了役的不再算发布着。
  record = { status: 'RETIRED', retiredAt: '2026-02-01T00:00:00Z' };
  equal((await checks.get('结算政策已发布')?.judge())?.kind, 'unmet');
  record = { status: 'EFFECTIVE' };
  equal((await checks.get('结算政策已发布')?.judge())?.kind, 'met');
  seen.length = 0;
  await checks.get('客户服务规则已发布')?.judge();
  deepEqual(seen[0]?.searchParams.getAll('status').sort(), ['EFFECTIVE', 'PUBLISHED']);
});

test('版本壳的一版在用：状态已发布或生效、没退役、截止点与适用期终点都没过；截止过的旧版状态仍是生效也不算', () => {
  const now = new Date('2026-12-10T20:10:00Z');
  const base = { status: 'EFFECTIVE', effectiveStartsAt: '2026-11-01T00:00:00Z' };
  equal(versionInUse(base, now), true);
  equal(versionInUse({ ...base, selectionEndsAt: '2026-12-10T19:50:00Z' }, now), false, '截止点已过');
  equal(versionInUse({ ...base, selectionEndsAt: '2026-12-11T19:50:00Z' }, now), true, '截止点还没到，此刻照旧可选');
  equal(versionInUse({ ...base, retiredAt: '2026-12-10T19:00:00Z' }, now), false, '已退役');
  equal(versionInUse({ ...base, effectiveEndsAt: '2026-12-01T00:00:00Z' }, now), false, '适用期已过');
  equal(versionInUse({ ...base, status: 'PUBLISHED' }, now), true, '已计划生效的也算在用');
  equal(versionInUse({ ...base, status: 'EXPIRED' }, now), false);
});

test('第 5 步各项不把截止或退役之后让位的旧版当在用：产品三项、合同、协议与有状态维的策略都按同一句判', async () => {
  const cutAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  const since = '2026-11-01T00:00:00Z';
  const product = { scope: 'SYN-SCOPE-01', status: 'EFFECTIVE', publishedAt: since, form: 'NETWORK_SERVICE' };
  const bodies: Record<string, unknown> = {
    '/commercial-service-products': {
      products: [
        { ...product, objectId: 'SYN-PROD-CN-SG', version: 'v1', effectiveStartsAt: since, selectionEndsAt: cutAt },
        { ...product, objectId: 'SYN-PROD-CN-SG', version: 'v2', effectiveStartsAt: cutAt, deliveryConditions: { methods: [], recipientScopeRule: 'R', proofOfDeliveryRule: 'P', declaredAt: since } },
      ],
    },
    '/commercial-customer-contracts': { contracts: [{ objectId: 'SYN-CONTRACT-01', version: 'v1', status: 'EFFECTIVE', effectiveStartsAt: since, selectionEndsAt: cutAt }] },
    '/commercial-supplier-agreements': { agreements: [{ objectId: 'SYN-AGREEMENT-01', version: 'v1', status: 'EFFECTIVE', effectiveStartsAt: since, retiredAt: cutAt }] },
  };
  const policiesOf: Record<string, unknown[]> = {
    CUSTOMER_SERVICE_RULE: [
      { objectId: 'SYN-CSR-01', version: 'v1', status: 'EFFECTIVE', effectiveStartsAt: since, selectionEndsAt: cutAt },
      { objectId: 'SYN-CSR-01', version: 'v2', status: 'EFFECTIVE', effectiveStartsAt: cutAt },
    ],
    AUTHORIZATION_RULE: [{ objectId: 'SYN-AUTH-01', version: 'v1', status: 'EFFECTIVE', effectiveStartsAt: since, retiredAt: cutAt }],
  };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://local');
    const kind = url.searchParams.get('kind') ?? '';
    const body = url.pathname === '/commercial-policies' ? { kind, policies: policiesOf[kind] ?? [] } : (bodies[url.pathname] ?? {});
    return new Response(JSON.stringify({ outcome: 'LISTED', ...body, page: { size: 200, next: null } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  const checks = new Map(stepNumbered(5).checks.map((check) => [check.label, check]));
  const judged = async (label: string) => checks.get(label)?.judge();
  deepEqual(await judged('至少一个服务产品已发布'), { kind: 'met', fact: '在用的 1 个版本' });
  deepEqual(await judged('每个在用的服务产品版本都已登记服务形态'), { kind: 'met', fact: '1 个在用的服务产品版本均已齐备' });
  deepEqual(await judged('每个在用的网络服务产品版本都已声明交付条件'), { kind: 'met', fact: '1 个在用的网络服务产品版本均已齐备' });
  deepEqual(await judged('同一服务产品没有两个版本同时在用'), { kind: 'met', fact: '各服务产品当前及以后均只有一个版本在用' });
  deepEqual(await judged('至少一份客户合同已生效'), { kind: 'unmet', fact: '暂无在用的' });
  deepEqual(await judged('至少一份供应商协议已发布'), { kind: 'unmet', fact: '暂无在用的' });
  deepEqual(await judged('客户服务规则已发布'), { kind: 'met', fact: '在用的 1 条' });
  deepEqual(await judged('授权规则已发布'), { kind: 'unmet', fact: '暂无在用的' });
});

test('账套：每家在用的公司主体都要登过，缺的说名字，已停用的不算；只作提醒', () => {
  const entities = [
    { legalEntityId: 'SYN-LE-01', partyName: '合成主体一' },
    { legalEntityId: 'SYN-LE-02', partyName: '合成主体二' },
    { legalEntityId: 'SYN-LE-03', partyName: '合成主体三', deactivatedAt: '2026-11-01T00:00:00Z' },
  ];
  deepEqual(ledgerBookVerdict(entities, [{ legalEntity: 'SYN-LE-01' }]), { met: false, fact: '缺：合成主体二' });
  deepEqual(ledgerBookVerdict(entities, [{ legalEntity: 'SYN-LE-01' }, { legalEntity: 'SYN-LE-02' }]), { met: true, fact: '2 家公司主体的账套均已齐备' });
  deepEqual(ledgerBookVerdict([], []), { met: false, fact: '暂无在用的公司主体' });
});

test('汇率与费率有没有过期：先说该登的，没定公布周期的看不出旧不旧，不算没过期；旺季外的公布金额不算该登', () => {
  deepEqual(seriesFreshnessVerdict([]), { met: false, fact: '暂无' });
  deepEqual(seriesFreshnessVerdict([{ standing: 'OVERDUE', needsRegistration: true }, { standing: 'UNSCHEDULED' }]), { met: false, fact: '1 项该登新一期' });
  deepEqual(seriesFreshnessVerdict([{ standing: 'CURRENT' }, { standing: 'UNSCHEDULED' }]), { met: false, fact: '1 项没定公布周期，看不出旧不旧' });
  deepEqual(seriesFreshnessVerdict([{ standing: 'CURRENT' }, { kind: 'PUBLISHED_AMOUNT', standing: 'OUT_OF_PERIOD', needsRegistration: false }]), { met: true, fact: '2 项都没过期' });
  const waiting = { met: false, fact: '1 项登了新数值，等复核通过才能用' };
  deepEqual(seriesFreshnessVerdict([{ standing: 'NOT_IN_FORCE', needsRegistration: false, unreviewedVersionCount: 1 }]), waiting);
  deepEqual(seriesFreshnessVerdict([{ standing: 'OVERDUE', needsRegistration: false, unreviewedVersionCount: 1 }]), waiting);
  deepEqual(seriesFreshnessVerdict([{ kind: 'FUEL_RATE', standing: 'OUT_OF_PERIOD', needsRegistration: false }]), { met: false, fact: '1 项现在没有可用的数值' });
});

// 两条线：上海→新加坡（CN-SG）与深圳→洛杉矶→美国末端（CN-US）。起讫网点在哪国看服务区域登的揽收 / 派送网点。
function crossBorderNetwork() {
  const at = '2026-01-01T00:00:00Z';
  const connection = (code: string, fromNode: string, toNode: string): NetworkVersionRecord => ({ code, version: 1, effectiveFrom: at, fromNode, toNode });
  const lines: NetworkVersionRecord[] = [
    { code: 'SYN-LINE-CN-SG', version: 1, effectiveFrom: at, segments: ['C-SHA-SIN'] },
    { code: 'SYN-LINE-CN-US', version: 1, effectiveFrom: at, segments: ['C-SZX-LAX', 'C-LAX-LM'] },
  ];
  const connections = [connection('C-SHA-SIN', 'SHA', 'SIN'), connection('C-SZX-LAX', 'SZX', 'LAX'), connection('C-LAX-LM', 'LAX', 'US-LM')];
  const area = (code: string, country: string, nodes: { originNodes?: string[]; destinationNodes?: string[] }): NetworkVersionRecord => ({
    code,
    version: 1,
    effectiveFrom: at,
    coverage: { country, ...nodes },
  });
  const areas = [
    area('CN-EAST', 'CN', { originNodes: ['SHA'] }),
    area('CN-SOUTH', 'CN', { originNodes: ['SZX'] }),
    area('SG', 'SG', { destinationNodes: ['SIN'] }),
    area('US', 'US', { destinationNodes: ['US-LM'] }),
  ];
  return { lines, connections, areas };
}

test('跨境的两侧从在用线路与服务区域推出：起点国出口、终点国进口，去重排好', () => {
  const now = new Date('2026-12-22T00:00:00Z');
  const { lines, connections, areas } = crossBorderNetwork();
  deepEqual(borderSidesInUse(lines, connections, areas, now), [
    { country: 'CN', direction: 'EXPORT' },
    { country: 'SG', direction: 'IMPORT' },
    { country: 'US', direction: 'IMPORT' },
  ]);
  // 起点网点没被任何服务区域登为揽收网点：说不出在哪国，不算。
  deepEqual(borderSidesInUse(lines, connections, areas.slice(2), now), []);
});

test('每一侧都要有覆盖到这一国的辖区登了同方向的「何时要立清关单」，不用立也算', () => {
  const sides = [
    { country: 'CN', direction: 'EXPORT' },
    { country: 'US', direction: 'IMPORT' },
  ] as const;
  const coverages = [
    { jurisdiction: 'JUR-CN', countries: ['CN'], inForce: true },
    { jurisdiction: 'JUR-US', countries: ['US'], inForce: true },
  ];
  deepEqual(caseRequirementSidesVerdict(sides, [{ jurisdiction: 'JUR-CN', direction: 'EXPORT' }], coverages), { met: false, fact: '缺：US 进口' });
  deepEqual(
    caseRequirementSidesVerdict(sides, [
      { jurisdiction: 'JUR-CN', direction: 'EXPORT' },
      { jurisdiction: 'JUR-US', direction: 'IMPORT' },
    ], coverages),
    { met: true, fact: '2 个跨境的一侧均已齐备' },
  );
  // 辖区没登覆盖：说不出管哪国，这一侧不算定了。
  deepEqual(
    caseRequirementSidesVerdict(sides, [
      { jurisdiction: 'JUR-CN', direction: 'EXPORT' },
      { jurisdiction: 'JUR-US', direction: 'IMPORT' },
    ], coverages.slice(0, 1)),
    { met: false, fact: '缺：US 进口' },
  );
  deepEqual(caseRequirementSidesVerdict([], [], coverages), { met: false, fact: '暂无跨境的在用线路' });
});

test('每一侧都要有方向对得上、口岸在这一国的生效申报路径', () => {
  const now = new Date('2026-12-22T00:00:00Z');
  const sides = [
    { country: 'CN', direction: 'EXPORT' },
    { country: 'US', direction: 'IMPORT' },
  ] as const;
  const ports = [
    { port: 'P-SZX', country: 'CN', appliesFrom: '2026-01-01T00:00:00Z' },
    { port: 'P-LAX', country: 'US', appliesFrom: '2026-01-01T00:00:00Z' },
  ];
  const paths = [
    { port: 'P-SZX', direction: 'EXPORT', appliesFrom: '2026-01-01T00:00:00Z' },
    { port: 'P-LAX', direction: 'EXPORT', appliesFrom: '2026-01-01T00:00:00Z' },
  ];
  deepEqual(declarationPathSidesVerdict(sides, ports, paths, now), { met: false, fact: '缺：US 进口' });
  deepEqual(declarationPathSidesVerdict(sides, ports, [...paths, { port: 'P-LAX', direction: 'IMPORT', appliesFrom: '2026-01-01T00:00:00Z' }], now), {
    met: true,
    fact: '2 个跨境的一侧均已齐备',
  });
});

test('要立清关单的辖区都要有生效的放行结果读法；没有要立的规则算做到', () => {
  const now = new Date('2026-12-22T00:00:00Z');
  const rules = [
    { jurisdiction: 'JUR-CN', required: true },
    { jurisdiction: 'JUR-US', required: true },
    { jurisdiction: 'JUR-SG', required: false },
  ];
  const readings = [
    { layer: 'RELEASE_RESULT', jurisdiction: 'JUR-CN', appliesFrom: '2026-01-01T00:00:00Z' },
    { layer: 'REGULATORY_RECEIPT', jurisdiction: 'JUR-US', appliesFrom: '2026-01-01T00:00:00Z' },
  ];
  deepEqual(releaseReadingVerdict(rules, readings, now), { met: false, fact: '缺：JUR-US' });
  deepEqual(releaseReadingVerdict(rules.slice(2), readings, now), { met: true, fact: '没有要立清关单的辖区' });
});

test('有要立的进口单时，在用网点区域要写国家目录里的码、进口辖区要登覆盖；没有时不涉及', () => {
  const now = new Date('2026-12-22T00:00:00Z');
  const countries = new Set(['CN', 'GB', 'US']);
  const rules = [
    { jurisdiction: 'JUR-CN', direction: 'EXPORT', required: true },
    { jurisdiction: 'JUR-US', direction: 'IMPORT', required: true },
  ];
  const zones = [
    { node: 'SZX', zone: 'CN', appliesFrom: '2026-01-01T00:00:00Z' },
    { node: 'LAX', zone: 'ZONE-US', appliesFrom: '2026-01-01T00:00:00Z' },
  ];
  deepEqual(importJurisdictionVerdict(rules, [], ['LAX', 'SZX'], zones, countries, now), {
    met: false,
    fact: '缺：JUR-US（辖区没登覆盖）、LAX（区域不是国家 / 地区码）',
  });
  const coverage = [{ jurisdiction: 'JUR-US', countries: ['US'], inForce: true }];
  deepEqual(importJurisdictionVerdict(rules, coverage, ['LAX', 'SZX'], [zones[0], { ...zones[1], zone: 'US' }], countries, now), {
    met: true,
    fact: '1 个进口辖区、2 个在用网点均已齐备',
  });
  // 两个字母却不在目录里的码（英国写成 UK、欧盟 EU）后端认不出是哪国，照样算缺。
  deepEqual(importJurisdictionVerdict(rules, coverage, ['LHR', 'SZX'], [zones[0], { node: 'LHR', zone: 'UK', appliesFrom: '2026-01-01T00:00:00Z' }], countries, now), {
    met: false,
    fact: '缺：LHR（区域不是国家 / 地区码）',
  });
  deepEqual(importJurisdictionVerdict(rules.slice(0, 1), [], ['LAX'], zones, countries, now), { met: true, fact: '没有要立进口清关单的规则，不涉及' });
});

test('状态归类只看此刻生效、起用最晚的那一版，逐类点出没归的主要动态', () => {
  const now = new Date('2026-12-22T00:00:00Z');
  const required = [
    { source: 'NODE_OPERATIONS', factKind: 'node-intake', label: '网点收寄' },
    { source: 'TRANSPORT_FULFILLMENT', factKind: 'effective-delivery', label: '签收' },
  ];
  const v1 = {
    version: 'V1',
    effectiveFrom: '2026-01-01T00:00:00Z',
    effectiveTo: '2026-12-01T00:00:00Z',
    entries: [
      { source: 'NODE_OPERATIONS', factKind: 'node-intake' },
      { source: 'TRANSPORT_FULFILLMENT', factKind: 'effective-delivery' },
    ],
  };
  const v2 = { version: 'V2', effectiveFrom: '2026-12-01T00:00:00Z', entries: [{ source: 'NODE_OPERATIONS', factKind: 'node-intake' }] };
  deepEqual(milestoneCoverageVerdict([v1, v2], required, now), { met: false, fact: '生效版 V2 缺：签收' });
  deepEqual(milestoneCoverageVerdict([v1], required, now), { met: false, fact: '已登记 1 版，当前均未生效' });
  // 同一类动态登在别的环节下不算：映射按（环节，动态）对。
  deepEqual(
    milestoneCoverageVerdict([{ ...v2, entries: [...v2.entries, { source: 'CUSTOMS_COMPLIANCE', factKind: 'effective-delivery' }] }], required, now),
    { met: false, fact: '生效版 V2 缺：签收' },
  );
  deepEqual(milestoneCoverageVerdict([v1, { ...v2, entries: v1.entries }], required, now), { met: true, fact: '生效版 V2 已归 2 类主要动态' });
  deepEqual(milestoneCoverageVerdict([], required, now), { met: false, fact: '尚未登记' });
});

test('对客披露要把有生效合同的客户账户都收进生效版；可索赔范围要每份生效合同都保至少一种', () => {
  const now = new Date('2026-12-22T00:00:00Z');
  const old = { version: 'D1', effectiveFrom: '2026-01-01T00:00:00Z', effectiveTo: '2026-12-22T00:00:00Z', entries: [{ customer: 'ACCT-A' }, { customer: 'ACCT-B' }] };
  const live = { version: 'D2', effectiveFrom: '2026-12-22T00:00:00Z', entries: [{ customer: 'ACCT-A' }] };
  deepEqual(disclosureCoverageVerdict([old, live], ['ACCT-B', 'ACCT-A', 'ACCT-A', ''], now), { met: false, fact: '缺：ACCT-B' });
  deepEqual(disclosureCoverageVerdict([old, live], ['ACCT-A'], now), { met: true, fact: '1 个有生效合同的客户账户均已齐备' });
  deepEqual(disclosureCoverageVerdict([live], [], now), { met: false, fact: '暂无有生效合同的客户账户' });
  deepEqual(disclosureCoverageVerdict([], ['ACCT-A'], now), { met: false, fact: '尚未登记' });

  const scopes = [
    { contract: 'C-1', customer: 'ACCT-A', coveredKinds: ['LOSS', 'DAMAGE'] },
    { contract: 'C-2', coveredKinds: [] },
  ];
  const signed = (objectId: string, customerAccountId = 'ACCT-A') => ({ objectId, customerAccountId });
  deepEqual(claimScopeVerdict(scopes, [signed('C-1'), signed('C-2'), signed('C-3')]), { met: false, fact: '缺：C-2、C-3' });
  deepEqual(claimScopeVerdict(scopes, [signed('C-1'), { objectId: 'C-1' }]), { met: true, fact: '1 份生效的客户合同均已齐备' });
  // 合同改挂到另一户：原来那份范围对不上，要重登。
  deepEqual(claimScopeVerdict(scopes, [signed('C-1', 'ACCT-B')]), { met: false, fact: '缺：C-1' });
});

test('清关试跑按辖区与方向核：每个要立清关单的一侧都要有一票放行结果，经报关批次或整单对回清关单', () => {
  const rules = [
    { jurisdiction: 'JUR-CN', direction: 'EXPORT', required: true },
    { jurisdiction: 'JUR-US', direction: 'IMPORT', required: true },
    { jurisdiction: 'JUR-SG', direction: 'IMPORT', required: false },
  ];
  const cases = [
    { case: 'CASE-1', jurisdiction: 'JUR-CN', direction: 'EXPORT', units: [{ unit: 'DU-1' }] },
    { case: 'CASE-2', jurisdiction: 'JUR-US', direction: 'IMPORT', units: [] },
  ];
  const exportReleased = [{ scope: 'DU-1', release: { kind: 'FULL' } }];
  deepEqual(clearanceTrialVerdict(rules, cases, exportReleased), { met: false, fact: '缺：JUR-US 进口' });
  // 没带放行内容的结果、对不回清关单的范围都不算。
  deepEqual(clearanceTrialVerdict(rules, cases, [...exportReleased, { scope: 'CASE-2' }, { scope: 'DU-X', release: { kind: 'FULL' } }]), {
    met: false,
    fact: '缺：JUR-US 进口',
  });
  deepEqual(clearanceTrialVerdict(rules, cases, [...exportReleased, { scope: 'CASE-2', release: { kind: 'FULL' } }]), {
    met: true,
    fact: '2 个要立清关单的辖区与方向均已齐备',
  });
  deepEqual(clearanceTrialVerdict(rules.map((rule) => ({ ...rule, required: false })), cases, []), { met: true, fact: '没有要立清关单的规则，不涉及' });
});

test('赔付规则照结算取条款的次序核：合同层先答、没写的落到每一版产品层规则，不点名类型的一行管全部', () => {
  const words: Record<string, string> = { LOSS: '丢失', DAMAGE: '破损' };
  const label = (kind: string) => words[kind] ?? kind;
  const rule = (objectId: string, kinds: (string | undefined)[], version = 'v3', customerContract?: string) => ({
    objectId,
    version,
    content: { customerContract, claimCompensations: kinds.map((claimKind) => (claimKind === undefined ? {} : { claimKind })) },
  });
  const contracts = (entries: Record<string, string[]>) => new Map(Object.entries(entries));
  // 产品层两版都要写合同保的每一种。
  deepEqual(compensationTermsVerdict([rule('SR-US', ['LOSS']), rule('SR-SG', [])], contracts({ C1: ['LOSS', 'DAMAGE', 'LOSS'] }), label), {
    met: false,
    fact: '缺：SR-SG v3（破损、丢失）、SR-US v3（破损）',
  });
  deepEqual(compensationTermsVerdict([rule('SR-US', ['LOSS', 'DAMAGE']), rule('SR-SG', [undefined])], contracts({ C1: ['LOSS', 'DAMAGE'] }), label), {
    met: true,
    fact: '1 份合同保的索赔都写了怎么赔',
  });
  // 合同层那一版只写了时限、没写赔付：落到产品层，产品层写了就算齐。
  deepEqual(compensationTermsVerdict([rule('SR-P', [undefined], 'v1'), rule('SR-C', [], 'v1', 'C1')], contracts({ C1: ['LOSS'] }), label), {
    met: true,
    fact: '1 份合同保的索赔都写了怎么赔',
  });
  // 合同层只对自己那份合同的类型负责：C2 保破损不该算到 C1 的规则头上；C2 自己没写，落到产品层。
  deepEqual(
    compensationTermsVerdict(
      [rule('SR-C1', ['LOSS'], 'v1', 'C1'), rule('SR-P', ['LOSS'], 'v1')],
      contracts({ C1: ['LOSS'], C2: ['LOSS', 'DAMAGE'] }),
      label,
    ),
    { met: false, fact: '缺：SR-P v1（破损）' },
  );
  // 没有产品层规则、合同自己也没写的：按合同报。
  deepEqual(compensationTermsVerdict([rule('SR-C1', ['LOSS'], 'v1', 'C1')], contracts({ C1: ['LOSS'], C2: ['DAMAGE'] }), label), {
    met: false,
    fact: '缺：C2（破损，没有在用的客户服务规则）',
  });
  // 新版写了、旧版没截止还在用：旧版照缺报。
  deepEqual(compensationTermsVerdict([rule('SR-US', ['LOSS', 'DAMAGE']), rule('SR-US', [], 'v2')], contracts({ C1: ['LOSS'] }), label), {
    met: false,
    fact: '缺：SR-US v2（丢失）',
  });
  // 正文没登记的旧版没有赔付规则，照缺答。
  deepEqual(compensationTermsVerdict([{ objectId: 'SR-OLD', version: 'v1' }], contracts({ C1: ['LOSS'] }), label), { met: false, fact: '缺：SR-OLD v1（丢失）' });
  deepEqual(compensationTermsVerdict([rule('SR-US', [])], contracts({ C1: [] }), label), { met: false, fact: '生效合同还没有设定可索赔的类型' });
});

test('每种索赔决定都要有人持有生效的授予并已放行：过期、撤销或别的能力面都不算，两样缺的分开说', () => {
  const now = new Date('2026-12-22T08:00:00Z');
  const grant = (decisionKind: string, extra: Record<string, unknown> = {}) => ({
    capabilityFace: 'OPERATION_DECISION',
    decisionKind,
    effectiveStartsAt: '2026-12-01T00:00:00Z',
    ...extra,
  });
  const label = (kind: string) => ({ A: '登记', B: '审核', C: '复核' })[kind] ?? kind;
  deepEqual(
    decisionHoldersVerdict(
      [
        { grants: [grant('A'), grant('B', { effectiveEndsAt: '2026-12-10T00:00:00Z' })] },
        { grants: [grant('C', { revocation: { revokedAt: '2026-12-20T00:00:00Z' } }), { capabilityFace: 'DATA_VISIBILITY', effectiveStartsAt: '2026-12-01T00:00:00Z' }] },
      ],
      new Set(['A', 'B']),
      ['A', 'B', 'C'],
      label,
      now,
    ),
    { met: false, fact: '缺：审核（没人持有授予）、复核（没人持有授予、试点治理未放行）' },
  );
  deepEqual(decisionHoldersVerdict([{ grants: [grant('A')] }], new Set(), ['A'], label, now), {
    met: false,
    fact: '缺：登记（试点治理未放行）',
  });
  deepEqual(decisionHoldersVerdict([{ grants: [grant('A'), grant('B')] }, { grants: [grant('C')] }], new Set(['A', 'B', 'C']), ['A', 'B', 'C'], label, now), {
    met: true,
    fact: '3 步均已齐备',
  });
});

// Covers: 在用的路线策略逐份看冻结方式；只看此刻在用的那一版，补登新一版之后就齐了；一份都没有时不算做完。
test('缺冻结方式的路线策略点名', () => {
  const at = new Date('2026-12-01T00:00:00Z');
  const old: NetworkVersionRecord = { code: 'SYN-RS-01', version: 1, effectiveFrom: '2026-01-01T00:00:00Z' };
  const settled: NetworkVersionRecord = { ...old, version: 2, freezeForm: 'REMAINING_SEGMENT_COUNT', freezeRemainingSegments: 0 };
  deepEqual(freezeFormVerdict([old], at), { met: false, fact: '缺：SYN-RS-01（没定还剩几段路时不再改道）' });
  deepEqual(freezeFormVerdict([old, settled], at), { met: true, fact: '1 份在用的选线规则均已齐备' });
  deepEqual(freezeFormVerdict([], at), { met: false, fact: '暂无在用的选线规则' });
});
