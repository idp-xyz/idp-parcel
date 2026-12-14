import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  buildGuidedPayload,
  guidedValuesAfterChange,
  guidedValuesOf,
  initialGuidedValues,
  type GuidedFormValues,
} from '../../components/guided-form/guided-forms';
import { customsRegistrationForm, emptyCustomsFormChoices, nodeZoneNextVersionValues, type CustomsFormKind } from './registration-forms';
import { registrationFormHints, registrationSnapshotHints, registrationTitles } from './presentation';

// 本文件钉的是「表单装出的就是命令行吃的那一份」：演示租户的清关种子（scripts/demo-seeds/data/customs，哪份是哪一口照灌种脚本
// 250-customs.sh 认）与租户验收走查登过的几份（形状照抄，编码一律用 SYN-FRESH- 开头的合成值），逐份摊回表单值、再由表单装出报文，与原件逐键相等；
// 没有种子的写法手搭一份。种子带 tenantId 是受控批量口的写法，在线口不收，比对前拿掉。

const seedRoot = '../../scripts/demo-seeds';

const allKinds: CustomsFormKind[] = [
  'candidate-port',
  'declaration-path',
  'node-zone',
  'interpretation-rule',
  'case-requirement',
  'jurisdiction-coverage',
  'gate-catalog',
  'duty-payment-gate-rule',
  'weight-discrepancy-gate-rule',
  'duty-collaboration',
  'duty-payment-verification',
  'regulatory-credential',
];

function roundTrip(kind: CustomsFormKind, snapshot: Record<string, unknown>, label: string): void {
  const form = customsRegistrationForm(kind, emptyCustomsFormChoices);
  const values = initialGuidedValues(form.fields, guidedValuesOf(form.fields, snapshot));
  const built = buildGuidedPayload(form, values);
  ok(built.ok, `${label}：表单没装出来 ${JSON.stringify(built.ok ? null : built)}`);
  if (built.ok) deepEqual(built.payload, snapshot, label);
}

const covered = new Set<CustomsFormKind>();

test('演示种子逐份经表单装回原样', () => {
  const script = readFileSync(`${seedRoot}/steps/250-customs.sh`, 'utf8');
  const lines = [...script.matchAll(/parcel-customs-register" ([a-z-]+) -input "\$SEEDS\/(customs\/[^"]+\.json)"/g)];
  ok(lines.length > 0, '灌种脚本里没认出任何一行');
  for (const [, command, file] of lines) {
    // 没有逐格表单的口（申报准备、认定、义务、申报通道……）不比。
    if (!(allKinds as string[]).includes(command)) continue;
    const kind = command as CustomsFormKind;
    const { tenantId: _tenant, ...online } = JSON.parse(readFileSync(`${seedRoot}/data/${file}`, 'utf8')) as Record<string, unknown>;
    roundTrip(kind, online, file);
    covered.add(kind);
  }
});

test('租户验收走查登过的几份经表单装回原样', () => {
  const appliesFrom = '2026-01-01T00:00:00Z';
  const walked: [CustomsFormKind, string, Record<string, unknown>][] = [
    ['declaration-path', 'd1', { pathRef: 'SYN-FRESH-PATH-CN-EXPORT-01', portRef: 'SYN-FRESH-PORT-SHA-01', direction: 'EXPORT', declarationMode: 'SYN-FRESH-MODE-MANIFEST-01', appliesFrom }],
    ['declaration-path', 'd2', { pathRef: 'SYN-FRESH-PATH-SG-IMPORT-01', portRef: 'SYN-FRESH-PORT-SIN-01', direction: 'IMPORT', declarationMode: 'SYN-FRESH-MODE-FORMAL-01', appliesFrom }],
    ['duty-payment-gate-rule', 'dr1', { action: 'OUTBOUND_RELEASE', boundaryRef: 'SYN-FRESH-PROC-CN-EXPORT', notAPrecondition: true }],
    ['duty-payment-gate-rule', 'dr2', { action: 'CROSS_CUSTOMS_MOVEMENT', boundaryRef: 'SYN-FRESH-PROC-CN-EXPORT', notAPrecondition: true }],
    ['gate-catalog', 'g1', { action: 'OUTBOUND_RELEASE', boundaryRef: 'SYN-FRESH-PROC-CN-EXPORT', registeredAt: '2026-12-10T13:05:41Z' }],
    ['gate-catalog', 'g2', { action: 'CROSS_CUSTOMS_MOVEMENT', boundaryRef: 'SYN-FRESH-PROC-CN-EXPORT', registeredAt: '2026-12-10T13:05:41Z' }],
    ['interpretation-rule', 'ir1', { resultLayer: 'REGULATORY_RECEIPT', jurisdictionRef: 'SYN-FRESH-JUR-CN', ruleRef: 'SYN-FRESH-IR-CN-REGULATORY_RECEIPT-01', appliesFrom }],
    ['interpretation-rule', 'ir2', { resultLayer: 'BUSINESS_ACCEPTANCE', jurisdictionRef: 'SYN-FRESH-JUR-CN', ruleRef: 'SYN-FRESH-IR-CN-BUSINESS_ACCEPTANCE-01', appliesFrom }],
    ['interpretation-rule', 'ir3', { resultLayer: 'RELEASE_RESULT', jurisdictionRef: 'SYN-FRESH-JUR-CN', ruleRef: 'SYN-FRESH-IR-CN-RELEASE_RESULT-01', appliesFrom }],
    ['candidate-port', 'p1', { portRef: 'SYN-FRESH-PORT-SHA-01', country: 'CN', displayName: '上海出境口岸', appliesFrom }],
    ['candidate-port', 'p2', { portRef: 'SYN-FRESH-PORT-SIN-01', country: 'SG', displayName: '新加坡入境口岸', appliesFrom }],
    ['case-requirement', 'r1', { jurisdictionRef: 'SYN-FRESH-JUR-CN', direction: 'EXPORT', procedureRef: 'SYN-FRESH-PROC-CN-EXPORT', required: true, basis: 'SYN-FRESH-BASIS-CASE-REQ-01' }],
    ['case-requirement', 'r2', { jurisdictionRef: 'SYN-FRESH-JUR-SG', direction: 'IMPORT', procedureRef: 'SYN-FRESH-PROC-SG-IMPORT', required: false, basis: 'SYN-FRESH-BASIS-CASE-REQ-02' }],
    ['weight-discrepancy-gate-rule', 'wr1', { action: 'OUTBOUND_RELEASE', boundaryRef: 'SYN-FRESH-PROC-CN-EXPORT', notAPrecondition: true }],
    ['weight-discrepancy-gate-rule', 'wr2', { action: 'CROSS_CUSTOMS_MOVEMENT', boundaryRef: 'SYN-FRESH-PROC-CN-EXPORT', notAPrecondition: true }],
    ['node-zone', 'z1', { nodeRef: 'SYN-FRESH-NODE-SHA-HUB', zoneRef: 'CN', appliesFrom }],
    ['node-zone', 'z2', { nodeRef: 'SYN-FRESH-NODE-SIN-HUB', zoneRef: 'SG', appliesFrom }],
    ['node-zone', 'z3', { nodeRef: 'SYN-FRESH-NODE-SIN-LM', zoneRef: 'SG', appliesFrom }],
  ];
  for (const [kind, label, snapshot] of walked) roundTrip(kind, snapshot, label);
});

test('没有种子的写法手搭一份：按核对结果放过的税费、带容差的毛重、不受检查的一步、付款核对', () => {
  roundTrip(
    'duty-payment-gate-rule',
    {
      scopeRef: 'SYN-UNIT-CN-EXPORT-01',
      action: 'LOADING_DEPARTURE',
      boundaryRef: 'SYN-PROC-CN-EXPORT',
      acceptCoverage: ['COVERED'],
      acceptDelta: ['NO_DELTA', 'EXCESS'],
      acceptValidity: ['VALID'],
    },
    '按核对结果放过的税费',
  );
  roundTrip(
    'weight-discrepancy-gate-rule',
    { action: 'FINAL_DELIVERY', boundaryRef: 'SYN-PROC-CN-EXPORT', maxDelta: '0.5', unit: 'KG' },
    '带容差的毛重',
  );
  roundTrip(
    'weight-discrepancy-gate-rule',
    { action: 'FINAL_DELIVERY', boundaryRef: 'SYN-PROC-CN-EXPORT', maxDelta: '0', unit: 'KG' },
    '零容差',
  );
  roundTrip(
    'gate-catalog',
    { action: 'FINAL_DELIVERY', boundaryRef: 'SYN-PROC-CN-EXPORT', notGuarded: true, registeredAt: '2026-01-05T05:10:00Z' },
    '不受检查的一步',
  );
  roundTrip(
    'duty-payment-verification',
    {
      dutyRef: 'SYN-DUTY-CN-SG-01',
      fundsRef: 'SYN-FUNDS-01',
      fundsVersion: '1',
      scopeRef: 'SYN-UNIT-CN-EXPORT-01',
      procedureRef: 'SYN-PROC-CN-EXPORT',
      coverage: 'PARTIAL',
      delta: 'SHORT',
      validity: 'VALID',
      basis: 'SYN-BASIS-FUNDS-MATCH-01',
    },
    '付款核对',
  );
  covered.add('duty-payment-verification');
});

test('每个口都有一份经表单装回原样', () => {
  deepEqual([...covered].sort(), [...allKinds].sort());
});

function build(kind: CustomsFormKind, values: GuidedFormValues) {
  const form = customsRegistrationForm(kind, emptyCustomsFormChoices);
  return buildGuidedPayload(form, { ...initialGuidedValues(form.fields), ...values });
}

test('两条门禁规则二选一：选了「不是这一步的前提」，另一边填过的格也不写；两边都没选不让提交', () => {
  const waived = build('duty-payment-gate-rule', {
    action: 'OUTBOUND_RELEASE',
    boundaryRef: 'P',
    notAPrecondition: 'true',
    acceptCoverage: ['COVERED'],
    acceptDelta: ['NO_DELTA'],
    acceptValidity: ['VALID'],
  });
  ok(waived.ok);
  if (waived.ok) deepEqual(waived.payload, { action: 'OUTBOUND_RELEASE', boundaryRef: 'P', notAPrecondition: true });
  const weight = build('weight-discrepancy-gate-rule', { action: 'OUTBOUND_RELEASE', boundaryRef: 'P', notAPrecondition: 'true', maxDelta: '1', unit: 'KG' });
  ok(weight.ok);
  if (weight.ok) deepEqual(weight.payload, { action: 'OUTBOUND_RELEASE', boundaryRef: 'P', notAPrecondition: true });
  equal(build('duty-payment-gate-rule', { action: 'OUTBOUND_RELEASE', boundaryRef: 'P' }).ok, false);
  equal(build('duty-payment-gate-rule', { action: 'OUTBOUND_RELEASE', boundaryRef: 'P', notAPrecondition: 'false' }).ok, false, '要看核对结果却一项没勾');
});

test('税费付款这一道的接受集合不摆待确认与冲突：领域构造拒这两样', () => {
  const fields = customsRegistrationForm('duty-payment-gate-rule', emptyCustomsFormChoices).fields;
  const values = (path: string) => fields.find((field) => field.path === path)?.options?.map((option) => option.value);
  deepEqual(values('acceptCoverage'), ['NONE', 'PARTIAL', 'COVERED']);
  deepEqual(values('acceptDelta'), ['NO_DELTA', 'SHORT', 'EXCESS']);
  deepEqual(values('acceptValidity'), ['VALID', 'INVALIDATED']);
});

test('放行检查项目的提示说清三样都要登，「不是这一步的前提」也算登了，并指到两条规则的表单', () => {
  const form = registrationFormHints['gate-catalog'];
  ok(form.includes(registrationTitles['duty-payment-gate-rule']), form);
  ok(form.includes(registrationTitles['weight-discrepancy-gate-rule']), form);
  ok(form.includes('不是这一步的前提') && form.includes('也算登了'), form);
  ok(!form.includes('另行登记'), '旧提示把两条规则说成可选');
  const snapshot = registrationSnapshotHints['gate-catalog'];
  ok(snapshot.includes('notAPrecondition: true') && snapshot.includes('都登上'), snapshot);
  ok(!snapshot.includes('还要等别的条件时'), '旧提示把两条规则说成可选');
});

test('税费付款事项：按核定税费付带核定税费，明确无需付款带依据，另一格收起', () => {
  const built = build('duty-collaboration', {
    kind: 'EXPLICITLY_NOT_REQUIRED',
    dutyRef: '收起的格不写',
    noPayBasis: 'B',
    scopeRef: 'S',
    obligorRef: 'O',
    requirementRef: 'R',
    targetRef: 'T',
  });
  ok(built.ok);
  if (built.ok) {
    deepEqual(built.payload, { kind: 'EXPLICITLY_NOT_REQUIRED', noPayBasis: 'B', scopeRef: 'S', obligorRef: 'O', requirementRef: 'R', targetRef: 'T' });
  }
});

test('监管凭证：次数额度原件没写就空着，填 0 与不填装出同一份；负数不让提交', () => {
  const base = {
    credentialId: 'SYN-CRED-01',
    issuerRef: 'SYN-AUTH-01',
    holderRef: 'SYN-BROKER-01',
    procedureRef: 'SYN-PROC-01',
    validFrom: '2026-01-01T00:00:00Z',
    validTo: '2026-12-31T00:00:00+08:00',
  };
  const unstated = build('regulatory-credential', base);
  ok(unstated.ok);
  if (unstated.ok) deepEqual(unstated.payload, base);
  const zero = build('regulatory-credential', { ...base, uses: '0' });
  ok(zero.ok);
  if (zero.ok) deepEqual(zero.payload, base);
  const twelve = build('regulatory-credential', { ...base, uses: '12' });
  ok(twelve.ok);
  if (twelve.ok) equal(twelve.payload.uses, 12);
  equal(build('regulatory-credential', { ...base, uses: '-1' }).ok, false);
  const { validTo: _validTo, ...withoutEnd } = base;
  equal(build('regulatory-credential', withoutEnd).ok, false, '有效期两端都要填');
});

test('网点关务区域照这一版改出新版：网点与区域照抄，从何时起留空要人填，装出的报文缺这一格不成形', () => {
  const values = nodeZoneNextVersionValues({ node: 'SYN-NODE-A', zone: 'SYN-ZONE-CN' });
  equal(values.nodeRef, 'SYN-NODE-A');
  equal(values.zoneRef, 'SYN-ZONE-CN');
  equal(values.appliesFrom ?? '', '');
  const form = customsRegistrationForm('node-zone', emptyCustomsFormChoices);
  equal(buildGuidedPayload(form, { ...initialGuidedValues(form.fields), ...values }).ok, false);
  const appliesFrom = '2027-01-01T00:00:00Z';
  const filled = buildGuidedPayload(form, {
    ...initialGuidedValues(form.fields),
    ...values,
    appliesFrom: guidedValuesOf(form.fields, { appliesFrom }).appliesFrom,
  });
  ok(filled.ok);
  if (filled.ok) deepEqual(filled.payload, { nodeRef: 'SYN-NODE-A', zoneRef: 'SYN-ZONE-CN', appliesFrom });
});

// Covers: 辖区覆盖——选国家组把成员填进名单（国家组本身不进报文），填进来的照样能增删；名单空着不让提交。
test('辖区覆盖按国家组填名单，报文里只有名单', () => {
  const choices = {
    ...emptyCustomsFormChoices,
    countryGroups: [{ value: 'SYN-GROUP', label: '合成国家组', members: ['DE', 'FR'] }],
  };
  const form = customsRegistrationForm('jurisdiction-coverage', choices);
  const start = {
    ...initialGuidedValues(form.fields),
    jurisdictionRef: 'SYN-FRESH-JUR-UNION',
    appliesFrom: '2026-01-01T00:00:00Z',
    basis: 'SYN-FRESH-BASIS-UNION',
  };
  const empty = buildGuidedPayload(form, start);
  ok(!empty.ok, '名单空着不该装得出来');

  const filled = guidedValuesAfterChange(form.fields, start, 'countryGroup', 'SYN-GROUP');
  const built = buildGuidedPayload(form, filled);
  ok(built.ok, JSON.stringify(built));
  if (built.ok) {
    deepEqual(built.payload, {
      jurisdictionRef: 'SYN-FRESH-JUR-UNION',
      countries: ['DE', 'FR'],
      appliesFrom: '2026-01-01T00:00:00Z',
      basis: 'SYN-FRESH-BASIS-UNION',
    });
  }
  // 认不出的国家组什么都不带，已填的名单不动。
  deepEqual(guidedValuesAfterChange(form.fields, filled, 'countryGroup', 'NOPE').countries, filled.countries);
  // 没有国家组可挑时不摆这一格。
  equal(customsRegistrationForm('jurisdiction-coverage', emptyCustomsFormChoices).fields.some((field) => field.path === 'countryGroup'), false);
});
