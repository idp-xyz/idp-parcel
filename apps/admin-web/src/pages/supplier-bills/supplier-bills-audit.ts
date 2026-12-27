// 账单的一行、一段争议怎么定（纯函数，node:test 直接跑）：最多能付多少、有哪几种现成的办法、各占这一行的哪一段。
//
// 上限有两道：这一行对上的金额，和所对那笔成本还没被各张账单用掉的部分。服务端照样判，这里先说出来，免得人按下去才知道。

import type { SupplierBillLineDecisionRecord, SupplierBillLineRecord } from '../settlement/api';
import { formatMoney, minorOfMajor } from '../settlement/money';
import { openDisputes, passHeadroom, totalOf, undecidedRanges, type AuditVerdict, type MinorRange, type RangedAuditPayload } from '../settlement/supplier-bill-audit';
import { costChange, lineDiff } from './supplier-bills-words';

export interface AuditItem {
  key: string;
  line: SupplierBillLineRecord;
  /** 再审的是哪一段争议；直接审的没有。 */
  dispute?: SupplierBillLineDecisionRecord;
  /** 还没定的那几段。 */
  free: readonly MinorRange[];
  /** 还没定的一共多少。 */
  open: bigint;
  /** 其中最多能付多少。 */
  room: bigint;
}
/** 点下去的人在这一行上能定什么：付与不付要是登记的审核人；超过升级金额的行，付要是再批的人；挂争议不限。 */
export interface Powers {
  pass: boolean;
  reject: boolean;
  dispute: boolean;
}
/** 登录的是审核人、是再批的人，还是都不是。一家的审核人与再批的人不会是同一位。 */
export type Judge = 'auditor' | 'approver' | null;
export const judgeOf = ({ auditor, escalationApprover }: { auditor?: string; escalationApprover?: string }, me: string | null): Judge => (!me ? null : me === auditor ? 'auditor' : me === escalationApprover ? 'approver' : null);
export function powersOn({ mustEscalate }: Pick<SupplierBillLineRecord, 'mustEscalate'>, judge: Judge, dispute: boolean): Powers {
  if (judge === 'approver') return { pass: mustEscalate, reject: mustEscalate, dispute };
  return { pass: judge === 'auditor' && !mustEscalate, reject: judge === 'auditor', dispute };
}

const least = (...values: readonly bigint[]) => values.reduce((low, each) => (each < low ? each : low));
function roomOn(line: SupplierBillLineRecord, open: bigint): bigint {
  const headroom = passHeadroom(line.matchedAmount, line.decisions);
  if (!line.cost) return least(open, headroom);
  if (line.cost.withdrawn) return 0n;
  const left = BigInt(line.cost.amount) - BigInt(line.cost.passedAmount);
  return left <= 0n ? 0n : least(open, headroom, left);
}
/** 还有没定的金额的各行。 */
export const itemsToAudit = (lines: readonly SupplierBillLineRecord[]): AuditItem[] =>
  lines.flatMap((line) => {
    const free = undecidedRanges(line.claimedAmount, line.decisions);
    const open = totalOf(free);
    return open > 0n ? [{ key: line.line, line, free, open, room: roomOn(line, open) }] : [];
  });
/** 还没核实完的各段争议；一行可以有几段。 */
export const itemsToResolve = (lines: readonly SupplierBillLineRecord[]): AuditItem[] =>
  lines.flatMap((line) =>
    openDisputes(line.decisions).map(({ dispute, open: free }) => {
      const open = totalOf(free);
      return { key: dispute.decision, line, dispute: line.decisions.find(({ decision }) => decision === dispute.decision), free, open, room: roomOn(line, open) };
    }),
  );
/** 不用一行行看的：和我们算的一样，还没定的都付得了。 */
export const plain = ({ line, dispute, open, room }: AuditItem, currency: string): boolean => !dispute && line.classification === 'MATCHED' && open === room && !costChange(line, currency);

export type AuditChoice = 'pass' | 'passDispute' | 'passReject' | 'dispute' | 'reject' | 'split';
export interface AuditOption {
  value: AuditChoice;
  first: string;
  second: string;
}
export interface AuditParts {
  pass: bigint;
  dispute: bigint;
  reject: bigint;
}
const nothing: AuditParts = { pass: 0n, dispute: 0n, reject: 0n };

export function choicesFor({ open, room, dispute: resolving }: Pick<AuditItem, 'open' | 'room' | 'dispute'>, { pass, reject, dispute }: Powers, currency: string): AuditOption[] {
  const show = (minor: bigint) => formatMoney(minor.toString(), currency);
  const rest = open - room;
  const options: (AuditOption | false)[] = [
    pass && room > 0n && rest === 0n && { value: 'pass', first: `付 ${show(open)}`, second: resolving ? '供应商说得对，争议解除，形成应付' : '形成应付' },
    pass && room > 0n && rest > 0n && !resolving && dispute && { value: 'passDispute', first: `付 ${show(room)}，其余 ${show(rest)} 争议`, second: '该付的先付，多收的挂起来和供应商核实' },
    pass && reject && room > 0n && rest > 0n && { value: 'passReject', first: `付 ${show(room)}，其余 ${show(rest)} 拒绝`, second: '多收的不付；供应商还要收，得另开追加账单' },
    !resolving && dispute && { value: 'dispute', first: `${room > 0n ? '整笔' : ''}争议 ${show(open)}`, second: '先不付，等和供应商核实' },
    reject && { value: 'reject', first: `${room > 0n ? '整笔' : ''}拒绝 ${show(open)}`, second: '不付，定了不能改；供应商还要收，得另开追加账单' },
    pass && reject && open > 1n && room > 0n && { value: 'split', first: '自己分', second: '付多少、争多少、拒多少，分开填' },
  ];
  return options.filter((each): each is AuditOption => !!each);
}

export type TypedParts = Readonly<Record<keyof AuditParts, string>>;
export const noParts: TypedParts = { pass: '', dispute: '', reject: '' };
/** 照选的办法，三样各多少；自己分的填不成数时是空。 */
export function partsOf(choice: AuditChoice, { open, room }: Pick<AuditItem, 'open' | 'room'>, typed: TypedParts, scale: number | undefined): AuditParts | null {
  switch (choice) {
    case 'pass':
      return { ...nothing, pass: open };
    case 'passDispute':
      return { ...nothing, pass: room, dispute: open - room };
    case 'passReject':
      return { ...nothing, pass: room, reject: open - room };
    case 'dispute':
      return { ...nothing, dispute: open };
    case 'reject':
      return { ...nothing, reject: open };
    default: {
      const read = (text: string) => (text.trim() === '' ? 0n : scale === undefined ? null : minorOfMajor(text, scale));
      const [pass, dispute, reject] = [read(typed.pass), read(typed.dispute), read(typed.reject)];
      return pass === null || dispute === null || reject === null ? null : { pass, dispute, reject };
    }
  }
}
/** 自己分的对不对；剩下没分到的留着以后审。 */
export function splitIssue(parts: AuditParts | null, { open, room, dispute }: Pick<AuditItem, 'open' | 'room' | 'dispute'>, currency: string): string | undefined {
  if (!parts) return '照账单写金额，例如 12.34';
  const show = (minor: bigint) => formatMoney(minor.toString(), currency);
  const sum = parts.pass + parts.dispute + parts.reject;
  if (sum === 0n) return '至少填一样';
  if (sum > open) return `一共 ${show(sum)}，超过了还没定的 ${show(open)}`;
  if (parts.pass > room) return `最多能付 ${show(room)}，多出来的只能争议或拒绝`;
  return dispute && parts.dispute > 0n ? '争着的这一段只能定付还是不付' : undefined;
}

export interface Segment {
  verdict: AuditVerdict;
  range: MinorRange;
}
/** 三样依次排进还没定的几段里；一处放不下就分着放。 */
export function segmentsOf(free: readonly MinorRange[], { pass, dispute, reject }: AuditParts): Segment[] {
  const left = free.map((range) => ({ ...range }));
  const segments: Segment[] = [];
  for (const [verdict, amount] of [['PASSED', pass], ['DISPUTED', dispute], ['REJECTED', reject]] as const) {
    let need = amount;
    while (need > 0n) {
      const slot = left.find(({ from, to }) => to - from >= need) ?? left.find(({ from, to }) => to > from);
      if (!slot) return segments;
      const take = least(need, slot.to - slot.from);
      segments.push({ verdict, range: { from: slot.from, to: slot.from + take } });
      slot.from += take;
      need -= take;
    }
  }
  return segments;
}
/** 不付的那一段为什么不付：照册上的几样先写好，人可以改。 */
export function whyNot({ line, room, open }: Pick<AuditItem, 'line' | 'room' | 'open'>, currency: string): string {
  if (line.classification === 'DUPLICATE_BILLING' || line.classification === 'NO_MATCHING_OCCURRENCE') return line.basis ?? lineDiff(line, currency);
  const change = costChange(line, currency);
  if (line.classification !== 'MATCHED') return `账单收 ${formatMoney(line.claimedAmount, currency)}，${lineDiff(line, currency)}${change ? `；${change}` : ''}`;
  return room < open ? change : '';
}
export const needsWhy = ({ dispute }: Pick<AuditItem, 'dispute'>, parts: AuditParts | null): boolean => !!dispute || !parts || parts.dispute > 0n || parts.reject > 0n;

/** 一行定下来的几段，一段一份决定；`idOf` 给每一段它自己的标识，没等到答复再按一次落回同一份。 */
export function auditPayloads({ claim, version }: { claim: string; version: string }, { line, dispute, free }: Pick<AuditItem, 'line' | 'dispute' | 'free'>, parts: AuditParts, why: string, idOf: (slot: string) => string): RangedAuditPayload[] {
  return segmentsOf(free, parts).map(({ verdict, range }) => {
    const basis = verdict === 'PASSED' && !dispute ? '' : why.trim();
    const what = { claim, version, line: line.line, verdict, rangeFrom: range.from.toString(), rangeTo: range.to.toString(), ...(basis ? { basis } : {}), ...(dispute ? { resolvesDispute: dispute.decision } : {}) };
    return { ...what, decision: idOf(JSON.stringify(what)) };
  });
}
