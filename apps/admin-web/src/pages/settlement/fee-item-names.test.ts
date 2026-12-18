import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { feeItemLabel, feeItemNamesFromAnswer, feeItemWithCode } from './fee-item-names';

test('费用项目按目录上的名称显示；没起名、目录之外的编码与目录读不回时都显示编码本身', () => {
  const names = feeItemNamesFromAnswer({
    kind: 'outcome',
    status: 200,
    body: {
      outcome: 'FEE_ITEMS_LISTED',
      items: [
        { feeItem: 'IDP-FEE-FREIGHT', name: '运费', revision: 2, registeredAt: '2026-12-18T02:00:00Z' },
        { feeItem: 'IDP-FEE-CUSTOMS', revision: 1, registeredAt: '2026-12-18T02:00:00Z' },
      ],
    },
  });
  if (names === null) throw new Error('读回了却没有名表');
  equal(feeItemLabel('IDP-FEE-FREIGHT', names), '运费');
  equal(feeItemLabel('IDP-FEE-CUSTOMS', names), 'IDP-FEE-CUSTOMS');
  equal(feeItemLabel('SYN-FEE-ITEM-FREIGHT-01', names), 'SYN-FEE-ITEM-FREIGHT-01');
  equal(feeItemWithCode('IDP-FEE-FREIGHT', names), '运费（IDP-FEE-FREIGHT）');
  equal(feeItemWithCode('IDP-FEE-CUSTOMS', names), 'IDP-FEE-CUSTOMS');
  equal(feeItemNamesFromAnswer({ kind: 'transport', message: '断网' }), null);
});
