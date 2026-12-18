// 「费用代码」签的登记表单与答案（POST /pricing-charge-code-registrations）：一个代码、一个名称。改名照同一个代码再登一次，
// 追加一版，旧名称留在记录里；同一代码、同一名称再登读回原样。也从行业参考代码库里勾选、成批登记。纯函数，node:test 钉着；
// 组件只负责摆。

import { postMasterData, type ApiResult } from '../catalogue-api';
import type { ChargeCodeCatalogue } from '../../vocabulary/charge-code-catalogue';
import { chargeCodeLibrary, chargeCodeLibraryEntry, type ChargeCodeLibraryEntry } from '../../vocabulary/charge-code-library';
import { afterPricingWrite } from './pricing-writes';

export const chargeCodeRegistrationPath = '/pricing-charge-code-registrations';

/** 与计价领域 ChargeCode 的判据同一条：大写字母开头，只含大写字母、数字与下划线。 */
export const chargeCodeShape = /^[A-Z][A-Z0-9_]*$/;
const maxNameLength = 40;

export interface ChargeCodeDraft {
  chargeCode: string;
  name: string;
}

export interface ChargeCodeRegistrationAnswer {
  outcome: string;
  chargeCode?: string;
  field?: string;
}

export const chargeCodeRegistrationOutcomeLabels: Record<string, string> = {
  REGISTERED: '已登记',
  ALREADY_REGISTERED: '这个代码已经是这个名称，没有变化',
  NOT_ACCEPTED: '没有登记：代码或名称不合规',
};

/** 未受理时按服务端点名的那一格说清楚。 */
export function chargeCodeRefusalText(answer: ChargeCodeRegistrationAnswer): string {
  if (answer.outcome !== 'NOT_ACCEPTED') return chargeCodeRegistrationOutcomeLabels[answer.outcome] ?? answer.outcome;
  if (answer.field === 'chargeCode') return '没有登记：代码只能是大写字母、数字和下划线，且以字母开头';
  if (answer.field === 'name') return `没有登记：名称不能为空，最多 ${maxNameLength} 个字`;
  return chargeCodeRegistrationOutcomeLabels.NOT_ACCEPTED;
}

/** 输入时就规整成代码的写法：小写转大写，空格与连字符换成下划线。 */
export function normalizeChargeCode(text: string): string {
  return text.toUpperCase().replace(/[\s-]+/g, '_');
}

export function chargeCodeDraftProblems(draft: ChargeCodeDraft): string[] {
  const problems: string[] = [];
  if (!chargeCodeShape.test(draft.chargeCode.trim())) problems.push('代码只能是大写字母、数字和下划线，且以字母开头');
  const name = draft.name.trim();
  if (name === '') problems.push('请填写名称');
  else if ([...name].length > maxNameLength) problems.push(`名称最多 ${maxNameLength} 个字`);
  return problems;
}

/** 登记表单里打出参考库里的码时带出参考名称：名称还空着、或还是上一个参考码的名称时才带，人改过的不覆盖。 */
export function libraryNameFill(previous: ChargeCodeDraft, nextCode: string): string {
  const before = chargeCodeLibraryEntry(previous.chargeCode.trim())?.name;
  const keep = previous.name.trim() !== '' && previous.name !== before;
  if (keep) return previous.name;
  return chargeCodeLibraryEntry(nextCode.trim())?.name ?? (previous.name === before ? '' : previous.name);
}

/** 参考库里的一行，连同目录上的现状：登过的带目录上的名称（没起名就是码本身）。 */
export interface LibraryRow extends ChargeCodeLibraryEntry {
  registeredAs?: string;
}

export interface LibraryGroupView {
  id: string;
  name: string;
  description: string;
  rows: LibraryRow[];
  registeredCount: number;
  total: number;
}

/**
 * 参考库按目录标出已登记的，再按关键词筛：码、名称、英文叫法、说明里含关键词就留（字母不分大小写）。筛完没有行的组不列；
 * 组里的计数按整组算，不随筛选变。
 */
export function libraryView(catalogue: ChargeCodeCatalogue, keyword = ''): LibraryGroupView[] {
  const registered = new Map(catalogue.entries.map((entry) => [entry.chargeCode, entry.name ?? entry.chargeCode]));
  const needle = keyword.trim().toLowerCase();
  const matches = (row: ChargeCodeLibraryEntry) =>
    needle === '' || [row.code, row.name, row.term, row.note].some((text) => text.toLowerCase().includes(needle));
  return chargeCodeLibrary
    .map((group) => {
      const rows: LibraryRow[] = group.entries.map((row) => (registered.has(row.code) ? { ...row, registeredAs: registered.get(row.code) } : { ...row }));
      return {
        id: group.id,
        name: group.name,
        description: group.description,
        rows: rows.filter(matches),
        registeredCount: rows.filter((row) => row.registeredAs !== undefined).length,
        total: rows.length,
      };
    })
    .filter((group) => group.rows.length > 0);
}

/** 勾选的码 → 待登记的草稿，按参考库的顺序；名称取人改过的，没改用参考名称。 */
export function librarySelectionDrafts(selected: ReadonlyMap<string, string>): ChargeCodeDraft[] {
  return chargeCodeLibrary
    .flatMap((group) => group.entries)
    .filter((row) => selected.has(row.code))
    .map((row) => ({ chargeCode: row.code, name: selected.get(row.code) ?? row.name }));
}

export interface ChargeCodeBatchResult {
  chargeCode: string;
  answer: ApiResult<ChargeCodeRegistrationAnswer>;
}

/** 一笔登记的答复写成一句话，成批登记的结果清单用。 */
export function registrationAnswerText(answer: ApiResult<ChargeCodeRegistrationAnswer>): string {
  switch (answer.kind) {
    case 'outcome':
      return chargeCodeRefusalText(answer.body);
    case 'loginRequired':
      return '没有登记：登录已失效，请重新登录';
    case 'notGranted':
      return '没有登记：没有登记册配置写授予';
    case 'unconfigured':
      return '没有登记：访问通道尚未配置';
    case 'callerProblem':
      return `没有登记：${answer.detail ?? answer.code}`;
    case 'noAnswer':
      return '这次没处理完，登没登上还不确定；稍后刷新确认';
    default:
      return '连不上系统，没有登记';
  }
}

/** 成批结果归成三堆：新登上的、本来就是这个名称的、没登上的（连同原因）。 */
export function batchSummary(results: readonly ChargeCodeBatchResult[]): {
  registered: string[];
  unchanged: string[];
  failed: { chargeCode: string; reason: string }[];
} {
  const outcomeOf = (result: ChargeCodeBatchResult) => (result.answer.kind === 'outcome' ? result.answer.body.outcome : '');
  return {
    registered: results.filter((result) => outcomeOf(result) === 'REGISTERED').map((result) => result.chargeCode),
    unchanged: results.filter((result) => outcomeOf(result) === 'ALREADY_REGISTERED').map((result) => result.chargeCode),
    failed: results
      .filter((result) => outcomeOf(result) !== 'REGISTERED' && outcomeOf(result) !== 'ALREADY_REGISTERED')
      .map((result) => ({ chargeCode: result.chargeCode, reason: registrationAnswerText(result.answer) })),
  };
}

/**
 * 成批登记：一个码一笔，逐笔等答复再登下一笔。每笔各自成事务、各自答复，中途有一笔没登上不影响别的，结果逐码列出；不并发，
 * 免得几十笔同时压到登记口上。
 */
export async function registerChargeCodes(
  drafts: readonly ChargeCodeDraft[],
  onProgress?: (done: number) => void,
): Promise<ChargeCodeBatchResult[]> {
  const results: ChargeCodeBatchResult[] = [];
  for (const draft of drafts) {
    results.push({ chargeCode: draft.chargeCode, answer: await registerChargeCode(draft) });
    onProgress?.(results.length);
  }
  return results;
}

export function registerChargeCode(draft: ChargeCodeDraft): Promise<ApiResult<ChargeCodeRegistrationAnswer>> {
  return afterPricingWrite(
    postMasterData<ChargeCodeRegistrationAnswer>(chargeCodeRegistrationPath, {
      chargeCode: draft.chargeCode.trim(),
      name: draft.name.trim(),
    }),
  );
}
