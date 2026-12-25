import { afterEach, test } from 'node:test';
import { deepEqual, equal, match, ok } from 'node:assert/strict';
import { manualMeasurementDecision, manualReceptionDecision, pendingIdentityRecheckDecision } from '../operator-grants';
import type { ShipmentJob } from '../shipment-request/shipment-draft';
import type { DeliveryHandoverNoteRecord } from './delivery-scope-api';
import { asAsked, recheckable, unitActs, unitAdvice, unitConditions, unitStep, whyUnknown, type HandlingUnit, type HandlingUnitHead } from './handling-units';
import { nodeOpsHash } from './node-ops-address';
import { confirmNoteJob, designateJob, heldElsewhere, linesToLand, marksOf, noneOfThem, receivedText, receptionIssues, receptionJob, recheckJob, supplementJob, tagOf, voidJob, weighIssues, weighJob, weighTargetOf, type HeldElsewhere, type ReceptionDraft, type WeighDraft } from './node-ops-draft';
import { adviceConditions, insideOf, namesOfAccounts, noteConditions, notePill, openClaims, partyTerm } from './node-ops-queues';
import type { ConsolidationMemberRecord, ReceptionRecord } from './records-api';
import { unitHistoryOf } from './unit-history';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
/** 依次答这几份；记下问了什么、送了什么。 */
function answering(...bodies: object[]) {
  const asked: { url: string; body?: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push({ url: String(input), ...(init?.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}) });
    return new Response(JSON.stringify(bodies[Math.min(asked.length, bodies.length) - 1]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return asked;
}
const run = (job: ShipmentJob) => job.run('2026-12-24T03:00:00Z');
const nameOf = (parcel: string) => `运单 ${parcel}`;

const head = (over: Partial<HandlingUnitHead> = {}): HandlingUnitHead => ({
  sourceId: 'SYN-RCV-1',
  unit: 'SYN-HU-1',
  node: 'SYN-NODE-1',
  candidates: [],
  identityConflict: false,
  receivedAt: '2026-12-24T01:00:00Z',
  recordedAt: '2026-12-24T01:00:05Z',
  judgmentVersion: 'SYN-V-1',
  sourcePreserved: true,
  externalMark: 'SYN-MARK-1',
  identityCheck: 'CHECKED',
  kind: 'PENDING_IDENTIFICATION',
  deliveredBy: 'SYN-DRIVER',
  serviceMarkers: [],
  ...over,
});
const unit = (nextStep: string, over: Partial<HandlingUnitHead> = {}, rest: Partial<HandlingUnit> = {}): HandlingUnit => ({
  unit: 'SYN-HU-1',
  nextStep,
  waitingSince: '2026-12-24T01:00:00Z',
  receivedAt: '2026-12-24T01:00:00Z',
  control: { node: 'SYN-NODE-1', kind: 'NODE_INTAKE', establishedAt: '2026-12-24T01:00:00Z' },
  measured: 0,
  heads: [head(over)],
  ...rest,
});
const everyone = () => true;

test('地址：缺省的看法不写进去；点名一队就是到它所在的那种看法', () => {
  equal(nodeOpsHash(), '#/node-operations-review');
  equal(nodeOpsHash({ task: 'identify' }), '#/node-operations-review?task=identify');
  equal(nodeOpsHash({ task: 'confirm' }), '#/node-operations-review?show=notes&task=confirm');
  equal(nodeOpsHash({ show: 'bags', open: 'SYN-BAG-1' }), '#/node-operations-review?show=bags&open=SYN-BAG-1');
  equal(nodeOpsHash({ show: 'advices' }), '#/node-operations-review?show=advices');
});

test('收到的货：号码照字面对，也按它认成的包裹点名，两样一次问完', () => {
  const look = { task: 'identify', node: 'SYN-NODE-1', here: false, sort: 'waitingSince' } as const;
  deepEqual(unitConditions({ term: 'SYN-YD-1', parcels: ['SYN-P-1'], unread: false }, look), { q: 'SYN-YD-1', sort: 'waitingSince', filters: { nextStep: ['IDENTIFY'], node: ['SYN-NODE-1'], inHand: [], parcel: ['SYN-P-1'] } });
  // 屏上抄下来的包裹号没有前缀，补回去点名。
  deepEqual(unitConditions({ term: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', parcels: null }, { task: '', node: '' }).filters?.parcel, ['ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'DPCL-ABCDEFGHIJKLMNOPQRSTUVWXYZ']);
  deepEqual(unitConditions({ term: 'SYN-X', parcels: null, unread: false }, { task: '', node: '', here: true }), { q: 'SYN-X', filters: { nextStep: [], node: [], inHand: ['true'], parcel: [] } });
  equal(unitConditions({ term: '', parcels: null }, { task: '', node: '' }).q, undefined);
});

test('为什么没认出来：每一种来由各有各的一句话，接着该办什么也跟着不同', () => {
  const said = (over: Partial<HandlingUnitHead>, step = 'IDENTIFY') => whyUnknown(unit(step, over));
  equal(said({ identityCheck: 'UNCHECKED' }), '收货时没查成，要再核对一次');
  equal(said({}), '系统里没有用这个号的包裹');
  equal(said({ externalMark: undefined, sourcePreserved: false, identityCheck: undefined }), '收货时没有留下货上的号');
  equal(said({ candidates: ['P'], deliveryScopeCheck: 'UNVERIFIED', deliveryScopeUnverifiedReason: 'NO_BASIS' }), '号码是客户自己编的，还没有单据说明是替谁送的');
  equal(said({ candidates: ['P'], deliveryScopeCheck: 'UNVERIFIED', deliveryScopeUnverifiedReason: 'NUMBER_NOT_PRE_ADVISED' }), '号码是客户自己编的，收货时出示的单据对不上');
  equal(said({ candidates: ['P'], deliveryScopeCheck: 'UNCONFIGURED' }), '号码是客户自己编的，收货那时公司还没定预报多早多晚算数');
  equal(said({ candidates: ['P'], deliveryScopeCheck: 'VERIFIED' }), '号码对得上，可不是送货单上那家客户的');
  equal(said({ candidates: ['P', 'Q'], identityConflict: true, identityConflictCause: 'MULTIPLE_CANDIDATES' }, 'DESIGNATE'), '有 2 件包裹都用这个号');
  equal(said({ candidates: ['P'], identityConflict: true, identityConflictCause: 'ONE_MARK_ON_TWO_UNITS' }, 'DESIGNATE'), '用这个号的包裹，已经认在另一件货上了');
  equal(said({ association: 'P' }, 'WEIGH'), '');
  // 送货单没确认的指得到那一张；没有单据的说跟踪号也认得出，不叫人去补一条手工租户走不了的归入。
  const waiting = unitAdvice(unit('IDENTIFY', { candidates: ['P'], deliveryScopeCheck: 'UNVERIFIED', deliveryScopeUnverifiedReason: 'BINDINGS_NOT_ALL_CONFIRMED', assignedHandoverNote: 'SYN-NOTE-1' }));
  equal(waiting[0].to?.hash, '#/node-operations-review?show=notes&open=SYN-NOTE-1');
  match(unitAdvice(unit('IDENTIFY', { candidates: ['P'], deliveryScopeCheck: 'UNVERIFIED', deliveryScopeUnverifiedReason: 'NO_BASIS' }))[0].text, /没有出示送货预报或交接单。.*跟踪号/);
});

test('能办的事按授予与这件货的情形给，最该先办的在头一个', () => {
  const acts = (each: HandlingUnit, may = everyone as (decision: string) => boolean) => unitActs(each, may).map(({ act }) => act);
  deepEqual(acts(unit('IDENTIFY')), ['supplement', 'recheck', 'weigh']);
  deepEqual(acts(unit('IDENTIFY', { identityCheck: 'UNCHECKED' })), ['recheck', 'supplement', 'weigh']);
  deepEqual(acts(unit('IDENTIFY', { sourcePreserved: false })), ['weigh']);
  deepEqual(acts(unit('DESIGNATE', { identityConflict: true, identityConflictCause: 'AMBIGUITY_ONLY', candidates: ['P'] })), ['designate', 'recheck', 'weigh']);
  deepEqual(acts(unit('DESIGNATE', { identityConflict: true, identityConflictCause: 'MULTIPLE_CANDIDATES', candidates: ['P', 'Q'] })), ['designate', 'weigh']);
  deepEqual(acts(unit('WEIGH', { association: 'P' })), ['weigh']);
  deepEqual(acts(unit('WEIGH', { association: 'P' }), (decision) => decision !== manualMeasurementDecision), []);
  deepEqual(acts(unit('IDENTIFY'), (decision) => decision === pendingIdentityRecheckDecision), ['recheck']);
  deepEqual(acts(unit('NONE', { association: 'P' }, { control: { node: 'N', kind: 'NODE_INTAKE', establishedAt: '', releasedAt: '2026-12-24T02:00:00Z' } })), ['weigh']);
  // 交出去了的照当时的称量单补登，不是轮到它的一步。
  const gone = unit('NONE', { association: 'P' }, { control: { node: 'SYN-NODE-1', kind: 'NODE_INTAKE', establishedAt: '', releasedAt: '2026-12-24T02:00:00Z' } });
  equal(unitActs(gone, everyone)[0].label, '补登称重');
  deepEqual([weighTargetOf(gone).late, weighTargetOf(unit('WEIGH')).late, unitStep(gone, everyone)], [true, false, null]);
  // 说过都不是的，照原来的号再查一次还是那几件，不再给。
  deepEqual(acts(unit('IDENTIFY', { disposition: { disposedVersion: 'V', unit: 'U', result: 'NONE_OF_CANDIDATES', basis: '', operator: '', disposedAt: '' } })), ['supplement', 'weigh']);
  // 队里那一枚只办这一步的事：认不出的不拿称重顶上，没授予的说等谁办。
  equal(unitStep(unit('IDENTIFY'), (decision) => decision === manualMeasurementDecision)?.act, undefined);
  equal(unitStep(unit('IDENTIFY'), (decision) => decision === manualReceptionDecision)?.act, 'supplement');
  equal(unitStep(unit('NONE'), everyone), null);
  equal(recheckable(unit('IDENTIFY', { association: 'P' })), undefined);
});

const draft: ReceptionDraft = { node: 'SYN-NODE-1', claim: 'RECEIVED', deliveredBy: 'SYN-DRIVER', slip: 'SYN-SLIP-1', refusal: '', at: '', scope: null };
const line = { id: '1', mark: ' SYN-MARK-1 ', tag: '' };

test('收货：一件一笔，收货单号既是点验凭据也是原件；没填时间按按下去那一刻', async () => {
  const asked = answering({ outcome: 'INTAKE_FORMED', association: 'P' }, { outcome: 'PENDING_IDENTIFICATION', candidates: ['P', 'Q'] }, { outcome: 'INTAKE_NOT_FORMED' });
  const landed: string[] = [];
  const first = await run(receptionJob(line, draft, nameOf, (id, landing) => landed.push(`${id} ${landing}`)));
  deepEqual([first.done, first.text], [true, '收下了，是 运单 P 的。']);
  deepEqual(asked[0], {
    url: '/node-operations/manual-receptions',
    body: { sourceId: 'MANUAL-RCV-1', node: 'SYN-NODE-1', handlingUnit: 'HU-1', mark: 'SYN-MARK-1', deliveredBy: 'SYN-DRIVER', claim: 'RECEIVED', evidenceRef: 'SYN-SLIP-1', originalDocument: 'SYN-SLIP-1', occurredAt: '2026-12-24T03:00:00Z' },
  });
  equal((await run(receptionJob(line, { ...draft, scope: { kind: 'DELIVERY_PRE_ADVICE', id: 'SYN-PA-1' } }, nameOf, (id, landing) => landed.push(`${id} ${landing}`)))).text, '收下了，还说不准是哪一件。');
  deepEqual(asked[1].body?.deliveryScopeBasis, { kind: 'DELIVERY_PRE_ADVICE', id: 'SYN-PA-1' });
  await run(receptionJob({ ...line, mark: '', tag: 'SYN-TAG-1' }, { ...draft, claim: 'REFUSED', refusal: '破了', at: '2026-12-24T02:00:00Z' }, nameOf));
  deepEqual(asked[2].body, { sourceId: 'MANUAL-RCV-1', node: 'SYN-NODE-1', handlingUnit: 'SYN-TAG-1', deliveredBy: 'SYN-DRIVER', claim: 'REFUSED', refusalReason: '破了', originalDocument: 'SYN-SLIP-1', occurredAt: '2026-12-24T02:00:00Z' });
  deepEqual(landed, ['1 known', '1 unknown']);
  answering({ outcome: 'RECEPTION_UNDECIDED' });
  await run(receptionJob(line, { ...draft, claim: 'SCAN_ONLY' }, nameOf, (id, landing) => landed.push(`${id} ${landing}`)));
  equal(landed[landed.length - 1], '1 scanned');
  equal(receivedText(['known', 'known', 'unknown']), '3 件：2 件认出来了，1 件还没认出来是谁的。');
  equal(tagOf({ id: '9', mark: '', tag: ' SYN-TAG ' }), 'SYN-TAG');
});

test('收货表单：贴进来的一串号拆成一件一件；空行不算，同一个号填两次点出来', () => {
  deepEqual(marksOf(' A1\nB2，C3\tA1 '), ['A1', 'B2', 'C3']);
  const issues = receptionIssues([{ id: '1', mark: 'A1', tag: '' }, { id: '2', mark: '', tag: '' }, { id: '3', mark: 'A1', tag: '' }], { ...draft, node: '', deliveredBy: ' ' });
  deepEqual([...issues.lines], [['3', '和上面一件是同一个号']]);
  deepEqual([issues.node, issues.deliveredBy, issues.slip, issues.refusal], ['选是哪个网点收的', '填谁送来的', undefined, undefined]);
  equal(receptionIssues([{ id: '1', mark: '', tag: '' }], draft).lines.size, 1);
  equal(receptionIssues([line], { ...draft, claim: 'REFUSED' }).refusal, '填为什么拒收');
  // 拒收的货什么号都没有，也登得了那一件。
  const blank = [{ id: '1', mark: '', tag: '' }, { id: '2', mark: '', tag: '' }];
  equal(receptionIssues(blank, { ...draft, claim: 'REFUSED', refusal: '破了' }).lines.size, 0);
  deepEqual([linesToLand(blank, 'REFUSED').map(({ id }) => id), linesToLand(blank, 'RECEIVED')], [['1'], []]);
  // 登上了的那一行不再挑它的毛病，它的号照样占着。
  const twice = [{ id: '1', mark: 'A1', tag: '' }, { id: '2', mark: 'A1', tag: '' }];
  deepEqual([...receptionIssues(twice, draft, ({ id }) => id === '1').lines.keys()], ['2']);
  equal(receptionIssues(twice, draft, ({ id }) => id === '2').lines.size, 0);
  // 收下的要有号，只填内部标签不行；拒收的可以。
  const tagged = [{ id: '1', mark: '', tag: 'SYN-TAG-1' }];
  deepEqual([receptionIssues(tagged, draft).lines.size, receptionIssues(tagged, { ...draft, claim: 'REFUSED', refusal: '破了' }).lines.size], [1, 0]);
});

test('补录与再核对指名没认出来的那一版；别人先补了别的号照实说', async () => {
  const pending = unit('IDENTIFY');
  const asked = answering({ outcome: 'STILL_PENDING_IDENTIFICATION', candidates: [] }, { outcome: 'SUPPLEMENT_CONFLICT', markSupplement: { mark: 'SYN-OTHER' } }, { outcome: 'INTAKE_FORMED', association: 'P' });
  const still = await run(supplementJob(pending, ' SYN-MARK-2 ', '面单', nameOf));
  deepEqual([still.done, still.text], [true, '号码记下了。系统里还是没有用这个号的包裹。']);
  deepEqual(asked[0], { url: '/node-operations/mark-supplements', body: { judgmentVersion: 'SYN-V-1', mark: 'SYN-MARK-2', basis: '面单' } });
  const lost = await run(supplementJob(pending, 'SYN-MARK-2', '面单', nameOf));
  deepEqual([lost.done, lost.over], [false, true]);
  ok(lost.text.includes('SYN-OTHER'));
  equal((await run(recheckJob(pending, nameOf))).text, '认出来了，是 运单 P 的。');
  deepEqual(asked[2], { url: '/node-operations/identity-rechecks', body: { judgmentVersion: 'SYN-V-1' } });
});

test('指定是哪件：认在别的货上的要一并说那边不是它；那边自己也没定清楚的先去定那边', async () => {
  const clash = unit('DESIGNATE', { identityConflict: true, identityConflictCause: 'ONE_MARK_ON_TWO_UNITS', candidates: ['P'] });
  const elsewhere = [{ unit: 'SYN-HU-9', currentVersions: [{ judgmentVersion: 'SYN-V-9', association: 'P', candidates: [], identityConflict: false }] }];
  const asked = answering({ outcome: 'ASSOCIATED_ELSEWHERE', associatedUnits: elsewhere }, { outcome: 'IDENTITY_CONFLICT_DISPOSED' }, { outcome: 'IDENTITY_CONFLICT_DISPOSED' });
  let held: HeldElsewhere | null = null;
  const first = await run(designateJob(clash, 'P', '看过货', null, nameOf, (found) => (held = found)));
  equal(first.done, false);
  deepEqual(held, { parcel: 'P', units: [{ unit: 'SYN-HU-9', version: 'SYN-V-9' }], entangled: [] });
  equal((await run(designateJob(clash, 'P', '看过货', held, nameOf, () => undefined))).done, true);
  deepEqual(asked[1].body, { unit: 'SYN-HU-1', disposedVersion: 'SYN-V-1', result: 'DESIGNATED', parcel: 'P', coDisposedUnits: [{ unit: 'SYN-HU-9', version: 'SYN-V-9' }], basis: '看过货' });
  await run(designateJob(clash, noneOfThem, '看过货', held, nameOf, () => undefined));
  deepEqual(asked[2].body, { unit: 'SYN-HU-1', disposedVersion: 'SYN-V-1', result: 'NONE_OF_CANDIDATES', basis: '看过货' });
  deepEqual(heldElsewhere('P', [{ unit: 'SYN-HU-8', currentVersions: [{ judgmentVersion: 'V', unit: 'SYN-HU-8', kind: 'PENDING_IDENTIFICATION', association: 'P', candidates: ['P', 'Q'], identityConflict: true }] }]).entangled, ['SYN-HU-8']);
});

test('称重与作废：称量单号既是凭据也是原件；数字、谁称的、在哪称的都要填', async () => {
  const weigh: WeighDraft = { id: '7', weight: '2.10', weightUnit: 'KG', length: '30', width: '20', height: '10', dimensionUnit: 'CM', location: '收货区', performedBy: 'SYN-STAFF', slip: 'SYN-W-1', at: '' };
  deepEqual(weighIssues(weigh), {});
  deepEqual(weighIssues({ ...weigh, weight: '0', height: '', location: ' ', performedBy: '', slip: '' }), { weight: '重量要是大于零的数', size: '长、宽、高都要填', location: '填在哪里称的', performedBy: '填谁称的', slip: '填称量单的编号' });
  const asked = answering({ outcome: 'MEASUREMENT_RECORDED' }, { outcome: 'TARGET_AT_ANOTHER_NODE' });
  equal((await run(weighJob({ kind: 'HANDLING_UNIT', id: 'SYN-HU-1', node: 'SYN-NODE-1', basis: 'SYN-RCV-1' }, weigh))).text, '称重记下了：2.10 KG。');
  deepEqual(asked[0].body, {
    sourceId: 'MANUAL-MEAS-7', node: 'SYN-NODE-1', objectKind: 'HANDLING_UNIT', objectId: 'SYN-HU-1', location: '收货区', basis: 'SYN-RCV-1', performedBy: 'SYN-STAFF', evidenceRef: 'SYN-W-1',
    weightValue: '2.10', weightUnit: 'KG', length: '30', width: '20', height: '10', dimensionUnit: 'CM', originalDocument: 'SYN-W-1', occurredAt: '2026-12-24T03:00:00Z',
  });
  const refused = await run(voidJob('SYN-W-1', { id: '8', reason: '没归零', performedBy: 'SYN-STAFF', slip: 'SYN-V-1' }));
  deepEqual([refused.done, refused.over], [false, true]);
  deepEqual(asked[1].body, { sourceId: 'MANUAL-VOID-8', targetSourceId: 'SYN-W-1', reason: '没归零', performedBy: 'SYN-STAFF', evidenceRef: 'SYN-V-1', originalDocument: 'SYN-V-1', occurredAt: '2026-12-24T03:00:00Z' });
});

const note = (claims: DeliveryHandoverNoteRecord['claims'], over: Partial<DeliveryHandoverNoteRecord> = {}): DeliveryHandoverNoteRecord => ({ noteId: 'SYN-NOTE-1', node: 'SYN-NODE-1', deliveringParty: 'SYN-PARTY', openedAt: '2026-12-24T01:00:00Z', closed: false, memberCount: 2, claims, scopeEstablished: false, ...over });

test('送货单：还有几家等确认；有一家说不是他的就不用再逐家确认', async () => {
  const two = note([{ customerAccount: 'A' }, { customerAccount: 'B', conclusion: 'CONFIRMED' }]);
  deepEqual([notePill(two).label, openClaims(two).map(({ customerAccount }) => customerAccount)], ['还有 1 家等确认', ['A']]);
  const denied = note([{ customerAccount: 'A' }, { customerAccount: 'B', conclusion: 'DENIED' }]);
  deepEqual([notePill(denied).label, openClaims(denied)], ['客户说不是他的', []]);
  equal(notePill(note([{ customerAccount: 'A', conclusion: 'CONFIRMED' }], { scopeEstablished: true })).label, '都确认了');
  deepEqual(noteConditions('SYN', { awaiting: true, node: 'SYN-NODE-1', sort: 'openedAt' }), { q: 'SYN', sort: 'openedAt', selectors: { node: 'SYN-NODE-1' }, filters: { awaiting: ['true'] } });
  deepEqual(adviceConditions('', ''), { selectors: {} });
  // 送货的单位按名称搜：只对上一家就换成它的编号。
  const parties = new Map([['SYN-T-1', '顺达车队'], ['SYN-T-2', '顺风车队']]);
  deepEqual(['顺达', '车队', 'HO-1', ''].map((term) => partyTerm(term, parties)), ['SYN-T-1', '车队', 'HO-1', '']);
  // 同一家的两个账户要分得开。
  deepEqual([...namesOfAccounts(['A', 'B', 'C'], (account) => (account === 'C' ? '丙' : '甲')).values()], ['甲（A）', '甲（B）', '丙']);
  const missing: string[] = [];
  const context = { customer: (account: string) => `客户 ${account}`, party: () => '某车队', onUnauthorized: (account: string) => void missing.push(account) };
  const asked = answering({ outcome: 'NOT_IN_AUTHORIZED_DELIVERY_RELATIONSHIP' }, { outcome: 'BINDING_CONFIRMED', scopeEstablishedAt: '2026-12-24T03:00:00Z' });
  deepEqual([(await run(confirmNoteJob('SYN-NOTE-1', 'A', 'SYN-PARTY', '问过客户', context))).text, missing], ['某车队 没有替这家客户送货的授权，没有确认。', ['A']]);
  equal((await run(confirmNoteJob('SYN-NOTE-1', 'A', 'SYN-PARTY', '问过客户', context))).done, true);
  deepEqual(asked[0], { url: '/node-operations/delivery-handover-confirmations', body: { noteId: 'SYN-NOTE-1', customerAccount: 'A', deliveringParticipant: 'SYN-PARTY', basis: '问过客户' } });
});

const move = (sourceId: string, action: string, member: string, at: string, unitId = 'SYN-BAG-1'): ConsolidationMemberRecord => ({ sourceId, action, unitId, member, performedBy: '', occurredAt: at, recordedAt: at });

test('袋子里此刻有哪几件：取出来的不算，装回去的又算，别的袋子的不掺进来', () => {
  const moves = [move('1', 'ADD_MEMBER', 'A', '2026-12-24T01:00:00Z'), move('2', 'ADD_MEMBER', 'B', '2026-12-24T01:01:00Z'), move('3', 'REMOVE_MEMBER', 'A', '2026-12-24T01:02:00Z'), move('4', 'ADD_MEMBER', 'C', '2026-12-24T01:03:00Z', 'SYN-BAG-10')];
  deepEqual(insideOf('SYN-BAG-1', moves).map(({ member }) => member), ['B']);
  deepEqual(insideOf('SYN-BAG-1', [...moves, move('5', 'ADD_MEMBER', 'A', '2026-12-24T01:04:00Z')]).map(({ member }) => member), ['B', 'A']);
});

test('一件货的经过：收货、补录、指定、称重、作废、装袋、交出去各说各的，最近的在前', () => {
  const row = (over: object) => ({ sourceId: 'S1', kind: 'PENDING_IDENTIFICATION', unit: 'U', node: 'N', deliveredBy: '王师傅', receivedAt: '2026-12-24T01:00:00Z', controlKind: 'NODE_INTAKE', controlEstablishedAt: '', serviceMarkers: [], recordedAt: '2026-12-24T01:00:05Z', ...over });
  const measured = { sourceId: 'W1', objectKind: 'HANDLING_UNIT', objectId: 'U', weightValue: '2', weightUnit: 'KG', length: '3', width: '2', height: '1', dimensionUnit: 'CM', occurredAt: '2026-12-24T04:00:00Z', recordedAt: '2026-12-24T04:00:00Z', location: 'N', basis: 'S1', performedBy: '小李', voided: true, voiding: { reason: '没归零', performedBy: '小李', recordedAt: '2026-12-24T05:00:00Z' } };
  const events = unitHistoryOf(
    {
      receptions: [
        row({ recordedAt: '2026-12-24T03:00:00Z', kind: 'INTAKE_FORMED', association: 'P', markSupplement: { mark: 'M2', recordedBy: 'OPERATOR/x#a', basis: '面单' }, disposition: { disposedVersion: 'V2', unit: 'U', result: 'DESIGNATED', parcel: 'P', basis: '看过货', operator: 'OPERATOR/x#b', disposedAt: '' } }),
        row({ enteredBy: 'OPERATOR/x#a' }),
        // 补录那一版的来源是它自己的，仍是同一次收货。
        row({ sourceId: 'MARK-SUPPLEMENT/V1', recordedAt: '2026-12-24T02:00:00Z', markSupplement: { mark: 'M2', recordedBy: 'OPERATOR/x#a', basis: '面单' } }),
      ],
      measurements: [measured],
      moves: [move('M1', 'ADD_MEMBER', 'U', '2026-12-24T06:00:00Z')],
      transitions: [
        { handoverObject: 'P', handoverScope: 'X', handoverVersion: '1', direction: 'OUT', outcome: 'ADVANCED', node: 'N', occurredAt: '2026-12-24T07:00:00Z', recordedAt: '2026-12-24T07:00:00Z' },
        { handoverObject: 'P', handoverScope: 'X', handoverVersion: '2', direction: 'OUT', outcome: 'NOT_ADVANCED', reason: 'NO_ACTIVE_CONTROL', occurredAt: '2026-12-24T08:00:00Z', recordedAt: '2026-12-24T08:00:00Z' },
      ],
    },
    { place: (code) => `网点 ${code}`, parcel: (parcel) => `运单 ${parcel}` },
  );
  deepEqual(
    events.map(({ text, by }) => (by ? `${text}（${by}）` : text)),
    ['从 网点 N 交出去了', '装进 SYN-BAG-1', '作废了 2 KG 这一次称重', '称重 2 KG，3×2×1 CM', '指定了是 运单 P 的（OPERATOR/x#b）', '补录了号码 M2，还是没认出来（OPERATOR/x#a）', '在 网点 N 收下，王师傅 送来的（OPERATOR/x#a）'],
  );
});

test('人指定了另一件货：这一件说清不是它，不再叫人照原来的号再核对', () => {
  const disposition = { disposedVersion: 'V9', unit: 'SYN-HU-2', result: 'DESIGNATED', parcel: 'P', basis: '看过货', operator: 'OPERATOR/x#b', disposedAt: '' };
  const aside = unit('IDENTIFY', { disposition });
  equal(whyUnknown(aside), '有人看过，说不是号码对上的那几件');
  deepEqual(unitActs(aside, () => true).map(({ act }) => act), ['supplement', 'weigh']);
  // 公司没定预报时间的，定了以后要做的是再核对。
  deepEqual(unitActs(unit('IDENTIFY', { candidates: ['P'], deliveryScopeCheck: 'UNCONFIGURED' }), () => true).map(({ act }) => act), ['recheck', 'supplement', 'weigh']);
});

test('经过里，跟着别的货一起定下来的说清定给了谁', () => {
  const taken: ReceptionRecord = { sourceId: 'IDENTITY-DISPOSITION/V9', kind: 'PENDING_IDENTIFICATION', unit: 'U', node: 'N', deliveredBy: '王师傅', receivedAt: '2026-12-24T01:00:00Z', controlKind: 'NODE_INTAKE', controlEstablishedAt: '2026-12-24T01:00:00Z', serviceMarkers: [], recordedAt: '2026-12-24T02:00:00Z', disposition: { disposedVersion: 'V9', unit: 'U2', result: 'DESIGNATED', parcel: 'P', basis: '看过货', operator: 'x#b', disposedAt: '' } };
  const { disposition: _taken, ...first } = { ...taken, sourceId: 'SYN-RCV-1', association: 'P', kind: 'INTAKE_FORMED', recordedAt: '2026-12-24T01:00:05Z' };
  deepEqual(
    unitHistoryOf({ receptions: [taken, first], measurements: [], moves: [], transitions: [] }, { place: (code) => `网点 ${code}`, parcel: (parcel) => `运单 ${parcel}` }).map(({ text, note }) => [text, note]),
    [
      ['运单 P 定给了另一件货 U2，这一件不是它', '看过货'],
      ['在 网点 N 收下，王师傅 送来的', '认出来了，是 运单 P 的'],
    ],
  );
});

test('再核对还是没认出来：说这一回问到了什么，不说册上那一版旧的', async () => {
  const still = unit('IDENTIFY', { candidates: ['P'], deliveryScopeCheck: 'UNCONFIGURED' });
  const again = (body: object) => {
    answering({ outcome: 'STILL_UNIDENTIFIED', candidates: ['P'], deliveryScopeCheck: 'UNCONFIGURED', ...body });
    return run(recheckJob(still, nameOf));
  };
  equal((await again({ askedNow: { candidates: ['P'], deliveryScopeCheck: 'UNVERIFIED', deliveryScopeUnverifiedReason: 'BASIS_NOT_APPLICABLE', deliveryScopeInapplicability: 'OUTSIDE_WINDOW' } })).text, '号码对得上，还认不了：来得太早或太晚，出示的那份预报不算数了。');
  equal((await again({ askedNow: { candidates: [] } })).text, '系统里还是没有用这个号的包裹。');
  equal((await again({})).text, '号码对得上，还认不了：收货那时候公司还没定预报多早多晚算数。');
  // 右栏照刚问到的说，别的那一版照旧。
  const now = asAsked(still, { candidates: ['P'], deliveryScopeCheck: 'UNVERIFIED', deliveryScopeUnverifiedReason: 'BASIS_NOT_APPLICABLE', deliveryScopeInapplicability: 'WITHDRAWN' });
  equal(whyUnknown(now), '号码是客户自己编的，收货时出示的单据对不上');
  equal(unitAdvice(now)[0].text.startsWith('出示的那份预报，客户已经撤回。'), true);
});
