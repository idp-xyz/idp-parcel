import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import {
  allocationText,
  classifyOperatingMetrics,
  conversionText,
  dispositionPointsToStalls,
  dispositionReasonText,
  dispositionText,
  operatingMetricsSummary,
  rederiveBannerText,
} from './operating-metrics';
import { formatInstant } from '../catalogue-view';
import type { OperatingResultListResponseBody } from './api';

const page = { size: 0, next: null, total: 0 };

function body(partial: Partial<OperatingResultListResponseBody> & Pick<OperatingResultListResponseBody, 'outcome'>): OperatingResultListResponseBody {
  return { results: [], dispositions: [], page, ...partial };
}

test('没采用口径不是空的结果列表', () => {
  const classified = classifyOperatingMetrics(body({ outcome: 'OPERATING_BASIS_UNCONFIGURED' }));
  equal(classified.kind, 'unconfigured');
});

test('预期成本还没形成：点名停着的发生项与它计的段，没有段的只写发生项，指去待处理', () => {
  const record = {
    reason: 'SUPPLIER_COST_UNFORMED',
    segments: [
      { segment: 'SYN-SEG-0005-LH', reason: 'SUPPLIER_COST_UNFORMED', occurrence: 'SYN-TCO-01' },
      { segment: '', reason: 'SUPPLIER_COST_UNFORMED', occurrence: 'SYN-TCO-02' },
    ],
  };
  equal(
    dispositionText(record),
    'SYN-SEG-0005-LH（发生项 SYN-TCO-01）、发生项 SYN-TCO-02 的预期成本还没形成（采购计费停着或还在算）：去「结算参数 › 待处理」看停在哪一步，例如价卡没声明金额取整',
  );
  equal(dispositionPointsToStalls(record), true);
  equal(dispositionPointsToStalls({ reason: 'SUPPLIER_COST_UNFORMED' }), true, '这一格加上之前写下的答案没有点名，也指去待处理');
  equal(dispositionPointsToStalls({ reason: 'SEGMENT_OPEN', segments: [{ segment: 'SYN-SEG-01', reason: 'SEGMENT_OPEN' }] }), false);
});

test('条数那一句把分页的毛利与不分页的答不出分开数', () => {
  const classified = classifyOperatingMetrics(
    body({
      outcome: 'OPERATING_RESULTS_LISTED',
      dispositions: ['SYN-PARCEL-01', 'SYN-PARCEL-02', 'SYN-PARCEL-03'].map((scope) => ({
        scope,
        basis: 'ESTIMATED',
        disposition: 'INCOMPLETE_COST',
        recordedAt: '2026-12-10T00:00:00Z',
      })),
    }),
  );
  if (classified.kind !== 'listed') throw new Error('应当列出');
  equal(operatingMetricsSummary(classified.rows), '本页 0 条毛利 · 另列答不出毛利的 3 件（不分页，每页都列全部）');
  equal(operatingMetricsSummary([]), '本页 0 条毛利');
});

test('已经采用但还没有结果与未配置分开', () => {
  const classified = classifyOperatingMetrics(body({ outcome: 'OPERATING_RESULTS_LISTED' }));
  equal(classified.kind, 'listed');
  if (classified.kind === 'listed') equal(classified.rows.length, 0);
});

test('判不出、成本不全与带组成项的结果各成一行', () => {
  const classified = classifyOperatingMetrics(
    body({
      outcome: 'OPERATING_RESULTS_LISTED',
      results: [
        {
          scope: 'SYN-PARCEL-LABEL',
          period: '2026-11-20',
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
        { scope: 'SYN-PARCEL-ONE', basis: 'ESTIMATED', disposition: 'INDETERMINATE', recordedAt: '2026-11-20T08:00:00Z' },
        { scope: 'SYN-PARCEL-NET', basis: 'CONFIRMED', disposition: 'INCOMPLETE_COST', recordedAt: '2026-11-20T08:00:00Z' },
      ],
    }),
  );
  if (classified.kind !== 'listed') {
    throw new Error('应列出');
  }
  deepEqual(
    classified.rows.map((row) => (row.kind === 'result' ? row.record.components.length : row.record.disposition)),
    [2, 'INDETERMINATE', 'INCOMPLETE_COST'],
  );
});

test('答不出毛利的原因译成要做的事；没有原因的旧答案照旧写不出毛利，认不出的词原样露出', () => {
  equal(dispositionReasonText('NOT_FINAL'), '网络服务的包裹还没终局，后面可能还有段，终局之后才出');
  equal(dispositionReasonText('SUPPLIER_COST_UNAUDITED'), '有一段还没审出应付，供应商账单审完才出');
  equal(dispositionReasonText(undefined), '不出毛利');
  equal(dispositionReasonText('SOMETHING_NEW'), 'SOMETHING_NEW');
});

test('缺的是段时按缺的那一样分组点名，各说去哪里补；没点名段的照原因词写', () => {
  equal(
    dispositionText({
      reason: 'SEGMENT_UNCOMMISSIONED',
      segments: [
        { segment: 'SYN-SEG-LH', reason: 'SEGMENT_UNCOMMISSIONED' },
        { segment: 'SYN-SEG-SG', reason: 'SEGMENT_UNCOMMISSIONED' },
        { segment: 'SYN-SEG-LM', reason: 'SEGMENT_OPEN' },
      ],
    }),
    '2 段还没采用运输委托或声明本公司自营（SYN-SEG-LH、SYN-SEG-SG）：去「运输班次 › 运输委托」采用，本公司自己跑的段去「运输段」声明本公司自营；1 段上系统不会自己算这一票的运费（SYN-SEG-LM）：多半是人工终止离段的，有运费先补登，登完或没有运费就去「运输段」关段',
  );
  equal(
    dispositionText({
      reason: 'SEGMENT_NOT_LEFT',
      segments: [
        { segment: 'SYN-SEG-LM', reason: 'SEGMENT_NOT_LEFT' },
        { segment: 'SYN-SEG-LH', reason: 'SEGMENT_COST_PENDING' },
      ],
    }),
    '1 段上这一票还没离段（SYN-SEG-LM）：登记了下一次交接或签收就离段；1 段上这一票的运费还在算（SYN-SEG-LH）：系统算完会自己更新，不用处理',
  );
  equal(dispositionText({ reason: 'NOT_FINAL' }), dispositionReasonText('NOT_FINAL'));
  equal(dispositionText({ reason: 'SEGMENT_OPEN', segments: [{ segment: 'SYN-SEG-X', reason: 'SEGMENT_NEW' }] }), 'SEGMENT_NEW（SYN-SEG-X）');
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
  const text = dispositionText({
    reason: 'SUPPLIER_COST_UNFORMED',
    segments: [
      { segment: '', reason: 'CUSTOMS_HANDLER_UNSTATED', declaration: 'SYN-DU-1' },
      { segment: '', reason: 'CUSTOMS_CHARGE_UNRESOLVED', declaration: 'SYN-DU-2' },
    ],
  });
  ok(text.includes('报关批次 SYN-DU-1 已放行，还没写由谁报关'), text);
  ok(text.includes('报关批次 SYN-DU-2 已放行，报关费算不出来') && text.includes('人工登记的成本'), text);
});
