import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildGuidedPayload,
  carriesContent,
  guidedValuesAfterChange,
  suggestedName,
  suggestionsOf,
  type GuidedFieldSpec,
  type GuidedFormValues,
} from '../../components/guided-form/guided-forms';
import type { CredentialRecord, CustomsCaseBody } from './api';
import { caseEstablishmentPrefill, noCaseEstablishmentSources, type CaseEstablishmentSources } from './case-establishment-form';
import { caseEstablishmentForm } from './decision-forms';

const caseOf = (over: Partial<CustomsCaseBody>): CustomsCaseBody => ({
  case: 'SYN-CASE-01',
  documentNumber: 'SYN-CC-01',
  jurisdiction: 'SYN-JUR-CN',
  direction: 'EXPORT',
  procedure: 'SYN-PROC-CN-EXPORT',
  obligation: 'SYN-OBL-EXPORT/SYN-WB-01',
  establishedAt: '2026-12-09T01:00:00Z',
  parcels: [{ parcel: 'SYN-PCL-01', customer: 'SYN-ACCT-SZ', sourceRef: 'SYN-SRC' }],
  roles: [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/LE-SZ-01' }],
  units: [],
  ...over,
});

const credentialOf = (over: Partial<CredentialRecord>): CredentialRecord => ({
  credential: 'SYN-CRED-SH-01',
  issuer: 'SYN-CUSTOMS',
  holder: 'SYN-LE-SH',
  procedure: 'SYN-PROC-CN-EXPORT',
  validFrom: '2020-01-01T00:00:00Z',
  validTo: '2999-01-01T00:00:00Z',
  registeredAt: '2020-01-01T00:00:00Z',
  ...over,
});

const sources: CaseEstablishmentSources = {
  recentCases: [caseOf({})],
  allCasesRead: true,
  requirementRules: [
    { jurisdiction: 'SYN-JUR-CN', direction: 'EXPORT', procedure: 'SYN-PROC-CN-EXPORT', required: true, basis: 'SYN' },
    { jurisdiction: 'SYN-JUR-CN', direction: 'IMPORT', procedure: 'SYN-PROC-CN-IMPORT', required: true, basis: 'SYN' },
    { jurisdiction: 'SYN-JUR-SG', direction: 'IMPORT', procedure: 'SYN-PROC-SG-IMPORT', required: false, basis: 'SYN' },
  ],
  legalEntities: [
    { legalEntityId: 'SYN-LE-SZ', partyName: '合成深圳公司' },
    { legalEntityId: 'SYN-LE-SH', partyName: '合成上海公司' },
    { legalEntityId: 'SYN-LE-OLD', partyName: '合成旧公司', deactivatedAt: '2026-01-01T00:00:00Z' },
  ],
  brokers: [
    { agreement: 'SYN-AG-1', supplier: '合成报关行', supplierId: 'SYN-BROKER', customs: '按票', ready: true },
    { agreement: 'SYN-AG-2', supplier: '合成快递', supplierId: 'SYN-CARRIER', customs: '协议没写报关怎么收费', ready: false },
  ],
  credentials: [credentialOf({})],
};

const pendingRow = {
  waybill: 'SYN-WB-02',
  waybillParcels: 'SYN-PCL-02',
  jurisdiction: 'SYN-JUR-CN',
  direction: 'EXPORT',
  procedure: 'SYN-PROC-CN-EXPORT',
  customer: 'SYN-ACCT-SZ',
};

const fieldOf = (fields: readonly GuidedFieldSpec[], path: string) => fields.find((field) => field.path === path)!;
const values = (options: readonly { value: string }[]) => options.map((option) => option.value);

/** 按页面上的走法改角色行里的一格。 */
function changeRole(from: CaseEstablishmentSources, row: GuidedFormValues, path: string, next: string, form: GuidedFormValues): GuidedFormValues {
  const rowFields = fieldOf(caseEstablishmentForm(from).fields, 'roles').rowFields!;
  return guidedValuesAfterChange(rowFields, row, path, next, form);
}

const cnExport = { jurisdiction: 'SYN-JUR-CN', direction: 'EXPORT', procedure: 'SYN-PROC-CN-EXPORT' };

test('待建的一行：义务沿用先例的义务名带本票运单号，角色照同一客户的先例带，表单能直接交', () => {
  const prefill = caseEstablishmentPrefill(pendingRow, sources);
  equal(prefill.obligation, 'SYN-OBL-EXPORT/SYN-WB-02');
  deepEqual(prefill.roles, [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/LE-SZ-01' }]);
  const built = buildGuidedPayload(caseEstablishmentForm(sources), prefill);
  deepEqual(built.ok && built.payload, {
    ...cnExport,
    obligation: 'SYN-OBL-EXPORT/SYN-WB-02',
    parcels: ['SYN-PCL-02'],
    roles: [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/LE-SZ-01' }],
  });
});

// Covers: 清关单的角色快照建好就改不了——别的客户的申报人不能悄悄带过来。
test('别的客户、别的程序的先例不带角色，留一行空的；空行不算带入了什么', () => {
  for (const row of [{ ...pendingRow, customer: 'SYN-ACCT-SH' }, { ...pendingRow, procedure: 'SYN-PROC-CN-OTHER' }]) {
    const { roles } = caseEstablishmentPrefill(row, sources);
    deepEqual(roles, [{ role: '', party: '', authority: '' }]);
    equal(carriesContent(roles), false);
  }
});

const withCases = (...recentCases: CustomsCaseBody[]): CaseEstablishmentSources => ({ ...sources, recentCases });

test('义务：确知没有带单号的先例才用监管程序；没读全、没有运单号都给空，不留上一票的', () => {
  const plain = withCases(caseOf({ obligation: 'SYN-OBL-EXPORT' }));
  equal(caseEstablishmentPrefill(pendingRow, plain).obligation, 'SYN-PROC-CN-EXPORT/SYN-WB-02');
  equal(caseEstablishmentPrefill(pendingRow, { ...plain, allCasesRead: false }).obligation, '');
  equal(caseEstablishmentPrefill(pendingRow, noCaseEstablishmentSources).obligation, '');
  equal(caseEstablishmentPrefill({ ...pendingRow, waybill: '—' }, sources).obligation, '');
});

test('义务已被同一票的别的包裹占用就往后编号；占着它的那张已含这件包裹，照原样交', () => {
  const taken = withCases(caseOf({ obligation: 'SYN-OBL-EXPORT/SYN-WB-02-2' }), caseOf({ obligation: 'SYN-OBL-EXPORT/SYN-WB-02' }));
  equal(caseEstablishmentPrefill(pendingRow, taken).obligation, 'SYN-OBL-EXPORT/SYN-WB-02-3');
  const built = withCases(
    caseOf({ obligation: 'SYN-OBL-EXPORT/SYN-WB-02', parcels: [{ parcel: 'SYN-PCL-02', customer: 'SYN-ACCT-SZ', sourceRef: 'SYN-SRC' }] }),
  );
  equal(caseEstablishmentPrefill(pendingRow, built).obligation, 'SYN-OBL-EXPORT/SYN-WB-02');
});

test('先例里停用了的参与方、过期了的授权依据不照带；几家客户合在一起的单不当先例', () => {
  const retired = withCases(caseOf({ roles: [{ role: '申报人', party: 'SYN-LE-OLD', authority: 'SYN-REG/OLD' }] }));
  deepEqual(caseEstablishmentPrefill(pendingRow, retired).roles, [{ role: '申报人', party: '', authority: '' }]);

  const lapsed: CaseEstablishmentSources = {
    ...sources,
    credentials: [
      credentialOf({ credential: 'SYN-REG/LE-SZ-01', holder: 'SYN-LE-SZ', validTo: '2021-01-01T00:00:00Z' }),
      credentialOf({ credential: 'SYN-REG/LE-SZ-02', holder: 'SYN-LE-SZ' }),
    ],
  };
  deepEqual(caseEstablishmentPrefill(pendingRow, lapsed).roles, [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/LE-SZ-02' }]);

  const shared = withCases(
    caseOf({ parcels: [
      { parcel: 'SYN-PCL-01', customer: 'SYN-ACCT-SZ', sourceRef: 'SYN-SRC' },
      { parcel: 'SYN-PCL-09', customer: 'SYN-ACCT-SH', sourceRef: 'SYN-SRC' },
    ] }),
  );
  equal(carriesContent(caseEstablishmentPrefill(pendingRow, shared).roles), false);
});

test('参与方的候选：在用的公司主体、写了报关收费的供应商；停用的主体用过也不列', () => {
  const rowFields = fieldOf(caseEstablishmentForm(sources).fields, 'roles').rowFields!;
  deepEqual(values(suggestionsOf(fieldOf(rowFields, 'party'), {})), ['SYN-LE-SZ', 'SYN-LE-SH', 'SYN-BROKER']);
  // 建好改不了，格里显的又是标识：填好之后格下写出是哪家公司。
  equal(suggestedName(suggestionsOf(fieldOf(rowFields, 'party'), {}), 'SYN-LE-SH'), '合成上海公司（公司主体）');
  equal(suggestedName(suggestionsOf(fieldOf(rowFields, 'party'), {}), 'SYN-LE'), undefined);
  equal(suggestedName(suggestionsOf(fieldOf(rowFields, 'role'), {}), '申报人'), undefined);
  const used = { ...sources, recentCases: [caseOf({ roles: [
    { role: '申报人', party: 'SYN-LE-OLD', authority: 'A' },
    { role: '收货人', party: 'SYN-IMPORTER', authority: 'B' },
  ] })] };
  const after = fieldOf(caseEstablishmentForm(used).fields, 'roles').rowFields!;
  deepEqual(values(suggestionsOf(fieldOf(after, 'party'), {})), ['SYN-LE-SZ', 'SYN-LE-SH', 'SYN-BROKER', 'SYN-IMPORTER']);
  deepEqual(values(suggestionsOf(fieldOf(after, 'role'), {})), ['申报人', '收货人', '出口商', '进口商', '纳税人']);
});

test('选定参与方带出它在这个辖区唯一的授权依据：用过的，或监管凭证册里有效的', () => {
  const row = { role: '申报人', party: '', authority: '' };
  equal(changeRole(sources, row, 'party', 'SYN-LE-SZ', cnExport).authority, 'SYN-REG/LE-SZ-01');
  equal(changeRole(sources, row, 'party', 'SYN-LE-SH', cnExport).authority, 'SYN-CRED-SH-01');
  equal(changeRole(sources, row, 'party', 'SYN-LE-SZ', { ...cnExport, jurisdiction: 'SYN-JUR-SG' }).authority, '');
  equal(changeRole(sources, row, 'party', 'SYN-LE-SZ', { ...cnExport, jurisdiction: '' }).authority, '');
  const expired = { ...sources, credentials: [credentialOf({ validTo: '2021-01-01T00:00:00Z' })] };
  equal(changeRole(expired, row, 'party', 'SYN-LE-SH', cnExport).authority, '');
});

const several = withCases(
  caseOf({ roles: [
    { role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/NEW' },
    { role: '出口商', party: 'SYN-LE-SZ', authority: 'SYN-USCC' },
  ] }),
  caseOf({ case: 'SYN-CASE-00', documentNumber: undefined, roles: [{ role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/OLD' }] }),
);

test('有几个可用的授权依据不替人挑，列出来选；当别的角色时用过的排在后面并写明是当什么用的', () => {
  const authority = fieldOf(fieldOf(caseEstablishmentForm(several).fields, 'roles').rowFields!, 'authority');
  const row = { role: '申报人', party: '', authority: '' };
  equal(changeRole(several, row, 'party', 'SYN-LE-SZ', cnExport).authority, '');
  deepEqual(suggestionsOf(authority, { role: '申报人', party: 'SYN-LE-SZ' }, cnExport), [
    { value: 'SYN-REG/NEW', label: '最近用于 SYN-CC-01' },
    { value: 'SYN-REG/OLD', label: '最近用于 SYN-CASE-00' },
    { value: 'SYN-USCC', label: '当「出口商」时用于 SYN-CC-01' },
  ]);
  equal(changeRole(several, { ...row, role: '出口商' }, 'party', 'SYN-LE-SZ', cnExport).authority, 'SYN-USCC');
});

test('只当过别的角色的不自动带；角色、辖区后改，授权依据跟着重算', () => {
  const exporterOnly = withCases(caseOf({ roles: [{ role: '出口商', party: 'SYN-LE-SZ', authority: 'SYN-USCC' }] }));
  equal(changeRole(exporterOnly, { role: '申报人', party: '', authority: '' }, 'party', 'SYN-LE-SZ', cnExport).authority, '');
  equal(changeRole(exporterOnly, { role: '', party: 'SYN-LE-SZ', authority: '' }, 'role', '出口商', cnExport).authority, 'SYN-USCC');
  equal(changeRole(several, { role: '出口商', party: 'SYN-LE-SZ', authority: 'SYN-USCC' }, 'role', '申报人', cnExport).authority, '');

  const { fields } = caseEstablishmentForm(sources);
  const filled = { ...cnExport, roles: [
    { role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/LE-SZ-01' },
    { role: '收货人', party: 'SYN-IMPORTER', authority: '手填的协议号' },
  ] };
  const authorities = (values: GuidedFormValues) => (values.roles as GuidedFormValues[]).map((row) => row.authority);
  const moved = guidedValuesAfterChange(fields, filled, 'jurisdiction', 'SYN-JUR-SG');
  deepEqual(authorities(moved), ['', '手填的协议号']);
  deepEqual(authorities(guidedValuesAfterChange(fields, moved, 'jurisdiction', 'SYN-JUR-CN')), ['SYN-REG/LE-SZ-01', '手填的协议号']);
});

test('换了参与方，上一家的授权依据不留；人自己填的不动', () => {
  const filled = { role: '申报人', party: 'SYN-LE-SZ', authority: 'SYN-REG/LE-SZ-01' };
  equal(changeRole(sources, filled, 'party', 'SYN-BROKER', cnExport).authority, '');
  equal(changeRole(sources, filled, 'party', 'SYN-LE-SH', cnExport).authority, 'SYN-CRED-SH-01');
  equal(changeRole(sources, { ...filled, authority: '手填的协议号' }, 'party', 'SYN-LE-SH', cnExport).authority, '手填的协议号');
  equal(changeRole(sources, filled, 'party', 'SYN-LE-SZ', cnExport).authority, 'SYN-REG/LE-SZ-01');
});

test('辖区与监管程序的候选取登了要建清关单的规则，程序随辖区与方向收窄；什么都读不到时没有候选', () => {
  const { fields } = caseEstablishmentForm(sources);
  deepEqual(values(suggestionsOf(fieldOf(fields, 'jurisdiction'), {})), ['SYN-JUR-CN']);
  deepEqual(values(suggestionsOf(fieldOf(fields, 'procedure'), {})), ['SYN-PROC-CN-EXPORT', 'SYN-PROC-CN-IMPORT']);
  deepEqual(values(suggestionsOf(fieldOf(fields, 'procedure'), { jurisdiction: 'SYN-JUR-CN', direction: 'IMPORT' })), ['SYN-PROC-CN-IMPORT']);
  const bare = caseEstablishmentForm(noCaseEstablishmentSources);
  deepEqual(suggestionsOf(fieldOf(bare.fields, 'procedure'), {}), []);
  deepEqual(suggestionsOf(fieldOf(fieldOf(bare.fields, 'roles').rowFields!, 'party'), {}), []);
});
