// 清关批量办理的盘算（纯函数，node:test 直接跑）：一张清关单走到哪一步、这一步要交的格能从哪里带出来、还缺什么。
//
// 批量办的仍是那几个运营决定口，一张单一份决定，各认各的授予；这里只省掉逐张抄标识。能带的只有三种来路：这张单自己的标识、
// 册上已有的海关结果、同一条线（辖区、方向、监管程序）上办过的那几张怎么写。来路不唯一或没有的就说缺什么，不替人挑。

import type {
  ClosureObligationCatalogueRecord,
  ClosureObligationItemRecord,
  CustomsCaseBody,
  ExternalResultBody,
  GateConditionCatalogueRecord,
  ReadinessJudgmentRecord,
  SubmissionAuthorityRecord,
  SubmissionVersionBody,
} from './api';
import { caseEstablishmentPrefill, type CaseEstablishmentSources } from './case-establishment-form';
import { handlingChoiceOf, lastHandlingChoice, type HandlingChoice } from './declaration-handling';
import { caseNumberOf } from './record-rows';
import { supersededObligationVersions, type RegisterRow } from './register-rows';

export interface BatchBooks {
  cases: readonly CustomsCaseBody[];
  submissions: readonly SubmissionVersionBody[];
  results: readonly ExternalResultBody[];
  readiness: readonly ReadinessJudgmentRecord[];
  authorities: readonly SubmissionAuthorityRecord[];
  catalogues: readonly ClosureObligationCatalogueRecord[];
  gates: readonly GateConditionCatalogueRecord[];
}

interface CaseRow {
  key: string;
  record: CustomsCaseBody;
  number: string;
  unit: string;
  /** 非空就不能一起办：每一句说缺什么、去哪里补。 */
  gaps: string[];
}

export interface DeclareRow extends CaseRow {
  /** 就绪与授权是两本册，上一次停在半路时已经登过的不再登。 */
  ready: boolean;
  authorized: boolean;
  dossier: string;
  roles: string;
  target: string;
  handling: HandlingChoice;
}

export interface ReceiptRow extends CaseRow {
  version: string;
  attempt: number;
  sent: boolean;
  accepted: boolean;
  role: string;
}

export interface CloseItem {
  obligation: string;
  state: 'CONCLUDED' | 'HANDED_OVER';
  basis: string;
  handedTo?: string;
  appliesFrom: string;
}

export interface CloseRow extends CaseRow {
  releasedAt: string;
  /** 这个程序登过、确实要等放行的那几步。 */
  actions: string[];
  catalogued: boolean;
  items: CloseItem[];
}

export interface EstablishRow {
  key: string;
  waybill: string;
  side: string;
  jurisdiction: string;
  direction: string;
  procedure: string;
  obligation: string;
  parcels: string[];
  roles: { role: string; party: string; authority: string }[];
  gaps: string[];
}

export interface CasePlan {
  declare: DeclareRow[];
  receipt: ReceiptRow[];
  close: CloseRow[];
  /** 拆成几个报关批次的单：哪一批走到哪一步各不相同，留在各签逐批办。 */
  severalUnits: number;
}

const routeOf = (record: CustomsCaseBody): string => JSON.stringify([record.jurisdiction, record.direction, record.procedure]);

/** 一张单只报一批时批次号由清关单号定：断在半路再来一次，认得出是同一批，不会报出第二批。 */
export function batchUnitOf(record: CustomsCaseBody): string {
  return record.units[0]?.unit ?? `DU-${record.documentNumber ?? record.case}`;
}

/** 还作数的海关结果：归得上版本、与同层不矛盾、没被更正过。 */
export function standingResults(results: readonly ExternalResultBody[], version: string): ExternalResultBody[] {
  const corrected = new Set(results.filter((result) => result.correctionInForce).map((result) => result.correctsSource));
  return results.filter(
    (result) => result.submissionVersion === version && !result.unattributable && !result.layerConflict && !corrected.has(result.source),
  );
}

interface Done {
  record: CustomsCaseBody;
  unit: string;
  version: SubmissionVersionBody;
}

/** 同一条线上报过的那几张，新的在前。 */
function declaredAlike(record: CustomsCaseBody, books: BatchBooks, currentOf: ReadonlyMap<string, SubmissionVersionBody>): Done[] {
  const route = routeOf(record);
  return books.cases
    .filter((other) => other.case !== record.case && routeOf(other) === route)
    .flatMap((other) =>
      other.units.flatMap(({ unit }) => {
        const version = currentOf.get(unit);
        return version ? [{ record: other, unit, version }] : [];
      }),
    )
    .sort((left, right) => Date.parse(right.version.fixedAt) - Date.parse(left.version.fixedAt));
}

/**
 * 资料与角色两份快照的引用。先例的写法里含着它自己的批次号或清关单，就换成这一张的；看不出按什么写的不照抄——照抄会让两批
 * 指着同一份资料。没有可照的写法时按这一批、这一张单自己的标识起。
 */
function referenceLike(precedent: Done | undefined, written: string | undefined, own: { unit: string; case: string }, fallback: string): string {
  if (!precedent || !written) return fallback;
  if (written.includes(precedent.unit)) return written.split(precedent.unit).join(own.unit);
  if (written.includes(precedent.record.case)) return written.split(precedent.record.case).join(own.case);
  return fallback;
}

function lastTarget(version: SubmissionVersionBody | undefined): string {
  return version?.attempts[version.attempts.length - 1]?.target ?? '';
}

const partiesOf = (record: CustomsCaseBody): string =>
  JSON.stringify(record.roles.map(({ role, party, authority }) => JSON.stringify([role, party, authority])).sort());

/** 这条线上发过回执的机构：参与方相同的先例都写同一家才带出来，几家都收过就留给人选。 */
function rolesHeard(record: CustomsCaseBody, alike: readonly Done[], results: readonly ExternalResultBody[]): string {
  const same = new Set(alike.filter((done) => partiesOf(done.record) === partiesOf(record)).map((done) => done.version.version));
  const heard = new Set(results.flatMap((result) => (result.role && same.has(result.submissionVersion ?? '') ? [result.role] : [])));
  return heard.size === 1 ? [...heard][0] : '';
}

/** 填发出机构时列出来挑的。 */
export function receiptRoles(results: readonly ExternalResultBody[]): string[] {
  return [...new Set(results.flatMap((result) => (result.role ? [result.role] : [])))].sort();
}

/** 填申报通道时列出来挑的。 */
export function declarationTargets(submissions: readonly SubmissionVersionBody[]): string[] {
  return [...new Set(submissions.map(lastTarget).filter((target) => target !== ''))].sort();
}

/** 一份核对清单上每项义务此刻的那一版。 */
function currentItems(catalogue: ClosureObligationCatalogueRecord | undefined): ClosureObligationItemRecord[] {
  if (!catalogue) return [];
  const superseded = supersededObligationVersions(catalogue.items);
  return catalogue.items.filter((item) => !superseded.has(item));
}

/** 凡登了要等放行的那几步：某批次另登的一份整份顶替随程序登的那份。 */
function guardedSteps(unit: string, procedure: string, gates: readonly GateConditionCatalogueRecord[]): string[] {
  const inForce = new Map<string, GateConditionCatalogueRecord>();
  for (const gate of gates) {
    if (gate.boundary !== procedure || (gate.scope !== '*' && gate.scope !== unit)) continue;
    if (gate.scope === unit || !inForce.has(gate.action)) inForce.set(gate.action, gate);
  }
  return [...inForce.values()].filter((gate) => !gate.notGuarded).map((gate) => gate.action);
}

const layerWords: Record<string, string> = { BUSINESS_ACCEPTANCE: '受理', RELEASE_RESULT: '放行' };

/**
 * 关闭要核对哪几项、各凭什么，照同一条线上最近关掉的一张。先例上凭海关结果了结的，换成这一张同一层的结果；移交给别人的，只有
 * 由同一家报关时才照移——谁接下这件事是那份协议定的。凭别的东西了结的（例如税单），那张纸只管那一张单，留给人填。
 */
function closeItems(
  row: { record: CustomsCaseBody; results: readonly ExternalResultBody[]; releasedAt: string; held: readonly ClosureObligationItemRecord[] },
  books: BatchBooks,
): { items: CloseItem[]; gaps: string[] } {
  const catalogueOf = new Map(books.catalogues.map((catalogue) => [catalogue.case, catalogue]));
  const route = routeOf(row.record);
  const precedent = books.cases
    .filter((other) => other.closure && other.case !== row.record.case && other.units.length === 1 && routeOf(other) === route)
    .sort((left, right) => Date.parse(right.closure?.closedAt ?? '') - Date.parse(left.closure?.closedAt ?? ''))
    .find((other) => currentItems(catalogueOf.get(other.case)).length > 0);
  if (!precedent) return { items: [], gaps: ['这条线还没有关过的清关单可照，先到「运营决定」签办一张'] };

  const settled = new Set(row.held.map((item) => item.obligation));
  const handling = handlingChoiceOf(row.record.units[0]?.handling);
  const sameBroker = handling !== '' && handling === handlingChoiceOf(precedent.units[0]?.handling);
  const items: CloseItem[] = [];
  const gaps: string[] = [];
  for (const past of currentItems(catalogueOf.get(precedent.case))) {
    if (settled.has(past.obligation)) continue;
    if (past.state === 'HANDED_OVER') {
      if (sameBroker && past.handedTo) {
        items.push({ obligation: past.obligation, state: 'HANDED_OVER', basis: past.basis, handedTo: past.handedTo, appliesFrom: row.releasedAt });
      } else gaps.push(`「${past.obligation}」上次移交给了 ${past.handedTo ?? '别人'}，这一张由谁报关和上次不同或没写，逐张登`);
      continue;
    }
    const layer = books.results.find((result) => result.source === past.basis)?.layer;
    if (!layer) {
      gaps.push(`「${past.obligation}」要另填依据，逐张登`);
      continue;
    }
    const own = row.results.find((result) => result.layer === layer && result.occurredAt);
    if (own?.occurredAt) items.push({ obligation: past.obligation, state: 'CONCLUDED', basis: own.source, appliesFrom: own.occurredAt });
    else gaps.push(`「${past.obligation}」要凭海关${layerWords[layer] ?? '那一层'}结果了结，这一张还没录`);
  }
  return { items, gaps };
}

/** 没关的清关单各走到哪一步。 */
export function casePlan(books: BatchBooks): CasePlan {
  const plan: CasePlan = { declare: [], receipt: [], close: [], severalUnits: 0 };
  const currentOf = new Map(books.submissions.filter((version) => version.isCurrent).map((version) => [version.unit, version]));
  const readinessOf = new Map(books.readiness.map((judgment) => [judgment.unit, judgment]));
  const authorityOf = new Map(books.authorities.map((authority) => [authority.unit, authority]));
  const catalogueOf = new Map(books.catalogues.map((catalogue) => [catalogue.case, catalogue]));

  for (const record of books.cases) {
    if (record.closure) continue;
    if (record.units.length > 1) {
      plan.severalUnits += 1;
      continue;
    }
    const unit = batchUnitOf(record);
    const row: CaseRow = { key: record.case, record, number: caseNumberOf(record), unit, gaps: [] };
    const version = currentOf.get(unit);
    const alike = declaredAlike(record, books, currentOf);

    if (!version) {
      const judgment = readinessOf.get(unit);
      const authority = authorityOf.get(unit);
      const own = { unit, case: record.case };
      const last = alike[0] as Done | undefined;
      if (judgment?.revokedAt) row.gaps.push('申报就绪撤销过，逐张办');
      if (authority?.revokedAt) row.gaps.push('提交授权已经失效，逐张办');
      plan.declare.push({
        ...row,
        ready: judgment !== undefined && !judgment.revokedAt,
        authorized: authority !== undefined && !authority.revokedAt,
        dossier: referenceLike(last, last?.version.dossier, own, `DOSSIER/${unit}/v1`),
        roles: referenceLike(last, last?.version.roles, own, `ROLES/${record.case}/v1`),
        target: lastTarget(last?.version),
        handling: lastHandlingChoice(books.cases, record),
      });
      continue;
    }

    const results = standingResults(books.results, version.version);
    const release = results.find((result) => result.release);
    const contested = books.results.some(
      (result) => result.submissionVersion === version.version && (result.layerConflict || result.layer === 'DISPOSITION_DECISION'),
    );
    if (contested) row.gaps.push('海关结果互相矛盾，或下过处置决定，逐张看');
    if (release) {
      const held = currentItems(catalogueOf.get(record.case));
      const releasedAt = release.occurredAt ?? release.recordedAt;
      if (release.release?.kind !== 'FULL') row.gaps.push('海关只放行了一部分或附了条件，逐张办');
      const open = held.filter((item) => item.state !== 'CONCLUDED' && item.state !== 'HANDED_OVER');
      if (open.length > 0) row.gaps.push(`${open.map((item) => `「${item.obligation}」`).join('')}还没了结，逐张办`);
      const { items, gaps } = closeItems({ record, results, releasedAt, held }, books);
      plan.close.push({
        ...row,
        gaps: [...row.gaps, ...gaps],
        releasedAt,
        actions: guardedSteps(unit, version.procedure, books.gates),
        catalogued: catalogueOf.has(record.case),
        items,
      });
      continue;
    }

    plan.receipt.push({
      ...row,
      version: version.version,
      attempt: version.attempts[version.attempts.length - 1]?.sequence ?? 1,
      sent: version.attempts.some((attempt) => attempt.sendFact),
      accepted: results.some((result) => result.layer === 'BUSINESS_ACCEPTANCE'),
      role: rolesHeard(record, alike, books.results),
    });
  }
  return plan;
}

/** 待建的各票：同一票同一侧同一条规则的几件合成一张，每格照「建立清关单」那张表单的带法。 */
export function establishRows(pending: readonly RegisterRow[], sources: CaseEstablishmentSources, now: Date = new Date()): EstablishRow[] {
  const rows = new Map<string, EstablishRow>();
  for (const { values } of pending) {
    const key = JSON.stringify([values.shipmentRequest, values.direction, values.jurisdiction, values.procedure]);
    if (rows.has(key)) continue;
    const prefill = caseEstablishmentPrefill(values, sources, now);
    const obligation = String(prefill.obligation ?? '');
    const roles = prefill.roles as EstablishRow['roles'];
    const gaps: string[] = [];
    // 规则那一格有话，就是这一侧用哪条规则、件数齐不齐还要人看；合在一起办会建出两张或漏件，而建好就改不了。
    if (values.candidates !== '') gaps.push(values.candidates);
    if (obligation === '') gaps.push('关务义务带不出来');
    if (roles.some((role) => role.role === '' || role.party === '' || role.authority === '')) {
      gaps.push('这个客户在这条线上没有可照的参与方，先逐张建一张');
    }
    rows.set(key, {
      key,
      waybill: values.waybill,
      side: values.side,
      jurisdiction: values.jurisdiction,
      direction: values.direction,
      procedure: values.procedure,
      obligation,
      parcels: values.waybillParcels.split('\n'),
      roles,
      gaps,
    });
  }
  return [...rows.values()];
}
