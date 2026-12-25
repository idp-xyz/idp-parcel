// 异常页上怎么说（纯函数，node:test 直接跑）：信号停在哪一步、对客户走到哪一步、案件谁在办，哪一队是哪几步。

import { labelFor } from '../../vocabulary/status';
import { formatInstant } from '../moment';
import type { Pill } from '../operations/handling-units';
import type { ParcelNumberCell } from '../shipment-request/parcel-numbers';
import { parcelNoOf } from '../shipment-request/ref-no';
import type { CaseEvidenceRecord, CustomerNoticeStage, ExceptionCaseRecord, SignalEpisodeRecord, SignalNoticeRecord, SignalStep } from '../visibility/case-api';
import type { ExceptionTask } from './exceptions-address';

export type Who = (operator: string | undefined) => string;

export const taskWords: Readonly<Record<ExceptionTask, { text: string; unit: string; why: string; none: string }>> = {
  review: { text: '要复核', unit: '条', why: '还没归到案件的异常：该办的立案，办着的并进去，已经过去的结束掉', none: '没有要复核的异常' },
  respond: { text: '待接单', unit: '件', why: '立了案，还没有人接', none: '没有待接单的案件' },
  progress: { text: '处理中', unit: '件', why: '有人接了，还没关', none: '没有在处理的案件' },
  notify: { text: '要告诉客户', unit: '条', why: '规则定了要告诉客户，还没告诉到', none: '没有要告诉客户的' },
};

// ── 信号 ──

export const reviewSteps: readonly SignalStep[] = ['REVIEW', 'ATTACH'];
const stepPills: Readonly<Record<SignalStep, Pill>> = {
  REVIEW: { label: '要复核', tone: 'warn' },
  ATTACH: { label: '等并案', tone: 'warn' },
  WATCH: { label: '不用立案', tone: 'muted' },
  ON_CASE: { label: '立了案', tone: 'good' },
  OVER: { label: '过去了', tone: 'muted' },
};
export const stepOptions = (Object.keys(stepPills) as SignalStep[]).map((value) => ({ value, label: stepPills[value].label }));
/** 换版那一小段里，还没换过来的那一边答的行不带这一格：照实说没说，不让整页打不开。 */
const unsaid: Pill = { label: '还没说', tone: 'muted' };
export const signalPill = ({ step }: Pick<SignalEpisodeRecord, 'step'>): Pill => (step && stepPills[step]) || unsaid;
export const kindWord = (kind: string) => labelFor(kind, 'exception-signal');
export const confidenceWord = (confidence: string) => labelFor(confidence, 'signal-confidence');
type CaseRef = { caseId: string; documentNumber?: string };
export const caseName = ({ documentNumber, caseId }: CaseRef) => documentNumber ?? caseId;
export function signalNote(row: Pick<SignalEpisodeRecord, 'step' | 'triage' | 'case' | 'endedAt' | 'releaseBasis'>): string {
  switch (row.step) {
    case 'REVIEW':
      return row.triage ? '规则说要人看过再定' : '规则里没有这一种，要人定';
    case 'ATTACH':
      return '规则说并进办着的案件，还没定是哪件';
    case 'WATCH':
      return '规则说记着就行';
    case 'ON_CASE':
      return row.case ? `${caseName(row.case)}，${casePhaseWord(row.case.phase)}` : '';
    case 'OVER':
      return row.endedAt ? `${formatInstant(row.endedAt)} 结束的${row.releaseBasis ? `：${row.releaseBasis}` : ''}` : '';
    default:
      return '';
  }
}

// ── 告诉客户 ──

const noticePills: Readonly<Record<CustomerNoticeStage, Pill>> = {
  SEND_FAILED: { label: '没发出去', tone: 'warn' },
  TO_SEND: { label: '要告诉客户', tone: 'warn' },
  AWAITING_AUTHORIZATION: { label: '等确认能说', tone: 'warn' },
  NOT_JUDGED: { label: '还没看要不要说', tone: 'muted' },
  SENT: { label: '告诉了', tone: 'good' },
  CONFIRMED: { label: '客户确认了', tone: 'good' },
  WITHHELD: { label: '不告诉客户', tone: 'muted' },
};
const stages = Object.keys(noticePills) as CustomerNoticeStage[];
/** 要人办的几步。 */
export const openStages: readonly CustomerNoticeStage[] = ['SEND_FAILED', 'TO_SEND', 'AWAITING_AUTHORIZATION'];
/** 照规则看过的：看过不告诉的也算。 */
export const judgedStages = stages.filter((stage) => stage !== 'NOT_JUDGED');
export const stageOptions = judgedStages.map((value) => ({ value, label: noticePills[value].label }));
export const noticePill = (stage: CustomerNoticeStage | undefined): Pill => (stage && noticePills[stage]) || unsaid;
/** 一件案件上几条信号各走到一步，摆最急的那一步。 */
export const urgentStage = (notices: readonly CustomerNoticeStage[] | undefined): CustomerNoticeStage | undefined => stages.find((stage) => notices?.includes(stage));
/** 怎么告诉的、什么时候之前要告诉到。`now` 过了期限的说出来。 */
export function noticeNote(notice: SignalNoticeRecord | undefined, now: number): string {
  if (!notice) return '';
  const { stage, manualRecord, deadline, channel } = notice;
  if (stage === 'SENT' || stage === 'CONFIRMED') return manualRecord ? `${manualRecord.method}告诉的` : channel ? `走 ${labelFor(channel)} 发的` : '';
  if (stage === 'WITHHELD') return '规则说不告诉';
  if (!deadline || !openStages.includes(stage)) return '';
  const due = formatInstant(deadline, { precision: 'minute' });
  return Date.parse(deadline) < now ? `已经过了 ${due} 的期限` : `要在 ${due} 前告诉到`;
}

/** 写的是客户名的，认成那几个客户账户：一家公司可以有几个。外文名称不分大小写。 */
export const customersNamed = (term: string, customers: ReadonlyMap<string, string>): string[] => (term ? [...customers].filter(([, name]) => name.toLowerCase().includes(term.toLowerCase())).map(([account]) => account) : []);

// ── 案件 ──

const phasePills: Readonly<Record<string, Pill>> = {
  AWAITING_RESPONSE: { label: '待接单', tone: 'warn' },
  IN_PROGRESS: { label: '处理中', tone: 'warn' },
  CLOSED: { label: '已关闭', tone: 'good' },
};
export const openPhases = ['AWAITING_RESPONSE', 'IN_PROGRESS'] as const;
export const casePhaseWord = (phase: string) => phasePills[phase]?.label ?? labelFor(phase);
export const casePill = ({ phase, mergedInto }: Pick<ExceptionCaseRecord, 'phase' | 'mergedInto'>): Pill => (mergedInto ? { label: '并走了', tone: 'muted' } : (phasePills[phase] ?? { label: labelFor(phase), tone: 'muted' }));
export const conclusionWord = (conclusion: string) => labelFor(conclusion, 'case-conclusion');
export function caseNote(row: ExceptionCaseRecord, who: Who): string {
  if (row.mergedInto) return `并进了 ${row.mergedIntoNumber ?? row.mergedInto}`;
  if (row.phase === 'AWAITING_RESPONSE') return `等 ${row.responsibleTeam} 的人接`;
  if (row.phase === 'IN_PROGRESS') return row.firstResponseBy ? `${who(row.firstResponseBy)}在办` : `${row.responsibleTeam} 在办`;
  return row.conclusion ? conclusionWord(row.conclusion) : '';
}
/** 这条信号是怎么到这件案件上的。 */
export function linkageText({ linkage, linkedBy, grounds }: { linkage: string; linkedBy?: string; grounds?: string }, who: Who): string {
  if (linkage === 'AUTO_ESTABLISHED') return '照规则自动立的';
  return `${linkedBy ? who(linkedBy) : '有人'}${linkage === 'ATTACHED' ? '并进来的' : '立的'}${grounds ? `：${grounds}` : ''}`;
}

// ── 证据 ──

const appraisalPills: Readonly<Record<string, Pill>> = {
  RECEIVED: { label: '还没评', tone: 'warn' },
  CREDITED: { label: '采信', tone: 'good' },
  DISCREDITED: { label: '不采信', tone: 'muted' },
};
export const appraisalPill = ({ appraisal }: Pick<CaseEvidenceRecord, 'appraisal'>): Pill => appraisalPills[appraisal] ?? { label: labelFor(appraisal), tone: 'muted' };

type NumbersOf = (parcel: string) => Pick<ParcelNumberCell, 'documentNumber'>;
export const goodsName = (parcel: string, numberOf: NumbersOf) => numberOf(parcel).documentNumber ?? parcelNoOf(parcel);
/** 几件一起列的：同一票里的几件运单号一样，后面带上包裹号才分得开。 */
export const goodsNames = (parcels: readonly string[], numberOf: NumbersOf) => {
  const held = new Set(parcels);
  const counts = new Map<string, number>();
  for (const parcel of held) counts.set(goodsName(parcel, numberOf), (counts.get(goodsName(parcel, numberOf)) ?? 0) + 1);
  return (parcel: string) => {
    const name = goodsName(parcel, numberOf);
    return (counts.get(name) ?? 0) > (held.has(parcel) ? 1 : 0) ? `${name} 包裹 ${parcelNoOf(parcel)}` : name;
  };
};
/** 单说一件货的，运单号底下写明是哪个包裹。 */
export const parcelNote = (numberOf: NumbersOf) => (parcel: string) => (numberOf(parcel).documentNumber ? `包裹 ${parcelNoOf(parcel)}` : '');
