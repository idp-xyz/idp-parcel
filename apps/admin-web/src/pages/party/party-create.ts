import type { BusinessPartyRecord, LocalizedPartyNameRecord, ProfileLogoRecord, RegistrationNumberTypeRecord } from './api';
import type { BusinessPartyProfileItem } from './business-party-profile';
import type { PartyRelationshipDraft } from './party-relationship-form';
import { currentDisplayTimeZone, wallTimeOf, wallTimeToRfc3339 } from '../moment';
import { identityNumberHintOf } from './legal-entity-form';
import { businessPartyLocalProblems } from './business-party-form';
import { onboardingGapPaths, onboardingSubmitGaps, type PartyOnboardingDraft } from './business-party-onboarding';

export interface FirstProfile {
  commonName: string;
  english: string;
  names: LocalizedPartyNameRecord[];
  services: string[];
  logo?: ProfileLogoRecord;
}

export function emptyFirstProfile(): FirstProfile {
  return { commonName: '', english: '', names: [], services: [] };
}

export function profileNames(profile: FirstProfile) {
  return [{ language: 'en', name: profile.english }, ...profile.names]
    .map((row) => ({ language: row.language.trim(), name: row.name.trim() }))
    .filter((row, i) => (i === 0 ? !!row.name : !!row.name || !!row.language));
}

export function firstProfileOf(profile: FirstProfile, draft: PartyOnboardingDraft, zone: string): BusinessPartyProfileItem | null {
  const names = profileNames(profile);
  const commonName = profile.commonName.trim();
  if (!commonName && !names.length && !profile.logo && !profile.services.length) return null;
  return {
    partyId: draft.partyId,
    revision: 1,
    basis: draft.basis,
    effectiveFrom: wallTimeToRfc3339(draft.effectiveFrom, zone) ?? undefined,
    ...(commonName && { commonName }),
    ...(names.length > 0 && { names }),
    ...(profile.logo && { logo: profile.logo }),
    ...(profile.services.length > 0 && { serviceCategories: profile.services }),
  };
}

export const partyPath = 'businessParties[0].';
export type Issues = Record<string, string[]>;
export function validTypes(types: readonly RegistrationNumberTypeRecord[], country: string, at: number) {
  return types.filter(
    (t) =>
      t.countryCode === country &&
      t.layer === 'IDENTITY' &&
      Date.parse(t.effectiveFrom) <= at &&
      (!t.deactivatedAt || Date.parse(t.deactivatedAt) > at),
  );
}
export function profileIssues(profile: FirstProfile) {
  const problems: Issues = {};
  const seen = new Set(profile.english.trim() ? ['en'] : []);
  for (const [i, row] of profile.names.entries()) {
    const tag = row.language.trim().toLowerCase();
    if (!tag && !row.name.trim()) continue;
    const key = 'names.' + i;
    if (!/^[a-z]{2,8}(-[a-z0-9]{1,8})*$/.test(tag) || !row.name.trim()) problems[key] = ['请填写语言代码和对应的单位名称'];
    else if (seen.has(tag)) problems[key] = ['每种语言只能填写一个名称'];
    seen.add(tag);
  }
  return problems;
}

export function identityIssues(
  d: PartyOnboardingDraft,
  types: readonly RegistrationNumberTypeRecord[] | null,
  enabled: readonly string[] | null,
) {
  const problems: Issues = {};
  const country = d.registrationCountry;
  const numbers = d.lifetimeNumbers;
  const ck = partyPath + 'registrationCountry';
  if (country) {
    if (enabled === null || types === null) problems[ck] = ['请等注册信息加载完毕，或重新加载'];
    else if (!enabled.includes(country)) problems[ck] = ['注册地未启用，请改选或暂不登记注册信息'];
    else if (!types.length) problems[ck] = ['该注册地没有可用的注册号类型，请先配置或暂不登记'];
    else if (!numbers.length) problems[ck] = ['请选择注册号类型并填写号码'];
  } else if (numbers.length) problems[ck] = ['请选择注册国家或地区'];
  const seen = new Set<string>();
  for (const [i, row] of numbers.entries()) {
    const key = 'number.' + i;
    if (!row.typeCode || !types?.some((t) => t.typeCode === row.typeCode)) problems[key] = ['请选择本注册地有效的注册号类型'];
    else if (seen.has(row.typeCode)) problems[key] = ['同一种注册号类型只能登记一次'];
    else if (!row.number.trim()) problems[key] = ['请填写注册号码'];
    else {
      const hint = identityNumberHintOf(types, country, row);
      if (hint?.tone === 'bad') problems[key] = [hint.text];
    }
    seen.add(row.typeCode);
  }
  const pairs = new Set<string>();
  for (const [i, row] of d.externalReferences.entries()) {
    if (!row.system && !row.purpose && !row.code) continue;
    const key = 'external.' + i;
    const pair = JSON.stringify([row.system, row.purpose]);
    if (!row.system.trim() || !row.purpose || !row.code.trim()) problems[key] = ['请填全系统、用途和外部编码，或移除此行'];
    else if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,39}$/.test(row.system))
      problems[key] = ['系统标识限 40 位，以字母或数字开头，可含点、短横线和下划线'];
    else if (pairs.has(pair)) problems[key] = ['同一系统的同一用途只能登记一个编码'];
    pairs.add(pair);
  }
  return problems;
}

export function instant(text: string, zone: string) {
  return Date.parse(wallTimeToRfc3339(text, zone) ?? '');
}
export function relationshipPhase(r: PartyRelationshipDraft, now: number, zone: string) {
  if (r.effectiveEndsAt && instant(r.effectiveEndsAt, zone) <= now) return '已结束';
  if (!r.approved) return '待确认';
  if (!r.approvalReference || !(instant(r.approvedAt, zone) <= now)) return '待补批准信息';
  return instant(r.effectiveStartsAt, zone) > now ? '待生效' : '合作中';
}

export function creationIssues(args: {
  draft: PartyOnboardingDraft;
  profile: FirstProfile;
  companies: readonly BusinessPartyRecord[];
  types: RegistrationNumberTypeRecord[] | null;
  countries: string[] | null;
  relations: PartyRelationshipDraft[];
  zone: string;
  now: number;
}) {
  const { draft: d, profile, companies, types, countries, relations, zone, now } = args;
  const problems: Issues = {
    ...(!d.registeredPartyId && {
      ...businessPartyLocalProblems(d, zone),
      ...identityIssues(d, types, countries),
      ...onboardingSubmitGaps(d, companies.length),
    }),
    ...(!d.profileSaved && profileIssues(profile)),
  };
  if (!d.registeredPartyId && d.partyId !== d.partyId.trim()) problems[onboardingGapPaths.partyId] = ['单位编码首尾不能有空格'];
  return { ...problems, ...relationshipIssues(d, companies, relations, zone, now) };
}
export function relationshipIssues(
  d: PartyOnboardingDraft,
  companies: readonly BusinessPartyRecord[],
  relations: PartyRelationshipDraft[],
  zone: string,
  now: number,
) {
  const problems: Issues = {};
  if (!d.registeredPartyId && d.roles.length && d.ourCompanies?.length) {
    if (
      d.roles.some((role) => !relations.some((r) => r.role === role)) ||
      d.ourCompanies.some((company) => !relations.some((r) => r.counterparty === company))
    ) {
      problems.matrix = ['请为每家合作公司和每个已选角色保留至少一条关系，或取消对应选择'];
    }
  }
  const start = instant(d.effectiveFrom, zone);
  for (const [i, r] of relations.entries()) {
    if (d.registeredRelationshipIds.includes(r.relationshipId)) continue;
    const company = companies.find((c) => c.partyId === r.counterparty);
    const from = instant(r.effectiveStartsAt, zone);
    const end = instant(r.effectiveEndsAt, zone);
    const approved = instant(r.approvedAt, zone);
    const key = 'relation.' + i;
    if (!company) problems[key] = ['合作公司已不可用，请重新选择'];
    else if (!Number.isFinite(from) || from < start || from < Date.parse(company.effectiveFrom))
      problems[key] = ['关系起点不能早于双方单位生效时间'];
    else if (company.deactivatedAt && from >= Date.parse(company.deactivatedAt)) problems[key] = ['合作公司届时已停用'];
    else if (r.effectiveEndsAt && !(end > from)) problems[key] = ['结束时间须晚于开始时间'];
    else if (r.approved && (!r.approvalReference.trim() || r.approvalReference === '新增往来单位'))
      problems[key] = ['已确认的关系须填写真实的批准依据'];
    else if (r.approved && !(approved <= now)) problems[key] = ['请填写不晚于当前时间的批准时间'];
  }
  return problems;
}

export function submissionTime(at: number, zone = currentDisplayTimeZone()) {
  return wallTimeOf(new Date(at), zone);
}
