// 把清关各册按「哪个国家、出口还是进口」摆到一起，看这一侧的货过不过得了关、差哪一格。判法照服务端：口岸与申报路径决定选线时这
// 一侧走不走得通；要不要立清关单、每一步等不等放行、海关回执照哪份说明读，决定货走到那一步时放不放过。纯函数，取数在
// use-customs-book.ts。
import { borderSidesInUse, inForce } from '../golive/golive-verdicts';
import type { NetworkVersionRecord } from '../network/api';
import { dayText } from '../party/party-network';
import type {
  CandidatePortRecord,
  CaseRequirementRuleRecord,
  DeclarationPathRecord,
  DutyPaymentGateRuleRecord,
  GateConditionCatalogueRecord,
  InterpretationRuleRecord,
  JurisdictionCoverageRecord,
  NodeCustomsZoneRecord,
  PayerRequirementRecord,
  WeightDiscrepancyGateRuleRecord,
} from './api';

export interface CustomsRecords {
  ports: readonly CandidatePortRecord[];
  paths: readonly DeclarationPathRecord[];
  zones: readonly NodeCustomsZoneRecord[];
  rules: readonly CaseRequirementRuleRecord[];
  readings: readonly InterpretationRuleRecord[];
  coverages: readonly JurisdictionCoverageRecord[];
  gates: readonly GateConditionCatalogueRecord[];
  duty: readonly DutyPaymentGateRuleRecord[];
  weight: readonly WeightDiscrepancyGateRuleRecord[];
  /** 哪种清关方式要付款流水写明付款人。没读到是空：不当成没登过。 */
  payers?: readonly PayerRequirementRecord[];
}
export interface NetworkSources {
  lines: readonly NetworkVersionRecord[];
  connections: readonly NetworkVersionRecord[];
  areas: readonly NetworkVersionRecord[];
  nodes: readonly NetworkVersionRecord[];
}

export type Direction = 'EXPORT' | 'IMPORT';
export const guardedSteps = ['OUTBOUND_RELEASE', 'LOADING_DEPARTURE', 'CROSS_CUSTOMS_MOVEMENT', 'FINAL_DELIVERY'] as const;
export type GuardedStep = (typeof guardedSteps)[number];
/**
 * 出口单只管到离境，进口单从货进了这一国才管：出口侧没有派送。进口侧的跨关区只在一个辖区管着几国时才有——货在成员国之间转运时，
 * 那张进口单照样管着这一步。
 */
export const stepsOf = (direction: Direction, countries = 1): readonly GuardedStep[] =>
  direction === 'EXPORT' ? guardedSteps.slice(0, 3) : guardedSteps.filter((step) => countries > 1 || step !== 'CROSS_CUSTOMS_MOVEMENT');
export const resultLayers = ['REGULATORY_RECEIPT', 'BUSINESS_ACCEPTANCE', 'PROCESS_DECISION', 'ASSESSED_DUTY', 'RELEASE_RESULT', 'DISPOSITION_DECISION'] as const;
export type ResultLayer = (typeof resultLayers)[number];
/** 一份管这个监管程序下全部报关批次时，申报范围写的字。 */
export const everyBatch = '*';

/** 同一个东西登过的各版，新的在前。 */
export interface Versions<Row> {
  now?: Row;
  next?: Row;
  all: Row[];
}
export interface PathEntry extends Versions<DeclarationPathRecord> {
  code: string;
  port: string;
  direction: Direction;
}
export interface PortEntry extends Versions<CandidatePortRecord> {
  code: string;
  name: string;
  country: string;
  paths: PathEntry[];
}
export interface StepRule {
  gate?: GateConditionCatalogueRecord;
  duty?: DutyPaymentGateRuleRecord;
  weight?: WeightDiscrepancyGateRuleRecord;
}
/** 没定的那一步，货走到那里答不出放不放，按卡住办。 */
export type StepState = 'open' | 'release' | 'partial' | 'unset';
export interface StepEntry extends StepRule {
  step: GuardedStep;
  state: StepState;
  /** 这一侧的货会不会走到这一步。 */
  due: boolean;
}
/** 个别报关批次另定的一份；整份顶替，不拿这个程序的来补。 */
export interface BatchEntry {
  batch: string;
  steps: StepEntry[];
}
export interface ProcedureEntry {
  key: string;
  procedure: string;
  jurisdiction: string;
  direction: Direction;
  required: boolean;
  basis: string;
  steps: StepEntry[];
  batches: BatchEntry[];
  /** 只登了放行检查、没登要不要立清关单的程序也列出来，免得没有去处。 */
  loose?: boolean;
}
export interface JurisdictionEntry extends Versions<JurisdictionCoverageRecord> {
  code: string;
  countries: string[];
  readings: Record<ResultLayer, Versions<InterpretationRuleRecord>>;
}
export type ProblemKind = 'path' | 'case' | 'step' | 'reading' | 'country' | 'zone';
export type Fix =
  | { form: 'port'; country: string; direction?: Direction; port?: string }
  | { form: 'path'; port: string; direction: Direction }
  | { form: 'case'; country: string; direction: Direction }
  | { form: 'step'; procedure: string; step?: GuardedStep; batch?: string }
  | { form: 'reading'; jurisdiction: string }
  | { form: 'coverage'; jurisdiction: string }
  | { form: 'zone'; country: string; nodes: string[] };
export interface Problem {
  kind: ProblemKind;
  say: string;
  /** 落在哪一行：口岸、程序、个别批次，或者回执那一行。 */
  at?: string;
  /** 空：只能等到那一天，补不了。 */
  fix: Fix | null;
}
export type Standing = 'ready' | 'short' | 'blocked' | 'idle';
export interface SideEntry {
  key: string;
  /** 空串：辖区没写管哪些国家，或口岸没写国家，归不到哪一国。 */
  country: string;
  direction: Direction;
  /** 有没有在用的线路从这一侧过。 */
  used: boolean;
  ports: PortEntry[];
  procedures: ProcedureEntry[];
  jurisdictions: JurisdictionEntry[];
  problems: Problem[];
  /** 不耽误这一侧过关的，只在自己那一行提一句。 */
  notes: Problem[];
  standing: Standing;
}
export interface NodeEntry {
  code: string;
  name: string;
  zone: Versions<NodeCustomsZoneRecord>;
  /** 归在哪一国；没归、或者写的不是国家码时是空串。 */
  country: string;
  used: boolean;
  /** 网点自己从哪天起用：头一次归区的起点不该比它晚。 */
  since?: string;
}
export interface CustomsBook {
  sides: SideEntry[];
  nodes: NodeEntry[];
  ports: Map<string, PortEntry>;
  procedures: Map<string, ProcedureEntry>;
  jurisdictions: Map<string, JurisdictionEntry>;
  records: CustomsRecords;
  /** 最早的网点从哪天起用：货不会比它更早走过。头一次写的名单和读法从这里算起。 */
  since?: string;
}

const start = (row: { appliesFrom: string }) => Date.parse(row.appliesFrom);
/** 登过的各版里此刻在用的、排在后头的。 */
export function versionsOf<Row extends { appliesFrom: string; appliesUntil?: string }>(rows: readonly Row[], at: number): Versions<Row> {
  const all = [...rows].sort((a, b) => start(b) - start(a));
  const now = new Date(at);
  return { all, now: all.find((row) => inForce(row.appliesFrom, row.appliesUntil, now)), next: [...all].reverse().find((row) => start(row) > at) };
}
export const shown = <Row,>(held: Versions<Row>): Row => held.now ?? held.next ?? held.all[0];
const grouped = <Row,>(rows: readonly Row[], keyOf: (row: Row) => string): Map<string, Row[]> => {
  const found = new Map<string, Row[]>();
  for (const row of rows) found.set(keyOf(row), [...(found.get(keyOf(row)) ?? []), row]);
  return found;
};
export const sideKey = (country: string, direction: Direction) => `${country || '?'} ${direction}`;
export const procedureKey = (direction: Direction, jurisdiction: string, procedure: string) => `${direction} ${jurisdiction} ${procedure}`;
const gateKey = (scope: string, action: string, boundary: string) => JSON.stringify([scope, action, boundary]);
const directionOf = (code: string): Direction => (code === 'IMPORT' ? 'IMPORT' : 'EXPORT');

export function stepState({ gate, duty, weight }: StepRule): StepState {
  if (!gate) return 'unset';
  if (gate.notGuarded) return 'open';
  return duty && weight ? 'release' : 'partial';
}

/** 网络没读到（`null`）时，哪几侧有线路过说不准：登过的都当用得着的列，不断言没有线路经过。 */
export function customsBookOf(records: CustomsRecords, read: NetworkSources | null, countries: ReadonlySet<string>, at: number): CustomsBook {
  const now = new Date(at);
  const network = read ?? { lines: [], connections: [], areas: [], nodes: [] };
  const crossing = borderSidesInUse(network.lines, network.connections, network.areas, now);

  // —— 口岸与路径 ——
  const paths = [...grouped(records.paths, (row) => row.path)].map(([code, rows]): PathEntry => {
    const held = versionsOf(rows, at);
    return { ...held, code, port: shown(held).port, direction: directionOf(shown(held).direction) };
  });
  const ports = new Map<string, PortEntry>();
  for (const [code, rows] of grouped(records.ports, (row) => row.port)) {
    const held = versionsOf(rows, at);
    const row = shown(held);
    ports.set(code, { ...held, code, name: row.displayName ?? code, country: row.country ?? '', paths: paths.filter((path) => path.port === code) });
  }
  // 路径写的口岸没登过：照样立一行，不然这条路径没有去处。
  for (const path of paths) if (!ports.has(path.port)) ports.set(path.port, { all: [], code: path.port, name: path.port, country: '', paths: paths.filter((p) => p.port === path.port) });

  // —— 辖区 ——
  const jurisdictions = new Map<string, JurisdictionEntry>();
  const coverages = grouped(records.coverages, (row) => row.jurisdiction);
  const readings = grouped(records.readings, (row) => row.jurisdiction);
  for (const code of new Set([...records.rules.map((rule) => rule.jurisdiction), ...coverages.keys(), ...readings.keys()])) {
    // 覆盖册没有截止一格：起点最晚而已经到了的那一版在用。
    const all = [...(coverages.get(code) ?? [])].sort((a, b) => start(b) - start(a));
    const inUse = all.find((row) => start(row) <= at);
    const byLayer = grouped(readings.get(code) ?? [], (row) => row.layer);
    jurisdictions.set(code, {
      code,
      all,
      now: inUse,
      next: [...all].reverse().find((row) => start(row) > at),
      countries: [...(inUse?.countries ?? [])].sort(),
      readings: Object.fromEntries(resultLayers.map((layer) => [layer, versionsOf(byLayer.get(layer) ?? [], at)])) as JurisdictionEntry['readings'],
    });
  }

  // —— 程序与逐步的放行规则 ——
  const gates = new Map(records.gates.map((gate) => [gateKey(gate.scope, gate.action, gate.boundary), gate]));
  const duty = new Map(records.duty.map((rule) => [gateKey(rule.scope, rule.action, rule.boundary), rule]));
  const weight = new Map(records.weight.map((rule) => [gateKey(rule.scope, rule.action, rule.boundary), rule]));
  const stepsFor = (scope: string, procedure: string, direction: Direction, countries?: number): StepEntry[] =>
    guardedSteps.map((step) => {
      const key = gateKey(scope, step, procedure);
      const rule: StepRule = { gate: gates.get(key), duty: duty.get(key), weight: weight.get(key) };
      return { ...rule, step, state: stepState(rule), due: stepsOf(direction, countries).includes(step) };
    });
  const batchesFor = (procedure: string, direction: Direction, countries?: number): BatchEntry[] =>
    [...new Set(records.gates.filter((gate) => gate.boundary === procedure && gate.scope !== everyBatch).map((gate) => gate.scope))]
      .sort()
      .map((batch) => ({ batch, steps: stepsFor(batch, procedure, direction, countries).filter((step) => step.gate) }));
  const procedures = new Map<string, ProcedureEntry>();
  for (const rule of records.rules) {
    const direction = directionOf(rule.direction);
    const key = procedureKey(direction, rule.jurisdiction, rule.procedure);
    const many = jurisdictions.get(rule.jurisdiction)?.countries.length;
    procedures.set(key, { key, procedure: rule.procedure, jurisdiction: rule.jurisdiction, direction, required: rule.required, basis: rule.basis, steps: stepsFor(everyBatch, rule.procedure, direction, many), batches: batchesFor(rule.procedure, direction, many) });
  }
  const ruled = new Set(records.rules.map((rule) => rule.procedure));
  const loose = [...new Set(records.gates.map((gate) => gate.boundary))]
    .filter((procedure) => !ruled.has(procedure))
    .map((procedure): ProcedureEntry => ({ key: `? ${procedure}`, procedure, jurisdiction: '', direction: 'EXPORT', required: true, basis: '', loose: true, steps: stepsFor(everyBatch, procedure, 'EXPORT').map((step) => ({ ...step, due: false })), batches: batchesFor(procedure, 'EXPORT') }));
  for (const entry of loose) procedures.set(entry.key, entry);

  // —— 网点 ——
  const nodeRows = grouped(network.nodes, (row) => row.code ?? '');
  const zones = grouped(records.zones, (row) => row.node);
  const passed = new Set<string>();
  const connection = new Map(network.connections.filter((row) => inForce(row.effectiveFrom, row.effectiveTo, now)).map((row) => [row.code, row]));
  for (const line of network.lines) {
    if (!inForce(line.effectiveFrom, line.effectiveTo, now)) continue;
    if (line.soleNode) passed.add(line.soleNode);
    for (const segment of line.segments ?? []) for (const node of [connection.get(segment)?.fromNode, connection.get(segment)?.toNode]) if (node) passed.add(node);
  }
  const nodes = [...new Set([...nodeRows.keys(), ...zones.keys()])].filter(Boolean).map((code): NodeEntry => {
    const rows = [...(nodeRows.get(code) ?? [])].sort((a, b) => b.version - a.version);
    const zone = versionsOf(zones.get(code) ?? [], at);
    const written = zone.now?.zone ?? '';
    return { code, name: rows[0]?.displayName ?? code, zone, country: countries.has(written) ? written : '', used: passed.has(code), since: rows[rows.length - 1]?.effectiveFrom };
  });
  const homeless = nodes.filter((node) => node.used && !node.country);

  // —— 摆到各侧 ——
  const sides = new Map<string, SideEntry>();
  const sideOf = (country: string, direction: Direction): SideEntry => {
    const key = sideKey(country, direction);
    const held = sides.get(key) ?? { key, country, direction, used: !read && !!country, ports: [], procedures: [], jurisdictions: [], problems: [], notes: [], standing: 'idle' as Standing };
    sides.set(key, held);
    return held;
  };
  for (const side of crossing) sideOf(side.country, side.direction).used = true;
  for (const port of ports.values()) {
    const ways = [...new Set(port.paths.map((path) => path.direction))];
    for (const direction of ways.length ? ways : (['EXPORT', 'IMPORT'] as const).filter((d) => sides.has(sideKey(port.country, d)))) sideOf(port.country, direction).ports.push(port);
    if (!ways.length && ![...sides.values()].some((side) => side.ports.includes(port))) sideOf(port.country, 'EXPORT').ports.push(port);
  }
  for (const entry of procedures.values()) {
    const area = jurisdictions.get(entry.jurisdiction);
    // 一个辖区管着几十国时，只摆到用得着的那几国底下；一国都用不着就自成一组。
    const touched = area?.countries.filter((country) => sides.has(sideKey(country, entry.direction))) ?? [];
    const into = entry.loose || !area?.countries.length ? [''] : touched.length ? touched : area.countries.length === 1 ? area.countries : [area.countries.join(' ')];
    for (const country of into) sideOf(country, entry.direction).procedures.push(entry);
  }
  // 归不到国家的那一组要先摆好，别的侧看得到它。
  for (const side of sides.values()) side.jurisdictions = [...new Set(side.procedures.map((entry) => entry.jurisdiction))].flatMap((code) => jurisdictions.get(code) ?? []);
  for (const side of sides.values()) {
    const stuck = side.used && !openPaths(side).length;
    Object.assign(side, problemsOf(side, sides, stuck));
    if (side.used && homeless.length && side.procedures.some((entry) => entry.required)) {
      side.problems.push({ kind: 'zone', say: `${homeless.length} 个网点没归到国家，${side.direction === 'EXPORT' ? '货从那里走时认不出离没离境' : '进了哪一国认不出来'}`, fix: { form: 'zone', country: '', nodes: homeless.map((node) => node.code) } });
    }
    side.standing = stuck ? 'blocked' : side.problems.length ? 'short' : side.used ? 'ready' : 'idle';
  }
  const since = nodes.flatMap((node) => node.since ?? []).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return { sides: [...sides.values()], nodes, ports, procedures, jurisdictions, records, since: since && Date.parse(since) < at ? since : undefined };
}

const stepWord: Record<GuardedStep, string> = { OUTBOUND_RELEASE: '出库', LOADING_DEPARTURE: '装车发运', CROSS_CUSTOMS_MOVEMENT: '离境', FINAL_DELIVERY: '派送' };
/** 进口单管着的跨关区不是离境，是从一个成员国转到另一个。 */
export const stepLabel = (step: string, direction?: Direction) => (direction === 'IMPORT' && step === 'CROSS_CUSTOMS_MOVEMENT' ? '转往他国' : (stepWord[step as GuardedStep] ?? step));

/** 此刻这一侧走得通的口岸：口岸在用、路径在用、方向对得上。 */
export const openPaths = (side: Pick<SideEntry, 'ports' | 'direction'>): PathEntry[] => side.ports.filter((port) => port.now?.country).flatMap((port) => port.paths.filter((path) => path.now && path.direction === side.direction));

/** 登了等放行、规则没定全的那几步，缺的是哪一条。 */
function lacking(steps: readonly StepEntry[]): string {
  if (steps.every((step) => !step.duty && !step.weight)) return '税费和毛重';
  return steps.every((step) => step.duty) ? '毛重' : steps.every((step) => step.weight) ? '税费' : '税费或毛重';
}
export const batchAt = (procedure: string, batch: string) => `batch:${procedure} ${batch}`;

function problemsOf(side: SideEntry, sides: ReadonlyMap<string, SideEntry>, stuck: boolean): Pick<SideEntry, 'problems' | 'notes'> {
  const found: Problem[] = [];
  const notes: Problem[] = [];
  const { country, direction } = side;
  const nowhere = !country;
  // 有一条走得通，服务端就放这一侧过：另外登到一半的口岸不耽误。
  const waiting = side.used && !stuck ? notes : found;
  for (const port of side.ports) {
    if (!port.all.length) waiting.push({ kind: 'path', say: `路径写的口岸 ${port.code} 还没登`, at: 'port:' + port.code, fix: { form: 'port', country: '', direction, port: port.code } });
    else if (!port.country) found.push({ kind: 'country', say: `口岸「${port.name}」没写在哪国`, at: 'port:' + port.code, fix: { form: 'port', country: '', port: port.code } });
    else if (!port.paths.length) waiting.push({ kind: 'path', say: `口岸「${port.name}」还没有申报路径`, at: 'port:' + port.code, fix: { form: 'path', port: port.code, direction } });
  }
  if (stuck && !found.some((problem) => problem.kind === 'path')) {
    const later = side.ports.some((port) => port.next || port.paths.some((path) => path.next));
    found.unshift({ kind: 'path', say: later ? '口岸和申报路径都还没到起用的日子' : `还没有${direction === 'EXPORT' ? '出口' : '进口'}的口岸和申报路径`, fix: { form: 'port', country, direction } });
  }
  const filed = side.procedures.filter((entry) => !entry.loose);
  // 没写管哪些国家的辖区，服务端把它的规则列给这个方向的每一国：这一侧说不准照不照它。进口的还更重——货进了哪一国都要等它那张单。
  const lost = sides.get(sideKey('', direction));
  const adrift = nowhere ? [] : (lost?.procedures ?? []).filter((entry) => !entry.loose);
  const uncovered = (code: string) => {
    const next = lost?.jurisdictions.find((area) => area.code === code)?.next;
    return `辖区 ${code} ${next ? `管哪些国家要到 ${dayText(next.appliesFrom)} 才算` : '没写管哪些国家'}`;
  };
  const holding = direction === 'IMPORT' && !filed.some((entry) => entry.required) ? adrift.find((entry) => entry.required) : undefined;
  if (side.used && holding) found.push({ kind: 'country', say: `${uncovered(holding.jurisdiction)}，货进来也要等它的清关单`, fix: { form: 'coverage', jurisdiction: holding.jurisdiction } });
  else if (side.used && !filed.length) {
    if (adrift.length) found.push({ kind: 'country', say: `${uncovered(adrift[0].jurisdiction)}，说不准这里照不照它的规则`, fix: { form: 'coverage', jurisdiction: adrift[0].jurisdiction } });
    else found.push({ kind: 'case', say: '还没定要不要立清关单', fix: { form: 'case', country, direction } });
  }
  // 不在任何清关单里的货过关务边界一律判不出来，登了「不用立」也一样。
  if (side.used && direction === 'EXPORT' && filed.length && filed.every((entry) => !entry.required)) {
    found.push({ kind: 'case', say: '定的是不用立清关单，没有清关单的货到离境那一步还是会停住', at: 'procedure:' + filed[0].key, fix: { form: 'case', country, direction } });
  }
  for (const entry of side.procedures) {
    const area = side.jurisdictions.find((one) => one.code === entry.jurisdiction);
    if (nowhere && !entry.loose) {
      found.push({ kind: 'country', say: `${uncovered(entry.jurisdiction)}${direction === 'IMPORT' && entry.required ? '，进口的货到了哪一国都要等它的清关单' : ''}`, at: 'procedure:' + entry.key, fix: { form: 'coverage', jurisdiction: entry.jurisdiction } });
    }
    if (!entry.required) continue;
    const reached = (steps: readonly StepEntry[], state: StepState) => steps.filter((step) => (step.due || entry.loose) && step.state === state);
    const words = (steps: readonly StepEntry[]) => steps.map((step) => stepLabel(step.step, entry.direction)).join('、');
    const fix = (steps: readonly StepEntry[]): Fix => ({ form: 'step', procedure: entry.key, step: steps.length === 1 ? steps[0].step : undefined });
    const unset = entry.loose ? [] : reached(entry.steps, 'unset');
    const partial = reached(entry.steps, 'partial');
    if (unset.length) found.push({ kind: 'step', say: `${words(unset)}还没定要不要等放行`, at: 'procedure:' + entry.key, fix: fix(unset) });
    if (partial.length) found.push({ kind: 'step', say: `${words(partial)}等放行，还没定${lacking(partial)}怎么看`, at: 'procedure:' + entry.key, fix: fix(partial) });
    for (const { batch, steps } of entry.batches) {
      const half = reached(steps, 'partial');
      if (half.length) found.push({ kind: 'step', say: `${batch} 这一批的${words(half)}等放行，还没定${lacking(half)}怎么看`, at: batchAt(entry.key, batch), fix: { form: 'step', procedure: entry.key, batch } });
    }
    const reading = area?.readings.RELEASE_RESULT;
    const at = 'reading:' + entry.jurisdiction;
    if (!entry.loose && !reading?.now && !found.some((problem) => problem.at === at)) {
      // 排在后头的那一版不能往前挪，只能等。
      if (reading?.next) found.push({ kind: 'reading', say: `海关放行结果的读法 ${dayText(reading.next.appliesFrom)} 才起用，之前的回执收不进来`, at, fix: null });
      else found.push({ kind: 'reading', say: '海关的放行结果还没定照哪份说明读，回执收不进来', at, fix: { form: 'reading', jurisdiction: entry.jurisdiction } });
    }
  }
  return { problems: found, notes };
}
