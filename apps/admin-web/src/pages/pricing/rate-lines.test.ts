import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import { gapsIn, lineIssues, linesOf, parseRateTable, periodsOf, retime, timedLines, withoutLine, type RateLine } from './rate-lines';

const zone = 'Asia/Shanghai';
const line = (from: string, value: string, of: Partial<RateLine> = {}): RateLine => ({ from, until: '', value, evidence: '', ...of });
const day = (d: string) => new Date(d + 'T00:00:00+08:00').toISOString().replace('.000Z', 'Z');

// Covers: 只填从哪天起；到哪天接到下一期，最后一期一直用，前面带过来的末期接到新一期。
test('几行写成几期，首尾自己接上', () => {
  deepEqual(periodsOf([line('2026-12-08', '7.1'), line('2026-12-01', ' 7.0 ', { evidence: 'SYN-1' })], [], zone), [
    { startsAt: day('2026-12-01'), endsAt: day('2026-12-08'), value: '7.0', evidenceRef: 'SYN-1' },
    { startsAt: day('2026-12-08'), value: '7.1' },
  ]);
  const before = [{ startsAt: day('2026-11-01'), endsAt: day('2026-12-01'), value: '6.9' }, { startsAt: day('2026-12-01'), value: '7.0' }];
  deepEqual(periodsOf([line('2027-01-01', '7.2')], before, zone).map((p) => p.endsAt), [day('2026-12-01'), day('2027-01-01'), undefined]);
  // 旺季金额写了最后一天的含那一天，两段之间空着。
  const season = periodsOf([line('2026-10-01', '2', { until: '2026-12-31' }), line('2027-10-01', '3', { until: '2027-12-31' })], [], zone);
  deepEqual(season.map((p) => p.endsAt), [day('2027-01-01'), day('2028-01-01')]);
  deepEqual(gapsIn(season, zone), [{ from: '2027-01-01', until: '2027-09-30' }]);
});

// Covers: 册上带出来再原样登回去，起止不变；带钟点的整张按时刻摆。
test('带出来再写回去不变', () => {
  const plain = [{ startsAt: day('2026-11-01'), endsAt: day('2026-12-01'), value: '6.9' }, { startsAt: day('2026-12-01'), endsAt: day('2027-01-01'), value: '7.0' }];
  deepEqual(linesOf(plain, zone).map((l) => [l.from, l.until]), [['2026-11-01', ''], ['2026-12-01', '2026-12-31']]);
  deepEqual(periodsOf(linesOf(plain, zone), [], zone), plain);
  const timed = [{ startsAt: '2026-12-01T01:30:00Z', endsAt: '2026-12-02T01:30:00Z', value: '7' }, { startsAt: '2026-12-02T01:30:00Z', value: '7.1' }];
  equal(timedLines(linesOf(timed, zone)), true);
  deepEqual(periodsOf(linesOf(timed, zone), [], zone), timed);
  // 止点写到 23:59:59 的，秒也留着；零点起的那一格照样摆成带钟点的，不然显示成空的。
  const seconds = [{ startsAt: day('2026-12-01'), endsAt: '2026-12-31T15:59:59Z', value: '7' }];
  deepEqual(linesOf(seconds, zone).map((l) => [l.from, l.until]), [['2026-12-01T00:00', '2026-12-31T23:59:59']]);
  deepEqual(periodsOf(linesOf(seconds, zone), [], zone), seconds);
});

// Covers: 最后一天含当天，换成时刻是次日零点；零点到的换回前一天。来回换一次，送出去的起止不变。
test('按天和按钟点之间换，起止不变', () => {
  const plain = [line('2026-12-01', '7', { until: '2026-12-31' })];
  deepEqual(retime(plain, true).map((l) => [l.from, l.until]), [['2026-12-01T00:00', '2027-01-01T00:00']]);
  deepEqual(retime(retime(plain, true), false), plain);
  deepEqual(periodsOf(retime(plain, true), [], zone), periodsOf(plain, [], zone));
  deepEqual(retime([line('2026-12-01T09:30', '7', { until: '2026-12-31T18:00' })], false).map((l) => [l.from, l.until]), [['2026-12-01', '2026-12-31']]);
});

// Covers: 去掉末期，前一期在册上写着的止点摆回来，不变成一直用；新填的几行本来就没有止点，去掉后面的照旧接着用。
test('去掉一期不把前一期变成一直用', () => {
  const season = [{ startsAt: day('2026-10-01'), endsAt: day('2026-12-01'), value: '2' }, { startsAt: day('2026-12-01'), endsAt: day('2027-01-16'), value: '3' }];
  const lines = linesOf(season, zone);
  deepEqual(periodsOf(withoutLine(lines, 1), [], zone), [season[0]]);
  deepEqual(periodsOf(withoutLine(retime(lines, true), 1), [], zone), [season[0]]);
  deepEqual(withoutLine([line('2026-12-01', '7'), line('2026-12-08', '8')], 1), [line('2026-12-01', '7')]);
});

// Covers: 空行不算；没日期、不是数字、同一天、早于已登过的最后一期、最后一天压到下一期，各标在自己那一格。
test('哪一格不对标在哪一格', () => {
  deepEqual(lineIssues([line('', '')], [], zone), { 0: { value: '要填' } });
  deepEqual(lineIssues([line('2026-12-01', '7'), line('', '')], [], zone), {});
  deepEqual(lineIssues([line('', '7,1')], [], zone), { 0: { from: '选从哪天起', value: '只能填数字' } });
  deepEqual(Object.keys(lineIssues([line('2026-12-01', '7'), line('2026-12-01', '8')], [], zone)), ['1']);
  equal(lineIssues([line('2026-12-01', '7', { until: '2026-12-10' }), line('2026-12-08', '8')], [], zone)[0].until, '压到下一期了');
  equal(lineIssues([line('2026-12-01', '7', { until: '2026-11-30' })], [], zone)[0].until, '早于开始那天');
  equal(lineIssues([line('2026-12-01', '7')], [{ startsAt: day('2026-12-01'), value: '7' }], zone)[0].from, '要晚于已经登过的最后一期，改旧的用「更正」');
});

// Covers: Excel 复制的、CSV 的都认；表头跳过，百分号与千分位去掉，认不出的报出来不悄悄丢。
test('认粘进来的两列', () => {
  deepEqual(parseRateTable('日期\t费率\n2026/12/7\t20.25%\n2026-12-14\t1,020.5\tSYN-7'), {
    lines: [line('2026-12-07', '20.25'), line('2026-12-14', '1020.5', { evidence: 'SYN-7' })],
    skipped: [],
  });
  deepEqual(parseRateTable('2026年12月1日,2026-12-31,1.5\n合计,,3'), { lines: [line('2026-12-01', '1.5', { until: '2026-12-31' })], skipped: ['合计,,3'] });
  deepEqual(parseRateTable('2026-12-01 09:30\t7.1').lines[0].from, '2026-12-01T09:30');
  // 首行有数值的不是表头；逗号说不准是小数还是千分位的也报出来。
  deepEqual(parseRateTable('12/01/2026\t7.1\n2026-12-08\t7.2\n2026-12-15\t7,12'), { lines: [line('2026-12-08', '7.2')], skipped: ['12/01/2026\t7.1', '2026-12-15\t7,12'] });
  // 有的带钟点有的不带，一律按时刻摆。
  deepEqual(parseRateTable('2026-12-01\t7.1\n2026-12-02 09:30\t7.2').lines.map((l) => l.from), ['2026-12-01T00:00', '2026-12-02T09:30']);
});
