import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type {
  BusinessPartyContactRecord,
  BusinessPartyRecord,
  ChannelAccountUseRecord,
  CustomerAccountRecord,
  CustomerContractRecord,
  GroupLegalEntityRecord,
  LegalEntityContactRecord,
  PartyRelationshipRecord,
  ResolutionKeyRecord,
  SupplierAgreementRecord,
} from './api';
import { emptyDirectoryFilters } from './party-directory';
import {
  bookOf,
  cooperateIssue,
  deliveringRole,
  dimensionsOf,
  dimensionsText,
  foundPeople,
  gridStep,
  groupKeys,
  groupLabel,
  groupReady,
  isTask,
  lacksAccount,
  leadOf,
  linkPill,
  matrixOf,
  missingOf,
  narrowed,
  noFilter,
  peopleFor,
  placeDimension,
  readyText,
  roleCounts,
  shownOf,
  stepsOf,
  tasksOf,
  treeRows,
  treeStep,
  unitOf,
  untilText,
  verdictOf,
  type Filter,
  type Records,
  type Row,
} from './party-network';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2025-01-01T00:00:00Z';
const later = '2026-06-01T00:00:00Z';
const party = (partyId: string, more: Partial<BusinessPartyRecord> = {}, directory: Record<string, unknown> = {}) =>
  ({
    partyId,
    partyName: partyId + ' 合成单位',
    effectiveFrom: since,
    registeredAt: since,
    status: 'EFFECTIVE',
    categories: [],
    serviceCategories: [],
    contactCount: 1,
    directory: { commonName: partyId, issues: [], numbers: [], companyIds: [], ...directory },
    ...more,
  }) as unknown as BusinessPartyRecord;
const entity = (legalEntityId: string, partyId: string, more: Partial<GroupLegalEntityRecord> = {}) =>
  ({ legalEntityId, partyId, partyName: partyId + ' 合成单位', status: 'EFFECTIVE', effectiveFrom: since, ...more }) as GroupLegalEntityRecord;
const relation = (relationshipId: string, holderId: string, counterpartyId: string, role: string, more: Partial<PartyRelationshipRecord> = {}) =>
  ({ relationshipId, holderId, counterpartyId, role, status: 'EFFECTIVE', category: 'DIRECT', scope: '合成范围 ' + relationshipId, basis: 'SYN-DOC', effectiveStartsAt: since, registeredAt: since, ...more }) as PartyRelationshipRecord;
const account = (accountId: string, customerPartyId: string, more: Partial<CustomerAccountRecord> = {}) => ({ accountId, customerPartyId, status: 'EFFECTIVE', effectiveFrom: since, ...more }) as CustomerAccountRecord;
const contract = (objectId: string, customerAccountId: string, more: Partial<CustomerContractRecord> = {}) => ({ objectId, version: '1', customerAccountId, status: 'EFFECTIVE', effectiveStartsAt: since, ...more }) as CustomerContractRecord;
const key = (customerAccountId: string, legalEntity: string) => ({ customerAccountId, currentVersion: 1, versions: [{ version: 1, legalEntity }] }) as unknown as ResolutionKeyRecord;
const agreement = (objectId: string, supplier: string, more: Partial<SupplierAgreementRecord> = {}) => ({ objectId, version: '1', supplier, status: 'EFFECTIVE', effectiveStartsAt: since, publishedAt: since, ...more }) as SupplierAgreementRecord;
const person = (name: string, more: Partial<LegalEntityContactRecord> = {}) => ({ name, purposes: [], primaryFor: [], socialAccounts: [], ...more }) as unknown as LegalEntityContactRecord;
const contacts = (partyId: string, ...people: LegalEntityContactRecord[]) => ({ partyId, profileRevision: 1, names: [], contacts: people }) as unknown as BusinessPartyContactRecord;

/**
 * 两家我方公司 P1、P2。客户 CU1 和两家都合作、还没开账户；CU2 五步齐了，由 DE1 代送；供应商 SU1 的协议快到期，SU2 没有协议；
 * HO1 是渠道账号持有方；NO1 什么都没有；NEW 还没生效；OFF 已停用却还有合作；EX1 以前合作过；GH1 只在合作里被提到；
 * CU1 与 SU1 之间有一段历史外部关系；P2 是 P1 的供应商。
 */
const records = (more: Partial<Records> = {}): Records => ({
  parties: [
    party('P1'),
    party('P2'),
    party('CU1', {}, { city: '合成甲市', country: 'CN', numbers: ['SYN-REG-1'] }),
    party('CU2', { serviceCategories: [] }, { city: '合成乙市' }),
    party('SU1', { serviceCategories: ['WAREHOUSING'] }),
    party('SU2', { contactCount: 0 }, { issues: ['MISSING'] }),
    party('HO1'),
    party('DE1'),
    party('NO1'),
    party('NEW', { status: 'REGISTERED', effectiveFrom: later }),
    party('OFF', { status: 'DEACTIVATED', deactivatedAt: since }),
    party('EX1'),
  ],
  entities: [entity('LE1', 'P1'), entity('LE2', 'P2')],
  relations: [
    relation('R1', 'CU1', 'P1', 'CUSTOMER'),
    relation('R2', 'CU1', 'P2', 'CUSTOMER', { status: 'CANDIDATE' }),
    relation('R3', 'CU2', 'P1', 'CUSTOMER'),
    relation('R4', 'SU1', 'P1', 'SUPPLIER'),
    relation('R5', 'SU2', 'P1', 'SUPPLIER'),
    relation('R6', 'HO1', 'P2', 'ACCOUNT_HOLDER'),
    relation('R7', 'NEW', 'P1', 'CUSTOMER'),
    relation('R8', 'OFF', 'P1', 'SUPPLIER'),
    relation('R9', 'EX1', 'P1', 'CUSTOMER', { status: 'REVOKED', endedAt: since }),
    relation('R10', 'GH1', 'P2', 'SUPPLIER', { holderName: undefined }),
    relation('R11', 'CU1', 'SU1', 'CUSTOMER', { category: 'LEGACY' }),
    relation('R12', 'P2', 'P1', 'SUPPLIER', { category: 'INTERNAL' }),
    relation('R13', 'P1', 'SU1', 'CUSTOMER'),
    relation('D1', 'DE1', 'CU2', deliveringRole, { category: 'DELIVERY', scope: 'customerAccount=ACC-2&node=SYN-N1', status: 'CANDIDATE' }),
  ],
  accounts: [account('ACC-2', 'CU2'), account('ACC-OLD', 'CU1', { status: 'DEACTIVATED' })],
  contracts: [contract('CC-1', 'ACC-2')],
  keys: [key('ACC-2', 'LE1')],
  agreements: [agreement('SA-1', 'SU1', { effectiveEndsAt: '2026-03-10T00:00:00Z' })],
  uses: [],
  contacts: [
    contacts('CU1', person('甲一', { purposes: ['FINANCE'], phone: '+86 10 0000 0001' }), person('甲二', { purposes: ['GENERAL', 'FINANCE'], primaryFor: ['FINANCE'], email: 'jia2@syn.example' })),
    contacts('SU1', person('乙一')),
  ],
  ...more,
});
const book = bookOf(records(), now);
const unit = (id: string, from = book) => unitOf(from, id)!;
const filter = (more: Partial<Filter> = {}): Filter => ({ ...noFilter, ...more });
const listed = (more: Partial<Filter> = {}) => shownOf(book, filter(more)).units.map((s) => s.unit.id);
const rowsOf = (more: Partial<Filter> = {}, order = dimensionsOf(''), closed: string[] = []) => treeRows(book, shownOf(book, filter(more)), filter(more), order, new Set(closed));
const outline = (rows: readonly Row[]) =>
  rows.map((r) => '  '.repeat(r.level) + (r.kind === 'group' ? groupLabel(book, r) : r.kind === 'unit' ? r.unit.id : r.kind === 'link' ? r.link.id : '（空）'));

// Covers: 客户五步、供应商三步、持有方三步各看各的册；前一步没办，后一步是「还没轮到」不是「没办」；停用与查不到的单位没有步骤。
test('每家单位走到哪一步', () => {
  const states = (id: string) => stepsOf(book, unit(id)).map((s) => s.key + ':' + s.state);
  deepEqual(states('CU1'), ['profile:ready', 'cooperation:ready', 'account:missing', 'contract:later', 'basis:later']);
  deepEqual(states('CU2'), ['profile:ready', 'cooperation:ready', 'account:ready', 'contract:ready', 'basis:ready']);
  deepEqual(states('SU1'), ['profile:ready', 'cooperation:ready', 'agreement:ready']);
  deepEqual(states('SU2'), ['profile:ready', 'cooperation:ready', 'agreement:missing']);
  deepEqual(states('HO1'), ['profile:ready', 'cooperation:ready', 'authorised:missing']);
  deepEqual(states('NO1'), ['profile:ready', 'cooperation:missing']);
  deepEqual(states('DE1'), ['profile:ready', 'cooperation:ready']);
  deepEqual(states('NEW'), ['profile:ready', 'cooperation:ready', 'account:later', 'contract:later', 'basis:later']);
  deepEqual([states('OFF'), states('GH1')], [[], []]);
  equal(stepsOf(book, unit('CU2')).slice(-1)[0].text, '由 P1 接单');
  equal(stepsOf(book, unit('SU2'))[0].warn, '资料待补');

  const says = Object.fromEntries(['CU1', 'CU2', 'SU1', 'SU2', 'HO1', 'NO1', 'DE1', 'EX1', 'OFF', 'GH1', 'P2'].map((id) => [id, readyText(book, unit(id)).text]));
  deepEqual(says, {
    CU1: '还没开客户账户',
    CU2: '开户办齐了',
    SU1: '协议 1 份快到期',
    SU2: '还没签供应商协议',
    HO1: '还没登账号使用授权',
    NO1: '还没建立合作',
    DE1: '可以代送',
    EX1: '合作已结束',
    OFF: '还有合作没结束',
    GH1: '先登记这家单位',
    P2: '已建立合作',
  });
});

// Covers: 某一册没读到时那几步答「读不到」，不催人去办，也不算办齐。
test('没读到的册不当成没办', () => {
  const partial = bookOf(records({ accounts: null, agreements: null, uses: null }), now);
  const at = (id: string, key: string) => stepsOf(partial, unit(id, partial)).find((s) => s.key === key)?.state;
  deepEqual([at('CU1', 'account'), at('SU2', 'agreement'), at('HO1', 'authorised')], ['unread', 'unread', 'unread']);
  equal(readyText(partial, unit('CU1', partial)).text, '有几步读不到');
  deepEqual(
    tasksOf(partial, '').map((t) => t.task),
    ['confirm', 'delivery', 'cooperation', 'coming', 'incomplete', 'nameless', 'orphan'],
  );
});

// Covers: 待办只数该办的；选了一家公司时只数和它合作的那几家，代送授权不归哪家公司。
test('要办的事按家或按段数', () => {
  deepEqual(
    tasksOf(book, '').map((t) => t.text),
    ['1 段合作待确认', '1 条代送授权待确认', '1 家还没开客户账户', '1 家还没建立合作', '1 家没有在用的供应商协议', '1 家的渠道账号还没登使用授权', '1 家单位尚未生效', '1 家资料待补', '1 段合作查不到单位名称', '1 家已停用，还有合作或账户没结束'],
  );
  deepEqual(
    tasksOf(book, 'P2').map((t) => t.task),
    ['confirm', 'account', 'authorised', 'nameless'],
  );
  ok(isTask('account') && !isTask('SYN'));
});

// Covers: 选了一家公司时，和它只剩结束了的合作的单位不数——点进去看不到它；名录里查不到的那家也只数没结束的几段；历史外部关系
// 两头都查不到时算一段。
test('待办数的就是点进去看得到的', () => {
  const ended = { status: 'REVOKED', endedAt: since } as const;
  const b = bookOf(
    records({
      relations: [
        relation('R1', 'CU1', 'P1', 'CUSTOMER', ended),
        relation('R2', 'CU1', 'P2', 'CUSTOMER'),
        relation('R3', 'GH1', 'P1', 'SUPPLIER', ended),
        relation('R4', 'GH1', 'P2', 'SUPPLIER'),
        relation('R5', 'GH2', 'GH3', 'CUSTOMER', { category: 'LEGACY' }),
        relation('R6', 'GH2', 'GH3', 'CUSTOMER', { category: 'LEGACY', ...ended }),
      ],
      accounts: [],
    }),
    now,
  );
  const count = (companyId: string) => Object.fromEntries(tasksOf(b, companyId).map((t) => [t.task, t.text]));
  deepEqual([count('P1').account, count('P1').nameless], [undefined, undefined]);
  deepEqual([count('P2').account, count('P2').nameless], ['1 家还没开客户账户', '1 段合作查不到单位名称']);
  equal(count('').nameless, '2 段合作查不到单位名称');
  for (const companyId of ['', 'P1', 'P2'])
    for (const { task } of tasksOf(b, companyId)) {
      const shown = shownOf(b, filter({ companyId, task }));
      ok(shown.units.length + shown.links.length, `${companyId} ${task} 点进去是空的`);
    }
});

// Covers: 协议与合同只看还在用的版本：截止、退役、终止都不改到期日，不能只看到期日；换过版的算一份。旧版没有显式收尾就还在用，哪怕
// 后来出过的新版已经结束；已经续好的不再说快到期。
test('协议与合同只数还在用的', () => {
  const says = (more: Partial<Records>, id: string, step: string) => {
    const b = bookOf(records(more), now);
    const found = stepsOf(b, unit(id, b)).find((s) => s.key === step)!;
    return [found.state, found.text];
  };
  const past = '2026-02-01T00:00:00Z';
  const soon = '2026-03-10T00:00:00Z';
  const su = (...agreements: SupplierAgreementRecord[]) => says({ agreements }, 'SU1', 'agreement');
  deepEqual(su(agreement('SA-1', 'SU1')), ['ready', '1 份在用']);
  for (const over of [{ effectiveEndsAt: past }, { selectionEndsAt: past }, { retiredAt: past }, { events: [{ action: 'TERMINATED', actor: 'SYN', at: past }] }] as Partial<SupplierAgreementRecord>[])
    equal(su(agreement('SA-1', 'SU1', over))[0], 'missing');
  deepEqual(su(agreement('SA-1', 'SU1'), agreement('SA-1', 'SU1', { version: '2', effectiveStartsAt: '2026-01-01T00:00:00Z', effectiveEndsAt: past })), ['ready', '1 份在用']);
  deepEqual(su(agreement('SA-1', 'SU1', { effectiveEndsAt: soon })), ['ready', '1 份在用，1 份快到期']);
  deepEqual(su(agreement('SA-1', 'SU1', { effectiveEndsAt: soon }), agreement('SA-1', 'SU1', { version: '2', effectiveStartsAt: soon })), ['ready', '1 份在用']);

  const cu = (...contracts: CustomerContractRecord[]) => says({ contracts }, 'CU2', 'contract');
  deepEqual(cu(contract('CC-1', 'ACC-2'), contract('CC-1', 'ACC-2', { version: '2' })), ['ready', '已签 1 份']);
  deepEqual(cu(contract('CC-1', 'ACC-2'), contract('CC-2', 'ACC-2')), ['ready', '已签 2 份']);
  for (const over of [{ effectiveEndsAt: past }, { selectionEndsAt: past }, { retiredAt: past }]) equal(cu(contract('CC-1', 'ACC-2', over))[0], 'missing');
});

// Covers: 开客户账户的入口与「走到哪一步」同一个判法：没生效、停用、查不到名称、已有账户、不是客户、账户册没读到的都不给开。
test('能替谁开客户账户', () => {
  const able = (b: typeof book) => b.units.filter((u) => lacksAccount(b, u)).map((u) => u.id);
  deepEqual(able(book), ['CU1']);
  deepEqual(able(bookOf(records({ accounts: null }), now)), []);
});

// Covers: 单位停用以后，待确认的那一段没生效过：不催人去确认，也不算还没结束；没停用的账户照样算。
test('停用的单位只追还没结束的', () => {
  const at = (more: Partial<Records>) => {
    const b = bookOf(records({ parties: [party('P1'), party('OFF', { status: 'DEACTIVATED', deactivatedAt: since })], entities: [entity('LE1', 'P1')], agreements: [], contacts: [], ...more }), now);
    return [readyText(b, unit('OFF', b)).text, tasksOf(b, '').map((t) => t.task)];
  };
  const waiting = relation('R1', 'OFF', 'P1', 'CUSTOMER', { status: 'CANDIDATE' });
  deepEqual(at({ relations: [waiting] }), ['2025-01-01 停用', []]);
  deepEqual(at({ relations: [waiting, relation('R2', 'OFF', 'P1', 'SUPPLIER', { effectiveStartsAt: later })] }), ['还有合作没结束', ['orphan']]);
  deepEqual(at({ relations: [waiting], accounts: [account('ACC-9', 'OFF')] }), ['还有账户没停用', ['orphan']]);
  // 代送授权同理：代送的那家停用了，就不再催人确认。
  deepEqual(at({ relations: [relation('D9', 'OFF', 'CU9', deliveringRole, { status: 'CANDIDATE', category: 'DELIVERY' })], parties: [party('P1'), party('CU9'), party('OFF', { status: 'DEACTIVATED', deactivatedAt: since })] })[1], ['cooperation']);
});

// Covers: 平时不列我方公司，有内部合作时才占一行；角色、合作状态、公司三个条件落在同一段合作上；结束了的要显式放出来；
// 检索的几个词可以分别落在单位和它的联系人上，电话不带空格与加号照样找得到。
test('筛选落在同一段合作上', () => {
  deepEqual(listed(), ['CU1', 'CU2', 'DE1', 'EX1', 'GH1', 'HO1', 'NEW', 'NO1', 'OFF', 'P2', 'SU1', 'SU2']);
  deepEqual(listed({ type: 'CUSTOMER', companyId: 'P2' }), ['CU1']);
  deepEqual(listed({ companyId: 'P1', task: 'confirm' }), []);
  deepEqual(listed({ task: 'confirm' }), ['CU1']);
  deepEqual(listed({ type: '~CUSTOMER' }), ['SU1']);
  deepEqual(listed({ type: 'OURS' }), ['P1', 'P2']);
  deepEqual(listed({ type: 'NONE' }), ['DE1', 'EX1', 'NO1']);
  deepEqual(listed({ status: 'REGISTERED' }), ['NEW']);
  deepEqual(listed({ service: 'WAREHOUSING' }), ['SU1']);
  deepEqual(listed({ extra: { ...emptyDirectoryFilters, hasContact: 'false' } }), ['SU2']);
  deepEqual(listed({ extra: { ...emptyDirectoryFilters, relationship: 'ENDED' } }), ['EX1']);
  deepEqual(listed({ extra: { ...emptyDirectoryFilters, relationship: 'NONE' } }), ['DE1', 'NO1']);
  deepEqual(listed({ type: 'CUSTOMER', companyId: 'P1', ended: true }), ['CU1', 'CU2', 'EX1', 'NEW']);
  deepEqual([listed({ phrase: 'syn-reg-1' }), listed({ phrase: 'CU1 甲二' }), listed({ phrase: '861000000001' }), listed({ phrase: 'acc-2' }), listed({ phrase: 'CU1 乙一' })], [['CU1'], ['CU1'], ['CU1'], ['CU2'], []]);
  equal(shownOf(book, filter({ phrase: 'SYN-N1' })).links.map((l) => l.id).join(), 'D1');
  equal(narrowed(filter()) || !narrowed(filter({ extra: { ...emptyDirectoryFilters, hasContact: 'true' } })), false);
});

// Covers: 默认按我方公司、角色分；没有在用合作的各归一组排在后面；代送授权与历史外部关系各成一组；最外一层的「第几个、共几个」
// 连后面这几组一起数。
test('层级的分组与次序', () => {
  deepEqual(outline(rowsOf()), [
    'P1 合成单位',
    '  客户',
    '    CU1',
    '    CU2',
    '    NEW',
    '  供应商',
    '    OFF',
    '    P2',
    '    SU1',
    '    SU2',
    '  我方作客户',
    '    SU1',
    'P2 合成单位',
    '  客户',
    '    CU1',
    '  供应商',
    '    GH1',
    '  渠道账号持有方',
    '    HO1',
    '还没建立合作',
    '  NO1',
    '合作已结束',
    '  EX1',
    '只替客户送货',
    '  DE1',
    '代送授权',
    '  D1',
    '历史外部关系',
    '  R11',
  ]);
  for (const order of [dimensionsOf(''), ['stage'] as const, []]) {
    const top = rowsOf({}, [...order]).filter((r) => r.level === 0);
    deepEqual(
      top.map((r) => [r.position, r.siblings, r.last]),
      top.map((_, i) => [i + 1, top.length, i === top.length - 1]),
    );
  }
});

// Covers: 收起的组不出下面的行；「全部收起」用的键覆盖每一层；平铺时没有合作的单位照样在名单里；按准备情况分时先列差得最早的。
test('收起、平铺与别的分法', () => {
  const keys = groupKeys(rowsOf());
  deepEqual(outline(rowsOf({}, dimensionsOf(''), keys)), ['P1 合成单位', 'P2 合成单位', '还没建立合作', '合作已结束', '只替客户送货', '代送授权', '历史外部关系']);
  deepEqual(
    rowsOf({}, []).flatMap((r) => (r.kind === 'unit' ? [r.unit.id] : [])),
    listed(),
  );
  deepEqual(
    rowsOf({ type: 'SUPPLIER' }, ['stage']).flatMap((r) => (r.kind === 'group' ? [groupLabel(book, r)] : [])),
    ['还没签供应商协议', '都办齐了', '已停用'],
  );
  const cities = rowsOf({ type: 'CUSTOMER' }, ['city']).flatMap((r) => (r.kind === 'group' ? [groupLabel(book, r)] : []));
  deepEqual([cities.length, cities.slice(-1)[0]], [3, '没有登记']);
});

// Covers: 一家单位都没有的公司也占一行（它是拖放的落点），筛选时不摆。
test('还没有往来单位的公司也列出来', () => {
  const empty = bookOf(records({ relations: [], entities: [entity('LE1', 'P1'), entity('LE2', 'P2', { status: 'DEACTIVATED' })] }), now);
  const at = (more: Partial<Filter>) => treeRows(empty, shownOf(empty, filter(more)), filter(more), ['company'], new Set()).map((r) => r.kind + ':' + (r.kind === 'group' ? r.id : r.companyId));
  deepEqual(at({}).slice(0, 2), ['group:P1', 'bare:P1']);
  equal(at({}).includes('group:P2'), false);
  equal(at({ phrase: 'CU1' }).includes('group:P1'), false);
});

// Covers: 分组那一行的结论：只差同一件事就说那件事，差几样只报家数，读不到时不说办齐。
test('分组的结论与角色家数', () => {
  equal(groupReady(book, [unit('CU1')]), '1 家还没开客户账户');
  equal(groupReady(book, [unit('CU1'), unit('SU2')]), '2 家还有事要办');
  equal(groupReady(book, [unit('CU2'), unit('SU1')]), '都办齐了');
  equal(groupReady(book, [unit('OFF')]), '');
  equal(roleCounts([...book.relations.values()].flat().filter((r) => r.companyId === 'P1')), '客户 3 · 供应商 4 · 我方作客户 1');
});

// Covers: 层级里的方向键：右展开或进下一层，左收起或回上一层，翻页与首末；没有光标时先落在头一行。
test('层级的方向键', () => {
  const rows = rowsOf();
  const step = (from: string | null, press: string, list: readonly Row[] = rows) => {
    const to = treeStep(list, from, press, 5);
    return to === null ? null : 'focus' in to ? 'to ' + to.focus : 'toggle ' + to.toggle.key;
  };
  const [first, second, third] = rows.map((r) => r.key);
  equal(step(null, 'ArrowDown'), 'to ' + first);
  equal(step(first, 'ArrowDown'), 'to ' + second);
  equal(step(first, 'ArrowUp'), 'to ' + first);
  equal(step(first, 'ArrowRight'), 'to ' + second);
  equal(step(third, 'ArrowLeft'), 'to ' + second);
  equal(step(first, 'ArrowLeft'), 'toggle ' + first);
  equal(step(first, 'ArrowRight', rowsOf({}, dimensionsOf(''), [first])), 'toggle ' + first);
  equal(step(third, 'ArrowRight'), null);
  equal(step(first, 'PageDown'), 'to ' + rows[5].key);
  equal(step(third, 'End'), 'to ' + rows.slice(-1)[0].key);
  equal(step(third, 'x'), null);
});

// Covers: 合作矩阵一行一家、一列一家公司；选了公司照样列出还没和它合作的单位；分组按角色，没有合作的排后面。
test('合作矩阵', () => {
  const all = matrixOf(book, filter());
  deepEqual(
    all.columns.map((c) => c.id),
    ['P1', 'P2'],
  );
  deepEqual(
    all.groups.map((g) => g.label + '：' + g.rows.map((r) => r.unit.id).join('、')),
    ['客户：CU1、CU2、NEW', '供应商：GH1、OFF、P2、SU1、SU2', '渠道账号持有方：HO1', '还没建立合作：NO1', '合作已结束：EX1', '只替客户送货：DE1'],
  );
  const cu1 = all.groups[0].rows[0];
  deepEqual(
    cu1.cells.map((c) => c.id + ' ' + c.relations.map((r) => r.id).join()),
    ['CU1|P1 R1', 'CU1|P2 R2'],
  );
  const one = matrixOf(book, filter({ companyId: 'P2' }));
  deepEqual([one.columns.map((c) => c.id), one.groups.flatMap((g) => g.rows).some((r) => r.unit.id === 'CU2')], [['P2'], true]);

  const ids = all.groups.flatMap((g) => g.rows.map((r) => r.cells.map((c) => c.id)));
  deepEqual([gridStep(ids, null, 'ArrowDown'), gridStep(ids, 'CU1|P1', 'ArrowRight'), gridStep(ids, 'CU1|P2', 'ArrowRight'), gridStep(ids, 'CU1|P2', 'ArrowDown'), gridStep(ids, 'CU1|P1', 'Enter'), gridStep(ids, 'CU2|P2', 'Home'), gridStep(ids, 'CU1|P2', 'End')?.split('|')[1], gridStep(ids, 'CU1|P1', 'PageDown', 1)], ['CU1|P1', 'CU1|P2', 'CU1|P2', 'CU2|P2', null, ids[0][1], 'P2', 'CU2|P1']);
});

// Covers: 拖到别的公司照原来的角色建立，拖到某个角色下按那个角色；放回原处不算；停用的、名录里查不到的、已经是这个角色的都说明为什么不行。
test('拖放与建立合作的判定', () => {
  const drop = (id: string, from: string, role: string, companyId: string, onto?: string) => verdictOf(book, { id, from, role }, { companyId, role: onto });
  deepEqual(drop('SU1', 'P1', 'SUPPLIER', 'P2'), { tone: 'go', text: '和 P2 建立合作，作供应商', parties: { unitId: 'SU1', companyId: 'P2', role: 'SUPPLIER' } });
  equal(drop('SU1', 'P1', 'SUPPLIER', 'P1'), null);
  deepEqual(drop('SU1', 'P1', 'SUPPLIER', 'P1', 'CARRIER_AGENT')?.text, '再登记一个角色：P1 的承运商代理');
  deepEqual(drop('CU1', '', '', 'P1')?.text, 'CU1 已经是 P1 的客户');
  deepEqual(drop('OFF', 'P1', 'SUPPLIER', 'P2'), { tone: 'no', text: 'OFF 已停用，不能再登记合作' });
  equal(drop('GH1', 'P2', 'SUPPLIER', 'P1')?.tone, 'no');
  equal(drop('NO1', '', '', 'P1')?.text, '和 P1 建立合作');
  equal(drop('P2', 'P1', 'SUPPLIER', 'P2'), null);
  equal(drop('NO1', '', '', 'SYN-NOWHERE')?.tone, 'no');
  equal(cooperateIssue(book, { unitId: 'P1', companyId: 'P1' }), '不能和自己合作');
  equal(cooperateIssue(book, { companyId: 'P1' }), '');
});

// Covers: 通讯录按职能找人：主要的排前面，没标用途的算日常联系；检索落在人身上才点亮那一位。
test('按职能找联系人', () => {
  const cu1 = unit('CU1');
  deepEqual(
    peopleFor(cu1, 'FINANCE').map((p) => p.record.name),
    ['甲二', '甲一'],
  );
  deepEqual([leadOf(cu1)?.record.name, leadOf(unit('SU1'))?.record.name, leadOf(unit('NO1'))], ['甲二', '乙一', undefined]);
  deepEqual([...foundPeople(book, cu1, 'cu1 甲一')], ['CU1#0']);
  deepEqual([...foundPeople(book, cu1, 'cu1')], []);
});

// Covers: 分组次序写进视图记忆再读回来是同一份；认不得的词丢掉；标签左右拖按落点插入。
test('分组次序的存取与移动', () => {
  deepEqual([dimensionsOf(''), dimensionsOf('flat'), dimensionsOf('city,SYN,role')], [['company', 'role'], [], ['city', 'role']]);
  equal(dimensionsText([]), 'flat');
  deepEqual(dimensionsOf(dimensionsText(['stage', 'company'])), ['stage', 'company']);
  deepEqual(placeDimension(['company', 'role'], 'role', 0), ['role', 'company']);
  deepEqual(placeDimension(['company', 'role'], 'company', 2), ['role', 'company']);
  deepEqual(placeDimension(['company', 'role'], 'city', 1), ['company', 'city', 'role']);
});

// Covers: 代送授权读得出账户与网点、不算一段合作；没有结束时间写「长期有效」。
test('代送授权与期限的写法', () => {
  const d1 = book.links.find((l) => l.id === 'D1')!;
  deepEqual([d1.kind, d1.accountId, d1.node, linkPill(d1).label, linkPill({ ...d1, stage: 'EFFECTIVE' }).label], ['delivery', 'ACC-2', 'SYN-N1', '待确认', '可以代送']);
  equal(missingOf(stepsOf(book, unit('DE1'))).length, 0);
  equal(untilText(), '长期有效');
});

// Covers: 找待确认的代送授权时，层级里只有授权本身，两头的单位不跟着列。
test('待确认的代送授权只列授权', () => {
  const filter = { ...noFilter, task: 'delivery' as const };
  const rows = treeRows(book, shownOf(book, filter), filter, ['company', 'role'], new Set());
  deepEqual(rows.map((r) => r.kind), ['group', 'link']);
});

// Covers: 渠道账号使用授权只认此刻生效的那几笔。
test('账号使用授权登了才算', () => {
  const use = (more: Partial<ChannelAccountUseRecord> = {}) => ({ grantor: 'HO1', status: 'PUBLISHED', effectiveStartsAt: since, ...more }) as ChannelAccountUseRecord;
  const says = (uses: ChannelAccountUseRecord[]) => readyText(bookOf(records({ uses }), now), unit('HO1')).text;
  deepEqual([says([use()]), says([use({ status: 'REVOKED' })]), says([use({ effectiveStartsAt: later })])], ['已建立合作', '还没登账号使用授权', '还没登账号使用授权']);
});
