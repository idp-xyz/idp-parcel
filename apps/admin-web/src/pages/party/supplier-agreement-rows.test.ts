import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { SupplierAgreementListResponseBody } from './api';
import { supplierAgreementColumns, supplierAgreementRowsOf } from './supplier-agreement-rows';

// 输入照后端 query_commercial_relations_test.go 里
// TestSupplierAgreementsEndpointTranscribesContentOnlyWhenRegistered 钉住的两行：带正文（协议区间带结束、
// 登记时刻晚于发布一小时）与只有壳。正文各键只在 contentRegistered 为真时在场是后端契约，壳在正文缺是合法状态。
const agreements: SupplierAgreementListResponseBody = {
  outcome: 'SUPPLIER_AGREEMENTS_LISTED',
  page: { size: 200, next: null, total: null },
  agreements: [
    {
      objectId: 'agreement-1',
      version: 'v1',
      scope: 'scope-1',
      status: 'EFFECTIVE',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      publishedAt: '2026-01-01T00:00:00Z',
      contentRegistered: true,
      supplier: 'supplier-1',
      legalEntity: 'legal-1',
      purchasePlan: 'plan-buy-1',
      agreementScope: 'scope-procurement',
      agreementEffectiveStartsAt: '2026-01-01T00:00:00Z',
      agreementEffectiveEndsAt: '2026-01-02T00:00:00Z',
      registeredAt: '2026-01-01T01:00:00Z',
      signingEvidenceRegistered: true,
    },
    {
      objectId: 'agreement-2',
      version: 'v1',
      scope: 'scope-1',
      status: 'EFFECTIVE',
      effectiveStartsAt: '2026-01-01T00:00:00Z',
      publishedAt: '2026-01-01T00:00:00Z',
      contentRegistered: false,
    },
  ],
};

// 有效期一列摆正文里的那一个：委托运输能不能用这份协议认的是它。版本上的范围与区间收在技术详情里。
test('目录与详情的列集：和谁签、哪张价格表、怎么收费、有效到什么时候、出了事怎么赔', () => {
  deepEqual(
    supplierAgreementColumns.map((column) => column.header),
    [
      '协议',
      '供应商',
      '签约主体',
      '采购服务',
      '协议状态',
      '计价状态',
      '截止时间',
      '生效时间',
      '适用范围',
      '外部合同号',
      '签署凭证',
      '采购价格表',
      '计费条件',
      '责任与索赔条款',
    ],
  );
});

test('带正文的行逐键上列：正文「已登记」，协议区间带结束，登记时间单列', () => {
  const [full] = supplierAgreementRowsOf(agreements);

  equal(full.key, 'agreement-1@v1');
  equal(full.values.identity, 'agreement-1@v1');
  equal(full.values.scope, 'scope-1');
  equal(full.values.status, '已生效');
  equal(full.values.effective, '2026-01-01 00:00:00 UTC → 持续有效');
  equal(full.values.publishedAt, '2026-01-01 00:00:00 UTC');
  equal(full.values.contentRegistered, '已登记');
  equal(full.values.signingEvidence, '已登记');
  equal(full.values.supplier, 'supplier-1');
  equal(full.values.legalEntity, 'legal-1');
  equal(full.values.purchasePlan, 'plan-buy-1（随价卡调价）');
  equal(full.values.chargeConditions, '没写：不会自动计成本');
  equal(full.values.agreementScope, 'scope-procurement');
  equal(full.values.agreementEffective, '2026-01-01 00:00:00 UTC → 2026-01-02 00:00:00 UTC');
  equal(full.values.registeredAt, '2026-01-01 01:00:00 UTC');
});

// 与合同页同一判据：壳可先入册、正文随发布登记，只有壳的行照列不消失；正文各格不上值（模板显「—」），
// 正文那一格说「未登记」——那是去发布正文的信号，与下面「响应不合契约」要人去查写侧是相反的两件事。
test('只有壳的行照列为「未登记」，正文各格不上值，不从目录上消失', () => {
  const [, bare] = supplierAgreementRowsOf(agreements);

  equal(bare.key, 'agreement-2@v1');
  equal(bare.values.identity, 'agreement-2@v1');
  equal(bare.values.status, '已生效');
  equal(bare.values.contentRegistered, '未登记');
  equal(bare.values.signingEvidence, '未登记');
  for (const id of ['supplier', 'legalEntity', 'purchasePlan', 'agreementScope', 'agreementEffective', 'registeredAt']) {
    ok(!(id in bare.values), `只有壳时 ${id} 不该有值`);
  }
});

test('布尔说已登记而正文键缺了是响应不合契约，如实点名而不是显示成空', () => {
  const [odd] = supplierAgreementRowsOf({
    ...agreements,
    agreements: [{ ...agreements.agreements[1], objectId: 'agreement-odd', contentRegistered: true }],
  });

  equal(odd.values.contentRegistered, '数据异常：内容不全');
  equal(odd.values.supplier, '数据异常：缺这一项');
  equal(odd.values.legalEntity, '数据异常：缺这一项');
  equal(odd.values.purchasePlan, '数据异常：缺这一项');
  equal(odd.values.agreementScope, '数据异常：缺这一项');
  equal(odd.values.agreementEffective, '数据异常：缺这一项');
  equal(odd.values.registeredAt, '数据异常：缺这一项');
});

// 协议区间无上界是登记方说出的合法声明（发布签那格「留空即持续有效」），不是键缺：不得点名成不合契约。
test('协议区间不带结束是合法声明，按「持续有效」显示而不是点名缺失', () => {
  const [open] = supplierAgreementRowsOf({
    ...agreements,
    agreements: [{ ...agreements.agreements[0], agreementEffectiveEndsAt: undefined }],
  });

  equal(open.values.contentRegistered, '已登记');
  equal(open.values.agreementEffective, '2026-01-01 00:00:00 UTC → 持续有效');
});

// 票 party-commercial-uiux/07：供应商与责任法人交引用原值给页面画带名称的链接；只有壳的行没有这两项。
test('供应商与责任法人两格交引用原值，只有壳的行没有引用', () => {
  const rows = supplierAgreementRowsOf(agreements);
  deepEqual(rows[0].refs, {
    supplier: { kind: 'party', id: 'supplier-1' },
    legalEntity: { kind: 'legal-entity', id: 'legal-1' },
  });
  deepEqual(rows[1].refs, {});
});
