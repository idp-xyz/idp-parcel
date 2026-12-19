// 「账务 → 费用代码」一页的纯函数。费用代码是全公司收付费用的主数据，财务在这一页统一维护：代码与名称登在计价保管的目录上
// （POST /pricing-charge-code-registrations，价卡与仓储计费方案登记时按它核码），每个代码归入本公司哪个费用项目登在结算的
// 费用项目映射册上（POST /settlement-parameter-registrations 的 fee-item-mapping）。一个码在这里一行看全：叫什么、归入哪一项、
// 此刻用在几张价卡与几个仓储计费方案上。改名照同一个代码再登一次，追加一版；归入登了就不改。纯函数，node:test 钉着；组件只负责摆。

import { postMasterData, type ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import type { ChargeCodeCatalogue, ChargeCodeRecord } from '../../vocabulary/charge-code-catalogue';
import { chargeCodeLibrary, chargeCodeLibraryEntry, type ChargeCodeLibraryEntry } from '../../vocabulary/charge-code-library';
import { afterPricingWrite } from '../pricing/pricing-writes';
import { registerSettlementParameter } from './api';
import { feeItemOptions, noParameterReferences } from './parameter-references';
import { chargeCodeLedgerAccounts } from './ledger-accounts';
import { rowsOfRegister, type SettlementParameterRow } from './parameters';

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

// —— 归入费用项目 ——

/**
 * 一个码的归类状态。在用（有在用的价卡或仓储计费方案出这笔费用）又没归类的，算出来的费用落不到费用项目上，计费会停在映射
 * 不全，排最前；没在用的未归类码不急，只是早晚要归。
 */
export type ChargeCodeStanding = 'stalling' | 'unmapped' | 'mapped';

export const chargeCodeStandingLabels: Record<ChargeCodeStanding, string> = {
  stalling: '在用未归类',
  unmapped: '未归类',
  mapped: '已归类',
};

/** 分组筛选里参考库以外的两类：产品内置的最低、最高收费，与租户自己定义的码。 */
export const builtInGroup = 'built-in';
export const customGroup = 'custom';
export const allGroups = 'all';
export const allFeeItems = 'all';
/** 费用代码页在地址上认的费用项目筛选键：费用项目页上「归入的费用代码」点过来带着它。 */
export const FEE_ITEM_FILTER_PARAM = 'feeItem';

export interface ChargeCodeRow {
  chargeCode: string;
  record: ChargeCodeRecord;
  feeItem?: string;
  basisRef?: string;
  standing: ChargeCodeStanding;
  /** 收客户这笔钱记的会计科目；没设缺席。 */
  incomeAccount?: string;
  /** 付供应商这笔钱记的会计科目；没设缺席。 */
  costAccount?: string;
  priceCards: number;
  warehousePlans: number;
  group: string;
}

/** 一个码落在参考库的哪一组；内置码与参考库里没有的码各归一类。 */
export function chargeCodeGroupOf(record: ChargeCodeRecord): string {
  if (record.builtIn) return builtInGroup;
  return chargeCodeLibrary.find((group) => group.entries.some((entry) => entry.code === record.chargeCode))?.id ?? customGroup;
}

const standingRank: Record<ChargeCodeStanding, number> = { stalling: 0, unmapped: 1, mapped: 2 };

/**
 * 目录上的每个码连同它归入的费用项目。映射册读不回时（mappingsLoaded 为 false）不判归没归类，一律按已归类摆、不标红——拿空册
 * 当「全没归类」会把一整页冤成红的。
 */
export function chargeCodeRows(
  catalogue: ChargeCodeCatalogue,
  parameterRows: readonly SettlementParameterRow[],
  mappingsLoaded = true,
): ChargeCodeRow[] {
  const mappings = new Map(rowsOfRegister([...parameterRows], 'fee-item-mapping').map((row) => [row.fields.pricing_charge_code ?? '', row.fields]));
  const accounts = chargeCodeLedgerAccounts(parameterRows);
  return catalogue.entries
    .map((record): ChargeCodeRow => {
      const mapping = mappings.get(record.chargeCode);
      const priceCards = record.priceCardsInUse ?? 0;
      const warehousePlans = record.warehousePlansInUse ?? 0;
      const standing: ChargeCodeStanding = mapping || !mappingsLoaded ? 'mapped' : priceCards + warehousePlans > 0 ? 'stalling' : 'unmapped';
      return {
        chargeCode: record.chargeCode,
        record,
        feeItem: mapping?.fee_item,
        basisRef: mapping?.basis_ref,
        standing,
        incomeAccount: accounts.get(record.chargeCode)?.INCOME,
        costAccount: accounts.get(record.chargeCode)?.COST,
        priceCards,
        warehousePlans,
        group: chargeCodeGroupOf(record),
      };
    })
    .sort((left, right) => standingRank[left.standing] - standingRank[right.standing] || left.chargeCode.localeCompare(right.chargeCode));
}

export interface ChargeCodeFilter {
  keyword: string;
  group: string;
  standing: ChargeCodeStanding | 'all';
  feeItem: string;
  /** 只看收入科目或成本科目还没设的码。 */
  ledger: 'all' | 'income-missing' | 'cost-missing';
}

export const noChargeCodeFilter: ChargeCodeFilter = { keyword: '', group: allGroups, standing: 'all', feeItem: allFeeItems, ledger: 'all' };

/** 按关键词（码、名称、参考库的中英文叫法、费用项目编码与名称，字母不分大小写）、分组、归类状态与归入的费用项目筛。 */
export function filterChargeCodeRows(
  rows: readonly ChargeCodeRow[],
  filter: ChargeCodeFilter,
  feeItemText: (code: string) => string = (code) => code,
): ChargeCodeRow[] {
  const needle = filter.keyword.trim().toLowerCase();
  return rows.filter((row) => {
    if (filter.standing !== 'all' && row.standing !== filter.standing) return false;
    if (filter.group !== allGroups && row.group !== filter.group) return false;
    if (filter.feeItem !== allFeeItems && row.feeItem !== filter.feeItem) return false;
    if (filter.ledger === 'income-missing' && row.incomeAccount) return false;
    if (filter.ledger === 'cost-missing' && row.costAccount) return false;
    if (needle === '') return true;
    const library = chargeCodeLibraryEntry(row.chargeCode);
    const texts = [row.chargeCode, row.record.name ?? '', library?.name ?? '', library?.term ?? '', row.feeItem ?? '', row.feeItem ? feeItemText(row.feeItem) : ''];
    return texts.some((text) => text.toLowerCase().includes(needle));
  });
}

export function standingCounts(rows: readonly ChargeCodeRow[]): Record<ChargeCodeStanding | 'all', number> {
  const counts = { all: rows.length, stalling: 0, unmapped: 0, mapped: 0 };
  for (const row of rows) counts[row.standing] += 1;
  return counts;
}

/** 分组筛选的选项：只列目录里有码的组，按参考库的顺序，内置与自定义排最后；带上组里的码数。 */
export function chargeCodeGroupOptions(rows: readonly ChargeCodeRow[]): { value: string; label: string }[] {
  const counted = new Map<string, number>();
  for (const row of rows) counted.set(row.group, (counted.get(row.group) ?? 0) + 1);
  const named = [
    ...chargeCodeLibrary.map((group) => ({ id: group.id, name: group.name })),
    { id: builtInGroup, name: '内置' },
    { id: customGroup, name: '自定义（不在参考库）' },
  ];
  return named.filter((group) => counted.has(group.id)).map((group) => ({ value: group.id, label: `${group.name}（${counted.get(group.id)}）` }));
}

/** 在用几处，写成一句：「价卡 3、仓储方案 1」；没在用答空串。 */
export function inUseText(row: Pick<ChargeCodeRow, 'priceCards' | 'warehousePlans'>): string {
  return [row.priceCards > 0 ? `价卡 ${row.priceCards}` : '', row.warehousePlans > 0 ? `仓储方案 ${row.warehousePlans}` : ''].filter(Boolean).join('、');
}

/** 归入时可选的费用项目：结算费用项目目录上的编码，与结算参数页同一份候选。 */
export function feeItemChoices(parameterRows: readonly SettlementParameterRow[]): { value: string; label: string }[] {
  return feeItemOptions({ ...noParameterReferences, rows: [...parameterRows], feeItemsLoaded: true });
}

/** 依据的候选：映射册上已经用过的依据，后登的在前。只作候选，不预填——依据是这一次归类的出处，由人来填。 */
export function basisSuggestions(parameterRows: readonly SettlementParameterRow[]): string[] {
  const mappings = rowsOfRegister([...parameterRows], 'fee-item-mapping')
    .filter((row) => row.fields.basis_ref)
    .sort((left, right) => (right.fields.registered_at ?? '').localeCompare(left.fields.registered_at ?? ''));
  return [...new Set(mappings.map((row) => row.fields.basis_ref ?? ''))];
}

export interface MappingDraft {
  feeItem: string;
  basisRef: string;
}

export function mappingDraftProblems(draft: MappingDraft): string[] {
  const problems: string[] = [];
  if (draft.feeItem.trim() === '') problems.push('选一个费用项目');
  if (draft.basisRef.trim() === '') problems.push('填写依据，如财务制度或审批单的编号');
  return problems;
}

export interface MappingBatchResult {
  chargeCode: string;
  answer: ApiResult<RegistrationResponseBody>;
}

/** 一笔归入的答复写成一句话。冲突说的是这个码已经归入了别的项目——归入登了不改，不覆盖。 */
export function mappingAnswerText(answer: ApiResult<RegistrationResponseBody>): string {
  switch (answer.kind) {
    case 'outcome':
      switch (answer.body.outcome) {
        case 'REGISTERED':
          return '已归入';
        case 'ALREADY_REGISTERED':
          return '本来就归在这一项，没有变化';
        case 'CONFLICT':
          return '没有归入：这个代码已经归入了别的费用项目，归入登了不改';
        case 'TARGET_MISSING':
          return `没有归入：${answer.body.cause ?? '代码或费用项目还没登记'}`;
        case 'INPUT_NOT_ACCEPTED':
          return `没有归入：${answer.body.cause ?? '有一格不成立'}`;
        default:
          return `没有归入：${answer.body.outcome}`;
      }
    case 'loginRequired':
      return '没有归入：登录已失效，请重新登录';
    case 'notGranted':
      return '没有归入：没有登记册配置写授予';
    case 'unconfigured':
      return '没有归入：访问通道尚未配置';
    case 'callerProblem':
      return `没有归入：${answer.detail ?? answer.code}`;
    case 'noAnswer':
      return '这次没处理完，归没归入还不确定；稍后刷新确认';
    default:
      return '连不上系统，没有归入';
  }
}

/** 成批归入的结果归成三堆：新归入的、本来就归在这一项的、没归入的（连同原因）。 */
export function mappingBatchSummary(results: readonly MappingBatchResult[]): {
  mapped: string[];
  unchanged: string[];
  failed: { chargeCode: string; reason: string }[];
} {
  const outcomeOf = (result: MappingBatchResult) => (result.answer.kind === 'outcome' ? result.answer.body.outcome : '');
  return {
    mapped: results.filter((result) => outcomeOf(result) === 'REGISTERED').map((result) => result.chargeCode),
    unchanged: results.filter((result) => outcomeOf(result) === 'ALREADY_REGISTERED').map((result) => result.chargeCode),
    failed: results
      .filter((result) => outcomeOf(result) !== 'REGISTERED' && outcomeOf(result) !== 'ALREADY_REGISTERED')
      .map((result) => ({ chargeCode: result.chargeCode, reason: mappingAnswerText(result.answer) })),
  };
}

/** 把几个码归入同一个费用项目：一个码一笔，逐笔等答复，理由同 registerChargeCodes。 */
export async function registerFeeItemMappings(
  codes: readonly string[],
  draft: MappingDraft,
  onProgress?: (done: number) => void,
): Promise<MappingBatchResult[]> {
  const results: MappingBatchResult[] = [];
  for (const chargeCode of codes) {
    const answer = await registerSettlementParameter('fee-item-mapping', {
      pricingChargeCode: chargeCode,
      feeItem: draft.feeItem.trim(),
      basisRef: draft.basisRef.trim(),
    });
    results.push({ chargeCode, answer });
    onProgress?.(results.length);
  }
  return results;
}
