import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { DeclaredParcelRecord } from './api';
import { emptyGoodsLine } from './goods-form';
import {
  emptySupplementForm,
  mayOfferSupplement,
  mayRestate,
  supplementDraftOf,
  supplementProblems,
  supplementSummaryOf,
  type SupplementForm,
} from './on-behalf-supplement';

// 期望取 dox/decisions.md「运单代录」：补充只送客户这次补的那几格，没提到的整键缺席（缺席即不改）；原件必填；
// 页面只拦服务端必拒的形状。

const parcels: DeclaredParcelRecord[] = [
  { parcelId: 'DPCL-SYN-0001', declaredWeightValue: '1.20', declaredWeightUnit: 'KG' },
  { parcelId: 'DPCL-SYN-0002' },
];
const target = { shipmentRequestId: 'SHR-SYN-1', submissionVersionId: 'SUBV-SYN-3', declaredParcels: parcels };
const form = (change: Partial<SupplementForm> = {}): SupplementForm => ({
  ...emptySupplementForm(parcels.length),
  original: 'SYN-TICKET-9',
  ...change,
});
const blank = emptySupplementForm(parcels.length);

test('只有还没决定的运单摆补充', () => {
  ok(mayOfferSupplement({ state: 'SUBMITTED' }));
  for (const state of ['ACCEPTED', 'REJECTED', 'WITHDRAWN']) ok(!mayOfferSupplement({ state }));
});

test('只补收件邮编：草案里只有基准、原件和那一格，别的整键缺席', () => {
  const filled = form({ recipient: { ...blank.recipient, postalCode: ' 018000 ' } });
  deepEqual(supplementProblems(filled, parcels), {});
  deepEqual(supplementDraftOf(target, filled), {
    shipmentRequestId: 'SHR-SYN-1',
    basisSubmissionVersionId: 'SUBV-SYN-3',
    original: 'SYN-TICKET-9',
    recipient: { postalCode: '018000' },
  });
  deepEqual(
    supplementSummaryOf(filled, parcels, (id) => id),
    ['收件邮编'],
  );
});

test('原件必填；一格都没提到不受理', () => {
  deepEqual(Object.keys(supplementProblems(form({ original: ' ' }), parcels)).sort(), ['nothing', 'original']);
  deepEqual(Object.keys(supplementProblems(form(), parcels)), ['nothing']);
});

test('资料没变只请系统重判：照运单上现在的值原样重报一格，好让服务端立新的一版；另外又补了别的，就只送补的', () => {
  const asked = form({ unchanged: true });
  deepEqual(supplementProblems(asked, parcels), {});
  const head = { shipmentRequestId: 'SHR-SYN-1', basisSubmissionVersionId: 'SUBV-SYN-3', original: 'SYN-TICKET-9' };
  deepEqual(supplementDraftOf({ ...target, destination: { countryCode: 'SG' } }, asked), { ...head, recipient: { countryCode: 'SG' } });
  deepEqual(supplementDraftOf(target, asked), { ...head, parcels: [{ parcelId: 'DPCL-SYN-0001', declaredWeightValue: '1.20', declaredWeightUnit: 'KG' }] });
  deepEqual(supplementDraftOf({ ...target, destination: { countryCode: 'SG' } }, { ...asked, requestedServiceProduct: 'SYN-PROD' }), { ...head, requestedServiceProduct: 'SYN-PROD' });
  const decided = { ...target, acceptanceTask: { disposition: { choice: 'CUSTOMER_SUPPLEMENT' } } };
  ok(mayRestate(decided));
  ok(!mayRestate({ ...target, acceptanceTask: {} }), '因为缺资料停下的不摆：补的是资料');
  ok(!mayRestate({ ...decided, declaredParcels: [] }), '一格都没得重报的不摆，勾了也交不出去');
});

test('包裹按组补：毛重两格、外廓四格要填就填全；没报过毛重的件不能单补尺寸', () => {
  const half = form({
    parcels: [
      { ...blank.parcels[0], weight: '2.5' },
      { ...blank.parcels[1], length: '20', width: '15', height: '10', dimensionsUnit: 'CM' },
    ],
  });
  deepEqual(supplementProblems(half, parcels), {
    'p0.weightUnit': '毛重与单位一起填',
    'p1.weight': '这一件还没报毛重，尺寸要和毛重一起补',
  });

  const shapes = form({ parcels: [{ ...blank.parcels[0], weight: '0', weightUnit: 'KG', length: '20', width: 'x' }, blank.parcels[1]] });
  deepEqual(supplementProblems(shapes, parcels), {
    'p0.weight': '大于 0 的数',
    'p0.width': '大于 0 的数',
    'p0.height': '长宽高与单位一起填',
    'p0.dimensionsUnit': '长宽高与单位一起填',
  });

  const whole = form({
    parcels: [
      { ...blank.parcels[0], length: '20', width: '15', height: '10', dimensionsUnit: 'CM' },
      { ...blank.parcels[1], weight: '0.80', weightUnit: 'KG', platformBoxLabel: ' SYN-U000002 ' },
    ],
  });
  deepEqual(supplementProblems(whole, parcels), {});
  deepEqual(supplementDraftOf(target, whole).parcels, [
    { parcelId: 'DPCL-SYN-0001', declaredLength: '20', declaredWidth: '15', declaredHeight: '10', declaredDimensionsUnit: 'CM' },
    { parcelId: 'DPCL-SYN-0002', declaredWeightValue: '0.80', declaredWeightUnit: 'KG', platformBoxLabel: 'SYN-U000002' },
  ]);
  deepEqual(
    supplementSummaryOf(whole, parcels, (id) => id.slice(-4)),
    ['包裹 0001 的尺寸', '包裹 0002 的毛重、平台箱标号'],
  );
});

test('平台货件：平台与平台货件号同在同缺，参考号只随它们来', () => {
  deepEqual(supplementProblems(form({ referenceId: 'SYN-REF' }), parcels), {
    platform: '平台与平台货件号要一起填',
    shipmentId: '平台与平台货件号要一起填',
  });
  const filled = form({ platform: 'AMAZON', shipmentId: 'FBA15SYN0001', referenceId: 'SYN-REF', requestedServiceProduct: ' SYN-PROD ' });
  deepEqual(supplementProblems(filled, parcels), {});
  const draft = supplementDraftOf(target, filled);
  deepEqual(draft.platformShipment, { platform: 'AMAZON', shipmentId: 'FBA15SYN0001', referenceId: 'SYN-REF' });
  equal(draft.requestedServiceProduct, 'SYN-PROD');
});

test('货物明细整段重报：没勾不送；勾了要有内容，装箱分配随它逐件带上', () => {
  const lines = [{ ...emptyGoodsLine, descriptionEn: 'T-shirt', quantity: '3', unit: 'PCS', unitValue: '12.00', currency: 'USD' }];
  const untouched = form({ lines, recipient: { ...blank.recipient, city: 'Singapore' } });
  equal(supplementDraftOf(target, untouched).goods, undefined);

  deepEqual(Object.keys(supplementProblems(form({ redeclareGoods: true }), parcels)), ['goods']);

  const redeclared = form({
    redeclareGoods: true,
    lines,
    contentCategory: 'SALE_OF_GOODS',
    packing: [['2'], ['1']],
  });
  deepEqual(supplementProblems(redeclared, parcels), {});
  const draft = supplementDraftOf(target, redeclared);
  equal(draft.goods?.lines.length, 1);
  deepEqual(draft.parcels, [
    { parcelId: 'DPCL-SYN-0001', packing: [{ line: 1, quantity: '2' }] },
    { parcelId: 'DPCL-SYN-0002', packing: [{ line: 1, quantity: '1' }] },
  ]);
  deepEqual(
    supplementSummaryOf(redeclared, parcels, (id) => id),
    ['货物明细与装箱分配（整段重报）'],
  );
});

test('只补收件地址性质：草案里只有那一格，摘要点出「收件地址性质」', () => {
  const filled = form({ recipient: { ...blank.recipient, addressNature: 'RESIDENTIAL' } });
  deepEqual(supplementProblems(filled, parcels), {});
  deepEqual(supplementDraftOf(target, filled).recipient, { addressNature: 'RESIDENTIAL' });
  deepEqual(supplementSummaryOf(filled, parcels, (id) => id), ['收件地址性质']);
});
