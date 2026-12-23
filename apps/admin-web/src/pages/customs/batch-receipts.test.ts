import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { ReceiptRow } from './batch-plan';
import { emptyReceipt, parseReceipts, receiptGaps, receiptInstant, receiptText } from './batch-receipts';

const zone = 'Asia/Shanghai';

const rowOf = (number: string, over: Partial<ReceiptRow> = {}): ReceiptRow => ({
  key: `CASE-${number}`,
  number,
  unit: `DU-${number}`,
  gaps: [],
  version: `V-${number}`,
  attempt: 1,
  sent: false,
  accepted: false,
  role: 'SYN-CUSTOMS',
  record: {
    case: `CASE-${number}`,
    jurisdiction: 'SYN',
    direction: 'EXPORT',
    procedure: 'SYN-PROC',
    obligation: 'SYN-PROC/SYN-WB-1',
    establishedAt: '',
    parcels: [{ parcel: `DPCL-${number}`, customer: 'SYN', sourceRef: 'SYN' }],
    roles: [],
    units: [],
  },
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

test('时刻：带时区的照认，不成日子的不认', () => {
  equal(receiptInstant('2026-12-23T14:05:00+08:00', zone), '2026-12-23T06:05:00.000Z');
  equal(receiptInstant('2026-13-40 14:05', zone), null);
  equal(receiptInstant('14:05', zone), null);
});

test('还差什么：没填时间的不办；没递交过的先补递交；登海关结果要有受理号与机构', () => {
  const shared = { original: 'SYN-MAIL-1', role: '' };
  const at = '2026-12-23T06:00:00Z';
  equal(receiptGaps(rowOf('A'), emptyReceipt, shared).length, 1);
  deepEqual(receiptGaps(rowOf('A'), { ...emptyReceipt, lodgedAt: at }, shared), []);
  deepEqual(receiptGaps(rowOf('A'), { ...emptyReceipt, releasedAt: at }, shared), ['还没记过递交，先填递交时间', '填受理号']);
  deepEqual(receiptGaps(rowOf('A', { sent: true, role: '' }), { ...emptyReceipt, number: '1', releasedAt: at }, { original: '', role: '' }), [
    '填发出机构',
    '填所凭原件',
  ]);
  deepEqual(receiptGaps(rowOf('A', { sent: true }), { ...emptyReceipt, number: '1', releasedAt: '未填全' }, shared), ['放行时间没填全']);
  // 清单上只有登过的两步：没有东西可送，不能说成可以办。
  deepEqual(receiptGaps(rowOf('A', { sent: true, accepted: true }), { ...emptyReceipt, number: '1', lodgedAt: at, acceptedAt: at }, shared), [
    '清单上的这几步都登过了，等下一步的回执',
  ]);
});

test('回执原文：贴进来的照留，手填的写成一句', () => {
  equal(receiptText({ ...emptyReceipt, raw: '原样一行' }, 'RELEASE_RESULT'), '原样一行');
  equal(receiptText({ ...emptyReceipt, number: '5316', releasedAt: '2026-12-23T06:00:00Z' }, 'RELEASE_RESULT'), '受理号 5316，2026-12-23 06:00:00 UTC 放行');
});
