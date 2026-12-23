import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import {
  serviceProductDeliveryAbsentNote,
  serviceProductFollowOn,
  serviceProductFormAbsent,
} from './service-product-readiness';

test('形态缺席才算未登记，不把空串当成一种形态', () => {
  equal(serviceProductFormAbsent(undefined), true);
  equal(serviceProductFormAbsent(''), true);
  equal(serviceProductFormAbsent('  '), true);
  equal(serviceProductFormAbsent('NETWORK_SERVICE'), false);
});

test('没写交付条件说的是后果，接着去的那一册不报条数', () => {
  equal(serviceProductDeliveryAbsentNote.includes('不约定末端交付'), true);
  equal(serviceProductFollowOn.hash, '#/party-contracts');
});
