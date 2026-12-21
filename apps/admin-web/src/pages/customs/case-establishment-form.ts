// 「建立清关单」这张表单的候选与带入（纯函数，node:test 直接跑）。
//
// 清关单建好之后，参与方角色与关务义务都改不了，所以这里只做两件事：把别处已有的值摆出来让人选，把同一客户上一张的写法照带
// 过来让人核对。角色资格不从企业类型或代理关系推：没有先例的留空，几个备案都说得通的不替人挑。

import type { GuidedFieldSpec, GuidedFormDefinition, GuidedFormValues, GuidedSelectOption } from '../../components/guided-form/guided-forms';
import type { CaseRequirementRuleRecord, CredentialRecord, CustomsCaseBody } from './api';
import type { BrokerAgreementChoice } from './declaration-handling';

export interface CaseEstablishmentSources {
  /** 最近建的清关单，新的在前。 */
  recentCases: readonly CustomsCaseBody[];
  /** recentCases 就是全部。为假是还没读回、读不到、或更早的没有读：这时找不到先例不等于没有先例。 */
  allCasesRead: boolean;
  requirementRules: readonly CaseRequirementRuleRecord[];
  legalEntities: readonly { legalEntityId: string; partyName?: string; deactivatedAt?: string }[];
  brokers: readonly BrokerAgreementChoice[];
  credentials: readonly CredentialRecord[];
}

export const noCaseEstablishmentSources: CaseEstablishmentSources = {
  recentCases: [],
  allCasesRead: false,
  requirementRules: [],
  legalEntities: [],
  brokers: [],
  credentials: [],
};

/** 随产品给的几个角色词；用过的别的词排在它们前面。 */
const commonRoles = ['申报人', '出口商', '进口商', '纳税人'];

const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function distinct(options: readonly GuidedSelectOption[]): GuidedSelectOption[] {
  const seen = new Map<string, GuidedSelectOption>();
  for (const option of options) if (option.value !== '' && !seen.has(option.value)) seen.set(option.value, option);
  return [...seen.values()];
}

const caseName = (record: CustomsCaseBody): string => record.documentNumber ?? record.case;

export function roleOptions(sources: CaseEstablishmentSources): GuidedSelectOption[] {
  const used = sources.recentCases.flatMap((record) => record.roles.map((role) => role.role));
  return distinct([...used, ...commonRoles].map((role) => ({ value: role, label: role })));
}

function retiredEntities(sources: CaseEstablishmentSources): ReadonlySet<string> {
  return new Set(sources.legalEntities.filter((entity) => entity.deactivatedAt !== undefined).map((entity) => entity.legalEntityId));
}

/** 能当参与方的：本租户的公司主体、协议写了报关怎么收费的供应商、以前用过的。停用了的公司主体不列。 */
export function partyOptions(sources: CaseEstablishmentSources): GuidedSelectOption[] {
  const retired = retiredEntities(sources);
  return distinct([
    ...sources.legalEntities
      .filter((entity) => !retired.has(entity.legalEntityId))
      .map((entity) => ({ value: entity.legalEntityId, label: `${entity.partyName ?? entity.legalEntityId}（公司主体）` })),
    ...sources.brokers.filter((broker) => broker.ready).map((broker) => ({ value: broker.supplierId, label: `${broker.supplier}（供应商）` })),
    ...sources.recentCases
      .flatMap((record) => record.roles.map((role) => ({ value: role.party, label: `最近用于 ${caseName(record)}` })))
      .filter((option) => !retired.has(option.value)),
  ]);
}

const inForce = (credential: CredentialRecord, now: Date): boolean =>
  Date.parse(credential.validFrom) <= now.getTime() && now.getTime() < Date.parse(credential.validTo);

/**
 * 一行角色的授权依据可以填什么。`own` 是这一家当这个角色时在这个辖区用过的，与监管凭证册里它名下此刻有效的，只有一个时能直接
 * 带出；`otherRoles` 是它当别的角色时用过的，只列出来给人选——同一家公司当出口商与当申报人，填的常是两个号。凭证册里登着、
 * 此刻却不在有效期的，用过也不列。备案是对着一个海关辖区办的，辖区还没填时都不列。
 */
function authorityChoices(sources: CaseEstablishmentSources, row: GuidedFormValues, form: GuidedFormValues, now: Date) {
  const party = textOf(row.party);
  const jurisdiction = textOf(form.jurisdiction);
  if (party === '' || jurisdiction === '') return { own: [], otherRoles: [] };
  const role = textOf(row.role);
  const procedure = textOf(form.procedure);
  const lapsed = (authority: string) => {
    const registered = sources.credentials.filter((credential) => credential.credential === authority);
    return registered.length > 0 && !registered.some((credential) => inForce(credential, now));
  };
  const used = sources.recentCases
    .filter((record) => record.jurisdiction === jurisdiction)
    .flatMap((record) => record.roles.filter((entry) => entry.party === party && !lapsed(entry.authority)).map((entry) => ({ entry, record })));
  const held = sources.credentials
    .filter((credential) => credential.holder === party && (procedure === '' || credential.procedure === procedure) && inForce(credential, now))
    .map((credential) => ({ value: credential.credential, label: `监管凭证 · ${credential.issuer}` }));
  return {
    own: distinct([
      ...used
        .filter(({ entry }) => role !== '' && entry.role === role)
        .map(({ entry, record }) => ({ value: entry.authority, label: `最近用于 ${caseName(record)}` })),
      ...held,
    ]),
    otherRoles: distinct(
      used
        .filter(({ entry }) => entry.role !== role)
        .map(({ entry, record }) => ({ value: entry.authority, label: `当「${entry.role}」时用于 ${caseName(record)}` })),
    ),
  };
}

export function authorityOptions(sources: CaseEstablishmentSources, row: GuidedFormValues, form: GuidedFormValues, now: Date): GuidedSelectOption[] {
  const { own, otherRoles } = authorityChoices(sources, row, form, now);
  return distinct([...own, ...otherRoles]);
}

/**
 * 角色、参与方、辖区或程序变了之后，这一行的授权依据该是什么：只有一个可用的就带出来，几个时留给人选；格里是别处登着、对这一行
 * 却不成立的那一个要清掉——留着就会把这家公司配上别家的、或别的角色的备案交出去。人自己填的、哪里都认不出的，不动。
 */
function authorityFor(sources: CaseEstablishmentSources, row: GuidedFormValues, form: GuidedFormValues, now: Date): string {
  const current = textOf(row.authority);
  const { own } = authorityChoices(sources, row, form, now);
  if (own.some((option) => option.value === current)) return current;
  const known =
    sources.recentCases.some((record) => record.roles.some((role) => role.authority === current)) ||
    sources.credentials.some((credential) => credential.credential === current);
  if (current !== '' && !known) return textOf(row.authority);
  return own.length === 1 ? own[0].value : '';
}

/** 把候选与带入接到「建立清关单」的表单上；读不到的那一样没有候选，照旧能手填。 */
export function caseEstablishmentFormWith(
  base: GuidedFormDefinition,
  sources: CaseEstablishmentSources,
  now: () => Date = () => new Date(),
): GuidedFormDefinition {
  const required = sources.requirementRules.filter((rule) => rule.required);
  const rowFills = (_value: string, row: GuidedFormValues, form: GuidedFormValues) => ({ authority: authorityFor(sources, row, form, now()) });
  const everyRowFills = (_value: string, form: GuidedFormValues) =>
    Array.isArray(form.roles)
      ? { roles: (form.roles as GuidedFormValues[]).map((row) => ({ ...row, authority: authorityFor(sources, row, form, now()) })) }
      : undefined;
  const roleFields: Record<string, Partial<GuidedFieldSpec>> = {
    role: { suggestions: roleOptions(sources), fills: rowFills },
    party: { suggestions: partyOptions(sources), fills: rowFills },
    authority: { suggestions: (row, form) => authorityOptions(sources, row, form, now()) },
  };
  const fields: Record<string, (field: GuidedFieldSpec) => GuidedFieldSpec> = {
    jurisdiction: (field) => ({
      ...field,
      suggestions: distinct(required.map((rule) => ({ value: rule.jurisdiction, label: rule.jurisdiction }))),
      fills: everyRowFills,
    }),
    procedure: (field) => ({
      ...field,
      suggestions: (values) =>
        distinct(
          required
            .filter((rule) => ['', rule.jurisdiction].includes(textOf(values.jurisdiction)) && ['', rule.direction].includes(textOf(values.direction)))
            .map((rule) => ({ value: rule.procedure, label: rule.procedure })),
        ),
      fills: everyRowFills,
    }),
    roles: (field) => ({ ...field, rowFields: field.rowFields?.map((sub) => ({ ...sub, ...roleFields[sub.path] })) }),
  };
  return { ...base, fields: base.fields.map((field) => fields[field.path]?.(field) ?? field) };
}

/**
 * 待建清关单的一行给这张表单带什么。
 *
 * 每一格都给值，带不出的给空：上一票的关务义务或申报人留在表单里，会被原样交成这一票的，而这两样建好就改不了。角色照同一客户
 * 在同一辖区、方向、程序上最近一张带，几家客户合在一起的单不当先例；申报人已经停用的、授权依据已经过期的不照带。没有先例就是
 * 一行空的。
 */
export function caseEstablishmentPrefill(
  row: Record<string, string>,
  sources: CaseEstablishmentSources,
  now: Date = new Date(),
): GuidedFormValues {
  const alike = sources.recentCases.filter(
    (record) => record.jurisdiction === row.jurisdiction && record.direction === row.direction && record.procedure === row.procedure,
  );
  const precedent = alike.find((record) => record.roles.length > 0 && record.parcels.every((parcel) => parcel.customer === row.customer));
  const retired = retiredEntities(sources);
  const scope = { jurisdiction: row.jurisdiction, direction: row.direction, procedure: row.procedure };
  return {
    ...scope,
    obligation: obligationOf(row, alike, sources.allCasesRead),
    parcels: row.waybillParcels,
    roles: precedent
      ? precedent.roles.map(({ role, party, authority }) =>
          retired.has(party)
            ? { role, party: '', authority: '' }
            : { role, party, authority: authorityFor(sources, { role, party, authority }, scope, now) },
        )
      : [{ role: '', party: '', authority: '' }],
  };
}

/**
 * 关务义务指名这一次申报：义务名后面带运单号。义务名沿用最近一张写成「义务名/单号」的那一张；确知一张都没有时用监管程序，没读全
 * 时给空——猜一个写进去，后面各票会跟着沿用。同一票再报一次时前一个已经占用，往后编号；占着它的那一张已含这次的包裹，就照原样
 * 交，由服务端答已经在册，不另编一号建出第二张。没有运单号的委托带不出来，留给人填。
 */
function obligationOf(row: Record<string, string>, alike: readonly CustomsCaseBody[], allCasesRead: boolean): string {
  if (row.waybill === '' || row.waybill === '—') return '';
  const styled = alike.find((record) => record.obligation.lastIndexOf('/') > 0)?.obligation;
  if (styled === undefined && !allCasesRead) return '';
  const name = styled ? styled.slice(0, styled.lastIndexOf('/')) : row.procedure;
  const parcels = new Set(row.waybillParcels.split('\n'));
  const taken = new Set(
    alike.filter((record) => !record.parcels.some((parcel) => parcels.has(parcel.parcel))).map((record) => record.obligation),
  );
  const first = `${name}/${row.waybill}`;
  let candidate = first;
  for (let round = 2; taken.has(candidate); round += 1) candidate = `${first}-${round}`;
  return candidate;
}
