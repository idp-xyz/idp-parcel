// 建清关单要填的几样从哪里带（纯函数，node:test 直接跑）。
//
// 清关单建好之后，参与方角色与关务义务都改不了，所以这里只做两件事：把别处已有的值摆出来让人选，把同一客户上一张的写法照带
// 过来让人核对。角色资格不从企业类型或代理关系推：没有先例的留空，几个备案都说得通的不替人挑。

import type { CaseRequirementRuleRecord, CredentialRecord, CustomsCaseBody, PendingCaseCandidateBody, PendingCaseParcelBody, PendingCaseParcelsResponseBody } from './api';
import { caseNumberOf } from './case-plan';
import type { BrokerAgreementChoice } from './declaration-handling';

export interface EstablishSources {
  /** 最近建的清关单，新的在前。 */
  recentCases: readonly CustomsCaseBody[];
  /** recentCases 就是全部。为假是还没读回、读不到、或更早的没有读：这时找不到先例不等于没有先例。 */
  allCasesRead: boolean;
  requirementRules: readonly CaseRequirementRuleRecord[];
  legalEntities: readonly { legalEntityId: string; partyName?: string; deactivatedAt?: string }[];
  brokers: readonly BrokerAgreementChoice[];
  credentials: readonly CredentialRecord[];
}

export interface KnownWord {
  value: string;
  label: string;
}
function distinct(options: readonly KnownWord[]): KnownWord[] {
  const seen = new Map<string, KnownWord>();
  for (const option of options) if (option.value !== '' && !seen.has(option.value)) seen.set(option.value, option);
  return [...seen.values()];
}

// ── 待建单的一票 ──

/** 一票运单在一个方向上还没建单的那几件，合起来建一张：关务义务按运单号写，分开建的话第二件会撞上四项相同的那一张。 */
export interface Pending {
  key: string;
  shipmentRequest: string;
  documentNumber: string;
  customer: string;
  direction: 'EXPORT' | 'IMPORT';
  country: string;
  senderCountry: string;
  deliveryCountry: string;
  submittedAt: string;
  parcels: string[];
  /** 这一侧用得上的规则；几条时由人按国家选。 */
  candidates: PendingCaseCandidateBody[];
  /** 清单没列全，这一票可能还有别的包裹。 */
  partial: boolean;
  /** 已经走完的：怎么走完的、什么时候。 */
  ended?: { outcome: string; at: string };
}
/**
 * 清单被截断时可能只列了一部分包裹的那几票。读口按建单先后、同一委托相邻地列：列不下的从末尾截，末一票可能缺件；只扫了最近
 * 受理的一批时，起头那一票可能有几件落在没扫到的那一边。
 */
function partialOnes(body: PendingCaseParcelsResponseBody): ReadonlySet<string> {
  const { parcels, truncated, olderUnscanned } = body;
  if (!parcels.length) return new Set();
  return new Set([...(truncated ? [parcels[parcels.length - 1].shipmentRequest] : []), ...(olderUnscanned ? [parcels[0].shipmentRequest] : [])]);
}
export function pendingOf(rows: readonly PendingCaseParcelBody[], partial: ReadonlySet<string> = new Set()): Pending[] {
  const found = new Map<string, Pending>();
  for (const row of rows) {
    const key = `${row.shipmentRequest}|${row.direction}`;
    const held = found.get(key);
    if (held) {
      held.parcels.push(row.parcel);
      held.candidates.push(...row.candidates.filter((next) => !held.candidates.some((each) => each.jurisdiction === next.jurisdiction && each.procedure === next.procedure)));
      continue;
    }
    const { shipmentRequest, documentNumber = '', customer, direction, country, senderCountry, deliveryCountry, submittedAt, parcel, candidates, finalOutcome, finalAt } = row;
    found.set(key, { key, shipmentRequest, documentNumber, customer, direction, country, senderCountry, deliveryCountry, submittedAt, parcels: [parcel], candidates: [...candidates], partial: partial.has(shipmentRequest), ...(finalOutcome ? { ended: { outcome: finalOutcome, at: finalAt ?? '' } } : {}) });
  }
  return [...found.values()];
}
export const pendingCases = (body: PendingCaseParcelsResponseBody): Pending[] => pendingOf(body.parcels, partialOnes(body));
/** 建之前要人看一眼的；几张一起建时这几张不混在里面——建出两张或漏了件，建好就改不了。 */
export function pendingWatch({ partial, candidates, country }: Pending, countryName: (code: string) => string = (code) => code): string[] {
  return [
    ...(partial ? ['清单没列全，这一票可能还有别的包裹'] : []),
    ...(candidates.length > 1 ? [`${countryName(country)}这一侧有 ${candidates.length} 种报法，要选一种`] : []),
    ...(candidates.length === 1 && !candidates[0].coverageRegistered ? [`${candidates[0].jurisdiction} 没登管哪些国家，核对它管不管${countryName(country)}`] : []),
  ];
}

// ── 参与方 ──

export interface RoleDraft {
  role: string;
  party: string;
  authority: string;
}
export const blankRole: RoleDraft = { role: '', party: '', authority: '' };
interface Line {
  jurisdiction: string;
  procedure: string;
}
/** 随产品给的几个角色词；用过的别的词排在它们前面。 */
const commonRoles = ['申报人', '出口商', '进口商', '纳税人'];
export const roleOptions = ({ recentCases }: EstablishSources): string[] => [...new Set([...recentCases.flatMap(({ roles }) => roles.map(({ role }) => role)), ...commonRoles])];

const retiredOf = ({ legalEntities }: EstablishSources): ReadonlySet<string> => new Set(legalEntities.filter(({ deactivatedAt }) => deactivatedAt !== undefined).map(({ legalEntityId }) => legalEntityId));
/** 能当参与方的：本租户的公司主体、协议写了报关怎么收费的供应商、以前用过的。停用了的公司主体不列。 */
export function partyOptions(sources: EstablishSources): KnownWord[] {
  const retired = retiredOf(sources);
  return distinct([
    ...sources.legalEntities.filter(({ legalEntityId }) => !retired.has(legalEntityId)).map(({ legalEntityId, partyName }) => ({ value: legalEntityId, label: `${partyName ?? legalEntityId}（公司主体）` })),
    ...sources.brokers.filter(({ ready }) => ready).map(({ supplierId, supplier }) => ({ value: supplierId, label: `${supplier}（供应商）` })),
    ...sources.recentCases.flatMap((record) => record.roles.map(({ party }) => ({ value: party, label: `最近用于 ${caseNumberOf(record)}` }))).filter(({ value }) => !retired.has(value)),
  ]);
}
const valid = ({ validFrom, validTo }: CredentialRecord, now: Date) => Date.parse(validFrom) <= now.getTime() && now.getTime() < Date.parse(validTo);
/**
 * 一行角色的授权依据可以填什么。`own` 是这一家当这个角色时在这个辖区用过的，与监管凭证册里它名下此刻有效的，只有一个时能直接
 * 带出；`others` 是它当别的角色时用过的，只列出来给人选——同一家公司当出口商与当申报人，填的常是两个号。凭证册里登着、
 * 此刻却不在有效期的，用过也不列。备案是对着一个海关辖区办的，辖区还没填时都不列。
 */
function authorities(sources: EstablishSources, { role, party }: RoleDraft, { jurisdiction, procedure }: Line, now: Date): { own: KnownWord[]; others: KnownWord[] } {
  if (!party.trim() || !jurisdiction) return { own: [], others: [] };
  const lapsed = (authority: string) => {
    const registered = sources.credentials.filter(({ credential }) => credential === authority);
    return registered.length > 0 && !registered.some((credential) => valid(credential, now));
  };
  const used = sources.recentCases
    .filter((record) => record.jurisdiction === jurisdiction)
    .flatMap((record) => record.roles.filter((entry) => entry.party === party.trim() && !lapsed(entry.authority)).map((entry) => ({ entry, record })));
  const held = sources.credentials.filter((credential) => credential.holder === party.trim() && (!procedure || credential.procedure === procedure) && valid(credential, now)).map(({ credential, issuer }) => ({ value: credential, label: `监管凭证 · ${issuer}` }));
  return {
    own: distinct([...used.filter(({ entry }) => role.trim() && entry.role === role.trim()).map(({ entry, record }) => ({ value: entry.authority, label: `最近用于 ${caseNumberOf(record)}` })), ...held]),
    others: distinct(used.filter(({ entry }) => entry.role !== role.trim()).map(({ entry, record }) => ({ value: entry.authority, label: `当「${entry.role}」时用于 ${caseNumberOf(record)}` }))),
  };
}
export function authorityOptions(sources: EstablishSources, role: RoleDraft, line: Line, now: Date): KnownWord[] {
  const { own, others } = authorities(sources, role, line, now);
  return distinct([...own, ...others]);
}
/**
 * 角色、参与方、辖区或程序变了之后，这一行的授权依据该是什么：只有一个可用的就带出来，几个时留给人选；格里是别处登着、对这一行
 * 却不成立的那一个要清掉——留着就会把这家公司配上别家的、或别的角色的备案交出去。人自己填的、哪里都认不出的，不动。
 */
export function authorityFor(sources: EstablishSources, role: RoleDraft, line: Line, now: Date): string {
  const current = role.authority.trim();
  const { own } = authorities(sources, role, line, now);
  if (own.some(({ value }) => value === current)) return current;
  const registered = sources.recentCases.some(({ roles }) => roles.some(({ authority }) => authority === current)) || sources.credentials.some(({ credential }) => credential === current);
  if (current && !registered) return role.authority;
  return own.length === 1 ? own[0].value : '';
}

// ── 一张要建的 ──

export interface EstablishDraft {
  jurisdiction: string;
  direction: 'EXPORT' | 'IMPORT' | '';
  procedure: string;
  obligation: string;
  parcels: string[];
  roles: RoleDraft[];
}
export const blankEstablish: EstablishDraft = { jurisdiction: '', direction: '', procedure: '', obligation: '', parcels: [], roles: [blankRole] };
/**
 * 关务义务指名这一次申报：义务名后面带运单号。义务名沿用最近一张写成「义务名/单号」的那一张；确知一张都没有时用监管程序，没读全
 * 时给空——猜一个写进去，后面各票会跟着沿用。同一票再报一次时前一个已经占用，往后编号；占着它的那一张已含这次的包裹，就照原样
 * 交，由服务端答已经在册，不另编一号建出第二张。没有运单号的委托带不出来，留给人填。
 */
function obligationOf({ documentNumber, parcels }: Pending, procedure: string, alike: readonly CustomsCaseBody[], allCasesRead: boolean): string {
  if (!documentNumber) return '';
  const styled = alike.find(({ obligation }) => obligation.lastIndexOf('/') > 0)?.obligation;
  if (styled === undefined && !allCasesRead) return '';
  const first = `${styled ? styled.slice(0, styled.lastIndexOf('/')) : procedure}/${documentNumber}`;
  const taken = new Set(alike.filter((record) => !record.parcels.some(({ parcel }) => parcels.includes(parcel))).map(({ obligation }) => obligation));
  let candidate = first;
  for (let round = 2; taken.has(candidate); round += 1) candidate = `${first}-${round}`;
  return candidate;
}
/**
 * 待建的一票照哪种报法建，各格怎么写。角色照同一客户在同一辖区、方向、程序上最近一张带，几家客户合在一起的单不当先例；停用了
 * 的公司主体、过期的授权依据不照带。没有先例就是一行空的。
 */
export function establishDraftOf(row: Pending, candidate: Pick<PendingCaseCandidateBody, 'jurisdiction' | 'procedure'> | undefined, sources: EstablishSources, now: Date = new Date()): EstablishDraft {
  const base: EstablishDraft = { ...blankEstablish, direction: row.direction, parcels: row.parcels };
  if (!candidate) return base;
  const { jurisdiction, procedure } = candidate;
  const alike = sources.recentCases.filter((record) => record.jurisdiction === jurisdiction && record.direction === row.direction && record.procedure === procedure);
  const precedent = alike.find(({ roles, parcels }) => roles.length > 0 && parcels.every(({ customer }) => customer === row.customer));
  const retired = retiredOf(sources);
  return {
    ...base,
    jurisdiction,
    procedure,
    obligation: obligationOf(row, procedure, alike, sources.allCasesRead),
    roles: precedent
      ? precedent.roles.map(({ role, party, authority }) => (retired.has(party) ? { role, party: '', authority: '' } : { role, party, authority: authorityFor(sources, { role, party, authority }, { jurisdiction, procedure }, now) }))
      : [blankRole],
  };
}
export const roleMissing = ({ role, party, authority }: RoleDraft) => !role.trim() || !party.trim() || !authority.trim();
/** 几张一起建时，这一张能不能照带出来的建；不能的说为什么。 */
export function establishGaps(row: Pending, draft: EstablishDraft, allCasesRead: boolean, countryName?: (code: string) => string): string[] {
  // 先例没读到、没读全时找不到，不等于没建过。
  const unheard = allCasesRead ? '这个客户在这条线上还没有建过单，参与方没有可照的' : '最近建的清关单里没有这个客户在这条线上的，参与方没有可照的';
  return [...pendingWatch(row, countryName), ...(draft.obligation || row.candidates.length > 1 ? [] : ['关务义务带不出来']), ...(row.candidates.length === 1 && draft.roles.some(roleMissing) ? [unheard] : [])];
}
