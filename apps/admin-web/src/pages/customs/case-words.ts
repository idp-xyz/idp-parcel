// 清关单页上怎么说（纯函数，node:test 直接跑）：走到哪一步、海关怎么答的、放行检查卡在什么上、哪一队是哪一步。

import { labelFor } from '../../vocabulary/status';
import type { AdmissionJudgementBody, CaseStep, CredentialRecord, CustomsCaseBody, DeclarationUnitBody, ExternalResultBody, MemberMeasurementNowBody, ResultStanding, SubmissionVersionBody } from './api';
import { activeUnits, currentItems, currentResults, lapsedUnit, momentOf, ruledAfter, settled, undeclaredParcels, type Prepared } from './case-plan';
import type { CaseTask } from './cases-address';
import type { Pill } from '../operations/handling-units';
import { formatInstant } from '../moment';

// ── 走到哪一步 ──

export const taskSteps: Readonly<Partial<Record<CaseTask, CaseStep>>> = { review: 'REVIEW', declare: 'DECLARE', lodge: 'LODGE', receipt: 'AWAIT_RECEIPT', close: 'CLOSE' };
/** 顶上几队，照一张单从建到关的先后；要人看的排最前。 */
export const taskWords: Readonly<Record<CaseTask, { text: string; unit: string; why: string; none: string }>> = {
  review: { text: '要人看', unit: '张', why: '海关的答复前后不一、只放了一部分、另有决定，或者没发出去', none: '没有要人看的' },
  establish: { text: '待建单', unit: '票', why: '跨境运单在这一侧要立清关单，还没有建', none: '没有待建的清关单' },
  declare: { text: '待申报', unit: '张', why: '还没提交申报，或有货没报完、撤销了要重报', none: '没有待申报的' },
  lodge: { text: '待递交', unit: '张', why: '申报提交好了，还没记过递给海关', none: '没有待递交的' },
  receipt: { text: '等海关', unit: '张', why: '递给海关了，等受理与放行的回执', none: '没有在等海关的' },
  close: { text: '待关单', unit: '张', why: '海关全部放行了，核对完就能关', none: '没有待关的单' },
  stuck: { text: '货走不了', unit: '件', why: '放行检查没过，货停在那一步', none: '没有卡在放行检查上的货' },
};
export const stepPills: Readonly<Record<CaseStep, Pill>> = {
  REVIEW: { label: '要人看', tone: 'warn' },
  DECLARE: { label: '待申报', tone: 'warn' },
  LODGE: { label: '待递交', tone: 'warn' },
  AWAIT_RECEIPT: { label: '等海关', tone: 'muted' },
  CLOSE: { label: '待关单', tone: 'warn' },
  CLOSED: { label: '已关单', tone: 'good' },
};
const said = (result: ExternalResultBody) => result.rawSemantics?.trim() || labelFor(result.layer ?? '');
const latest = (results: readonly ExternalResultBody[]) => [...results].sort((a, b) => Date.parse(momentOf(b)) - Date.parse(momentOf(a)))[0] as ExternalResultBody | undefined;
/** 要人看的是哪一处；看不出来的说一句笼统的。 */
export function reviewWhy(record: Pick<CustomsCaseBody, 'units'>): string {
  for (const unit of activeUnits(record)) {
    const version = unit.submission;
    if (!version) continue;
    const mine = unit.results.filter(({ submissionVersion }) => submissionVersion === version.version);
    if (mine.some(({ standing }) => standing === 'CONFLICTING')) return '海关的答复前后不一，先弄清哪一条作数';
    const part = currentResults(unit).find(({ release }) => release && release.kind !== 'FULL');
    if (part) return part.release?.kind === 'CONDITIONAL' ? `海关附了条件：${part.release.condition ?? said(part)}` : '海关只放行了一部分';
    const last = latest(currentResults(unit));
    if (last?.layer === 'PROCESS_DECISION' || last?.layer === 'DISPOSITION_DECISION') return `${labelFor(last.layer)}：${said(last)}`;
    if (version.attempts.some(({ sendFact }) => sendFact?.outcome === 'FAILED')) return '申报没发出去';
  }
  return '海关的答复要人看一眼';
}
/** 一张单此刻怎样，说成一句。`prepared` 是还没提交的那一批登过的就绪与授权；没读到就不说到那么细。 */
export function caseNote(record: CustomsCaseBody, prepared?: Prepared | null): string {
  switch (record.nextStep) {
    case 'REVIEW':
      return reviewWhy(record);
    case 'DECLARE': {
      const gone = lapsedUnit(record);
      const which = gone ? `批次 ${gone.unit} 撤销了，换一个批次重报` : activeUnits(record).length ? `还有 ${undeclaredParcels(record).length} 件没报` : '';
      const state = !prepared ? (which ? '' : '还没提交申报') : prepared.authority && !prepared.authority.revokedAt ? '资料齐了、授权了，等提交' : prepared.readiness && !prepared.readiness.revokedAt ? '资料齐了，等授权' : '资料还没核对';
      return [which, state].filter(Boolean).join('，');
    }
    case 'LODGE':
      return '提交好了，还没递给海关';
    case 'AWAIT_RECEIPT': {
      const layers = new Set(activeUnits(record).flatMap((unit) => currentResults(unit).map(({ layer }) => layer)));
      return layers.has('BUSINESS_ACCEPTANCE') ? '海关受理了，等放行' : layers.has('REGULATORY_RECEIPT') ? '海关收到了，等受理' : '递过去了，等海关受理';
    }
    case 'CLOSE': {
      const open = currentItems(record.checklist?.items).filter(({ state }) => !settled(state)).length;
      const later = ruledAfter(record);
      return later ? `放行以后海关又有「${later}」，看清楚再关` : open ? `有 ${open} 项核对还没了结` : '海关放行了，核对完就关';
    }
    case 'CLOSED':
      return record.closure ? `${formatInstant(record.closure.closedAt)} 关的` : '';
    default:
      return '';
  }
}

// ── 海关答复 ──

const standingPills: Readonly<Record<ResultStanding, Pill>> = {
  IN_FORCE: { label: '作数', tone: 'good' },
  CONFLICTING: { label: '前后不一', tone: 'warn' },
  UNATTRIBUTABLE: { label: '对不上单', tone: 'warn' },
  SUPERSEDED: { label: '更正掉了', tone: 'muted' },
};
/** 换版那一小段里，还没换过来的那一边答的回执不带这一格：照实说没判，不让整页打不开。 */
export const standingPill = (standing: ResultStanding | undefined): Pill => (standing && standingPills[standing]) || { label: '还没判', tone: 'muted' };
export const standingOptions = (Object.keys(standingPills) as ResultStanding[]).map((value) => ({ value, label: standingPills[value].label }));
export const layerOptions = ['REGULATORY_RECEIPT', 'BUSINESS_ACCEPTANCE', 'PROCESS_DECISION', 'ASSESSED_DUTY', 'RELEASE_RESULT', 'DISPOSITION_DECISION'].map((value) => ({ value, label: labelFor(value) }));
/** 这条答复说的是什么：放行的说放到什么程度，别的说是哪一层。 */
export const resultTitle = ({ release, layer }: Pick<ExternalResultBody, 'release' | 'layer'>): string => (release ? labelFor(release.kind) : layer ? labelFor(layer) : '没说清是哪一种');
const manualMark = 'MANUAL/';
export const sourceText = (source: string): string => (source.startsWith(manualMark) ? source.slice(manualMark.length) : source);
/** 核对凭的是什么：凭海关答复了结的说成那一条答复，别的照写的念。 */
export function basisText(basis: string, { units }: Pick<CustomsCaseBody, 'units'>): string {
  const result = units.flatMap(({ results }) => results).find(({ source }) => source === basis);
  return result ? `海关「${resultTitle(result)}」的答复` : sourceText(basis);
}

// ── 申报的毛重 ──

const weight = ({ grossWeight, grossWeightUnit }: Pick<MemberMeasurementNowBody, 'grossWeight' | 'grossWeightUnit'>) => `${grossWeight} ${grossWeightUnit}`;
/** 一件申报时按多重报的、哪边称的，现在还是不是那个数。`now` 另问来：空的是还没问到，不当成没变。 */
export function weightText({ memberWeights }: Pick<SubmissionVersionBody, 'memberWeights'>, moves: readonly MemberMeasurementNowBody[] | undefined, parcel: string): string {
  const declared = memberWeights.find((each) => each.parcel === parcel);
  const now = moves?.find((each) => each.parcel === parcel);
  const first = declared ? `申报毛重 ${weight(declared)}（${formatInstant(declared.measuredAt)} 称的）` : '申报时没称过';
  switch (now?.state) {
    case 'CHANGED':
      return `${first}，${declared ? '后来又称了' : '后来称出'} ${weight(now)}`;
    case 'NONE_NOW':
      return `${first}，那条称重后来作废了`;
    case 'UNDETERMINED':
      return `${first}，现在有几条称重，说不准用哪一条`;
    case 'UNAVAILABLE':
      return `${first}，现在的称重没读到`;
    default:
      return first;
  }
}
/** 申报以后重量变了的有几件。 */
export const weightMoved = (moves: readonly MemberMeasurementNowBody[] | undefined): number => moves?.filter(({ state }) => state === 'CHANGED' || state === 'NONE_NOW').length ?? 0;

// ── 放行检查 ──

export function answerPill(answer: string): Pill {
  return { label: labelFor(answer), tone: answer === 'ADMITTED' || answer === 'NOT_GUARDED' ? 'good' : 'warn' };
}
/** 卡在什么上：没过的那几项各说各的缘故；都过了是空。 */
export function stuckOn({ findings }: Pick<AdmissionJudgementBody, 'findings'>): string {
  return findings
    .filter(({ answer }) => answerPill(answer).tone === 'warn')
    .map(({ action, answer, bases }) => `${labelFor(action)}：${[...new Set(bases.map(({ cause }) => labelFor(cause, 'admission-cause')))].join('、') || labelFor(answer)}`)
    .join('；');
}

// ── 监管凭证 ──

export function credentialPill({ validFrom, validTo }: Pick<CredentialRecord, 'validFrom' | 'validTo'>, now: number): Pill {
  if (Date.parse(validTo) <= now) return { label: '过期了', tone: 'warn' };
  if (Date.parse(validFrom) > now) return { label: '还没到日子', tone: 'muted' };
  const days = Math.ceil((Date.parse(validTo) - now) / 86_400_000);
  return days <= 30 ? { label: `还有 ${days} 天到期`, tone: 'warn' } : { label: '有效', tone: 'good' };
}
