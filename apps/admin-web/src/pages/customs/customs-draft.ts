// 「清关设置」几张表单填的东西，和它们拆成的几步登记。键与形状照各登记口；租户那一格由服务端从登录身份取，不带。
import { guardedSteps, resultLayers, shown, stepsOf, type CustomsBook, type CustomsRecords, type Direction, type GuardedStep, type NodeEntry, type PathEntry, type PortEntry, type ResultLayer, type StepEntry, type Versions } from './customs-book';
import type { CustomsRegistrationKind } from './api';

/** 要登的一条。`subject` 认得出是哪一个东西，`seen` 是打开表单时它最近一版的起点：登之前册上比这更新，就是别人刚改过。 */
export interface CustomsStep {
  kind: Exclude<CustomsRegistrationKind, 'regulatory-credential'>;
  what: string;
  payload: Readonly<Record<string, unknown>>;
  /** 按起用时间分版本的册才有；`at` 由登的那一刻统一给。 */
  versioned?: { subject: string; seen?: string; at?: string };
}

const filled = (value: string) => value.trim() !== '';
export const latest = <Row extends { appliesFrom: string }>(held: Versions<Row> | undefined): string | undefined => held?.all[0]?.appliesFrom;

// —— 口岸与申报路径 ——

export interface PathDraft {
  direction: Direction;
  on: boolean;
  mode: string;
  code: string;
}
export interface PortDraft {
  code: string;
  name: string;
  country: string;
  ways: PathDraft[];
}
const suffix: Record<Direction, string> = { EXPORT: 'EX', IMPORT: 'IM' };
export const pathCodeOf = (port: string, direction: Direction) => (port.trim() ? `${port.trim()}-${suffix[direction]}` : '');

/** 一个口岸一个方向只在表单里摆一条路径；同方向另有几条的，各在自己那一行改。 */
export function portDraftOf(port: PortEntry | undefined, country: string, direction?: Direction): PortDraft {
  const row = port?.all.length ? shown(port) : undefined;
  return {
    code: port?.code ?? '',
    name: row?.displayName ?? '',
    country: port?.country || country,
    ways: (['EXPORT', 'IMPORT'] as const).map((way) => ({ direction: way, on: !port?.paths.length && way === direction, mode: '', code: '' })),
  };
}
export interface PortIssues {
  code?: string;
  name?: string;
  country?: string;
  ways: Partial<Record<Direction, { mode?: string; code?: string }>>;
}
export function portIssues(draft: PortDraft, book: Pick<CustomsBook, 'ports' | 'records'>, editing: boolean): PortIssues {
  const issues: PortIssues = { ways: {} };
  if (!filled(draft.code)) issues.code = '写上口岸编码';
  else if (!editing && book.ports.get(draft.code.trim())?.all.length) issues.code = '这个编码已经登过了';
  if (!filled(draft.name)) issues.name = '写上口岸名称';
  if (!draft.country) issues.country = '选口岸在哪个国家';
  for (const way of draft.ways.filter((w) => w.on)) {
    const code = way.code.trim() || pathCodeOf(draft.code, way.direction);
    const own: { mode?: string; code?: string } = {};
    if (!filled(way.mode)) own.mode = '写上怎么申报';
    if (code && book.records.paths.some((path) => path.path === code)) own.code = '这个路径编码已经登过了';
    if (own.mode || own.code) issues.ways[way.direction] = own;
  }
  return issues;
}
export const portWrong = (issues: PortIssues) => !!(issues.code || issues.name || issues.country || Object.keys(issues.ways).length);

export function portSteps(draft: PortDraft, port: PortEntry | undefined): CustomsStep[] {
  const steps: CustomsStep[] = [];
  const code = draft.code.trim();
  const name = draft.name.trim();
  const row = port?.all[0];
  if (!row || (row.displayName ?? '') !== name || (row.country ?? '') !== draft.country) {
    steps.push({ kind: 'candidate-port', what: `口岸「${name}」`, payload: { portRef: code, displayName: name, country: draft.country }, versioned: { subject: code, seen: latest(port) } });
  }
  for (const way of draft.ways.filter((w) => w.on)) steps.push(pathStep({ code: way.code.trim() || pathCodeOf(code, way.direction), port: code, direction: way.direction, mode: way.mode }));
  return steps;
}
const pathStep = (path: { code: string; port: string; direction: Direction; mode: string }, seen?: string): CustomsStep => ({
  kind: 'declaration-path',
  what: `申报路径 ${path.code}`,
  payload: { pathRef: path.code, portRef: path.port, direction: path.direction, declarationMode: path.mode.trim() },
  versioned: { subject: path.code, seen },
});

export interface PathForm {
  code: string;
  port: string;
  direction: Direction;
  mode: string;
}
export const pathFormOf = (path: PathEntry | undefined, port: string, direction: Direction): PathForm => ({ code: path?.code ?? '', port: path?.port ?? port, direction: path?.direction ?? direction, mode: path ? shown(path).declarationMode : '' });
export function pathIssues(draft: PathForm, book: Pick<CustomsBook, 'records'>, editing: boolean): { code?: string; port?: string; mode?: string } {
  const code = draft.code.trim() || pathCodeOf(draft.port, draft.direction);
  return {
    ...(!draft.port ? { port: '选经哪个口岸' } : {}),
    ...(!filled(draft.mode) ? { mode: '写上怎么申报' } : {}),
    ...(!editing && code && book.records.paths.some((path) => path.path === code) ? { code: '这个编码已经登过了，换一个' } : {}),
  };
}
export function pathSteps(draft: PathForm, path: PathEntry | undefined): CustomsStep[] {
  const row = path?.all[0];
  if (row && row.port === draft.port && row.direction === draft.direction && row.declarationMode === draft.mode.trim()) return [];
  return [pathStep({ ...draft, code: draft.code.trim() || pathCodeOf(draft.port, draft.direction) }, latest(path))];
}

// —— 逐步的放行规则 ——

export interface StepDraft {
  /** 空串：先不定。 */
  wait: '' | 'open' | 'release';
  duty: 'ignore' | 'paid';
  weight: 'ignore' | 'limit';
  delta: string;
  unit: string;
}
export type StepDrafts = Record<GuardedStep, StepDraft>;
export const blankStep: StepDraft = { wait: '', duty: 'ignore', weight: 'ignore', delta: '', unit: 'KG' };
export const blankSteps = (): StepDrafts => Object.fromEntries(guardedSteps.map((step) => [step, blankStep])) as StepDrafts;
export const stepDraftOf = (entry: StepEntry | undefined): StepDraft => ({
  wait: !entry?.gate ? '' : entry.gate.notGuarded ? 'open' : 'release',
  duty: entry?.duty && !entry.duty.notAPrecondition ? 'paid' : 'ignore',
  weight: entry?.weight && !entry.weight.notAPrecondition ? 'limit' : 'ignore',
  delta: entry?.weight?.maxDelta ?? '',
  unit: entry?.weight?.unit ?? 'KG',
});
export const stepDraftsOf = (steps: readonly StepEntry[]): StepDrafts => ({ ...blankSteps(), ...Object.fromEntries(steps.map((entry) => [entry.step, stepDraftOf(entry)])) });

export const stepWrong = (draft: StepDraft): string | undefined =>
  draft.wait === 'release' && draft.weight === 'limit' && !/^\d+(\.\d+)?$/.test(draft.delta.trim()) ? '写上最多差多少，写 0 就是一点不能差' : undefined;

/** 「付清了才放」：该付的都付了、没少付、这笔钱还作数。多付的不拦，多出来的钱另行退。 */
const paidInFull = { acceptCoverage: ['COVERED'], acceptDelta: ['NO_DELTA', 'EXCESS'], acceptValidity: ['VALID'] };

/** 一步要登的几条；登过的不再登（登过不能改，再交一次只会撞上）。 */
export function gateSteps(procedure: string, step: GuardedStep, draft: StepDraft, held: StepEntry | undefined, word: string, batch?: string): CustomsStep[] {
  if (!draft.wait) return [];
  const key = { action: step, boundaryRef: procedure, ...(batch ? { scopeRef: batch } : {}) };
  const steps: CustomsStep[] = [];
  if (!held?.gate) steps.push({ kind: 'gate-catalog', what: `${word}等不等放行`, payload: { ...key, ...(draft.wait === 'open' ? { notGuarded: true } : {}) } });
  if (draft.wait === 'open') return steps;
  if (!held?.duty) steps.push({ kind: 'duty-payment-gate-rule', what: `${word}的税费规则`, payload: draft.duty === 'ignore' ? { ...key, notAPrecondition: true } : { ...key, ...paidInFull } });
  if (!held?.weight) steps.push({ kind: 'weight-discrepancy-gate-rule', what: `${word}的毛重规则`, payload: draft.weight === 'ignore' ? { ...key, notAPrecondition: true } : { ...key, maxDelta: draft.delta.trim(), unit: draft.unit } });
  return steps;
}

/** 等税费付清的，还得说清付款流水上要不要写明付款人，不然付了也核对不上。空串：先不定，核对第一笔付款时再问。 */
export type PayerChoice = '' | 'yes' | 'no';
export const paysDuty = (drafts: StepDrafts, steps: readonly GuardedStep[]) => steps.some((step) => drafts[step].wait === 'release' && drafts[step].duty === 'paid');
/** 这种清关方式问不问付款人：等税费、册子读到了、又还没登过。 */
export const asksPayer = (procedure: string, drafts: StepDrafts, steps: readonly GuardedStep[], records: Pick<CustomsRecords, 'payers'>) =>
  paysDuty(drafts, steps) && !!records.payers && !records.payers.some((row) => row.procedure === procedure.trim());
export const payerSteps = (procedure: string, choice: PayerChoice): CustomsStep[] =>
  choice ? [{ kind: 'payer-requirement', what: '付款人要不要写明', payload: { procedureRef: procedure.trim(), payerRequired: choice === 'yes' } }] : [];

// —— 要不要立清关单 ——

export interface CaseDraft {
  jurisdiction: string;
  countries: string[];
  direction: Direction;
  procedure: string;
  required: '' | 'yes' | 'no';
  basis: string;
  steps: StepDrafts;
  /** 海关回执照哪份说明读；空着先不定。 */
  reading: string;
}
/** 这张规则管着的货会走到哪几步：换过方向、去掉过国家以后，走不到的那几步填过也不登。 */
export function caseGuarded(draft: Pick<CaseDraft, 'jurisdiction' | 'countries' | 'direction'>, book: Pick<CustomsBook, 'jurisdictions'>): readonly GuardedStep[] {
  const area = book.jurisdictions.get(draft.jurisdiction.trim());
  return stepsOf(draft.direction, (area?.all.length ? shown(area).countries : draft.countries).length);
}
export function caseIssues(draft: CaseDraft, book: Pick<CustomsBook, 'records' | 'jurisdictions'>): { jurisdiction?: string; countries?: string; procedure?: string; required?: string; basis?: string; steps: Partial<Record<GuardedStep, string>> } {
  const taken = book.records.rules.some((rule) => rule.jurisdiction === draft.jurisdiction.trim() && rule.direction === draft.direction && rule.procedure === draft.procedure.trim());
  const steps: Partial<Record<GuardedStep, string>> = {};
  if (draft.required === 'yes') {
    for (const step of caseGuarded(draft, book)) {
      const wrong = stepWrong(draft.steps[step]);
      if (wrong) steps[step] = wrong;
    }
  }
  return {
    ...(!filled(draft.jurisdiction) ? { jurisdiction: '写上归哪个海关管' } : {}),
    ...(!draft.countries.length && !book.jurisdictions.get(draft.jurisdiction.trim())?.all.length ? { countries: '选上它管哪些国家' } : {}),
    ...(!filled(draft.procedure) ? { procedure: '写上按哪种方式清关' } : taken ? { procedure: '这种清关方式已经定过了，登过的不能改' } : {}),
    ...(!draft.required ? { required: '选一个' } : {}),
    ...(!filled(draft.basis) ? { basis: '写上依据哪份文件或公告' } : {}),
    steps,
  };
}
/**
 * 要不要立清关单、逐步的放行规则没有生效时间，一登就算；辖区管哪些国家要是晚一步才起用，中间这段时间各国的货都得等它的单。所以头一次
 * 写的名单跟着规则一起、从最早有货走的那天算起，不让人另定时间。
 */
export function caseSteps(draft: CaseDraft, book: Pick<CustomsBook, 'jurisdictions' | 'procedures' | 'since'>, word: (step: GuardedStep) => string): CustomsStep[] {
  const jurisdiction = draft.jurisdiction.trim();
  const procedure = draft.procedure.trim();
  const area = book.jurisdictions.get(jurisdiction);
  const steps: CustomsStep[] = [];
  if (!area?.now) steps.push(area?.all.length ? coverageStep(jurisdiction, shown(area).countries, shown(area).basis, latest(area), book.since) : coverageStep(jurisdiction, draft.countries, draft.basis, undefined, book.since));
  steps.push({ kind: 'case-requirement', what: '要不要立清关单', payload: { jurisdictionRef: jurisdiction, direction: draft.direction, procedureRef: procedure, required: draft.required === 'yes', basis: draft.basis.trim() } });
  if (draft.required !== 'yes') return steps;
  const held = [...book.procedures.values()].find((entry) => entry.procedure === procedure);
  for (const step of caseGuarded(draft, book)) steps.push(...gateSteps(procedure, step, draft.steps[step], held?.steps.find((entry) => entry.step === step), word(step)));
  if (filled(draft.reading)) for (const layer of resultLayers) if (!area?.readings[layer].all.length) steps.push(readingStep(jurisdiction, layer, draft.reading, undefined, book.since));
  return steps;
}

// —— 辖区管哪些国家、回执怎么读、网点归哪国 ——

const coverageStep = (jurisdiction: string, countries: readonly string[], basis: string, seen?: string, at?: string): CustomsStep => ({
  kind: 'jurisdiction-coverage',
  what: `${jurisdiction} 管哪些国家`,
  payload: { jurisdictionRef: jurisdiction, countries: [...countries].sort(), basis: basis.trim() },
  versioned: { subject: jurisdiction, seen, at },
});
/** 还没有一版在用的，从最早有货走的那天算起，同 caseSteps。 */
export function coverageSteps(book: Pick<CustomsBook, 'jurisdictions' | 'since'>, jurisdiction: string, countries: readonly string[], basis: string): CustomsStep[] {
  const held = book.jurisdictions.get(jurisdiction);
  return [coverageStep(jurisdiction, countries, basis, latest(held), held?.now ? undefined : book.since)];
}

const readingStep = (jurisdiction: string, layer: ResultLayer, rule: string, seen?: string, at?: string): CustomsStep => ({
  kind: 'interpretation-rule',
  what: '回执照哪份说明读',
  payload: { resultLayer: layer, jurisdictionRef: jurisdiction, ruleRef: rule.trim() },
  versioned: { subject: `${layer} ${jurisdiction}`, seen, at },
});
export function readingSteps(book: Pick<CustomsBook, 'jurisdictions'>, jurisdiction: string, rules: Readonly<Record<ResultLayer, string>>): CustomsStep[] {
  const held = book.jurisdictions.get(jurisdiction)?.readings;
  return resultLayers.flatMap((layer) => (filled(rules[layer]) && held?.[layer].all[0]?.rule !== rules[layer].trim() ? [readingStep(jurisdiction, layer, rules[layer], latest(held?.[layer]))] : []));
}

/** 头一次归区从网点自己起用那天算起：之前走过的货重新检查时也认得出在哪国。改归属的照登记那一刻或选的时间。 */
export const zoneSteps = (nodes: readonly NodeEntry[], country: string): CustomsStep[] =>
  nodes
    .filter((node) => node.zone.all[0]?.zone !== country)
    .map((node) => ({
      kind: 'node-zone' as const,
      what: `网点「${node.name}」`,
      payload: { nodeRef: node.code, zoneRef: country },
      versioned: { subject: node.code, seen: latest(node.zone), at: node.zone.all.length ? undefined : node.since },
    }));

/** 起用时间得晚于已经登过的最近一版，不然那一版还开着，新的登不进去。 */
export function startIssue(at: string | null, steps: readonly CustomsStep[]): string | undefined {
  if (!at) return '选上时间';
  const last = steps.flatMap((step) => step.versioned?.seen ?? []).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  return last && Date.parse(at) <= Date.parse(last) ? '要晚于上一版的起用时间' : undefined;
}
