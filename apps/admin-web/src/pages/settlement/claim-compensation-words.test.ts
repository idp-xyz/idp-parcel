import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { emptyRefdataNames, setCurrentRefdataNames } from '../refdata-names';
import type { CompensationComputationRecord, CompensationDecisionRecord } from './claim-compensation-api';
import {
  compensationAnswerText,
  compensationBlockTexts,
  compensationHoldText,
  compensationReasonAsk,
  decidedAmountText,
  deductionText,
  deliveredBefore,
  entryNote,
  freightSteps,
  referenceSteps,
  unbilledCompensationsOf,
  unbilledNote,
  goodsSteps,
  latestDecision,
  progressText,
} from './claim-compensation-words';

const scales = { ...emptyRefdataNames, currencyScales: new Map([['CNY', 2], ['USD', 2]]) };

function withScales(run: () => void): void {
  setCurrentRefdataNames(scales);
  try {
    run();
  } finally {
    setCurrentRefdataNames(emptyRefdataNames);
  }
}

const computed: CompensationComputationRecord = {
  currency: 'CNY',
  terms: {
    ruleVersion: 'SYN-CSR@v2',
    basis: 'DECLARED_VALUE',
    ratioBasisPoints: 5000,
    currency: 'USD',
    deductibleMinor: '1000',
    kilogramCapMinor: '2000',
    freightRefundBasisPoints: 10000,
  },
  loss: { currency: 'USD', amountMinor: '12000' },
  lossSource: 'DECLARED',
  weight: { kilograms: '1.25', source: 'MEASURED' },
  rates: [{ currency: 'USD', series: 'SYN-USD', seriesVersion: 'v1', rate: '7.2' }],
  goods: { loss: { currency: 'USD', amountMinor: '12000' }, afterDeductibleMinor: '11000', afterRatioMinor: '5500', capMinor: '2500', capByWeight: true },
  freight: [{ charge: 'SYN-CHARGE-1', feeItem: 'SYN-FEE-ITEM-FREIGHT', currency: 'CNY', netMinor: '3200', confirmed: true }],
  goodsMinor: '18000',
  freightMinor: '3200',
  blocks: [],
};

const decided: CompensationDecisionRecord = {
  compensation: 'COMP-1',
  batch: 'ON-BEHALF',
  item: 'item-1',
  reference: 'SYN-CLM-1',
  customer: 'SYN-ACCOUNT-1',
  parcel: 'SYN-PARCEL-1',
  conclusionVersion: 1,
  sequence: 1,
  legalEntity: 'SYN-LE',
  account: 'SYN-AR-1',
  currency: 'CNY',
  goodsMinor: '18000',
  freightMinor: '3200',
  totalMinor: '21200',
  entryMinor: '21200',
  method: 'OFFSET',
  decidedBy: 'iss#op',
  decidedAt: '2026-12-17T08:00:00Z',
  progress: 'AWAITING_STATEMENT',
  paidMinor: '0',
  delivered: false,
  computation: computed,
};

test('那个数一步步怎么来的：货损、免赔、比例、上限、折算，每步带着当时的金额', () =>
  withScales(() => {
    deepEqual(
      goodsSteps(computed).map((step) => `${step.label}=${step.value}`),
      ['货损=120.00 USD', '减免赔 10.00 USD=110.00 USD', '赔 50%=55.00 USD', '每公斤最多 20.00 USD=25.00 USD', '应赔货值=180.00 CNY'],
    );
    match(goodsSteps(computed)[3].note ?? '', /1\.25 公斤（称重）/);
    match(goodsSteps(computed)[4].note ?? '', /1 USD 折 7\.2 CNY/);
    deepEqual(
      freightSteps(computed).map((step) => `${step.label}=${step.value}`),
      ['已向客户收的费用=32.00 CNY', '运费退 100%=32.00 CNY'],
    );
  }));

test('没有规则可照时摆出申报货值与已收的费用；只有一件的不说共担', () =>
  withScales(() => {
    const unruled = { ...computed, terms: null, loss: null, goods: null, goodsMinor: null, freightMinor: null, blocks: ['NO_TERMS'] };
    const rows = (freight: typeof computed.freight) =>
      referenceSteps({ computation: { ...unruled, freight }, declaredValue: { currency: 'USD', amountMinor: '2400' } }).map((step) => `${step.label}=${step.value}`);
    deepEqual(rows(computed.freight), ['下单时申报的货值=24.00 USD', '已向客户收的费用=32.00 CNY']);
    deepEqual(referenceSteps({ computation: computed, declaredValue: { currency: 'USD', amountMinor: '2400' } }), []);
    const note = (sharedWith: number) => freightSteps({ ...computed, freight: [{ ...computed.freight[0], sharedWith }] })[0].note ?? '';
    ok(!note(1).includes('共担'));
    match(note(3), /3 件共担/);
  }));

test('出对账单之前说清哪几笔赔付会被带走；没勾带走的要提醒', () =>
  withScales(() => {
    const rows = [decided, { ...decided, compensation: 'COMP-2', account: 'SYN-AR-10' }, { ...decided, compensation: 'COMP-3', entryMinor: '-1200' }];
    const unbilled = unbilledCompensationsOf(rows, 'SYN-AR-1', 'CNY');
    deepEqual(unbilled.map((row) => row.compensation), ['COMP-1', 'COMP-3']);
    match(unbilledNote(unbilled, 'CNY', true), /2 笔随这张单带走.*减掉 200\.00 CNY/);
    match(unbilledNote([unbilled[1]], 'CNY', true), /加上 12\.00 CNY/);
    match(unbilledNote(unbilled, 'CNY', false), /不会进这张单/);
    equal(deductionText('-1200', 'CNY'), '12.00 CNY');
    equal(deductionText('1200', 'CNY'), '-12.00 CNY');
  }));

test('一步算不出来就停在那里；没收过费用的照实说', () =>
  withScales(() => {
    deepEqual(goodsSteps({ ...computed, loss: null, goods: null, goodsMinor: null }), []);
    equal(goodsSteps({ ...computed, goods: null, goodsMinor: null }).length, 1);
    match(freightSteps({ ...computed, freight: [], freightMinor: '0' })[0].note ?? '', /没有向客户收过费用/);
    deepEqual(freightSteps({ ...computed, terms: { ...computed.terms!, freightRefundBasisPoints: 0 } }), []);
  }));

test('算不出来的说清为什么、怎么往下办：申报货值读不到与按凭据赔是两回事', () => {
  const blocked = (blocks: string[], declaredValueAbsence?: string) =>
    compensationBlockTexts({ computation: { ...computed, blocks }, ...(declaredValueAbsence ? { declaredValueAbsence } : {}) })[0];
  match(blocked(['LOSS_MISSING']), /按凭据证明的货值赔/);
  match(blocked(['LOSS_MISSING'], 'NOT_DECLARED'), /下单时没有申报货值/);
  match(blocked(['LOSS_MISSING'], 'NOT_ALLOCATED'), /按整票申报/);
  for (const block of ['NO_TERMS', 'RATE_MISSING', 'WEIGHT_MISSING', 'FREIGHT_UNCONFIRMED', 'FREIGHT_SHARED']) {
    ok(!blocked([block]).includes(block), block);
  }
});

test('照规则算的第一次核定不用写依据；改过、填过货损、改定都要', () => {
  const standing = { computation: computed, decisions: [] };
  equal(compensationReasonAsk(standing, 18000n, 3200n), null);
  ok(compensationReasonAsk(standing, 17000n, 3200n));
  ok(compensationReasonAsk(standing, 18000n, 0n));
  ok(compensationReasonAsk({ ...standing, computation: { ...computed, lossSource: 'ENTERED' } }, 18000n, 3200n));
  ok(compensationReasonAsk({ ...standing, computation: { ...computed, freightMinor: null } }, 18000n, 0n));
  ok(compensationReasonAsk({ ...standing, decisions: [decided] }, 18000n, 3200n));
});

test('改定只认已经给出去的：没给出去的整笔替掉，被替代的不算', () => {
  equal(deliveredBefore([decided]), 0n);
  equal(deliveredBefore([{ ...decided, delivered: true }, { ...decided, delivered: true, entryMinor: '-200' }]), 21000n);
  equal(deliveredBefore([{ ...decided, delivered: true, supersededBy: 'COMP-2' }]), 0n);
  equal(latestDecision([{ ...decided, sequence: 2, compensation: 'COMP-2' }, decided])?.compensation, 'COMP-2');
});

test('核定过的念出来：赔多少、差额怎么记、下一步该谁做', () =>
  withScales(() => {
    equal(decidedAmountText(decided), '赔货值 180.00 CNY，退运费 32.00 CNY');
    equal(decidedAmountText({ ...decided, goodsMinor: '0', freightMinor: '0' }), '不赔');
    equal(entryNote(decided), null);
    equal(entryNote({ ...decided, entryMinor: '-200' }), '先前多给了，这次从客户收回 2.00 CNY。');
    match(progressText({ ...decided, progress: 'AWAITING_PAYMENT' }), /收付款核销.*COMP-1/);
    match(progressText({ ...decided, progress: 'PARTLY_PAID', paidMinor: '1200' }), /已付 12\.00 CNY，共 212\.00 CNY/);
    match(progressText({ ...decided, progress: 'ON_STATEMENT', statement: 'SYN-ST-1' }), /SYN-ST-1/);
  }));

test('没定成的答复各说各的，没有要核定的不另说一句', () => {
  equal(compensationHoldText('NOTHING_DUE'), null);
  match(compensationHoldText('SETTLEMENT_ACCOUNT_NOT_REGISTERED') ?? '', /结算参数/);
  match(compensationAnswerText({ outcome: 'COMPENSATION_STALE' }), /没有记下/);
  match(compensationAnswerText({ outcome: 'NOT_ACCEPTED', refusal: 'REASON_REQUIRED' }), /要写依据/);
  match(compensationAnswerText({ outcome: 'COMPENSATION_DECIDED' }), /已核定/);
});
