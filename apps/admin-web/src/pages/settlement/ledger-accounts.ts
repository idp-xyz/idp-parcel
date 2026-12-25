// 「账务 → 会计科目」与费用代码选科目的纯函数。科目照租户财务系统里的登在结算的 ledger-account 册上，费用代码每一头的科目登在
// charge-code-ledger-account 册上（POST /settlement-parameter-registrations）；两本都由结算参数读面列出最新一版。这里的规则与服务端
// 登记用例同一套（settlementaccounting/domain/ledger_account.go），页面先判，省得一笔笔交上去才被拒；服务端照样再判。

import type { ApiResult } from '../catalogue-api';
import type { RegistrationResponseBody } from '../../components/registration';
import type { BalanceDirection, LedgerAccountCategory, LedgerAccountTemplate, LedgerAccountTemplateEntry } from '../../vocabulary/ledger-account-templates';
import { registerSettlementParameter } from './api';
import { rowsOfRegister, type SettlementParameterRow } from './parameters';

export type LedgerSide = 'INCOME' | 'COST';
export const ledgerSideLabels: Record<LedgerSide, string> = { INCOME: '收入科目', COST: '成本科目' };

export interface LedgerAccountRow {
  code: string;
  name: string;
  /** 连同各级上级的名称，如「主营业务收入—运费收入」：选科目时一眼看出是哪个明细。 */
  fullName: string;
  category: LedgerAccountCategory;
  direction: BalanceDirection;
  parent?: string;
  active: boolean;
  registeredAt?: string;
  /** 最新是第几版：改它的时候一并报上去，别人在这以后又改过的不盖掉。 */
  revision?: number;
  level: number;
  childCount: number;
  activeChildCount: number;
  /** 此刻记在这个科目上的费用代码与哪一头。 */
  chargeCodes: MappedChargeCode[];
}
/** 记在科目上的一个费用代码的一头，和这一头最新是第几版。 */
export interface MappedChargeCode {
  chargeCode: string;
  side: LedgerSide;
  revision?: number;
}
const revisionOf = ({ revision }: Record<string, string | undefined>) => (Number(revision) ? { revision: Number(revision) } : {});

/** 每个费用代码两头的科目。 */
export function chargeCodeLedgerAccounts(parameterRows: readonly SettlementParameterRow[]): Map<string, Partial<Record<LedgerSide, string>>> {
  const mapped = new Map<string, Partial<Record<LedgerSide, string>>>();
  for (const row of rowsOfRegister([...parameterRows], 'charge-code-ledger-account')) {
    const code = row.fields.pricing_charge_code ?? '';
    const side = row.fields.side as LedgerSide;
    mapped.set(code, { ...mapped.get(code), [side]: row.fields.ledger_account ?? '' });
  }
  return mapped;
}

/** 科目按树排：一级按编码，下级跟在上级后面、也按编码。上级不在册（不该有）就当一级摆，不丢行。 */
export function ledgerAccountRows(parameterRows: readonly SettlementParameterRow[]): LedgerAccountRow[] {
  const rows = rowsOfRegister([...parameterRows], 'ledger-account');
  const byCode = new Map(rows.map((row) => [row.fields.account_code ?? '', row.fields]));
  const children = new Map<string, string[]>();
  for (const [code, fields] of byCode) {
    const parent = fields.parent_code && byCode.has(fields.parent_code) ? fields.parent_code : '';
    children.set(parent, [...(children.get(parent) ?? []), code]);
  }
  const onAccount = new Map<string, MappedChargeCode[]>();
  for (const { fields } of rowsOfRegister([...parameterRows], 'charge-code-ledger-account')) {
    const account = fields.ledger_account;
    if (account) onAccount.set(account, [...(onAccount.get(account) ?? []), { chargeCode: fields.pricing_charge_code ?? '', side: fields.side as LedgerSide, ...revisionOf(fields) }]);
  }
  const ordered: LedgerAccountRow[] = [];
  const visit = (parent: string, level: number, path: string) => {
    for (const code of [...(children.get(parent) ?? [])].sort()) {
      const fields = byCode.get(code) ?? {};
      const kids = children.get(code) ?? [];
      const name = fields.name ?? '';
      const fullName = path ? `${path}—${name}` : name;
      ordered.push({
        code,
        name,
        fullName,
        category: (fields.category ?? 'ASSET') as LedgerAccountCategory,
        direction: (fields.balance_direction ?? 'DEBIT') as BalanceDirection,
        parent: fields.parent_code || undefined,
        active: fields.active !== 'false',
        registeredAt: fields.registered_at,
        ...revisionOf(fields),
        level,
        childCount: kids.length,
        activeChildCount: kids.filter((kid) => byCode.get(kid)?.active !== 'false').length,
        chargeCodes: (onAccount.get(code) ?? []).sort((left, right) => left.chargeCode.localeCompare(right.chargeCode) || right.side.localeCompare(left.side)),
      });
      visit(code, level + 1, fullName);
    }
  };
  visit('', 0, '');
  return ordered;
}

/** 与服务端 LedgerSide.AcceptsLedgerAccount 同一条：能记就答空串，不能记答给人看的那一句。 */
export function ledgerSideRefusal(side: LedgerSide, category: LedgerAccountCategory, direction: BalanceDirection): string {
  if (category === 'EQUITY') return '所有者权益类科目不能作费用代码的科目';
  if (side === 'INCOME' && (category === 'COST' || (category === 'PROFIT_LOSS' && direction === 'DEBIT'))) {
    return '收入科目要选贷方的损益科目，代收代付的选往来科目';
  }
  if (side === 'COST' && category === 'PROFIT_LOSS' && direction === 'CREDIT') return '成本科目要选借方的损益或成本科目，代收代付的选往来科目';
  return '';
}

/** 一头可选的科目：在用、末级、合这一头的类别与方向。损益科目排前，往来科目（代收代付用）排后。 */
export function ledgerAccountChoices(rows: readonly LedgerAccountRow[], side: LedgerSide): { value: string; label: string }[] {
  return rows
    .filter((row) => row.active && row.childCount === 0 && ledgerSideRefusal(side, row.category, row.direction) === '')
    .sort((left, right) => Number(left.category !== 'PROFIT_LOSS') - Number(right.category !== 'PROFIT_LOSS') || left.code.localeCompare(right.code))
    .map((row) => ({ value: row.code, label: `${row.code} ${row.fullName}` }));
}

/** 一个科目编码显示成「600101 主营业务收入—运费收入」；册上没有（读不回、或指着的科目被删不了也不该有）就只显编码。 */
export function ledgerAccountText(rows: readonly LedgerAccountRow[], code: string): string {
  const row = rows.find((candidate) => candidate.code === code);
  return row ? `${row.code} ${row.fullName}` : code;
}

export interface LedgerAccountDraft {
  code: string;
  name: string;
  category: LedgerAccountCategory;
  direction: BalanceDirection;
  parent: string;
}

/** `seen` 是照着哪一版登的，零版即看到册上还没有：别人在这以后又登过的，服务端不收。 */
export function registerLedgerAccount(draft: LedgerAccountDraft, { inactive = false, seen }: { inactive?: boolean; seen?: number } = {}): Promise<ApiResult<RegistrationResponseBody>> {
  return registerSettlementParameter('ledger-account', {
    accountCode: draft.code.trim(),
    name: draft.name.trim(),
    category: draft.category,
    balanceDirection: draft.direction,
    ...(draft.parent ? { parentCode: draft.parent } : {}),
    ...(inactive ? { inactive: true } : {}),
    ...(seen === undefined ? {} : { seenRevision: seen }),
  });
}

/** 已登的科目改名或停用、启用：编码、类别、方向与上级原样带上，服务端按「名称、停用变了追加一版」办。 */
export function reviseLedgerAccount(row: LedgerAccountRow, change: { name?: string; active?: boolean }): Promise<ApiResult<RegistrationResponseBody>> {
  return registerLedgerAccount(
    { code: row.code, name: change.name ?? row.name, category: row.category, direction: row.direction, parent: row.parent ?? '' },
    { inactive: !(change.active ?? row.active), seen: row.revision },
  );
}

export type TemplateEntryState = 'new' | 'present' | 'differs';

export interface TemplatePlanEntry {
  entry: LedgerAccountTemplateEntry;
  state: TemplateEntryState;
  /** 已登的那个科目与模板不同时，不同在哪几格。 */
  differences: string[];
}

/** 模板上每个科目对着册看：没登的可采用；已登且一致的不用再登；已登而名称、类别、方向或上级不同的不动——册上的才是本公司的。 */
export function templatePlan(template: LedgerAccountTemplate, rows: readonly LedgerAccountRow[]): TemplatePlanEntry[] {
  return template.entries.map((entry) => {
    const existing = rows.find((row) => row.code === entry.code);
    if (!existing) return { entry, state: 'new', differences: [] };
    const differences = [
      existing.name !== entry.name ? `名称是「${existing.name}」` : '',
      existing.category !== entry.category ? '类别不同' : '',
      existing.direction !== entry.direction ? '余额方向不同' : '',
      (existing.parent ?? '') !== (entry.parent ?? '') ? '上级不同' : '',
    ].filter(Boolean);
    return { entry, state: differences.length === 0 ? 'present' : 'differs', differences };
  });
}

/** 勾选或取消一个模板科目：勾明细连带勾上没登的上级，取消上级连带取消它下面勾着的明细——上级不登，明细登不进去。 */
export function toggleTemplateEntry(plan: readonly TemplatePlanEntry[], selected: ReadonlySet<string>, code: string): Set<string> {
  const next = new Set(selected);
  const byCode = new Map(plan.map((item) => [item.entry.code, item]));
  if (next.has(code)) {
    const drop = (target: string) => {
      next.delete(target);
      for (const item of plan) if (item.entry.parent === target && next.has(item.entry.code)) drop(item.entry.code);
    };
    drop(code);
    return next;
  }
  let current: string | undefined = code;
  while (current) {
    const item = byCode.get(current);
    if (!item || item.state !== 'new') break;
    next.add(current);
    current = item.entry.parent;
  }
  return next;
}

export interface LedgerBatchResult {
  subject: string;
  answer: ApiResult<RegistrationResponseBody>;
}

/** 一笔科目登记的答复写成一句话。 */
export function ledgerAnswerText(answer: ApiResult<RegistrationResponseBody>): string {
  switch (answer.kind) {
    case 'outcome':
      switch (answer.body.outcome) {
        case 'REGISTERED':
          return '已登记';
        case 'ALREADY_REGISTERED':
          return '本来就是这样，没有变化';
        default:
          return `没有登记：${answer.body.cause ?? answer.body.outcome}`;
      }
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

export function ledgerBatchSummary(results: readonly LedgerBatchResult[]): { done: string[]; unchanged: string[]; failed: { subject: string; reason: string }[] } {
  const outcomeOf = (result: LedgerBatchResult) => (result.answer.kind === 'outcome' ? result.answer.body.outcome : '');
  return {
    done: results.filter((result) => outcomeOf(result) === 'REGISTERED').map((result) => result.subject),
    unchanged: results.filter((result) => outcomeOf(result) === 'ALREADY_REGISTERED').map((result) => result.subject),
    failed: results
      .filter((result) => !['REGISTERED', 'ALREADY_REGISTERED'].includes(outcomeOf(result)))
      .map((result) => ({ subject: result.subject, reason: ledgerAnswerText(result.answer) })),
  };
}

/** 给几个费用代码的同一头选同一个科目：一个码一笔，逐笔等答复。 */
export async function registerChargeCodeLedgerAccounts(
  codes: readonly string[],
  side: LedgerSide,
  account: string,
  onProgress?: (done: number) => void,
): Promise<LedgerBatchResult[]> {
  const results: LedgerBatchResult[] = [];
  for (const chargeCode of codes) {
    const answer = await registerSettlementParameter('charge-code-ledger-account', { pricingChargeCode: chargeCode, side, ledgerAccount: account });
    results.push({ subject: chargeCode, answer });
    onProgress?.(results.length);
  }
  return results;
}
