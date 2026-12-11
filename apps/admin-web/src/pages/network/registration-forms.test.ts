import { deepEqual, equal, ok } from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildGuidedPayload, initialGuidedValues } from '../../components/guided-form/guided-forms';
import { currentRefdataNames, setCurrentRefdataNames, type RefdataNames } from '../refdata-names';
import type { NetworkCatalogFamily, NetworkVersionRecord } from './api';
import {
  codeChoicesOf,
  emptyNetworkFormChoices,
  networkFormValuesOf,
  networkRegistrationForm,
  networkSnapshotOf,
  nextVersionValues,
  planChoicesOf,
} from './registration-forms';

// 本文件钉的是「表单装出的就是命令行吃的那一份」：演示租户的网络目录种子（scripts/demo-seeds/data/network）与租户验收走查
// 登过的几份（形状照抄，编码一律用 SYN-FRESH- 开头的合成值），逐份摊回表单值、再由表单装出报文，与原件逐键相等。种子带 tenant_id 是受控批量口的写法，
// 在线口不收，比对前拿掉。

const seedRoot = '../../scripts/demo-seeds/data/network';

const names: RefdataNames = {
  countries: new Map([['CN', '中国']]),
  currencies: new Map([['CNY', '人民币']]),
  currencyScales: new Map([
    ['CNY', 2],
    ['JPY', 0],
  ]),
};

function withNames(run: () => void): void {
  const before = currentRefdataNames();
  setCurrentRefdataNames(names);
  try {
    run();
  } finally {
    setCurrentRefdataNames(before);
  }
}

function roundTrip(family: NetworkCatalogFamily, snapshot: Record<string, unknown>, label: string): void {
  const form = networkRegistrationForm(family, emptyNetworkFormChoices);
  const values = initialGuidedValues(form.fields, networkFormValuesOf(family, snapshot, names));
  const built = buildGuidedPayload(form, values);
  ok(built.ok, `${label}：表单没装出来 ${JSON.stringify(built.ok ? null : built)}`);
  if (built.ok) deepEqual(networkSnapshotOf(family, built.payload, names), snapshot, label);
}

/** 种子文件名里的族词 → 族；不是这几本册的种子（自动改道事实、段计价区域）答 null。 */
function familyOfSeed(file: string): NetworkCatalogFamily | null | undefined {
  if (/-auto-reroute-facts-|-leg-pricing-zones-/.test(file)) return null;
  // 日历的文件名里还带着它适用的对象（calendar-conn-…），先认。
  if (/-calendar-/.test(file)) return 'service-calendar';
  if (/-node-/.test(file)) return 'node';
  if (/-conn-/.test(file)) return 'connection';
  if (/-line-/.test(file)) return 'line';
  if (/-area-/.test(file)) return 'service-area';
  if (/-adjustment-/.test(file)) return 'availability-adjustment';
  if (/-route-strategy-/.test(file)) return 'route-strategy';
  return undefined;
}

test('演示种子逐份经表单装回原样：采用行与直接登记行都成', () => {
  const files = readdirSync(seedRoot, { withFileTypes: true })
    .filter((entry) => !entry.isDirectory() && entry.name.endsWith('.json'))
    .map((entry) => entry.name);
  const covered = new Set<NetworkCatalogFamily>();
  let checked = 0;
  withNames(() => {
    for (const file of files) {
      const family = familyOfSeed(file);
      equal(family === undefined, false, `${file}：认不出是哪一族，新种子要在这里归族`);
      if (!family) continue;
      const { tenant_id: _tenant, ...online } = JSON.parse(readFileSync(`${seedRoot}/${file}`, 'utf8')) as Record<string, unknown>;
      roundTrip(family, online, file);
      covered.add(family);
      checked += 1;
    }
  });
  ok(checked >= 22, `只核了 ${checked} 份`);
  deepEqual([...covered].sort(), ['availability-adjustment', 'connection', 'line', 'node', 'route-strategy', 'service-area', 'service-calendar']);
});

const walked: [NetworkCatalogFamily, Record<string, unknown>][] = [
  ['node', { code: 'SYN-FRESH-NODE-SHA-HUB', display_name: '上海枢纽', version: 1, effective_from: '2026-01-01T00:00:00Z', business_timezone: 'Asia/Shanghai', basis: 'SYN-FRESH-NET-OPS/NETWORK-01' }],
  ['connection', { code: 'SYN-FRESH-CONN-SHA-SIN', version: 1, effective_from: '2026-01-01T00:00:00Z', from_node: 'SYN-FRESH-NODE-SHA-HUB', to_node: 'SYN-FRESH-NODE-SIN-HUB', business_timezone: 'Asia/Shanghai', basis: 'SYN-FRESH-NET-OPS/NETWORK-01' }],
  [
    'line',
    {
      code: 'SYN-FRESH-LINE-CN-SG-01',
      version: 2,
      effective_from: '2026-12-10T00:00:00Z',
      segments: ['SYN-FRESH-CONN-SHA-SIN', 'SYN-FRESH-CONN-SIN-LM'],
      business_timezone: 'Asia/Shanghai',
      applicable_scopes: ['NETWORK_SERVICE'],
      cost_bases: [
        { segment_index: 0, kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-FRESH-PLAN-LH-TRUNK-BUY-01/v1' },
        { segment_index: 1, kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-FRESH-PLAN-SG-DELIVERY-BUY-01/v1' },
      ],
      basis: 'SYN-FRESH-NET-OPS/LINE-COST-02',
    },
  ],
  ['service-area', { code: 'SYN-FRESH-AREA-CN-EAST', version: 1, effective_from: '2026-01-01T00:00:00Z', coverage: { country: 'CN', origin_nodes: ['SYN-FRESH-NODE-SHA-HUB'] }, basis: 'SYN-FRESH-NET-OPS/NETWORK-01' }],
  ['service-area', { code: 'SYN-FRESH-AREA-SG', version: 1, effective_from: '2026-01-01T00:00:00Z', coverage: { country: 'SG', destination_nodes: ['SYN-FRESH-NODE-SIN-LM'] }, basis: 'SYN-FRESH-NET-OPS/NETWORK-01' }],
  ['service-calendar', { target_kind: 'NODE', target_code: 'SYN-FRESH-NODE-SHA-HUB', version: 1, cutoff_local_minute: 1080, processing_minutes: 240, effective_from: '2026-01-01T00:00:00Z', basis: 'SYN-FRESH-NET-OPS/NETWORK-01' }],
  [
    'service-calendar',
    { target_kind: 'NODE', target_code: 'SYN-FRESH-NODE-SIN-LM', version: 2, processing_minutes: 240, delivery_minutes: 540, delivery_departure_local_minute: 540, effective_from: '2026-12-10T13:26:24Z', basis: 'SYN-FRESH-NET-OPS/CAL-SIN-LM-02' },
  ],
  ['service-calendar', { target_kind: 'CONNECTION', target_code: 'SYN-FRESH-CONN-SHA-SIN', version: 1, buffer_minutes: 720, effective_from: '2026-01-01T00:00:00Z', basis: 'SYN-FRESH-NET-OPS/NETWORK-01' }],
  ['route-strategy', { code: 'SYN-FRESH-RS-CN-SG-01', version: 1, applicable_scopes: ['NETWORK_SERVICE'], ranking_form: 'COST_SINGLE_DIMENSION', comparison_currency: 'CNY', effective_from: '2026-01-01T00:00:00Z', basis: 'SYN-FRESH-NET-OPS/NETWORK-01' }],
];

test('租户验收走查登过的几份同样经表单装回原样', () => {
  withNames(() => walked.forEach(([family, snapshot], index) => roundTrip(family, snapshot, `走查第 ${index + 1} 份（${family}）`)));
});

test('种子与走查都没有的写法另造几份：唯一网点的线路、零分钟、邮编段、没解除的停运、自动改道门槛', () => {
  withNames(() => {
    roundTrip('line', { code: 'SYN-LINE-LM-ONLY', version: 1, effective_from: '2026-02-01T00:00:00Z', sole_node: 'SYN-NODE-SIN-LM', business_timezone: 'Asia/Singapore', applicable_scopes: ['NETWORK_SERVICE'], cost_bases: [{ segment_index: 0, kind: 'INTERNAL_POLICY', reference: 'SYN-PLAN-INT-01/v1' }] }, '唯一网点');
    roundTrip('service-calendar', { target_kind: 'LINE', target_code: 'SYN-LINE-CN-SG-01', version: 3, cutoff_local_minute: 0, buffer_minutes: 0, effective_from: '2026-03-01T00:00:00+08:00', effective_to: '2026-09-01T00:00:00+08:00' }, '零点截单、零分钟缓冲');
    roundTrip('service-area', { code: 'SYN-AREA-SH', version: 2, effective_from: '2026-04-01T00:00:00Z', coverage: { country: 'CN', postal_prefixes: ['200', '201'], origin_nodes: ['SYN-NODE-SHA-HUB'], destination_nodes: ['SYN-NODE-SHA-HUB', 'SYN-NODE-SHA-LM'] } }, '邮编段与两份名单');
    roundTrip('availability-adjustment', { code: 'SYN-ADJ-CLOSE-01', version: 1, target_kind: 'NODE', target_code: 'SYN-NODE-SHA-HUB', kind: 'CLOSURE', source: 'SYN-OPS-DESK', effective_at: '2026-08-01T00:00:00Z' }, '没解除的关闭');
    roundTrip('route-strategy', { code: 'SYN-RS-AUTO', version: 3, applicable_scopes: ['NETWORK_SERVICE'], freeze_form: 'REMAINING_SEGMENT_COUNT', freeze_remaining_segments: 0, auto_reroute_form: 'COST_IMPROVEMENT', auto_reroute_improvement_threshold_minor: 5000, comparison_currency: 'CNY', effective_from: '2026-06-01T00:00:00Z' }, '自动改道门槛');
  });
});

test('改道门槛照元填，提交前按门槛币种换成最小单位；币种认不出或小数多了交不出去', () => {
  const form = networkRegistrationForm('route-strategy', emptyNetworkFormChoices);
  const values = {
    ...initialGuidedValues(form.fields),
    code: 'SYN-RS-1',
    version: '1',
    effective_from: '2026-01-01T00:00:00Z',
    applicable_scopes: [{ scope: 'NETWORK_SERVICE' }],
    auto_reroute_form: 'COST_IMPROVEMENT',
    auto_reroute_improvement_threshold: '1500',
    auto_reroute_threshold_currency: 'JPY',
  };
  withNames(() => {
    const built = buildGuidedPayload(form, values);
    ok(built.ok);
    if (built.ok) {
      const snapshot = networkSnapshotOf('route-strategy', built.payload, names) as Record<string, unknown>;
      equal(snapshot.auto_reroute_improvement_threshold_minor, 1500);
      equal('auto_reroute_threshold_currency' in snapshot, false);
      equal('auto_reroute_improvement_threshold' in snapshot, false);
    }
    const fraction = buildGuidedPayload(form, { ...values, auto_reroute_improvement_threshold: '15.5' });
    equal(fraction.ok ? null : fraction.formError, '改善门槛照元写，这个币种没有小数');
    const unknown = buildGuidedPayload(form, { ...values, auto_reroute_threshold_currency: 'XXX' });
    equal(unknown.ok, false);
    const half = buildGuidedPayload(form, { ...values, auto_reroute_improvement_threshold: '' });
    equal(half.ok ? null : half.formError, '自动改道方式与改善门槛要一起填，或都不填');
    const freeze = buildGuidedPayload(form, { ...values, freeze_form: 'REMAINING_SEGMENT_COUNT' });
    equal(freeze.ok ? null : freeze.formError, '冻结方式与剩余段数要一起填，或都不填');
  });
  // JSON 原文框里写的就是最小单位，原样交。
  const pasted = { code: 'SYN-RS-1', auto_reroute_form: 'COST_IMPROVEMENT', auto_reroute_improvement_threshold_minor: 7 };
  equal(networkSnapshotOf('route-strategy', pasted, names), pasted);
});

test('选了采用参考配置，内容格与依据收起、不进报文；直接填写时业务时区必填', () => {
  const form = networkRegistrationForm('node', emptyNetworkFormChoices);
  const base = { ...initialGuidedValues(form.fields), code: 'SYN-NODE-X', version: '1', effective_from: '2026-01-01T00:00:00Z' };
  const adopted = buildGuidedPayload(form, { ...base, writing: 'adopt', adopt: 'network-routing/network-catalog/SYN-CN-SG@1', business_timezone: 'Asia/Shanghai', basis: 'SYN-CHANGE-1' });
  deepEqual(adopted, { ok: true, payload: { code: 'SYN-NODE-X', version: 1, effective_from: '2026-01-01T00:00:00Z', adopt: 'network-routing/network-catalog/SYN-CN-SG@1' } });
  const direct = buildGuidedPayload(form, base);
  equal(direct.ok ? null : direct.errors.business_timezone, '请填写业务时区');
});

test('照这一版改出新版：内容照抄，版本号取读回里同一对象最大那版加一，生效起止与依据留空', () => {
  const lines: NetworkVersionRecord[] = [
    { code: 'SYN-LINE-1', version: 1, segments: ['SYN-CONN-A', 'SYN-CONN-B'], businessTimezone: 'Asia/Shanghai', applicableScopes: ['NETWORK_SERVICE'], effectiveFrom: '2026-01-01T00:00:00Z', effectiveTo: '2026-06-01T00:00:00Z', costBases: [{ segmentIndex: 1, kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-PLAN-1/v1' }], legPricingZones: [] },
    { code: 'SYN-LINE-1', version: 3, segments: ['SYN-CONN-A'], businessTimezone: 'Asia/Shanghai', applicableScopes: ['NETWORK_SERVICE'], effectiveFrom: '2026-06-01T00:00:00Z', costBases: [], legPricingZones: [] },
    { code: 'SYN-LINE-2', version: 9, effectiveFrom: '2026-01-01T00:00:00Z' },
  ];
  const values = nextVersionValues('line', lines[0], lines);
  equal(values.version, '4');
  equal(values.effective_from, undefined);
  equal(values.effective_to, undefined);
  equal(values.writing, undefined);
  deepEqual(values.segments, [{ connection: 'SYN-CONN-A' }, { connection: 'SYN-CONN-B' }]);
  deepEqual(values.cost_bases, [{ segment_index: '1', kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-PLAN-1/v1' }]);
  const form = networkRegistrationForm('line', emptyNetworkFormChoices);
  const built = buildGuidedPayload(form, { ...initialGuidedValues(form.fields, values), effective_from: '2026-12-01T00:00:00Z' });
  deepEqual(built, {
    ok: true,
    payload: {
      code: 'SYN-LINE-1',
      version: 4,
      effective_from: '2026-12-01T00:00:00Z',
      segments: ['SYN-CONN-A', 'SYN-CONN-B'],
      business_timezone: 'Asia/Shanghai',
      applicable_scopes: ['NETWORK_SERVICE'],
      cost_bases: [{ segment_index: 1, kind: 'SUPPLIER_BUY_PLAN', reference: 'SYN-PLAN-1/v1' }],
    },
  });

  const calendar = nextVersionValues('service-calendar', { targetKind: 'NODE', targetCode: 'SYN-NODE-1', version: 2, cutoffLocalMinute: 1080, deliveryMinutes: 0 }, []);
  deepEqual(calendar, { target_kind: 'NODE', target_code: 'SYN-NODE-1', version: '3', cutoff_local_minute: '18:00', delivery_minutes: '0' });

  const adjustment = nextVersionValues('availability-adjustment', { code: 'SYN-ADJ-1', version: 1, targetKind: 'CONNECTION', targetCode: 'SYN-CONN-A', kind: 'SUSPENSION', source: 'SYN-DESK', effectiveAt: '2026-07-15T00:00:00Z' }, []);
  equal(adjustment.effective_at, '2026-07-15T00:00:00Z');
  equal(adjustment.version, '2');

  const area = nextVersionValues('service-area', { code: 'SYN-AREA-1', version: 1, coverage: { country: 'CN', originNodes: ['SYN-NODE-1'] } }, []);
  deepEqual(area, { code: 'SYN-AREA-1', version: '2', 'coverage.country': 'CN', 'coverage.origin_nodes': [{ node: 'SYN-NODE-1' }] });
});

test('挑选候选：同一编码只留最新那版的叫法；价卡方案按方向分、同一方案版本只留一项', () => {
  const nodes = codeChoicesOf(
    [
      { code: 'SYN-NODE-1', version: 1, displayName: '旧名' },
      { code: 'SYN-NODE-1', version: 2, displayName: '新名' },
      { code: 'SYN-NODE-2', version: 1 },
      { version: 1 },
    ],
    (record) => record.displayName ?? record.code ?? '',
  );
  deepEqual(nodes, [
    { value: 'SYN-NODE-1', label: '新名' },
    { value: 'SYN-NODE-2', label: 'SYN-NODE-2' },
  ]);
  const cards = [
    { planId: 'SYN-PLAN-BUY', planVersion: 'v1', direction: 'BUY' },
    { planId: 'SYN-PLAN-BUY', planVersion: 'v1', direction: 'BUY' },
    { planId: 'SYN-PLAN-INT', planVersion: 'v2', direction: 'INTERNAL' },
    { planId: 'SYN-PLAN-SELL', planVersion: 'v1', direction: 'SELL' },
  ];
  deepEqual(planChoicesOf(cards, 'BUY'), [{ value: 'SYN-PLAN-BUY/v1', label: '采购价卡方案' }]);
  deepEqual(planChoicesOf(cards, 'INTERNAL'), [{ value: 'SYN-PLAN-INT/v2', label: '内部价卡方案' }]);
});
