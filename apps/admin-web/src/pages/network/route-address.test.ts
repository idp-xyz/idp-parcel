import { equal } from 'node:assert/strict';
import { test } from 'node:test';
import { routeHash } from './route-address';

test('平常的看法不写进地址，别的几样按需带上', () => {
  equal(routeHash(), '#/route-plans');
  equal(routeHash({ show: 'parcels' }), '#/route-plans');
  equal(routeHash({ show: 'history', keyword: 'SYN-PARCEL-1' }), '#/route-plans?show=history&q=SYN-PARCEL-1');
  equal(routeHash({ task: 'choice' }), '#/route-plans?task=choice');
  equal(routeHash({ parcel: 'DPCL-SYN-1' }), '#/route-plans?parcel=DPCL-SYN-1');
});
