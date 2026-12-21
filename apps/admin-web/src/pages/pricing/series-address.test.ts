import { test } from 'node:test';
import { equal } from 'node:assert/strict';
import { seriesTabHash, seriesTabOf } from './series-address';

// Covers: 没写签或写了不认得的签都落在现行数值；换签保留检索词；取缺省签时不写进地址。
test('签写在地址里，缺省是现行数值', () => {
  equal(seriesTabOf('#/reference-series'), 'values');
  equal(seriesTabOf('#/reference-series?tab=nope'), 'values');
  equal(seriesTabOf(seriesTabHash('#/reference-series?q=SYN-FX', 'versions')), 'versions');
  equal(seriesTabHash('#/reference-series?q=SYN-FX&tab=versions', 'values'), '#/reference-series?q=SYN-FX');
});
