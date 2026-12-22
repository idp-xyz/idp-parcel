import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import type { BusinessPartyRecord, GroupLegalEntityRecord, PartyRelationshipRecord, SupplierAgreementRecord } from './api';
import { afterLastDay, agreementInstant } from './agreement-period';
import { renewalDates } from './agreement-options';
import type { PublicationDraftRecord } from './publication-draft-api';
import { supplyNetworkOf } from './supplier-network';
import {
  barTextsOf,
  barToneOf,
  endedLineCount,
  placeBarText,
  pullableBar,
  reminderFrom,
  renewalReachOf,
  renewalStopNear,
  renewalWords,
  spanText,
  timeRowAt,
  timeRowsOf,
  timeScaleOf,
  timeStep,
  timeTicksOf,
  type TimeLine,
  type TimeRow,
} from './supplier-timeline';
import type { TreeFilter } from './supplier-tree';

const zone = 'Asia/Shanghai';
/** 含末日的截止时刻与某天零点，都按签约地的自然日。 */
const start = (day: string) => agreementInstant(day + 'T00:00:00', zone)!;
const through = (day: string) => agreementInstant(afterLastDay(day), zone)!;
const now = Date.parse(start('2026-12-22')) + 10 * 3600000;
const day = (at: number) => new Date(at + 8 * 3600000).toISOString().slice(0, 10);

const party = (partyId: string) => ({ partyId, partyName: partyId + ' 合成单位', effectiveFrom: start('2025-01-01'), status: 'EFFECTIVE', serviceCategories: [] }) as unknown as BusinessPartyRecord;
const entity = (legalEntityId: string, partyId: string) => ({ legalEntityId, partyId, partyName: partyId + ' 合成单位', effectiveFrom: start('2025-01-01') }) as GroupLegalEntityRecord;
const agreement = (objectId: string, from: string, until: string, more: Partial<SupplierAgreementRecord> = {}): SupplierAgreementRecord => ({
  objectId,
  version: 'v1',
  supplier: 'S1',
  legalEntity: 'C1',
  scope: 'SYN-SCOPE',
  purchasePlan: 'SYN-BUY',
  status: 'EFFECTIVE',
  contentRegistered: true,
  signingEvidenceRegistered: true,
  effectiveStartsAt: start(from),
  effectiveEndsAt: until ? through(until) : undefined,
  publishedAt: start(from),
  profile: { name: objectId + ' 协议', services: ['AIR_LINEHAUL'], reminderDays: 30 },
  ...more,
});
const draft = (objectId: string, version: string, from: string, until: string) =>
  ({
    kind: 'SUPPLIER_AGREEMENT',
    objectId,
    version,
    scope: 'SYN-SCOPE',
    status: 'PENDING_APPROVAL',
    effectiveStartsAt: start(from),
    effectiveEndsAt: through(until),
    submittedAt: start('2026-12-20'),
    supplierSummary: { supplier: 'S1', legalEntity: 'C1', purchasePlan: 'SYN-BUY', profile: { name: objectId + ' 续签', services: ['AIR_LINEHAUL'], reminderDays: 30 } },
  }) as unknown as PublicationDraftRecord;
const network = (agreements: SupplierAgreementRecord[], drafts: PublicationDraftRecord[] = []) =>
  supplyNetworkOf(
    {
      agreements,
      drafts,
      directory: {
        entities: [entity('C1', 'P1'), entity('C2', 'P2')],
        parties: [party('P1'), party('P2'), party('S1')],
        relations: [{ relationshipId: 'R1', holderId: 'S1', counterpartyId: 'P1', role: 'SUPPLIER', status: 'EFFECTIVE', effectiveStartsAt: start('2025-01-01') } as PartyRelationshipRecord],
      },
      cards: [],
      channels: [],
      scopes: new Map(),
    },
    now,
  );
const all: TreeFilter = { companyId: '', task: '', phrase: '', ended: false };
const rowsOf = (net: ReturnType<typeof network>, filter: Partial<TreeFilter> = {}) => timeRowsOf(net, { ...all, ...filter }, timeScaleOf(net, now, zone));
const lines = (rows: TimeRow[]) => rows.filter((r): r is TimeLine => r.kind === 'line');
const outline = (rows: TimeRow[]) => rows.map((r) => (r.kind === 'company' ? `${r.companyId} ${r.count}` : r.bars.map((b) => b.agreement.key + (b.lane ? '^' + b.lane : '')).join(' ')));

// Covers: 按主体分组、组内先到期的在前，长期有效的在后；没有协议的主体不占一行。
test('按签约主体分组，先到期的排在前面', () => {
  const net = network([
    agreement('SYN-A1', '2026-12-22', '2027-12-31'),
    agreement('SYN-A2', '2026-12-22', ''),
    agreement('SYN-A3', '2026-12-22', '2027-01-15'),
    agreement('SYN-A4', '2026-12-22', '2027-06-30', { legalEntity: 'C2' }),
  ]);
  deepEqual(outline(rowsOf(net)), ['C1 3', 'SYN-A3@v1', 'SYN-A1@v1', 'SYN-A2@v1', 'C2 1', 'SYN-A4@v1']);
  deepEqual(outline(rowsOf(net, { companyId: 'C2' })), ['C2 1', 'SYN-A4@v1']);
});

// Covers: 同一编号的各版在一行；续签接着的是最后一版已发布的，审批稿不算；排序看它而不看审批稿。
test('同一编号的各版排成一行，审批中的新版接在后面', () => {
  const net = network([agreement('SYN-A1', '2026-12-22', '2027-01-15'), agreement('SYN-A2', '2026-12-22', '2027-03-31')], [draft('SYN-A1', 'v2', '2027-01-16', '2027-09-30')]);
  const rows = rowsOf(net);
  deepEqual(outline(rows), ['C1 2', 'SYN-A1@v1 SYN-A1@v2', 'SYN-A2@v1']);
  const [line] = lines(rows);
  deepEqual([line.lead.key, line.tail?.agreement.key, line.lanes], ['SYN-A1@v1', 'SYN-A1@v1', 1]);
  // 筛的是审批中的，点进去就是审批稿；整行还在。
  const [reviewing] = lines(rowsOf(net, { task: 'review' }));
  deepEqual([reviewing.lead.key, reviewing.bars.length], ['SYN-A1@v2', 2]);
});

// Covers: 变更发布了、旧版还没截止时两版同时有效，各占一层；接在后面的不另起一层。
test('时间上重叠的两版错开成两层', () => {
  const net = network([
    agreement('SYN-A1', '2026-07-01', '2027-06-30'),
    agreement('SYN-A1', '2026-12-01', '2027-06-30', { version: 'v2', publishedAt: start('2026-12-01') }),
    agreement('SYN-A2', '2026-07-01', '2026-12-21'),
    agreement('SYN-A2', '2026-12-22', '2027-12-21', { version: 'v2', publishedAt: start('2026-12-01') }),
  ]);
  const rows = rowsOf(net);
  deepEqual(outline(rows), ['C1 2', 'SYN-A1@v1 SYN-A1@v2^1', 'SYN-A2@v1 SYN-A2@v2']);
  deepEqual(lines(rows).map((r) => r.lanes), [2, 1]);
});

// Covers: 还在用的协议下面的旧版一直画着，早就出了图的不画；整份都结束的要勾了才列，数的是份数不是版数。
test('旧版跟着还在用的那一版，整份结束的另算', () => {
  const ended = { events: [{ action: 'TERMINATED', actor: 'SYN', at: start('2026-11-01') }] };
  const net = network([
    agreement('SYN-A1', '2024-01-01', '2024-12-31'),
    agreement('SYN-A1', '2026-08-01', '2026-12-21', { version: 'v2', publishedAt: start('2026-08-01') }),
    agreement('SYN-A1', '2026-12-22', '2027-12-21', { version: 'v3', publishedAt: start('2026-12-01') }),
    agreement('SYN-A2', '2026-01-01', '2027-12-31', ended),
    agreement('SYN-A3', '2025-01-01', '2025-12-31', { events: [{ action: 'TERMINATED', actor: 'SYN', at: start('2025-06-01') }] }),
  ]);
  deepEqual(outline(rowsOf(net)), ['C1 1', 'SYN-A1@v2 SYN-A1@v3']);
  deepEqual([endedLineCount(net, ''), endedLineCount(net, 'C1'), endedLineCount(net, 'C2')], [2, 2, 0]);
  const rows = rowsOf(net, { ended: true });
  deepEqual(outline(rows), ['C1 3', 'SYN-A1@v2 SYN-A1@v3', 'SYN-A2@v1', 'SYN-A3@v1']);
  equal(lines(rows)[1].tail, undefined);
});

// Covers: 同起点重发的旧版整段退役，画到退役那天为止，不与接手的那一版并排。
test('退役的旧版画到退役那天', () => {
  const net = network([
    agreement('SYN-A1', '2026-12-01', '2027-12-31', { status: 'RETIRED', retiredAt: start('2026-12-10') }),
    agreement('SYN-A1', '2026-12-01', '2027-12-31', { version: 'v2', publishedAt: start('2026-12-10') }),
  ]);
  const [line] = lines(rowsOf(net));
  deepEqual(line.bars.map((b) => [b.agreement.record.version, day(b.to)]), [['v1', '2026-12-10'], ['v2', '2028-01-01']]);
});

// Covers: 尺子照全部在用协议定、对齐月初，往后留出续一年的余地并收在季度头上；老协议与很远的截止日不把图拉长。
test('时间尺对齐月初，留出续一年的余地', () => {
  const span = (...agreements: SupplierAgreementRecord[]) => {
    const { from, to } = timeScaleOf(network(agreements), now, zone);
    return [day(from), day(to)];
  };
  deepEqual(span(agreement('SYN-A1', '2026-12-22', '2027-12-31')), ['2026-12-01', '2029-01-01']);
  deepEqual(span(agreement('SYN-A1', '2026-12-22', '2027-01-15')), ['2026-12-01', '2028-04-01']);
  deepEqual(span(agreement('SYN-A1', '2020-01-01', '2036-12-31')), ['2026-06-01', '2030-01-01']);
  deepEqual(span(), ['2026-12-01', '2028-01-01']);
});

test('刻度按季度写，一月写年份', () => {
  const scale = { from: Date.parse(start('2027-03-01')), to: Date.parse(start('2028-04-01')) };
  deepEqual(timeTicksOf(scale, 3, zone).map((t) => t.label), ['4月', '7月', '10月', '2028年']);
  deepEqual(timeTicksOf(scale, 6, zone).map((t) => t.label), ['7月', '2028年']);
  deepEqual(timeTicksOf(scale, 3, zone).map((t) => day(t.at)), ['2027-04-01', '2027-07-01', '2027-10-01', '2028-01-01']);
});

// Covers: 拖得动的是最后一版已发布的；续不了的、长期有效的、右边没地方的、整份都结束的都拖不动。
test('右端拖得动的只有续得了又还有地方的那一版', () => {
  const net = network([
    agreement('SYN-A1', '2026-12-22', '2027-06-30'),
    agreement('SYN-A2', '2026-12-22', ''),
    agreement('SYN-A3', '2026-12-22', '2036-12-31'),
    agreement('SYN-A4', '2026-01-01', '2027-12-31', { events: [{ action: 'TERMINATED', actor: 'SYN', at: start('2026-11-01') }] }),
  ]);
  const rows = lines(rowsOf(net, { ended: true }));
  const pullable = (issue: string) => rows.flatMap((r) => pullableBar(r, timeScaleOf(net, now, zone), () => issue)?.agreement.key ?? []);
  deepEqual(pullable(''), ['SYN-A1@v1']);
  deepEqual(pullable('该协议已有审批稿，请先处理'), []);
});

// Covers: 右端停在月末与正好满一年、两年的那天；短于一周的月末跳过；拖出图外的不给。
test('右端停在月末，或正好续满一年、两年', () => {
  const net = network([agreement('SYN-A1', '2026-12-22', '2027-01-25'), agreement('SYN-A2', '2026-12-22', '2027-12-31')]);
  const [a] = net.agreements;
  const reach = renewalReachOf(a, timeScaleOf(net, now, zone), now, zone);
  deepEqual([reach.until, reach.startDay, reach.startText, reach.lapsed], ['2027-01-25', '2027-01-26', '2027-01-26', false]);
  deepEqual(reach.stops.slice(0, 2).map((s) => s.until), ['2027-02-28', '2027-03-31']);
  deepEqual(reach.stops.filter((s) => s.until.endsWith('-25')).map((s) => s.until), ['2028-01-25']);
  equal(reach.stops[reach.stops.length - 1].until, '2028-12-31');
  ok(reach.stops.every((s, i) => !i || s.at > reach.stops[i - 1].at));

  const at = (d: string) => Date.parse(start(d));
  equal(renewalStopNear(reach, at('2027-01-20')), null);
  equal(renewalStopNear(reach, at('2027-02-05')), null);
  equal(renewalStopNear(reach, at('2027-02-18'))?.until, '2027-02-28');
  equal(renewalStopNear(reach, at('2028-01-22'))?.until, '2028-01-25');
  equal(renewalStopNear(reach, at('2035-01-01'))?.until, '2028-12-31');
});

// Covers: 图上说的起止就是续签表单填好的起止；原协议过了期从今天起，不说「接上」。
test('提示里的起止与续签表单填的是同一对日子', () => {
  const net = network([agreement('SYN-A1', '2026-12-22', '2027-01-15'), agreement('SYN-A2', '2026-01-01', '2026-11-30')]);
  const scale = timeScaleOf(net, now, zone);
  const words = (index: number, until: string) => {
    const reach = renewalReachOf(net.agreements[index], scale, now, zone);
    const stop = reach.stops.find((s) => s.until === until)!;
    const form = renewalDates(net.agreements[index].record, new Date(now), zone, until);
    deepEqual([form.effectiveStartsAt.slice(0, 10), agreementInstant(form.effectiveEndsAt, zone)], [reach.startDay, new Date(stop.at).toISOString().replace('.000', '')]);
    return renewalWords(reach, stop, stop.at);
  };
  deepEqual(words(0, '2027-09-30'), { title: '续签到 2027-09-30', note: '新版从 2027-01-16 接上，共 8 个月 15 天', tone: 'go' });
  deepEqual(words(0, '2028-01-15').note, '新版从 2027-01-16 接上，共 1 年');
  deepEqual(words(1, '2027-12-21').note, '原协议已到期，新版从今天起，共 1 年');

  const reach = renewalReachOf(net.agreements[0], scale, now, zone);
  equal(renewalWords(reach, null, reach.endsAt).note, '向右拖，续签到新的截止日');
  equal(renewalWords(reach, null, Date.parse(start('2027-01-02'))).tone, 'no');
});

test('一段有多长：月末对月末也数得准', () => {
  equal(spanText('2027-01-01', '2027-12-31'), '1 年');
  equal(spanText('2027-01-16', '2028-03-20'), '1 年 2 个月 5 天');
  equal(spanText('2027-01-31', '2027-02-28'), '1 个月');
  equal(spanText('2028-02-29', '2029-02-28'), '1 年');
  equal(spanText('2027-02-01', '2027-02-10'), '10 天');
});

// Covers: 条上的字从全到简；在用的不重复说已生效；快到期的说还剩几天；放不进条里写到右边空处。
test('条上写得下多少写多少', () => {
  const net = network(
    [agreement('SYN-A1', '2026-12-22', '2027-06-30'), agreement('SYN-A2', '2026-12-22', '2027-01-15'), agreement('SYN-A3', '2026-01-01', '2026-11-30'), agreement('SYN-A4', '2026-12-22', '')],
    [draft('SYN-A2', 'v2', '2027-01-16', '2027-09-30')],
  );
  const texts = net.agreements.map((a) => barTextsOf(a, now));
  deepEqual(texts, [
    ['v1 · 至 2027-06-30', 'v1'],
    ['v1 · 至 2027-01-15，还剩 25 天', 'v1 · 至 2027-01-15', 'v1'],
    ['v1 已到期 · 至 2026-11-30', 'v1 已到期', 'v1'],
    ['v1 · 长期', 'v1'],
    ['v2 待审批 · 至 2027-09-30', 'v2 待审批', 'v2'],
  ]);
  deepEqual(net.agreements.map(barToneOf), ['on', 'warn', 'warn', 'on', 'draft']);
  deepEqual(placeBarText(texts[0], 140, 0), { text: 'v1 · 至 2027-06-30', outside: false });
  deepEqual(placeBarText(texts[1], 20, 400), { text: 'v1 · 至 2027-01-15，还剩 25 天', outside: true });
  deepEqual(placeBarText(texts[1], 20, 0), { text: 'v1', outside: false });
  equal(placeBarText(texts[1], 5, 0), null);
});

test('提醒期按协议自己的天数；关了提醒、长期与没发布的没有', () => {
  const net = network(
    [agreement('SYN-A1', '2026-12-22', '2027-06-30'), agreement('SYN-A2', '2026-12-22', '2027-06-30', { profile: { name: 'SYN', services: [], reminderDays: 0 } }), agreement('SYN-A3', '2026-12-22', '')],
    [draft('SYN-A1', 'v2', '2027-07-01', '2027-09-30')],
  );
  const from = lines(rowsOf(net)).flatMap((r) => r.bars.map((b) => [b.agreement.key, reminderFrom(b)] as const));
  deepEqual(from.map(([key, at]) => [key, at === null ? null : day(at)]), [['SYN-A1@v1', '2027-06-01'], ['SYN-A1@v2', null], ['SYN-A2@v1', null], ['SYN-A3@v1', null]]);
});

// Covers: 上下换行、左右换版，到头停住；光标停在旧版上时上下照样从这一行走。
test('方向键上下换行，左右换同一份的另一版', () => {
  const net = network([agreement('SYN-A1', '2026-12-22', '2027-01-15'), agreement('SYN-A2', '2026-12-22', '2027-03-31')], [draft('SYN-A1', 'v2', '2027-01-16', '2027-09-30')]);
  const rows = rowsOf(net);
  const walk = (spot: string | null, ...keys: string[]) => keys.reduce<string | null>((s, key) => timeStep(rows, s, key) ?? s, spot);
  equal(walk(null, 'ArrowDown'), 'company:C1');
  equal(walk(null, 'ArrowDown', 'ArrowDown'), 'agreement:SYN-A1@v1');
  equal(walk('agreement:SYN-A1@v1', 'ArrowRight'), 'agreement:SYN-A1@v2');
  equal(walk('agreement:SYN-A1@v2', 'ArrowRight'), 'agreement:SYN-A1@v2');
  equal(walk('agreement:SYN-A1@v2', 'ArrowDown', 'ArrowDown'), 'agreement:SYN-A2@v1');
  equal(walk('agreement:SYN-A2@v1', 'Home'), 'company:C1');
  equal(timeRowAt(rows, 'agreement:SYN-A1@v2'), 1);
  equal(timeStep(rows, 'company:C1', 'ArrowRight'), null);
  equal(timeStep([], null, 'ArrowDown'), null);
});
