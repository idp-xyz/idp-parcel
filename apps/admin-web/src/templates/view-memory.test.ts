import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { ViewMemory, returnAddress, safeViewText, viewStorage, viewValue } from './view-memory';
import { pageQuery, pageToRestore } from './page-position';

function fixture() {
  const data = new Map<string, string>();
  const storage = {
    getItem(key: string) { return data.get(key) ?? null; },
    setItem(key: string, value: string) { data.set(key, value); },
    removeItem(key: string) { data.delete(key); },
  };
  return { data, storage };
}

test('工作区按标签保存筛选、单选、详情页签、排序和分栏位置，未访问的标签可连续刷新', () => {
  const { storage } = fixture();
  const memory = new ViewMemory(storage);
  const fields = {
    'registry.search': '公司', 'registry.selected': 'SYN-A', 'registry.tab': '变更历史',
    'list.sort': { key: 'code', dir: -1 }, 'list.layout': { ratio: 35, scrollLeft: 41, scrollTop: 175.5 },
    'list.pageSize': 100, 'list.more': true, 'catalogue.bookmark': { query: pageQuery('q=example'), page: 4 },
  };
  for (const [key, current] of Object.entries(fields)) memory.track('one', key, { current, persist: true });
  memory.track('two', 'registry.search', { current: '仓库', persist: true });
  memory.flush();
  const second = new ViewMemory(storage);
  second.retain(['one', 'two']);
  second.flush();
  const third = new ViewMemory(storage);
  for (const [key, value] of Object.entries(fields)) {
    const empty = typeof value === 'object' ? {} : typeof value === 'boolean' ? false : typeof value === 'number' ? 0 : '';
    deepEqual(third.read('one', key, empty, true).current, value);
  }
  equal(third.read('two', 'registry.search', '', true).current, '仓库');
});

test('重置、关闭和退出各有清理范围，退出后 pagehide 不会把原视图写回来', () => {
  const { storage, data } = fixture();
  const memory = new ViewMemory(storage);
  for (const id of ['one', 'two', 'three']) memory.track(id, 'filter', { current: 'SYN', persist: true });
  memory.flush();
  memory.reset('one');
  memory.retain(['one', 'two']);
  memory.flush();
  const restored = new ViewMemory(storage);
  for (const id of ['one', 'three']) equal(restored.read(id, 'filter', '', true).current, '');
  equal(restored.read('two', 'filter', '', true).current, 'SYN');
  restored.signOut();
  restored.flush();
  equal(data.size, 0);
});

test('未声明的内存行、表单结构、批量勾选和疑似敏感文本不会写入会话存储', () => {
  const { storage, data } = fixture();
  const memory = new ViewMemory(storage);
  memory.track('one', 'row', { current: 'SYN-ROW', persist: false });
  for (const current of [{ draft: 'SYN' }, new Set(['SYN']), ['SYN'], 'SYN@example.test', 'SYN-12345678901', 'Bearer SYN']) {
    memory.track('one', 'search', { current, persist: true });
    memory.flush();
    ok(![...data.values()].join('').includes('SYN'));
  }
  equal(memory.read('one', 'row', '', false).current, 'SYN-ROW');
  equal(new ViewMemory(storage).read('one', 'row', '', false).current, '');
  equal(safeViewText('a'.repeat(161)), false);
  equal(safeViewText('a\nb'), false);
});

test('只读形状合规的快照，损坏或无法读取时用初始视图', () => {
  const { storage, data } = fixture();
  const memory = new ViewMemory(storage);
  memory.track('one', 'search', { current: 'SYN', persist: true });
  memory.flush();
  const [key] = data.keys();
  for (const raw of ['{', 'null', '[]', '{"one":{"search":{"row":1}}}', '{"one":{"search":false}}']) {
    data.set(key, raw);
    equal(new ViewMemory(storage).read('one', 'search', '', true).current, '');
  }
  equal(viewValue('x.sort', { dir: 0, key: 'id' }), false);
  equal(viewValue('x.layout', { ratio: 120, scrollLeft: 0, scrollTop: 1 }), false);
  equal(viewValue('x.layout', { ratio: 50, scrollLeft: 0, scrollTop: -1 }), false);
  equal(viewValue('x.pageSize', -1), false);
  equal(viewValue('x.bookmark', { page: Infinity, query: '' }), false);
  equal(viewValue('x.sort', { key: 'id', dir: 1, draft: 'SYN' }), false);
  equal(viewValue('x.filter', { unexpected: 'SYN' }), false);
  // node 环境没有 window。
  const disabled = viewStorage('sessionStorage', 'unavailable');
  disabled.setItem('x', 'y');
  equal(disabled.getItem('x'), null);
});

test('跨账号、跨租户、绑定不明时不读取上一身份的工作区', () => {
  const { storage } = fixture();
  const prop = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { sessionStorage: storage } });
  try {
    const first = viewStorage('sessionStorage', 'company-A.operator-a');
    first.setItem('view', 'SYN');
    for (const other of [null, 'company-B.operator-a', 'company-A.operator-b']) {
      const isolated = viewStorage('sessionStorage', other);
      equal(isolated.getItem('view'), null);
      isolated.removeItem('view');
    }
    equal(first.getItem('view'), 'SYN');
  } finally {
    if (prop) Object.defineProperty(globalThis, 'window', prop);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('非活动标签地址仅保留同页导航与查询，忽略动作、预填及敏感信息', () => {
  equal(returnAddress('one', '#/one?tab=master&token=abc&edit=SYN&q=LE'), '#/one?tab=master&q=LE');
  equal(returnAddress('one', '#/one?q=SY%40example.test'), '#/one');
  equal(returnAddress('one', '#/two?tab=x'), '#/one');
  equal(returnAddress('one', 'https://example.test/'), '#/one');
});

test('同一组查询恢复页码，换条件、改页大小或页码失效时回到首页', () => {
  const query = 'sort=code&q=SYN&pageSize=50';
  const pos = { query: pageQuery(query), page: 4 };
  ok(!pos.query.includes('SYN'));
  equal(pageToRestore(pos, query), 4);
  for (const changed of ['sort=-code&q=SYN&pageSize=50', 'sort=code&q=SYN&pageSize=20', '']) {
    equal(pageToRestore(pos, changed), 1);
  }
  equal(pageToRestore({ ...pos, page: 0 }, query), 1);
});

test('版本化的产品、合同和复合注册号类型可恢复，普通搜索仍不接受这些分隔符', () => {
  for (const key of ['ServiceProductVersionsWorkbench.selectedKey', 'CustomerContractsWorkbench.selectedKey',
    'SupplierAgreementWorkbench.selectedKey', 'PolicyRegisters.PRICE.selectedKey']) {
    ok(viewValue(key, 'SYN-ITEM@v1'));
    ok(viewValue(key, 'SYN-ITEM@1'));
  }
  ok(viewValue('SupplierWorkspace.selectedKey', 'agreement:SYN-ITEM@v1'));
  ok(viewValue('SupplierWorkspace.selectedKey', 'supplier:SYN-ITEM'));
  equal(viewValue('SupplierWorkspace.selectedKey', 'agreement:SYN-ITEM@v1@v2'), false);
  ok(viewValue('RegistrationNumberTypesTab.selectedKey', 'CN\u0000USCC'));
  equal(viewValue('search', 'CN\u0000USCC'), false);
  equal(viewValue('filter.selectedKey', 'a@v1'), false);
  equal(viewValue('TiedDecisions.subject', { scope: 'SYN', mapping: 'SYN-1', draft: 'SYN' }), false);
  ok(viewValue('TiedDecisions.subject', { scope: 'SYN', mapping: 'SYN-1' }));
});

test('个人信息检索页不记 q，其他页可以恢复业务页签和阶段', () => {
  for (const tab of ['operator-access', 'business-parties', 'warehouse-outbound']) {
    equal(returnAddress(tab, '#/' + tab + '?q=SYN&tab=list'), '#/' + tab + '?tab=list');
  }
  equal(returnAddress('claims-recovery', '#/claims-recovery?stage=OPEN'), '#/claims-recovery?stage=OPEN');
});

test('浏览器存储满时保留先前保存的视图', () => {
  const { storage } = fixture();
  storage.setItem('saved:one', 'SYN');
  const prop = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
    ...storage, setItem() { throw new Error('QuotaExceeded'); },
  } } });
  try {
    const store = viewStorage('localStorage', 'one');
    store.setItem('saved', 'new');
    equal(store.getItem('saved'), 'SYN');
  } finally {
    if (prop) Object.defineProperty(globalThis, 'window', prop);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('供应商协议筛选与排序随视图恢复，草稿和归档索引不混入筛选条件', () => {
  const filters = { company: 'SYN', supplier: 'SYN-A', service: 'WAREHOUSING', state: '即将到期', pricing: '', from: '', to: '', evidence: '' };
  ok(viewValue('supplier-agreements.filter', filters));
  ok(viewValue('supplier-agreements.sort', {key:'updated',dir:-1}));
  equal(viewValue('supplier-agreements.filter', {...filters,libraryIndex:'SYN'}), false);
  equal(viewValue('supplier-agreements.filter', {...filters,service:['SYN']}), false);
});
