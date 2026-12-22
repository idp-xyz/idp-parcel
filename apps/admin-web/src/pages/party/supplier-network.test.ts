import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { PriceCardRecord } from '../pricing/api';
import type { BusinessPartyRecord, ChannelProductRecord, GroupLegalEntityRecord, PartyRelationshipRecord, SupplierAgreementRecord } from './api';
import type { PublicationDraftRecord } from './publication-draft-api';
import { draftStart } from './agreement-period';
import {
  agreementHasTask,
  cooperateIssue,
  cooperationBetween,
  draftIssue,
  dropVerdict,
  placeVerdict,
  readinessOf,
  recentCooperationStart,
  supplyNetworkOf,
  supplyTaskList,
  type SupplyRegisters,
} from './supplier-network';
import { cellsOf, coverageMisses, coverageOf, coverageStep, firstFound, legServices, poolStep, segmentId, segmentOf, segmentPlace, segmentStanding, supplierPool, wholeServices, type CoverageFilter } from './supplier-coverage';
import {
  anyRowOpen,
  foldableKeys,
  lifeBarOf,
  lifeScaleOf,
  outermostKey,
  placeTreeDimension,
  rowSelection,
  selectionOf,
  selectionText,
  treeDimensionsOf,
  treeRowsOf,
  treeStep,
  type TreeFilter,
  type TreeRow,
} from './supplier-tree';

const now = Date.parse('2026-03-01T00:00:00Z');
const since = '2025-01-01T00:00:00Z';
const until = '2027-01-01T00:00:00Z';
const party = (partyId: string, more: Partial<BusinessPartyRecord> = {}) =>
  ({ partyId, partyName: partyId + ' 合成单位', effectiveFrom: since, status: 'EFFECTIVE', serviceCategories: [], ...more }) as unknown as BusinessPartyRecord;
const entity = (legalEntityId: string, partyId: string) => ({ legalEntityId, partyId, partyName: partyId + ' 合成单位', effectiveFrom: since }) as GroupLegalEntityRecord;
const relation = (holderId: string, counterpartyId: string, more: Partial<PartyRelationshipRecord> = {}) =>
  ({ relationshipId: holderId + '>' + counterpartyId, holderId, counterpartyId, role: 'SUPPLIER', status: 'EFFECTIVE', effectiveStartsAt: since, ...more }) as PartyRelationshipRecord;
const agreement = (objectId: string, supplier: string, legalEntity: string, more: Partial<SupplierAgreementRecord> = {}): SupplierAgreementRecord => ({
  objectId,
  version: 'v1',
  supplier,
  legalEntity,
  scope: 'SYN-SCOPE',
  purchasePlan: 'SYN-BUY',
  status: 'EFFECTIVE',
  contentRegistered: true,
  signingEvidenceRegistered: true,
  effectiveStartsAt: since,
  effectiveEndsAt: until,
  publishedAt: since,
  profile: { name: objectId + ' 协议', services: ['AIR_LINEHAUL'], reminderDays: 30 },
  chargeConditions: [{ reason: 'ACTUAL_FULFILLMENT', charged: true, quantityForm: 'PER_PIECE' }],
  ...more,
});
const card = { planId: 'SYN-BUY', planVersion: 'v1', direction: 'BUY', scope: 'SYN-SCOPE', effectiveFrom: since } as PriceCardRecord;
const draft = (objectId: string, supplier: string, legalEntity: string, more: Partial<PublicationDraftRecord> = {}) =>
  ({
    kind: 'SUPPLIER_AGREEMENT',
    objectId,
    version: 'v2',
    scope: 'SYN-SCOPE',
    status: 'PENDING_APPROVAL',
    effectiveStartsAt: until,
    submittedAt: since,
    supplierSummary: { supplier, legalEntity, purchasePlan: 'SYN-BUY', profile: { name: objectId + ' 续签', services: ['AIR_LINEHAUL'], reminderDays: 30 } },
    ...more,
  }) as unknown as PublicationDraftRecord;

// 两家主体、三家供应商：S1 与 C1 合作并有协议，S2 与 C1 合作没有协议，S3 与 C1 待确认；C2 谁都还没有。
function registers(more: Partial<SupplyRegisters> = {}): SupplyRegisters {
  return {
    agreements: [agreement('SYN-A1', 'S1', 'C1')],
    drafts: [],
    directory: {
      entities: [entity('C1', 'P1'), entity('C2', 'P2')],
      parties: [party('P1'), party('P2'), party('S1'), party('S2', { serviceCategories: ['WAREHOUSING'] }), party('S3')],
      relations: [relation('S1', 'P1'), relation('S2', 'P1'), relation('S3', 'P1', { status: 'CANDIDATE' })],
    },
    cards: [card],
    channels: [],
    scopes: new Map([['SYN-SCOPE', '合成业务范围']]),
    ...more,
  };
}
const all: TreeFilter = { companyId: '', task: '', phrase: '', ended: false };
const none = new Set<string>();
const outline = (rows: TreeRow[]) =>
  rows.map((r) => '  '.repeat(r.level) + (r.kind === 'group' ? r.id : r.kind === 'agreement' ? r.agreement.key : r.kind === 'plan' ? r.plan : r.kind === 'vacancy' ? '（起草）' : '（空）'));

test('准备情况按合作、协议、凭证、价格表逐样答；四样都在才算齐', () => {
  const [a] = supplyNetworkOf(registers(), now).agreements;
  deepEqual(a.steps.map((s) => [s.key, s.state]), [['cooperation', 'ready'], ['agreement', 'ready'], ['evidence', 'ready'], ['pricing', 'ready']]);
  deepEqual(readinessOf(a.steps), { state: 'ready', text: '已齐' });

  const [bare] = supplyNetworkOf(registers({ cards: [], agreements: [agreement('SYN-A1', 'S1', 'C1', { signingEvidenceRegistered: false })] }), now).agreements;
  deepEqual(readinessOf(bare.steps), { state: 'missing', text: '缺签署凭证、缺价格表' });
});

test('价格表那本册没读到时说没核对，不说缺，也不进待办', () => {
  const network = supplyNetworkOf(registers({ cards: null }), now);
  deepEqual(readinessOf(network.agreements[0].steps), { state: 'unread', text: '价格表没核对' });
  equal(supplyTaskList(network, '').some((t) => t.task === 'pricing'), false);
});

test('没约定什么时候计费也算没配好；只做仓储的按清单核对，不算', () => {
  const gap = (more: Partial<SupplierAgreementRecord>) =>
    supplyNetworkOf(registers({ agreements: [agreement('SYN-A1', 'S1', 'C1', { chargeConditions: undefined, ...more })] }), now).agreements[0].steps.find((s) => s.key === 'pricing')?.gap;
  equal(gap({}), '没约定计费');
  equal(gap({ profile: { name: '合成仓储', services: ['WAREHOUSING'], reminderDays: 30 } }), undefined);
});

test('渠道商的协议多核一样渠道产品，别家登的不算', () => {
  const channelAgreement = [agreement('SYN-A1', 'S1', 'C1', { profile: { name: '合成渠道', services: ['CHANNEL_PROVIDER'], reminderDays: 30 } })];
  const step = (channels: ChannelProductRecord[]) =>
    supplyNetworkOf(registers({ agreements: channelAgreement, channels }), now).agreements[0].steps.find((s) => s.key === 'channel')?.state;
  const product = (providerPartyId: string) => ({ channelProductId: 'SYN-CH', providerPartyId, effectiveStartsAt: since }) as ChannelProductRecord;
  equal(step([]), 'missing');
  equal(step([product('S2')]), 'missing');
  equal(step([product('S1')]), 'ready');
});

test('即将到期只有在后续版本已发布时才解除，还在审批的续签不算', () => {
  const soon = '2026-03-20T00:00:00Z';
  const base = agreement('SYN-A1', 'S1', 'C1', { effectiveEndsAt: soon });
  const due = (more: Partial<SupplyRegisters>) => supplyNetworkOf(registers({ agreements: [base], ...more }), now).agreements.find((a) => a.key === 'SYN-A1@v1')!.due;
  equal(due({}), true);
  equal(due({ drafts: [draft('SYN-A1', 'S1', 'C1')] }), true);
  equal(due({ agreements: [base, agreement('SYN-A1', 'S1', 'C1', { version: 'v2', effectiveStartsAt: soon, status: 'PUBLISHED' })] }), false);
});

test('到期没续的留在表上，已有后续版本、终止与被替代的收进已结束', () => {
  const past = '2026-02-01T00:00:00Z';
  const old = agreement('SYN-A1', 'S1', 'C1', { effectiveEndsAt: past });
  const lone = supplyNetworkOf(registers({ agreements: [old] }), now).agreements[0];
  deepEqual([lone.state, lone.lapsed, lone.ended], ['已到期', true, false]);
  const renewed = supplyNetworkOf(registers({ agreements: [old, agreement('SYN-A1', 'S1', 'C1', { version: 'v2', effectiveStartsAt: past })] }), now);
  deepEqual(renewed.agreements.map((a) => [a.key, a.ended]), [['SYN-A1@v1', true], ['SYN-A1@v2', false]]);
  deepEqual(treeRowsOf(renewed, all, ['supplier'], none, none).filter((r) => r.kind === 'agreement').length, 1);
  deepEqual(treeRowsOf(renewed, { ...all, ended: true }, ['supplier'], none, none).filter((r) => r.kind === 'agreement').length, 2);
});

test('已发布的那份盖过同编号同版本的审批稿，不列两次', () => {
  const network = supplyNetworkOf(registers({ drafts: [draft('SYN-A1', 'S1', 'C1', { version: 'v1' }), draft('SYN-A1', 'S1', 'C1')] }), now);
  deepEqual(network.agreements.map((a) => [a.key, a.state]), [['SYN-A1@v1', '已生效'], ['SYN-A1@v2', '待审批']]);
});

test('待办只列有的，合作按段数、渠道产品按家数', () => {
  const channel = { profile: { name: '合成渠道', services: ['CHANNEL_PROVIDER'], reminderDays: 30 } };
  const network = supplyNetworkOf(registers({ agreements: [agreement('SYN-A1', 'S1', 'C1', channel), agreement('SYN-A2', 'S1', 'C1', channel)], drafts: [draft('SYN-A3', 'S1', 'C1')] }), now);
  deepEqual(
    supplyTaskList(network, '').map((t) => [t.task, t.count]),
    [['review', 1], ['cooperation', 1], ['channel', 1]],
  );
  deepEqual(supplyTaskList(network, 'C2'), []);
  equal(agreementHasTask(network, network.agreements[2], 'channel'), false);
});

test('层级：主体下是供应商，有合作没协议的给起草入口，没有供应商的主体留着当落点', () => {
  const rows = treeRowsOf(supplyNetworkOf(registers(), now), all, ['company', 'supplier'], none, new Set(['/company:C1/supplier:S1/SYN-A1@v1']));
  deepEqual(outline(rows), ['C1', '  S1', '    SYN-A1@v1', '      SYN-BUY', '  S2', '    （起草）', '  S3', '    （起草）', 'C2', '  （空）']);
  // 拖放按行认主体：主体之下的每一行都算它的地盘。
  deepEqual([...new Set(rows.slice(0, 8).map((r) => r.companyId))], ['C1']);
  const group = rows[0];
  ok(group.kind === 'group');
  deepEqual([group.summary.agreements, group.summary.suppliers, group.summary.ready], [1, 3, 1]);
});

test('层级换次序、收起与筛选', () => {
  const network = supplyNetworkOf(registers({ agreements: [agreement('SYN-A1', 'S1', 'C1', { profile: { name: '合成联运', services: ['AIR_LINEHAUL', 'WAREHOUSING'], reminderDays: 30 } })] }), now);
  deepEqual(outline(treeRowsOf(network, all, ['service'], none, none)), ['AIR_LINEHAUL', '  SYN-A1@v1', 'WAREHOUSING', '  SYN-A1@v1', '  （起草）', '', '  （起草）']);
  // 待办数到的那一段，换成哪种分组都要点得出来。
  for (const levels of [['service'], ['supplier'], ['company'], ['status']] as const)
    equal(treeRowsOf(network, { ...all, task: 'cooperation' }, levels, none, none).filter((r) => r.kind === 'vacancy').length, 1);
  deepEqual(outline(treeRowsOf(network, all, ['supplier', 'company'], new Set(['/supplier:S1']), none)).slice(0, 2), ['S1', 'S2']);
  deepEqual(outline(treeRowsOf(network, { ...all, phrase: '合成联运' }, ['company', 'supplier'], none, none)), ['C1', '  S1', '    SYN-A1@v1']);
  deepEqual(outline(treeRowsOf(network, { ...all, phrase: 's2' }, ['company', 'supplier'], none, none)), ['C1', '  S2', '    （起草）']);
  deepEqual(outline(treeRowsOf(network, { ...all, task: 'cooperation' }, ['company', 'supplier'], none, none)), ['C1', '  S3', '    （起草）']);
  deepEqual(outline(treeRowsOf(network, { ...all, phrase: '没有这个词' }, ['company', 'supplier'], none, none)), []);
});

test('全部收起只留最外层，全部展开到价格表；筛着的时候按的也管到没列出来的那几家', () => {
  const network = supplyNetworkOf(registers(), now);
  const levels = ['company', 'supplier'] as const;
  const { groups, agreements } = foldableKeys(network, levels);
  const folded = treeRowsOf(network, all, levels, new Set(groups), none);
  deepEqual(outline(folded), ['C1', 'C2']);
  equal(anyRowOpen(folded), false);
  // 只点开一家也算开着，按钮回到「全部收起」。
  equal(anyRowOpen(treeRowsOf(network, all, levels, new Set(groups.filter((key) => key !== '/company:C1')), none)), true);
  const unfolded = treeRowsOf(network, all, levels, none, new Set(agreements));
  deepEqual(outline(unfolded).slice(0, 4), ['C1', '  S1', '    SYN-A1@v1', '      SYN-BUY']);
  equal(anyRowOpen(unfolded), true);
  equal(outermostKey(unfolded, '/company:C1/supplier:S1/SYN-A1@v1'), '/company:C1');
  equal(outermostKey(unfolded, null), null);
  deepEqual(outline(treeRowsOf(network, { ...all, companyId: 'C1' }, levels, new Set(groups), none)), ['C1']);
});

test('分组次序认不出的词去掉，挪动一层按空位算', () => {
  deepEqual(treeDimensionsOf('service,乱写,company,service'), ['service', 'company']);
  deepEqual(treeDimensionsOf(''), ['company', 'supplier']);
  deepEqual(placeTreeDimension(['company', 'supplier'], 'company', 2), ['supplier', 'company']);
  deepEqual(placeTreeDimension(['company', 'supplier'], 'supplier', 0), ['supplier', 'company']);
  deepEqual(placeTreeDimension(['company', 'supplier'], 'status', 1), ['company', 'status', 'supplier']);
});

test('拖放：没合作的先建合作，待确认的先确认，合作中的直接起草；放回原处什么都不做', () => {
  const base = registers();
  base.directory.relations.push(relation('S2', 'P2'), relation('S3', 'P2', { status: 'CANDIDATE' }));
  const network = supplyNetworkOf({ ...base, drafts: [draft('SYN-A9', 'S1', 'C1')] }, now);
  const drop = (kind: 'supplier' | 'agreement' | 'company', id: string, to: string) => dropVerdict(network, { kind, id, from: 'C1' }, to);
  equal(drop('supplier', 'S1', 'C1'), null);
  deepEqual([drop('supplier', 'S1', 'C2')?.tone, drop('supplier', 'S1', 'C2')?.action], ['go', { kind: 'cooperate', supplierId: 'S1', companyId: 'C2' }]);
  deepEqual(drop('supplier', 'S2', 'C2')?.action, { kind: 'draft', supplierId: 'S2', companyId: 'C2' });
  deepEqual([drop('supplier', 'S3', 'C2')?.tone, drop('supplier', 'S3', 'C2')?.action?.kind], ['first', 'confirm']);
  deepEqual([drop('agreement', 'SYN-A1@v1', 'C2')?.tone, drop('agreement', 'SYN-A1@v1', 'C2')?.action?.kind], ['first', 'cooperate']);
  deepEqual([drop('agreement', 'SYN-A9@v2', 'C2')?.tone, drop('agreement', 'SYN-A9@v2', 'C2')?.action], ['no', undefined]);
  deepEqual(drop('company', 'C1', 'C2')?.action, { kind: 'cooperate', supplierId: 'P1', companyId: 'C2' });
  equal(cooperationBetween(network, 'S1', 'C2').state, 'NONE');
});

test('键盘：→ 先展开再进下一层，← 先收起再回上一层，到头停住', () => {
  const network = supplyNetworkOf(registers(), now);
  const rows = treeRowsOf(network, all, ['company', 'supplier'], none, none);
  const at = (id: string) => rows.find((r) => r.kind === 'group' && r.id === id)!.key;
  const leaf = '/company:C1/supplier:S1/SYN-A1@v1';
  deepEqual(treeStep(rows, null, 'ArrowDown'), { focus: rows[0].key });
  deepEqual(treeStep(rows, at('C1'), 'ArrowRight'), { focus: at('S1') });
  deepEqual(treeStep(rows, leaf, 'ArrowRight'), { toggle: rows.find((r) => r.key === leaf) });
  deepEqual(treeStep(rows, leaf, 'ArrowLeft'), { focus: at('S1') });
  deepEqual(treeStep(rows, at('C1'), 'ArrowLeft'), { toggle: rows[0] });
  deepEqual(treeStep(rows, at('C1'), 'ArrowUp'), { focus: rows[0].key });
  deepEqual(treeStep(rows, at('C1'), 'End'), { focus: rows[rows.length - 1].key });
  equal(treeStep(rows, at('C1'), 'x'), null);
  equal(treeStep([], null, 'ArrowDown'), null);
});

test('选中按种类和编号记，协议带版本；服务分组没有资料可看', () => {
  const network = supplyNetworkOf(registers(), now);
  const row = treeRowsOf(network, all, ['service'], none, none);
  equal(rowSelection(row[0]), null);
  equal(selectionText(rowSelection(row[1])), 'agreement:SYN-A1@v1');
  deepEqual(selectionOf('agreement:SYN-A1@v1'), { kind: 'agreement', id: 'SYN-A1@v1' });
  equal(selectionOf('别的:SYN'), null);
  equal(selectionOf(null), null);
});

test('有效期共用一把刻度，长期有效的一直画到右端，久远的起点不把刻度拉长', () => {
  const network = supplyNetworkOf(registers({ agreements: [agreement('SYN-A1', 'S1', 'C1', { effectiveStartsAt: '2010-01-01T00:00:00Z' }), agreement('SYN-A2', 'S1', 'C1', { effectiveEndsAt: undefined })] }), now);
  const scale = lifeScaleOf(network.agreements, now);
  ok(scale.from >= now - 366 * 86400000);
  equal(lifeBarOf(scale, network.agreements[0]).left, 0);
  equal(lifeBarOf(scale, network.agreements[1]).right, 0);
  ok(lifeBarOf(scale, network.agreements[0]).right > 0);
});

test('停用的主体只留着看协议：不当落点、不请人合作，册上没关掉的合作也不算在用', () => {
  const base = registers({ agreements: [agreement('SYN-A1', 'S1', 'C1'), agreement('SYN-A2', 'S1', 'C2')] });
  base.directory.entities[1] = { ...entity('C2', 'P2'), deactivatedAt: '2026-01-01T00:00:00Z' };
  base.directory.relations.push(relation('S2', 'P2'), relation('S3', 'P2', { status: 'CANDIDATE' }));
  const network = supplyNetworkOf(base, now);
  deepEqual(network.companies.map((c) => c.closed), ['', '已停用']);
  deepEqual([cooperationBetween(network, 'S2', 'C2').state, cooperationBetween(network, 'S3', 'C2').state], ['ENDED', 'ENDED']);
  deepEqual(dropVerdict(network, { kind: 'supplier', id: 'S1', from: 'C1' }, 'C2'), { tone: 'no', text: 'P2 合成单位 已停用' });
  ok(cooperateIssue(network, { supplierId: 'S1', companyId: 'C2' }));
  ok(draftIssue(network, { companyId: 'C2' }));
  equal(supplyTaskList(network, 'C2').some((t) => t.task === 'cooperation'), false);
  equal(treeRowsOf(supplyNetworkOf({ ...base, agreements: base.agreements.slice(0, 1) }, now), all, ['company', 'supplier'], none, none).some((r) => r.companyId === 'C2'), false);
});

test('没有在用合作的供应商起草不了；在别家主体下能签的可以', () => {
  const network = supplyNetworkOf(registers(), now);
  equal(draftIssue(network, { supplierId: 'S1', companyId: 'C2' }), '');
  ok(draftIssue(network, { supplierId: 'S3' }));
  ok(draftIssue(network, { companyId: 'C2' }));
  equal(draftIssue(network, {}), '');
});

test('刚开始或还没开始的合作把起始时刻带给协议，协议默认不早于它；早就开始的从今天零点起', () => {
  const at = (start: string) => {
    const base = registers();
    base.directory.relations[0] = relation('S1', 'P1', { effectiveStartsAt: start });
    return recentCooperationStart(supplyNetworkOf(base, now), 'S1', 'C1', now);
  };
  equal(at(since), '');
  equal(at('2026-02-28T20:00:00Z'), '2026-02-28T20:00:00Z');
  equal(at('2026-04-01T00:00:00Z'), '2026-04-01T00:00:00Z');
  const today = new Date('2026-03-01T06:00:00Z');
  equal(draftStart(today, '', 'Asia/Shanghai'), '2026-03-01T00:00:00');
  equal(draftStart(today, '2026-02-27T00:00:00Z', 'Asia/Shanghai'), '2026-03-01T00:00:00');
  equal(draftStart(today, '2026-03-01T02:30:15.250Z', 'Asia/Shanghai'), '2026-03-01T10:30:16');
});

test('只剩已结束协议的分组说都已结束，不算进准备情况', () => {
  const gone = agreement('SYN-A1', 'S1', 'C1', { events: [{ action: 'TERMINATED', at: '2026-01-01T00:00:00Z', actor: 'SYN' }] } as Partial<SupplierAgreementRecord>);
  const rows = treeRowsOf(supplyNetworkOf(registers({ agreements: [gone] }), now), { ...all, ended: true }, ['supplier'], none, none);
  const group = rows.find((r) => r.kind === 'group' && r.id === 'S1');
  ok(group?.kind === 'group');
  deepEqual([group.summary.agreements, group.summary.ended, group.summary.ready, group.summary.earliestEnd], [1, 1, 0, undefined]);
});

// ── 服务覆盖 ────────────────────────────────────────────────

const buys = (...services: string[]): Partial<SupplierAgreementRecord> => ({ profile: { name: services.join('+') + ' 协议', services, reminderDays: 30 } });
const wide: CoverageFilter = { companyId: '', task: '', phrase: '' };
/** 每一格写成「列出来的协议|筛掉几份|可承接的几家」，三样都没有的不写。 */
const grid = (network: ReturnType<typeof supplyNetworkOf>, filter: CoverageFilter = wide) =>
  Object.fromEntries(
    coverageOf(network, filter)
      .groups.flatMap((g) => g.rows.flatMap((r) => r.cells))
      .map((c) => [c.id, [c.agreements.map((a) => a.key).join(','), c.hidden || '', c.able.join(',')].join('|')])
      .filter(([, text]) => text !== '||'),
  );

test('服务覆盖：一份协议买几项就在几行都列，结束了的不列，没签约的写谁可承接', () => {
  const base = registers({ agreements: [agreement('SYN-A1', 'S1', 'C1', buys('AIR_LINEHAUL', 'LAST_MILE')), agreement('SYN-A0', 'S1', 'C1', { ...buys('RAIL_LINEHAUL'), events: [{ action: 'TERMINATED', at: '2026-01-01T00:00:00Z', actor: 'SYN' }] } as Partial<SupplierAgreementRecord>)] });
  const coverage = coverageOf(supplyNetworkOf(base, now), wide);
  deepEqual(coverage.groups.map((g) => g.key), ['legs', 'wholes']);
  deepEqual(coverage.groups.map((g) => g.rows.map((r) => r.service)), [legServices, wholeServices]);
  deepEqual(coverage.columns.map((c) => [c.companyId, c.agreements]), [['C1', 1], ['C2', 0]]);
  deepEqual(coverage.groups[0].rows.filter((r) => r.covered).map((r) => r.service), ['AIR_LINEHAUL', 'LAST_MILE']);
  // S1 资料上没登记服务，可它正给 C1 做着，C2 缺人时一样想得到它；S2 登记了仓储。
  deepEqual(grid(supplyNetworkOf(base, now)), {
    'C1/WAREHOUSING': '||S2',
    'C2/WAREHOUSING': '||S2',
    'C1/AIR_LINEHAUL': 'SYN-A1@v1||',
    'C2/AIR_LINEHAUL': '||S1',
    'C1/LAST_MILE': 'SYN-A1@v1||',
    'C2/LAST_MILE': '||S1',
  });
});

test('服务覆盖：筛掉的不算没签约；没写服务、主体在册上找不到的协议也有地方列', () => {
  const network = supplyNetworkOf(registers({ agreements: [agreement('SYN-A1', 'S1', 'C1'), agreement('SYN-A2', 'S2', 'C1', { ...buys('INSURANCE'), effectiveEndsAt: '2026-03-20T00:00:00Z' }), agreement('SYN-A3', 'S1', 'C9', { profile: undefined })] }), now);
  deepEqual(grid(network, { ...wide, task: 'due' }), {
    'C1/AIR_LINEHAUL': '|1|',
    'C2/AIR_LINEHAUL': '||S1',
    'C1/WAREHOUSING': '||S2',
    'C2/WAREHOUSING': '||S2',
    'C1/INSURANCE': 'SYN-A2@v1||',
    'C2/INSURANCE': '||S2',
    'C9/': '|1|',
  });
  const coverage = coverageOf(network, wide);
  deepEqual(coverage.columns.map((c) => [c.companyId, !!c.company, c.due]), [['C1', true, 1], ['C2', true, 0], ['C9', false, 0]]);
  deepEqual(coverage.groups[2].rows.map((r) => r.service), ['INSURANCE', '']);
  deepEqual(coverageOf(network, { ...wide, companyId: 'C2' }).columns.map((c) => c.companyId), ['C2']);
  // 列头说得出筛掉了几份，不把筛空了说成没有协议。
  deepEqual(coverageOf(network, { ...wide, task: 'due' }).columns.map((c) => [c.agreements, c.hidden]), [[1, 1], [0, 0], [0, 1]]);
});

test('服务覆盖：正筛着时只有相干的格子留在眼前，按供应商、服务、主体找都认', () => {
  const network = supplyNetworkOf(registers({ agreements: [agreement('SYN-A1', 'S1', 'C1')] }), now);
  const front = (filter: Partial<CoverageFilter>) =>
    coverageOf(network, { ...wide, ...filter })
      .groups.flatMap((g) => g.rows.flatMap((r) => r.cells))
      .filter((c) => !c.aside)
      .map((c) => c.id);
  equal(front({}).length, 22);
  deepEqual(front({ phrase: 'S1 ' }), ['C1/AIR_LINEHAUL', 'C2/AIR_LINEHAUL']);
  deepEqual(front({ phrase: '仓储' }), ['C1/WAREHOUSING', 'C2/WAREHOUSING']);
  equal(front({ phrase: 'P2 合成' }).every((id) => id.startsWith('C2/')), true);
  deepEqual(front({ task: 'due' }), []);
});

test('找主体、找服务时没签约的格子也算找到；↓ 先落到有协议的，再是相干的，只在名单里找到就不落格子', () => {
  const base = registers();
  base.directory.parties.push(party('S5'));
  base.directory.relations.push(relation('S5', 'P1'));
  const network = supplyNetworkOf(base, now);
  const look = (more: Partial<CoverageFilter>) => {
    const filter = { ...wide, ...more };
    const coverage = coverageOf(network, filter);
    return [coverageMisses(coverage, supplierPool(network, filter)), firstFound(coverage)];
  };
  deepEqual(look({}), [false, 'C1/AIR_LINEHAUL']);
  deepEqual(look({ phrase: 'P2 合成' }), [false, 'C2/PICKUP_DRAYAGE']);
  // 铁路没有哪家供应商登记过，照样要看得到那一行没签约。
  deepEqual(look({ phrase: '铁路' }), [false, 'C1/RAIL_LINEHAUL']);
  deepEqual(look({ phrase: '仓储' }), [false, 'C1/WAREHOUSING']);
  deepEqual(look({ phrase: 'S5' }), [false, null]);
  deepEqual(look({ phrase: '查无此名' }), [true, null]);
  deepEqual(look({ task: 'due' }), [true, null]);
});

test('没签约的一格先写离能签最近的那家：合作中的在前，别家正用着的又在前', () => {
  const base = registers({ agreements: [agreement('SYN-A1', 'S4', 'C2', buys('WAREHOUSING'))] });
  base.directory.parties.push(party('S3', { serviceCategories: ['WAREHOUSING'] }), party('S4'), party('S5', { serviceCategories: ['WAREHOUSING'] }));
  base.directory.relations.push(relation('S4', 'P2'), relation('S5', 'P2'));
  const network = supplyNetworkOf(base, now);
  const able = (companyId: string) => coverageOf(network, wide).groups[0].rows[1].cells.find((c) => c.companyId === companyId)?.able;
  deepEqual(able('C1'), ['S2', 'S3', 'S4', 'S5']);
  deepEqual(segmentOf(network, 'C1', 'WAREHOUSING').candidates.map((c) => c.supplierId), able('C1'));
});

test('服务覆盖：停用的主体没有协议就不占一列，有的只看不再请人承接；停用的供应商不算可承接', () => {
  const base = registers({ agreements: [agreement('SYN-A1', 'S1', 'C1')] });
  base.directory.entities[1] = { ...entity('C2', 'P2'), deactivatedAt: '2026-01-01T00:00:00Z' };
  base.directory.parties[3] = party('S2', { serviceCategories: ['WAREHOUSING'], deactivatedAt: '2026-01-01T00:00:00Z' });
  deepEqual(coverageOf(supplyNetworkOf(base, now), wide).columns.map((c) => c.companyId), ['C1']);
  deepEqual(grid(supplyNetworkOf({ ...base, agreements: [...base.agreements, agreement('SYN-A2', 'S1', 'C2', buys('LAST_MILE'))] }, now)), { 'C1/AIR_LINEHAUL': 'SYN-A1@v1||', 'C2/LAST_MILE': 'SYN-A2@v1||', 'C1/LAST_MILE': '||S1' });
});

test('一格的详情：可承接的按离签约多近排，别家正用的带上那一份；整票有人包的单独说', () => {
  const base = registers({ agreements: [agreement('SYN-A1', 'S1', 'C2', buys('WAREHOUSING')), agreement('SYN-A2', 'S1', 'C1', buys('END_TO_END'))] });
  base.directory.parties.push(party('S4', { serviceCategories: ['WAREHOUSING'] }), party('S3', { serviceCategories: ['WAREHOUSING'] }));
  base.directory.relations.push(relation('S1', 'P2'));
  const segment = segmentOf(supplyNetworkOf(base, now), 'C1', 'WAREHOUSING');
  deepEqual(segment.candidates.map((c) => [c.supplierId, c.cooperation.state, c.elsewhere?.key]), [['S1', 'EFFECTIVE', 'SYN-A1@v1'], ['S2', 'EFFECTIVE', undefined], ['S3', 'CANDIDATE', undefined], ['S4', 'NONE', undefined]]);
  deepEqual([segment.agreements.length, segment.through], [0, [{ supplierId: 'S1', services: ['END_TO_END'] }]]);
  // 渠道商转卖别家的服务，管到哪个环节说不准，不能替人断定不必另找。
  const resold = supplyNetworkOf({ ...base, agreements: [agreement('SYN-A2', 'S1', 'C1', buys('CHANNEL_PROVIDER'))] }, now);
  deepEqual(segmentOf(resold, 'C1', 'WAREHOUSING').through, []);
  // 已经签了的不再列成可承接，自己那一份也不是「另有的」。
  const own = segmentOf(supplyNetworkOf(base, now), 'C1', 'END_TO_END');
  deepEqual([own.agreements.map((a) => a.key), own.candidates.length, own.through.length], [['SYN-A2@v1'], 0, 0]);
});

test('冲着一格去办好合作的供应商，资料上没登记这项服务也列在可承接的最前面；签了约就不再列', () => {
  const base = registers({ agreements: [] });
  base.directory.parties.push(party('S5'));
  base.directory.relations.push(relation('S5', 'P1'));
  const list = (agreements: SupplierAgreementRecord[], brought?: string) => segmentOf(supplyNetworkOf({ ...base, agreements }, now), 'C1', 'WAREHOUSING', brought).candidates.map((c) => [c.supplierId, c.unlisted]);
  deepEqual(list([]), [['S2', false]]);
  deepEqual(list([], 'S5'), [['S5', true], ['S2', false]]);
  // 本来就列着的只挪到前面，不列两遍。
  deepEqual(list([], 'S2'), [['S2', false]]);
  deepEqual(list([agreement('SYN-A5', 'S5', 'C1', buys('WAREHOUSING'))], 'S5'), [['S2', false]]);
});

test('一格眼下有没有协议在用：都快到期又没接上的点出签到哪天', () => {
  const soon = '2026-03-20T00:00:00Z';
  const standing = (agreements: SupplierAgreementRecord[], drafts: PublicationDraftRecord[] = []) => segmentStanding(segmentOf(supplyNetworkOf(registers({ agreements, drafts }), now), 'C1', 'AIR_LINEHAUL').agreements).label;
  const ending = agreement('SYN-A1', 'S1', 'C1', { effectiveEndsAt: soon });
  equal(standing([]), '未签约');
  equal(standing([agreement('SYN-A1', 'S1', 'C1')]), '在用');
  ok(standing([ending]).startsWith('仅签至 2026-03-'));
  equal(standing([ending, agreement('SYN-A2', 'S2', 'C1')]), '在用');
  // 换一家接手也算接上；只有审批稿不算。
  equal(standing([ending, agreement('SYN-A2', 'S2', 'C1', { effectiveStartsAt: soon, status: 'PUBLISHED' })]), '在用');
  ok(standing([ending], [draft('SYN-A3', 'S2', 'C1')]).startsWith('仅签至'));
  equal(standing([], [draft('SYN-A3', 'S2', 'C1')]), '审批中');
  const over = agreement('SYN-A1', 'S1', 'C1', { effectiveEndsAt: '2026-02-01T00:00:00Z' });
  equal(standing([over]), '已到期');
  // 状态读不出是不是在用的，不能替人说成到期。
  const unclear = agreement('SYN-A2', 'S2', 'C1', { status: 'SYN-UNKNOWN' });
  equal(standing([unclear]), '待核对');
  equal(standing([over, unclear]), '待核对');
});

test('拖进一格：合作中的起草带上那项服务，没合作的先合作；协议只认它自己那几行', () => {
  const base = registers();
  base.directory.relations.push(relation('S1', 'P2'), relation('S3', 'P2', { status: 'CANDIDATE' }));
  const network = supplyNetworkOf(base, now);
  const drop = (id: string, to: string, service: string) => dropVerdict(network, id.includes('@') ? { kind: 'agreement', id, from: 'C1' } : { kind: 'supplier', id, from: '' }, to, service);
  deepEqual(drop('S2', 'C1', 'WAREHOUSING'), { tone: 'go', text: '为 P1 合成单位 起草仓储协议', action: { kind: 'draft', supplierId: 'S2', companyId: 'C1', service: 'WAREHOUSING' } });
  ok(drop('S2', 'C1', 'LAST_MILE')?.text.includes('没登记过这项服务'));
  deepEqual([drop('S1', 'C1', 'AIR_LINEHAUL')?.tone, drop('S1', 'C1', 'AIR_LINEHAUL')?.text.includes('SYN-A1')], ['first', true]);
  deepEqual([drop('S2', 'C2', 'WAREHOUSING')?.tone, drop('S2', 'C2', 'WAREHOUSING')?.action], ['first', { kind: 'cooperate', supplierId: 'S2', companyId: 'C2', service: 'WAREHOUSING' }]);
  deepEqual(drop('S3', 'C2', 'WAREHOUSING')?.action, { kind: 'confirm', supplierId: 'S3', companyId: 'C2', service: 'WAREHOUSING' });
  equal(drop('SYN-A1@v1', 'C1', 'AIR_LINEHAUL'), null);
  deepEqual([drop('SYN-A1@v1', 'C1', 'WAREHOUSING')?.tone, drop('SYN-A1@v1', 'C2', 'WAREHOUSING')?.tone], ['no', 'no']);
  deepEqual(drop('SYN-A1@v1', 'C2', 'AIR_LINEHAUL')?.action, { kind: 'copy', key: 'SYN-A1@v1', companyId: 'C2' });
});

test('未写明服务的协议也能拖给另一家主体，只认它自己那一行', () => {
  const base = registers({ agreements: [agreement('SYN-A1', 'S1', 'C1'), agreement('SYN-A9', 'S1', 'C1', { profile: undefined })] });
  base.directory.relations.push(relation('S1', 'P2'));
  const network = supplyNetworkOf(base, now);
  const drop = (key: string, to: string, service?: string) => dropVerdict(network, { kind: 'agreement', id: key, from: 'C1' }, to, service);
  deepEqual(drop('SYN-A9@v1', 'C2', '')?.action, { kind: 'copy', key: 'SYN-A9@v1', companyId: 'C2' });
  deepEqual(drop('SYN-A9@v1', 'C2')?.action, { kind: 'copy', key: 'SYN-A9@v1', companyId: 'C2' });
  deepEqual(drop('SYN-A9@v1', 'C2', 'WAREHOUSING'), { tone: 'no', text: '这份协议未写明服务，放到那一行' });
  equal(drop('SYN-A9@v1', 'C1', ''), null);
  equal(drop('SYN-A1@v1', 'C2', '')?.tone, 'no');
});

test('供应商名单：有合作的和登记了服务的都在，自家公司不在；筛主体时看得出合作到哪一步', () => {
  const base = registers();
  base.directory.parties.push(party('S4', { serviceCategories: ['LAST_MILE'] }), party('S5'), party('S6', { serviceCategories: ['LAST_MILE'], deactivatedAt: '2026-01-01T00:00:00Z' }));
  base.directory.parties[0] = party('P1', { serviceCategories: ['WAREHOUSING'] });
  const network = supplyNetworkOf(base, now);
  const pool = (filter: Partial<CoverageFilter> = {}) => supplierPool(network, { ...wide, ...filter }).map((u) => [u.supplierId, u.cooperation]);
  deepEqual(pool(), [['S1', undefined], ['S2', undefined], ['S3', 'CANDIDATE'], ['S4', undefined]]);
  deepEqual(pool({ companyId: 'C1' }), [['S1', 'EFFECTIVE'], ['S2', 'EFFECTIVE'], ['S3', 'CANDIDATE'], ['S4', 'NONE']]);
  deepEqual(pool({ phrase: 's4' }), [['S4', undefined]]);
  // 按协议名找到的，也把那家供应商列出来。
  deepEqual(pool({ phrase: 'syn-a1' }), [['S1', undefined]]);
  deepEqual(pool({ phrase: '末端' }), [['S4', undefined]]);
  deepEqual(pool({ task: 'cooperation' }), [['S3', 'CANDIDATE']]);
  deepEqual(pool({ task: 'cooperation', companyId: 'C2' }), []);
});

test('格子间用方向键走，到边停住；格子编号拆得回主体和服务', () => {
  const coverage = coverageOf(supplyNetworkOf(registers(), now), wide);
  const first = segmentId('C1', legServices[0]);
  equal(coverageStep(coverage, null, 'ArrowRight'), first);
  equal(coverageStep(coverage, first, 'ArrowUp'), first);
  equal(coverageStep(coverage, first, 'ArrowDown'), segmentId('C1', legServices[1]));
  equal(coverageStep(coverage, first, 'End'), segmentId('C2', legServices[0]));
  equal(coverageStep(coverage, segmentId('C2', legServices[0]), 'ArrowRight'), segmentId('C2', legServices[0]));
  equal(coverageStep(coverage, first, 'x'), null);
  equal(coverageStep({ columns: [], groups: coverage.groups }, null, 'ArrowDown'), null);
  deepEqual(segmentPlace(segmentId('SYN/主体', 'WAREHOUSING')), { companyId: 'SYN/主体', service: 'WAREHOUSING' });
  deepEqual(segmentPlace(segmentId('C1', '')), { companyId: 'C1', service: '' });
  deepEqual(selectionOf('segment:C1/WAREHOUSING'), { kind: 'segment', id: 'C1/WAREHOUSING' });
  const pool = supplierPool(supplyNetworkOf(registers(), now), wide);
  deepEqual([poolStep(pool, null, 'ArrowDown'), poolStep(pool, 'S1', 'ArrowDown'), poolStep(pool, 'S3', 'ArrowDown'), poolStep(pool, 'S3', 'Home'), poolStep([], null, 'ArrowDown')], ['S1', 'S2', 'S3', 'S1', null]);
});

test('关系图：主体拉到供应商与反过来是同一件事；拉到协议一列是起草，还不能签的先办前一步', () => {
  const base = registers();
  base.directory.relations.push(relation('S1', 'P2'));
  base.directory.parties.push(party('S4'), party('S5', { deactivatedAt: since }));
  base.directory.entities.push(entity('C3', 'P3'));
  base.directory.parties.push(party('P3'));
  const network = supplyNetworkOf(base, now);
  const supplier = (id: string) => ({ kind: 'supplier', id, from: '' }) as const;
  const company = (id: string) => ({ kind: 'company', id, from: id }) as const;
  for (const id of ['S1', 'S2', 'S3', 'S4']) deepEqual(placeVerdict(network, company('C2'), { companyId: '', supplierId: id }), placeVerdict(network, supplier(id), { companyId: 'C2' }));
  deepEqual(placeVerdict(network, company('C2'), { companyId: '', supplierId: 'S4' })?.action, { kind: 'cooperate', supplierId: 'S4', companyId: 'C2' });
  equal(placeVerdict(network, supplier('S1'), { companyId: '', supplierId: 'S2' }), null);
  equal(placeVerdict(network, { kind: 'agreement', id: 'SYN-A1@v1', from: 'C1' }, { companyId: '', supplierId: 'S2' }), null);

  const drafting = (source: Parameters<typeof placeVerdict>[1], companyId = '') => placeVerdict(network, source, { companyId, drafting: true });
  // 只有一家能签就填上，有两家留给表单选；筛着一家时按那家。
  deepEqual(drafting(supplier('S2')), { tone: 'go', text: '为 P1 合成单位 起草 S2 合成单位 的协议', action: { kind: 'draft', supplierId: 'S2', companyId: 'C1' } });
  deepEqual(drafting(supplier('S1'))?.action, { kind: 'draft', supplierId: 'S1' });
  deepEqual(drafting(supplier('S1'), 'C2')?.action, { kind: 'draft', supplierId: 'S1', companyId: 'C2' });
  deepEqual(drafting(supplier('S3'))?.action, { kind: 'confirm', supplierId: 'S3', companyId: 'C1' });
  deepEqual(drafting(supplier('S4'))?.action, { kind: 'cooperate', supplierId: 'S4' });
  equal(drafting(supplier('S5'))?.tone, 'no');
  deepEqual(drafting(company('C1'))?.action, { kind: 'draft', companyId: 'C1' });
  deepEqual(drafting(company('C3'))?.action, { kind: 'cooperate', companyId: 'C3' });
  equal(drafting({ kind: 'agreement', id: 'SYN-A1@v1', from: 'C1' }), null);
});

// Covers: 同一版既已发布又挂着审批稿时只列一行并提醒；续签稿不算；旧版结束了也照样提醒、照样筛得出来，因为它挡着后面那一版续签。
test('已发布的协议还挂着同一版审批稿的，只列已发布那一行并进待办', () => {
  const same = supplyNetworkOf(registers({ drafts: [draft('SYN-A1', 'S1', 'C1', { version: 'v1' })] }), now);
  deepEqual(same.agreements.map((a) => [a.key, !!a.draft, a.stray?.version]), [['SYN-A1@v1', false, 'v1']]);
  deepEqual(supplyTaskList(same, '').map((t) => t.text), ['1 份已发布的协议还有没办结的审批稿', '1 段合作还没确认']);

  const next = supplyNetworkOf(registers({ drafts: [draft('SYN-A1', 'S1', 'C1')] }), now);
  deepEqual(next.agreements.map((a) => [a.key, !!a.draft, a.stray]), [['SYN-A1@v1', false, undefined], ['SYN-A1@v2', true, undefined]]);
  equal(supplyTaskList(next, '').some((t) => t.task === 'stray'), false);

  const past = supplyNetworkOf(
    registers({
      agreements: [agreement('SYN-A1', 'S1', 'C1', { status: 'SUPERSEDED' }), agreement('SYN-A1', 'S1', 'C1', { version: 'v2' })],
      drafts: [draft('SYN-A1', 'S1', 'C1', { version: 'v1' })],
    }),
    now,
  );
  equal(past.agreements[0].ended, true);
  deepEqual(supplyTaskList(past, '').map((t) => t.task), ['stray', 'cooperation']);
  deepEqual(treeRowsOf(past, { ...all, task: 'stray' }, ['company'], none, none).filter((r) => r.kind === 'agreement').map((r) => r.key), ['/company:C1/SYN-A1@v1']);
  deepEqual(treeRowsOf(past, all, ['company'], none, none).filter((r) => r.kind === 'agreement').map((r) => r.key), ['/company:C1/SYN-A1@v2']);
  const covered = (filter: CoverageFilter) => cellsOf(coverageOf(past, filter)).flatMap((c) => c.agreements.map((a) => a.key));
  deepEqual([covered({ ...all, task: 'stray' }), covered(all)], [['SYN-A1@v1'], ['SYN-A1@v2']]);
});
