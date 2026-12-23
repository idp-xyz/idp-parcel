// 把清关单、海关核定的税费、付款事项与核对、两种扣货按报关批次摆到一起：这一批要不要付税、谁付、付清没有，被谁扣着、拦哪几步。
// 判法照服务端放行检查（ports.DutyPaymentStanding）：逐笔看税费，更正过的换成新的那一份，「不用付」只管在它之前说出来的。
// 纯函数，取数在 use-duty-book.ts。
import type {
  CustomsCaseBody,
  DeclarationUnitBody,
  DutyCollaborationRecord,
  DutyPaymentGateRuleRecord,
  DutyVerificationRecord,
  ExternalResultBody,
  GateConditionCatalogueRecord,
  InternalRestrictionRecord,
  PayerRequirementRecord,
  RegulatoryRestrictionRecord,
} from './api';
import { everyBatch, guardedSteps, stepsOf, type Direction, type GuardedStep } from './customs-book';

export interface DutyRecords {
  cases: readonly CustomsCaseBody[];
  /** 核定税费、过程决定、处置决定、放行结果这四层。 */
  results: readonly ExternalResultBody[];
  collaborations: readonly DutyCollaborationRecord[];
  verifications: readonly DutyVerificationRecord[];
  gates: readonly GateConditionCatalogueRecord[];
  rules: readonly DutyPaymentGateRuleRecord[];
  /** 没读到是空：扣没扣着说不准，不当成没扣。 */
  regulatory?: readonly RegulatoryRestrictionRecord[];
  internal?: readonly InternalRestrictionRecord[];
  payers?: readonly PayerRequirementRecord[];
}

/** 没定谁付、还没对上付款、付了没付够、那笔钱说不准、付清了、说过不用付。 */
export type DutyState = 'unassigned' | 'unpaid' | 'short' | 'doubt' | 'paid' | 'waived';
export interface DutyEntry {
  /** 海关那一份核定的标识；整批「不用付」那一条是空串。 */
  duty: string;
  state: DutyState;
  /** 海关核定的那一份；登付款事项的人自己写的税单号对不上时没有。 */
  result?: ExternalResultBody;
  /** 定过谁付的那一份。 */
  told?: DutyCollaborationRecord;
  /** 免掉这一笔的那一份「不用付」：只说这一笔的，或者说整批的。 */
  waiver?: DutyCollaborationRecord;
  /** 这一笔单独登过「不用付」，后来又定了谁付，那一份不管用了；同一笔不能再登第二份。 */
  spent?: boolean;
  /** 更正以前那一份定过谁付：给新的这份照着填。 */
  before?: DutyCollaborationRecord;
  /** 新的在前。 */
  checks: DutyVerificationRecord[];
}
export interface HoldItem {
  scope: string;
  step: GuardedStep;
  /** 来源自己还没说准要不要拦：货走到这一步同样停住。 */
  unsure?: 'UNCONFIRMED' | 'CONFLICTING';
  /** 摆在某一批底下时，这一项扣住了这一批里的哪几件。 */
  pieces?: readonly string[];
}
/** 摆在某一批底下时只留和它有关的几项；整条在 DutyBook.holds 里。 */
export interface HoldEntry {
  key: string;
  by: 'customs' | 'own';
  id: string;
  since: string;
  /** 登的时候拦的。 */
  items: HoldItem[];
  /** 此刻还拦着的。 */
  open: HoldItem[];
  regulatory?: RegulatoryRestrictionRecord;
  internal?: InternalRestrictionRecord;
  /** 海关扣货依据的那一条决定。 */
  decision?: ExternalResultBody;
  /** 同一条还扣着别的批次里的几项。 */
  elsewhere?: number;
  /** 扣的是同一件货所在的另一批，这一批只是跟着走不了：格子里照写扣着，要办的只算在扣的那一批上。 */
  aside?: boolean;
}
export type DutyTask = 'hold' | 'rule' | 'say' | 'assign' | 'pay';
export const dutyTasks: readonly DutyTask[] = ['hold', 'rule', 'say', 'assign', 'pay'];
export interface StepStop {
  step: GuardedStep;
  held: boolean;
  /** 只扣着其中几件。 */
  some?: number;
  tax: boolean;
  /** 登了放行检查、没登要不要等税费付清：服务端不当成不用等，货照样停住。是这一批另登的，还是这种清关方式的。 */
  unset?: 'batch' | 'procedure';
}
export interface BatchEntry {
  /** 报关批次号；还没进批次的包裹就是包裹号。 */
  key: string;
  kind: 'batch' | 'loose';
  case?: CustomsCaseBody;
  unit?: DeclarationUnitBody;
  direction?: Direction;
  procedure: string;
  waybill: string;
  parcels: string[];
  /** 没被别的批次换掉，还能往上登。 */
  live: boolean;
  /** 清关单还没关。放行以后多半就关了，货还没派送：关了的照样会被税费和扣货拦住。 */
  open: boolean;
  duties: DutyEntry[];
  holds: HoldEntry[];
  /** 过程决定与处置决定，新的在前。 */
  decisions: ExternalResultBody[];
  releases: ExternalResultBody[];
  /** 海关下了决定，没人照它扣过货，后来也没有全部放行。是不是要扣得人读原文，所以只摆出来，不算要办的。 */
  unheld: ExternalResultBody[];
  /** 其中两份对不上的：弄清哪一份作数以前，哪一份都不能拿来扣、拿来放。 */
  torn: ReadonlySet<string>;
  /** 等税费付清才放的那几步。 */
  taxed: GuardedStep[];
  stops: StepStop[];
  tasks: DutyTask[];
}
export interface DutyBook {
  batches: BatchEntry[];
  byKey: Map<string, BatchEntry>;
  /** 包裹现在归哪一批。 */
  homes: Map<string, string>;
  holds: Map<string, HoldEntry>;
  records: DutyRecords;
}

const grouped = <Row,>(rows: readonly Row[], keyOf: (row: Row) => string): Map<string, Row[]> => {
  const found = new Map<string, Row[]>();
  for (const row of rows) {
    const held = found.get(keyOf(row));
    if (held) held.push(row);
    else found.set(keyOf(row), [row]);
  }
  return found;
};
const time = (at: string | undefined) => Date.parse(at ?? '') || 0;
const newest = <Row,>(rows: readonly Row[], at: (row: Row) => string | undefined) => [...rows].sort((a, b) => time(at(b)) - time(at(a)));
const inOrder = (items: readonly HoldItem[]) => [...items].sort((a, b) => guardedSteps.indexOf(a.step) - guardedSteps.indexOf(b.step) || a.scope.localeCompare(b.scope));
const stepOf = (code: string) => guardedSteps.find((step) => step === code);
/** 摆在一批底下的这几项，一共扣住了它的几件。 */
export const piecesOf = (items: readonly HoldItem[]) => new Set(items.flatMap((item) => item.pieces ?? [item.scope])).size;
/** 关务义务写成「义务名/运单号」。 */
export const waybillOf = (entry: Pick<CustomsCaseBody, 'obligation'>) => {
  const cut = entry.obligation.lastIndexOf('/');
  return cut < 0 ? '' : entry.obligation.slice(cut + 1);
};

/**
 * 一条海关结果能不能拿来当依据：`gone` 被海关改掉了，`torn` 和另一份对不上，空串是能。对不上的两份里只有后到的带标记，另一份照同一版
 * 申报、同一层、同一批找出来；带标记的那份被改掉了，或者说的是同一句话，就不算对不上。放行看的是种类，措辞相同也可能两样。
 */
export function standingOf(results: readonly ExternalResultBody[]): (row: ExternalResultBody) => 'gone' | 'torn' | '' {
  const at = (row: ExternalResultBody) => JSON.stringify([row.submissionVersion, row.layer, row.scope]);
  const gone = new Set(results.flatMap((row) => (row.correctsSource && row.correctionInForce ? [row.correctsSource] : [])));
  const marked = grouped(results.filter((row) => row.layerConflict && !gone.has(row.source)), at);
  return (row) => {
    if (gone.has(row.source)) return 'gone';
    const against = (marked.get(at(row)) ?? []).some((other) => other.source !== row.source && (row.layer === 'RELEASE_RESULT' || other.rawSemantics !== row.rawSemantics));
    return row.layerConflict || against ? 'torn' : '';
  };
}

/** 一笔付款核对说的是哪一种；没有规则管着时，付清就是全付了、没少付、钱作数。 */
export function checkState(check: Pick<DutyVerificationRecord, 'coverage' | 'delta' | 'validity'> | undefined): DutyState {
  if (!check) return 'unpaid';
  if (check.validity !== 'VALID' || check.delta === 'PENDING') return 'doubt';
  return check.coverage === 'COVERED' && check.delta !== 'SHORT' ? 'paid' : 'short';
}
const accepted = (check: DutyVerificationRecord | undefined, rule: DutyPaymentGateRuleRecord) =>
  !!check && rule.acceptCoverage.includes(check.coverage) && rule.acceptDelta.includes(check.delta) && rule.acceptValidity.includes(check.validity);

function dutiesOf(results: readonly ExternalResultBody[], collaborations: readonly DutyCollaborationRecord[], verifications: ReadonlyMap<string, DutyVerificationRecord[]>, newer: ReadonlyMap<string, ExternalResultBody>, bySource: ReadonlyMap<string, ExternalResultBody>): DutyEntry[] {
  const told = new Map(collaborations.flatMap((row) => (row.duty && row.kind === 'ASSESSED_DUTY' ? [[row.duty, row] as const] : [])));
  const waivers = new Map(collaborations.flatMap((row) => (row.kind === 'EXPLICITLY_NOT_REQUIRED' ? [[row.duty ?? '', row] as const] : [])));
  const whole = waivers.get('');
  const assessed = new Map(results.filter((row) => row.layer === 'ASSESSED_DUTY').map((row) => [row.source, row]));
  // 每一笔换到最新的那一份，记着这一笔最近一次是什么时候说出来的。
  const owed = new Map<string, { since: number; before?: DutyCollaborationRecord }>();
  for (const start of new Set([...told.keys(), ...assessed.keys()])) {
    let duty = start;
    let since = Math.max(time(told.get(start)?.formedAt), time(assessed.get(start)?.recordedAt));
    let before: DutyCollaborationRecord | undefined;
    const seen = new Set([duty]);
    for (let next = newer.get(duty); next && !seen.has(next.source); next = newer.get(duty)) {
      before = told.get(duty) ?? before;
      duty = next.source;
      seen.add(duty);
      since = Math.max(since, time(next.recordedAt));
    }
    const held = owed.get(duty);
    owed.set(duty, { since: Math.max(since, held?.since ?? 0), before: before ?? held?.before });
  }
  const entries = [...owed].map(([duty, { since, before }]): DutyEntry => {
    const checks = verifications.get(duty) ?? [];
    const own = told.get(duty);
    const waiver = [waivers.get(duty), whole].find((row) => row && since <= time(row.formedAt));
    const state: DutyState = waiver ? 'waived' : own ? checkState(checks[0]) : 'unassigned';
    return { duty, state, result: bySource.get(duty), told: own, waiver, spent: !waiver && waivers.has(duty), before: own ? undefined : before, checks };
  });
  // 整批的自己占一行；只说一笔而那一笔册上找不到的也摆出来，服务端照样认它「不用付」。
  for (const [duty, row] of waivers) if (!duty || (!owed.has(duty) && !newer.has(duty))) entries.push({ duty, state: 'waived', waiver: row, checks: [] });
  return entries.sort((a, b) => Number(!a.duty) - Number(!b.duty) || time(a.result?.recordedAt) - time(b.result?.recordedAt) || a.duty.localeCompare(b.duty));
}

function internalHold(row: InternalRestrictionRecord): HoldEntry {
  const same = (a: { scope: string; action: string }, b: { scope: string; action: string }) => a.scope === b.scope && a.action === b.action;
  const items: HoldItem[] = [];
  const open: HoldItem[] = [];
  for (const cover of row.coverage) {
    const step = stepOf(cover.action);
    if (!step) continue;
    const said = row.decisions.filter((decision) => decision.covers.some((one) => same(one, cover)));
    const unsure = cover.standing === 'UNCONFIRMED' || cover.standing === 'CONFLICTING' ? cover.standing : undefined;
    items.push({ scope: cover.scope, step, unsure });
    if (said.some((decision) => decision.kind === 'RELEASE')) continue;
    open.push({ scope: cover.scope, step, unsure: said.some((decision) => decision.kind === 'CONFIRM') ? undefined : unsure });
  }
  return { key: `own:${row.restriction}`, by: 'own', id: row.restriction, since: row.startedAt, items: inOrder(items), open: inOrder(open), internal: row };
}
function customsHold(row: RegulatoryRestrictionRecord, results: ReadonlyMap<string, ExternalResultBody>): HoldEntry {
  const items = inOrder(
    row.constrains.flatMap((code) => {
      const step = stepOf(code);
      return step ? [{ scope: row.scope, step }] : [];
    }),
  );
  return { key: `customs:${row.restriction}`, by: 'customs', id: row.restriction, since: row.effectiveAt, items, open: row.releasedAt ? [] : items, regulatory: row, decision: results.get(row.decision) };
}

export function dutyBookOf(records: DutyRecords): DutyBook {
  const gates = new Map(records.gates.map((gate) => [JSON.stringify([gate.scope, gate.action, gate.boundary]), gate]));
  const rules = new Map(records.rules.map((rule) => [JSON.stringify([rule.scope, rule.action, rule.boundary]), rule]));
  // 某一批另定的整份顶替，不拿这种清关方式的来补。
  const ruleOf = (unit: string, step: GuardedStep, procedure: string): { rule?: DutyPaymentGateRuleRecord; own: boolean; since: number } | undefined => {
    const scope = gates.has(JSON.stringify([unit, step, procedure])) ? unit : everyBatch;
    const key = JSON.stringify([scope, step, procedure]);
    const gate = gates.get(key);
    const rule = rules.get(key);
    return gate && !gate.notGuarded && !rule?.notAPrecondition ? { rule, own: scope === unit, since: Math.max(time(gate.registeredAt), time(rule?.registeredAt)) } : undefined;
  };
  const bySource = new Map(records.results.map((row) => [row.source, row]));
  const newer = new Map(records.results.flatMap((row) => (row.correctsSource && row.correctionInForce ? [[row.correctsSource, row] as const] : [])));
  const results = grouped(records.results.filter((row) => row.scope && !row.unattributable), (row) => row.scope!);
  const collaborations = grouped(records.collaborations, (row) => row.scope);
  const verifications = grouped(newest(records.verifications, (row) => row.verifiedAt), (row) => row.scope);

  const units = records.cases.flatMap((entry) => entry.units.map((unit) => ({ entry, unit })));
  const replaced = new Set(units.flatMap(({ unit }) => unit.replacesUnit ?? []));
  const alive = ({ unit }: (typeof units)[number]) => !replaced.has(unit.unit);
  // 包裹先认没被换掉的那一批，再认最近的。
  const homes = new Map<string, string>();
  for (const each of [...units].sort((a, b) => Number(alive(b)) - Number(alive(a)) || time(b.unit.formedAt) - time(a.unit.formedAt))) for (const parcel of each.unit.members) if (!homes.has(parcel)) homes.set(parcel, each.unit.unit);

  const standing = standingOf(records.results);
  const known = new Map(units.map((each) => [each.unit.unit, each] as const));
  const current = units.filter(alive);
  const carrying = new Map<string, string[]>();
  for (const { unit } of current) for (const parcel of unit.members) carrying.set(parcel, [...(carrying.get(parcel) ?? []), unit.unit]);
  // 一件货出口、进口各在一批里，扣了哪一批，它在另一批里走到同一步也停。服务端照包裹找它在的每一批，这里照样都摆上。
  const reach = (scope: string): string[] => {
    const own = known.get(scope);
    if (!own) return carrying.get(scope) ?? [homes.get(scope) ?? scope];
    return alive(own) ? [...new Set([scope, ...own.unit.members.flatMap((parcel) => carrying.get(parcel) ?? [])])] : [scope];
  };
  const walked = (home: string, item: HoldItem) => {
    const at = known.get(home);
    return !at || home === item.scope || stepsOf(at.entry.direction === 'IMPORT' ? 'IMPORT' : 'EXPORT', 2).includes(item.step);
  };
  const caught = (home: string, scope: string): readonly string[] => {
    const members = known.get(home)?.unit.members ?? [home];
    if (home === scope) return members;
    return members.filter((parcel) => parcel === scope || (carrying.get(parcel) ?? []).includes(scope));
  };
  const holds = new Map<string, HoldEntry>();
  const holdsAt = new Map<string, HoldEntry[]>();
  for (const hold of [...(records.regulatory ?? []).map((row) => customsHold(row, bySource)), ...(records.internal ?? []).map(internalHold)]) {
    holds.set(hold.key, hold);
    for (const home of new Set(hold.items.flatMap((item) => reach(item.scope)))) {
      const here = (list: readonly HoldItem[]) => list.filter((item) => reach(item.scope).includes(home) && walked(home, item)).map((item): HoldItem => ({ ...item, pieces: caught(home, item.scope) }));
      const items = here(hold.items);
      const open = here(hold.open);
      if (items.length) holdsAt.set(home, [...(holdsAt.get(home) ?? []), { ...hold, items, open, elsewhere: hold.open.length - open.length, aside: !items.some((item) => (homes.get(item.scope) ?? item.scope) === home) }]);
    }
  }

  const sorted = (list: readonly HoldEntry[]) => newest(list, (hold) => hold.since).sort((a, b) => Number(!a.open.length) - Number(!b.open.length));

  const batches = units.map(({ entry, unit }): BatchEntry => {
    const own = results.get(unit.unit) ?? [];
    const direction: Direction = entry.direction === 'IMPORT' ? 'IMPORT' : 'EXPORT';
    const live = alive({ entry, unit });
    const closedAt = entry.closure ? time(entry.closure.closedAt) : Infinity;
    let asked = false;
    let lacking = false;
    const checks = grouped(verifications.get(unit.unit) ?? [], (row) => row.duty);
    const duties = dutiesOf(own, collaborations.get(unit.unit) ?? [], checks, newer, bySource);
    const held = sorted(holdsAt.get(unit.unit) ?? []);
    const due = duties.filter((duty) => duty.state !== 'waived');
    const taxed: GuardedStep[] = [];
    // 跨关区那一步在进口侧只有一个辖区管几国时才走得到；登过规则的就当走得到。
    const stops = stepsOf(direction, 2).map((step): StepStop => {
      const found = ruleOf(unit.unit, step, unit.procedure);
      const rule = found?.rule;
      const unset = found && !rule ? (found.own ? 'batch' : 'procedure') : undefined;
      if (rule) taxed.push(step);
      // 单子关了以后才定的规则，早就派送完的批次不因为它回头催。
      if (found && found.since < closedAt) {
        if (rule) asked = true;
        else lacking = true;
      }
      const holding = held.flatMap((hold) => hold.open.filter((item) => item.step === step));
      const pieces = piecesOf(holding);
      return { step, held: holding.length > 0, ...(holding.length && pieces < unit.members.length ? { some: pieces } : {}), ...(unset ? { unset } : {}), tax: !!rule && (duties.length ? due.some((duty) => duty.state === 'unassigned' || !accepted(duty.checks[0], rule)) : true) };
    });
    const moment = (row: ExternalResultBody) => time(row.occurredAt ?? row.recordedAt);
    const decisions = newest(own.filter((row) => row.layer === 'PROCESS_DECISION' || row.layer === 'DISPOSITION_DECISION'), (row) => row.occurredAt ?? row.recordedAt);
    const releases = newest(own.filter((row) => row.layer === 'RELEASE_RESULT'), (row) => row.occurredAt ?? row.recordedAt);
    const customs = held.flatMap((hold) => (hold.regulatory?.scope === unit.unit ? [hold.regulatory] : []));
    // 照它扣过的、放货就凭它的，已经有人看过；放货那时候册上已经有、说的事也不比放货凭的那条晚的，放货的人一并看过。
    const settled = (row: ExternalResultBody) =>
      customs.some((hold) => {
        if (hold.decision === row.source || hold.releasedBy === row.source) return true;
        const basis = hold.releasedBy ? bySource.get(hold.releasedBy) : undefined;
        return !!basis && moment(row) <= moment(basis) && time(row.recordedAt) <= time(basis.recordedAt);
      });
    const unheld = decisions.filter(
      (row) =>
        live &&
        standing(row) !== 'gone' &&
        (!entry.closure || time(row.recordedAt) > closedAt) &&
        !releases.some((release) => release.release?.kind === 'FULL' && !standing(release) && moment(release) >= moment(row)) &&
        !settled(row),
    );
    const tasks: DutyTask[] = [];
    if (held.some((hold) => hold.open.length && !hold.aside)) tasks.push('hold');
    if (live && lacking) tasks.push('rule');
    if (live && asked && !duties.length) tasks.push('say');
    if (live && due.some((duty) => duty.state === 'unassigned')) tasks.push('assign');
    if (live && due.some((duty) => duty.state === 'unpaid' || duty.state === 'short' || duty.state === 'doubt')) tasks.push('pay');
    return {
      key: unit.unit,
      kind: 'batch',
      case: entry,
      unit,
      direction,
      procedure: unit.procedure,
      waybill: waybillOf(entry),
      parcels: unit.members,
      live,
      open: !entry.closure,
      duties,
      holds: held,
      decisions,
      releases,
      unheld,
      torn: new Set([...decisions, ...releases].filter((row) => standing(row) === 'torn').map((row) => row.source)),
      taxed,
      stops,
      tasks,
    };
  });
  const withCase = new Map(records.cases.flatMap((entry) => entry.parcels.map((parcel) => [parcel.parcel, entry] as const)));
  for (const [key, list] of holdsAt) {
    if (known.has(key)) continue;
    const held = sorted(list);
    const stops = guardedSteps.map((step): StepStop => ({ step, held: held.some((hold) => hold.open.some((item) => item.step === step)), tax: false }));
    const entry = withCase.get(key);
    batches.push({ key, kind: 'loose', case: entry, procedure: '', waybill: entry ? waybillOf(entry) : '', parcels: [key], live: false, open: held.some((hold) => hold.open.length), duties: [], holds: held, decisions: [], releases: [], unheld: [], torn: new Set(), taxed: [], stops, tasks: held.some((hold) => hold.open.length) ? ['hold'] : [] });
  }
  return { batches, byKey: new Map(batches.map((batch) => [batch.key, batch])), homes, holds, records };
}

// —— 怎么说 ——

export const stateWords: Record<DutyState, { label: string; tone: 'good' | 'warn' | 'bad' | 'muted' }> = {
  unassigned: { label: '没定谁付', tone: 'warn' },
  unpaid: { label: '还没付', tone: 'warn' },
  short: { label: '没付够', tone: 'bad' },
  doubt: { label: '付款说不准', tone: 'bad' },
  paid: { label: '付清了', tone: 'good' },
  waived: { label: '不用付', tone: 'muted' },
};
export const coverageWords: Record<string, string> = { NONE: '一点没付上', PARTIAL: '付了一部分', COVERED: '全付上了' };
export const deltaWords: Record<string, string> = { NO_DELTA: '不多不少', SHORT: '少付了', EXCESS: '多付了', PENDING: '差多少还没弄清' };
export const validityWords: Record<string, string> = { VALID: '这笔钱作数', INVALIDATED: '这笔钱不作数了', CONFLICTING: '两边说法对不上', PENDING: '到没到账还没确认' };
/** 一次核对的三项连成一句；三项各说各的，缺哪一项都不猜。钱作数是常态，不作数才说。 */
export const checkText = (check: Pick<DutyVerificationRecord, 'coverage' | 'delta' | 'validity'>) =>
  [coverageWords[check.coverage] ?? check.coverage, deltaWords[check.delta] ?? check.delta, check.validity === 'VALID' ? '' : (validityWords[check.validity] ?? check.validity)].filter(Boolean).join('，');
