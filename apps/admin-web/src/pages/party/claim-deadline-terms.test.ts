import { deepEqual, equal, ok } from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  claimDeadlineExample,
  claimDeadlineText,
  claimMaterialDirectory,
  inClaimOrder,
  lossStartsOnDelivery,
  minimumMaterialsText,
  naturalDaysCalendar,
  naturalDaysZoneOf,
  rowLeavingLossUncovered,
  startEventDirectoryOf,
} from './claim-deadline-terms';

const delivered = 'REFCFG-1:visibility-exception/first-claim-start-events/DELIVERED@1';
const accepted = 'REFCFG-1:visibility-exception/first-claim-start-events/ORDER-ACCEPTED@1';
const invoice = 'REFCFG-1:visibility-exception/claim-materials/COMMERCIAL-INVOICE@1';
const titles = new Map([
  [delivered, '签收'],
  [accepted, '接单'],
  [invoice, '商业发票'],
]);
const shanghai = naturalDaysCalendar('Asia/Shanghai');

// 目录名是前后端各写一份的串：对不上时候选整格为空、期限却登得进去。照随产品发布的那几份文件核。
test('各种期限的起算事件与索赔材料，目录都是随产品发布的那几个', () => {
  const root = '../../referenceconfig/';
  for (const kind of ['FIRST_CLAIM', 'MATERIAL_SUPPLEMENT', 'CONCLUSION_REVIEW']) {
    const directory = startEventDirectoryOf(kind);
    ok(directory !== null && readdirSync(root + directory, { withFileTypes: true }).length > 0, kind);
  }
  ok(readdirSync(root + claimMaterialDirectory, { withFileTypes: true }).length > 0);
  equal(startEventDirectoryOf(''), null);
  const first = JSON.parse(readFileSync(`${root}${startEventDirectoryOf('FIRST_CLAIM')}DELIVERED@1.json`, 'utf8')) as { identifier: string; version: number };
  equal(`REFCFG-1:${first.identifier}@${first.version}`, delivered);
});

test('日历串只认带时区的自然日', () => {
  equal(naturalDaysZoneOf(shanghai), 'Asia/Shanghai');
  equal(naturalDaysZoneOf('NATURAL-DAYS:'), null);
  equal(naturalDaysZoneOf('NATURAL-DAYS:Nowhere/Land'), null);
  equal(naturalDaysZoneOf('IDP-CALENDAR-NATURAL-DAYS'), null);
});

test('一行期限的说法：系统算得了的说中文，手写的照原样显并点明算不出；名称还没读回时不说算不出', () => {
  const row = { kind: 'FIRST_CLAIM', startEvent: delivered, days: 14, calendar: shanghai };
  equal(claimDeadlineText(row, titles), '客户首次索赔期限：签收后 14 天，按中国标准时间');
  equal(claimDeadlineText({ ...row, claimKind: 'LOSS', startEvent: accepted, days: 30 }, titles), '客户首次索赔期限（丢失）：接单后 30 天，按中国标准时间');
  equal(
    claimDeadlineText({ ...row, startEvent: 'IDP-EVENT-DELIVERED', calendar: 'IDP-CALENDAR' }, titles),
    '客户首次索赔期限：IDP-EVENT-DELIVERED 后 14 天，日历 IDP-CALENDAR（系统算不出截止日）',
  );
  ok(!claimDeadlineText(row, new Map()).includes('算不出'));
});

test('最低材料的说法：类型与材料都显名称，租户自己写的照原样', () => {
  equal(minimumMaterialsText({ claimKind: 'DAMAGE', materials: [invoice, 'SYN-DOC-01'] }, titles), '破损：商业发票、SYN-DOC-01');
  equal(minimumMaterialsText({ claimKind: 'SYN-KIND', materials: [] }, titles), 'SYN-KIND：无');
});

// 与服务端 NaturalDaysDeadline 的口径同一个：起算当天不算，第 N 天结束为止；起算那天按规则的时区认，不按看页面的人的时区认。
test('例子：起算当天不算，按规则的时区认那一天，跨年带上年份；有一格系统算不了就没有例子', () => {
  const row = { kind: 'FIRST_CLAIM', startEvent: delivered, days: 14, calendar: shanghai };
  const now = new Date('2026-12-01T02:00:00Z');
  equal(claimDeadlineExample(row, titles, now), '当天不算，从第二天数起。例如 12 月 1 日签收，最晚 12 月 15 日 24:00（中国标准时间）前提出索赔。');
  ok(claimDeadlineExample(row, titles, new Date('2026-12-01T17:00:00Z'))?.includes('例如 12 月 2 日签收，最晚 12 月 16 日'));
  ok(claimDeadlineExample({ ...row, days: 60 }, titles, now)?.includes('最晚 2027 年 1 月 30 日 24:00'));
  for (const broken of [{ days: undefined }, { days: 0 }, { days: 1.5 }, { days: 99_999_999 }, { startEvent: 'SYN-EVENT' }, { calendar: 'SYN-CALENDAR' }]) {
    equal(claimDeadlineExample({ ...row, ...broken }, titles, now), null, JSON.stringify(broken));
  }
});

test('丢件没有签收：全部类型从签收起算、又没给丢失单列时点那一行；随合同适用的版本不提', () => {
  const general = { kind: 'FIRST_CLAIM', claimKind: '', startEvent: delivered };
  const review = { kind: 'CONCLUSION_REVIEW', claimKind: '', startEvent: '' };
  const loss = { kind: 'FIRST_CLAIM', claimKind: 'LOSS', startEvent: accepted };
  equal(rowLeavingLossUncovered([review, general], false), 1);
  equal(rowLeavingLossUncovered([general], true), null);
  equal(rowLeavingLossUncovered([general, loss], false), null);
  equal(rowLeavingLossUncovered([{ ...general, startEvent: accepted }], false), null);
  equal(rowLeavingLossUncovered([{ ...general, claimKind: 'DAMAGE' }], false), null);
  equal(lossStartsOnDelivery({ ...loss, startEvent: delivered }), true);
  equal(lossStartsOnDelivery(loss), false);
  equal(lossStartsOnDelivery(general), false);
});

// Covers: 读口按期限代码的字母序给行，列表与预览照办事的先后念。
test('索赔期限按先提出、再补充、后复核排，同一种的照原次序，不认得的排最后', () => {
  const rows = [
    { kind: 'SYN-UNKNOWN', at: 1 },
    { kind: 'CONCLUSION_REVIEW', at: 2 },
    { kind: 'FIRST_CLAIM', at: 3 },
    { kind: 'MATERIAL_SUPPLEMENT', at: 4 },
    { kind: 'FIRST_CLAIM', at: 5 },
  ];
  deepEqual(inClaimOrder(rows).map((row) => row.at), [3, 5, 4, 2, 1]);
});
