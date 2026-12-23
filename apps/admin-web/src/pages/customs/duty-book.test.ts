// Covers: 每一批的税费逐笔怎么算、扣着哪几步、哪几批要催；与服务端放行检查同一个口径
import { test } from 'node:test';
import { deepEqual, equal } from 'node:assert/strict';
import type { ExternalResultBody } from './api';
import { checkState, dutyBookOf, standingOf, type DutyRecords } from './duty-book';

const day = (n: number) => `2026-12-${String(n).padStart(2, '0')}T00:00:00Z`;
const unit = (id: string, members: string[], over = {}) => ({ unit: id, procedure: 'P1', members, formedAt: day(1), ...over });
const clearance = (id: string, units: ReturnType<typeof unit>[], over = {}) => ({ case: id, jurisdiction: 'J', direction: 'IMPORT', procedure: 'P1', obligation: `SYN/${id}-W`, establishedAt: day(1), parcels: units.flatMap((u) => u.members.map((parcel) => ({ parcel, customer: 'C', sourceRef: 'SHR-1/SUBV-1' }))), roles: [], units, ...over });
const result = (source: string, layer: string, scope: string, at = 2, over = {}) => ({ source, layer, scope, unattributable: false, layerConflict: false, correctionInForce: false, occurredAt: day(at), recordedAt: day(at), ...over });
const told = (scope: string, duty: string | undefined, at = 3, over = {}) => ({ scope, kind: duty ? 'ASSESSED_DUTY' : 'EXPLICITLY_NOT_REQUIRED', duty, noPayBasis: duty ? undefined : 'B', obligor: 'O', requirement: 'R', target: 'T', formedAt: day(at), ...over });
const check = (scope: string, duty: string, at = 4, over = {}) => ({ duty, funds: 'F', fundsVersion: '1', scope, procedure: 'P1', version: `V${at}`, coverage: 'COVERED', delta: 'NO_DELTA', validity: 'VALID', basis: 'B', verifiedAt: day(at), ...over });
const gate = (action: string, scope = '*', notGuarded = false) => ({ scope, action, boundary: 'P1', registeredAt: day(1), notGuarded, findings: [] });
const rule = (action: string, scope = '*', over = {}) => ({ scope, action, boundary: 'P1', registeredAt: day(1), notAPrecondition: false, acceptCoverage: ['COVERED'], acceptDelta: ['NO_DELTA', 'EXCESS'], acceptValidity: ['VALID'], ...over });
const none = { cases: [clearance('A', [unit('U', ['X1', 'X2'])])], results: [], collaborations: [], verifications: [], gates: [gate('FINAL_DELIVERY')], rules: [rule('FINAL_DELIVERY')], regulatory: [], internal: [], payers: [] };
const bookOf = (records: object) => dutyBookOf({ ...none, ...records } as unknown as DutyRecords);
const batch = (records: object, key = 'U') => bookOf(records).byKey.get(key)!;
const states = (records: object) => batch(records).duties.map((duty) => [duty.duty, duty.state]);
const stop = (records: object, step: string, key = 'U') => batch(records, key).stops.find((one) => one.step === step);

test('规则要看税费而还没说过要不要付：催着说，货停在那一步', () => {
  deepEqual(batch({}).tasks, ['say']);
  equal(stop({}, 'FINAL_DELIVERY')?.tax, true);
  equal(stop({}, 'OUTBOUND_RELEASE')?.tax, false);
  deepEqual(batch({ rules: [rule('FINAL_DELIVERY', '*', { notAPrecondition: true })] }).tasks, []);
});

test('某一批另登了放行检查，就只读它自己那一份规则', () => {
  const own = { gates: [gate('FINAL_DELIVERY'), gate('FINAL_DELIVERY', 'U', true)] };
  deepEqual(batch(own).tasks, []);
  // 这一批另登了检查、没登税费规则：服务端不拿清关方式的那一份来补，货停住，要办的是去定规则。
  const half = { gates: [gate('FINAL_DELIVERY'), gate('FINAL_DELIVERY', 'U')], rules: [rule('FINAL_DELIVERY')] };
  deepEqual([batch(half).taxed, batch(half).tasks], [[], ['rule']]);
  equal(stop(half, 'FINAL_DELIVERY')?.unset, 'batch');
});

test('登了放行检查没登税费规则的，不写成不拦：去定规则', () => {
  const records = { rules: [] };
  deepEqual(batch(records).tasks, ['rule']);
  deepEqual([stop(records, 'FINAL_DELIVERY')?.unset, stop(records, 'FINAL_DELIVERY')?.tax], ['procedure', false]);
  equal(stop({ gates: [], rules: [] }, 'FINAL_DELIVERY')?.unset, undefined);
  equal(stop({ gates: [gate('FINAL_DELIVERY', '*', true)], rules: [] }, 'FINAL_DELIVERY')?.unset, undefined);
});

test('海关核了税没定谁付、定了没对付款、付清了，一笔一笔分开算', () => {
  const results = [result('D1', 'ASSESSED_DUTY', 'U'), result('D2', 'ASSESSED_DUTY', 'U')];
  deepEqual(states({ results }), [['D1', 'unassigned'], ['D2', 'unassigned']]);
  deepEqual(batch({ results }).tasks, ['assign']);
  const half = { results, collaborations: [told('U', 'D1'), told('U', 'D2')], verifications: [check('U', 'D1')] };
  deepEqual(states(half), [['D1', 'paid'], ['D2', 'unpaid']]);
  deepEqual(batch(half).tasks, ['pay']);
  equal(stop(half, 'FINAL_DELIVERY')?.tax, true);
  const full = { ...half, verifications: [check('U', 'D1'), check('U', 'D2')] };
  deepEqual(batch(full).tasks, []);
  equal(stop(full, 'FINAL_DELIVERY')?.tax, false);
});

test('以最近那一次核对为准：钱退回去了就又没付清', () => {
  const records = { results: [result('D1', 'ASSESSED_DUTY', 'U')], collaborations: [told('U', 'D1')], verifications: [check('U', 'D1', 4), check('U', 'D1', 5, { validity: 'INVALIDATED' })] };
  deepEqual(states(records), [['D1', 'doubt']]);
  equal(batch(records).duties[0].checks[0].version, 'V5');
});

test('海关更正过的税费换成新的那一份，旧份上的付款不算，谁付照旧份带着', () => {
  const records = { results: [result('D1', 'ASSESSED_DUTY', 'U'), result('D2', 'ASSESSED_DUTY', 'U', 6, { correctsSource: 'D1', correctionInForce: true })], collaborations: [told('U', 'D1')], verifications: [check('U', 'D1')] };
  deepEqual(states(records), [['D2', 'unassigned']]);
  equal(batch(records).duties[0].before?.obligor, 'O');
  const lapsed = { ...records, results: [records.results[0], { ...records.results[1], correctionInForce: false, correctsSource: undefined, scope: 'V' }] };
  deepEqual(states(lapsed), [['D1', 'paid']]);
});

test('登过不用付的，只管在它之前核下来的', () => {
  const before = { results: [result('D1', 'ASSESSED_DUTY', 'U', 2)], collaborations: [told('U', undefined, 3)] };
  deepEqual(states(before), [['D1', 'waived'], ['', 'waived']]);
  equal(stop(before, 'FINAL_DELIVERY')?.tax, false);
  deepEqual(batch(before).tasks, []);
  const after = { ...before, results: [result('D1', 'ASSESSED_DUTY', 'U', 5)] };
  deepEqual(states(after), [['D1', 'unassigned'], ['', 'waived']]);
  equal(stop(after, 'FINAL_DELIVERY')?.tax, true);
  // 核下来在前，后来又被更正的，照样要付。
  const corrected = { ...before, results: [result('D1', 'ASSESSED_DUTY', 'U', 2), result('D2', 'ASSESSED_DUTY', 'U', 6, { correctsSource: 'D1', correctionInForce: true })] };
  deepEqual(states(corrected), [['D2', 'unassigned'], ['', 'waived']]);
});

test('只说一笔不用付的，别的几笔照样要付；定过谁付以后又免掉的也算', () => {
  const results = [result('D1', 'ASSESSED_DUTY', 'U'), result('D2', 'ASSESSED_DUTY', 'U')];
  const free = (duty: string, at: number) => told('U', duty, at, { kind: 'EXPLICITLY_NOT_REQUIRED', noPayBasis: 'B' });
  const one = { results, collaborations: [told('U', 'D1', 3), free('D1', 4)] };
  deepEqual(states(one), [['D1', 'waived'], ['D2', 'unassigned']]);
  deepEqual([batch(one).duties[0].told?.formedAt, batch(one).duties[0].waiver?.formedAt], [day(3), day(4)]);
  deepEqual(batch(one).tasks, ['assign']);
  equal(stop(one, 'FINAL_DELIVERY')?.tax, true);
  const both = { results, collaborations: [free('D1', 4), free('D2', 4)] };
  equal(stop(both, 'FINAL_DELIVERY')?.tax, false);
  // 说过不用付，后来又定了谁付：那一份不管用了，也不能再登第二份。
  const again = batch({ results, collaborations: [free('D1', 3), told('U', 'D1', 5)] }).duties[0];
  deepEqual([again.state, again.spent], ['unpaid', true]);
  // 免的是旧份，海关改过以后的那一份照样要付。
  const corrected = { results: [result('D1', 'ASSESSED_DUTY', 'U'), result('D3', 'ASSESSED_DUTY', 'U', 6, { correctsSource: 'D1', correctionInForce: true })], collaborations: [free('D1', 4)] };
  deepEqual(states(corrected), [['D3', 'unassigned']]);
  // 册上找不到那一笔的也摆出来：服务端认它不用付。
  deepEqual(states({ collaborations: [free('D9', 4)] }), [['D9', 'waived']]);
});

test('没有规则看税费时，没付清的照样催；清关单放行后就关了，欠着税的也照样催', () => {
  const owed = { gates: [], rules: [], results: [result('D1', 'ASSESSED_DUTY', 'U')] };
  deepEqual(batch(owed).tasks, ['assign']);
  equal(stop(owed, 'FINAL_DELIVERY')?.tax, false);
  const closed = { cases: [clearance('A', [unit('U', ['X1'])], { closure: { closedAt: day(9) } })] };
  deepEqual(batch({ ...owed, ...closed }).tasks, ['assign']);
  deepEqual(batch(closed).tasks, ['say']);
  // 单子关了以后才定的规则，不回头催。
  deepEqual(batch({ ...closed, gates: [{ ...gate('FINAL_DELIVERY'), registeredAt: day(10) }] }).tasks, []);
});

const internal = (id: string, coverage: object[], decisions: object[] = []) => ({ restriction: id, source: 'S', basis: 'B', mode: 'MANUAL', decidedBy: 'op', condition: 'C', startedAt: day(3), coverage, decisions });
const cover = (scope: string, action: string, standing = 'IN_FORCE') => ({ scope, action, standing });
const decide = (kind: string, covers: object[]) => ({ decision: kind, kind, covers, evidence: 'E', decidedBy: 'op', authority: 'A', decidedAt: day(4) });

test('公司扣一件和扣整批分得开；放过的那几项不再拦，没放的继续拦', () => {
  const one = { internal: [internal('H1', [cover('X1', 'FINAL_DELIVERY'), cover('X1', 'LOADING_DEPARTURE')])] };
  equal(stop(one, 'FINAL_DELIVERY')?.some, 1);
  deepEqual(batch(one).tasks, ['hold', 'say']);
  const part = { internal: [internal('H1', [cover('U', 'FINAL_DELIVERY'), cover('U', 'LOADING_DEPARTURE')], [decide('RELEASE', [cover('U', 'LOADING_DEPARTURE')])])] };
  equal(stop(part, 'LOADING_DEPARTURE')?.held, false);
  deepEqual([stop(part, 'FINAL_DELIVERY')?.held, stop(part, 'FINAL_DELIVERY')?.some], [true, undefined]);
  const unsure = internal('H2', [cover('U', 'FINAL_DELIVERY', 'UNCONFIRMED')]);
  equal(batch({ internal: [unsure] }).holds[0].open[0].unsure, 'UNCONFIRMED');
  equal(batch({ internal: [{ ...unsure, decisions: [decide('CONFIRM', [cover('U', 'FINAL_DELIVERY')])] }] }).holds[0].open[0].unsure, undefined);
});

test('海关扣的放过就不拦；还没进批次的包裹自己成一组', () => {
  const customs = { restriction: 'R1', decision: 'K1', scope: 'U', constrains: ['FINAL_DELIVERY'], effectiveAt: day(3) };
  equal(stop({ regulatory: [customs] }, 'FINAL_DELIVERY')?.held, true);
  equal(stop({ regulatory: [{ ...customs, releasedAt: day(5), releasedBy: 'L1' }] }, 'FINAL_DELIVERY')?.held, false);
  const loose = { internal: [internal('H3', [cover('X9', 'OUTBOUND_RELEASE')])] };
  equal(batch(loose, 'X9').kind, 'loose');
  equal(stop(loose, 'OUTBOUND_RELEASE', 'X9')?.held, true);
});

test('换过批次的包裹认现在那一批', () => {
  const book = bookOf({ cases: [clearance('A', [unit('U', ['X1']), unit('U2', ['X1'], { replacesUnit: 'U', formedAt: day(5) })])], internal: [internal('H1', [cover('X1', 'FINAL_DELIVERY')])] });
  equal(book.byKey.get('U')?.live, false);
  equal(book.homes.get('X1'), 'U2');
  equal(book.byKey.get('U2')?.holds.length, 1);
  equal(book.byKey.get('U')?.holds.length, 0);
});

test('一件货出口、进口各在一批里：扣了哪一批，另一批走到同一步也停', () => {
  const cases = [clearance('E', [unit('E1', ['X1', 'X2'])], { direction: 'EXPORT' }), clearance('I', [unit('I1', ['X1', 'X3'], { formedAt: day(2) })])];
  const piece = { cases, internal: [internal('H1', [cover('X1', 'OUTBOUND_RELEASE')])] };
  deepEqual(['E1', 'I1'].map((key) => stop(piece, 'OUTBOUND_RELEASE', key)?.some), [1, 1]);
  const whole = { cases, internal: [internal('H1', [cover('I1', 'OUTBOUND_RELEASE'), cover('I1', 'FINAL_DELIVERY')])] };
  const step = (key: string) => [stop(whole, 'OUTBOUND_RELEASE', key)?.held, stop(whole, 'OUTBOUND_RELEASE', key)?.some];
  deepEqual([step('I1'), step('E1')], [[true, undefined], [true, 1]]);
  // 另一批走不到的那一步不摆过去，说清别处还扣着几项。
  const here = batch(whole, 'E1').holds[0];
  deepEqual([here.items.map((item) => [item.step, item.pieces]), here.elsewhere], [[['OUTBOUND_RELEASE', ['X1']]], 1]);
  equal(bookOf(whole).holds.get('own:H1')?.open.length, 2);
  // 扣了一回只催一回：催在扣的那一批上；写包裹号的，催在包裹现在那一批上。
  const urged = (records: object) => ['E1', 'I1'].map((key) => batch(records, key).tasks.includes('hold'));
  deepEqual([urged(whole), urged(piece)], [[false, true], [false, true]]);
  // 只在另一批才走得到的，这一批不算扣着。
  const later = { cases, internal: [internal('H1', [cover('I1', 'FINAL_DELIVERY')])] };
  deepEqual([batch(later, 'E1').holds.length, batch(later, 'E1').tasks.includes('hold')], [0, false]);
});

test('三项各说各的：付够了但钱说不准，不算付清', () => {
  const axes = (coverage: string, delta: string, validity: string) => checkState({ coverage, delta, validity });
  deepEqual([axes('COVERED', 'NO_DELTA', 'VALID'), axes('COVERED', 'EXCESS', 'VALID'), axes('PARTIAL', 'SHORT', 'VALID'), axes('COVERED', 'NO_DELTA', 'CONFLICTING'), axes('COVERED', 'PENDING', 'VALID'), checkState(undefined)], ['paid', 'paid', 'short', 'doubt', 'doubt', 'unpaid']);
});

test('海关下了决定没人照它扣货的摆出来；扣过、被改掉、后来全部放行的不摆', () => {
  const seize = result('K1', 'DISPOSITION_DECISION', 'U', 4);
  const unheld = (records: object) => batch(records).unheld.map((row) => row.source);
  deepEqual(unheld({ results: [seize] }), ['K1']);
  deepEqual(batch({ results: [seize], gates: [] }).tasks, []);
  const hold = { restriction: 'H1', decision: 'K1', scope: 'U', constrains: ['FINAL_DELIVERY'], effectiveAt: day(4) };
  deepEqual(unheld({ results: [seize], regulatory: [hold] }), []);
  // 放货凭的是后来那一条决定，它不再催人扣；放了以后海关又下的，照样摆出来。
  const freed = { ...hold, releasedAt: day(6), releasedBy: 'K2' };
  deepEqual(unheld({ results: [seize, result('K2', 'PROCESS_DECISION', 'U', 6)], regulatory: [freed] }), []);
  deepEqual(unheld({ results: [seize, result('K2', 'PROCESS_DECISION', 'U', 6), result('K9', 'PROCESS_DECISION', 'U', 8)], regulatory: [freed] }), ['K9']);
  // 说的是早先的事、放货以后才录进来的，放货的人没看过。
  deepEqual(unheld({ results: [seize, result('K2', 'PROCESS_DECISION', 'U', 6), result('K9', 'PROCESS_DECISION', 'U', 5, { recordedAt: day(8) })], regulatory: [freed] }), ['K9']);
  deepEqual(unheld({ results: [seize, result('K2', 'DISPOSITION_DECISION', 'U', 5, { correctsSource: 'K1', correctionInForce: true })] }), ['K2']);
  deepEqual(unheld({ results: [seize, result('R1', 'RELEASE_RESULT', 'U', 5, { release: { kind: 'FULL' } })] }), []);
  deepEqual(unheld({ results: [seize, result('R1', 'RELEASE_RESULT', 'U', 5, { release: { kind: 'PARTIAL' } })] }), ['K1']);
  // 全部放行后来被海关收窄了，就不能拿它当了结。
  deepEqual(unheld({ results: [seize, result('R1', 'RELEASE_RESULT', 'U', 5, { release: { kind: 'FULL' } }), result('R2', 'RELEASE_RESULT', 'U', 6, { release: { kind: 'PARTIAL' }, correctsSource: 'R1', correctionInForce: true })] }), ['K1']);
  // 单子关之前的，关的时候已经了结了。
  deepEqual(unheld({ results: [seize], cases: [clearance('A', [unit('U', ['X1'])], { closure: { closedAt: day(5) } })] }), []);
});

test('海关两份说法对不上：两份都摆出来、都不能用；照作数的那份更正另一份以后就能用了', () => {
  const said = (source: string, text: string, at: number, over = {}) => result(source, 'DISPOSITION_DECISION', 'U', at, { submissionVersion: 'S1', rawSemantics: text, ...over });
  const pair = [said('K1', '查验', 4), said('K2', '扣押', 5, { layerConflict: true })];
  deepEqual([batch({ results: pair }).unheld.map((row) => row.source), [...batch({ results: pair }).torn]], [['K2', 'K1'], ['K2', 'K1']]);
  const standings = (rows: object[]) => {
    const standing = standingOf(rows as ExternalResultBody[]);
    return (rows as ExternalResultBody[]).map(standing);
  };
  deepEqual(standings(pair), ['torn', 'torn']);
  // 后到的作数：按它的原文更正先到的那份，更正出来的能用。
  deepEqual(standings([...pair, said('K3', '扣押', 6, { correctsSource: 'K1', correctionInForce: true })]), ['gone', 'torn', '']);
  // 先到的作数：更正后到的那份，先到的那份也恢复能用。
  deepEqual(standings([...pair, said('K3', '查验', 6, { correctsSource: 'K2', correctionInForce: true })]), ['', 'gone', '']);
  // 放行看种类，措辞一样也可能两样。
  const release = (source: string, over = {}) => result(source, 'RELEASE_RESULT', 'U', 5, { submissionVersion: 'S1', rawSemantics: '放行', ...over });
  deepEqual(standings([release('L1'), release('L2', { layerConflict: true })]), ['torn', 'torn']);
});
