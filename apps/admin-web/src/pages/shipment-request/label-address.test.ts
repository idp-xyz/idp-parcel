import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { labelHash, migrateLabelHash } from './label-address';

test('平常的看法不写进地址，别的几样按需带上', () => {
  equal(labelHash(), '#/label-transactions');
  equal(labelHash({ show: 'labels' }), '#/label-transactions');
  equal(labelHash({ task: 'unlabelled' }), '#/label-transactions?task=unlabelled');
  equal(labelHash({ show: 'channels', keyword: 'SYN-SCOPE' }), '#/label-transactions?show=channels&q=SYN-SCOPE');
  equal(labelHash({ shipment: 'SHR-SYN-1' }), '#/label-transactions?shipment=SHR-SYN-1');
});

test('渠道择优页的旧地址：带着决定号的打开那一次比价，别的落在「渠道怎么选」；别的页原样', () => {
  equal(migrateLabelHash('#/channel-selection-decisions'), '#/label-transactions?show=channels');
  equal(migrateLabelHash('#/channel-selection-decisions?q=CSDN-1'), '#/label-transactions?decision=CSDN-1');
  equal(migrateLabelHash('#/channel-selection-decisions/x'), '#/label-transactions?show=channels');
  equal(migrateLabelHash('#/label-transactions?q=1'), '#/label-transactions?q=1');
  equal(migrateLabelHash(''), '');
});
