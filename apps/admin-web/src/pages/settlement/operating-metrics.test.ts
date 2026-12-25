import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import {
  allocationText,
  classifyOperatingMetrics,
  componentFacts,
  conversionText,
  dispositionClauses,
  dispositionReasonText,
  dispositionText,
  operatingLineGroups,
  operatingMetricsSummary,
  operatingSearchConditions,
  operatingSearchNote,
  rederiveBannerText,
} from './operating-metrics';
import { parcelSearchLimit } from '../shipment-request/parcel-numbers';
import { formatInstant } from '../catalogue-view';
import { segmentHash } from '../operations/segment-records';
import { settlementStallsHash } from './parameters-address';
import { setCurrentFeeItemNames } from './fee-item-names';
import type { OperatingResultListResponseBody } from './api';

const page = { size: 0, next: null, total: 0 };

function body(partial: Partial<OperatingResultListResponseBody> & Pick<OperatingResultListResponseBody, 'outcome'>): OperatingResultListResponseBody {
  return { results: [], dispositions: [], page, ...partial };
}

test('没采用口径不是空的结果列表', () => {
  const classified = classifyOperatingMetrics(body({ outcome: 'OPERATING_BASIS_UNCONFIGURED' }));
  equal(classified.kind, 'unconfigured');
});

test('预期成本还没形成：点名停着的发生项与它计的段，有段的打得开那一段，没有段的只写发生项，指去待处理', () => {
  const record = {
    reason: 'SUPPLIER_COST_UNFORMED',
    segments: [
      { segment: 'SYN-SEG-0005-LH', reason: 'SUPPLIER_COST_UNFORMED', occurrence: 'SYN-TCO-01' },
      { segment: '', reason: 'SUPPLIER_COST_UNFORMED', occurrence: 'SYN-TCO-02' },
    ],
  };
  equal(dispositionText(record), 'SYN-SEG-0005-LH（发生项 SYN-TCO-01）、发生项 SYN-TCO-02 的预期成本还没形成（采购计费停着或还在算），停在哪一步看待处理');
  const [clause] = dispositionClauses(record);
  deepEqual(clause.refs, [
    { label: 'SYN-SEG-0005-LH（发生项 SYN-TCO-01）', href: segmentHash('SYN-SEG-0005-LH') },
    { label: '发生项 SYN-TCO-02' },
  ]);
  equal(clause.link?.href, settlementStallsHash);
  equal(dispositionClauses({ reason: 'SUPPLIER_COST_UNFORMED' })[0].link?.href, settlementStallsHash, '这一格加上之前写下的答案没有点名，也指去待处理');
  equal(dispositionClauses({ reason: 'SEGMENT_OPEN', segments: [{ segment: 'SYN-SEG-01', reason: 'SEGMENT_OPEN' }] })[0].link, undefined);
});

test('条数那一句按票数：有毛利的写出共几条快照，只有答不出的另数', () => {
  const result = (scope: string, basis: string) => ({
    scope,
    period: 'DIRECT',
    basis,
    currency: 'CNY',
    margin: '10.00',
    version: 'direct-1',
    asOf: '2026-12-10T00:00:00Z',
    recordedAt: '2026-12-10T00:00:00Z',
    components: [],
  });
  const classified = classifyOperatingMetrics(
    body({
      outcome: 'OPERATING_RESULTS_LISTED',
      results: [result('SYN-PARCEL-00', 'CONFIRMED'), result('SYN-PARCEL-00', 'ESTIMATED')],
      dispositions: ['SYN-PARCEL-01', 'SYN-PARCEL-02', 'SYN-PARCEL-03'].map((scope) => ({
        scope,
        basis: 'ESTIMATED',
        disposition: 'INCOMPLETE_COST',
        recordedAt: '2026-12-10T00:00:00Z',
      })),
    }),
  );
  if (classified.kind !== 'listed') throw new Error('应当列出');
  equal(operatingMetricsSummary(classified.rows), '本页 1 票有毛利（2 条，每个口径一条） · 另有 3 票算不出毛利（不分页，每页都列全部）');
  equal(operatingMetricsSummary([]), '本页 0 票有毛利（0 条，每个口径一条）');
});

test('已经采用但还没有结果与未配置分开', () => {
  const classified = classifyOperatingMetrics(body({ outcome: 'OPERATING_RESULTS_LISTED' }));
  equal(classified.kind, 'listed');
  if (classified.kind === 'listed') equal(classified.rows.length, 0);
});

test('一票一行：同一票的已确认与预估并成一行，已确认在前，答不出的那一口并进有毛利的那一行；只有答不出的排在后面', () => {
  const classified = classifyOperatingMetrics(
    body({
      outcome: 'OPERATING_RESULTS_LISTED',
      results: [
        {
          scope: 'SYN-PARCEL-LABEL',
          period: 'DIRECT',
          basis: 'ESTIMATED',
          currency: 'CNY',
          margin: '60.00',
          version: 'direct-1',
          asOf: '2026-11-20T08:00:00Z',
          recordedAt: '2026-11-20T08:00:00Z',
          components: [
            { source: 'chg', role: 'CUSTOMER_ESTIMATE', effect: 'INCREASES', amount: '100.00' },
            { source: 'cost', role: 'SUPPLIER_EXPECTED_COST', effect: 'DECREASES', amount: '40.00' },
          ],
        },
      ],
      dispositions: [
        { scope: 'SYN-PARCEL-LABEL', basis: 'CONFIRMED', disposition: 'INCOMPLETE_COST', reason: 'SUPPLIER_COST_UNAUDITED', recordedAt: '2026-11-20T08:00:00Z' },
        { scope: 'SYN-PARCEL-NET', basis: 'CONFIRMED', disposition: 'INCOMPLETE_COST', reason: 'NOT_FINAL', recordedAt: '2026-11-20T08:00:00Z' },
        { scope: 'SYN-PARCEL-NET', basis: 'ESTIMATED', disposition: 'INCOMPLETE_COST', reason: 'NOT_FINAL', recordedAt: '2026-11-20T08:00:00Z' },
        { scope: 'SYN-PARCEL-ONE', basis: 'ESTIMATED', disposition: 'INDETERMINATE', recordedAt: '2026-11-20T08:00:00Z' },
      ],
    }),
  );
  if (classified.kind !== 'listed') {
    throw new Error('应列出');
  }
  deepEqual(
    classified.rows.map((row) => [row.scope, ...row.lines.map((line) => `${line.kind}:${line.record.basis}`)]),
    [
      ['SYN-PARCEL-LABEL', 'disposition:CONFIRMED', 'result:ESTIMATED'],
      ['SYN-PARCEL-NET', 'disposition:CONFIRMED', 'disposition:ESTIMATED'],
      ['SYN-PARCEL-ONE', 'disposition:ESTIMATED'],
    ],
  );
  // 两口答不出、原因一字不差时并成一条，不把同一句话说两遍；原因不同的各成一条。
  deepEqual(
    classified.rows.map((row) => operatingLineGroups(row).map((group) => (group.kind === 'result' ? group.basis : group.bases.join('+')))),
    [['CONFIRMED', 'ESTIMATED'], ['CONFIRMED+ESTIMATED'], ['ESTIMATED']],
  );
});

test('答不出毛利的原因译成要做的事；没有原因的旧答案照旧写不出毛利，认不出的词原样露出', () => {
  equal(dispositionReasonText('NOT_FINAL'), '网络服务的包裹还没终局（签收、退回之类的最终结果），后面可能还有段的成本，终局之后才算');
  equal(dispositionReasonText('SUPPLIER_COST_UNAUDITED'), '有一段还没审出应付，供应商账单审完才出');
  equal(dispositionReasonText(undefined), '不出毛利');
  equal(dispositionReasonText('SOMETHING_NEW'), 'SOMETHING_NEW');
});

test('缺的是段时按缺的那一样分组点名，各说怎么办，段号打得开那一段；没点名段的照原因词写', () => {
  const record = {
    reason: 'SEGMENT_UNCOMMISSIONED',
    segments: [
      { segment: 'SYN-SEG-LH', reason: 'SEGMENT_UNCOMMISSIONED' },
      { segment: 'SYN-SEG-SG', reason: 'SEGMENT_UNCOMMISSIONED' },
      { segment: 'SYN-SEG-LM', reason: 'SEGMENT_OPEN' },
    ],
  };
  equal(
    dispositionText(record),
    '运输段 SYN-SEG-LH、SYN-SEG-SG 还没指定委托，也没声明本公司自营：打开段，二选一；运输段 SYN-SEG-LM 上系统不会自己算这一票的运费，多半是人工终止离段的：有运费先补登，登完或没有运费就关段',
  );
  deepEqual(
    dispositionClauses(record).map((clause) => clause.refs.map((ref) => ref.href)),
    [[segmentHash('SYN-SEG-LH'), segmentHash('SYN-SEG-SG')], [segmentHash('SYN-SEG-LM')]],
  );
  equal(
    dispositionText({
      reason: 'SEGMENT_NOT_LEFT',
      segments: [
        { segment: 'SYN-SEG-LM', reason: 'SEGMENT_NOT_LEFT' },
        { segment: 'SYN-SEG-LH', reason: 'SEGMENT_COST_PENDING' },
      ],
    }),
    '运输段 SYN-SEG-LM 上这一票还没离段：登记了下一次交接或签收就离段；运输段 SYN-SEG-LH 上这一票的运费还在算：算完自己更新，不用处理',
  );
  equal(dispositionText({ reason: 'NOT_FINAL' }), dispositionReasonText('NOT_FINAL'));
  equal(dispositionText({ reason: 'SEGMENT_OPEN', segments: [{ segment: 'SYN-SEG-X', reason: 'SEGMENT_NEW' }] }), 'SEGMENT_NEW SYN-SEG-X');
});

test('换算过的一项写出原币、汇率与所用序列版本', () => {
  equal(
    conversionText(
      { originalCurrency: 'SGD', originalAmount: '460', series: 'SYN-FX-SGD-CNY', seriesVersion: 'v2', rate: '5.35', at: '2026-12-05T08:00:00Z' },
      { countries: new Map(), currencies: new Map(), currencyScales: new Map([['SGD', 2]]) },
    ),
    'SGD 4.60 × 5.35（SYN-FX-SGD-CNY v2）',
  );
  equal(conversionText(undefined), '');
});

test('分来的一项写出分法、这一件的权重、来源金额与规则版本', () => {
  const names = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2]]) };
  const base = { allocation: 'SHARED/SYN-COST', allocationVersion: 'alloc-1', sourceAmount: '30000', currency: 'CNY', rule: 'SYN-RULE/v1' };
  equal(allocationText({ ...base, form: 'BY_WEIGHT', weight: '2.5', totalWeight: '7.5', unit: 'KG' }, names), '按重 2.5 / 7.5 KG 分自 300.00 CNY（规则 SYN-RULE/v1）');
  equal(allocationText({ ...base, form: 'BY_PIECE', weight: '1', totalWeight: '3' }, names), '按件 1 / 3 分自 300.00 CNY（规则 SYN-RULE/v1）');
  equal(allocationText({ ...base, form: 'BY_REVENUE', weight: '9100', totalWeight: '30300', unit: 'CNY' }, names), '按收入 91.00 / 303.00 CNY 分自 300.00 CNY（规则 SYN-RULE/v1）');
  const { sourceAmount: _, ...hidden } = base;
  equal(allocationText({ ...hidden, form: 'BY_REVENUE', weight: '9100', unit: 'CNY' }, names), '按收入分来（含别家客户的收入，看得到全部客户才列明细；规则 SYN-RULE/v1）');
  equal(allocationText(undefined), '');
});

test('重算请求没走完时横幅写出起始时刻与已重算件数；没有请求不出横幅', () => {
  equal(
    rederiveBannerText({ requestedAt: '2026-12-10T08:30:00Z', rederived: 37 }),
    `按新的换算 / 分摊口径重算中（${formatInstant('2026-12-10T08:30:00Z')} 起）：已重算 37 件，期间看到的毛利可能还是旧口径`,
  );
  equal(rederiveBannerText(undefined), null);
});

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——放行了而报关费没落定的批次挡住毛利，点名批次与去处。
test('报关费没落定的点名报关批次：没写由谁报关去写明，算不出来的去看缺什么或照账单登一笔', () => {
  const record = {
    reason: 'SUPPLIER_COST_UNFORMED',
    segments: [
      { segment: '', reason: 'CUSTOMS_HANDLER_UNSTATED', declaration: 'SYN-DU-1' },
      { segment: '', reason: 'CUSTOMS_CHARGE_UNRESOLVED', declaration: 'SYN-DU-2' },
    ],
  };
  const text = dispositionText(record);
  ok(text.includes('报关批次 SYN-DU-1 已放行，还没写由谁报关'), text);
  ok(text.includes('报关批次 SYN-DU-2 已放行，报关费算不出来') && text.includes('人工成本'), text);
  const [handler, charge] = dispositionClauses(record);
  equal(handler.refs[0].href, '#/customs-cases?q=SYN-DU-1');
  equal(handler.link, undefined);
  ok(charge.link?.href.includes('declaration=SYN-DU-2'), charge.link?.href);
});

test('检索词认到包裹的按这几件筛并说认到几件；认不到、太多或没检索时按字面或不收窄', () => {
  deepEqual(operatingSearchConditions({ term: '', parcels: null }), {});
  equal(operatingSearchNote({ term: '', parcels: null }), null);

  const found = { term: 'SYN-YD-0001', parcels: ['SYN-P-1', 'SYN-P-2'] };
  deepEqual(operatingSearchConditions(found), { filters: { scope: ['SYN-P-1', 'SYN-P-2'] } });
  equal(operatingSearchNote(found), '「SYN-YD-0001」认到 2 件包裹');

  const unmatched = { term: 'SYN-P', parcels: null };
  deepEqual(operatingSearchConditions(unmatched), { q: 'SYN-P' });
  equal(operatingSearchNote(unmatched), null);

  const many = { term: 'SYN-YD-BIG', parcels: Array.from({ length: parcelSearchLimit + 1 }, (_, index) => `SYN-P-${index}`) };
  deepEqual(operatingSearchConditions(many), { q: 'SYN-YD-BIG' });
  equal(operatingSearchNote(many), `「SYN-YD-BIG」认到 ${parcelSearchLimit + 1} 件包裹，超过一次能筛的 ${parcelSearchLimit} 件，改按包裹号字面检索`);
});

test('组成项说是谁的、哪一段或哪个报关批次、什么费用：供应商读不到名称时显编码，目录上没起名的费用项目照码，查不到的格缺席', () => {
  const names = (party: string) => (party === 'SYN-PARTY-CARRIER' ? '合成承运' : undefined);
  setCurrentFeeItemNames(new Map([['SYN-FEE-ITEM-TRUNK-COST-01', '干线成本'], ['SYN-FEE-ITEM-FREIGHT', '运费']]));
  deepEqual(componentFacts({ supplier: 'SYN-PARTY-CARRIER', feeItem: 'SYN-FEE-ITEM-TRUNK-COST-01', segment: 'SYN-SEG-01' }, names), {
    supplier: '合成承运',
    feeItem: '干线成本',
    place: { lead: '运输段', label: 'SYN-SEG-01', href: segmentHash('SYN-SEG-01') },
  });
  deepEqual(componentFacts({ supplier: 'SYN-PARTY-BROKER', feeItem: 'SYN-CUSTOM-FEE', declaration: 'SYN-DU-1' }, names), {
    supplier: 'SYN-PARTY-BROKER',
    feeItem: 'SYN-CUSTOM-FEE',
    place: { lead: '报关批次', label: 'SYN-DU-1', href: '#/customs-cases?q=SYN-DU-1' },
  });
  deepEqual(componentFacts({ feeItem: 'SYN-FEE-ITEM-FREIGHT' }, names), { feeItem: '运费' });
  deepEqual(componentFacts({}, names), {});
  setCurrentFeeItemNames(new Map());
});
