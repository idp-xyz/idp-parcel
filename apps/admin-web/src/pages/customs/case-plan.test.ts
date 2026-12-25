import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { CustomsCaseBody, DeclarationUnitBody, GateConditionCatalogueRecord } from './api';
import { closeRow, currentItems, declareRow, fullRelease, gatePassed, gatesSet, guardedActions, lapsed, liveUnits, nextDeclaration, type Prepared, receiptRows, undeclaredParcels, unitNames } from './case-plan';
import { accepted, caseOf, itemsOf, line, old, released, resultOf, unitOf, versionOf } from './case-samples';

const nothing = (): Prepared => ({});
const mine = 'DU-SYN-CC-NEW';
const past = [old];
const oldWith = (over: Partial<CustomsCaseBody>): CustomsCaseBody => ({ ...old, ...over });
const at = '2026-12-22T00:00:00Z';

test('没报过的：批次号由清关单号定，快照引用照先例换成自己的，通道与报关行照先例', () => {
  const row = declareRow(caseOf(), past, nothing);
  ok(row);
  deepEqual([row.unit, row.dossier, row.roles, row.target, row.handling], [mine, `SYN/DOSSIER/${mine}/v1`, 'SYN/ROLES/SYN-CASE-NEW/v1', 'SYN-TARGET-ACE', 'ENTRUSTED/SYN-AG-1']);
  deepEqual([row.ready, row.authorized, row.gaps, row.members], [false, false, [], ['DPCL-SYNNEW']]);
});

test('先例的引用看不出按什么写的不照抄；没有先例时按自己的标识起、通道留空', () => {
  const shared = oldWith({ units: [unitOf('DU-OLD', { submission: versionOf('DU-OLD', { dossier: 'SYN-ONE-FOR-ALL' }) })] });
  equal(declareRow(caseOf(), [shared], nothing)?.dossier, `DOSSIER/${mine}/v1`);
  const first = declareRow(caseOf(), [], nothing);
  deepEqual([first?.roles, first?.target, first?.handling], ['ROLES/SYN-CASE-NEW/v1', '', '']);
});

test('停在半路的认得出登过哪几样；撤销过的批次号不能再用，换下一个', () => {
  const half = declareRow(caseOf(), past, (unit) => (unit === mine ? { readiness: { reference: 'SYN', statedAt: at } } : {}));
  deepEqual([half?.unit, half?.ready, half?.authorized], [mine, true, false]);
  const revoked = declareRow(caseOf(), past, (unit) => (unit === mine ? { readiness: { reference: 'SYN', statedAt: at, revokedAt: at } } : {}));
  deepEqual([revoked?.unit, revoked?.ready, revoked?.gaps], [`${mine}-2`, false, []]);
  const all = declareRow(caseOf(), past, () => ({ readiness: { reference: 'SYN', statedAt: at, revokedAt: at } }));
  equal(all?.gaps.length, 1);
});

test('批次成了形还没提交的先报它；都报进去了就没有下一批', () => {
  const formed = caseOf({ units: [unitOf('DU-A', { submission: undefined, readiness: { reference: 'SYN', statedAt: at } })] });
  deepEqual([nextDeclaration(formed, nothing)?.unit, nextDeclaration(formed, nothing)?.readiness?.reference], ['DU-A', 'SYN']);
  equal(nextDeclaration(caseOf({ units: [unitOf('DU-A')] }), nothing), null);
});

test('还没报进哪一批的那几件另成一批，批次号避开用过的；被顶替的那一批不算报过', () => {
  const two = caseOf({
    parcels: ['A', 'B'].map((parcel) => ({ parcel, customer: 'SYN-ACCT', sourceRef: 'SYN' })),
    units: [unitOf(mine, { members: ['A'] })],
  });
  deepEqual(undeclaredParcels(two), ['B']);
  deepEqual(unitNames(two).slice(0, 3), [`${mine}-2`, `${mine}-3`, `${mine}-4`]);
  const replaced: DeclarationUnitBody[] = [unitOf('DU-A', { members: ['A'] }), unitOf('DU-B', { members: ['B'], replacesUnit: 'DU-A' })];
  deepEqual(liveUnits({ units: replaced }).map(({ unit }) => unit), ['DU-B']);
  deepEqual(undeclaredParcels({ ...two, units: replaced }), ['A']);
});

test('提交了没递出去就撤销掉的：换一个批次重报，指明换掉谁，先照它原来的写；递出去了的不算', () => {
  const revokedAt = { reference: 'SYN', statedAt: at, revokedAt: at };
  const gone = unitOf(mine, { readiness: revokedAt, submission: versionOf(mine, { attempts: [{ sequence: 1, target: 'SYN-TARGET-B', result: 'REGISTERED_PENDING_SEND', receipts: [] }] }) });
  const record = caseOf({ units: [gone] });
  const row = declareRow(record, past, nothing);
  deepEqual([row?.unit, row?.replaces, row?.members, row?.target, row?.gaps], [`${mine}-R1`, mine, ['DPCL-SYNNEW'], 'SYN-TARGET-B', []]);
  equal(receiptRows(record, past).length, 0);
  // 重报的那一批又撤销了，再往后编，不叠成 -R1-R1。
  const second = caseOf({ units: [gone, unitOf(`${mine}-R1`, { replacesUnit: mine, authority: revokedAt })] });
  deepEqual([declareRow(second, past, nothing)?.unit, declareRow(second, past, nothing)?.replaces], [`${mine}-R2`, `${mine}-R1`]);
  const sent = unitOf(mine, { readiness: revokedAt, submission: versionOf(mine, { attempts: [{ sequence: 1, target: 'T', result: 'REGISTERED_PENDING_SEND', receipts: [], sendFact: { sentAt: at, outcome: 'PENDING_CONFIRMATION' } }] }) });
  equal(lapsed(sent), false);
  equal(declareRow(caseOf({ units: [sent] }), past, nothing), null);
});

test('报过还没全放的等回执；发出机构只在先例都是同一家时带出', () => {
  const waiting = caseOf({ units: [unitOf(mine)] });
  const [row] = receiptRows(waiting, past);
  deepEqual([row.version, row.sent, row.accepted, row.role, row.alone], [`V-${mine}`, false, false, 'SYN-CBP-01', '']);
  const two = oldWith({ units: [unitOf('DU-OLD', { results: [accepted('DU-OLD'), released('DU-OLD', { role: 'SYN-CBP-02' })] })] });
  equal(receiptRows(waiting, [two])[0].role, '');
  // 这一批自己答复过的那一家压过先例。
  equal(receiptRows(caseOf({ units: [unitOf(mine, { results: [resultOf(mine, 'REGULATORY_RECEIPT', { role: 'SYN-CBP-09' })] })] }), past)[0].role, 'SYN-CBP-09');
  equal(receiptRows(caseOf({ units: [unitOf(mine, { results: [released(mine)] })] }), past).length, 0);
});

test('答复前后不一、只放了一部分、另有决定的，不和别的一起录', () => {
  const alone = (...results: DeclarationUnitBody['results']) => receiptRows(caseOf({ units: [unitOf(mine, { results })] }), past)[0].alone;
  ok(alone(released(mine, { standing: 'CONFLICTING' })).includes('前后不一'));
  ok(alone(released(mine, { release: { kind: 'PARTIAL', authority: 'SYN', scope: mine } })).includes('一部分'));
  ok(alone(resultOf(mine, 'DISPOSITION_DECISION')).includes('另有决定'));
  equal(alone(accepted(mine)), '');
});

test('全部放行只认说的就是这一批的，几条都算取最早的；更正掉的不算', () => {
  const each = (scope: string, occurredAt: string) => released(mine, { source: `${scope}${occurredAt}`, occurredAt, scope, release: { kind: 'FULL', authority: 'SYN', scope } });
  equal(fullRelease({ unit: mine, results: [each('DU-OTHER', '2026-12-22T05:00:00Z')] }), undefined);
  equal(fullRelease({ unit: mine, results: [each(mine, '2026-12-22T07:00:00Z'), each(mine, '2026-12-22T05:00:00Z')] })?.occurredAt, '2026-12-22T05:00:00Z');
  equal(fullRelease({ unit: mine, results: [released(mine, { standing: 'SUPERSEDED' })] }), undefined);
});

const done = (over: Partial<DeclarationUnitBody> = {}, more: Partial<CustomsCaseBody> = {}) => caseOf({ units: [unitOf(mine, { results: [accepted(mine), released(mine)], ...over })], ...more });

test('放行了的：核对项照先例，凭的换成自己的海关答复，同一家报关才照移交', () => {
  const row = closeRow(done(), past, []);
  ok(row);
  equal(row.alone, '');
  deepEqual(
    row.items.map(({ obligation, state, basis, handedTo }) => [obligation, state, basis, handedTo]),
    [
      ['申报', 'CONCLUDED', `MANUAL/${mine}/BUSINESS_ACCEPTANCE`, undefined],
      ['放行', 'CONCLUDED', `MANUAL/${mine}/RELEASE_RESULT`, undefined],
      ['缴税', 'HANDED_OVER', '按月结单代缴', 'SYN-BROKER'],
    ],
  );
  const switched = done({ handling: { handling: 'ENTRUSTED', agreement: 'SYN-AG-2', statedBy: 'SYN', statedAt: at } });
  const other = closeRow(switched, past, []);
  equal(other?.items.length, 2);
  ok(other?.alone.includes('缴税'));
  ok(closeRow(switched, past, [], () => 'SYN 报关行')?.alone.includes('SYN 报关行'));
});

test('凭别的东西了结过的项、缺先例的、没报全的、还有没了结的，不和别的一起关', () => {
  const bill = oldWith({ checklist: { registeredAt: at, items: [{ obligation: '缴税', scope: 'DU-OLD', state: 'CONCLUDED', basis: 'SYN-税单-7', appliesFrom: at }] } });
  ok(closeRow(done(), [bill], [])?.alone.includes('「缴税」要另填凭什么了结'));
  const first = closeRow(done(), [], []);
  ok(first?.alone.includes('还没有关过'));
  deepEqual(first?.items.map(({ obligation }) => obligation), ['申报', '放行']);
  const left = done({}, { parcels: ['DPCL-SYNNEW', 'DPCL-LEFT'].map((parcel) => ({ parcel, customer: 'SYN', sourceRef: 'SYN' })) });
  ok(closeRow(left, past, [])?.alone.includes('还有 1 件'));
  const open = done({}, { checklist: { registeredAt: at, items: [{ obligation: '缴税', scope: mine, state: 'UNRESOLVED', basis: '等税单', appliesFrom: at }] } });
  ok(closeRow(open, past, [])?.alone.includes('「缴税」还没了结'));
});

test('放行之后又下过处置决定的不一起关；没全放、已关的没有关单可办', () => {
  const seized = done({ results: [released(mine), resultOf(mine, 'DISPOSITION_DECISION', { source: 'SEIZED', occurredAt: '2026-12-22T09:00:00Z' })] });
  ok(closeRow(seized, past, [])?.alone.includes('处置决定'));
  const before = done({ results: [accepted(mine), released(mine), resultOf(mine, 'DISPOSITION_DECISION', { source: 'HELD', occurredAt: '2026-12-22T01:00:00Z' })] });
  equal(closeRow(before, past, [])?.alone, '');
  equal(closeRow(old, [], []), null);
  // 没放行的只能单独关，也不拿放行检查挡它。
  const waiting = closeRow(caseOf({ units: [unitOf(mine)] }), past, [{ scope: '*', action: 'FINAL_DELIVERY', boundary: line.procedure, registeredAt: '', notGuarded: false, findings: [] }]);
  deepEqual([waiting?.alone.includes('还没全部放行'), waiting?.checks, waiting?.releasedAt], [true, [], '']);
});

test('不混进一起关的：答复前后不一、放行后又附条件、分成几批、几批报关行不同、没有先例', () => {
  const alone = (record: CustomsCaseBody, books = past) => closeRow(record, books, [])?.alone ?? '';
  const duty = (source: string) => resultOf(mine, 'ASSESSED_DUTY', { source, standing: 'CONFLICTING' });
  ok(alone(done({ results: [accepted(mine), released(mine), duty('A'), duty('B')] })).includes('前后不一'));
  const bound = released(mine, { source: 'BOUND', occurredAt: '2026-12-22T08:00:00Z', release: { kind: 'CONDITIONAL', authority: 'SYN', scope: mine } });
  ok(alone(done({ results: [accepted(mine), released(mine), bound] })).includes('附条件放行'));
  ok(alone(done({ results: [accepted(mine), released(mine), resultOf(mine, 'PROCESS_DECISION', { source: 'CHECK', occurredAt: '2026-12-22T08:00:00Z' })] })).includes('放行以后'));
  const split = caseOf({ units: [unitOf(mine, { results: [accepted(mine), released(mine)] }), unitOf('DU-B', { members: ['B'], results: [released('DU-B')], handling: { handling: 'OWN', statedBy: 'SYN', statedAt: at } })] });
  ok(alone(split).includes('分成 2 批') && alone(split).includes('缴税'), alone(split));
  const held = done({}, { checklist: { registeredAt: at, items: itemsOf(mine).slice(0, 1) } });
  ok(alone(held, []).includes('还没有关过'));
});

test('放行凭全部放行的那一条，前面的部分放行不当凭据', () => {
  const partial = released(mine, { source: 'PARTIAL', occurredAt: '2026-12-22T04:30:00Z', release: { kind: 'PARTIAL', authority: 'SYN', scope: mine } });
  const row = closeRow(done({ results: [partial, accepted(mine), released(mine)] }), past, []);
  equal(row?.items.find(({ obligation }) => obligation === '放行')?.basis, `MANUAL/${mine}/RELEASE_RESULT`);
  equal(row?.alone, '');
});

test('清单上登过的不再带出来，一项登过两版的只看后一版', () => {
  const held = done({}, { checklist: { registeredAt: at, items: itemsOf(mine).slice(0, 1) } });
  deepEqual(closeRow(held, past, [])?.items.map(({ obligation }) => obligation), ['放行', '缴税']);
  const first = { obligation: '放行', scope: mine, state: 'UNRESOLVED', basis: '等回执', appliesFrom: '2026-12-09T04:50:00Z' };
  const second = { ...first, state: 'CONCLUDED', basis: 'SYN', appliesFrom: '2026-12-09T05:10:00Z' };
  deepEqual(currentItems([first, second]), [second]);
});

test('要检查的步取登过而且要等放行的；这一批另登的顶替随程序登的', () => {
  const gate = (scope: string, action: string, notGuarded: boolean, boundary: string = line.procedure): GateConditionCatalogueRecord => ({ scope, action, boundary, registeredAt: '', notGuarded, findings: [] });
  const gates = [gate(mine, 'OUTBOUND_RELEASE', true), gate('*', 'OUTBOUND_RELEASE', false), gate('*', 'FINAL_DELIVERY', false), gate('*', 'LOADING_DEPARTURE', true), gate('*', 'CROSS_CUSTOMS_MOVEMENT', false, 'SYN-PROC-OTHER')];
  deepEqual(guardedActions(mine, line.procedure, gates), ['FINAL_DELIVERY']);
  deepEqual(closeRow(done(), past, gates)?.checks, [{ unit: mine, action: 'FINAL_DELIVERY', procedure: line.procedure }]);
});

test('检查项都过了也要看海关放没放：没全部放行的不说能走', () => {
  const passed = gatePassed(unitOf(mine, { results: [accepted(mine), released(mine)] }));
  ok(passed.includes('海关这一关过了') && passed.includes('扣着') && !passed.includes('能走'), passed);
  equal(gatesSet(mine, line.procedure, []), false);
  equal(gatesSet(mine, line.procedure, [{ scope: '*', action: 'FINAL_DELIVERY', boundary: line.procedure, registeredAt: '', notGuarded: true, findings: [] }]), true);
  ok(gatePassed(unitOf(mine, { results: [accepted(mine)] })).includes('海关还没全部放行'));
  ok(gatePassed(undefined).includes('货先别走'));
});
