import { test } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { formatInstant } from '../moment';
import { segmentHash } from '../operations/segment-records';
import type { DirectOperatingDispositionRecord, OperatingResultRecord } from '../settlement/api';
import { setCurrentFeeItemNames } from '../settlement/fee-item-names';
import { settlementStallsHash } from '../settlement-parameters/settlement-parameters-address';
import { operatingHash, operatingPlaceHash, operatingPlaceOf, reasonCodes } from './operating-address';
import { loadParcels, type ParcelInHand } from './operating-books';
import {
  allocationPill,
  allocationText,
  basisGroups,
  basisTitle,
  conversionText,
  dispositionReasonText,
  fixOf,
  hasLeft,
  isLoss,
  lackOption,
  missingClauses,
  missingText,
  placeOf,
  rederiveText,
  sideText,
  signedAmount,
  sourceName,
  standingOf,
} from './operating-words';

const at = '2026-12-10T08:30:00Z';
const missing = (basis: string, reason?: string, segments?: DirectOperatingDispositionRecord['segments']): DirectOperatingDispositionRecord => ({ scope: 'SYN-PARCEL', basis, disposition: 'INCOMPLETE_COST', reason, segments, recordedAt: at });
const result = (basis: string, margin = '1000'): OperatingResultRecord => ({ scope: 'SYN-PARCEL', period: 'DIRECT', basis, currency: 'CNY', margin, version: 'direct-1', asOf: at, recordedAt: at, components: [] });
const parcel = (progress: string, dispositions: DirectOperatingDispositionRecord[], results: OperatingResultRecord[] = [], adopted = [...results, ...dispositions].map(({ basis }) => basis)): ParcelInHand => ({ scope: 'SYN-PARCEL', recordedAt: at, progress, results, dispositions, adopted });
const both = { adopted: ['ESTIMATED', 'CONFIRMED'] };
const names = { countries: new Map(), currencies: new Map(), currencyScales: new Map([['CNY', 2], ['SGD', 2]]) };

// ── 地址 ──

test('地址记着看法、哪一队、走到哪、缺什么；队定了看法，对不上的几格不认；点开的那一件不留在地址上', () => {
  deepEqual(operatingPlaceOf('#/operating-metrics'), { show: 'parcels', task: '', only: '', lack: '' });
  deepEqual(operatingPlaceOf('#/operating-metrics?task=fix&lack=SEGMENT_OPEN&only=WAITING'), { show: 'parcels', task: 'fix', only: '', lack: 'SEGMENT_OPEN' });
  deepEqual(operatingPlaceOf('#/operating-metrics?task=loss&lack=SEGMENT_OPEN'), { show: 'parcels', task: 'loss', only: '', lack: '' });
  deepEqual(operatingPlaceOf('#/operating-metrics?task=left&only=WAITING'), { show: 'allocations', task: 'left', only: '', lack: '' });
  deepEqual(operatingPlaceOf('#/operating-metrics?show=allocations&lack=SEGMENT_OPEN'), { show: 'allocations', task: '', only: '', lack: '' });
  deepEqual(operatingPlaceOf('#/operating-metrics?only=TO_FIX&lack=NOPE'), { show: 'parcels', task: '', only: '', lack: '' }, '要人补的是一队，不是一步；不认得的词不带着');
  equal(operatingPlaceHash('#/operating-metrics?q=SYN&open=SYN-PARCEL&view=v1', { show: 'parcels', task: 'fix', only: '', lack: 'NOT_FINAL' }), '#/operating-metrics?q=SYN&view=v1&task=fix&lack=NOT_FINAL');
  equal(operatingHash({ show: 'allocations', open: 'SYN-ALLOC' }), '#/operating-metrics?show=allocations&open=SYN-ALLOC');
});

// ── 走到哪、去哪里补 ──

test('一行说走到哪：要人补的只说要补的几样，等着的说在等什么，两个口径缺一样的不说两遍', () => {
  deepEqual(standingOf(parcel('ANSWERED', [], [result('ESTIMATED')])), { pill: { label: '算出来了', tone: 'good' }, note: '' });
  equal(standingOf(parcel('WAITING', [missing('CONFIRMED', 'NOT_FINAL'), missing('ESTIMATED', 'NOT_FINAL')])).note, '货还没走完');
  const mixed = parcel('TO_FIX', [
    missing('ESTIMATED', 'SEGMENT_COST_PENDING', [
      { segment: 'SYN-SEG-1', reason: 'SEGMENT_COST_PENDING' },
      { segment: 'SYN-SEG-2', reason: 'SEGMENT_UNCOMMISSIONED' },
    ]),
    missing('CONFIRMED', 'SUPPLIER_COST_UNAUDITED'),
  ]);
  deepEqual(standingOf(mixed), { pill: { label: '要人补', tone: 'warn' }, note: '有一段没指定委托' });
  deepEqual(fixOf(mixed), { label: '去指定委托', href: segmentHash('SYN-SEG-2') });
  equal(standingOf(parcel('SOMETHING_NEW', [missing('ESTIMATED', 'SOMETHING_ELSE')])).note, 'SOMETHING_ELSE', '认不出的词照原样露出来');
});

test('没有客户费用：预估口径上是没算出来，要去看停在哪；已确认口径上只是等确认，不催人', () => {
  const unformed = parcel('TO_FIX', [missing('ESTIMATED', 'CUSTOMER_SIDE_MISSING'), missing('CONFIRMED', 'CUSTOMER_SIDE_MISSING')]);
  equal(standingOf(unformed).note, '没有客户费用');
  equal(fixOf(unformed)?.href, settlementStallsHash);
  const unconfirmed = parcel('WAITING', [missing('CONFIRMED', 'CUSTOMER_SIDE_MISSING')], [result('ESTIMATED')]);
  equal(standingOf(unconfirmed).note, '客户费用没确认');
  equal(fixOf(unconfirmed), undefined);
  equal(missingText(missing('CONFIRMED', 'CUSTOMER_SIDE_MISSING'), both), '客户费用还没确认，确认了才有');
  deepEqual(basisGroups(unformed).map(({ bases }) => bases), [['CONFIRMED'], ['ESTIMATED']], '两个口径说的不是一回事，不并成一节');
});

test('只采用已确认的分不出是没算出来还是没确认：两样都说，叫人去看客户费用，不说成等着就行', () => {
  const only = parcel('TO_FIX', [missing('CONFIRMED', 'CUSTOMER_SIDE_MISSING')]);
  equal(standingOf(only).note, '没有已确认的客户费用');
  ok(fixOf(only)?.href.startsWith('#/charges-billing?q='), fixOf(only)?.href);
  const [clause] = missingClauses(only.dispositions[0], only);
  ok(clause.lead.includes('还没算出来') && clause.lead.includes('还没确认'), clause.lead);
  equal(clause.going?.href, fixOf(only)?.href);
});

test('采用了却一点数都没有的口径：说出是哪一口还没有，不说成都算出来了；要人补的先说要补的', () => {
  equal(standingOf(parcel('WAITING', [], [result('ESTIMATED')], both.adopted)).note, '已确认的还没有');
  equal(standingOf(parcel('ANSWERED', [], [result('ESTIMATED')], ['ESTIMATED'])).note, '');
  equal(standingOf(parcel('TO_FIX', [missing('ESTIMATED', 'CURRENCY_MIXED')], [], both.adopted)).note, '没定折成哪种币');
});

test('货走完了还写着在段上，是漏登了离段：要人补，去处是那一段', () => {
  const left = parcel('TO_FIX', [missing('ESTIMATED', 'SEGMENT_NOT_LEFT', [{ segment: 'SYN-SEG-1', reason: 'SEGMENT_NOT_LEFT' }])]);
  equal(standingOf(left).note, '有一段没登离段');
  deepEqual(fixOf(left), { label: '去补登离段', href: segmentHash('SYN-SEG-1') });
  ok(missingText(left.dispositions[0], left).includes('漏登'));
});

test('补的去处：头一样没有去处就看后一样；等着的、登了不分摊的没有去处', () => {
  equal(fixOf(parcel('TO_FIX', [missing('ESTIMATED', 'ALLOCATION_BASIS_MISSING')])), undefined);
  equal(fixOf(parcel('TO_FIX', [missing('ESTIMATED', 'ALLOCATION_BASIS_MISSING'), missing('CONFIRMED', 'CURRENCY_MIXED')]))?.href, '#/settlement-parameters?show=company&open=conversion');
  for (const reason of ['NOT_FINAL', 'SEGMENT_COST_PENDING', 'SUPPLIER_COST_UNAUDITED', 'SHARED_COST_NOT_ALLOCATED']) equal(fixOf(parcel('WAITING', [missing('ESTIMATED', reason, [{ segment: 'SYN-SEG-1', reason }])])), undefined, reason);
  const customs = (reason: string) => fixOf(parcel('TO_FIX', [missing('ESTIMATED', reason, [{ segment: '', reason, declaration: 'SYN-DU-1' }])]));
  equal(customs('CUSTOMS_HANDLER_UNSTATED')?.href, '#/customs-cases?q=SYN-DU-1');
  ok(customs('CUSTOMS_CHARGE_UNRESOLVED')?.href.includes('declaration=SYN-DU-1'));
});

test('每一样缺的都有短短一格与整句两种说法；没有原因的旧答案说没记下，早先的词也说得出，认不出的照原样', () => {
  for (const reason of reasonCodes) ok(lackOption(reason) !== reason && dispositionReasonText(reason) !== reason, reason);
  equal(new Set(reasonCodes.map(lackOption)).size, reasonCodes.length, '选项不重名');
  equal(dispositionReasonText(undefined), '算不出来，没有记下缺什么');
  ok(dispositionReasonText('SHARED_COST').includes('分摊'));
  equal(dispositionReasonText('SOMETHING_NEW'), 'SOMETHING_NEW');
});

// ── 右栏 ──

test('右栏一个口径一节，已确认在前；两个口径缺的一模一样并成一节，不一样的各成一节', () => {
  const kinds = (row: ParcelInHand) => basisGroups(row).map(({ kind, bases }) => `${kind}:${bases.join('+')}`);
  deepEqual(kinds(parcel('WAITING', [missing('CONFIRMED', 'SUPPLIER_COST_UNAUDITED')], [result('ESTIMATED')])), ['missing:CONFIRMED', 'result:ESTIMATED']);
  deepEqual(kinds(parcel('WAITING', [missing('ESTIMATED', 'NOT_FINAL'), missing('CONFIRMED', 'NOT_FINAL')])), ['missing:CONFIRMED+ESTIMATED']);
  deepEqual(kinds(parcel('ANSWERED', [], [result('ESTIMATED'), result('CONFIRMED')])), ['result:CONFIRMED', 'result:ESTIMATED']);
  equal(basisTitle(['CONFIRMED', 'ESTIMATED']), '已确认、预估毛利');
});

test('缺的是段时照缺的那一样分开说，段号打得开那一段；没点名段的照原因说', () => {
  const record = missing('ESTIMATED', 'SEGMENT_UNCOMMISSIONED', [
    { segment: 'SYN-SEG-LH', reason: 'SEGMENT_UNCOMMISSIONED' },
    { segment: 'SYN-SEG-SG', reason: 'SEGMENT_UNCOMMISSIONED' },
    { segment: 'SYN-SEG-LM', reason: 'SEGMENT_OPEN' },
  ]);
  ok(missingText(record, both).startsWith('运输段 SYN-SEG-LH、SYN-SEG-SG 还没指定委托'), missingText(record, both));
  ok(missingText(record, both).includes('；运输段 SYN-SEG-LM 系统不会自己算这件货的运费'), missingText(record, both));
  deepEqual(missingClauses(record, both).map(({ refs }) => refs.map(({ href }) => href)), [[segmentHash('SYN-SEG-LH'), segmentHash('SYN-SEG-SG')], [segmentHash('SYN-SEG-LM')]]);
  equal(missingText(missing('ESTIMATED', 'NOT_FINAL'), both), dispositionReasonText('NOT_FINAL'));
  equal(missingText(missing('ESTIMATED', 'SEGMENT_OPEN', [{ segment: 'SYN-SEG-X', reason: 'SEGMENT_NEW' }]), both), 'SEGMENT_NEW SYN-SEG-X');
});

test('供应商成本没算出来的点名停着的那几笔，有段的打得开那一段，另指去看停在哪一步', () => {
  const [clause] = missingClauses(
    missing('ESTIMATED', 'SUPPLIER_COST_UNFORMED', [
      { segment: 'SYN-SEG-LH', reason: 'SUPPLIER_COST_UNFORMED', occurrence: 'SYN-TCO-01' },
      { segment: '', reason: 'SUPPLIER_COST_UNFORMED', occurrence: 'SYN-TCO-02' },
    ]),
    both,
  );
  deepEqual(clause.refs, [{ label: 'SYN-SEG-LH（发生项 SYN-TCO-01）', href: segmentHash('SYN-SEG-LH') }, { label: '发生项 SYN-TCO-02' }]);
  equal(clause.going?.href, settlementStallsHash);
  equal(missingClauses(missing('ESTIMATED', 'SUPPLIER_COST_UNFORMED'), both)[0].going?.href, settlementStallsHash, '没有点名的旧答案也指过去');
});

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——放行了而报关费没落定的批次挡住毛利，点名批次与去处。
test('报关费没落定的点名报关批次：没写由谁报关的去写明，算不出来的去看缺什么或照账单登一笔', () => {
  const [handler, charge] = missingClauses(
    missing('ESTIMATED', 'CUSTOMS_HANDLER_UNSTATED', [
      { segment: '', reason: 'CUSTOMS_HANDLER_UNSTATED', declaration: 'SYN-DU-1' },
      { segment: '', reason: 'CUSTOMS_CHARGE_UNRESOLVED', declaration: 'SYN-DU-2' },
    ]),
    both,
  );
  equal(handler.refs[0].href, '#/customs-cases?q=SYN-DU-1');
  equal(handler.going, undefined);
  ok(charge.going?.href.includes('declaration=SYN-DU-2'), charge.going?.href);
});

test('一项收入或成本说是谁的、什么费用、哪一段或哪一批报关，带正负号；查不到的格空着', () => {
  const who = (party: string) => (party === 'SYN-PARTY-CARRIER' ? '合成承运' : party);
  setCurrentFeeItemNames(new Map([['SYN-FEE-TRUNK', '干线成本']]));
  equal(sourceName({ supplier: 'SYN-PARTY-CARRIER', feeItem: 'SYN-FEE-TRUNK' }, who), '合成承运，干线成本');
  equal(sourceName({ supplier: 'SYN-PARTY-BROKER' }, who), 'SYN-PARTY-BROKER');
  equal(sourceName({}, who), '');
  setCurrentFeeItemNames(new Map());
  deepEqual(placeOf({ segment: 'SYN-SEG-01' }), { lead: '运输段', label: 'SYN-SEG-01', href: segmentHash('SYN-SEG-01') });
  deepEqual(placeOf({ declaration: 'SYN-DU-1' }), { lead: '报关批次', label: 'SYN-DU-1', href: '#/customs-cases?q=SYN-DU-1' });
  equal(placeOf({}), undefined);
  ok(signedAmount({ effect: 'DECREASES', amount: '100' }, 'CNY').startsWith('− '));
  ok(signedAmount({ effect: 'INCREASES', amount: '100' }, 'CNY').startsWith('+ '));
  equal(isLoss('-1'), true);
  equal(isLoss('0'), false);
});

test('换算过的一项写出原币、汇率与照的哪一版', () => {
  equal(conversionText({ originalCurrency: 'SGD', originalAmount: '460', series: 'SYN-FX-SGD-CNY', seriesVersion: 'v2', rate: '5.35', at }, names), '原币 4.60 SGD × 5.35（SYN-FX-SGD-CNY v2）');
  equal(conversionText(undefined), '');
});

test('分来的一项写出分法、这一件的权重、来源金额与规则；看不全客户的人不给来源金额', () => {
  const base = { allocation: 'SHARED/SYN-COST', allocationVersion: 'alloc-1', sourceAmount: '30000', currency: 'CNY', rule: 'SYN-RULE/v1' };
  equal(allocationText({ ...base, form: 'BY_WEIGHT', weight: '2.5', totalWeight: '7.5', unit: 'KG' }, names), '按重 2.5 / 7.5 KG 分自 300.00 CNY（规则 SYN-RULE/v1）');
  equal(allocationText({ ...base, form: 'BY_PIECE', weight: '1', totalWeight: '3' }, names), '按件 1 / 3 分自 300.00 CNY（规则 SYN-RULE/v1）');
  equal(allocationText({ ...base, form: 'BY_REVENUE', weight: '9100', totalWeight: '30300', unit: 'CNY' }, names), '按收入 91.00 / 303.00 CNY 分自 300.00 CNY（规则 SYN-RULE/v1）');
  const { sourceAmount: _, ...hidden } = base;
  ok(allocationText({ ...hidden, form: 'BY_REVENUE', weight: '9100', unit: 'CNY' }, names).includes('看得到全部客户的人才看得到明细'));
  equal(allocationText(undefined), '');
});

test('重算没走完时说从几时起、算了几件；没分完的分摊单独标出来', () => {
  ok(rederiveText({ requestedAt: at, rederived: 37 }).includes(`${formatInstant(at, { precision: 'minute' })} 起`));
  ok(rederiveText({ requestedAt: at, rederived: 37 }).includes('已经算了 37 件'));
  const portions = [{ target: 'SYN-PARCEL', amount: '100' }];
  equal(allocationPill({ unallocatedAmount: '0', portions }).label, '分完了');
  equal(allocationPill({ unallocatedAmount: '5', portions }).label, '没分完');
  equal(allocationPill({ unallocatedAmount: '100', portions: [] }).label, '一件都没分');
  equal(hasLeft({ unallocatedAmount: '-3' }), true);
  const sides = ['ESTIMATE', 'RECEIVABLE', 'EXPECTED_COST', 'PAYABLE', 'CREDIT'];
  equal(new Set(sides.map((side) => sideText({ side }))).size, sides.length, '同一笔成本预估与应付各分一次，说法分得开');
  equal(sideText({}), '');
});

// ── 取数 ──

test('后台还是旧的那一版、答复里没有按货列的那一份：当作没有读到，不说成一件都没有', async () => {
  const answer = (body: unknown) => {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch;
  };
  answer({ outcome: 'OPERATING_RESULTS_LISTED', results: [], dispositions: [], page: { size: 20, next: null, total: 0 } });
  equal((await loadParcels({})).kind, 'noAnswer');
  answer({ outcome: 'OPERATING_RESULTS_LISTED', bases: ['CONFIRMED'], parcels: [{ scope: 'SYN-PARCEL' }], page: { size: 20, next: null, total: 1 } });
  const found = await loadParcels({});
  deepEqual(found.kind === 'outcome' && found.body.parcels[0].adopted, ['CONFIRMED'], '采用的口径跟到每一件上');
  answer({ outcome: 'OPERATING_BASIS_UNCONFIGURED', parcels: [], page: { size: 0, next: null, total: 0 } });
  equal((await loadParcels({})).kind, 'outcome');
});
