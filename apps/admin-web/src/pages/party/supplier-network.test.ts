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
  readinessOf,
  recentCooperationStart,
  supplyNetworkOf,
  supplyTaskList,
  type SupplyRegisters,
} from './supplier-network';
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
