// 分区表与偏远档位表（领域里叫计价参考目录）：承运商公布的「目的邮编前缀 → 分区 / 偏远档位」映射，按版本登记、复核通过
// 后参与计价。价卡的「参考数据」那一步按目录编号绑它们。映射是承运商原表的转录，所以登记面收一段「前缀,取值」的文本，
// 复核的人对着原表逐条核。纯 TypeScript，node:test 直接测。

import { exchangeMasterData, postMasterData, type ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import { afterPricingWrite } from './pricing-writes';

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
  return afterPricingWrite(postMasterData<RegistrationResponseBody>('/pricing-reference-catalogue-registrations', payload));
}

export interface ReferenceCatalogueReviewRequest {
  catalogueId: string;
  catalogueVersion: string;
  decision: 'APPROVED' | 'RETURNED';
  basis: string;
}

export function reviewReferenceCatalogue(request: ReferenceCatalogueReviewRequest): Promise<ApiResult<RegistrationResponseBody>> {
  return afterPricingWrite(postMasterData<RegistrationResponseBody>('/pricing-reference-catalogue-reviews', request));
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
  /** 只填日期按当天零点（UTC），要写明时区就填完整时刻。 */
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

/** 把粘进来的映射拆成条目。行号从 1 数，与人在文本框里看到的一致。 */
export function parseCatalogueEntries(text: string, prefixLength: number | null): { entries: ReferenceCatalogueEntry[]; problems: string[] } {
  const entries: ReferenceCatalogueEntry[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === '') return;
    const cells = line.split(/[\t,，\s]+/).filter((cell) => cell !== '');
    if (cells.length !== 2) {
      problems.push(`第 ${index + 1} 行要是「前缀,取值」两格，现在是 ${cells.length} 格。`);
      return;
    }
    const [prefix, value] = cells;
    if (prefixLength !== null && prefix.length !== prefixLength) {
      problems.push(`第 ${index + 1} 行的前缀「${prefix}」不是 ${prefixLength} 位。`);
      return;
    }
    if (seen.has(prefix)) {
      problems.push(`第 ${index + 1} 行的前缀「${prefix}」重复了。`);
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

/** 日期按当天零点（UTC）；带时刻的原样交，由服务端按 RFC 3339 判。 */
export function instantOfCatalogueDate(text: string): string {
  const trimmed = text.trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00Z` : trimmed;
}

/** 草稿还差什么。空数组即可以提交；格式之外的判断（区间、更正关系、摘要）都留给服务端。 */
export function catalogueDraftProblems(draft: CatalogueDraft): string[] {
  const problems: string[] = [];
  if (draft.catalogueId.trim() === '') problems.push('填目录编号。');
  if (draft.catalogueVersion.trim() === '') problems.push('填版本。');
  if (draft.kind === '') problems.push('选种类。');
  if (draft.sourceIdentifier.trim() === '') problems.push('填来源（承运商原表的名称或编号）。');
  if (draft.originScope === '') problems.push('选始发地范围。');
  if (draft.originScope === 'POSTAL_PREFIXES' && splitList(draft.originPrefixes).length === 0) problems.push('填始发邮编前缀。');
  const length = Number(draft.prefixLength);
  if (!Number.isInteger(length) || length <= 0) problems.push('前缀位数要是正整数。');
  if (draft.effectiveFrom.trim() === '') problems.push('填生效日期。');
  const parsed = parseCatalogueEntries(draft.entriesText, Number.isInteger(length) && length > 0 ? length : null);
  if (parsed.entries.length === 0 && parsed.problems.length === 0) problems.push('粘贴映射，每行一条「前缀,取值」。');
  problems.push(...parsed.problems);
  if ((draft.priorVersion.trim() === '') !== (draft.correctionBasis.trim() === '')) problems.push('更正要同时填被更正的版本与更正理由。');
  return problems;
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
    effectiveFrom: instantOfCatalogueDate(draft.effectiveFrom),
  };
  if (draft.effectiveTo.trim() !== '') payload.effectiveTo = instantOfCatalogueDate(draft.effectiveTo);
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
    effectiveFrom: record.effectiveFrom,
    effectiveTo: record.effectiveTo ?? '',
    priorVersion: record.catalogueVersion,
    correctionBasis: '',
  };
}
