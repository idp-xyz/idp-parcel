// 「索赔范围与申请人」页的算法：每份客户合同能索赔哪几种，每家客户谁能替他提。两样都是一份一登，改哪份登哪份。纯函数，node:test 直接跑。
import type { CustomerContractRecord } from '../party/api';
import type { TreePlace } from '../party/WorkspaceTree';
import { versionInUse } from '../party/version-in-use';
import type { ClaimAuthorizationRecord, ClaimEligibilityRecord } from './catalogue-api';
import type { CustomerEntry } from './disclosure-rules';
import type { Held } from './rule-draft';

export interface ContractEntry {
  contract: string;
  /** 哪家客户账户的；合同早先的版本没写、规则上也没写的是空的。 */
  account: string;
  /** 业务范围，给人认这份合同是干什么的。 */
  scope: string;
  /** 有一版在用。 */
  live: boolean;
  /** 签了，还没到开始的日子。合同册没读到时说不准，不写。 */
  early: boolean;
  /** 每一版都用完了，或者合同册里没有它。 */
  over: boolean;
  endsAt?: string;
}
export function contractsOf(contracts: readonly CustomerContractRecord[] | null, records: readonly ClaimEligibilityRecord[], now: number): ContractEntry[] {
  const at = new Date(now);
  const groups = new Map<string, CustomerContractRecord[]>();
  for (const row of contracts ?? []) groups.set(row.objectId, [...(groups.get(row.objectId) ?? []), row]);
  const customerOf = new Map(records.map((record) => [record.contract, record.customer ?? '']));
  const found = [...groups].map(([contract, versions]): ContractEntry => {
    const sorted = [...versions].sort((a, b) => Date.parse(b.effectiveStartsAt) - Date.parse(a.effectiveStartsAt));
    const live = sorted.find((v) => versionInUse(v, at) && Date.parse(v.effectiveStartsAt) <= now);
    const shown = live ?? sorted[0];
    const waiting = sorted.some((v) => versionInUse(v, at) || Date.parse(v.effectiveStartsAt) > now);
    return { contract, account: shown.customerAccountId ?? sorted.find((v) => v.customerAccountId)?.customerAccountId ?? customerOf.get(contract) ?? '', scope: shown.scope, live: !!live, early: !live && waiting, over: !waiting, ...(shown.effectiveEndsAt ? { endsAt: shown.effectiveEndsAt } : {}) };
  });
  const known = new Set(groups.keys());
  for (const record of records) if (!known.has(record.contract)) found.push({ contract: record.contract, account: record.customer ?? '', scope: '', live: false, early: false, over: contracts !== null });
  return found.sort((a, b) => a.contract.localeCompare(b.contract, 'zh-CN', { numeric: true }));
}

/** 资格审核按合同连同客户账户去找：规则上写的客户和合同指名的对不上，等于没定，要重登一份。 */
export function scopesOf(records: readonly ClaimEligibilityRecord[], contracts: readonly ContractEntry[]): Map<string, readonly string[]> {
  const accountOf = new Map(contracts.map((entry) => [entry.contract, entry.account]));
  return new Map(records.filter((record) => !record.customer || record.customer === (accountOf.get(record.contract) || record.customer)).map((record) => [record.contract, record.coveredKinds]));
}
export const peopleOf = (records: readonly ClaimAuthorizationRecord[]): Map<string, readonly string[]> => new Map(records.map((record) => [record.customer, record.applicants]));
/** 次序不算改。 */
export const sameList = (one: readonly string[], other: readonly string[]) => one.length === other.length && [...one].sort().join('\n') === [...other].sort().join('\n');
/** 点一下：有就去掉，没有就加上。 */
export const toggled = (list: readonly string[] | undefined, each: string) => (list?.includes(each) ? list.filter((one) => one !== each) : [...(list ?? []), each]);
/** 用得最多的那一套，没设过的合同一下就能照它设。 */
export function usualScope(scopes: Held<readonly string[]>): readonly string[] {
  const times = new Map<string, number>();
  for (const kinds of scopes.values()) {
    const key = [...kinds].sort().join('\n');
    times.set(key, (times.get(key) ?? 0) + 1);
  }
  const best = [...times].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0]?.[0];
  return best ? best.split('\n') : [];
}
/** 能不能改：早先的后端一份只收一次，答复里也不带换下来的旧版。 */
export const revisable = (record: { earlier?: readonly unknown[] } | undefined) => !record || record.earlier !== undefined;

// ── 行 ──
export type ClaimRow = TreePlace & ({ kind: 'customer'; customer: CustomerEntry; contracts: number; wanting: number } | { kind: 'contract'; entry: ContractEntry; wanting: boolean });
export const clientKey = (account: string) => `client ${account}`;
export const contractKey = (contract: string) => `contract ${contract}`;

/** 有一版在用、还没定能索赔什么的合同。 */
export const unscoped = (contracts: readonly ContractEntry[], scopes: Held<readonly string[]>) => contracts.filter((c) => c.live && c.account && !scopes.has(c.contract));

export function claimRows(
  customers: readonly CustomerEntry[],
  contracts: readonly ContractEntry[],
  /** 照登好的算；`edited` 是改过还没登的几份，刚办好的还留在眼前。 */
  scopes: Held<readonly string[]>,
  edited: ReadonlySet<string>,
  textOf: { customer: (account: string) => string; contract: (entry: ContractEntry) => string },
  { phrase, task, ended }: { phrase: string; task: boolean; ended: boolean },
  turned: ReadonlySet<string>,
): ClaimRow[] {
  const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const want = new Set(unscoped(contracts, scopes).map((c) => c.contract));
  const byAccount = new Map<string, ContractEntry[]>();
  for (const entry of contracts) byAccount.set(entry.account, [...(byAccount.get(entry.account) ?? []), entry]);
  const listed = new Set(customers.map((c) => c.account));
  const strays = contracts.some((c) => !listed.has(c.account)) ? [...new Set(contracts.map((c) => c.account))].filter((account) => !listed.has(account)).map((account): CustomerEntry => ({ account, name: account || '合同没写是哪家客户的', title: account || '合同没写是哪家客户的', live: false, gone: '' })) : [];
  const groups = [...customers, ...strays].flatMap((customer) => {
    const own = `${customer.name}\n${customer.account}\n${textOf.customer(customer.account)}`;
    const mine = (byAccount.get(customer.account) ?? []).filter((entry) => {
      if (task) return want.has(entry.contract);
      if (words.length) return hit(`${own}\n${entry.contract}\n${entry.scope}\n${textOf.contract(entry)}`);
      return ended || !entry.over || edited.has(entry.contract);
    });
    const shown = task ? mine.length > 0 : words.length ? mine.length > 0 || hit(own) : ended || !customer.gone || mine.length > 0;
    return shown ? [{ customer, mine, wanting: mine.filter((entry) => want.has(entry.contract)).length }] : [];
  });
  groups.sort((a, b) => Number(b.wanting > 0) - Number(a.wanting > 0) || Number(!!a.customer.gone) - Number(!!b.customer.gone));
  return groups.flatMap(({ customer, mine, wanting }, i): ClaimRow[] => {
    const key = clientKey(customer.account);
    // 正筛着的都摊开：收起来的那几份就是要找的。
    const open = mine.length ? !!words.length || task || !turned.has(key) : undefined;
    return [
      { kind: 'customer', customer, contracts: mine.length, wanting, key, level: 0, position: i + 1, siblings: groups.length, last: i === groups.length - 1, guides: [], ...(open === undefined ? {} : { open }) },
      ...(open ? mine.map((entry, j): ClaimRow => ({ kind: 'contract', entry, wanting: want.has(entry.contract) && !edited.has(entry.contract), key: contractKey(entry.contract), level: 1, position: j + 1, siblings: mine.length, last: j === mine.length - 1, guides: [] })) : []),
    ];
  });
}
