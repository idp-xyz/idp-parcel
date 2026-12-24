// 「收付款核销」左边那棵树：一家往来单位下面摆着它的钱和它没结的单，钱往单上核。纯 TypeScript，node:test 直接测。
import { labelFor } from '../../vocabulary/status';
import { claimKindWord } from '../party/claim-deadline-terms';
import { dayText } from '../party/party-network';
import type { RecoveryMatterRecord } from '../visibility/case-api';
import type { AuditedPayableRecord, CustomerStatementRecord, ExternalFundsFactRecord, SettlementApplicationRecord } from './api';
import type { CompensationDecisionRecord } from './claim-compensation-api';
import { formatMoney } from './money';

/** 能核的几种单。贷项没有登记口，不在这页上办。 */
export type DocKind = 'STATEMENT' | 'PAYABLE' | 'CUSTOMER_COMPENSATION' | 'RECOVERY_ACKNOWLEDGEMENT';
export const docWords: Record<DocKind, string> = { STATEMENT: '对账单', PAYABLE: '应付', CUSTOMER_COMPENSATION: '赔付', RECOVERY_ACKNOWLEDGEMENT: '追偿' };

/** 一张还没结清的单。 */
export interface DocEntry {
  key: string;
  kind: DocKind;
  /** 登映射、核销时写的那个编号。 */
  ref: string;
  /** 给人看的号。 */
  title: string;
  note: string;
  party: string;
  entity: string;
  account: string;
  currency: string;
  total: bigint;
  done: bigint;
  /** 还差多少；退给客户的单是负数。 */
  left: bigint;
  at: string;
}
export interface AccountEntry {
  account: string;
  party: string;
  entity: string;
  currency: string;
}
/** 钱去了一处：一次没撤销的核销，或者认下了还没核的一条映射。 */
export type MoneyLine = { key: string; at: string } & ({ kind: 'applied'; application: SettlementApplicationRecord } | { kind: 'mapped'; mapping: string; targetKind: string; target: string; title: string });
export type MoneyTask = 'new' | 'fit' | 'over';
export interface MoneyEntry {
  key: string;
  fact: ExternalFundsFactRecord;
  /** 是谁的钱；还没认下来的是空串。 */
  party: string;
  /** 没核的那一截现在记在哪个客户账户上；不在一个账户上的是空串。 */
  account: string;
  left: bigint;
  /** 没有要再办的了。 */
  settled: boolean;
  /** 付的是税费，在「税费与扣货」里核对，没有单可核。 */
  duty: boolean;
  lines: MoneyLine[];
  task?: MoneyTask;
}
export interface PartyEntry {
  key: string;
  party: string;
  name: string;
  money: MoneyEntry[];
  docs: DocEntry[];
}
export interface FundsBook {
  parties: PartyEntry[];
  money: ReadonlyMap<string, MoneyEntry>;
  docs: ReadonlyMap<string, DocEntry>;
  accounts: readonly AccountEntry[];
  /** 往来单位、我方公司的名称；不在册的照写。 */
  nameOf: (id: string) => string;
}
export interface FundsSources {
  facts: readonly ExternalFundsFactRecord[];
  statements: readonly CustomerStatementRecord[];
  payables: readonly AuditedPayableRecord[];
  compensations: readonly CompensationDecisionRecord[];
  recoveries: readonly RecoveryMatterRecord[];
  accounts: readonly AccountEntry[];
  /** 编号 → 名称。 */
  names: ReadonlyMap<string, string>;
  /** 我方公司自己的那几个往来单位编号：付出去的钱付款人写的是自己，不是对方。 */
  own: ReadonlySet<string>;
  /** 核对过税费的那几笔流水。 */
  duties: ReadonlySet<string>;
}

export const moneyKey = (fact: string) => `money|${fact}`;
export const docKey = (kind: string, ref: string) => `doc|${kind}|${ref}`;
export const partyKey = (party: string) => `party|${party}`;
export const lineKey = (fact: string, id: string) => `line|${fact}|${id}`;

const minor = (text: string | undefined) => (text && /^-?\d+$/.test(text) ? BigInt(text) : 0n);
export const abs = (value: bigint) => (value < 0n ? -value : value);
export const least = (a: bigint, b: bigint) => (a < b ? a : b);
export const moneyText = (value: bigint, currency: string) => formatMoney(value.toString(), currency);

/** 一种钱核得到哪几种单，和 domain.FundsFactKind 的 Reaches 一张表；退给客户的只记到账上，不往对账单上核：那样会记反。 */
export const reaches: Record<string, readonly DocKind[]> = {
  RECEIPT_CONFIRMED: ['STATEMENT', 'RECOVERY_ACKNOWLEDGEMENT'],
  PAYMENT_CONFIRMED: ['PAYABLE', 'CUSTOMER_COMPENSATION', 'RECOVERY_ACKNOWLEDGEMENT'],
  FUNDS_RETURNED: ['PAYABLE'],
};
export const kindWords: Record<string, string> = { RECEIPT_CONFIRMED: '到账', PAYMENT_CONFIRMED: '付出', FUNDS_RETURNED: '退回', PAYMENT_FAILED: '付款没成' };

/** 按周期截的账期写的是截止日。 */
export const periodText = (period: string) => {
  const day = /^CYCLE\/(\d{4}-\d{2}-\d{2})$/.exec(period)?.[1];
  return day ? `截到 ${day}` : period;
};

const statementDoc = (row: CustomerStatementRecord): DocEntry => {
  const total = minor(row.totalAmount);
  const done = minor(row.receivedAmount);
  return { key: docKey('STATEMENT', row.statementNumber), kind: 'STATEMENT', ref: row.statementNumber, title: row.statementNumber, note: periodText(row.period), party: row.counterparty ?? '', entity: row.legalEntity ?? '', account: row.account, currency: row.currency, total, done, left: total - done, at: row.publishedAt };
};
export const payableDoc = (row: AuditedPayableRecord): DocEntry => {
  const total = minor(row.amount);
  const done = minor(row.paidAmount);
  return { key: docKey('PAYABLE', row.payable), kind: 'PAYABLE', ref: row.payable, title: row.documentNumber ?? row.supplierBillNumber ?? row.payable, note: row.documentNumber && row.supplierBillNumber ? `账单 ${row.supplierBillNumber}` : row.period, party: row.supplier, entity: row.legalEntity, account: row.account, currency: row.currency, total, done, left: total - done, at: row.auditedAt };
};
const compensationDoc = (row: CompensationDecisionRecord, party: string): DocEntry => {
  const total = minor(row.entryMinor);
  const done = minor(row.paidMinor);
  return { key: docKey('CUSTOMER_COMPENSATION', row.compensation), kind: 'CUSTOMER_COMPENSATION', ref: row.compensation, title: row.reference, note: `包裹 ${row.parcel}`, party, entity: row.legalEntity, account: row.account, currency: row.currency, total, done, left: total - done, at: row.decidedAt };
};
const recoveryDoc = (row: RecoveryMatterRecord): DocEntry[] => {
  if (!row.amount || row.acceptedMinor === undefined) return [];
  const total = minor(row.acceptedMinor);
  const done = minor(row.collectedMinor);
  return [{ key: docKey('RECOVERY_ACKNOWLEDGEMENT', row.matterId), kind: 'RECOVERY_ACKNOWLEDGEMENT', ref: row.matterId, title: row.parcel, note: claimKindWord(row.kind), party: row.counterparty, entity: row.legalEntity, account: '', currency: row.amount.currency, total, done, left: total - done, at: row.stageSince }];
};

/** 核到的那一处叫什么。 */
export function targetTitle(fact: ExternalFundsFactRecord, targetKind: string, target: string): string {
  const mapping = fact.mappings.find((each) => each.targetKind === targetKind && each.target === target);
  const word = docWords[targetKind as DocKind] ?? labelFor(targetKind, 'funds-target');
  return targetKind === 'COLLECTED_PRINCIPAL' ? word : `${word} ${mapping?.number ?? target}`;
}
export const standing = (fact: ExternalFundsFactRecord) => fact.applications.filter((application) => !application.reversedAt);
/** 要撤的是哪一次：核在作废的单上的那一次，或者只核过一次。说不准的由人挑。 */
export const undoFirst = (fact: ExternalFundsFactRecord): SettlementApplicationRecord | undefined => {
  const all = standing(fact);
  return all.find((each) => each.allocations?.some((part) => part.targetKind === 'STATEMENT' && fact.voidedStatements?.includes(part.target))) ?? (all.length === 1 ? all[0] : undefined);
};
/** 核到了哪几张单，一句话。 */
export function applicationTitle(fact: ExternalFundsFactRecord, application: SettlementApplicationRecord): string {
  const titles = (application.allocations ?? []).map((each) => targetTitle(fact, each.targetKind, each.target));
  if (!titles.length) return `核销 ${application.application}`;
  return titles.length > 2 ? `${titles.slice(0, 2).join('、')} 等 ${titles.length} 张` : titles.join('、');
}

function linesOf(fact: ExternalFundsFactRecord): MoneyLine[] {
  const applied = standing(fact);
  const used = new Set(applied.flatMap((application) => (application.allocations ?? []).map((each) => each.mapping)));
  return [
    ...applied.map((application): MoneyLine => ({ kind: 'applied', key: lineKey(fact.fact, application.application), at: application.appliedAt, application })),
    // 核过又撤掉的，映射还在；记在客户账上的那条映射自己就说了一件事。
    ...fact.mappings
      .filter((mapping) => !used.has(mapping.mapping))
      .map((mapping): MoneyLine => ({ kind: 'mapped', key: lineKey(fact.fact, mapping.mapping), at: mapping.mappedAt, mapping: mapping.mapping, targetKind: mapping.targetKind, target: mapping.target, title: targetTitle(fact, mapping.targetKind, mapping.target) })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.key.localeCompare(b.key));
}

function ownerOf(fact: ExternalFundsFactRecord, names: ReadonlyMap<string, string>, own: ReadonlySet<string>): string {
  const mapped = fact.mappings.find((mapping) => mapping.party)?.party;
  if (mapped) return mapped;
  const payer = fact.payer?.trim() ?? '';
  if (!payer || fact.kind === 'PAYMENT_CONFIRMED' || fact.kind === 'PAYMENT_FAILED') return '';
  const id = names.has(payer) ? payer : ([...names].filter(([, name]) => name === payer).length === 1 ? [...names].find(([, name]) => name === payer)![0] : '');
  return own.has(id) ? '' : id;
}
/** 没核的那一截记在哪个客户账户上：映射说了的照映射；认的是对账单的，照那张单的账户，那张单不在手上的看这家同币种是不是只有一户。 */
function accountOf(fact: ExternalFundsFactRecord, party: string, docs: ReadonlyMap<string, DocEntry>, accounts: readonly AccountEntry[]): string {
  if (fact.customerScopes !== 1) return '';
  const direct = fact.mappings.find((mapping) => mapping.targetKind === 'ACCOUNT')?.target;
  if (direct) return direct;
  const statement = fact.mappings.map((mapping) => docs.get(docKey('STATEMENT', mapping.target))?.account).find(Boolean);
  if (statement) return statement;
  const mine = accounts.filter((each) => each.party === party && each.currency === fact.currency);
  return mine.length === 1 ? mine[0].account : '';
}

export function fundsBook({ facts, statements, payables, compensations, recoveries, accounts, names, own, duties }: FundsSources): FundsBook {
  const holder = new Map(accounts.map((each) => [each.account, each.party]));
  const all = [
    ...statements.filter((row) => !row.voidedAt).map(statementDoc),
    ...payables.map(payableDoc),
    ...compensations.filter((row) => !row.supersededBy).map((row) => compensationDoc(row, holder.get(row.account) ?? '')),
    ...recoveries.flatMap(recoveryDoc),
  ].filter((doc) => doc.left !== 0n);
  const docs = new Map(all.map((doc) => [doc.key, doc]));
  const money = new Map<string, MoneyEntry>();
  for (const fact of facts) {
    const key = moneyKey(fact.fact);
    if (money.has(key)) continue;
    const party = ownerOf(fact, names, own);
    const left = minor(fact.unappliedAmount);
    const duty = duties.has(fact.fact) && !fact.mappings.length;
    const account = accountOf(fact, party, docs, accounts);
    const settled = duty || !!fact.settled;
    const entry: MoneyEntry = { key, fact, party, account, left, settled, duty, lines: linesOf(fact) };
    if (left < 0n || fact.voidedStatements?.length) entry.task = 'over';
    else if (!settled && fact.kind === 'RECEIPT_CONFIRMED' && fact.customerScopes === 1) {
      if (all.some((doc) => doc.kind === 'STATEMENT' && doc.left > 0n && doc.currency === fact.currency && doc.account === account)) entry.task = 'fit';
    } else if (!settled) entry.task = 'new';
    money.set(key, entry);
  }
  const nameOf = (id: string) => names.get(id) ?? id;
  const parties = new Map<string, PartyEntry>();
  const at = (party: string) => {
    let entry = parties.get(party);
    if (!entry) parties.set(party, (entry = { key: partyKey(party), party, name: party ? nameOf(party) : '还不知道是谁的', money: [], docs: [] }));
    return entry;
  };
  for (const entry of money.values()) at(entry.party).money.push(entry);
  for (const doc of docs.values()) at(doc.party).docs.push(doc);
  const byTime = (a: string, b: string) => Date.parse(a) - Date.parse(b);
  for (const entry of parties.values()) {
    entry.money.sort((a, b) => Number(a.settled) - Number(b.settled) || byTime(b.fact.occurredAt, a.fact.occurredAt) || a.key.localeCompare(b.key));
    entry.docs.sort((a, b) => kindOrder(a.kind) - kindOrder(b.kind) || byTime(a.at, b.at) || a.key.localeCompare(b.key));
  }
  const rank = (entry: PartyEntry) => (!entry.party ? 0 : entry.money.some((each) => each.task) ? 1 : entry.docs.length ? 2 : 3);
  return { parties: [...parties.values()].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true })), money, docs, accounts, nameOf };
}
const kindOrder = (kind: DocKind) => (Object.keys(docWords) as DocKind[]).indexOf(kind);

// ── 摆成一行行 ──
interface Place {
  key: string;
  level: number;
  position: number;
  siblings: number;
  last: boolean;
  guides: boolean[];
  open?: boolean;
}
export type FundsRow = Place & ({ kind: 'party'; party: PartyEntry } | { kind: 'money'; party: PartyEntry; money: MoneyEntry } | { kind: 'doc'; party: PartyEntry; doc: DocEntry } | { kind: 'line'; party: PartyEntry; money: MoneyEntry; line: MoneyLine });

export const taskCount = (book: FundsBook, task: MoneyTask) => [...book.money.values()].filter((each) => each.task === task).length;
/** 金额带不带千分位都搜得到：财务常照回单上的数找。 */
const amounts = (value: bigint, currency: string) => {
  const text = moneyText(abs(value), currency);
  return `${text}\n${text.replace(/,/g, '')}`;
};
const moneyWords = ({ fact, left, lines }: MoneyEntry) =>
  [fact.fact, fact.source, fact.payer, kindWords[fact.kind], amounts(minor(fact.amount), fact.currency), amounts(left, fact.currency), dayText(fact.occurredAt), ...lines.map((line) => (line.kind === 'applied' ? `${applicationTitle(fact, line.application)}\n${line.application.application}` : `${line.title}\n${line.mapping}`))].filter(Boolean).join('\n');
const docText = (doc: DocEntry) => [docWords[doc.kind], doc.title, doc.ref, doc.note, doc.account, amounts(doc.total, doc.currency), amounts(doc.left, doc.currency)].join('\n');

/** `turned` 里是和起头样子相反的那几行：往来单位起头展开，一笔钱核到的各处起头收着。 */
export function fundsRows(book: FundsBook, { phrase, task, ended }: { phrase: string; task: MoneyTask | ''; ended: boolean }, turned: ReadonlySet<string>): FundsRow[] {
  const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const has = (text: string) => {
    const low = text.toLowerCase();
    return words.every((word) => low.includes(word));
  };
  const kept = book.parties.flatMap((party) => {
    const own = `${party.name}\n${party.party}`;
    const all = has(own);
    const money = party.money.filter((each) => (task ? each.task === task : words.length || ended || !each.settled || each.left < 0n) && (all || has(`${own}\n${moneyWords(each)}`)));
    // 挑出要核的钱时，它核得到的单也留着：核的时候两样要对着看。
    const docs = party.docs.filter((doc) => (task ? party.party !== '' && money.some((each) => each.fact.currency === doc.currency && reaches[each.fact.kind]?.includes(doc.kind)) : all || has(`${own}\n${docText(doc)}`)));
    return money.length || docs.length ? [{ party, money, docs }] : [];
  });
  return kept.flatMap(({ party, money, docs }, i): FundsRow[] => {
    const open = !!words.length || !turned.has(party.key);
    const rows: FundsRow[] = [{ kind: 'party', party, key: party.key, level: 0, position: i + 1, siblings: kept.length, last: i === kept.length - 1, guides: [], open }];
    if (!open) return rows;
    const count = money.length + docs.length;
    money.forEach((each, j) => {
      const last = j === count - 1;
      const unfolded = each.lines.length ? turned.has(each.key) : undefined;
      rows.push({ kind: 'money', party, money: each, key: each.key, level: 1, position: j + 1, siblings: count, last, guides: [], open: unfolded });
      if (unfolded) each.lines.forEach((line, k) => rows.push({ kind: 'line', party, money: each, line, key: line.key, level: 2, position: k + 1, siblings: each.lines.length, last: k === each.lines.length - 1, guides: [!last] }));
    });
    docs.forEach((doc, j) => rows.push({ kind: 'doc', party, doc, key: doc.key, level: 1, position: money.length + j + 1, siblings: count, last: money.length + j === count - 1, guides: [] }));
    return rows;
  });
}

export interface Words {
  text: string;
  tone: 'warn' | 'quiet' | '';
}
/** 一笔钱现在怎么样。 */
export function moneyState(money: MoneyEntry): Words {
  const { fact, left } = money;
  const text = moneyText(abs(left), fact.currency);
  if (fact.kind === 'PAYMENT_FAILED') return { text: '没有钱动过，不用核', tone: 'quiet' };
  if (money.duty) return { text: '付的是税费，在「税费与扣货」核对过', tone: 'quiet' };
  if (left < 0n) return { text: `核多了 ${text}，要撤掉核多的`, tone: 'warn' };
  if (fact.voidedStatements?.length) return { text: `核到的单作废了，撤掉再核到新单上：对账单 ${fact.voidedStatements.join('、')}`, tone: 'warn' };
  if (fact.mappings.some((mapping) => mapping.targetKind === 'COLLECTED_PRINCIPAL')) return { text: '代收的货款，替客户保管', tone: 'quiet' };
  if (fact.kind === 'FUNDS_RETURNED' && money.settled && left > 0n) return { text: `退给客户，已从 ${money.account || '它的账户'} 扣掉`, tone: 'quiet' };
  if (left === 0n) return { text: '核完了', tone: 'quiet' };
  if (fact.kind === 'FUNDS_RETURNED' && fact.customerScopes > 1) return { text: '几个账户都扣着，到「其他登法」分清', tone: 'warn' };
  if (fact.kind === 'FUNDS_RETURNED' && fact.mappings.some((mapping) => mapping.targetKind === 'ACCOUNT')) return { text: '记到的账户不是这个币种，没有扣到', tone: 'warn' };
  if (fact.kind === 'RECEIPT_CONFIRMED' && fact.customerScopes === 1) return { text: `${money.task === 'fit' ? '能抵没结的对账单，' : ''}${money.account ? `记在 ${money.account} 账上` : '记在客户账上'}`, tone: money.task === 'fit' ? 'warn' : '' };
  if (fact.kind === 'RECEIPT_CONFIRMED' && fact.customerScopes > 1) return { text: '没核的还没分给哪个账户', tone: 'warn' };
  if (!fact.mappings.length) return { text: fact.kind === 'PAYMENT_CONFIRMED' ? '还没说付的是什么' : fact.kind === 'FUNDS_RETURNED' ? '还没说是哪边的退款' : '还没说收的是什么', tone: 'warn' };
  return { text: standing(fact).length ? '还剩一截没核' : '认下了，还没核', tone: 'warn' };
}
export function docState(doc: DocEntry): Words {
  if (doc.left < 0n) return { text: '要退给客户，和别的单一起抵', tone: '' };
  if (doc.done > 0n) return { text: `${doc.kind === 'STATEMENT' || doc.kind === 'RECOVERY_ACKNOWLEDGEMENT' ? '收过' : '付过'} ${moneyText(doc.done, doc.currency)}`, tone: '' };
  return { text: { STATEMENT: '等客户付款', PAYABLE: '等付给供应商', CUSTOMER_COMPENSATION: '等赔给客户', RECOVERY_ACKNOWLEDGEMENT: '等对方付来' }[doc.kind], tone: 'quiet' };
}
/** 退给客户的那几张单一共多少；不和要收的加减在一起，抵不抵由人定。 */
export const refunds = (docs: readonly DocEntry[]) => sums(docs.filter((doc) => doc.left < 0n).map((doc) => ({ left: -doc.left, currency: doc.currency })));
/** 同一币种加到一起，几种币种各写各的。 */
export function sums(entries: readonly { left: bigint; currency: string }[]): string {
  const totals = new Map<string, bigint>();
  for (const { left, currency } of entries) totals.set(currency, (totals.get(currency) ?? 0n) + left);
  return [...totals].filter(([, total]) => total !== 0n).map(([currency, total]) => moneyText(total, currency)).join('、');
}
