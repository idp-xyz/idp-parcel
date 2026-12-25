import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { ReceiptRow } from './case-plan';
import { customsManualLodgementDecision, customsResultEntryDecision } from '../operator-grants';
import { emptyReceipt, parseReceipts, receiptDoubt, receiptGaps, receiptInstant, receiptNow, receiptText } from './case-receipts';
import { caseOf } from './case-samples';

const zone = 'Asia/Shanghai';
const now = Date.parse('2026-12-23T08:00:00Z');
const rowOf = (number: string, over: Partial<ReceiptRow> = {}): ReceiptRow => ({
  key: `CASE-${number}`,
  number,
  unit: `DU-${number}`,
  gaps: [],
  alone: '',
  version: `V-${number}`,
  fixedAt: '2026-12-23T00:00:00Z',
  attempt: 1,
  sent: false,
  accepted: false,
  sentAt: '',
  acceptedAt: '',
  role: 'SYN-CUSTOMS',
  record: caseOf({ case: `CASE-${number}`, obligation: 'SYN-PROC/SYN-WB-1', parcels: [{ parcel: `DPCL-${number}`, customer: 'SYN', sourceRef: 'SYN' }] }),
  ...over,
});

test('没有表头按固定顺序认，时间按页面时区读，原文整行留下', () => {
  const { entries, problems } = parseReceipts('SYN-CC-1\t5316\t2026-12-23 14:00\t2026/12/23 9:05\t', [rowOf('SYN-CC-1')], zone);
  deepEqual(problems, []);
  deepEqual(entries.get('CASE-SYN-CC-1'), {
    number: '5316',
    lodgedAt: '2026-12-23T06:00:00Z',
    acceptedAt: '2026-12-23T01:05:00Z',
    releasedAt: '',
    raw: 'SYN-CC-1\t5316\t2026-12-23 14:00\t2026/12/23 9:05',
  });
});

test('带表头照表头认列，多出来的列不理；包裹号不带前缀也认', () => {
  const text = '序号,放行时间,包裹号,受理号,备注\n1,2026-12-23 15:20,SYN-CC-1,5316,已核';
  const { entries, problems } = parseReceipts(text, [rowOf('SYN-CC-1')], zone);
  deepEqual(problems, []);
  const entry = entries.get('CASE-SYN-CC-1');
  deepEqual([entry?.number, entry?.releasedAt, entry?.acceptedAt], ['5316', '2026-12-23T07:20:00Z', '']);
});

test('认不出的、对得上两张的、重复的、时间写错的逐行说，别的行照填', () => {
  const rows = [rowOf('SYN-CC-1'), rowOf('SYN-CC-2')];
  const text = ['SYN-CC-9,1', 'SYN-WB-1,1', 'SYN-CC-1,1,2026-12-23 14:00', 'SYN-CC-1,2', 'SYN-CC-2,3,昨天下午'].join('\n');
  const { entries, problems } = parseReceipts(text, rows, zone);
  deepEqual([...entries.keys()], ['CASE-SYN-CC-1']);
  deepEqual(problems.map((problem) => problem.slice(0, 5)), ['第 1 行', '第 2 行', '第 4 行', '第 5 行']);
  ok(problems[1].includes('SYN-CC-1、SYN-CC-2'));
});

test('时刻：带时区的照认；不成日子的、只有时分的、带上下午的不认，不猜', () => {
  equal(receiptInstant('2026-12-23T14:05:00+08:00', zone), '2026-12-23T06:05:00.000Z');
  for (const text of ['2026-13-40 14:05', '14:05', '2026-12-23 2:05 PM', '2026-12-23 下午 2:05']) equal(receiptInstant(text, zone), null, text);
});

test('还差什么：没填时间的不办；没递交过的先补递交；录海关答复要有受理号与机构', () => {
  const shared = { original: 'SYN-MAIL-1', role: '' };
  const at = '2026-12-23T06:00:00Z';
  equal(receiptGaps(rowOf('A'), emptyReceipt, shared, now).length, 1);
  deepEqual(receiptGaps(rowOf('A'), { ...emptyReceipt, lodgedAt: at }, shared, now), []);
  deepEqual(receiptGaps(rowOf('A'), { ...emptyReceipt, releasedAt: at }, shared, now), ['还没记过递交，先填递交时间', '填受理号']);
  deepEqual(receiptGaps(rowOf('A', { sent: true, role: '' }), { ...emptyReceipt, number: '1', releasedAt: at }, { original: '', role: '' }, now), ['填发出机构', '填所凭原件']);
  deepEqual(receiptGaps(rowOf('A', { sent: true }), { ...emptyReceipt, number: '1', releasedAt: '未填全' }, shared, now), ['放行时间没填全']);
});

test('累计清单上登过的几步不再登，都登过的跳过；自己没有授予的留给有授予的人', () => {
  const at = '2026-12-23T06:00:00Z';
  const both = () => true;
  const whole = { ...emptyReceipt, number: '1', lodgedAt: at, acceptedAt: at, releasedAt: at };
  const fields = ({ entry }: ReturnType<typeof receiptNow>) => [entry.lodgedAt, entry.acceptedAt, entry.releasedAt].map(Boolean);
  const fresh = receiptNow(rowOf('A'), whole, both);
  deepEqual([fields(fresh), fresh.skipped], [[true, true, true], '']);
  deepEqual(fields(receiptNow(rowOf('A', { sent: true, accepted: true }), whole, both)), [false, false, true]);
  const done = receiptNow(rowOf('A', { sent: true, accepted: true }), { ...whole, releasedAt: '' }, both);
  deepEqual([fields(done), done.skipped], [[false, false, false], '这几步都登过了，这次不记']);
  const lodger = receiptNow(rowOf('A'), whole, (decision) => decision === customsManualLodgementDecision);
  deepEqual(fields(lodger), [true, false, false]);
  ok(lodger.skipped.startsWith('受理和放行要由有'), lodger.skipped);
  const clerk = receiptNow(rowOf('A'), whole, (decision) => decision === customsResultEntryDecision);
  deepEqual(fields(clerk), [false, false, false]);
  ok(clerk.skipped.startsWith('还没记过递交'), clerk.skipped);
  equal(receiptNow(rowOf('A'), emptyReceipt, both).skipped, '');
});

test('先后对不上的提醒：受理比递交早、放行比受理早；册上记的也算在内', () => {
  const [early, late] = ['2026-12-23T05:00:00Z', '2026-12-23T06:00:00Z'];
  const none = { sentAt: '', acceptedAt: '' };
  ok(receiptDoubt(none, { ...emptyReceipt, lodgedAt: late, acceptedAt: early }).startsWith('受理比递交还早'));
  ok(receiptDoubt({ sentAt: late, acceptedAt: '' }, { ...emptyReceipt, releasedAt: early }).startsWith('放行比递交还早'));
  equal(receiptDoubt({ sentAt: early, acceptedAt: early }, { ...emptyReceipt, releasedAt: late }), '');
});

test('表头缺受理号、缺单号的整份不填，说缺哪一列；只有单号与递交的照认', () => {
  const rows = [rowOf('SYN-CC-1')];
  const bad = parseReceipts('清关单号\t递交时间\t受理时间\nSYN-CC-1\t2026-12-23 14:00\t2026-12-23 15:00', rows, zone);
  deepEqual([bad.entries.size, bad.problems.length, bad.problems[0]?.includes('「受理号」')], [0, 1, true]);
  ok(parseReceipts('受理号,受理时间\n1,2026-12-23 15:00', rows, zone).problems[0].includes('「单号」'));
  const lodged = parseReceipts('清关单号\t递交时间\nSYN-CC-1\t2026-12-23 14:00', rows, zone);
  deepEqual([lodged.problems, lodged.entries.get('CASE-SYN-CC-1')?.lodgedAt], [[], '2026-12-23T06:00:00Z']);
});

test('时间不能晚于现在，递交不能早于提交申报', () => {
  const shared = { original: 'SYN-MAIL-1', role: '' };
  ok(receiptGaps(rowOf('A'), { ...emptyReceipt, lodgedAt: '2026-12-23T09:00:00Z' }, shared, now)[0].includes('不能晚于现在'));
  ok(receiptGaps(rowOf('A'), { ...emptyReceipt, lodgedAt: '2026-12-22T23:00:00Z' }, shared, now)[0].includes('不能早于'));
});

test('回执原文：贴进来的照留，手填的写成一句', () => {
  equal(receiptText({ ...emptyReceipt, raw: '原样一行' }, 'RELEASE_RESULT'), '原样一行');
  equal(receiptText({ ...emptyReceipt, number: '5316', releasedAt: '2026-12-23T06:00:00Z' }, 'RELEASE_RESULT'), '受理号 5316，2026-12-23 06:00:00 UTC 放行');
});
