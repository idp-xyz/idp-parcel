// 一张清关单接下来要办什么、要交的格从哪里带出来、还缺什么（纯函数，node:test 直接跑）。
//
// 带得出来的只有三种来路：这张单自己的、海关已经答复的、同一条线（辖区、方向、监管程序）上办过的那几张怎么写。来路不唯一或没有的
// 就说缺什么，不替人挑。一张与几张走同一套，几张一起办时要人判断的那几张挑出来单独办。

import type { ClosureObligationItemRecord, CustomsCaseBody, DeclarationUnitBody, ExternalResultBody, GateConditionCatalogueRecord, SubmissionVersionBody, UnitStatementBody } from './api';
import { labelFor } from '../../vocabulary/status';
import { handlingChoiceOf, lastHandlingChoice, type HandlingChoice } from './declaration-handling';
import { everyBatch } from './customs-book';

export const caseNumberOf = (record: Pick<CustomsCaseBody, 'case' | 'documentNumber'>): string => record.documentNumber ?? record.case;
/** 没被别的批次顶替的那几批。 */
export function liveUnits(record: Pick<CustomsCaseBody, 'units'>): DeclarationUnitBody[] {
  const replaced = new Set(record.units.map(({ replacesUnit }) => replacesUnit));
  return record.units.filter(({ unit }) => !replaced.has(unit));
}
/** 撤销了就绪或授权、又没递出去的：这个批次再也递不出去，它的货要换一个批次重报。 */
export const lapsed = ({ readiness, authority, submission }: Pick<DeclarationUnitBody, 'readiness' | 'authority' | 'submission'>): boolean => !!(readiness?.revokedAt || authority?.revokedAt) && !submission?.attempts.some(({ sendFact, result }) => sendFact || result !== 'REGISTERED_PENDING_SEND');
/** 还算数的那几批：没被顶替，也没撤销掉。 */
export const activeUnits = (record: Pick<CustomsCaseBody, 'units'>): DeclarationUnitBody[] => liveUnits(record).filter((unit) => !lapsed(unit));
/** 还没报进任何一批的那几件；报进去又撤销掉的也算没报。 */
export function undeclaredParcels(record: Pick<CustomsCaseBody, 'units' | 'parcels'>): string[] {
  const declared = new Set(activeUnits(record).flatMap(({ members }) => members));
  return record.parcels.map(({ parcel }) => parcel).filter((parcel) => !declared.has(parcel));
}
export const inForce = ({ results }: Pick<DeclarationUnitBody, 'results'>): ExternalResultBody[] => results.filter(({ standing }) => standing === 'IN_FORCE');
/** 说的就是这一批：挂在这一版上、说的却是另一批的，算另一批的。 */
const about = (unit: string) => (result: ExternalResultBody) => (result.scope ?? unit) === unit;
/** 海关对当前那一版还作数的答复。 */
export const currentResults = (unit: Pick<DeclarationUnitBody, 'results' | 'submission' | 'unit'>): ExternalResultBody[] => inForce(unit).filter(({ submissionVersion }) => submissionVersion === unit.submission?.version).filter(about(unit.unit));
export const momentOf = (result: Pick<ExternalResultBody, 'occurredAt' | 'recordedAt'> | undefined): string => result?.occurredAt ?? result?.recordedAt ?? '';
const timeOf = (result: ExternalResultBody) => Date.parse(momentOf(result));
/** 把这一批全部放掉的那条；放行只认说整批的，几条都算时取最早的。 */
export const fullRelease = ({ results, unit }: Pick<DeclarationUnitBody, 'results' | 'unit'>): ExternalResultBody | undefined =>
  inForce({ results })
    .filter(({ release }) => release?.kind === 'FULL' && release.scope === unit)
    .sort((left, right) => timeOf(left) - timeOf(right))[0];

interface Row {
  key: string;
  record: CustomsCaseBody;
  number: string;
  unit: string;
  /** 非空就办不了：每一句说缺什么、去哪里补。 */
  gaps: string[];
  /** 非空就不和别的一起办，要人单独看一眼。 */
  alone: string;
}
const rowOf = (record: CustomsCaseBody, unit: string): Row => ({ key: `${record.case}|${unit}`, record, number: caseNumberOf(record), unit, gaps: [], alone: '' });

// ── 照着写的先例 ──

const lineOf = ({ jurisdiction, direction, procedure }: Pick<CustomsCaseBody, 'jurisdiction' | 'direction' | 'procedure'>) => JSON.stringify([jurisdiction, direction, procedure]);
interface Done {
  record: CustomsCaseBody;
  unit: DeclarationUnitBody;
  version: SubmissionVersionBody;
}
/** 同一条线上报过的那几批，新的在前。 */
function declaredAlike(record: CustomsCaseBody, past: readonly CustomsCaseBody[]): Done[] {
  return past
    .filter((other) => other.case !== record.case && lineOf(other) === lineOf(record))
    .flatMap((other) => other.units.flatMap((unit) => (unit.submission ? [{ record: other, unit, version: unit.submission }] : [])))
    .sort((left, right) => Date.parse(right.version.fixedAt) - Date.parse(left.version.fixedAt));
}
/**
 * 资料与角色两份快照的引用。先例的写法里含着它自己的批次号或清关单，就换成这一张的；看不出按什么写的不照抄——照抄会让两批
 * 指着同一份资料。没有可照的写法时按这一批、这一张单自己的标识起。
 */
function referenceLike(done: Done | undefined, written: string | undefined, own: { unit: string; case: string }, fallback: string): string {
  if (!done || !written) return fallback;
  if (written.includes(done.unit.unit)) return written.split(done.unit.unit).join(own.unit);
  if (written.includes(done.record.case)) return written.split(done.record.case).join(own.case);
  return fallback;
}
const targetOf = (version: SubmissionVersionBody | undefined) => version?.attempts[version.attempts.length - 1]?.target ?? '';
const partiesOf = ({ roles }: CustomsCaseBody) => JSON.stringify(roles.map(({ role, party, authority }) => JSON.stringify([role, party, authority])).sort());
/** 这条线上答复过的是哪一家：参与方相同的先例都写同一家才带出来，几家都答过就留给人选。 */
function roleHeard(record: CustomsCaseBody, alike: readonly Done[]): string {
  const heard = new Set(alike.filter((done) => partiesOf(done.record) === partiesOf(record)).flatMap(({ unit }) => unit.results.flatMap(({ role }) => role ?? [])));
  return heard.size === 1 ? [...heard][0] : '';
}
const known = (words: readonly (string | undefined)[]) => [...new Set(words.flatMap((word) => word || []))].sort();
/** 填发出机构时列出来挑的。 */
export const rolesKnown = (past: readonly CustomsCaseBody[]): string[] => known(past.flatMap(({ units }) => units.flatMap(({ results }) => results.map(({ role }) => role))));
/** 填申报通道时列出来挑的。 */
export const targetsKnown = (past: readonly CustomsCaseBody[]): string[] => known(past.flatMap(({ units }) => units.map(({ submission }) => targetOf(submission))));

// ── 申报 ──

/** 一批在提交之前登过的两样；那时批次还没成形，清关单上带不出来，按批次号另问。 */
export interface Prepared {
  readiness?: UnitStatementBody;
  authority?: UnitStatementBody;
}
export type PreparedOf = (unit: string) => Prepared;
const triedNames = 30;
/** 成了形还没提交的那一批，自己带着就绪与授权。 */
const formedUnit = (record: Pick<CustomsCaseBody, 'units'>) => activeUnits(record).find(({ submission }) => !submission);
/** 撤销掉、要换一个批次重报的那一批。 */
export const lapsedUnit = (record: Pick<CustomsCaseBody, 'units'>) => liveUnits(record).find(lapsed);
/**
 * 下一批可以用哪几个批次号，另问就绪与授权时也照它问；成了形的自己带着，都报过了的没有下一批，都是空的。头一个由清关单号或要换掉
 * 的那一批定：断在半路再来一次，认得出是同一批，不会报出第二批。撤销过就绪或授权的批次号不能再用，才轮到后面的。重报的另起一串，
 * 不和没报过的那几件混用批次号。
 */
export function unitNames(record: Pick<CustomsCaseBody, 'case' | 'documentNumber' | 'units' | 'parcels'>): string[] {
  const gone = lapsedUnit(record);
  if (formedUnit(record) || (!gone && !undeclaredParcels(record).length)) return [];
  const taken = new Set(record.units.map(({ unit }) => unit));
  const base = gone ? gone.unit.replace(/-R\d+$/, '') : `DU-${caseNumberOf(record)}`;
  const names: string[] = [];
  for (let round = 1; names.length < triedNames; round += 1) {
    const name = gone ? `${base}-R${round}` : round === 1 ? base : `${base}-${round}`;
    if (!taken.has(name)) names.push(name);
  }
  return names;
}
export const spent = ({ readiness, authority }: Prepared): boolean => !!(readiness?.revokedAt || authority?.revokedAt);
export interface Declaring extends Prepared {
  unit: string;
  members: string[];
  /** 换掉的那一批。 */
  replaces?: DeclarationUnitBody;
}
/** 这张单下一批要报的：成了形还没提交的先报，再是撤销掉要重报的，再是一件都没报过的；都报过了是空。 */
export function nextDeclaration(record: CustomsCaseBody, preparedOf: PreparedOf): Declaring | null {
  const formed = formedUnit(record);
  if (formed) return { unit: formed.unit, members: formed.members, readiness: formed.readiness, authority: formed.authority };
  const names = unitNames(record);
  if (!names.length) return null;
  const usable = names.find((name) => !spent(preparedOf(name))) ?? names[names.length - 1];
  const gone = lapsedUnit(record);
  return { unit: usable, members: gone?.members ?? undeclaredParcels(record), ...(gone ? { replaces: gone } : {}), ...preparedOf(usable) };
}

export interface DeclareRow extends Row {
  members: string[];
  /** 就绪与授权是两本册，上一次停在半路时已经登过的不再登。 */
  ready: boolean;
  authorized: boolean;
  dossier: string;
  roles: string;
  target: string;
  handling: HandlingChoice;
  /** 换掉的那一批。 */
  replaces?: string;
}
export function declareRow(record: CustomsCaseBody, past: readonly CustomsCaseBody[], preparedOf: PreparedOf): DeclareRow | null {
  const next = nextDeclaration(record, preparedOf);
  if (!next) return null;
  const { unit, members, readiness, authority, replaces } = next;
  const last = declaredAlike(record, past)[0] as Done | undefined;
  const own = { unit, case: record.case };
  return {
    ...rowOf(record, unit),
    gaps: readiness?.revokedAt || authority?.revokedAt ? [`批次 ${unit} 撤销过，不能再用，换一个批次号`] : [],
    members,
    ready: !!readiness && !readiness.revokedAt,
    authorized: !!authority && !authority.revokedAt,
    dossier: referenceLike(last, last?.version.dossier, own, `DOSSIER/${unit}/v1`),
    roles: referenceLike(last, last?.version.roles, own, `ROLES/${record.case}/v1`),
    // 重报的先照它换掉的那一批，再照先例。
    target: targetOf(replaces?.submission) || targetOf(last?.version),
    handling: handlingChoiceOf(replaces?.handling) || lastHandlingChoice(past, record),
    ...(replaces ? { replaces: replaces.unit } : {}),
  };
}

// ── 递交与海关答复 ──

export interface ReceiptRow extends Row {
  version: string;
  /** 这一版是几时成的：递交不能早于它。 */
  fixedAt: string;
  attempt: number;
  sent: boolean;
  accepted: boolean;
  /** 册上记的递交与受理时间，没有是空串。 */
  sentAt: string;
  acceptedAt: string;
  role: string;
}
/** 报了、还没全部放行的那几批，各一行。 */
export function receiptRows(record: CustomsCaseBody, past: readonly CustomsCaseBody[]): ReceiptRow[] {
  return activeUnits(record).flatMap((unit) => {
    const version = unit.submission;
    if (!version || fullRelease(unit)) return [];
    const said = currentResults(unit);
    const torn = unit.results.some(({ standing, submissionVersion }) => standing === 'CONFLICTING' && submissionVersion === version.version);
    const taken = said.find(({ layer }) => layer === 'BUSINESS_ACCEPTANCE');
    const ruled = said.some(({ layer, release }) => layer === 'DISPOSITION_DECISION' || (release && release.kind !== 'FULL'));
    return [
      {
        ...rowOf(record, unit.unit),
        alone: torn ? '海关的答复前后不一' : ruled ? '海关另有决定，或只放行了一部分' : '',
        version: version.version,
        fixedAt: version.fixedAt,
        attempt: version.attempts[version.attempts.length - 1]?.sequence ?? 1,
        sent: version.attempts.some(({ sendFact }) => sendFact),
        accepted: !!taken,
        sentAt: version.attempts.reduce((at, { sendFact }) => sendFact?.sentAt ?? at, ''),
        acceptedAt: taken?.occurredAt ?? '',
        // 这一批自己答复过的那一家最准，没答过才照先例。
        role: said.reduce((heard, { role }) => role || heard, '') || roleHeard(record, declaredAlike(record, past)),
      },
    ];
  });
}

// ── 关单 ──

export type CloseState = 'CONCLUDED' | 'HANDED_OVER' | 'UNRESOLVED' | 'CONFLICT';
export const settled = (state: string) => state === 'CONCLUDED' || state === 'HANDED_OVER';
export interface CloseItem {
  obligation: string;
  state: CloseState;
  basis: string;
  handedTo?: string;
  conflictsWith?: string[];
  appliesFrom: string;
}
export interface CloseRow extends Row {
  /** 要先检查过的：哪一批、哪一步。 */
  checks: { unit: string; action: string; procedure: string }[];
  /** 核对清单建过没有。 */
  listed: boolean;
  held: ClosureObligationItemRecord[];
  /** 照先例带出来、这一次要登的。 */
  items: CloseItem[];
  /** 核对写在哪个范围上。 */
  scope: string;
  /** 各批都全部放行了的，最后一批是几时放的；没放全是空串。 */
  releasedAt: string;
  /** 没报进任何一批的那几件：说了不报才关得了。 */
  left: string[];
}
/** 清单上每一项此刻的那一版：后登的从它的起点起顶替前一版。 */
export function currentItems(items: readonly ClosureObligationItemRecord[] = []): ClosureObligationItemRecord[] {
  const latest = new Map<string, ClosureObligationItemRecord>();
  for (const item of items) {
    const seen = latest.get(item.obligation);
    if (!seen || Date.parse(item.appliesFrom) > Date.parse(seen.appliesFrom)) latest.set(item.obligation, item);
  }
  return items.filter((item) => latest.get(item.obligation) === item);
}
/** 凡登了要等放行的那几步：某一批另登的一份整份顶替随程序登的那份。 */
export function guardedActions(unit: string, procedure: string, gates: readonly GateConditionCatalogueRecord[]): string[] {
  const used = new Map<string, GateConditionCatalogueRecord>();
  for (const gate of gates) {
    if (gate.boundary !== procedure || (gate.scope !== everyBatch && gate.scope !== unit)) continue;
    if (gate.scope === unit || !used.has(gate.action)) used.set(gate.action, gate);
  }
  return [...used.values()].filter((gate) => !gate.notGuarded).map((gate) => gate.action);
}
const layerWords: Readonly<Record<string, string>> = { BUSINESS_ACCEPTANCE: '受理', RELEASE_RESULT: '放行' };
const layerItems: Readonly<Record<string, string>> = { BUSINESS_ACCEPTANCE: '申报', RELEASE_RESULT: '放行' };
/**
 * 关闭要核对哪几项、各凭什么，照同一条线上最近关掉的一张。先例上凭海关答复了结的，换成这一张同一层的答复；移交给别人的，只有
 * 由同一家报关时才照移——谁接下这件事是那份协议定的。凭别的东西了结的（例如税单），那张纸只管那一张单，留给人填。没有先例的
 * 按海关答复过的受理与放行各摆一项，单独办时由人核对增减。
 */
function closeItems(record: CustomsCaseBody, past: readonly CustomsCaseBody[], releasedAt: string, held: readonly ClosureObligationItemRecord[], nameOf: (party: string) => string): { items: CloseItem[]; missing: string[]; fresh: boolean } {
  const units = activeUnits(record);
  const done = new Set(held.map(({ obligation }) => obligation));
  // 同一层几条都作数时取最后那条；放行只认全部放行的，前面的部分放行不能当了结的凭据。
  const own = (layer: string) =>
    units
      .flatMap((unit) => (layer === 'RELEASE_RESULT' ? (fullRelease(unit) ?? []) : inForce(unit).filter(about(unit.unit)).filter((result) => result.layer === layer)))
      .filter(({ occurredAt }) => occurredAt)
      .sort((left, right) => timeOf(right) - timeOf(left))[0] as ExternalResultBody | undefined;
  const precedent = past
    .filter((other) => other.closure && other.case !== record.case && lineOf(other) === lineOf(record) && liveUnits(other).length === 1 && currentItems(other.checklist?.items).length > 0)
    .sort((left, right) => Date.parse(right.closure?.closedAt ?? '') - Date.parse(left.closure?.closedAt ?? ''))[0] as CustomsCaseBody | undefined;
  if (!precedent) {
    const items = Object.entries(layerItems).flatMap(([layer, obligation]): CloseItem[] => {
      const result = done.has(obligation) ? undefined : own(layer);
      return result?.occurredAt ? [{ obligation, state: 'CONCLUDED', basis: result.source, appliesFrom: result.occurredAt }] : [];
    });
    return { items, missing: [], fresh: true };
  }
  const [before] = liveUnits(precedent);
  const broker = handlingChoiceOf(before.handling);
  const sameBroker = broker !== '' && units.length > 0 && units.every(({ handling }) => handlingChoiceOf(handling) === broker);
  const items: CloseItem[] = [];
  const missing: string[] = [];
  for (const past of currentItems(precedent.checklist?.items)) {
    const { obligation } = past;
    if (done.has(obligation)) continue;
    if (past.state === 'HANDED_OVER') {
      if (sameBroker && past.handedTo) items.push({ obligation, state: 'HANDED_OVER', basis: past.basis, handedTo: past.handedTo, appliesFrom: releasedAt });
      else missing.push(`「${obligation}」上次交给${past.handedTo ? ` ${nameOf(past.handedTo)} ` : '别人'}办，这一张由谁报关和上次不同或没写`);
      continue;
    }
    const layer = before.results.find(({ source }) => source === past.basis)?.layer;
    const result = layer ? own(layer) : undefined;
    if (result?.occurredAt) items.push({ obligation, state: 'CONCLUDED', basis: result.source, appliesFrom: result.occurredAt });
    else missing.push(layer ? `「${obligation}」要凭海关${layerWords[layer] ?? '那一层'}的答复了结，这一张还没录` : `「${obligation}」要另填凭什么了结`);
  }
  return { items, missing, fresh: false };
}
/**
 * 检查项都过了，货能不能走还要看别处：海关放没放不在检查项里，没登检查项的步骤一查就算过；有没有被扣着也不在。单凭它说「能走」会让
 * 没放行、被扣着的货被人搬走。
 */
export const gatePassed = (unit: DeclarationUnitBody | undefined): string => (unit && fullRelease(unit) ? '海关这一关过了；有没有被扣着，货走的时候系统会一并查' : '检查项都过了，但海关还没全部放行，货先别走');
/** 这种报法定过哪几步要不要等放行没有：一步都没定的，货走到要查的那一步会被拦。 */
export const gatesSet = (unit: string, procedure: string, gates: readonly GateConditionCatalogueRecord[]): boolean => gates.some(({ boundary, scope }) => boundary === procedure && (scope === everyBatch || scope === unit));
/** 全部放行以后海关又有别的说法（附了条件、处置决定这些）：货可能又被扣下，要看清楚再关。交回那是哪一种，没有是空串。 */
export function ruledAfter(record: Pick<CustomsCaseBody, 'units'>): string {
  for (const unit of activeUnits(record)) {
    const release = fullRelease(unit);
    const later = release && inForce(unit).filter(about(unit.unit)).find((result) => (result.layer === 'PROCESS_DECISION' || result.layer === 'DISPOSITION_DECISION' || (result.release && result.release.kind !== 'FULL')) && timeOf(result) >= timeOf(release));
    if (later) return labelFor(later.release?.kind ?? later.layer ?? '');
  }
  return '';
}
/** 各批都全部放行了的，最后一批是几时放的；还有没放的是空串。撤销掉的不等它。 */
export function releasedAtOf(record: Pick<CustomsCaseBody, 'units'>): string {
  const releases = activeUnits(record).map(fullRelease);
  return !releases.length || releases.some((release) => !release) ? '' : releases.map(momentOf).reduce((late, at) => (Date.parse(at) > Date.parse(late) ? at : late));
}
/**
 * 还没关的一张要核对什么；关了的是空。`alone` 是不能照先例一起关、要人看着办的缘故，几样都写出来。海关没全部放行的也能关：退运、
 * 没收、不报了的，由人把各项怎么了结的写清楚。
 */
export function closeRow(record: CustomsCaseBody, past: readonly CustomsCaseBody[], gates: readonly GateConditionCatalogueRecord[], nameOf: (party: string) => string = (party) => party): CloseRow | null {
  const units = activeUnits(record);
  const releasedAt = releasedAtOf(record);
  if (record.closure) return null;
  const held = currentItems(record.checklist?.items);
  const open = held.filter(({ state }) => !settled(state));
  const { items, missing, fresh } = closeItems(record, past, releasedAt, held, nameOf);
  const left = undeclaredParcels(record);
  const later = ruledAfter(record);
  const alone = [
    ...(releasedAt ? [] : ['海关还没全部放行；退运、没收或不报了的，把各项怎么了结的写清楚再关']),
    ...(units.some(({ results }) => results.some(({ standing }) => standing === 'CONFLICTING')) ? ['海关的答复前后不一，先弄清哪一条作数'] : []),
    ...(later ? [`放行以后海关又有「${later}」，看清楚再关`] : []),
    ...(left.length ? [`还有 ${left.length} 件没报进任何一批`] : []),
    ...(units.length > 1 ? [`分成 ${units.length} 批报的，各批的凭据要逐项核对`] : []),
    ...(open.length ? [`${open.map(({ obligation }) => `「${obligation}」`).join('')}还没了结`] : []),
    ...(fresh ? ['这条线还没有关过的清关单可照'] : missing),
  ].join('；');
  return {
    ...rowOf(record, units[0]?.unit ?? ''),
    key: record.case,
    alone,
    // 没放行的查了也过不了，不拿它挡关单。
    checks: releasedAt ? units.flatMap(({ unit, procedure }) => guardedActions(unit, procedure, gates).map((action) => ({ unit, action, procedure }))) : [],
    listed: !!record.checklist,
    held,
    items,
    scope: units.length === 1 ? units[0].unit : caseNumberOf(record),
    releasedAt,
    left,
  };
}
