import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { ShipmentRequestDetail } from './api';
import { emptyGoodsLine } from './goods-form';
import { emptyIntake, emptyParty, emptyPiece, intakeDraft, intakeLike, intakeProblems, likeFirst, nextIntake, numbered, withCustomer, withReference, type IntakeForm } from './intake-form';

// 新建运单的一张表单：送收件人与送平台仓都从这里组装。只拦服务端必拒的形状；没填的可选格整键缺席。
// Covers: UC-PS-001

const filled: IntakeForm = {
  ...emptyIntake,
  customer: 'SYN-ACCT-01',
  reference: ' SYN-SO-1 ',
  product: 'SYN-PRODUCT-01',
  original: 'SYN-MAIL-1',
  sender: { ...emptyParty, name: 'SYN-寄件人', address: 'SYN 路 1 号', country: 'CN' },
  recipient: { ...emptyParty, name: 'SYN-收件人', address: 'SYN Street 2', country: 'SG', postal: '018989' },
  pieces: [{ ...emptyPiece, number: 'SYN-SO-1', weight: '1.50' }],
};

test('一张都没填时，差的格照屏上的先后列；街道、包裹号与毛重点名', () => {
  deepEqual(Object.keys(intakeProblems(emptyIntake)), ['customer', 'reference', 'product', 'original', 'sender.name', 'sender.address', 'recipient.name', 'recipient.country', 'recipient.address', 'piece.0.number', 'piece.0.weight']);
  deepEqual(intakeProblems(filled), {});
});

test('组装：单号两端空白去掉、兼作判重的键；没填公司就用联系人；目的范围取收件国家；没填的格不带键', () => {
  const draft = JSON.parse(JSON.stringify(intakeDraft(filled)));
  deepEqual(draft, {
    accessRequestId: 'SYN-SO-1',
    customerAccountId: 'SYN-ACCT-01',
    original: 'SYN-MAIL-1',
    customerShipmentReference: 'SYN-SO-1',
    requestedServiceProduct: 'SYN-PRODUCT-01',
    senderRelation: 'SYN-寄件人',
    senderAddress: 'SYN 路 1 号',
    senderName: 'SYN-寄件人',
    senderCountryCode: 'CN',
    recipientRelation: 'SYN-收件人',
    recipientAddress: 'SYN Street 2',
    recipientName: 'SYN-收件人',
    recipientPostalCode: '018989',
    recipientCountryCode: 'SG',
    destinationServiceScope: 'SG',
    parcels: [{ customerParcelReference: 'SYN-SO-1', declaredWeightValue: '1.50', declaredWeightUnit: 'KG' }],
  });
});

test('尺寸要一起填；重号两件都标；单位跟着整票走', () => {
  const two = { ...filled, sizeUnit: 'IN', pieces: [{ ...emptyPiece, number: 'A', weight: '1', length: '10' }, { ...emptyPiece, number: 'A', weight: '0' }] };
  const found = intakeProblems(two);
  equal(found['piece.0.width'], '宽没填，长宽高要一起填');
  equal(found['piece.0.number'], '包裹号重了');
  equal(found['piece.1.number'], '包裹号重了');
  equal(found['piece.1.weight'], '毛重要是大于 0 的数');
  const sized = intakeDraft({ ...two, pieces: [{ ...emptyPiece, number: 'A', weight: '1', length: '10', width: '8', height: '6' }] });
  equal(sized.parcels[0].declaredDimensionsUnit, 'IN');
});

test('送平台仓：仓代码作收件方；报了箱标号就要有平台与货件号；切回收件人时这几格都不发出去', () => {
  const box = { ...filled, toWarehouse: true, recipient: { ...filled.recipient, name: '', company: 'SYN-WH1' }, pieces: [{ ...emptyPiece, number: 'B-1', weight: '2', boxLabel: 'SYN-BOX-1' }] };
  deepEqual(Object.keys(intakeProblems(box)), ['platform', 'shipmentId']);
  const whole = { ...box, platform: 'SYN-PLATFORM', shipmentId: 'SYN-SHIP-1' };
  deepEqual(intakeProblems(whole), {});
  const draft = intakeDraft(whole);
  equal(draft.recipientRelation, 'SYN-WH1');
  deepEqual(draft.platformShipment, { platform: 'SYN-PLATFORM', shipmentId: 'SYN-SHIP-1' });
  equal(draft.parcels[0].platformBoxLabel, 'SYN-BOX-1');
  const back = intakeDraft({ ...whole, toWarehouse: false });
  equal(back.platformShipment, undefined);
  ok(!('platformBoxLabel' in back.parcels[0]));
});

test('填了价就要选币种；币种与净重单位整票一个，只落到用得着的行上', () => {
  const goods = [
    { ...emptyGoodsLine, descriptionZh: '合成货一', quantity: '2', unitValue: '3' },
    { ...emptyGoodsLine, descriptionZh: '合成货二', quantity: '1', netWeight: '0.5' },
  ];
  equal(intakeProblems({ ...filled, goods }).currency, '填了价就要选币种');
  const lines = intakeDraft({ ...filled, goods, currency: 'USD' }).goods?.lines ?? [];
  equal(lines[0].currency, 'USD');
  ok(!('netWeightUnit' in lines[0]));
  ok(!('currency' in lines[1]));
  equal(lines[1].netWeightUnit, 'KG');
});

test('装箱：只有一件或没勾就不报；勾了就要对得上', () => {
  const goods = [{ ...emptyGoodsLine, descriptionZh: '合成货', quantity: '3' }];
  const pieces = [{ ...emptyPiece, number: 'A', weight: '1' }, { ...emptyPiece, number: 'B', weight: '1' }];
  const packed = { ...filled, goods, pieces, packed: true, packing: [['2'], ['2']] };
  equal(intakeProblems(packed).packing, '第 1 行报了 3，各件加起来是 4');
  equal(intakeProblems({ ...packed, packing: [] }).packing, '还没分到每件，不分就把上面的勾去掉');
  deepEqual(intakeDraft({ ...packed, packing: [['2'], ['1']] }).parcels.map((parcel) => parcel.packing), [[{ line: 1, quantity: '2' }], [{ line: 1, quantity: '1' }]]);
  ok(!('packing' in intakeDraft({ ...packed, packed: false }).parcels[0]));
  ok(!('packing' in intakeDraft({ ...packed, pieces: [pieces[0]] }).parcels[0]));
});

test('接着录下一票：客户、寄件人、产品与单位留着，单号、原件、收件人、货与包裹清空', () => {
  const next = nextIntake({ ...filled, currency: 'USD', weightUnit: 'LB' });
  deepEqual(next, { ...emptyIntake, customer: filled.customer, product: filled.product, sender: filled.sender, currency: 'USD', weightUnit: 'LB' });
});

test('照已有的一票带出来：地址、件数重量尺寸与货物带来，各种号与原件不带', () => {
  const cell = (value: string) => ({ value, mark: 'DECLARED' });
  const { form, lost } = intakeLike({
    customerAccountId: 'SYN-ACCT-01',
    requestedServiceProduct: 'SYN-PRODUCT-01',
    sourceRequestKey: 'SYN-SO-0',
    origin: { contactName: 'SYN-寄件人', countryCode: 'CN', addressLine: 'SYN 路 1 号' },
    destination: { contactName: 'SYN-收件人', countryCode: 'SG', addressNature: 'RESIDENTIAL' },
    declaredParcels: [{ parcelId: 'DPCL-1', customerParcelNumber: 'A-1', platformBoxLabel: 'SYN-BOX-1', declaredWeightValue: '3', declaredWeightUnit: 'LB', dimensions: { length: '1', width: '2', height: '3', unit: 'IN' } }],
    goods: { lines: [{ line: 1, descriptions: [{ lang: 'zh', text: cell('合成货') }], quantity: cell('2'), currency: cell('USD') }] },
    platformShipment: { platform: 'SYN-PLATFORM', shipmentId: 'SYN-SHIP-1' },
  } as unknown as ShipmentRequestDetail);
  equal(form.reference + form.original + form.shipmentId, '');
  deepEqual(form.pieces, [{ ...emptyPiece, weight: '3', length: '1', width: '2', height: '3' }]);
  equal(form.weightUnit + form.sizeUnit + form.currency + form.nature, 'LBINUSDRESIDENTIAL');
  equal(form.toWarehouse && form.platform, 'SYN-PLATFORM');
  equal(form.goods[0].descriptionZh, '合成货');
  deepEqual(lost, []);
});

test('旧票上混着单位与币种的：换得精确的换过去，换不了的空着、逐样点名', () => {
  const cell = (value: string) => ({ value, mark: 'DECLARED' });
  const { form, lost } = intakeLike({
    declaredParcels: [
      { declaredWeightValue: '3', declaredWeightUnit: 'KG', dimensions: { length: '10', width: '10', height: '10', unit: 'CM' } },
      { declaredWeightValue: '500', declaredWeightUnit: 'G' },
      { declaredWeightValue: '4', declaredWeightUnit: 'LB', dimensions: { length: '1', width: '2', height: '3', unit: 'IN' } },
    ],
    goods: { lines: [{ line: 1, unitValue: cell('2'), currency: cell('USD') }, { line: 2, unitValue: cell('9'), currency: cell('CNY'), quantity: cell('1') }] },
  } as unknown as ShipmentRequestDetail);
  deepEqual(form.pieces.map((piece) => piece.weight + '/' + piece.length), ['3/10', '0.5/', '/']);
  deepEqual(form.goods.map((line) => line.unitValue), ['2', '']);
  deepEqual(lost, ['第 3 件的重量不是按 KG 报的', '第 3 件的尺寸不是按 CM 报的', '第 2 行货的价不是按 USD 报的']);
});

test('换客户：上一家留下的寄件人、币种与单位不跟着走；人自己填的、已经有数的单位留着', () => {
  const carried = nextIntake({ ...filled, currency: 'USD', weightUnit: 'LB' });
  const fresh = withCustomer(carried, carried, 'SYN-ACCT-02');
  deepEqual(fresh, { ...emptyIntake, customer: 'SYN-ACCT-02' });
  const typed = withCustomer({ ...carried, sender: { ...carried.sender, address: 'SYN 路 9 号' }, pieces: [{ ...emptyPiece, weight: '3' }] }, carried, 'SYN-ACCT-02');
  equal(typed.sender.address, 'SYN 路 9 号');
  equal(typed.weightUnit, 'LB');
  equal(withCustomer(carried, carried, carried.customer), carried);
});

test('平台仓只有一箱也报得了装箱：货都在这一箱里；没填数量的说清', () => {
  const one = { ...filled, toWarehouse: true, packed: true, goods: [{ ...emptyGoodsLine, descriptionZh: '合成货', quantity: '3' }] };
  deepEqual(intakeDraft(one).parcels[0].packing, [{ line: 1, quantity: '3' }]);
  equal(intakeProblems({ ...one, goods: [{ ...emptyGoodsLine, descriptionZh: '合成货' }] }).packing, '货物明细里填了数量才报得了装箱');
  ok(!('packing' in intakeDraft({ ...one, toWarehouse: false }).parcels[0]));
});

test('只有一件时包裹号跟着客户单号走，人改过或不止一件就不跟', () => {
  const one = withReference(emptyIntake, 'S-1');
  equal(one.pieces[0].number, 'S-1');
  equal(withReference(one, 'S-12').pieces[0].number, 'S-12');
  equal(withReference({ ...one, pieces: [{ ...emptyPiece, number: 'BOX' }] }, 'S-2').pieces[0].number, 'BOX');
});

test('按序号排号与照头一件：只填空着的', () => {
  const pieces = [{ ...emptyPiece, number: 'X', weight: '1', length: '4' }, emptyPiece, { ...emptyPiece, weight: '9' }];
  deepEqual(numbered(pieces, 'number', 'S-', 1, 3).map((piece) => piece.number), ['X', 'S-002', 'S-003']);
  deepEqual(likeFirst(pieces).map((piece) => piece.weight + '/' + piece.length), ['1/4', '1/4', '9/4']);
});
