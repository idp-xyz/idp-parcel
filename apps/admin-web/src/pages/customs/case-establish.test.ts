import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import type { CredentialRecord, CustomsCaseBody, PendingCaseParcelBody, PendingCaseParcelsResponseBody } from './api';
import { authorityFor, authorityOptions, establishDraftOf, establishGaps, partyOptions, pendingCases, pendingOf, pendingWatch, roleOptions, type EstablishSources } from './case-establish';
import { caseOf as sample } from './case-samples';

const cn = { jurisdiction: 'SYN-JUR-CN', procedure: 'SYN-PROC-CN-EXPORT' };
const now = new Date('2026-12-25T00:00:00Z');
const caseOf = (over: Partial<CustomsCaseBody> = {}): CustomsCaseBody =>
  sample({
    case: 'SYN-CASE-01',
    documentNumber: 'SYN-CC-01',
    ...cn,
    direction: 'EXPORT',
    obligation: 'SYN-OBL-EXPORT/SYN-WB-01',
    parcels: [{ parcel: 'SYN-PCL-01', customer: 'SYN-ACCT-SZ', sourceRef: 'SYN-SRC' }],
    roles: [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/LE-SZ-01' }],
    ...over,
  });
const credentialOf = (over: Partial<CredentialRecord> = {}): CredentialRecord => ({
  credential: 'SYN-CRED-SH-01',
  issuer: 'SYN-CUSTOMS',
  holder: 'SYN-LE-SH',
  procedure: cn.procedure,
  validFrom: '2020-01-01T00:00:00Z',
  validTo: '2999-01-01T00:00:00Z',
  registeredAt: '2020-01-01T00:00:00Z',
  ...over,
});
const sources: EstablishSources = {
  recentCases: [caseOf()],
  allCasesRead: true,
  requirementRules: [],
  legalEntities: [
    { legalEntityId: 'SYN-LE-SZ', partyName: '合成深圳公司' },
    { legalEntityId: 'SYN-LE-SH', partyName: '合成上海公司' },
    { legalEntityId: 'SYN-LE-OLD', partyName: '合成旧公司', deactivatedAt: '2026-01-01T00:00:00Z' },
  ],
  brokers: [
    { agreement: 'SYN-AG-1', supplier: '合成报关行', supplierId: 'SYN-BROKER', customs: '按票', ready: true },
    { agreement: 'SYN-AG-2', supplier: '合成快递', supplierId: 'SYN-CARRIER', customs: '协议没写报关怎么收费', ready: false },
  ],
  credentials: [credentialOf()],
};
const withCases = (...recentCases: CustomsCaseBody[]): EstablishSources => ({ ...sources, recentCases });

const parcelOf = (over: Partial<PendingCaseParcelBody> = {}): PendingCaseParcelBody => ({
  shipmentRequest: 'SYN-SR-02',
  documentNumber: 'SYN-WB-02',
  customer: 'SYN-ACCT-SZ',
  parcel: 'SYN-PCL-02',
  direction: 'EXPORT',
  country: 'CN',
  senderCountry: 'CN',
  deliveryCountry: 'SG',
  submittedAt: '2026-12-10T08:00:00Z',
  candidates: [{ ...cn, basis: 'SYN-BASIS', coverageRegistered: true }],
  ...over,
});
const bodyOf = (parcels: PendingCaseParcelBody[], over: Partial<PendingCaseParcelsResponseBody> = {}): PendingCaseParcelsResponseBody => ({ outcome: 'PENDING_CASE_PARCELS_LISTED', requiredRules: 3, truncated: false, olderUnscanned: false, parcels, endedCount: 0, endedParcels: [], ...over });
const [row] = pendingOf([parcelOf()]);
const draftOf = (over: Partial<PendingCaseParcelBody> = {}, from = sources) => {
  const [one] = pendingOf([parcelOf(over)]);
  return establishDraftOf(one, one.candidates[0], from, now);
};

// Covers: 四项相同即同一张清关单——义务按运单号写，同一票的几件要一起带，分开建第二件就撞上。
test('同一票同一侧的几件合成一张；另一侧、别的委托的各是各的', () => {
  const rows = pendingOf([parcelOf(), parcelOf({ parcel: 'SYN-PCL-03' }), parcelOf({ direction: 'IMPORT', country: 'SG' }), parcelOf({ shipmentRequest: 'SYN-SR-09', parcel: 'SYN-PCL-09' })]);
  deepEqual(rows.map(({ direction, parcels }) => [direction, parcels]), [
    ['EXPORT', ['SYN-PCL-02', 'SYN-PCL-03']],
    ['IMPORT', ['SYN-PCL-02']],
    ['EXPORT', ['SYN-PCL-09']],
  ]);
});

// Covers: 清单从末尾截、同一委托相邻——只带得出一部分包裹的那一票要说出来，不然余下的会另成一张。
test('清单没列全时，可能缺件的那一票说出来，不和别的一起建', () => {
  const parcels = [parcelOf({ shipmentRequest: 'A', parcel: 'PA' }), parcelOf({ shipmentRequest: 'Z', parcel: 'PZ' })];
  const partial = (over: Partial<PendingCaseParcelsResponseBody>) => pendingCases(bodyOf(parcels, over)).map((each) => each.partial);
  deepEqual(partial({}), [false, false]);
  deepEqual(partial({ truncated: true }), [false, true]);
  deepEqual(partial({ truncated: true, olderUnscanned: true }), [true, true]);
  ok(pendingWatch({ ...row, partial: true })[0].includes('可能还有别的包裹'));
});

test('有几种报法的要选，辖区没登管哪些国家的要核对', () => {
  const second = { jurisdiction: 'SYN-JUR-MY', procedure: 'P', basis: 'B', coverageRegistered: false };
  ok(pendingWatch({ ...row, candidates: [...row.candidates, second] }, () => '中国')[0].includes('中国这一侧有 2 种报法'));
  ok(pendingWatch({ ...row, candidates: [second] })[0].includes('没登管哪些国家'));
  deepEqual(pendingWatch(row), []);
});

test('待建的一票：义务沿用先例的义务名带本票运单号，角色照同一客户的先例带', () => {
  deepEqual(draftOf(), { ...cn, direction: 'EXPORT', obligation: 'SYN-OBL-EXPORT/SYN-WB-02', parcels: ['SYN-PCL-02'], roles: [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/LE-SZ-01' }] });
  deepEqual(establishGaps(row, draftOf(), true), []);
});

// Covers: 清关单的角色快照建好就改不了——别的客户的申报人不能悄悄带过来。
test('别的客户、几家客户合在一起的先例不带角色，留一行空的', () => {
  const empty = [{ role: '', party: '', authority: '' }];
  deepEqual(draftOf({ customer: 'SYN-ACCT-SH' }).roles, empty);
  const gapsWhen = (allCasesRead: boolean) => establishGaps(pendingOf([parcelOf({ customer: 'SYN-ACCT-SH' })])[0], draftOf({ customer: 'SYN-ACCT-SH' }), allCasesRead)[0];
  ok(gapsWhen(true).includes('还没有建过单'));
  // 没读全时找不到，不说成没建过。
  ok(!gapsWhen(false).includes('还没有建过单') && gapsWhen(false).endsWith('参与方没有可照的'));
  const shared = withCases(caseOf({ parcels: ['SYN-ACCT-SZ', 'SYN-ACCT-SH'].map((customer, at) => ({ parcel: `P${at}`, customer, sourceRef: 'S' })) }));
  deepEqual(draftOf({}, shared).roles, empty);
});

test('义务：确知没有带单号的先例才用监管程序；没读全、没有运单号都给空', () => {
  const plain = withCases(caseOf({ obligation: 'SYN-OBL-EXPORT' }));
  equal(draftOf({}, plain).obligation, 'SYN-PROC-CN-EXPORT/SYN-WB-02');
  equal(draftOf({}, { ...plain, allCasesRead: false }).obligation, '');
  equal(draftOf({}, { ...sources, recentCases: [], allCasesRead: false }).obligation, '');
  equal(draftOf({ documentNumber: undefined }).obligation, '');
});

test('义务已被同一票的别的包裹占用就往后编号；占着它的那张已含这件，照原样交', () => {
  const taken = withCases(caseOf({ obligation: 'SYN-OBL-EXPORT/SYN-WB-02-2' }), caseOf({ obligation: 'SYN-OBL-EXPORT/SYN-WB-02' }));
  equal(draftOf({}, taken).obligation, 'SYN-OBL-EXPORT/SYN-WB-02-3');
  const built = withCases(caseOf({ obligation: 'SYN-OBL-EXPORT/SYN-WB-02', parcels: [{ parcel: 'SYN-PCL-02', customer: 'SYN-ACCT-SZ', sourceRef: 'S' }] }));
  equal(draftOf({}, built).obligation, 'SYN-OBL-EXPORT/SYN-WB-02');
});

test('先例里停用了的参与方、过期了的授权依据不照带', () => {
  deepEqual(draftOf({}, withCases(caseOf({ roles: [{ role: '申报人', party: 'SYN-LE-OLD', authority: 'SYN-REG/OLD' }] }))).roles, [{ role: '申报人', party: '', authority: '' }]);
  const lapsed = { ...sources, credentials: [credentialOf({ credential: 'SYN-REG/LE-SZ-01', holder: 'SYN-LE-SZ', validTo: '2021-01-01T00:00:00Z' }), credentialOf({ credential: 'SYN-REG/LE-SZ-02', holder: 'SYN-LE-SZ' })] };
  equal(draftOf({}, lapsed).roles[0].authority, 'SYN-REG/LE-SZ-02');
});

test('参与方的候选：在用的公司主体、写了报关收费的供应商；停用的主体用过也不列', () => {
  const values = (from: EstablishSources) => partyOptions(from).map(({ value }) => value);
  deepEqual(values(sources), ['SYN-LE-SZ', 'SYN-LE-SH', 'SYN-BROKER']);
  const used = withCases(caseOf({ roles: [{ role: '申报人', party: 'SYN-LE-OLD', authority: 'A' }, { role: '收货人', party: 'SYN-IMPORTER', authority: 'B' }] }));
  deepEqual(values(used), ['SYN-LE-SZ', 'SYN-LE-SH', 'SYN-BROKER', 'SYN-IMPORTER']);
  deepEqual(roleOptions(used), ['申报人', '收货人', '出口商', '进口商', '纳税人']);
});

const authority = (from: EstablishSources, role: string, party: string, current = '', at = cn) => authorityFor(from, { role, party, authority: current }, at, now);
test('选定参与方带出它在这个辖区唯一的授权依据：用过的，或监管凭证册里有效的', () => {
  equal(authority(sources, '申报人', 'SYN-LE-SZ'), 'SYN-REG/LE-SZ-01');
  equal(authority(sources, '申报人', 'SYN-LE-SH'), 'SYN-CRED-SH-01');
  equal(authority(sources, '申报人', 'SYN-LE-SZ', '', { ...cn, jurisdiction: 'SYN-JUR-SG' }), '');
  equal(authority(sources, '申报人', 'SYN-LE-SZ', '', { ...cn, jurisdiction: '' }), '');
  equal(authority({ ...sources, credentials: [credentialOf({ validTo: '2021-01-01T00:00:00Z' })] }, '申报人', 'SYN-LE-SH'), '');
});

test('有几个可用的不替人挑，列出来选；当别的角色时用过的排在后面并写明', () => {
  const several = withCases(
    caseOf({ roles: [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/NEW' }, { role: '出口商', party: 'SYN-LE-SZ', authority: 'SYN-USCC' }] }),
    caseOf({ case: 'SYN-CASE-00', documentNumber: undefined, roles: [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/OLD' }] }),
  );
  equal(authority(several, '申报人', 'SYN-LE-SZ'), '');
  deepEqual(authorityOptions(several, { role: '申报人', party: 'SYN-LE-SZ', authority: '' }, cn, now), [
    { value: 'SYN-REG/NEW', label: '最近用于 SYN-CC-01' },
    { value: 'SYN-REG/OLD', label: '最近用于 SYN-CASE-00' },
    { value: 'SYN-USCC', label: '当「出口商」时用于 SYN-CC-01' },
  ]);
  equal(authority(several, '出口商', 'SYN-LE-SZ'), 'SYN-USCC');
  // 角色改了，上一个角色的备案不留。
  equal(authority(several, '申报人', 'SYN-LE-SZ', 'SYN-USCC'), '');
});

test('换了参与方，上一家的授权依据不留；人自己填的不动', () => {
  equal(authority(sources, '申报人', 'SYN-BROKER', 'SYN-REG/LE-SZ-01'), '');
  equal(authority(sources, '申报人', 'SYN-LE-SH', 'SYN-REG/LE-SZ-01'), 'SYN-CRED-SH-01');
  equal(authority(sources, '申报人', 'SYN-LE-SH', '手填的协议号'), '手填的协议号');
});

test('已走完没建过单的带着怎么走完的、什么时候', () => {
  const [ended] = pendingOf([parcelOf({ finalOutcome: 'EFFECTIVE_DELIVERY', finalAt: '2026-12-15T08:00:00Z' })]);
  deepEqual(ended.ended, { outcome: 'EFFECTIVE_DELIVERY', at: '2026-12-15T08:00:00Z' });
});
