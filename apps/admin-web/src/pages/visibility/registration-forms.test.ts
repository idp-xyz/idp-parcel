import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildGuidedPayload, guidedValuesOf, initialGuidedValues, type GuidedFormValues } from '../../components/guided-form/guided-forms';
import { scopeLabels } from '../../vocabulary/status';
import { emptyVisibilityFormChoices, visibilityRegistrationForm, visibilitySnapshotOf, type VisibilityFormKind } from './registration-forms';

// 本文件钉的是「表单装出的就是命令行吃的那一份」：演示租户的追踪与索赔种子（scripts/demo-seeds/data/visibility，哪份是哪一册
// 照灌种脚本 300-visibility.sh 认）与租户验收走查登过的几份（形状照抄，编码一律用 SYN-FRESH- 开头的合成值），逐份摊回表单值、再由表单装出报文，
// 与原件逐键相等；没有种子的口手搭一份。种子带 tenantId 是受控批量口的写法，在线口不收，比对前拿掉。

const seedRoot = '../../scripts/demo-seeds';

/** 灌种脚本里的命令行子命令 → 表单口；索赔材料收讫在页面上逐件登，没有逐格表单，这里答 null。 */
const kindOfCommand: Record<string, VisibilityFormKind | null> = {
  'milestone-mapping': 'MILESTONE_MAPPING',
  'triage-rules': 'TRIAGE_RULE',
  'notification-policy': 'NOTIFICATION_POLICY',
  'claim-eligibility': 'CLAIM_ELIGIBILITY',
  'claim-authorization': 'CLAIM_AUTHORIZATION',
  'disclosure-policy': 'DISCLOSURE_POLICY',
  'exception-disclosure-rules': 'EXCEPTION_DISCLOSURE_RULE',
  'conflict-signal-rule': 'CONFLICT_SIGNAL_RULE',
  'claim-material-receipt': null,
  'claim-material-receipt-revocation': null,
  'departure-gate-signal-rule': 'DEPARTURE_GATE_SIGNAL_RULE',
};

function roundTrip(kind: VisibilityFormKind, snapshot: Record<string, unknown>, label: string): void {
  const form = visibilityRegistrationForm(kind, emptyVisibilityFormChoices);
  const values = initialGuidedValues(form.fields, guidedValuesOf(form.fields, snapshot));
  const built = buildGuidedPayload(form, values);
  ok(built.ok, `${label}：表单没装出来 ${JSON.stringify(built.ok ? null : built)}`);
  if (built.ok) deepEqual(visibilitySnapshotOf(kind, built.payload), snapshot, label);
}

const allKinds: VisibilityFormKind[] = [
  'MILESTONE_MAPPING',
  'TRIAGE_RULE',
  'NOTIFICATION_POLICY',
  'CLAIM_ELIGIBILITY',
  'CLAIM_AUTHORIZATION',
  'DISCLOSURE_POLICY',
  'EXCEPTION_DISCLOSURE_RULE',
  'CONFLICT_SIGNAL_RULE',
  'DEPARTURE_GATE_SIGNAL_RULE',
  'ETA_ENTRY',
];

const covered = new Set<VisibilityFormKind>();

test('演示种子逐份经表单装回原样', () => {
  const script = readFileSync(`${seedRoot}/steps/300-visibility.sh`, 'utf8');
  const lines = [...script.matchAll(/parcel-ve-register" ([a-z-]+) -input "\$SEEDS\/(visibility\/[^"]+\.json)"/g)];
  ok(lines.length > 0, '灌种脚本里没认出任何一行');
  for (const [, command, file] of lines) {
    const kind = kindOfCommand[command];
    equal(kind === undefined, false, `${command}：认不出是哪一口，新子命令要在这里归口`);
    if (!kind) continue;
    const { tenantId: _tenant, ...online } = JSON.parse(readFileSync(`${seedRoot}/data/${file}`, 'utf8')) as Record<string, unknown>;
    roundTrip(kind, online, file);
    covered.add(kind);
  }
});

test('租户验收走查登过的几份经表单装回原样', () => {
  const walked: [VisibilityFormKind, string, Record<string, unknown>][] = [
    [
      'CLAIM_ELIGIBILITY',
      'e1',
      {
        version: 'SYN-FRESH-VE-CLAIMS-V1',
        approvedBy: 'SYN-FRESH-OPS-CLAIMS-LEAD',
        contract: 'SYN-FRESH-CONTRACT-CUST-01-SH',
        customer: 'SYN-FRESH-ACCT-CUST-01-SH',
        coveredKinds: ['LOSS', 'DAMAGE'],
      },
    ],
    [
      'MILESTONE_MAPPING',
      'm1',
      {
        version: 'SYN-FRESH-VE-MAP-V1',
        approvedBy: 'SYN-FRESH-OPS-TRACKING-LEAD',
        effectiveFrom: '2026-01-05T00:00:00Z',
        entries: [
          { source: 'NODE_OPERATIONS', factKind: 'node-intake', milestone: 'PICKED_UP' },
          { source: 'TRANSPORT_FULFILLMENT', factKind: 'handover-handed-over', milestone: 'IN_TRANSIT' },
          { source: 'TRANSPORT_FULFILLMENT', factKind: 'movement-departure', milestone: 'DEPARTED' },
          { source: 'CUSTOMS_COMPLIANCE', factKind: 'external-result-release-full', milestone: 'CUSTOMS_CLEARED' },
          { source: 'TRANSPORT_FULFILLMENT', factKind: 'effective-delivery', milestone: 'DELIVERED' },
        ],
      },
    ],
    [
      'DISCLOSURE_POLICY',
      's1',
      {
        version: 'SYN-FRESH-VE-DISCLOSE-V1',
        approvedBy: 'SYN-FRESH-OPS-TRACKING-LEAD',
        effectiveFrom: '2026-01-05T00:00:00Z',
        entries: [
          {
            customer: 'SYN-FRESH-ACCT-CUST-01-SH',
            milestones: { state: 'SHOWN', content: 'SYN-FRESH-VE-CONTENT-PUBLIC-MILESTONES-V1' },
            eta: { state: 'SHOWN', content: 'SYN-FRESH-VE-CONTENT-ETA-BAND-V1' },
            final: { state: 'PENDING_CONFIRMATION' },
            note: { state: 'NOT_DISCLOSED' },
          },
        ],
      },
    ],
    [
      'TRIAGE_RULE',
      't1',
      {
        version: 'SYN-FRESH-VE-TRIAGE-V1',
        approvedBy: 'SYN-FRESH-OPS-TRACKING-LEAD',
        effectiveFrom: '2026-12-10T00:00:00Z',
        entries: [
          { kind: 'DELIVERY_FAILED', confidence: 'CARRIER_CONFIRMED', outcome: 'AUTO_ESTABLISH', team: 'SYN-FRESH-TEAM-EXC' },
          { kind: 'CUSTOMS_HOLD', confidence: 'CARRIER_CONFIRMED', outcome: 'AUTO_ESTABLISH', team: 'SYN-FRESH-TEAM-EXC' },
          { kind: 'SOURCE_FACT_CONFLICT', confidence: 'SOURCE_CONFIRMED', outcome: 'MANUAL_REVIEW' },
        ],
      },
    ],
  ];
  for (const [kind, label, snapshot] of walked) roundTrip(kind, snapshot, label);
});

test('没有种子的写法手搭一份：录入预计到达、不用再确认的异常告知、带截止的一版', () => {
  roundTrip(
    'ETA_ENTRY',
    {
      parcel: 'SYN-PARCEL-01',
      milestone: 'DELIVERED',
      source: 'CARRIER_PROVIDED',
      rangeFrom: '2026-12-11T01:00:00Z',
      rangeTo: '2026-12-11T09:00:00+08:00',
      confidence: 'CARRIER_CONFIRMED',
      original: 'SYN-MAIL-ETA-01',
    },
    '录入预计到达',
  );
  covered.add('ETA_ENTRY');
  roundTrip(
    'EXCEPTION_DISCLOSURE_RULE',
    {
      version: 'SYN-VE-EXC-DISCLOSE-V2',
      approvedBy: 'SYN-OPS-TRACKING-LEAD',
      effectiveFrom: '2026-02-01T00:00:00Z',
      effectiveTo: '2026-06-01T00:00:00Z',
      entries: [
        { customer: 'SYN-ACCOUNT-01', signalKind: 'DELIVERY_FAILED', confidence: 'CARRIER_CONFIRMED', disclosable: true, autoRelease: true, content: 'SYN-VE-CONTENT-DELIVERY-FAILED-V1' },
      ],
    },
    '不用再确认的异常告知',
  );
});

test('十个口都有一份经表单装回原样', () => {
  deepEqual([...covered].sort(), [...allKinds].sort());
});

function build(kind: VisibilityFormKind, values: GuidedFormValues) {
  const form = visibilityRegistrationForm(kind, emptyVisibilityFormChoices);
  return buildGuidedPayload(form, { ...initialGuidedValues(form.fields), ...values });
}

test('异常分流：信号与可信度是词典两册的下拉，处理方式四选一，负责团队只在自动立案时有', () => {
  const entries = visibilityRegistrationForm('TRIAGE_RULE', emptyVisibilityFormChoices).fields.find((field) => field.path === 'entries');
  const sub = (path: string) => entries?.rowFields?.find((field) => field.path === path);
  deepEqual(sub('kind')?.options?.map((option) => option.value), Object.keys(scopeLabels('exception-signal')));
  deepEqual(sub('confidence')?.options?.map((option) => option.value), Object.keys(scopeLabels('signal-confidence')));
  deepEqual(sub('kind')?.options?.map((option) => option.label), Object.values(scopeLabels('exception-signal')));
  deepEqual(sub('outcome')?.options?.map((option) => option.value), ['AUTO_ESTABLISH', 'ATTACH_TO_EXISTING', 'MANUAL_REVIEW', 'NO_CASE']);
  equal(sub('outcome')?.options?.[0]?.label, '自动立案');
  equal(sub('kind')?.kind, 'select');
  equal(sub('confidence')?.kind, 'select');

  const built = build('TRIAGE_RULE', {
    version: 'V',
    approvedBy: 'A',
    effectiveFrom: '2026-01-05T00:00:00Z',
    entries: [
      { kind: 'ETA_GAP', confidence: 'HEURISTIC', outcome: 'MANUAL_REVIEW', team: '填了也不写' },
      { kind: 'ETA_GAP', confidence: 'CARRIER_CONFIRMED', outcome: 'AUTO_ESTABLISH', team: 'SYN-TEAM' },
    ],
  });
  ok(built.ok);
  if (built.ok) {
    deepEqual(built.payload.entries, [
      { kind: 'ETA_GAP', confidence: 'HEURISTIC', outcome: 'MANUAL_REVIEW' },
      { kind: 'ETA_GAP', confidence: 'CARRIER_CONFIRMED', outcome: 'AUTO_ESTABLISH', team: 'SYN-TEAM' },
    ]);
  }
});

test('异常告知：不告诉客户时不写文案，发出方式照命令行写 false；是非两格不预选', () => {
  const built = build('EXCEPTION_DISCLOSURE_RULE', {
    version: 'V',
    approvedBy: 'A',
    effectiveFrom: '2026-01-05T00:00:00Z',
    entries: [{ customer: 'C', signalKind: 'ETA_GAP', confidence: 'MONITOR_DERIVED', disclosable: 'false', autoRelease: 'true', content: '收起的格不写' }],
  });
  ok(built.ok);
  if (built.ok) {
    deepEqual(visibilitySnapshotOf('EXCEPTION_DISCLOSURE_RULE', built.payload), {
      version: 'V',
      approvedBy: 'A',
      effectiveFrom: '2026-01-05T00:00:00Z',
      entries: [{ customer: 'C', signalKind: 'ETA_GAP', confidence: 'MONITOR_DERIVED', disclosable: false, autoRelease: false }],
    });
  }
  const unanswered = build('EXCEPTION_DISCLOSURE_RULE', {
    version: 'V',
    approvedBy: 'A',
    effectiveFrom: '2026-01-05T00:00:00Z',
    entries: [{ customer: 'C', signalKind: 'ETA_GAP', confidence: 'MONITOR_DERIVED' }],
  });
  equal(unanswered.ok, false, '要不要告诉客户没选就不让提交，不替租户选「否」');
});

test('对客户显示：只有选了显示的那一项才有文案格', () => {
  const built = build('DISCLOSURE_POLICY', {
    version: 'V',
    approvedBy: 'A',
    effectiveFrom: '2026-01-05T00:00:00Z',
    entries: [
      {
        customer: 'C',
        'milestones.state': 'NOT_DISCLOSED',
        'milestones.content': '收起的格不写',
        'eta.state': 'SHOWN',
        'eta.content': 'ETA-BAND',
        'final.state': 'PENDING_CONFIRMATION',
        'note.state': 'NOT_DISCLOSED',
      },
    ],
  });
  ok(built.ok);
  if (built.ok) {
    deepEqual(built.payload.entries, [
      {
        customer: 'C',
        milestones: { state: 'NOT_DISCLOSED' },
        eta: { state: 'SHOWN', content: 'ETA-BAND' },
        final: { state: 'PENDING_CONFIRMATION' },
        note: { state: 'NOT_DISCLOSED' },
      },
    ]);
  }
});

test('放行拦截：形同动态矛盾，信号与可信度是词典两册的下拉，四格都必填', () => {
  const form = visibilityRegistrationForm('DEPARTURE_GATE_SIGNAL_RULE', emptyVisibilityFormChoices);
  deepEqual(
    form.fields.map((field) => field.path),
    ['signalKind', 'version', 'confidence', 'approvedBy'],
  );
  ok(form.fields.every((field) => field.required));
  ok(form.fields.find((field) => field.path === 'signalKind')?.options?.some((option) => option.value === 'DEPARTURE_GATE_BLOCKED'));
  equal(build('DEPARTURE_GATE_SIGNAL_RULE', { signalKind: 'DEPARTURE_GATE_BLOCKED', version: 'V', confidence: 'SOURCE_CONFIRMED' }).ok, false);
});

test('代提索赔授权：一个代提人都不填，报文写空数组', () => {
  const built = build('CLAIM_AUTHORIZATION', { version: 'V', approvedBy: 'A', customer: 'C' });
  ok(built.ok);
  if (built.ok) deepEqual(built.payload.applicants, []);
});

test('可索赔范围的合同从生效合同里选，客户与合同指名的对不上时拦下', () => {
  const contracts = [
    { value: 'C-QH-SH', label: 'C-QH-SH（ACCT-QH-SH）', customer: 'ACCT-QH-SH' },
    { value: 'C-OLD', label: 'C-OLD' },
  ];
  const form = visibilityRegistrationForm('CLAIM_ELIGIBILITY', { ...emptyVisibilityFormChoices, contracts });
  const contract = form.fields.find((field) => field.path === 'contract');
  equal(contract?.kind, 'select');
  deepEqual(contract?.options?.map((option) => option.value), ['C-QH-SH', 'C-OLD']);
  equal(form.validate?.({}, { contract: 'C-QH-SH', customer: 'ACCT-QH-SZ' }), '这份合同指名的客户是 ACCT-QH-SH，客户请填这一个');
  equal(form.validate?.({}, { contract: 'C-QH-SH', customer: 'ACCT-QH-SH' }), null);
  // 合同正文没登客户的旧合同不替人判。
  equal(form.validate?.({}, { contract: 'C-OLD', customer: 'ACCT-ANY' }), null);
  // 合同读不回时退回手填。
  equal(visibilityRegistrationForm('CLAIM_ELIGIBILITY', emptyVisibilityFormChoices).fields.find((field) => field.path === 'contract')?.kind, 'text');
});
