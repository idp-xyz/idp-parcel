import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { classifyOperatingMetrics, conversionText, dispositionReasonText } from './operating-metrics';
import type { OperatingResultListResponseBody } from './api';

const page = { size: 0, next: null, total: 0 };

function body(partial: Partial<OperatingResultListResponseBody> & Pick<OperatingResultListResponseBody, 'outcome'>): OperatingResultListResponseBody {
  return { results: [], dispositions: [], page, ...partial };
}

test('没采用口径不是空的结果列表', () => {
  const classified = classifyOperatingMetrics(body({ outcome: 'OPERATING_BASIS_UNCONFIGURED' }));
  equal(classified.kind, 'unconfigured');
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
