import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { migrateServiceAreasHash, networkHash, networkPlainHash, networkShowOf } from './network-address';

// Covers: 服务区域并进网络页以后，旧地址连检索词一起改到「服务区域」那种看法；别的地址不动。
test('服务区域的旧地址改到网络页', () => {
  equal(migrateServiceAreasHash('#/service-areas'), '#/network-catalog?show=areas');
  equal(migrateServiceAreasHash('#/service-areas?q=SYN%20A'), '#/network-catalog?show=areas&q=SYN%20A');
  equal(migrateServiceAreasHash('#/service-areas-x'), '#/service-areas-x');
  equal(migrateServiceAreasHash('#/network-catalog'), '#/network-catalog');
});

// Covers: 带看法的链接认得出，认不出的看法不算；落好以后看法那一格去掉，检索词留着。
test('地址上的看法', () => {
  equal(networkShowOf(networkHash('nodes')), 'nodes');
  equal(networkShowOf('#/network-catalog?show=other'), null);
  equal(networkShowOf('#/network-catalog'), null);
  equal(networkPlainHash('#/network-catalog?show=areas&q=x'), '#/network-catalog?q=x');
});
