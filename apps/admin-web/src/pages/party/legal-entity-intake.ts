import type { ApiResult } from '../catalogue-api';
import type { CataloguePage } from '../catalogue-query';
import { formatInstant, wallTimeToRfc3339 } from '../moment';
import type { BusinessPartyRecord, GroupLegalEntityRecord, RegistrationNumberTypeRecord } from './api';
import {
  effectivePartyIdOf,
  emptyLegalEntityDraft,
  identityNumberHintOf,
  legalEntityLocalProblems,
  pairedSavePlan,
  type LegalEntityDraft,
  type LifetimeNumberDraft,
} from './legal-entity-form';

export type Mode = 'now' | 'future' | 'history';
export interface IntakeFacts {
  entities: GroupLegalEntityRecord[];
  party?: BusinessPartyRecord;
  countries: string[];
  types: RegistrationNumberTypeRecord[];
  numberHolder?: string;
}

// 精确查找允许命中后直接返回该页。遍历至末页才可判空，游标异常和中途失败均保留失败语义。
export async function readThroughPages<B extends { page: CataloguePage }, R>(
  read: (after: string | null) => Promise<ApiResult<B>>,
  rows: (body: B) => R[] | null,
  found?: (item: R) => boolean,
): Promise<{ answer: ApiResult<B>; items: R[] }> {
  const result: R[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  while (true) {
    const answer: ApiResult<B> = await read(after);
    if (answer.kind !== 'outcome') return { answer, items: [] };
    const items = rows(answer.body);
    if (items === null) break;
    if (found && items.some(found)) return { answer, items };
    result.push(...items);
    after = answer.body.page.next;
    if (after === null) {
      const total = answer.body.page.total;
      if (total === null || total === result.length) return { answer, items: result };
      break;
    }
    if (!after || seen.has(after)) break;
    seen.add(after);
  }
  return { answer: { kind: 'transport', message: '未能完整读取目录，请重试' }, items: [] };
}

export async function collectPages<B extends { page: CataloguePage }, R>(
  read: (after: string | null) => Promise<ApiResult<B>>,
  rows: (body: B) => R[] | null,
): Promise<R[] | null> {
  const { answer, items } = await readThroughPages(read, rows);
  return answer.kind === 'outcome' ? items : null;
}

export function nextCode(codes: string[]) {
  const taken = new Set(codes);
  for (let n = 1; ; n++) {
    const code = 'LE-' + String(n).padStart(4, '0');
    if (!taken.has(code)) return code;
  }
}

export function correctionDraft(row: GroupLegalEntityRecord): LegalEntityDraft {
  return {
    ...emptyLegalEntityDraft(),
    legalEntityId: row.legalEntityId,
    partyId: row.partyId,
    partyMode: 'existing',
    registrationCountry: row.registrationCountry ?? '',
    lifetimeNumbers: row.lifetimeRegistrationNumbers?.length ? row.lifetimeRegistrationNumbers : [{ typeCode: '', number: '' }],
  };
}

export function effectiveAt(draft: LegalEntityDraft, mode: Mode, zone: string, now: Date) {
  return mode === 'now' ? now.getTime() : Date.parse(wallTimeToRfc3339(draft.effectiveFrom, zone) ?? '');
}

function validAt(row: { effectiveFrom: string; deactivatedAt?: string }, at: number) {
  return Date.parse(row.effectiveFrom) <= at && (!row.deactivatedAt || at < Date.parse(row.deactivatedAt));
}

export function availableTypes(types: RegistrationNumberTypeRecord[], country: string, at: number) {
  return types.filter((t) => t.countryCode === country && t.layer === 'IDENTITY' && validAt(t, at));
}

function identityKey(numbers: LifetimeNumberDraft[]) {
  return JSON.stringify(numbers.map((row) => [row.typeCode.trim(), row.number.trim()]).sort());
}

export function matchesNumber(
  row: Pick<BusinessPartyRecord, 'registrationCountry' | 'lifetimeRegistrationNumbers' | 'deactivatedAt'>,
  draft: LegalEntityDraft,
) {
  return (
    !row.deactivatedAt &&
    row.registrationCountry === draft.registrationCountry &&
    row.lifetimeRegistrationNumbers?.some((n) =>
      draft.lifetimeNumbers.some((item) => item.typeCode === n.typeCode && item.number.trim() === n.number),
    )
  );
}

const base = 'legalEntities[0].';
export function intakeProblems(
  draft: LegalEntityDraft,
  facts: IntakeFacts,
  mode: Mode,
  zone: string,
  now: Date,
  original?: GroupLegalEntityRecord,
) {
  const p = legalEntityLocalProblems(draft, zone);
  const issue = (field: string, text: string) => {
    p[base + field] = [text];
  };
  const id = draft.legalEntityId.trim();
  const at = effectiveAt(draft, mode, zone, now);
  const known = facts.entities.find((row) => row.legalEntityId === id);
  if (!id) issue('legalEntityId', '请填写公司编码');
  if (original) {
    if (
      id !== original.legalEntityId ||
      effectivePartyIdOf(draft) !== original.partyId ||
      known?.revision !== original.revision ||
      known.deactivatedAt ||
      Number(draft.revision) !== original.revision + 1
    ) {
      issue('legalEntityId', '主体记录已变化或已停用，请返回详情重新核对');
    }
    if (original.identityLayerRegistered) {
      if (!draft.identityCorrectionBasis.trim()) issue('identityCorrectionBasis', '请填写更正依据');
    } else {
      if (!draft.basis.trim()) issue('basis', '请填写补登依据');
      if (draft.identityCorrectionBasis.trim()) issue('basis', '首次补登请使用登记依据');
    }
    if (
      original.registrationCountry === draft.registrationCountry &&
      identityKey(original.lifetimeRegistrationNumbers ?? []) === identityKey(draft.lifetimeNumbers)
    ) {
      issue('lifetimeRegistrationNumbers', '注册地和注册号均未变化');
    }
  } else if (known || Number(draft.revision) !== 1) {
    issue('legalEntityId', '此编码已登记，请查看已有主体或更换编码');
  }
  if (pairedSavePlan(draft).party) {
    if (!draft.partyName.trim()) p['businessParties[0].name'] = ['请填写公司法定名称'];
    if (facts.party) p['businessParties[0].partyId'] = ['往来单位编码已登记，请复用已有档案或更换编码'];
  } else {
    if (!facts.party || facts.party.partyId !== effectivePartyIdOf(draft)) issue('partyId', '请选择已登记的往来单位');
    else if (facts.party.identityLayerRegistered) issue('partyId', '此档案已有独立注册号，请先在往来单位核对');
    else if (Number.isFinite(at) && !validAt(facts.party, at)) {
      issue(
        'partyId',
        '该档案在所选时点无效。生效自 ' +
          formatInstant(facts.party.effectiveFrom) +
          (facts.party.deactivatedAt ? '，停用于 ' + formatInstant(facts.party.deactivatedAt) : ''),
      );
    }
  }
  if (!facts.countries.includes(draft.registrationCountry)) issue('registrationCountry', '请选择已启用的注册地');
  if (!Number.isFinite(at)) issue('effectiveFrom', '请填写有效的生效时间');
  else if (mode === 'future' && at <= now.getTime()) issue('effectiveFrom', '请选择未来时间，或改为立即生效或历史补录');
  else if (mode === 'history' && at >= now.getTime()) issue('effectiveFrom', '历史补录时间须早于现在');
  const eligible = availableTypes(facts.types, draft.registrationCountry, at);
  const seen = new Set<string>();
  if (!draft.lifetimeNumbers.length) issue('lifetimeRegistrationNumbers', '至少登记一个公司注册号');
  draft.lifetimeNumbers.forEach((row, index) => {
    const field = 'lifetimeRegistrationNumbers[' + index + '].';
    if (!row.typeCode) issue(field + 'typeCode', '请选择公司注册号类型');
    else if (seen.has(row.typeCode)) issue(field + 'typeCode', '同一类型只能登记一次');
    else if (!eligible.some((item) => item.typeCode === row.typeCode)) issue(field + 'typeCode', '所选类型在此时点不可用，请重新选择');
    seen.add(row.typeCode);
    const hint = identityNumberHintOf(eligible, draft.registrationCountry, row);
    if (!row.number.trim()) issue(field + 'number', '请填写注册号码');
    else if (hint?.tone === 'bad') issue(field + 'number', hint.text);
  });
  const other = facts.entities.find((row) => row.legalEntityId !== original?.legalEntityId && matchesNumber(row, draft));
  const holder = facts.numberHolder ?? other?.legalEntityId;
  if (holder) issue('lifetimeRegistrationNumbers', '注册号已由 ' + holder + ' 使用，请核对档案');
  return p;
}
