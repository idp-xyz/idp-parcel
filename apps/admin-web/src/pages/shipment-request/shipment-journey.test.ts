import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { InitialRouteRecord } from '../network/api';
import {
  currentHolder,
  dispatchGapGuides,
  dispatchGapSentence,
  durationWords,
  handoverPartyLabel,
  handoverSentence,
  journeyStops,
  latestHandovers,
  legPath,
  legProgress,
  legStanding,
  nowStandingOf,
  objectRows,
  placeGapsOf,
  placeLinesOf,
  plannedFinalArrival,
  progressSteps,
  type ProgressFacts,
  selectedPlan,
  shortInstant,
  shortSpan,
  preparationSentence,
  selectedDeparture,
  shipmentRouteRows,
} from './shipment-journey';
import type { TransportHandoverRecord, TransportPreparationRecord } from '../operations/records-api';

function row(shipmentRequestId: string): InitialRouteRecord {
  return {
    customerAccountId: 'C',
    shipmentRequestId,
    acceptanceBaseline: 'B',
    declaredParcelId: 'DPCL-1',
    servicePurpose: 'EXPRESS',
    conclusion: 'ROUTE_FORMED',
    recordedAt: '2026-12-01T00:00:00Z',
  };
}

test('检索是包含匹配，只留下这一票的行', () => {
  deepEqual(
    shipmentRouteRows([row('SHR-1'), row('SHR-10'), row('OTHER')], 'SHR-1').map((item) => item.shipmentRequestId),
    ['SHR-1'],
  );
});

test('交付段的终点写成末端派送，网点段用给来的名称', () => {
  const label = (code: string) => (code === 'SHA' ? '上海' : code);
  equal(legPath({ kind: 'BETWEEN_NODES', from: 'SHA', to: 'SZX' }, label), '上海 → SZX');
  equal(legPath({ kind: 'DELIVERY', from: 'SIN', to: 'AREA' }, label), 'SIN → 末端派送');
});

test('包裹检索只留这个包裹；同一交接范围留最晚的一版', () => {
  const earlier = handover('SCOPE-1', '2026-11-28T01:00:00Z');
  const later = handover('SCOPE-1', '2026-11-28T02:00:00Z');
  const other = handover('SCOPE-2', '2026-11-28T03:00:00Z');
  deepEqual(
    latestHandovers(objectRows([earlier, later, { ...other, object: 'DPCL-OTHER' }], 'DPCL-1')).map((row) => row.judgedAt),
    ['2026-11-28T02:00:00Z'],
  );
});

test('交接、班次与派送缺口写成一句', () => {
  equal(handoverSentence('上海枢纽', '场外华东', 'HANDED_OVER'), '已交接 上海枢纽 → 场外华东');
  const places = new Map([['SYN-NODE-SHA-HUB', '上海枢纽']]);
  const offsites = new Map([['IDP-OFFSITE-CN-EAST', '华东场外']]);
  const parties = new Map([['IDP-PARTY-CARRIER-TRUNK', '中新干线承运']]);
  equal(handoverPartyLabel('SYN-NODE-SHA-HUB', places, offsites, parties), '上海枢纽');
  equal(handoverPartyLabel('IDP-OFFSITE-CN-EAST', places, offsites, parties), '华东场外');
  equal(handoverPartyLabel('IDP-PARTY-CARRIER-TRUNK', places, offsites, parties), '中新干线承运');
  equal(handoverPartyLabel('UNKNOWN', places, offsites, parties), 'UNKNOWN');
  const prepared: TransportPreparationRecord = {
    plannedLeg: '1',
    object: 'DPCL-1',
    rule: 'R',
    outcome: 'OPPORTUNITY_PREPARED',
    connection: 'C',
    fromNode: 'SHA',
    toNode: 'SZX',
    windowStart: '',
    windowEnd: '',
    demandSource: 'D',
    demand: [],
    selectedSchedule: 'IDP-SCHED/2026-11-28',
    candidates: [{ schedule: 'IDP-SCHED/2026-11-28', version: 1, departsAt: '2026-11-28T04:12:00Z', arrivesAt: '2026-11-28T05:12:00Z', verdict: 'FIT' }],
    judgedAt: '',
    recordedAt: '',
  };
  equal(selectedDeparture(prepared), '2026-11-28T04:12:00Z');
  equal(preparationSentence(prepared, '上海枢纽', '深圳口岸站', '04:12'), '上海枢纽 → 深圳口岸站 已选班次 IDP-SCHED/2026-11-28，出发 04:12');
  equal(dispatchGapSentence(['DELIVERY_CONDITION']), '派送还没形成，缺交付条件');
});

test('此刻持有是最晚一次交接的接收方', () => {
  const first = handover('A', '2026-11-28T01:00:00Z');
  first.receivedBy = 'OFF';
  const second = handover('B', '2026-11-28T05:00:00Z');
  second.receivedBy = 'SZX';
  equal(currentHolder([second, first])?.who, 'SZX');
  equal(currentHolder([]), null);
});

test('同一秒里的两次交接按系统记下的先后排：货在后接手的那一方，不看读口交回的次序', () => {
  const hop = (scope: string, recordedAt: string, fields: Partial<TransportHandoverRecord>) =>
    Object.assign(handover(scope, '2026-12-01T07:21:12Z'), { recordedAt }, fields);
  // 读口先交回后发生的那一次。
  const rows = [
    hop('2', '2026-12-01T07:21:12.600Z', { releasedBy: 'OFF', receivedBy: 'SZX', receivingNode: 'SZX' }),
    hop('1', '2026-12-01T07:21:12.500Z', { releasedBy: 'SHA', receivedBy: 'OFF', releasingNode: 'SHA', onwardNode: 'SZX' }),
  ];
  deepEqual(latestHandovers(rows).map((row) => row.scope), ['1', '2']);
  equal(currentHolder(rows)?.who, 'SZX');
  deepEqual(legProgress('SHA', 'SZX', latestHandovers(rows)), {
    releasedAt: '2026-12-01T07:21:12Z',
    via: 'OFF',
    arrivedAt: '2026-12-01T07:21:12Z',
  });
  // 同一范围的更正版落在同一秒：留后记下的那一版。
  const corrected = [hop('1', '2026-12-01T07:21:12.500Z', { version: 'v1' }), hop('1', '2026-12-01T07:21:12.900Z', { version: 'v2' })];
  deepEqual(latestHandovers(corrected).map((row) => row.version), ['v2']);
});

test('一段路程的交出看起点、到达看终点，中间那一方记成经手', () => {
  const out = handover('SHA-OUT', '2026-11-28T01:00:00Z');
  Object.assign(out, { releasedBy: 'SHA', receivedBy: 'OFF', releasingNode: 'SHA', onwardNode: 'SZX' });
  const into = handover('SZX-IN', '2026-11-28T05:00:00Z');
  Object.assign(into, { releasedBy: 'OFF', receivedBy: 'SZX', receivingNode: 'SZX' });
  const onward = handover('SZX-OUT', '2026-11-28T06:00:00Z');
  Object.assign(onward, { releasedBy: 'SZX', receivedBy: 'CARRIER', releasingNode: 'SZX', onwardNode: 'SIN' });

  deepEqual(legProgress('SHA', 'SZX', [onward, into, out]), {
    releasedAt: '2026-11-28T01:00:00Z',
    via: 'OFF',
    arrivedAt: '2026-11-28T05:00:00Z',
  });
  // 交出了、终点还没接到：只有交出与经手，不把起点交出写成走完。
  deepEqual(legProgress('SZX', 'SIN', [out, into, onward]), { releasedAt: '2026-11-28T06:00:00Z', via: 'CARRIER' });
  // 去向不是这一段终点的交出不算这一段的。
  deepEqual(legProgress('SHA', 'ELSEWHERE', [out, into]), {});
  deepEqual(legProgress('MISSING', 'SZX', [out, into]), {});
  // 拒收与待确认不算交出。
  const refused = handover('SHA-OUT', '2026-11-28T01:00:00Z');
  Object.assign(refused, { releasedBy: 'SHA', receivedBy: 'SZX', verdict: 'REFUSED' });
  deepEqual(legProgress('SHA', 'SZX', [refused]), {});
  // 起点直接交给终点：没有经手的一方，交出那一刻也就是到达。
  const direct = handover('DIRECT', '2026-11-28T02:00:00Z');
  Object.assign(direct, { releasedBy: 'SHA', receivedBy: 'SZX' });
  deepEqual(legProgress('SHA', 'SZX', [direct]), { releasedAt: '2026-11-28T02:00:00Z', arrivedAt: '2026-11-28T02:00:00Z' });
});

test('短时刻只留月日时分；同一天的尾巴只写时分', () => {
  equal(shortInstant('2026-11-28T04:12:30Z'), '11-28 04:12');
  equal(shortInstant('不是时刻'), '不是时刻');
  equal(shortSpan('2026-11-28T04:12:00Z', '2026-11-28T05:12:00Z', '→', '未到'), '11-28 04:12 → 05:12');
  equal(shortSpan('2026-11-28T21:12:00Z', '2026-11-29T05:12:00Z', '→', '未到'), '11-28 21:12 → 11-29 05:12');
  equal(shortSpan('2026-11-28T04:12:00Z', undefined, '→', '未到'), '11-28 04:12 → 未到');
});

test('间隔写成人话', () => {
  equal(durationWords(20_000), '1 分');
  equal(durationWords(43 * 60_000), '43 分');
  equal(durationWords(-(10 * 60 + 43) * 60_000), '10 小时 43 分');
  equal(durationWords(2 * 3_600_000), '2 小时');
  equal(durationWords((3 * 24 + 9) * 3_600_000 + 20 * 60_000), '3 天 9 小时');
  equal(durationWords(2 * 24 * 3_600_000), '2 天');
});

test('一段路程对着所选班次说早、晚、准点，或过了计划还没动', () => {
  const plan = { departsAt: '2026-11-28T04:00:00Z', arrivesAt: '2026-11-28T05:00:00Z' };
  const now = new Date('2026-11-28T06:30:00Z');
  deepEqual(legStanding(plan, { releasedAt: '2026-11-28T04:05:00Z', arrivedAt: '2026-11-28T05:00:20Z' }, now), {
    state: '已到达',
    note: '准点',
    late: false,
  });
  deepEqual(legStanding(plan, { releasedAt: '2026-11-28T04:05:00Z', arrivedAt: '2026-11-28T07:00:00Z' }, now), {
    state: '已到达',
    note: '比计划晚 2 小时',
    late: true,
  });
  deepEqual(legStanding(plan, { releasedAt: '2026-11-27T18:00:00Z', arrivedAt: '2026-11-27T18:17:00Z' }, now), {
    state: '已到达',
    note: '比计划早 10 小时 43 分',
    late: false,
  });
  // 交出了还没到：此刻过了计划到达才说。
  deepEqual(legStanding(plan, { releasedAt: '2026-11-28T04:05:00Z' }, now), { state: '在途', note: '已过计划到达 1 小时 30 分', late: true });
  deepEqual(legStanding(plan, { releasedAt: '2026-11-28T04:05:00Z' }, new Date('2026-11-28T04:30:00Z')), { state: '在途', late: false });
  // 没交出：此刻过了计划出发才说。
  deepEqual(legStanding(plan, {}, now), { state: '待出发', note: '已过计划出发 2 小时 30 分', late: true });
  deepEqual(legStanding(plan, {}, new Date('2026-11-28T03:00:00Z')), { state: '待出发', late: false });
  // 没选班次就没有可比的。
  deepEqual(legStanding(undefined, { releasedAt: '2026-11-28T04:05:00Z', arrivedAt: '2026-11-28T09:00:00Z' }, now), { state: '已到达', late: false });
  deepEqual(legStanding(undefined, {}, now), { state: '待出发', late: false });
});

test('计划到达只看路线最后一段网点段所选的班次', () => {
  const leg = (from: string, to: string, kind = 'BETWEEN_NODES') => ({
    reference: `${from}-${to}`, kind, from, to, responsible: 'R', earliest: '', latest: '', windowBasis: 'B',
  });
  const prepared = (from: string, to: string, arrivesAt?: string): TransportPreparationRecord => ({
    plannedLeg: `${from}-${to}`, object: 'DPCL-1', rule: 'R', outcome: arrivesAt ? 'OPPORTUNITY_PREPARED' : 'NO_CURRENT_OPPORTUNITY',
    connection: 'C', fromNode: from, toNode: to, windowStart: '', windowEnd: '', demandSource: 'D', demand: [],
    ...(arrivesAt
      ? { selectedSchedule: 'S', candidates: [{ schedule: 'S', version: 1, departsAt: '2026-11-29T07:00:00Z', arrivesAt, verdict: 'FIT' }] }
      : { candidates: [] }),
    judgedAt: '', recordedAt: '',
  });
  const legs = [leg('SHA', 'SZX'), leg('SZX', 'SIN'), leg('SIN', 'SCOPE', 'DELIVERY')];
  deepEqual(plannedFinalArrival(legs, [prepared('SHA', 'SZX', '2026-11-28T05:00:00Z'), prepared('SZX', 'SIN', '2026-11-29T08:00:00Z')]), {
    at: '2026-11-29T08:00:00Z',
    node: 'SIN',
  });
  // 最后一段没选班次：缺席，不拿前一段的到达顶。
  equal(plannedFinalArrival(legs, [prepared('SHA', 'SZX', '2026-11-28T05:00:00Z'), prepared('SZX', 'SIN')]), undefined);
  equal(selectedPlan(prepared('SZX', 'SIN')), undefined);
  equal(plannedFinalArrival(undefined, []), undefined);
});

test('进度每一步只看自己的记录；几件里只完成一部分算进行中', () => {
  const facts: ProgressFacts = {
    requestState: 'ACCEPTED',
    decidedAt: '2026-11-27T18:12:12Z',
    parcelCount: 1,
    intakeAt: ['2026-11-27T18:15:18Z'],
    releasedAt: ['2026-11-27T18:36:02Z'],
    movingParcels: 1,
    holderName: '新加坡场外',
    dispatchBlocked: 1,
    deliveredAt: [],
  };
  deepEqual(
    progressSteps(facts).map((item) => [item.name, item.state, item.note]),
    [
      ['受理', 'done', '11-27 18:12'],
      ['收寄', 'done', '11-27 18:15'],
      ['清关放行', 'done', '11-27 18:36'],
      ['运输', 'current', '在新加坡场外'],
      ['派送', 'blocked', '没形成'],
      ['签收', 'todo', ''],
    ],
  );
  // 放行还没有、运输已经在走：两格各说各的，不倒推。
  deepEqual(
    progressSteps({ ...facts, releasedAt: [], dispatchBlocked: 0 }).map((item) => item.state),
    ['done', 'done', 'todo', 'current', 'todo', 'todo'],
  );
  // 清关单立了、放行还没来：清关那一格在走，写等放行；没有清关单时照旧是还没开始。
  deepEqual(
    progressSteps({ ...facts, releasedAt: [], dispatchBlocked: 0, awaitingRelease: true })[2],
    { key: 'customs', name: '清关放行', state: 'current', note: '等放行' },
  );
  // 签收了、本系统没有放行记录：清关那一格照实说没有记录，不挑它当等放行的当前格。
  deepEqual(
    progressSteps({ ...facts, releasedAt: [], movingParcels: 0, dispatchBlocked: 0, deliveredAt: ['2026-11-28T03:00:00Z'] }).map(
      (item) => [item.name, item.state, item.note],
    ),
    [
      ['受理', 'done', '11-27 18:12'],
      ['收寄', 'done', '11-27 18:15'],
      ['清关放行', 'todo', '没有放行记录'],
      ['运输', 'done', ''],
      ['派送', 'done', ''],
      ['签收', 'done', '11-28 03:00'],
    ],
  );
  // 刚受理、什么都还没发生：第一格没开始的标成当前，说在等什么。
  deepEqual(
    progressSteps({ ...facts, intakeAt: [], releasedAt: [], movingParcels: 0, holderName: undefined, dispatchBlocked: 0 }).slice(1, 3),
    [
      { key: 'intake', name: '收寄', state: 'current', note: '等收寄' },
      { key: 'customs', name: '清关放行', state: 'todo', note: '' },
    ],
  );
  // 三件里收了两件。
  deepEqual(progressSteps({ ...facts, parcelCount: 3, intakeAt: ['2026-11-27T18:15:18Z', '2026-11-27T18:16:00Z'] })[1], {
    key: 'intake',
    name: '收寄',
    state: 'current',
    note: '2/3 件',
  });
  // 物流动态还没读回来：受理之后各步写正在读，不拿空的事实写成等收寄；没受理的票不受影响。
  deepEqual(
    progressSteps({ ...facts, intakeAt: [], releasedAt: [], movingParcels: 0, dispatchBlocked: 0, reading: true }).map((item) => [item.state, item.note]),
    [['done', '11-27 18:12'], ...Array.from({ length: 5 }, () => ['todo', '正在读…'])],
  );
  equal(progressSteps({ ...facts, requestState: 'SUBMITTED', reading: true })[1].note, '');
  // 两件签了一件：派送与签收都在走，各写几件里的几件。
  deepEqual(
    progressSteps({ ...facts, parcelCount: 2, dispatchBlocked: 0, deliveredAt: ['2026-11-30T02:00:00Z'] })
      .slice(4)
      .map((item) => [item.state, item.note]),
    [
      ['current', '1/2 件'],
      ['current', '1/2 件'],
    ],
  );
  // 都签收了：运输与派送跟着算完。
  deepEqual(
    progressSteps({ ...facts, dispatchBlocked: 0, deliveredAt: ['2026-11-30T02:00:00Z'] }).map((item) => item.state),
    ['done', 'done', 'done', 'done', 'done', 'done'],
  );
  // 没受理的三种：后面各步都还没开始。
  deepEqual(progressSteps({ ...facts, requestState: 'SUBMITTED' }).map((item) => item.state), ['current', 'todo', 'todo', 'todo', 'todo', 'todo']);
  equal(progressSteps({ ...facts, requestState: 'REJECTED' })[0].note, '已拒绝');
  equal(progressSteps({ ...facts, requestState: 'WITHDRAWN' })[0].state, 'blocked');
});

test('行程按站点排：到达取进站那段、交出取出站那段，经手方夹在两站之间，货在最近接手的一方', () => {
  const leg = (from: string, to: string, kind = 'BETWEEN_NODES') => ({
    reference: `${from}-${to}`, kind, from, to, responsible: 'R', earliest: '', latest: '', windowBasis: 'B',
  });
  const prepared = (from: string, to: string, departsAt: string, arrivesAt: string): TransportPreparationRecord => ({
    plannedLeg: `${from}-${to}`, object: 'DPCL-1', rule: 'R', outcome: 'OPPORTUNITY_PREPARED', connection: 'C', fromNode: from, toNode: to,
    windowStart: '', windowEnd: '', demandSource: 'D', demand: [], selectedSchedule: 'S',
    candidates: [{ schedule: 'S', version: 1, departsAt, arrivesAt, verdict: 'FIT' }], judgedAt: '', recordedAt: '',
  });
  const hop = (scope: string, at: string, fields: Partial<TransportHandoverRecord>) => Object.assign(handover(scope, at), fields);
  const handovers = [
    hop('1', '2026-11-27T18:26:00Z', { releasedBy: 'SHA', receivedBy: 'OFF-CN', releasingNode: 'SHA', onwardNode: 'SZX' }),
    hop('2', '2026-11-27T18:29:00Z', { releasedBy: 'OFF-CN', receivedBy: 'SZX', receivingNode: 'SZX' }),
    hop('3', '2026-11-27T18:43:00Z', { releasedBy: 'SZX', receivedBy: 'CARRIER', releasingNode: 'SZX', onwardNode: 'SIN' }),
  ];
  const stops = journeyStops(
    {
      legs: [leg('SHA', 'SZX'), leg('SZX', 'SIN')],
      preparations: [
        prepared('SHA', 'SZX', '2026-11-28T04:12:00Z', '2026-11-28T05:12:00Z'),
        prepared('SZX', 'SIN', '2026-11-28T21:12:00Z', '2026-11-28T22:12:00Z'),
      ],
      handovers,
      dispatchMissing: ['DELIVERY_CONDITION'],
    },
    new Date('2026-11-29T00:12:00Z'),
  );
  deepEqual(
    stops.map((stop) => [stop.kind, stop.place, stop.state, stop.note ?? '']),
    [
      ['node', 'SHA', 'done', ''],
      ['via', 'OFF-CN', 'done', ''],
      ['node', 'SZX', 'done', '早 10 小时 43 分'],
      ['via', 'CARRIER', 'current', ''],
      ['node', 'SIN', 'pending', '已过计划到达 2 小时'],
      ['recipient', '', 'blocked', '派送还没形成，缺交付条件'],
    ],
  );
  deepEqual([stops[2].arrivedAt, stops[2].releasedAt, stops[2].planArrive, stops[2].planDepart], [
    '2026-11-27T18:29:00Z',
    '2026-11-27T18:43:00Z',
    '2026-11-28T05:12:00Z',
    '2026-11-28T21:12:00Z',
  ]);
  equal(stops[4].late, true);
  // 经手方的两头是它接手与交到下一站的时刻。
  deepEqual([stops[1].arrivedAt, stops[1].releasedAt], ['2026-11-27T18:26:00Z', '2026-11-27T18:29:00Z']);

  // 货停在网点、过了计划出发还没交出：说的是出发晚了，不是到得早。
  const waiting = journeyStops(
    {
      legs: [leg('SHA', 'SZX'), leg('SZX', 'SIN')],
      preparations: [prepared('SHA', 'SZX', '2026-11-28T04:12:00Z', '2026-11-28T05:12:00Z'), prepared('SZX', 'SIN', '2026-11-28T21:12:00Z', '2026-11-28T22:12:00Z')],
      handovers: handovers.slice(0, 2),
      dispatchMissing: [],
    },
    new Date('2026-11-28T23:12:00Z'),
  );
  deepEqual([waiting[2].state, waiting[2].note, waiting[2].late], ['current', '已过计划出发 2 小时', true]);
  equal(waiting[waiting.length - 1].state, 'pending');

  // 路线没读到：只按交接的先后排，没有计划可比。
  deepEqual(
    journeyStops({ legs: undefined, preparations: [], handovers, dispatchMissing: [] }, new Date()).map((stop) => [stop.place, stop.state]),
    [
      ['SHA', 'done'],
      ['OFF-CN', 'done'],
      ['SZX', 'done'],
      ['CARRIER', 'current'],
    ],
  );
  deepEqual(journeyStops({ legs: undefined, preparations: [], handovers: [], dispatchMissing: [] }, new Date()), []);

  // 收寄了还没交接：货在收寄的网点，起点站的到站时刻是收寄时刻。没收寄的那一件起点站写还没收寄。
  const legs = [leg('SHA', 'SZX'), leg('SZX', 'SIN')];
  const received = journeyStops(
    { legs, preparations: [], handovers: [], dispatchMissing: [], received: true, intake: { node: 'SHA', at: '2026-11-27T18:15:18Z' } },
    new Date('2026-11-27T19:00:00Z'),
  );
  deepEqual([received[0].state, received[0].arrivedAt, received[0].intake, received[0].awaitingIntake], ['current', '2026-11-27T18:15:18Z', true, undefined]);
  const untouched = journeyStops({ legs, preparations: [], handovers: [], dispatchMissing: [] }, new Date('2026-11-27T19:00:00Z'));
  deepEqual([untouched[0].state, untouched[0].arrivedAt, untouched[0].awaitingIntake], ['pending', undefined, true]);
  // 在别的网点收寄的：起点站不借它的时刻。
  equal(journeyStops({ legs, preparations: [], handovers: [], dispatchMissing: [], received: true, intake: { node: 'PVG', at: '2026-11-27T18:15:18Z' } }, new Date())[0].arrivedAt, undefined);
});

test('签收之后货不在任何一站：最后经手的一方算交出去了，没走到的站标成没有记录', () => {
  const leg = (from: string, to: string) => ({ reference: `${from}-${to}`, kind: 'BETWEEN_NODES', from, to, responsible: 'R', earliest: '', latest: '', windowBasis: 'B' });
  const hop = (scope: string, at: string, fields: Partial<TransportHandoverRecord>) => Object.assign(handover(scope, at), fields);
  const handovers = [
    hop('1', '2026-12-01T06:46:43Z', { releasedBy: 'SZX', receivedBy: 'CARRIER', releasingNode: 'SZX', onwardNode: 'SIN' }),
    hop('2', '2026-12-01T06:46:46Z', { releasedBy: 'CARRIER', receivedBy: 'SIN', receivingNode: 'SIN' }),
    // 末端派送从枢纽直接出车，没经过末端站。
    hop('3', '2026-12-01T06:46:54Z', { releasedBy: 'SIN', receivedBy: 'OFF-SG', releasingNode: 'SIN' }),
  ];
  const facts = { legs: [leg('SZX', 'SIN'), leg('SIN', 'LM')], preparations: [], handovers, dispatchMissing: [] };
  const signed = journeyStops({ ...facts, deliveredAt: '2026-12-01T06:46:59Z', deliveredDetail: '签收人 SYN-R · 凭证 SYN-POD' }, new Date('2026-12-01T08:00:00Z'));
  deepEqual(
    signed.map((stop) => [stop.kind, stop.place, stop.state, stop.unrecorded ?? false]),
    [
      ['node', 'SZX', 'done', false],
      ['via', 'CARRIER', 'done', false],
      ['node', 'SIN', 'done', false],
      ['via', 'OFF-SG', 'done', false],
      ['node', 'LM', 'pending', true],
      ['recipient', '', 'done', false],
    ],
  );
  // 最后经手的那一方：接手是它从枢纽接到的时刻，交出是签收时刻。
  deepEqual([signed[3].arrivedAt, signed[3].releasedAt], ['2026-12-01T06:46:54Z', '2026-12-01T06:46:59Z']);
  deepEqual([signed[5].arrivedAt, signed[5].detail], ['2026-12-01T06:46:59Z', '签收人 SYN-R · 凭证 SYN-POD']);
  // 同样的交接、还没签收：货在最后经手的一方手里，末端站还没到。
  const carrying = journeyStops(facts, new Date('2026-12-01T08:00:00Z'));
  deepEqual([carrying[3].state, carrying[4].state, carrying[4].unrecorded, carrying[5].state], ['current', 'pending', undefined, 'pending']);
  // 路线没读到：按交接排，最后一方的交出取签收时刻，末尾补上收件人。
  const bare = journeyStops({ ...facts, legs: undefined, deliveredAt: '2026-12-01T06:46:59Z' }, new Date());
  deepEqual(bare.slice(-2).map((stop) => [stop.kind, stop.place, stop.state, stop.releasedAt ?? stop.arrivedAt]), [
    ['node', 'OFF-SG', 'done', '2026-12-01T06:46:59Z'],
    ['recipient', '', 'done', '2026-12-01T06:46:59Z'],
  ]);
});

test('「现在」那一格：都在一处写那一处，分在几处一行一句，都签收了换成签收与凭证', () => {
  const base = { loading: false, accepted: true, holders: [], signed: [], parcelCount: 2, unreceived: 0 };
  const hub = { name: '合成枢纽', parcels: 1, since: '2026-12-01T06:46:28Z' };
  // 两件都在同一处。
  deepEqual(nowStandingOf({ ...base, holders: [{ ...hub, parcels: 2 }] }), { kind: 'held', holder: { ...hub, parcels: 2 } });
  // 一件在枢纽、一件还没收寄：不把枢纽写成整票的去处。
  deepEqual(nowStandingOf({ ...base, holders: [hub], unreceived: 1 }), { kind: 'split', lines: ['1 件在合成枢纽'], muted: ['1 件还没收寄'] });
  // 一件签收、一件在途。
  deepEqual(nowStandingOf({ ...base, holders: [{ name: '合成口岸', parcels: 1 }], signed: [{ at: '2026-12-01T08:00:00Z' }] }), {
    kind: 'split',
    lines: ['1 件在合成口岸', '1 件已签收'],
    muted: [],
  });
  // 一件签收、另一件收寄了而网点没读到：照实说没读到。
  deepEqual(nowStandingOf({ ...base, signed: [{ at: '2026-12-01T08:00:00Z' }] }), {
    kind: 'split',
    lines: ['1 件已签收'],
    muted: ['1 件收寄了，在哪没读到'],
  });
  // 两件都签收：时刻取最后一件，凭证说份数，签收人留给行程。
  deepEqual(
    nowStandingOf({
      ...base,
      signed: [
        { at: '2026-12-01T09:00:00Z', recipient: 'SYN-R2', proof: 'SYN-POD-2' },
        { at: '2026-12-01T08:00:00Z', recipient: 'SYN-R1', proof: 'SYN-POD-1' },
      ],
    }),
    {
      kind: 'signed',
      at: '2026-12-01T09:00:00Z',
      caption: '2 件都已签收，这是最后一件的时刻',
      proof: '2 份',
      proofIsReference: false,
      proofCaption: '各件的签收人与凭证在行程里',
    },
  );
  // 只有一件：签收人与凭证直接写出来；物流动态说签收了而有效交付没读到时，两格照实说没读到。
  deepEqual(nowStandingOf({ ...base, parcelCount: 1, signed: [{ at: '2026-12-01T08:00:00Z', recipient: 'SYN-R1', proof: 'SYN-POD-1', method: 'SYN-METHOD' }] }), {
    kind: 'signed',
    at: '2026-12-01T08:00:00Z',
    caption: '签收人 SYN-R1',
    proof: 'SYN-POD-1',
    proofIsReference: true,
    proofCaption: 'SYN-METHOD',
  });
  deepEqual(nowStandingOf({ ...base, parcelCount: 1, signed: [{ at: '2026-12-01T08:00:00Z' }] }), {
    kind: 'signed',
    at: '2026-12-01T08:00:00Z',
    caption: '没读到签收人',
    proof: '没读到',
    proofIsReference: false,
  });
  // 一件都说不出在哪：正在读、没受理、没收寄各是各的话。
  equal((nowStandingOf({ ...base, loading: true, unreceived: 2 }) as { word: string }).word, '正在读…');
  equal((nowStandingOf({ ...base, accepted: false, unreceived: 2 }) as { word: string }).word, '还没受理');
  // 没受理就结束了的票：说它结束了，不说还没受理，也不等读完。
  equal((nowStandingOf({ ...base, loading: true, accepted: false, unreceived: 2, ended: '运单已撤回' }) as { word: string }).word, '运单已撤回');
  equal((nowStandingOf({ ...base, unreceived: 2 }) as { word: string }).word, '还没收寄');
  equal((nowStandingOf({ ...base, unreceived: 1 }) as { word: string }).word, '收寄了，在哪没读到');
});

test('派送缺口说得出怎么办、找谁；认不得的码不说', () => {
  const guides = dispatchGapGuides(['DELIVERY_CONDITION', 'DELIVERY_CONDITION', 'DELIVERY_PLACE', 'SOMETHING_NEW']);
  deepEqual(guides.map((guide) => [guide.code, guide.onServiceProduct]), [
    ['DELIVERY_CONDITION', true],
    ['DELIVERY_PLACE', false],
  ]);
  equal(guides[0].text.includes('派送任务不会形成'), true);
  deepEqual(dispatchGapGuides([]), []);
});

test('寄收件资料只摆报了的格；没报的联系人、电话、街道点出来', () => {
  const country = (code: string) => (code === 'SG' ? '新加坡（SG）' : code);
  deepEqual(
    placeLinesOf(
      { contactName: '合成收件人', contactPhone: '+65 0000 0000', addressLine: '合成街道 1 号', city: '合成城市', countryCode: 'SG', postalCode: '018000' },
      country,
    ),
    ['合成收件人 · +65 0000 0000', '合成街道 1 号', '合成城市', '新加坡（SG） 018000'],
  );
  deepEqual(placeLinesOf({ countryCode: 'SG', postalCode: '018000' }, country), ['新加坡（SG） 018000']);
  deepEqual(placeLinesOf({ contactPhone: '   ' }, country), []);
  deepEqual(placeLinesOf(undefined, country), []);
  deepEqual(placeGapsOf({ countryCode: 'SG', postalCode: '018000' }), ['联系人', '电话', '街道地址']);
  deepEqual(placeGapsOf({ contactName: '合成收件人', contactPhone: ' ', addressLine: '合成街道 1 号' }), ['电话']);
  deepEqual(placeGapsOf(undefined), ['联系人', '电话', '街道地址']);
});

function handover(scope: string, judgedAt: string): TransportHandoverRecord {
  return {
    object: 'DPCL-1',
    scope,
    version: '1',
    releasedBy: 'A',
    receivedBy: 'B',
    verdict: 'HANDED_OVER',
    judgedAt,
    recordedAt: judgedAt,
  };
}

test('取消了的件不算在进度与「现在」里：各件都取消了后面各步不再走，还有件在走时跟一句几件已取消', () => {
  const accepted: ProgressFacts = {
    requestState: 'ACCEPTED', decidedAt: '2026-12-01T08:26:27Z', parcelCount: 0,
    intakeAt: [], releasedAt: [], movingParcels: 0, dispatchBlocked: 0, deliveredAt: [],
  };
  // 各件都取消了：不写成等收寄，哪怕在途事实还没读回来。
  deepEqual(
    progressSteps({ ...accepted, allCancelled: true, reading: true }).map((item) => [item.name, item.state, item.note]).slice(1),
    [['收寄', 'blocked', '已取消'], ['清关放行', 'todo', ''], ['运输', 'todo', ''], ['派送', 'todo', ''], ['签收', 'todo', '']],
  );
  // 两件里取消了一件、另一件签收了：按没取消的那一件数，算签收完成。
  equal(progressSteps({ ...accepted, parcelCount: 1, intakeAt: ['2026-12-01T09:00:00Z'], deliveredAt: ['2026-12-01T10:00:00Z'] })[5].state, 'done');

  const base = { loading: false, accepted: true, holders: [], signed: [], parcelCount: 1, unreceived: 0, cancelled: 1 };
  const hub = { name: '合成枢纽', parcels: 1, since: '2026-12-01T06:46:28Z' };
  // 剩下那一件在枢纽：不写成整票都在枢纽。
  deepEqual(nowStandingOf({ ...base, holders: [hub] }), { kind: 'split', lines: ['1 件在合成枢纽'], muted: ['1 件已取消'] });
  // 剩下那一件还没收寄。
  deepEqual(nowStandingOf({ ...base, unreceived: 1 }), { kind: 'split', lines: [], muted: ['1 件还没收寄', '1 件已取消'] });
  // 剩下那一件签收了：照旧换成签收与凭证。
  equal(nowStandingOf({ ...base, signed: [{ at: '2026-12-01T10:00:00Z' }] }).kind, 'signed');
  // 各件都取消了：由调用方给的那句话说。
  deepEqual(nowStandingOf({ ...base, parcelCount: 0, cancelled: 2, ended: '2 件都已取消' }), { kind: 'none', word: '2 件都已取消' });
});

test('收件地址性质报了就单摆一行，原词译成屏上的话；认不得的原词照原样', () => {
  const country = (code: string) => code;
  deepEqual(placeLinesOf({ postalCode: '90001', countryCode: 'US', addressNature: 'RESIDENTIAL' }, country), ['US 90001', '住宅地址']);
  deepEqual(placeLinesOf({ addressNature: 'COMMERCIAL' }, country), ['商业地址']);
  deepEqual(placeLinesOf({ addressNature: 'SYN-OTHER' }, country), ['SYN-OTHER']);
});
