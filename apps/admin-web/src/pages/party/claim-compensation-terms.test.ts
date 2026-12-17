import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import {
  amountInputOf,
  amountMinorOf,
  basisPointsOf,
  claimCompensationText,
  compensationExample,
  compensationTermsText,
} from './claim-compensation-terms';

const scaleOf = (currency: string) => ({ USD: 2, JPY: 0 })[currency];

test('百分数与万分比：空串、分数、三位小数都不是一个比例', () => {
  deepEqual(['100', '12.5', ' 0.01 ', ''].map(basisPointsOf), [10000, 1250, 1, undefined]);
  deepEqual(['1/2', '-5', '12.345'].map(basisPointsOf), [undefined, undefined, undefined]);
});

test('金额按币种的小数位换算，小数位没读到时不猜', () => {
  equal(amountMinorOf('20', 'USD', scaleOf), 2000);
  equal(amountMinorOf('20', 'JPY', scaleOf), 20);
  equal(amountMinorOf('20', 'XYZ', scaleOf), undefined);
  equal(amountInputOf(2000, 'USD', scaleOf), '20.00');
  equal(amountInputOf(0, 'USD', scaleOf), '');
});

test('一行念出来：先货值后运费，没写的项不说，明说不赔的就是不赔', () => {
  equal(compensationTermsText({ basis: 'NO_GOODS_VALUE' }), '不赔');
  equal(compensationTermsText({ basis: 'NO_GOODS_VALUE', freightRefundBasisPoints: 10000 }), '不赔货值；运费退 100%');
  equal(
    claimCompensationText({ claimKind: 'LOSS', basis: 'DECLARED_VALUE', ratioBasisPoints: 10000, freightRefundBasisPoints: 5000 }),
    '丢失：按客户申报的货值赔 100%；运费退 50%',
  );
  // 币种目录还没读回时金额照最小单位写；规则读口给数、赔付核定读口给整数串，两种同一句话。
  const capped = { basis: 'PROVEN_VALUE', ratioBasisPoints: 8000, currency: 'USD' };
  const said = '全部类型：按客户证明的货值赔 80%，先减免赔 500 USD，每公斤最多 2,000 USD；不退运费';
  equal(claimCompensationText({ ...capped, deductibleMinor: 500, kilogramCapMinor: 2000 }), said);
  equal(claimCompensationText({ ...capped, deductibleMinor: '500', kilogramCapMinor: '2000' }), said);
});

// 例子走的次序就是结算那边的次序：减免赔、乘比例、再比两道上限。次序换一个，同一行规则的例子就和实际赔的对不上。
test('例子：先减免赔再乘比例，两道上限取低的；只有比例的行不举', () => {
  const row = { basis: 'DECLARED_VALUE', ratioBasisPoints: 5000, currency: 'JPY' };
  const example = compensationExample({ ...row, deductibleMinor: 20, parcelCapMinor: 80, kilogramCapMinor: 30 }, scaleOf);
  equal(example, '例如货值 200 JPY、重 2 公斤的一件：减免赔 20 后是 180，赔 50% 是 90，每件最多 80，2 公斤最多 60，所以赔 60 JPY。');
  ok(compensationExample({ ...row, parcelCapMinor: 500 }, scaleOf)?.endsWith('所以赔 100 JPY。'));
  ok(compensationExample({ ...row, deductibleMinor: 900 }, scaleOf)?.endsWith('所以赔 0 JPY。'));
  equal(compensationExample({ basis: 'DECLARED_VALUE', ratioBasisPoints: 10000 }, scaleOf), null);
  equal(compensationExample({ ...row, currency: 'XYZ', parcelCapMinor: 80 }, scaleOf), null);
  equal(compensationExample({ basis: 'NO_GOODS_VALUE', freightRefundBasisPoints: 10000 }, scaleOf), null);
});
