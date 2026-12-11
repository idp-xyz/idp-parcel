import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ProductTemplateRecord } from './api';
import { emptyAcceptanceRulePackageDraft } from './acceptance-rule-package-form';
import { applyProductTemplate, productTemplateCarries, productTemplateOptions } from './product-template';

const conditions = 'REFCFG-1:parcel-shipment/submission-conditions/SYN-A@1';
const otherConditions = 'REFCFG-1:parcel-shipment/submission-conditions/SYN-B@1';
const receipt = 'REFCFG-1:parcel-shipment/as-of-semantics/syn-receipt@1';
const conditionRow = { category: 'CROSS_FIELD_CONDITION', reference: conditions };
const otherRow = { category: 'CROSS_FIELD_CONDITION', reference: otherConditions };

function template(change: Partial<ProductTemplateRecord['acceptanceRulePackage']> = {}): ProductTemplateRecord {
  return {
    citation: 'REFCFG-1:party-commercial/product-templates/SYN-PRODUCT@1',
    identifier: 'party-commercial/product-templates/SYN-PRODUCT',
    version: 1,
    title: '合成产品',
    note: '合成说明',
    serviceForm: 'NETWORK_SERVICE',
    acceptanceRulePackage: {
      rules: [conditionRow],
      applicableGroups: ['PRODUCT_AND_SERVICE', 'REQUIRED_DOCUMENT'],
      asOfPolicies: [{ judgment: 'NETWORK_REACHABILITY', semantics: receipt }],
      ...change,
    },
  };
}

test('空草稿带出模板：占位的空规则行让位，三张表照模板填，时点政策版本留给人填', () => {
  const { draft, applied } = applyProductTemplate(emptyAcceptanceRulePackageDraft(), template());
  deepEqual(draft.body.rules, [conditionRow]);
  deepEqual(draft.acceptanceContent.applicableGroups, ['PRODUCT_AND_SERVICE', 'REQUIRED_DOCUMENT']);
  deepEqual(draft.asOfPolicies, [{ judgment: 'NETWORK_REACHABILITY', semantics: receipt, policyVersion: '' }]);
  deepEqual(applied.rules, [conditionRow]);
  deepEqual(applied.groups, ['PRODUCT_AND_SERVICE', 'REQUIRED_DOCUMENT']);
});

test('带出不动租户自己的格：对象、合同、范围、别的几节都原样', () => {
  const start = emptyAcceptanceRulePackageDraft();
  start.objectId = 'SYN-RULEPKG-01';
  start.body.contract = 'SYN-CONTRACT-01';
  start.acceptanceContent.manualReview = 'NOT_REQUIRED';
  start.intakeQualification.sources = ['NODE_INTAKE'];
  const { draft } = applyProductTemplate(start, template());
  equal(draft.objectId, 'SYN-RULEPKG-01');
  equal(draft.body.contract, 'SYN-CONTRACT-01');
  equal(draft.acceptanceContent.manualReview, 'NOT_REQUIRED');
  deepEqual(draft.intakeQualification.sources, ['NODE_INTAKE']);
  deepEqual(draft.finalRules, []);
});

test('已经填过的留着：别的规则行、已勾的组、填好的政策版本；同一份连带两遍不变', () => {
  const start = emptyAcceptanceRulePackageDraft();
  start.body.rules = [
    { category: 'SHIPMENT_INVARIANT', reference: 'SYN-RULE-01' },
    { category: '', reference: '' },
  ];
  start.acceptanceContent.applicableGroups = ['REQUIRED_DOCUMENT', 'MEMBER_BASELINE'];
  start.asOfPolicies = [{ judgment: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL', semantics: 'SYN-SEMANTICS', policyVersion: 'SYN-ASOF-01' }];
  const once = applyProductTemplate(start, template());
  const twice = applyProductTemplate(once.draft, template(), once.applied);
  deepEqual(twice, once);
  deepEqual(once.draft.body.rules, [{ category: 'SHIPMENT_INVARIANT', reference: 'SYN-RULE-01' }, conditionRow]);
  deepEqual(once.draft.acceptanceContent.applicableGroups, ['REQUIRED_DOCUMENT', 'MEMBER_BASELINE', 'PRODUCT_AND_SERVICE']);
  deepEqual(once.draft.asOfPolicies, [
    { judgment: 'PRE_ACCEPTANCE_FINANCIAL_CONTROL', semantics: 'SYN-SEMANTICS', policyVersion: 'SYN-ASOF-01' },
    { judgment: 'NETWORK_REACHABILITY', semantics: receipt, policyVersion: '' },
  ]);
  // 原本就勾着的「必要资料」组不算模板添的。
  deepEqual(once.applied.groups, ['PRODUCT_AND_SERVICE']);
});

test('同一类判断已有时点行：只把语义换成模板的，政策版本不动，不添第二行', () => {
  const start = emptyAcceptanceRulePackageDraft();
  start.asOfPolicies = [{ judgment: 'NETWORK_REACHABILITY', semantics: 'SYN-OTHER', policyVersion: 'SYN-ASOF-01' }];
  deepEqual(applyProductTemplate(start, template()).draft.asOfPolicies, [
    { judgment: 'NETWORK_REACHABILITY', semantics: receipt, policyVersion: 'SYN-ASOF-01' },
  ]);
});

test('模板不带规则行：草稿原有的规则行连占位的那行都不动', () => {
  const { draft } = applyProductTemplate(emptyAcceptanceRulePackageDraft(), template({ rules: [], applicableGroups: ['PRODUCT_AND_SERVICE'] }));
  deepEqual(draft.body.rules, [{ category: '', reference: '' }]);
});

test('换一份模板再带：上一份添的规则行撤掉，人自己的行与时点行留着', () => {
  const start = emptyAcceptanceRulePackageDraft();
  start.body.rules = [{ category: 'SHIPMENT_INVARIANT', reference: 'SYN-RULE-01' }];
  const first = applyProductTemplate(start, template());
  const second = applyProductTemplate(first.draft, template({ rules: [otherRow] }), first.applied);
  deepEqual(second.draft.body.rules, [{ category: 'SHIPMENT_INVARIANT', reference: 'SYN-RULE-01' }, otherRow]);
  deepEqual(second.draft.acceptanceContent.applicableGroups, first.draft.acceptanceContent.applicableGroups);
  deepEqual(second.draft.asOfPolicies, first.draft.asOfPolicies);
  deepEqual(second.applied.rules, [otherRow]);
});

test('换成一份不带提交条件的模板：上一份添的条件行与「必要资料」组一起撤，规则表补回占位的空行', () => {
  const first = applyProductTemplate(emptyAcceptanceRulePackageDraft(), template());
  const second = applyProductTemplate(first.draft, template({ rules: [], applicableGroups: ['PRODUCT_AND_SERVICE'] }), first.applied);
  deepEqual(second.draft.body.rules, [{ category: '', reference: '' }]);
  deepEqual(second.draft.acceptanceContent.applicableGroups, ['PRODUCT_AND_SERVICE']);
  deepEqual(second.applied, { template: second.applied.template, rules: [], groups: ['PRODUCT_AND_SERVICE'] });
});

test('换模板不撤人原本就有的：草稿里先有同样的条件行、先勾着同样的组，模板没添它们', () => {
  const start = emptyAcceptanceRulePackageDraft();
  start.body.rules = [conditionRow];
  start.acceptanceContent.applicableGroups = ['REQUIRED_DOCUMENT'];
  const first = applyProductTemplate(start, template());
  deepEqual(first.applied.rules, []);
  const second = applyProductTemplate(first.draft, template({ rules: [otherRow], applicableGroups: ['PRODUCT_AND_SERVICE'] }), first.applied);
  deepEqual(second.draft.body.rules, [conditionRow, otherRow]);
  deepEqual(second.draft.acceptanceContent.applicableGroups, ['REQUIRED_DOCUMENT', 'PRODUCT_AND_SERVICE']);
});

test('下拉各项与「带了什么」那句', () => {
  deepEqual(productTemplateOptions([template()]), [
    { value: 'REFCFG-1:party-commercial/product-templates/SYN-PRODUCT@1', label: '合成产品 · 第 1 版' },
  ]);
  equal(productTemplateCarries(template()), '规则引用 1 行、适用的校验组 2 个、时点策略 1 行');
  equal(productTemplateCarries(template({ rules: [], asOfPolicies: [] })), '适用的校验组 2 个');
});
