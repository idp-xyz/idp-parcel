import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { publicationBodySummary } from './publication-body-summary';
import { emptyNameDirectory } from './ref-links';
import type { CommercialObjectKindName, CommercialPublicationPayload } from './publication-draft-api';

const tz = 'Asia/Shanghai';

function payload(kind: CommercialObjectKindName, extra: Partial<CommercialPublicationPayload>): CommercialPublicationPayload {
  return { kind, objectId: 'OBJ', version: 'v1', scope: 'S', effectiveStartsAt: '2026-01-01T00:00:00Z', ...extra };
}

const valueOf = (facts: { label: string; value: string }[], label: string): string | undefined =>
  facts.find((fact) => fact.label === label)?.value;

test('每一册都给出要点，标签不重复（卡片按标签做键）', () => {
  const kinds: CommercialObjectKindName[] = [
    'SERVICE_PRODUCT',
    'CUSTOMER_CONTRACT',
    'SUPPLIER_AGREEMENT',
    'ACCEPTANCE_RULE_PACKAGE',
    'PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY',
    'PRICE_RULE',
    'SETTLEMENT_POLICY',
    'CREDIT_POLICY',
    'AUTHORIZATION_RULE',
    'CUSTOMER_SERVICE_RULE',
  ];
  for (const kind of kinds) {
    const facts = publicationBodySummary(payload(kind, {}), tz);
    ok(facts.length > 0, `${kind} 没有要点`);
    equal(new Set(facts.map((fact) => fact.label)).size, facts.length, `${kind} 标签重复`);
  }
});

test('服务产品：没有交付条件说「没有写」，有则列方式与两条规则', () => {
  equal(valueOf(publicationBodySummary(payload('SERVICE_PRODUCT', {}), tz), '交付条件'), '没有写');
  const facts = publicationBodySummary(
    payload('SERVICE_PRODUCT', {
      serviceProduct: { deliveryConditions: { methods: ['A', 'B'], recipientScopeRule: 'R1', proofOfDeliveryRule: 'R2' } },
    }),
    tz,
  );
  equal(valueOf(facts, '交付条件：交付方式'), 'A、B');
  equal(valueOf(facts, '交付条件：交付证明'), 'R2');
  equal(valueOf(facts, '服务形态'), '没有写，发布以后再登');
  const whole = publicationBodySummary(payload('SERVICE_PRODUCT', { serviceProduct: { name: '合成快递', form: 'LABEL_CHANNEL_SERVICE' } }), tz);
  deepEqual([valueOf(whole, '名称'), valueOf(whole, '服务形态')], ['合成快递', '面单渠道服务'], '批的人看得到定的是哪一种');
  const named = publicationBodySummary(
    payload('SERVICE_PRODUCT', {
      serviceProduct: { deliveryConditions: { methods: ['A', 'B'], recipientScopeRule: 'R1', proofOfDeliveryRule: 'R2' } },
    }),
    tz,
    {
      ...emptyNameDirectory,
      references: new Map([
        ['A', '当面交付'],
        ['R1', '仅限收件人本人'],
      ]),
    },
  );
  equal(valueOf(named, '交付条件：交付方式'), '当面交付、B', '认得的显名称，自己写的照原样');
  equal(valueOf(named, '交付条件：谁可以收件'), '仅限收件人本人');
});

test('客户合同：约定行说按哪份策略做、哪个范围不做；整份不用做的不再说约定表', () => {
  const contract = (preAcceptanceControl: object, bindings: object[]) =>
    publicationBodySummary(
      payload('CUSTOMER_CONTRACT', {
        customerContract: { contractContent: { customerAccount: 'ACC-1', rulePackage: 'RP-1', bindings }, preAcceptanceControl },
      } as Partial<CommercialPublicationPayload>),
      tz,
    );
  const facts = contract({ requirement: 'REQUIRED' }, [
    { chargeScope: 'COD', policy: 'FC-1' },
    { chargeScope: 'FREIGHT', inapplicabilityBasis: 'BASIS-1' },
  ]);
  equal(valueOf(facts, '客户账户'), 'ACC-1');
  equal(valueOf(facts, '接单前的财务控制'), '要做');
  equal(valueOf(facts, '按哪份控制策略做'), '费用范围 COD：按控制策略 FC-1 做；费用范围 FREIGHT：不做（BASIS-1）');
  equal(valueOf(facts, '向客户收费按什么价'), '合同上没写，按结算账户上登记的计价范围取价');
  equal(valueOf(contract({ requirement: 'REQUIRED' }, []), '按哪份控制策略做'), '没有约定，按适用范围找控制策略');

  const waived = contract({ requirement: 'NOT_APPLICABLE', notApplicableBasis: 'B2' }, []);
  equal(valueOf(waived, '接单前的财务控制'), '不用做（B2）');
  equal(valueOf(waived, '按哪份控制策略做'), undefined);
});

test('引用别的对象的写「名称（标识）」，目录里没有的只写标识', () => {
  const names = {
    ...emptyNameDirectory,
    legalEntities: new Map([['LE', '合成公司甲']]),
    parties: new Map([['CP', '合成客户乙']]),
    scopes: new Map([['SC', '跨境小包']]),
    serviceProducts: new Map([['PROD', '合成快递']]),
  };
  const grant = publicationBodySummary(
    payload('AUTHORIZATION_RULE', {
      authorizationRule: {
        authorityGrant: {
          action: 'ACTIVE_REJECTION',
          legalEntity: 'LE',
          level: 'OPERATION_DECISION_HOLDER',
          scope: 'SC',
          effectiveStartsAt: '2026-01-01T00:00:00Z',
        },
      },
    }),
    tz,
    names,
  );
  deepEqual([valueOf(grant, '授权办哪件事'), valueOf(grant, '由哪一级办'), valueOf(grant, '哪家公司的单')], ['主动拒绝', '运营决定', '合成公司甲（LE）']);
  equal(valueOf(grant, '正文写的范围'), '跨境小包（SC）', '和业务范围不一样才单列');
  equal(valueOf(grant, '正文写的有效期'), undefined);
  equal(valueOf(grant, '谁能取消'), undefined, '授权办一件事的那一版不提取消');
  const rule = publicationBodySummary(
    payload('CUSTOMER_SERVICE_RULE', {
      customerServiceRule: { serviceProduct: 'PROD', responsible: 'CP', scope: 'OTHER', claimDeadlines: [], minimumMaterials: [] },
    }),
    tz,
    names,
  );
  equal(valueOf(rule, '给谁定'), '服务产品 合成快递（PROD）');
  equal(valueOf(rule, '由谁负责'), '合成客户乙（CP）');
  equal(valueOf(rule, '正文写的范围'), 'OTHER');
});

test('供应商协议、结算政策、信用政策：关键格与区间（显示时区加持续有效）', () => {
  const agreement = publicationBodySummary(
    payload('SUPPLIER_AGREEMENT', {
      supplierAgreement: { supplier: 'SUP', legalEntity: 'LE', scope: 'AS', purchasePlan: 'PLAN@1', effectiveStartsAt: '2026-01-01T00:00:00Z' },
    }),
    tz,
  );
  equal(valueOf(agreement, '采购价格表'), 'PLAN@1（锁定 1）');
  // 正文与版本的区间相同，不重复列；范围不同，单列出算成本认的那一个。
  equal(valueOf(agreement, '委托运输时认的有效期'), undefined);
  equal(valueOf(agreement, '算成本用的适用范围'), 'AS');
  const settlement = publicationBodySummary(
    payload('SETTLEMENT_POLICY', {
      settlementPolicy: {
        method: 'PREPAID',
        legalEntity: 'LE',
        counterparty: 'CP',
        contract: { objectId: 'CC', version: 'v2' },
        chargeScope: 'FREIGHT',
        currency: 'CNY',
        effectiveStartsAt: '2026-01-01T00:00:00Z',
      },
    }),
    tz,
  );
  equal(valueOf(settlement, '结算方式'), '预付');
  equal(valueOf(settlement, '客户合同'), 'CC v2');
  equal(valueOf(settlement, '正文写的有效期'), undefined, '和外面一样的起止不再说一遍');
  const amount = publicationBodySummary(
    payload('CREDIT_POLICY', { creditPolicy: { legalEntity: 'LE', authorityLevel: 'L1', chargeType: 'T', limitMinor: 0, effectiveStartsAt: '2026-01-01T00:00:00Z' } }),
    tz,
  );
  equal(valueOf(amount, '额度'), '0，不给信用');
  const ratio = publicationBodySummary(
    payload('CREDIT_POLICY', {
      creditPolicy: {
        legalEntity: 'LE',
        authorityLevel: 'L1',
        chargeType: 'T',
        limitRatioBasisPoints: 1250,
        ratioBase: 'POSTED_BALANCE',
        effectiveStartsAt: '2026-01-01T00:00:00Z',
      },
    }),
    tz,
  );
  equal(valueOf(ratio, '额度'), '入账余额的 12.5%');
});

test('接单规则包：逐条写规则和写了的几段，没写的几段点名；六段都写了就不提', () => {
  const main = {
    serviceProduct: 'P',
    contract: 'C',
    legalEntity: 'LE',
    scope: 'S',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
    rules: [
      { category: 'ROUTE', reference: 'r1' },
      { category: 'CROSS_FIELD_CONDITION', reference: 'r3' },
    ],
  };
  const names = { ...emptyNameDirectory, references: new Map([['S', '提交接收']]) };
  const facts = publicationBodySummary(
    payload('ACCEPTANCE_RULE_PACKAGE', {
      acceptanceRulePackage: {
        rulePackageBody: main,
        asOfPolicies: [{ judgment: 'NETWORK_REACHABILITY', semantics: 'S', policyVersion: 'V' }],
        finalRules: [{ outcome: 'EFFECTIVE_DELIVERY', finalKind: '签收' }],
      },
    }),
    tz,
    names,
  );
  equal(valueOf(facts, '要满足的规则'), 'ROUTE：r1；跨字段条件：r3', '分类写中文，词表外的原样');
  equal(valueOf(facts, '各项判断按哪个时点算'), '网络可达性按「提交接收」（V）');
  equal(valueOf(facts, '什么结果算完结'), '有效送达算签收');
  equal(valueOf(facts, '没写的几段'), '接单时查、收件条件、面单多久失效、接单后改资料');
  const whole = publicationBodySummary(
    payload('ACCEPTANCE_RULE_PACKAGE', {
      acceptanceRulePackage: {
        rulePackageBody: main,
        asOfPolicies: [{ judgment: 'NETWORK_REACHABILITY', semantics: 'S', policyVersion: 'V' }],
        acceptanceContent: { applicableGroups: ['REQUIRED_DOCUMENT'], manualReview: 'NOT_REQUIRED' },
        intakeQualification: { sources: ['NODE_INTAKE'], qualifications: [] },
        finalRules: [{ outcome: 'EFFECTIVE_DELIVERY', finalKind: '签收' }],
        finalRuleValidity: { anchor: 'CHANNEL_RESULT_OBSERVED', duration: 'P7DT12H' },
        sourceDataAmendment: { closed: true, rules: [] },
      },
    }),
    tz,
    names,
  );
  equal(valueOf(whole, '接单时查'), '必要单证；不要求人工复核');
  equal(valueOf(whole, '收件条件'), '节点收寄；没有别的条件');
  equal(valueOf(whole, '面单多久失效'), '渠道结果业务时间起 7 天 12 小时');
  equal(valueOf(whole, '接单后改资料'), '没写到的一律不让改');
  equal(valueOf(whole, '没写的几段'), undefined);
});

test('接受前财务控制策略、授权规则、客户服务规则：逐行复述，编码换成中文', () => {
  const control = publicationBodySummary(
    payload('PRE_ACCEPTANCE_FINANCIAL_CONTROL_POLICY', {
      preAcceptanceFinancialControlPolicy: {
        jointPassCondition: 'ALL_CONTROLS_PASS',
        controls: [{ control: 'CREDIT_CHECK', chargeScope: 'COD', order: 1, onFailure: 'REJECT', responsibility: 'RESP' }],
      },
    }),
    tz,
  );
  equal(valueOf(control, '怎样算通过'), '全部控制通过');
  equal(valueOf(control, '第 1 项'), 'COD 做信用校验；不通过就拒绝，RESP负责');
  const auth = publicationBodySummary(
    payload('AUTHORIZATION_RULE', { authorizationRule: { cancellationAuthority: [{ party: 'CUSTOMER', rule: 'RULE-1' }, { party: 'OPERATIONS', rule: 'RULE-2' }] } }),
    tz,
  );
  equal(valueOf(auth, '谁能取消'), '客户：RULE-1；运营：RULE-2');
  equal(valueOf(auth, '给哪条价格政策授权'), undefined);
  const direction = publicationBodySummary(
    payload('AUTHORIZATION_RULE', { references: { PRICE_RULE: 'IDP-PRICE-RULE-CN-SG-SELL' } }),
    tz,
  );
  equal(valueOf(direction, '给哪条价格政策授权'), 'IDP-PRICE-RULE-CN-SG-SELL');
  equal(valueOf(direction, '谁能取消'), '没有写');
  const rule = publicationBodySummary(
    payload('CUSTOMER_SERVICE_RULE', {
      customerServiceRule: {
        serviceProduct: 'PROD',
        responsible: 'WHO',
        scope: 'S',
        claimDeadlines: [{ kind: 'FIRST_CLAIM', startEvent: 'DELIVERED', days: 14, calendar: 'CAL' }],
        minimumMaterials: [{ claimKind: 'LOSS', materials: ['POD', 'INVOICE'] }],
      },
    }),
    tz,
  );
  equal(valueOf(rule, '给谁定'), '服务产品 PROD');
  equal(valueOf(rule, '几天内要提'), '客户首次索赔期限：DELIVERED 后 14 天，日历 CAL（系统算不出截止日）');
  equal(valueOf(rule, '至少要交什么'), '丢失：POD、INVOICE');
  equal(valueOf(rule, '赔多少'), '没有写');
  equal(valueOf(rule, '正文写的范围'), undefined);
});

test('价格政策：方向与换算翻成中文，方向一样就不提换算；没写含不含税照说，写了就列', () => {
  const base = {
    direction: 'SELL',
    pricingPlan: 'PLAN@1',
    planDirection: 'BUY',
    conversion: 'FROZEN_BUY_EVALUATION',
    scope: 'S',
    effectiveStartsAt: '2026-01-01T00:00:00Z',
  };
  const without = publicationBodySummary(payload('PRICE_RULE', { pricePolicy: base }), tz);
  equal(valueOf(without, '定的是哪种价'), '售价');
  equal(valueOf(without, '用哪份价格表'), 'PLAN@1（成本）');
  ok(valueOf(without, '怎么换算'));
  equal(valueOf(without, '含不含税'), '没有写');
  const same = publicationBodySummary(payload('PRICE_RULE', { pricePolicy: { ...base, planDirection: 'SELL', conversion: 'NONE' } }), tz);
  equal(valueOf(same, '怎么换算'), undefined);
  const withCaliber = publicationBodySummary(
    payload('PRICE_RULE', { pricePolicy: { ...base, caliber: { taxDisposition: 'TAX_INCLUSIVE', taxClassification: 'VAT6' } } }),
    tz,
  );
  deepEqual(valueOf(withCaliber, '含不含税'), '含税（VAT6）');
});

test('接单规则包不绑合同：说清哪些合同用它，不显空', () => {
  const facts = publicationBodySummary(
    payload('ACCEPTANCE_RULE_PACKAGE', {
      acceptanceRulePackage: {
        rulePackageBody: {
          serviceProduct: 'P',
          legalEntity: 'LE',
          scope: 'S',
          effectiveStartsAt: '2026-01-01T00:00:00Z',
          rules: [{ category: 'ROUTE', reference: 'r1' }],
        },
      },
    }),
    tz,
  );
  equal(valueOf(facts, '只给哪份合同用'), '不限，这个产品没有专门规则包的合同都用它');
});
