import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  guidedFieldShown,
  guidedValuesAfterChange,
  suggestionsOf,
  type GuidedFieldSpec,
  type GuidedFormValues,
} from '../../components/guided-form/guided-forms';
import { formFieldLabels, notAcceptedTail } from '../../components/registration/answer-rows';
import type {
  CustomerAccountRecord,
  CustomerContractRecord,
  GroupLegalEntityRecord,
  SettlementPolicyRecord,
  SupplierAgreementRecord,
} from '../party/api';
import { parameterOutcomeLabels, parameterRegisters, type SettlementParameterRow } from './parameters';
import { noParameterReferences, parameterFormWith, payableAgreementHint, type ParameterReferences } from './parameter-references';

const policy = (objectId: string, version: string, registeredAt: string, legalEntity: string, counterparty: string, currency: string) =>
  ({ objectId, version, registeredAt, legalEntity, counterparty, currency }) as SettlementPolicyRecord;

const agreement = (objectId: string, version: string, supplier: string, legalEntity: string) =>
  ({ objectId, version, supplier, legalEntity }) as SupplierAgreementRecord;

const account = (register: string, fields: Record<string, string>): SettlementParameterRow => ({ register, fields });

const references: ParameterReferences = {
  ...noParameterReferences,
  legalEntities: [
    { legalEntityId: 'SYN-LE-01', partyName: '合成主体一' },
    { legalEntityId: 'SYN-LE-09', partyName: '停用的主体', deactivatedAt: '2026-01-01T00:00:00Z' },
  ] as GroupLegalEntityRecord[],
  customerAccounts: [
    { accountId: 'SYN-CA-01', customerPartyId: 'SYN-PARTY-SHIPPER-01', customerPartyName: '合成货主一' },
  ] as CustomerAccountRecord[],
  customerContracts: [{ objectId: 'SYN-CONTRACT-01', customerAccountId: 'SYN-CA-01' }] as CustomerContractRecord[],
  currencies: [{ value: 'CNY', label: '人民币（CNY）' }],
  policies: [
    policy('SYN-SP-01', 'v1', '2026-01-01T00:00:00Z', 'SYN-LE-OLD', 'SYN-PARTY-SHIPPER-01', 'USD'),
    policy('SYN-SP-01', 'v2', '2026-02-01T00:00:00Z', 'SYN-LE-01', 'SYN-PARTY-SHIPPER-01', 'CNY'),
  ],
  agreements: [
    agreement('SYN-SA-TRUNK', 'v1', 'SYN-PARTY-CARRIER-01', 'SYN-LE-01'),
    agreement('SYN-SA-TRUNK', 'v2', 'SYN-PARTY-CARRIER-01', 'SYN-LE-01'),
    agreement('SYN-SA-A', 'v1', 'SYN-PARTY-CARRIER-02', 'SYN-LE-01'),
    agreement('SYN-SA-B', 'v1', 'SYN-PARTY-CARRIER-02', 'SYN-LE-02'),
  ],
  rows: [
    account('settlement-account', {
      account_id: 'SYN-ACC-AR-01',
      direction: 'RECEIVABLE',
      counterparty_id: 'SYN-PARTY-SHIPPER-01',
      legal_entity_id: 'SYN-LE-01',
      currency: 'CNY',
    }),
    account('settlement-account', {
      account_id: 'SYN-ACC-AP-01',
      direction: 'PAYABLE',
      counterparty_id: 'SYN-PARTY-CARRIER-01',
      legal_entity_id: 'SYN-LE-01',
      currency: 'CNY',
    }),
    account('fee-item-mapping', { pricing_charge_code: 'BASE_FREIGHT', fee_item: 'SYN-FEE-FREIGHT' }),
    account('buy-evaluation-trigger', { occurrence_reason: 'BOOKING', fee_item_ref: 'SYN-FEE-BOOKING' }),
    account('allocation-fee-item-rule', { fee_item: 'SYN-FEE-FREIGHT', rule_version: 'SYN-RULE/v1' }),
  ],
};

function formOf(registerId: string) {
  const register = parameterRegisters.find((candidate) => candidate.id === registerId);
  ok(register, registerId);
  return parameterFormWith(register, references);
}

/** 此刻画着的那一格：同一路径按别的格切换写法时只取画着的。 */
function shownField(fields: readonly GuidedFieldSpec[], path: string, values: GuidedFormValues): GuidedFieldSpec {
  const field = fields.find((candidate) => candidate.path === path && guidedFieldShown(candidate, values));
  ok(field, path);
  return field;
}

const valuesOf = (fields: readonly GuidedFieldSpec[], path: string, values: GuidedFormValues) =>
  suggestionsOf(shownField(fields, path, values), values).map((option) => option.value);

test('结算账户：应收时结算政策从已发布的里挑，选中后主体、对方、币种照现行版本带上', () => {
  const { fields } = formOf('settlement-account');
  const receivable = { direction: 'RECEIVABLE' };
  deepEqual(valuesOf(fields, 'settlementPolicyId', receivable), ['SYN-SP-01']);
  const filled = guidedValuesAfterChange(fields, receivable, 'settlementPolicyId', 'SYN-SP-01');
  equal(filled.legalEntityId, 'SYN-LE-01');
  equal(filled.counterpartyId, 'SYN-PARTY-SHIPPER-01');
  equal(filled.currency, 'CNY');
  // 还在输入、认不出的值什么都不带。
  deepEqual(guidedValuesAfterChange(fields, receivable, 'settlementPolicyId', 'SYN-SP'), { direction: 'RECEIVABLE', settlementPolicyId: 'SYN-SP' });
  deepEqual(valuesOf(fields, 'counterpartyId', receivable), ['SYN-PARTY-SHIPPER-01']);
  deepEqual(valuesOf(fields, 'responsibilityBasis', { ...receivable, counterpartyId: 'SYN-PARTY-SHIPPER-01' }), ['SYN-CONTRACT-01']);
});

test('结算账户：应付时那一格改问供应商协议，选对方带上主体、协议与依据，不带币种', () => {
  const { fields } = formOf('settlement-account');
  const payable = { direction: 'PAYABLE' };
  const agreementField = shownField(fields, 'settlementPolicyId', payable);
  equal(agreementField.label, '供应商协议');
  equal(agreementField.hint, payableAgreementHint);
  deepEqual(valuesOf(fields, 'counterpartyId', payable), ['SYN-PARTY-CARRIER-01', 'SYN-PARTY-CARRIER-02']);
  const filled = guidedValuesAfterChange(fields, payable, 'counterpartyId', 'SYN-PARTY-CARRIER-01');
  equal(filled.legalEntityId, 'SYN-LE-01');
  equal(filled.settlementPolicyId, 'SYN-SA-TRUNK');
  equal(filled.responsibilityBasis, 'SYN-SA-TRUNK');
  equal(filled.currency, undefined);
  // 名下两份协议、两个主体：不替人挑，只列出这一家的协议。
  const two = guidedValuesAfterChange(fields, payable, 'counterpartyId', 'SYN-PARTY-CARRIER-02');
  equal(two.settlementPolicyId, undefined);
  equal(two.legalEntityId, undefined);
  deepEqual(valuesOf(fields, 'settlementPolicyId', two), ['SYN-SA-A', 'SYN-SA-B']);
  // 挑中其中一份，主体照那份协议写。
  equal(guidedValuesAfterChange(fields, two, 'settlementPolicyId', 'SYN-SA-B').legalEntityId, 'SYN-LE-02');
});

test('供应商应付账户：供应商只列有协议的，选中后主体、币种与它唯一的应付账户一起带上，账户只列这一家的应付账户', () => {
  const { fields } = formOf('supplier-payable-account');
  deepEqual(valuesOf(fields, 'supplierId', {}), ['SYN-PARTY-CARRIER-01', 'SYN-PARTY-CARRIER-02']);
  const filled = guidedValuesAfterChange(fields, {}, 'supplierId', 'SYN-PARTY-CARRIER-01');
  equal(filled.legalEntityId, 'SYN-LE-01');
  equal(filled.currency, 'CNY');
  equal(filled.accountId, 'SYN-ACC-AP-01');
  deepEqual(valuesOf(fields, 'accountId', { supplierId: 'SYN-PARTY-CARRIER-01' }), ['SYN-ACC-AP-01']);
  deepEqual(valuesOf(fields, 'accountId', { supplierId: 'SYN-PARTY-CARRIER-02' }), []);
});

test('各签的引用格都挂上候选：停用的主体不列，币种只列启用着的，账户只列应收的，费用项目与规则版本取各本册上登过的', () => {
  const ceiling = formOf('audit-escalation-ceiling').fields;
  deepEqual(valuesOf(ceiling, 'legalEntityId', {}), ['SYN-LE-01']);
  deepEqual(valuesOf(ceiling, 'currency', {}), ['CNY']);
  equal(guidedValuesAfterChange(ceiling, {}, 'supplierId', 'SYN-PARTY-CARRIER-01').currency, 'CNY');
  deepEqual(valuesOf(formOf('sell-billing-moment-adoption').fields, 'accountId', {}), ['SYN-ACC-AR-01']);
  deepEqual(valuesOf(formOf('statement-cycle').fields, 'accountId', {}), ['SYN-ACC-AR-01']);
  deepEqual(valuesOf(formOf('charge-attribution').fields, 'feeItem', {}), ['SYN-FEE-FREIGHT', 'SYN-FEE-BOOKING']);
  deepEqual(valuesOf(formOf('allocation-form').fields, 'ruleVersion', {}), ['SYN-RULE/v1']);
  const conversion = formOf('operating-conversion').fields;
  deepEqual(valuesOf(conversion, 'fromCurrency', {}), ['CNY']);
  deepEqual(valuesOf(conversion, 'reportingCurrency', {}), ['CNY']);
  // 新开的结算账户编号不挂候选：它是这一笔要起的号。
  deepEqual(valuesOf(formOf('settlement-account').fields, 'accountId', {}), []);
});

test('应收账户对不上结算政策时，答复按表单上的格名说是哪一格、政策上写的是什么', () => {
  const form = formOf('settlement-account');
  const labels = formFieldLabels(form);
  equal(parameterOutcomeLabels.INPUT_NOT_ACCEPTED, '有一格不成立，没有登记：照原因改了再交');
  equal(
    notAcceptedTail(
      { outcome: 'INPUT_NOT_ACCEPTED', cause: '结算政策 SYN-SP-09 在本租户没有已发布的版本', field: 'settlementPolicyId' },
      labels,
    ),
    '原因：结算政策 SYN-SP-09 在本租户没有已发布的版本；不成立的那一格：结算政策',
  );
  equal(
    notAcceptedTail({ outcome: 'INPUT_NOT_ACCEPTED', cause: '币种与结算政策 SYN-SP-01（v2）上写的不同：政策写的是 CNY', field: 'currency' }, labels),
    '原因：币种与结算政策 SYN-SP-01（v2）上写的不同：政策写的是 CNY；不成立的那一格：币种',
  );
});

test('读不到读口时引用格没有候选，表单照旧手填', () => {
  const register = parameterRegisters.find((candidate) => candidate.id === 'settlement-account');
  ok(register);
  const { fields } = parameterFormWith(register, noParameterReferences);
  for (const field of fields) deepEqual(suggestionsOf(field, { direction: 'RECEIVABLE' }), [], field.path);
});
