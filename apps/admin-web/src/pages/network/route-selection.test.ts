import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { routeSelectionFacts, versionedCodeText } from './route-selection';

test('定出路线且委托带产品的一行，说出服务产品、选中的线路与排序策略', () => {
  deepEqual(
    routeSelectionFacts({
      serviceProduct: 'SYN-PROD-CN-SG-FBA',
      selectedLine: 'SYN-LINE-CN-SG-FBA-01@1',
      routeStrategy: 'SYN-RS-CN-SG-01@2',
    }),
    [
      { label: '服务产品', value: 'SYN-PROD-CN-SG-FBA' },
      { label: '选中的线路', value: 'SYN-LINE-CN-SG-FBA-01（第 1 版）' },
      { label: '排序策略', value: 'SYN-RS-CN-SG-01（第 2 版）' },
    ],
  );
});

test('委托没带产品的不出产品一格；没定出路线的只剩产品', () => {
  deepEqual(
    routeSelectionFacts({ selectedLine: 'SYN-LINE-CN-SG-01@1', routeStrategy: 'SYN-RS-CN-SG-01@2' }).map((fact) => fact.label),
    ['选中的线路', '排序策略'],
  );
  deepEqual(routeSelectionFacts({ serviceProduct: 'SYN-PROD-CN-SG-FBA' }), [{ label: '服务产品', value: 'SYN-PROD-CN-SG-FBA' }]);
  deepEqual(routeSelectionFacts({}), []);
});

test('不是「编码@版本」拼法的引用原样交回', () => {
  equal(versionedCodeText('SYN-CAND-1'), 'SYN-CAND-1');
  equal(versionedCodeText('SYN-LINE-1@'), 'SYN-LINE-1@');
  equal(versionedCodeText('SYN-CAND@north'), 'SYN-CAND@north');
  equal(versionedCodeText('SYN-LINE-1@12'), 'SYN-LINE-1（第 12 版）');
});
