import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { TransportHandoverRecord } from '../operations/records-api';
import type { CustomerChargeRecord } from '../settlement/api';
import type { ProjectionEntryRecord } from '../visibility/api';
import { chargesInForce, chargeTotalOf, deliveryDetailOf, exceptionAlertOf, historyItemsOf, parcelJourneyOf } from './parcel-journey';
import type { ShipmentJourneyData } from './use-shipment-journey';

const charge = (id: string, extra: Partial<CustomerChargeRecord> = {}): CustomerChargeRecord =>
  ({
    charge: id,
    feeItem: 'SYN-FEE-ITEM-FREIGHT-01',
    evaluation: 'SYN-EVAL-1',
    stage: 'ESTIMATED',
    originalCurrency: 'CNY',
    originalAmount: '9100',
    settlementCurrency: 'CNY',
    settlementAmount: '9100',
    formedAt: '2026-11-27T18:21:01Z',
    adjustments: [],
    confirmationBases: [],
    ...extra,
  }) as CustomerChargeRecord;

test('被后一代预估替代的费用不算在用；合计只在同一币种、都是整数串时给', () => {
  const rows = [charge('SYN-CHG-1', { superseded: true, supersededBy: 'SYN-CHG-2' }), charge('SYN-CHG-2'), charge('SYN-CHG-3', { settlementAmount: '900' })];
  const inForce = chargesInForce(rows);
  deepEqual(inForce.map((row) => row.charge), ['SYN-CHG-2', 'SYN-CHG-3']);
  deepEqual(chargeTotalOf(inForce), { minor: '10000', currency: 'CNY', stage: 'ESTIMATED' });
  // 阶段不一样就不说阶段。
  deepEqual(chargeTotalOf([charge('A'), charge('B', { stage: 'CONFIRMED' })]), { minor: '18200', currency: 'CNY' });
  // 两种币种、或金额不是整数串：不合计。
  equal(chargeTotalOf([charge('A'), charge('B', { settlementCurrency: 'USD' })]), undefined);
  equal(chargeTotalOf([charge('A', { settlementAmount: '91.00' })]), undefined);
  equal(chargeTotalOf([]), undefined);
});

test('一件货只收它自己的记录：别的件的交接、缺口与动态不算进来', () => {
  const journey: ShipmentJourneyData = {
    loading: false,
    routes: { rows: [], failed: false, truncated: false },
    tracking: [
      {
        parcelId: 'DPCL-1',
        failed: false,
        entries: [
          {
            source: 'NODE_OPERATIONS', fact: 'F1', kind: 'node-intake', factVersion: '1',
            occurredAt: '2026-11-27T18:15:18Z', effectiveAt: '2026-11-27T18:15:18Z', receivedAt: '2026-11-27T18:15:19Z', mappingVersion: 'M',
          },
          {
            source: 'CUSTOMS_COMPLIANCE', fact: 'F2', kind: 'external-result-release-full', factVersion: '1',
            occurredAt: '2026-11-27T18:36:02Z', effectiveAt: '2026-11-27T18:36:02Z', receivedAt: '2026-11-27T18:36:03Z', mappingVersion: 'M',
          },
        ],
      },
      { parcelId: 'DPCL-2', failed: false, entries: [] },
    ],
    intakes: { rows: [{ parcelId: 'DPCL-1', node: 'SHA', receivedAt: '2026-11-27T18:15:18Z' }], failed: false },
    facts: {
      handovers: [
        { object: 'DPCL-1', scope: 'S1', version: '1', releasedBy: 'SHA', receivedBy: 'OFF', verdict: 'HANDED_OVER', judgedAt: '2026-11-27T18:26:00Z', recordedAt: '2026-11-27T18:26:00Z' },
      ],
      preparations: [],
      pendings: [{ segment: 'SEG', object: 'DPCL-1', entryBasis: 'B', missing: ['DELIVERY_CONDITION'], firstAnsweredAt: '', lastAnsweredAt: '', lastAskedAt: '' }],
      deliveries: [],
      failed: false,
      truncated: false,
    },
    customs: { cases: [], failed: false },
    eta: { rows: [], failed: false },
    charges: { rows: [], failed: false, truncated: false },
    exceptions: { cases: [], signals: [], failed: false },
    participations: { rows: [], failed: false, truncated: false },
  };
  const now = new Date('2026-11-28T00:00:00Z');
  const first = parcelJourneyOf('DPCL-1', journey, now);
  deepEqual(
    [first.intakeAt, first.releasedAt, first.deliveredAt, first.holder?.who, first.missing],
    ['2026-11-27T18:15:18Z', '2026-11-27T18:36:02Z', undefined, 'OFF', ['DELIVERY_CONDITION']],
  );
  // 路线没读到时只按交接的先后排。
  deepEqual(first.stops.map((stop) => [stop.place, stop.state]), [['SHA', 'done'], ['OFF', 'current']]);
  const second = parcelJourneyOf('DPCL-2', journey, now);
  deepEqual([second.intakeAt, second.holder, second.missing, second.stops], [undefined, null, [], []]);

  // 收寄了还没有交接：货在收寄的网点。
  const justReceived = parcelJourneyOf('DPCL-1', { ...journey, facts: { ...journey.facts!, handovers: [] } }, now);
  deepEqual(justReceived.holder, { who: 'SHA', at: '2026-11-27T18:15:18Z' });

  // 签收之后：货不在谁手里，计划到站不再给；签收人、凭证取没被更正掉的那一版有效交付。
  const delivery = (version: string, proof: string, extra: object = {}) => ({
    object: 'DPCL-1', attempt: 'SYN-ATTEMPT-1', version, place: 'SYN-PLACE', method: 'SYN-METHOD', recipient: 'SYN-RECIPIENT', proof,
    occurredAt: '2026-11-29T02:00:00Z', recordedAt: `2026-11-29T02:00:0${version.slice(-1)}Z`, ...extra,
  });
  const signed = parcelJourneyOf(
    'DPCL-1',
    { ...journey, facts: { ...journey.facts!, pendings: [], deliveries: [delivery('V1', 'SYN-POD-1'), delivery('V2', 'SYN-POD-2', { correctsVersion: 'V1' })] } },
    now,
  );
  deepEqual([signed.deliveredAt, signed.holder, signed.finalArrival], ['2026-11-29T02:00:00Z', null, undefined]);
  deepEqual(signed.delivery, { recipient: 'SYN-RECIPIENT', proof: 'SYN-POD-2', method: 'SYN-METHOD' });
  const recipient = signed.stops[signed.stops.length - 1];
  deepEqual([recipient.kind, recipient.state, recipient.detail], ['recipient', 'done', '签收人 SYN-RECIPIENT · 凭证 SYN-POD-2']);
  equal(signed.stops.some((stop) => stop.state === 'current'), false);
  equal(deliveryDetailOf({}), undefined);
});

test('异常里要人办的：没关闭的案件；没有案件时是停在人工复核或还没分诊的信号', () => {
  const open = (caseId: string, phase: string, extra: object = {}) => ({ caseId, documentNumber: `EX-${caseId}`, rootParcel: 'DPCL-1', phase, ...extra });
  const signal = (kind: string, outcome?: string) => ({ kind, ...(outcome ? { triage: { outcome } } : {}) });
  deepEqual(exceptionAlertOf([open('1', 'AWAITING_RESPONSE'), open('2', 'AWAITING_RESPONSE')], [signal('DEPARTURE_GATE_BLOCKED', 'AUTO_ESTABLISH')]), {
    title: '2 件异常案件待响应',
    reasons: ['放行检查拦下出发'],
    target: 'cases',
    keyword: 'DPCL-1',
  });
  // 只有一件：带它自己的号过去。接了单的不再说待响应。
  deepEqual(
    [exceptionAlertOf([open('1', 'IN_PROGRESS')], [])?.title, exceptionAlertOf([open('1', 'IN_PROGRESS')], [])?.keyword],
    ['1 件异常案件在办', 'EX-1'],
  );
  equal(exceptionAlertOf([open('1', 'AWAITING_RESPONSE'), open('2', 'IN_PROGRESS')], [])?.title, '2 件异常案件在办，其中 1 件待响应');
  // 都关了、信号也都有了去向：没有要人办的。
  equal(exceptionAlertOf([open('1', 'CLOSED', { closedAt: '2026-12-01T00:00:00Z' })], [signal('DEPARTURE_GATE_BLOCKED', 'AUTO_ESTABLISH')]), undefined);
  // 没有案件、信号停在人工复核或还没分诊：去分诊。
  deepEqual(exceptionAlertOf([], [signal('SOURCE_FACT_CONFLICT', 'MANUAL_REVIEW'), signal('ETA_GAP'), signal('ETA_GAP', 'NO_CASE')]), {
    title: '2 条异常信号等人工复核',
    reasons: ['各方信息不一致', '轨迹超时未更新'],
    target: 'triage',
    keyword: '',
  });
  // 等复核的都是同一件包裹的：带着包裹号过去；分在两件上就不带。
  const onParcel = (parcel: string) => ({ ...signal('SOURCE_FACT_CONFLICT', 'MANUAL_REVIEW'), parcel });
  equal(exceptionAlertOf([], [onParcel('DPCL-1'), onParcel('DPCL-1')])?.keyword, 'DPCL-1');
  equal(exceptionAlertOf([], [onParcel('DPCL-1'), onParcel('DPCL-2')])?.keyword, '');
});

test('记录一栏：同一次交接只列一遍，同一时刻按系统记下的先后排，几件时带上是哪一件', () => {
  const hop = (object: string, scope: string, releasedBy: string, receivedBy: string, judgedAt: string, recordedAt: string): TransportHandoverRecord => ({
    object, scope, version: '1', releasedBy, receivedBy, verdict: 'HANDED_OVER', judgedAt, recordedAt,
  });
  const entry = (source: string, fact: string, kind: string, occurredAt: string): ProjectionEntryRecord => ({
    source, fact, kind, factVersion: '1', occurredAt, effectiveAt: occurredAt, receivedAt: occurredAt, mappingVersion: 'M',
  });
  const handovers = [
    // 读口交回的次序是反的，两次交接落在同一秒。
    hop('DPCL-AAAA1111', 'S2', 'OFF', 'SZX', '2026-12-01T06:47:18Z', '2026-12-01T06:47:18.400Z'),
    hop('DPCL-AAAA1111', 'S1', 'SHA', 'OFF', '2026-12-01T06:47:18Z', '2026-12-01T06:47:18.300Z'),
  ];
  const tracking = [
    {
      parcelId: 'DPCL-AAAA1111',
      entries: [
        entry('NODE_OPERATIONS', 'SYN-DEVICE/1', 'node-intake', '2026-12-01T06:47:15Z'),
        entry('TRANSPORT_FULFILLMENT', 'transport-handover/DPCL-AAAA1111/S1', 'handover-handed-over', '2026-12-01T06:47:18Z'),
        entry('TRANSPORT_FULFILLMENT', 'transport-handover/DPCL-AAAA1111/S2', 'handover-handed-over', '2026-12-01T06:47:18Z'),
        entry('TRANSPORT_FULFILLMENT', 'movement-fact/DPCL-AAAA1111/SYN-MOVE', 'movement-departure', '2026-12-01T06:47:20Z'),
        // 带小数秒的时刻按字面比会排到同一秒的整秒之后；它其实更早。
        entry('CUSTOMS_COMPLIANCE', 'customs-case/DPCL-AAAA1111/SYN-CASE', 'customs-case-established', '2026-12-01T06:47:15.956295Z'),
      ],
    },
  ];
  const name = (id: string) => id;
  deepEqual(
    historyItemsOf(handovers, tracking, name).map((item) => item.text),
    ['网点 已收寄', '清关 已立清关单', '已交接 SHA → OFF', '已交接 OFF → SZX', '运输 已发出'],
  );
  // 两件：每条后面带包裹尾号。
  const two = historyItemsOf(handovers, [...tracking, { parcelId: 'DPCL-BBBB2222', entries: [entry('NODE_OPERATIONS', 'SYN-DEVICE/2', 'node-intake', '2026-12-01T06:40:00Z')] }], name);
  deepEqual([two[0].text, two[1].text], ['网点 已收寄（包裹尾号 2222）', '网点 已收寄（包裹尾号 1111）']);
});

test('取消了的件不画行程：不在谁手里、不报预计到达、不催派送缺什么、不说走哪条线路，只留取消的时刻', () => {
  const journey: ShipmentJourneyData = {
    loading: false,
    routes: {
      rows: [
        {
          declaredParcelId: 'DPCL-1', conclusion: 'ROUTE_FORMED', recordedAt: '2026-12-01T08:26:30Z',
          selectedLine: 'SYN-LINE-1@2',
          legs: [{ from: 'SHA', to: 'SZX' }],
        },
      ],
      failed: false,
      truncated: false,
    } as unknown as ShipmentJourneyData['routes'],
    tracking: [{ parcelId: 'DPCL-1', failed: false, entries: [] }],
    intakes: { rows: [], failed: false },
    facts: {
      handovers: [],
      preparations: [],
      pendings: [{ segment: 'SEG', object: 'DPCL-1', entryBasis: 'B', missing: ['DELIVERY_CONDITION'], firstAnsweredAt: '', lastAnsweredAt: '', lastAskedAt: '' }],
      deliveries: [],
      failed: false,
      truncated: false,
    },
    customs: { cases: [], failed: false },
    eta: { rows: [], failed: false },
    charges: { rows: [], failed: false, truncated: false },
    exceptions: { cases: [], signals: [], failed: false },
    participations: { rows: [], failed: false, truncated: false },
  };
  const now = new Date('2026-12-01T09:00:00Z');
  // 没取消时照常：排了路线就有行程，派送缺的条件照报。
  const live = parcelJourneyOf('DPCL-1', journey, now);
  equal(live.cancelledAt, undefined);
  equal(live.stops.length > 0, true);
  deepEqual(live.missing, ['DELIVERY_CONDITION']);
  // 行程照着走的那份路线选中的线路跟着带出来。
  equal(live.selectedLine, 'SYN-LINE-1@2');

  const cancelled = parcelJourneyOf('DPCL-1', journey, now, '2026-12-01T08:28:57Z');
  deepEqual(
    [cancelled.cancelledAt, cancelled.stops, cancelled.holder, cancelled.missing, cancelled.finalArrival, cancelled.routeConclusion, cancelled.selectedLine],
    ['2026-12-01T08:28:57Z', [], null, [], undefined, 'ROUTE_FORMED', undefined],
  );
});

test('「记录」里有取消与代录：一件的取消只写一条，代录的在同一条里说谁录的、凭什么', () => {
  const operatorOf = (operator: string) => (operator === 'https://issuer#alice' ? '合成甲' : operator);
  const onBehalf = [
    { kind: 'SUBMISSION', recordedBy: 'https://issuer#alice', original: 'SYN-MAIL-1', recordedAt: '2026-12-01T08:26:25Z' },
    { kind: 'PARCEL_CANCELLATION', parcelId: 'DPCL-AAAA1111', recordedBy: 'https://issuer#alice', original: 'SYN-TICKET-2', recordedAt: '2026-12-01T08:27:10Z' },
    // 这一件的取消没成（转了待处置）：不在 cancelled 里，留痕照实写成取消申请。
    { kind: 'PARCEL_CANCELLATION', parcelId: 'DPCL-CCCC3333', recordedBy: 'https://issuer#bob', original: 'SYN-TICKET-3', recordedAt: '2026-12-01T08:40:00Z' },
  ];
  const items = historyItemsOf([], [], (id) => id, {
    cancelled: [
      { parcelId: 'DPCL-AAAA1111', at: '2026-12-01T08:28:57Z' },
      // 客户自己经客户渠道取消的：没有留痕，只说取消了。
      { parcelId: 'DPCL-BBBB2222', at: '2026-12-01T08:29:31Z' },
    ],
    onBehalf,
    operatorOf,
  });
  deepEqual(
    items.map((item) => [item.at, item.text]),
    [
      ['2026-12-01T08:26:25Z', '运单提交，合成甲 代录，凭原件 SYN-MAIL-1'],
      ['2026-12-01T08:28:57Z', '包裹已取消，合成甲 代录，凭原件 SYN-TICKET-2（包裹尾号 1111）'],
      ['2026-12-01T08:29:31Z', '包裹已取消（包裹尾号 2222）'],
      ['2026-12-01T08:40:00Z', '取消申请，https://issuer#bob 代录，凭原件 SYN-TICKET-3（包裹尾号 3333）'],
    ],
  );
  // 整票撤回的留痕；只有一件时不带尾号。
  deepEqual(
    historyItemsOf([], [], (id) => id, {
      cancelled: [],
      onBehalf: [{ kind: 'WITHDRAWAL', recordedBy: 'https://issuer#alice', original: 'SYN-CALL-4', recordedAt: '2026-12-01T08:25:58Z' }],
      operatorOf,
    }).map((item) => item.text),
    ['运单撤回，合成甲 代录，凭原件 SYN-CALL-4'],
  );
  // 不给这一格时与原来一样：只有交接与物流动态。
  deepEqual(historyItemsOf([], [], (id) => id), []);
});
