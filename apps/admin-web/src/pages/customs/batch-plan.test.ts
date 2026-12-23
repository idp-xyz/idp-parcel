import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { CustomsCaseBody, ExternalResultBody, SubmissionVersionBody } from './api';
import { batchUnitOf, casePlan, establishRows, type BatchBooks } from './batch-plan';
import { noCaseEstablishmentSources } from './case-establishment-form';

const roles = [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/01' }];

const caseOf = (over: Partial<CustomsCaseBody>): CustomsCaseBody => ({
  case: 'SYN-CASE-NEW',
  documentNumber: 'SYN-CC-NEW',
  jurisdiction: 'SYN-JUR-US',
  direction: 'IMPORT',
  procedure: 'SYN-PROC-US',
  obligation: 'SYN-PROC-US/SYN-WB-NEW',
  establishedAt: '2026-12-22T00:00:00Z',
  parcels: [{ parcel: 'DPCL-SYNNEW', customer: 'SYN-ACCT', sourceRef: 'SYN-SRC' }],
  roles,
  units: [],
  ...over,
});

const unitOf = (unit: string, agreement?: string) => ({
  unit,
  procedure: 'SYN-PROC-US',
  members: ['DPCL-SYNNEW'],
  formedAt: '2026-12-22T01:00:00Z',
  handling: agreement
    ? { handling: 'ENTRUSTED', agreement, statedBy: 'SYN-OP', statedAt: '2026-12-21T02:00:00Z' }
    : { handling: 'OWN', statedBy: 'SYN-OP', statedAt: '2026-12-21T02:00:00Z' },
});

const versionOf = (unit: string, over: Partial<SubmissionVersionBody> = {}): SubmissionVersionBody => ({
  version: `V-${unit}`,
  unit,
  procedure: 'SYN-PROC-US',
  contentDigest: 'SYN',
  members: ['DPCL-SYNNEW'],
  dossier: `SYN/DOSSIER/${unit}/v1`,
  roles: 'SYN/ROLES/SYN-CASE-OLD/v1',
  readinessBasis: 'SYN',
  authority: 'SYN',
  fixedAt: '2026-12-21T02:00:00Z',
  isCurrent: true,
  attempts: [{ sequence: 1, target: 'SYN-TARGET-ACE', result: 'REGISTERED_PENDING_SEND', receipts: [] }],
  memberWeights: [],
  ...over,
});

const resultOf = (unit: string, layer: string, over: Partial<ExternalResultBody> = {}): ExternalResultBody => ({
  source: `MANUAL/${unit}/${layer}`,
  layer,
  role: 'SYN-CBP-01',
  submissionVersion: `V-${unit}`,
  scope: unit,
  unattributable: false,
  layerConflict: false,
  correctionInForce: false,
  occurredAt: layer === 'RELEASE_RESULT' ? '2026-12-22T05:00:00Z' : '2026-12-22T04:00:00Z',
  recordedAt: '2026-12-22T06:00:00Z',
  ...(layer === 'RELEASE_RESULT' ? { release: { kind: 'FULL', authority: 'SYN-CBP-01', scope: unit } } : {}),
  ...over,
});

const old = caseOf({
  case: 'SYN-CASE-OLD',
  documentNumber: 'SYN-CC-OLD',
  units: [unitOf('DU-OLD', 'SYN-AG-1')],
  closure: { decidedBy: 'SYN-OP', cutoffAt: '', verifiedAt: '', closedAt: '2026-12-21T09:00:00Z', itemCount: 3, reopenCount: 0 },
});

const books = (over: Partial<BatchBooks> = {}): BatchBooks => ({
  cases: [old, caseOf({})],
  submissions: [versionOf('DU-OLD')],
  results: [resultOf('DU-OLD', 'BUSINESS_ACCEPTANCE'), resultOf('DU-OLD', 'RELEASE_RESULT')],
  readiness: [],
  authorities: [],
  catalogues: [
    {
      case: 'SYN-CASE-OLD',
      registeredAt: '2026-12-21T08:00:00Z',
      items: [
        { obligation: '申报', scope: 'DU-OLD', state: 'CONCLUDED', basis: 'MANUAL/DU-OLD/BUSINESS_ACCEPTANCE', appliesFrom: '2026-12-21T04:00:00Z' },
        { obligation: '放行', scope: 'DU-OLD', state: 'CONCLUDED', basis: 'MANUAL/DU-OLD/RELEASE_RESULT', appliesFrom: '2026-12-21T05:00:00Z' },
        { obligation: '缴税', scope: 'DU-OLD', state: 'HANDED_OVER', basis: '按月结单代缴', handedTo: 'SYN-BROKER', appliesFrom: '2026-12-21T05:00:00Z' },
      ],
    },
  ],
  gates: [],
  ...over,
});

const declared = (agreement = 'SYN-AG-1') => caseOf({ units: [unitOf('DU-SYN-CC-NEW', agreement)] });

test('没报过的：批次号由清关单号定，快照引用照先例换成自己的，通道与报关行照先例', () => {
  const plan = casePlan(books());
  equal(plan.declare.length, 1);
  const [row] = plan.declare;
  equal(row.unit, 'DU-SYN-CC-NEW');
  equal(row.dossier, 'SYN/DOSSIER/DU-SYN-CC-NEW/v1');
  equal(row.roles, 'SYN/ROLES/SYN-CASE-NEW/v1');
  equal(row.target, 'SYN-TARGET-ACE');
  equal(row.handling, 'ENTRUSTED/SYN-AG-1');
  deepEqual([row.ready, row.authorized, row.gaps], [false, false, []]);
});

test('先例的引用看不出按什么写的不照抄；没有先例时按自己的标识起、通道留空', () => {
  const shared = casePlan(books({ submissions: [versionOf('DU-OLD', { dossier: 'SYN-ONE-FOR-ALL' })] }));
  equal(shared.declare[0].dossier, 'DOSSIER/DU-SYN-CC-NEW/v1');
  const first = casePlan(books({ cases: [caseOf({})] }));
  deepEqual([first.declare[0].roles, first.declare[0].target, first.declare[0].handling], ['ROLES/SYN-CASE-NEW/v1', '', '']);
});

test('上次停在半路：登过的就绪与授权不再登；撤销过的不一起办', () => {
  const half = casePlan(books({ readiness: [{ unit: 'DU-SYN-CC-NEW', basis: 'SYN', judgedAt: '2026-12-22T00:00:00Z' }] }));
  deepEqual([half.declare[0].ready, half.declare[0].authorized], [true, false]);
  const revoked = casePlan(
    books({ readiness: [{ unit: 'DU-SYN-CC-NEW', basis: 'SYN', judgedAt: '2026-12-22T00:00:00Z', revokedBy: 'SYN', revokedAt: '2026-12-22T01:00:00Z' }] }),
  );
  equal(revoked.declare[0].ready, false);
  equal(revoked.declare[0].gaps.length, 1);
});

test('报过还没放行的等回执；发出机构只在先例都是同一家时带出', () => {
  const waiting = { cases: [old, declared()], submissions: [versionOf('DU-OLD'), versionOf('DU-SYN-CC-NEW')] };
  const [row] = casePlan(books(waiting)).receipt;
  deepEqual([row.version, row.sent, row.accepted, row.role], ['V-DU-SYN-CC-NEW', false, false, 'SYN-CBP-01']);
  const two = casePlan(
    books({ ...waiting, results: [resultOf('DU-OLD', 'BUSINESS_ACCEPTANCE'), resultOf('DU-OLD', 'RELEASE_RESULT', { role: 'SYN-CBP-02' })] }),
  );
  equal(two.receipt[0].role, '');
});

const released = (over: Partial<BatchBooks> = {}): BatchBooks =>
  books({
    cases: [old, declared()],
    submissions: [versionOf('DU-OLD'), versionOf('DU-SYN-CC-NEW')],
    results: [
      resultOf('DU-OLD', 'BUSINESS_ACCEPTANCE'),
      resultOf('DU-OLD', 'RELEASE_RESULT'),
      resultOf('DU-SYN-CC-NEW', 'BUSINESS_ACCEPTANCE'),
      resultOf('DU-SYN-CC-NEW', 'RELEASE_RESULT'),
    ],
    ...over,
  });

test('放行了的：核对项照先例，依据换成自己的海关结果，同一家报关才照移交', () => {
  const [row] = casePlan(released()).close;
  deepEqual(row.gaps, []);
  deepEqual(
    row.items.map(({ obligation, state, basis, handedTo }) => [obligation, state, basis, handedTo]),
    [
      ['申报', 'CONCLUDED', 'MANUAL/DU-SYN-CC-NEW/BUSINESS_ACCEPTANCE', undefined],
      ['放行', 'CONCLUDED', 'MANUAL/DU-SYN-CC-NEW/RELEASE_RESULT', undefined],
      ['缴税', 'HANDED_OVER', '按月结单代缴', 'SYN-BROKER'],
    ],
  );
  const other = casePlan(released({ cases: [old, declared('SYN-AG-2')] })).close[0];
  equal(other.items.length, 2);
  ok(other.gaps[0].includes('缴税'));
});

test('凭别的东西了结过的项、缺先例的、部分放行的都不一起办', () => {
  const paid = released();
  const bill = {
    ...paid,
    catalogues: [{ ...paid.catalogues[0], items: [{ obligation: '缴税', scope: 'DU-OLD', state: 'CONCLUDED', basis: 'SYN-税单-7', appliesFrom: '2026-12-21T05:00:00Z' }] }],
  };
  deepEqual(casePlan(bill).close[0].gaps, ['「缴税」要另填依据，逐张登']);
  equal(casePlan(released({ catalogues: [] })).close[0].gaps.length, 1);
  const partial = resultOf('DU-SYN-CC-NEW', 'RELEASE_RESULT', { release: { kind: 'PARTIAL', authority: 'SYN-CBP-01', scope: 'DU-SYN-CC-NEW' } });
  ok(casePlan(released({ results: [...paid.results.slice(0, 3), partial] })).close[0].gaps[0].includes('只放行了一部分'));
});

test('放行之后又下过处置决定的不一起关', () => {
  const seized = resultOf('DU-SYN-CC-NEW', 'DISPOSITION_DECISION', { source: 'MANUAL/SEIZED' });
  const [row] = casePlan(released({ results: [...released().results, seized] })).close;
  equal(row.gaps.length, 1);
  ok(row.gaps[0].includes('处置决定'));
});

test('被更正掉的放行不算放行', () => {
  const results = [
    ...released().results.slice(0, 3),
    resultOf('DU-SYN-CC-NEW', 'RELEASE_RESULT'),
    resultOf('DU-SYN-CC-NEW', 'PROCESS_DECISION', { source: 'MANUAL/FIX', correctsSource: 'MANUAL/DU-SYN-CC-NEW/RELEASE_RESULT', correctionInForce: true }),
  ];
  const plan = casePlan(released({ results }));
  deepEqual([plan.close.length, plan.receipt.length], [0, 1]);
});

test('要检查的步取登过而且要等放行的；这一批另登的顶替随程序登的', () => {
  const gate = (scope: string, action: string, notGuarded: boolean) => ({ scope, action, boundary: 'SYN-PROC-US', registeredAt: '', notGuarded, findings: [] });
  const gates = [
    gate('DU-SYN-CC-NEW', 'OUTBOUND_RELEASE', true),
    gate('*', 'OUTBOUND_RELEASE', false),
    gate('*', 'FINAL_DELIVERY', false),
    gate('*', 'LOADING_DEPARTURE', true),
    { ...gate('*', 'CROSS_CUSTOMS_MOVEMENT', false), boundary: 'SYN-PROC-OTHER' },
  ];
  deepEqual(casePlan(released({ gates })).close[0].actions, ['FINAL_DELIVERY']);
});

test('关掉的不列；拆成几批的只报张数', () => {
  const split = caseOf({ units: [unitOf('DU-A'), unitOf('DU-B')] });
  const plan = casePlan(books({ cases: [old, split] }));
  deepEqual([plan.declare.length, plan.receipt.length, plan.close.length, plan.severalUnits], [0, 0, 0, 1]);
  equal(batchUnitOf(caseOf({ documentNumber: undefined })), 'DU-SYN-CASE-NEW');
});

test('待建的：同一票几件合成一张；带不全的、规则要人看的说缺什么', () => {
  const pending = (parcel: string, candidates = '') => ({
    key: `pending:${parcel}`,
    values: {
      shipmentRequest: 'SYN-SHR',
      waybill: 'SYN-WB-9',
      side: '进口',
      direction: 'IMPORT',
      jurisdiction: 'SYN-JUR-US',
      procedure: 'SYN-PROC-US',
      customer: 'SYN-ACCT',
      waybillParcels: 'DPCL-1\nDPCL-2',
      candidates,
    },
  });
  const sources = { ...noCaseEstablishmentSources, recentCases: [old], allCasesRead: true };
  const rows = establishRows([pending('DPCL-1'), pending('DPCL-2')], sources);
  equal(rows.length, 1);
  deepEqual([rows[0].parcels, rows[0].obligation, rows[0].roles, rows[0].gaps], [['DPCL-1', 'DPCL-2'], 'SYN-PROC-US/SYN-WB-9', roles, []]);
  equal(establishRows([pending('DPCL-1', '这一侧有 2 条可用的规则')], sources)[0].gaps.length, 1);
  equal(establishRows([pending('DPCL-1')], noCaseEstablishmentSources)[0].gaps.length, 2);
});
