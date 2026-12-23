import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { PriceCardRecord } from './api';
import {
  emptyEstimateDraft,
  estimateCardOptions,
  estimateLocalProblems,
  estimateMissingFields,
  estimatePayloadOf,
  estimateServiceProductNote,
  namedCardOf,
  type EstimateDraft,
} from './estimate-form';

// 本文件钉试算表单（票 operator-workspace-gaps/06，UC-PP-001「试算声明」）的编码层：草稿 → 载荷逐格照抄、墙钟时刻换 RFC 3339、
// 可缺的格留空即缺席（不拿零值或空串顶替）；本地只判编码层问题，领域规则留给服务端逐格答。

const SHANGHAI = 'Asia/Shanghai';

function draft(over: Partial<EstimateDraft>): EstimateDraft {
  return { ...emptyEstimateDraft(), ...over };
}

// Covers: 全格草稿逐格照抄进载荷；时刻按装配点时区换成 RFC 3339（UTC 表示，上海 16:00 即 08:00Z）。
test('全格草稿逐格编进载荷', () => {
  const payload = estimatePayloadOf(
    draft({
      scope: 'SYN-SCOPE-01',
      direction: 'SELL',
      basisAt: '2026-06-01T16:00',
      weightValue: '1.2',
      weightUnit: 'KG',
      length: '30',
      width: '20',
      height: '10',
      lengthUnit: 'CM',
      zone: 'Z1',
      origin: '200000',
      destination: '90210',
      settlementCurrency: 'CNY',
    }),
    SHANGHAI,
  );
  deepEqual(payload, {
    scope: 'SYN-SCOPE-01',
    direction: 'SELL',
    basisAt: '2026-06-01T08:00:00Z',
    weight: { value: '1.2', unit: 'KG' },
    dimensions: { length: '30', width: '20', height: '10', unit: 'CM' },
    zone: 'Z1',
    postalRoute: { origin: '200000', destination: '90210' },
    settlementCurrency: 'CNY',
  });
});

// Covers: 可缺的四格（尺寸、分区、邮编路线、结算币种）留空即缺席——缺席是「未声明」，服务端逐卡判要不要；空串会被读成一个值。
test('可缺的格留空即缺席', () => {
  const payload = estimatePayloadOf(
    draft({ scope: 'SYN-SCOPE-01', direction: 'BUY', basisAt: '2026-06-01T16:00', weightValue: '1', weightUnit: 'KG' }),
    SHANGHAI,
  );
  deepEqual(payload, {
    scope: 'SYN-SCOPE-01',
    direction: 'BUY',
    basisAt: '2026-06-01T08:00:00Z',
    weight: { value: '1', unit: 'KG' },
  });
});

// Covers: 本地只拦编码层——时刻换不出来、尺寸只填了一部分、量不是大于 0 的数、只填了始发邮编（只有收件邮编查得了分区，照发）；空着的必填格由 estimateMissingFields 点名。
test('本地只判编码层问题', () => {
  deepEqual(estimateLocalProblems(emptyEstimateDraft(), SHANGHAI), {});
  deepEqual(estimateLocalProblems(draft({ basisAt: 'yesterday' }), SHANGHAI), { basisAt: '时刻格式应为本地日期与时间' });
  equal(estimateLocalProblems(draft({ length: '30' }), SHANGHAI).dimensions, '长、宽、高要一起填，或都不填');
  equal(estimateLocalProblems(draft({ length: '30', width: '20', height: '0', lengthUnit: 'CM' }), SHANGHAI).dimensions, '长、宽、高填大于 0 的数字');
  equal(estimateLocalProblems(draft({ weightValue: '1kg' }), SHANGHAI).weight, '填大于 0 的数字');
  equal(estimateLocalProblems(draft({ origin: '200000' }), SHANGHAI).postalRoute, '填了始发邮编，还要填收件邮编');
  deepEqual(estimateLocalProblems(draft({ destination: '90210' }), SHANGHAI), {});
});

// Covers: 售价方向选了服务产品载荷带 serviceProduct（手填的去掉首尾空白）；不选即缺席，不发空串——缺席是「只看不声明产品的卡」
// （ADR-0382 决定二、三）。方向不是售价时草稿里留着的产品也不发。
test('服务产品：售价方向选了才带 serviceProduct，不选或不是售价即缺席', () => {
  const base = { scope: 'SYN-SCOPE-01', direction: 'SELL', basisAt: '2026-06-01T16:00', weightValue: '1', weightUnit: 'KG' };
  equal(estimatePayloadOf(draft({ ...base, serviceProduct: 'SYN-SP-FBA' }), SHANGHAI).serviceProduct, 'SYN-SP-FBA');
  equal(estimatePayloadOf(draft({ ...base, serviceProduct: '  SYN-SP-FBA ' }), SHANGHAI).serviceProduct, 'SYN-SP-FBA');
  equal('serviceProduct' in estimatePayloadOf(draft(base), SHANGHAI), false);
  equal('serviceProduct' in estimatePayloadOf(draft({ ...base, serviceProduct: '  ' }), SHANGHAI), false);
  for (const direction of ['BUY', 'INTERNAL', '']) {
    equal('serviceProduct' in estimatePayloadOf(draft({ ...base, direction, serviceProduct: 'SYN-SP-FBA' }), SHANGHAI), false, direction);
  }
});

// Covers: 不选时说清只按不指名产品的卡试算；选了说先用指名它的卡、没有再用不指名的卡。
test('服务产品一格下的说明随选没选而变', () => {
  equal(estimateServiceProductNote(emptyEstimateDraft()), '不指定时，只用没写明产品的价卡');
  equal(estimateServiceProductNote(draft({ serviceProduct: 'SYN-SP-FBA' })), '先用写明这个产品的价卡，没有再用没写明的');
});

// Covers: 指名价卡时载荷带 plan、不带范围方向与服务产品（取卡上的，传输层按另带拒）；草稿里留着的范围方向也不发。
test('指名价卡：载荷带 plan，范围、方向与服务产品一律缺席', () => {
  const payload = estimatePayloadOf(
    draft({
      card: 'SYN-PLAN-COST-01@v2',
      scope: 'SYN-SCOPE-01',
      direction: 'SELL',
      serviceProduct: 'SYN-SP-FBA',
      basisAt: '2026-06-01T16:00',
      weightValue: '1',
      weightUnit: 'KG',
    }),
    SHANGHAI,
  );
  deepEqual(payload, {
    plan: { id: 'SYN-PLAN-COST-01', version: 'v2' },
    basisAt: '2026-06-01T08:00:00Z',
    weight: { value: '1', unit: 'KG' },
  });
  deepEqual(namedCardOf('SYN@PLAN@v1'), { id: 'SYN@PLAN', version: 'v1' });
  equal(namedCardOf('SYN-PLAN-01'), null);
  equal(namedCardOf('SYN-PLAN-01@'), null);
});

// Covers: 可指名的价卡不列已退役的，按标识与版本排，标签写方向与范围；现在用不上的另放一组并写明状态。
test('可指名的价卡清单分在用与用不上两组', () => {
  const now = new Date('2026-12-21T00:00:00Z');
  const card = (planId: string, planVersion: string, extra: Partial<PriceCardRecord> = {}) =>
    ({ planId, planVersion, direction: 'BUY', scope: 'SYN-SCOPE-PARCEL', effectiveFrom: '2026-01-01T00:00:00Z', ...extra }) as PriceCardRecord;
  deepEqual(
    estimateCardOptions(
      [
        card('SYN-B', 'v2'),
        card('SYN-B', 'v1', { selectionEndsAt: '2026-06-01T00:00:00Z' }),
        card('SYN-A', 'v1', { direction: 'SELL', scope: 'SYN-SCOPE-01' }),
        card('SYN-C', 'v1', { retiredAt: '2026-06-01T00:00:00Z' }),
        card('SYN-D', 'v1', { effectiveFrom: '2027-01-01T00:00:00Z' }),
      ],
      now,
    ),
    {
      inForce: [
        { value: 'SYN-A@v1', label: 'SYN-A v1 · 售价 · SYN-SCOPE-01' },
        { value: 'SYN-B@v2', label: 'SYN-B v2 · 成本 · SYN-SCOPE-PARCEL' },
      ],
      others: [
        { value: 'SYN-B@v1', label: 'SYN-B v1 · 成本 · SYN-SCOPE-PARCEL · 已截止' },
        { value: 'SYN-D@v1', label: 'SYN-D v1 · 成本 · SYN-SCOPE-PARCEL · 未生效' },
      ],
    },
  );
});

// Covers: 空着的必填格照表单次序点名；指名了价卡就不再要范围与方向，重量有数没单位时只说差单位。
test('空着的必填格', () => {
  deepEqual(estimateMissingFields(emptyEstimateDraft()), ['业务范围', '算哪边的价', '按哪个时间计价', '实重']);
  deepEqual(estimateMissingFields(draft({ card: 'SYN-A@v1', basisAt: '2026-06-01T16:00', weightValue: '1' })), ['实重的单位']);
  deepEqual(estimateMissingFields(draft({ card: 'SYN-A@v1', basisAt: '2026-06-01T16:00', weightValue: '1', weightUnit: 'KG' })), []);
});
