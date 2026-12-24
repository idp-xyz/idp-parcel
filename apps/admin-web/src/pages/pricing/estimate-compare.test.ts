import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ApiResult } from '../catalogue-api';
import type { EstimateEvaluationRecord, EstimateResponseBody, PriceCardRecord } from './api';
import { estimateCardsOf, estimateHash, estimateParcelOf, estimatePlainHash } from './estimate-address';
import { asksOf, comparisonOf, gapToSell, minus, productsAskedFor, sidesOf } from './estimate-compare';
import { emptyEstimateDraft } from './estimate-form';

const draft = { ...emptyEstimateDraft(), scope: 'SYN-SCOPE-01', weightValue: '1', weightUnit: 'KG' };
const card = (planId: string, planVersion: string, direction: string) => ({ planId, planVersion, direction, scope: 'SYN-SCOPE-01', effectiveFrom: '2026-01-01T00:00:00Z' }) as PriceCardRecord;
const at = new Date('2026-06-01T00:00:00Z');
const evaluated = (direction: string, lines: [string, string][], total?: string): EstimateEvaluationRecord =>
  ({
    direction,
    status: total ? 'COMPLETED' : 'PENDING_DECISION',
    chargeLines: lines.map(([description, amount]) => ({ code: 'SYN', description, amount: { amount, currency: 'CNY' } })),
    ...(total ? { total: { amount: total, currency: 'CNY' } } : {}),
    issues: [],
    explanation: [],
    manifest: [],
  }) as unknown as EstimateEvaluationRecord;
const formed = (...candidates: EstimateResponseBody['candidates']): ApiResult<EstimateResponseBody> => ({ kind: 'outcome', status: 200, body: { outcome: 'FORMED', candidates, conflict: [] } as unknown as EstimateResponseBody });
const candidate = (id: string, version: string, evaluation?: EstimateEvaluationRecord, missing: string[] = []) => ({ plan: { id, version }, outcome: evaluation ? 'EVALUATED' : 'INPUT_INCOMPLETE', missing, evaluation }) as unknown as EstimateResponseBody['candidates'][number];

// Covers: 选了范围按方向各问一次，指名的一张问一次；没选范围只问指名的。
test('要问哪几次', () => {
  deepEqual(asksOf(draft, 'BOTH', ['SYN-P@v2']).map((a) => [a.key, a.draft.direction, a.draft.card]), [
    ['SELL', 'SELL', ''],
    ['BUY', 'BUY', ''],
    ['SYN-P@v2', '', 'SYN-P@v2'],
  ]);
  deepEqual(asksOf({ ...draft, scope: '' }, 'SELL', ['SYN-P@v2']).map((a) => a.key), ['SYN-P@v2']);
});

// Covers: 给客户的在左；同一边照服务端次序，不按金额排；同一张卡按范围和指名都找到时只摆一列；没算成的另列。
test('一列一张价卡，一行一项费用', () => {
  const cards = [card('SYN-SELL', 'v1', 'SELL'), card('SYN-BUY-B', 'v1', 'BUY'), card('SYN-BUY-A', 'v1', 'BUY')];
  const dear = candidate('SYN-BUY-B', 'v1', evaluated('BUY', [['运费', '30.00'], ['偏远费', '5.00'], ['偏远费', '2.00']], '37.00'));
  const got = comparisonOf(
    [
      { ask: { key: 'BUY', draft: { ...draft, direction: 'BUY' } }, answer: formed(dear, candidate('SYN-BUY-A', 'v1', undefined, ['ZONE'])) },
      { ask: { key: 'SELL', draft: { ...draft, direction: 'SELL' } }, answer: formed(candidate('SYN-SELL', 'v1', evaluated('SELL', [['运费', '45.50']], '45.50'))) },
      { ask: { key: 'SYN-BUY-B@v1', draft: { ...draft, card: 'SYN-BUY-B@v1' } }, answer: formed(dear) },
      { ask: { key: 'SYN-GONE@v1', draft: { ...draft, card: 'SYN-GONE@v1' } }, answer: { kind: 'transport', message: '' } },
    ],
    cards,
    at,
  );
  equal(got.sellUnsure, false);
  deepEqual(got.columns.map((c) => [c.named, c.standing]), [
    [false, 'IN_FORCE'],
    [false, 'IN_FORCE'],
    [false, 'IN_FORCE'],
  ]);
  deepEqual(got.columns.map((c) => [c.key, c.direction, c.missing.length]), [
    ['SYN-SELL@v1', 'SELL', 0],
    ['SYN-BUY-B@v1', 'BUY', 0],
    ['SYN-BUY-A@v1', 'BUY', 1],
  ]);
  deepEqual(got.rows.map((r) => [r.label, [...r.cells.keys()].length]), [
    ['运费', 2],
    ['偏远费', 1],
    ['偏远费', 1],
  ]);
  deepEqual(got.misses.map((m) => m.key), ['SYN-GONE@v1']);
  deepEqual(gapToSell(got.columns, got.columns[1]), { amount: '8.50', currency: 'CNY' });
  equal(gapToSell(got.columns, got.columns[2]), null);
});

// Covers: 减项摆成负数，逐行加起来对得上合计；旧服务端不说加减时照原样。
test('减项是负的', () => {
  const evaluation = { ...evaluated('SELL', [['运费', '100.00'], ['优惠', '35.00']], '65.00') };
  evaluation.chargeLines[1] = { ...evaluation.chargeLines[1], effect: 'DEDUCT' };
  const got = comparisonOf([{ ask: { key: 'SELL', draft }, answer: formed(candidate('SYN-A', 'v1', evaluation)) }], [], at);
  deepEqual(got.rows.map((r) => r.cells.get('SYN-A@v1')?.amount), ['100.00', '-35.00']);
});

// Covers: 售价不止一张、或币种不同，说不准差多少，不给数。
test('说不准时不给差额', () => {
  const column = (key: string, direction: string, total: string, currency = 'CNY') => ({ key, id: key, version: 'v1', direction, scope: '', digest: '', standing: 'IN_FORCE' as const, named: false, missing: [], evaluation: { total: { amount: total, currency } } as EstimateEvaluationRecord });
  const buy = column('B', 'BUY', '10');
  equal(gapToSell([column('S1', 'SELL', '12'), column('S2', 'SELL', '13'), buy], buy), null);
  equal(gapToSell([column('S1', 'SELL', '12', 'USD'), buy], buy), null);
});

// Covers: 金额相减不走浮点，位数照长的那一边。
test('十进制相减', () => {
  equal(minus('45.5', '37.00'), '8.50');
  equal(minus('0.1', '0.3'), '-0.2');
  equal(minus('100', '99'), '1');
  equal(minus('-1.05', '-1.05'), '0.00');
});

// Covers: 常见的几种尺寸写法；带单位就换单位，没带照旧；不是三个数的不认。
test('认粘进来的尺寸', () => {
  deepEqual(sidesOf('40x30x20'), { length: '40', width: '30', height: '20' });
  deepEqual(sidesOf(' 40.5 × 30 * 20 厘米 '), { length: '40.5', width: '30', height: '20', lengthUnit: 'CM' });
  deepEqual(sidesOf('12*8*4in'), { length: '12', width: '8', height: '4', lengthUnit: 'IN' });
  deepEqual(sidesOf('60cm*40cm*50cm/箱'), { length: '60', width: '40', height: '50', lengthUnit: 'CM' });
  deepEqual(sidesOf('600 x 400 x 505 mm'), { length: '60', width: '40', height: '50.5', lengthUnit: 'CM' });
  equal(sidesOf('60cm*40*50in'), null);
  equal(sidesOf('40x30'), null);
  equal(sidesOf('1.2'), null);
});

// Covers: 带着几版价卡过来；没写版本的不认；认下以后地址恢复原样。
test('地址里带几版价卡', () => {
  deepEqual(estimateCardsOf(estimateHash(['SYN-P@v1', 'SYN-P@v2'])), ['SYN-P@v1', 'SYN-P@v2']);
  deepEqual(estimateCardsOf('#/pricing-estimate?card=SYN-P'), []);
  equal(estimatePlainHash(estimateHash(['SYN-P@v1'])), '#/pricing-estimate');
  const parcel = { weightValue: '1.2', weightUnit: 'KG', destination: '90001', basisAt: '2026-12-01T00:00:00Z' };
  deepEqual(estimateParcelOf(estimateHash(['SYN-P@v1'], parcel)), parcel);
  equal(estimatePlainHash(estimateHash(['SYN-P@v1'], parcel)), '#/pricing-estimate');
  equal(estimateParcelOf(estimateHash(['SYN-P@v1'])), null);
  equal(estimateParcelOf('#/pricing-estimate?card=SYN-P@v1&parcel=%7B'), null);
});

// Covers: 同一范围里两张售价卡都在用、管的产品重着：各算各的，但点名真下单会撞上；各管各的产品、供应商的价不算撞。
test('真下单会撞上的售价卡点名', () => {
  const sold = (id: string, ...serviceProducts: string[]) => ({ ...card(id, 'v1', 'SELL'), serviceProducts }) as PriceCardRecord;
  const ask = (key: string) => ({ ask: { key, draft }, answer: formed(candidate('SYN-A', 'v1'), candidate('SYN-B', 'v1')) });
  deepEqual(comparisonOf([ask('SELL')], [sold('SYN-A'), sold('SYN-B')], at).clash, ['SYN-A@v1', 'SYN-B@v1']);
  deepEqual(comparisonOf([ask('SELL')], [sold('SYN-A', 'SYN-P1'), sold('SYN-B', 'SYN-P2')], at).clash, []);
  deepEqual(comparisonOf([ask('BUY')], [sold('SYN-A'), sold('SYN-B')], at).clash, []);
});

// Covers: 指名的旧版照计价时间说停用了没有；按范围问的售价没答成时，指名的那张售价不能拿来当准数；一张都没有不算没答成。
test('停用的版本说清，售价没定下来不当准', () => {
  const old = { ...card('SYN-OLD', 'v1', 'BUY'), selectionEndsAt: '2026-05-01T00:00:00Z' } as PriceCardRecord;
  const named = { ask: { key: 'SYN-OLD@v1', draft }, answer: formed(candidate('SYN-OLD', 'v1', evaluated('BUY', [], '10'))) };
  deepEqual(comparisonOf([named], [old], at).columns.map((c) => [c.standing, c.named]), [['CUT_OFF', true]]);
  equal(comparisonOf([named], [old], new Date('2026-04-01T00:00:00Z')).columns[0].standing, 'IN_FORCE');
  const said = (outcome: string) => ({ ask: { key: 'SELL', draft }, answer: { kind: 'outcome', status: 200, body: { outcome, candidates: [], conflict: [] } } as unknown as ApiResult<EstimateResponseBody> });
  equal(comparisonOf([said('PRICE_CARD_APPLICABILITY_CONFLICT')], [], at).sellUnsure, true);
  equal(comparisonOf([said('PRICE_CARD_NOT_CONFIGURED')], [], at).sellUnsure, false);
});

// Covers: 在用的售价卡都写明了产品时列出是哪几个产品；停用的、供应商的、别的范围的不算。
test('价卡都写明了产品', () => {
  const sold = (id: string, direction: string, more: object) => ({ ...card(id, 'v1', direction), ...more }) as PriceCardRecord;
  const cards = [sold('SYN-A', 'SELL', { serviceProducts: ['SYN-P1', 'SYN-P2'] }), sold('SYN-B', 'SELL', { serviceProducts: ['SYN-P3'], retiredAt: '2026-02-01T00:00:00Z' }), sold('SYN-C', 'BUY', {}), sold('SYN-D', 'SELL', { scope: 'SYN-SCOPE-02', serviceProducts: ['SYN-P4'] })];
  deepEqual(productsAskedFor(cards, 'SYN-SCOPE-01', at), ['SYN-P1', 'SYN-P2']);
});
