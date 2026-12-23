// 分区表与偏远档位表（领域里叫计价参考目录）：承运商公布的「目的邮编前缀 → 分区 / 偏远档位」映射，按版本登记、复核通过
// 后参与计价。价卡的「参考数据」那一步按目录编号绑它们。映射是承运商原表的转录，所以登记面收一段「前缀,取值」的文本，
// 复核的人对着原表逐条核。纯 TypeScript，node:test 直接测。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import { currentDisplayTimeZone } from '../moment';
import { dayEnd, dayStart, finalDay, firstDay } from '../party/agreement-period';
import { dayText, untilText } from '../party/party-network';

const zone = currentDisplayTimeZone;

export interface ReferenceCatalogueEntry {
  prefix: string;
  value: string;
}

export interface ReferenceCatalogueRecord {
  catalogueId: string;
  catalogueVersion: string;
  kind: string;
  sourceIdentifier: string;
  registrant: string;
  origin: { scope: string; prefixes?: string[] };
  prefixLength: number;
  entries: ReferenceCatalogueEntry[];
  effectiveFrom: string;
  effectiveTo?: string;
  priorVersion?: string;
  correctionBasis?: string;
  contentDigest: string;
  registeredAt: string;
  reviewCount: number;
  approvedReviewCount: number;
  lastReview?: { reviewedAt: string; decision: string; reviewer: string; basis: string };
}

export interface ReferenceCatalogueListBody {
  outcome: 'REFERENCE_CATALOGUES_LISTED';
  catalogues: ReferenceCatalogueRecord[];
}

export function listReferenceCatalogues(): Promise<ApiResult<ReferenceCatalogueListBody>> {
  return exchangeMasterData<ReferenceCatalogueListBody>('/pricing-reference-catalogues');
}

export interface ReferenceCataloguePayload {
  catalogueId: string;
  catalogueVersion: string;
  kind: string;
  sourceIdentifier: string;
  origin: { scope: string; prefixes?: string[] };
  prefixLength: number;
  entries: ReferenceCatalogueEntry[];
  effectiveFrom: string;
  effectiveTo?: string;
  correction?: { priorVersion: string; basis: string };
}

export function registerReferenceCatalogue(payload: ReferenceCataloguePayload): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>('/pricing-reference-catalogue-registrations', payload);
}

export interface ReferenceCatalogueReviewRequest {
  catalogueId: string;
  catalogueVersion: string;
  decision: 'APPROVED' | 'RETURNED';
  basis: string;
}

export function reviewReferenceCatalogue(request: ReferenceCatalogueReviewRequest): Promise<ApiResult<RegistrationResponseBody>> {
  return postMasterData<RegistrationResponseBody>('/pricing-reference-catalogue-reviews', request);
}

export const catalogueKindLabels: Readonly<Record<string, string>> = {
  ZONE: '分区表',
  REMOTE_TIER: '偏远档位表',
};

export const catalogueOriginLabels: Readonly<Record<string, string>> = {
  INDEPENDENT: '不分始发地',
  POSTAL_PREFIXES: '只对这些始发邮编前缀',
};

/** 一版目录眼下的复核状态：最近一次复核说了算，没复核过就是待复核。 */
export function catalogueReviewStatus(record: Pick<ReferenceCatalogueRecord, 'lastReview'>): { label: string; tone: 'good' | 'warn' | 'bad' } {
  if (!record.lastReview) return { label: '待复核', tone: 'warn' };
  return record.lastReview.decision === 'APPROVED' ? { label: '已复核通过', tone: 'good' } : { label: '已退回', tone: 'bad' };
}

/** 价卡「参考数据」那一步给的候选：某一种类的各个目录编号，各取最近登记的那一版报复核状态与条数。 */
export interface CatalogueChoice {
  catalogueId: string;
  note: string;
}

export function catalogueChoices(records: readonly ReferenceCatalogueRecord[], kind: string): CatalogueChoice[] {
  const latest = new Map<string, ReferenceCatalogueRecord>();
  for (const record of records) {
    if (record.kind !== kind) continue;
    const held = latest.get(record.catalogueId);
    if (!held || record.registeredAt > held.registeredAt) latest.set(record.catalogueId, record);
  }
  return [...latest.values()]
    .sort((left, right) => left.catalogueId.localeCompare(right.catalogueId))
    .map((record) => ({
      catalogueId: record.catalogueId,
      note: `${record.catalogueVersion} · ${catalogueReviewStatus(record).label} · ${record.entries.length} 条`,
    }));
}

export const catalogueRegistrationOutcomeLabels: Readonly<Record<string, string>> = {
  RECORDED: '已登记。请另一位同事复核，通过后才参与计价。',
  ALREADY_REGISTERED: '同样的这一版早已登记过，没有重复登记。',
  CONTENT_CONFLICT: '这个编号与版本已经登过另一份映射。映射有错请登一个新版本，并写明更正了哪一版。',
  CANONICALIZATION_DIFFERS: '这个编号与版本已经按另一种格式登过，两份比不了。请换一个版本号。',
  NOT_ACCEPTED: '这一版立不住，没有登记。',
  UNDECIDED: '这次没处理完，登没登上还不确定；稍后刷新列表确认，再决定要不要重提。',
};

export const catalogueReviewOutcomeLabels: Readonly<Record<string, string>> = {
  RECORDED: '复核已记下。结论是通过的，这一版从现在起参与计价。',
  ALREADY_RECORDED: '同样的复核早已记过，这次没有重复记。',
  CONFLICT: '这一版已有一条结论或理由不同的复核；改主意请另记一条，原记录不改。',
  VERSION_UNKNOWN: '找不到要复核的这一版；先去登记它。',
  NEEDS_ANOTHER_REVIEWER: '贵公司规定登记人不能自己复核；请换一位同事来复核。',
  NOT_CONFIGURED: '贵公司还没登记分区表与偏远表的复核规则，暂时不能复核。请权限管理员在「设置 › 审批规则 › 计价基础数据」登记。',
  REVIEWER_NOT_QUALIFIED: '你没有复核这类数值的授予；请让有授予的同事来复核，或请管人的同事调整复核规则。',
  NOT_ACCEPTED: '结论或理由没填好，没有记下；选好结论、写明理由后再提交。',
  UNDECIDED: '这次没处理完，记没记上还不确定；稍后刷新列表确认，再决定要不要重提。',
};

/** 登记表单的草稿：全是页面上的原文，不预选任何一格。 */
export interface CatalogueDraft {
  catalogueId: string;
  catalogueVersion: string;
  kind: string;
  sourceIdentifier: string;
  originScope: string;
  /** 始发邮编前缀，逗号、空格或换行分开。 */
  originPrefixes: string;
  prefixLength: string;
  /** 每行一条「目的邮编前缀,取值」，逗号、制表符或空格分开（从表格里直接粘进来就是制表符）。 */
  entriesText: string;
  /** 按天填 `YYYY-MM-DD`，照业务时区落成时刻；最后一天含在内。 */
  effectiveFrom: string;
  effectiveTo: string;
  priorVersion: string;
  correctionBasis: string;
}

export const emptyCatalogueDraft: CatalogueDraft = {
  catalogueId: '',
  catalogueVersion: '',
  kind: '',
  sourceIdentifier: '',
  originScope: '',
  originPrefixes: '',
  prefixLength: '',
  entriesText: '',
  effectiveFrom: '',
  effectiveTo: '',
  priorVersion: '',
  correctionBasis: '',
};

// 只看邮编那一格：取值写成「偏远一区」的头一条不是表头。邮编不会是汉字，也不会叫这几个英文词；纯字母的邮编开头是有的，不能凭
// 「没有数字」就当表头。
const headerCell = /[\u4e00-\u9fff]|^(zip|post|prefix)/i;

/** 把粘进来的两列拆成条目，带着表头的跳过表头。行号从 1 数，与人在文本框里看到的一致。 */
export function parseCatalogueEntries(text: string, prefixLength: number | null): { entries: ReferenceCatalogueEntry[]; problems: string[] } {
  const entries: ReferenceCatalogueEntry[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  let first = true;
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '') return;
    const cells = line.split(/[\t,，\s]+/).filter((cell) => cell !== '');
    const heading = first && headerCell.test(cells[0] ?? '');
    first = false;
    if (heading) return;
    if (cells.length !== 2) {
      problems.push(`第 ${index + 1} 行要有邮编和取值两格，现在是 ${cells.length} 格。`);
      return;
    }
    const [prefix, value] = cells;
    if (prefixLength !== null && prefix.length !== prefixLength) {
      problems.push(`第 ${index + 1} 行的邮编「${prefix}」不是 ${prefixLength} 位。`);
      return;
    }
    if (seen.has(prefix)) {
      problems.push(`第 ${index + 1} 行的邮编「${prefix}」重复了。`);
      return;
    }
    seen.add(prefix);
    entries.push({ prefix, value });
  });
  return { entries, problems };
}

function splitList(text: string): string[] {
  return text.split(/[\s,，]+/).filter((item) => item !== '');
}

/** 哪一格还差什么，按格交回；空的即可以提交。格式之外的判断（区间、更正关系、摘要）都留给服务端。 */
export function catalogueDraftIssues(draft: CatalogueDraft): Partial<Record<keyof CatalogueDraft, string>> {
  const issues: Partial<Record<keyof CatalogueDraft, string>> = {};
  const blank = (field: keyof CatalogueDraft) => draft[field].trim() === '';
  if (blank('catalogueId')) issues.catalogueId = '给这张表定个编号';
  if (blank('catalogueVersion')) issues.catalogueVersion = '写明是哪一版';
  else if (draft.priorVersion && draft.catalogueVersion.trim() === draft.priorVersion) issues.catalogueVersion = '要换一个版本号，原来那版留着';
  if (blank('kind')) issues.kind = '选分区表还是偏远档位表';
  if (blank('sourceIdentifier')) issues.sourceIdentifier = '写明照承运商的哪份表登的';
  if (blank('originScope')) issues.originScope = '选从哪里发出的适用';
  if (draft.originScope === 'POSTAL_PREFIXES' && splitList(draft.originPrefixes).length === 0) issues.originPrefixes = '填始发邮编的开头几位';
  if (blank('effectiveFrom')) issues.effectiveFrom = '选从哪天起';
  else if (!blank('effectiveTo') && draft.effectiveTo < draft.effectiveFrom) issues.effectiveTo = '比开始那天还早';
  const length = Number(draft.prefixLength);
  const counted = Number.isInteger(length) && length > 0;
  const parsed = parseCatalogueEntries(draft.entriesText, counted ? length : null);
  if (parsed.problems.length) issues.entriesText = parsed.problems.slice(0, 3).join(' ') + (parsed.problems.length > 3 ? ` 另有 ${parsed.problems.length - 3} 行也要改。` : '');
  else if (!parsed.entries.length) issues.entriesText = '把邮编和取值两列粘进来';
  else if (!counted) issues.prefixLength = '填邮编看开头几位';
  if (draft.priorVersion && blank('correctionBasis')) issues.correctionBasis = '写明凭什么更正';
  return issues;
}

export function cataloguePayloadOf(draft: CatalogueDraft): ReferenceCataloguePayload {
  const prefixLength = Number(draft.prefixLength);
  const payload: ReferenceCataloguePayload = {
    catalogueId: draft.catalogueId.trim(),
    catalogueVersion: draft.catalogueVersion.trim(),
    kind: draft.kind,
    sourceIdentifier: draft.sourceIdentifier.trim(),
    origin:
      draft.originScope === 'POSTAL_PREFIXES'
        ? { scope: 'POSTAL_PREFIXES', prefixes: splitList(draft.originPrefixes) }
        : { scope: draft.originScope },
    prefixLength,
    entries: parseCatalogueEntries(draft.entriesText, prefixLength).entries,
    effectiveFrom: dayStart(draft.effectiveFrom, zone()),
  };
  if (draft.effectiveTo.trim() !== '') payload.effectiveTo = dayEnd(draft.effectiveTo, zone());
  if (draft.priorVersion.trim() !== '') {
    payload.correction = { priorVersion: draft.priorVersion.trim(), basis: draft.correctionBasis.trim() };
  }
  return payload;
}

/** 「更正此版本」：照原版预填，版本留空由人填新的，更正那两格指回原版。 */
export function correctionDraftOf(record: ReferenceCatalogueRecord): CatalogueDraft {
  return {
    catalogueId: record.catalogueId,
    catalogueVersion: '',
    kind: record.kind,
    sourceIdentifier: record.sourceIdentifier,
    originScope: record.origin.scope,
    originPrefixes: (record.origin.prefixes ?? []).join(', '),
    prefixLength: String(record.prefixLength),
    entriesText: record.entries.map((entry) => `${entry.prefix},${entry.value}`).join('\n'),
    effectiveFrom: firstDay(record.effectiveFrom, zone()),
    effectiveTo: record.effectiveTo ? finalDay(record.effectiveTo, zone()) : '',
    priorVersion: record.catalogueVersion,
    correctionBasis: '',
  };
}

/** 从哪天到哪天。 */
export const cataloguePeriod = (record: ReferenceCatalogueRecord) => `${dayText(record.effectiveFrom)} 起，${untilText(record.effectiveTo)}`;

/** 这一版眼下管不管用。 */
export function catalogueUse(record: ReferenceCatalogueRecord): string {
  if (!record.lastReview) return '还没有人复核，价卡暂时不按它查。对着承运商的原表逐条核对过再通过。';
  return record.lastReview.decision === 'APPROVED' ? '复核通过，价卡在有效期内按它查。' : '被退回了，价卡不按它查。更正后登一个新的版本，再请人复核。';
}

/** 更正动了哪几条邮编。 */
export function entryChanges(before: readonly ReferenceCatalogueEntry[], after: readonly ReferenceCatalogueEntry[]): { prefix: string; was?: string; now?: string }[] {
  const was = new Map(before.map((e) => [e.prefix, e.value]));
  const now = new Map(after.map((e) => [e.prefix, e.value]));
  return [...new Set([...now.keys(), ...was.keys()])].sort().flatMap((prefix) => (was.get(prefix) === now.get(prefix) ? [] : [{ prefix, was: was.get(prefix), now: now.get(prefix) }]));
}
