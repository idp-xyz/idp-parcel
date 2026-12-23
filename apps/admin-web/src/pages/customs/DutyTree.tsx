// 「税费与扣货」左边那棵树：一个报关批次一组，四步各写被什么拦着；底下一笔税费一行、一条扣货一行。
import { Hand, Landmark, PackageX, Receipt, type LucideIcon } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { labelFor } from '../../vocabulary/status';
import { dayText } from '../party/party-network';
import { Two } from '../party/party-workspace-parts';
import { WorkspaceTree, type LineLook, type NextStep, type TreeStage } from '../party/WorkspaceTree';
import { guardedSteps, stepLabel } from './customs-book';
import { checkText, stateWords, type DutyEntry } from './duty-book';
import { batchNote, batchTitle, decisionTitle, dutyTitle, heldFrom, holdReason, holdStep, holdTitle, sourceText, stopWords, type DutyRow } from './duty-tree';

const tones = { bad: 'text-[color:var(--ds-status-danger-fg)]', warn: 'text-[color:var(--ds-status-warning-fg)]', quiet: 'text-idpxyz-breadcrumb' };
const Cell = ({ text, tone }: { text: string; tone: keyof typeof tones }) => (text ? <span className={`block truncate type-body ${tones[tone]}`}>{text}</span> : null);
const Line = ({ icon: Icon, first, second }: { icon: LucideIcon; first: string; second?: string }) => (
  <span className="flex min-w-0 items-center gap-2">
    <Icon aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
    <Two first={first} second={second} title={[first, second].filter(Boolean).join('\n')} />
  </span>
);

/** 一笔税费现在是什么情形，一句话。 */
export function dutyLine(duty: DutyEntry, nameOf: (reference: string) => string): string {
  // 整批登的「不用付」自己占一行，它免掉的那几笔照实说是哪儿来的。
  if (duty.state === 'waived') return duty.duty && !duty.waiver?.duty ? `这一批登过不用付：${duty.waiver?.noPayBasis ?? ''}` : (duty.waiver?.noPayBasis ?? '');
  if (duty.state === 'unassigned') return duty.before ? '海关改过这笔税费，按新的再定一次' : '海关核了税，还没定谁付';
  const told = duty.told!;
  const who = `${nameOf(told.obligor)}付，${nameOf(told.target)}办`;
  if (duty.state === 'unpaid') return who;
  const check = duty.checks[0];
  return `${duty.state === 'paid' ? `${dayText(check.verifiedAt)} 对上了` : checkText(check)} · ${who}`;
}

export function DutyTree({
  rows,
  width,
  nameOf,
  nextOf,
  blind,
  ...rest
}: TreeStage & {
  rows: readonly DutyRow[];
  width: number;
  current: string | null;
  selected: string | null;
  nameOf: (reference: string) => string;
  nextOf: (row: DutyRow) => NextStep | null;
  /** 扣货没读到：不写「不拦」。 */
  blind: boolean;
  onPick: (row: DutyRow) => void;
  onToggle: (row: DutyRow) => void;
  onMenu: (row: DutyRow, x: number, y: number) => void;
}) {
  const look = (row: DutyRow): LineLook => {
    const base = { selectable: true, next: nextOf(row) };
    if (row.kind === 'batch') {
      const { batch } = row;
      return {
        ...base,
        kind: 'group',
        folds: row.open !== undefined,
        spaced: true,
        marks: { 'data-past': batch.open || batch.tasks.length ? undefined : '' },
        name: (
          <span className="block min-w-0" title={`${batchTitle(batch)}\n${batchNote(batch)}`}>
            <b className="block truncate font-semibold text-idpxyz-textBright">{batchTitle(batch)}</b>
            <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{batchNote(batch)}</span>
          </span>
        ),
        cell: (column) => {
          const stop = batch.stops.find((one) => one.step === column);
          const words = stopWords(stop);
          return <Cell {...words} text={blind && stop && !stop.held && !stop.tax && !stop.unset ? '' : words.text} />;
        },
      };
    }
    if (row.kind === 'duty') {
      const { duty } = row;
      const state = stateWords[duty.state];
      const line = dutyLine(duty, nameOf);
      return {
        ...base,
        kind: 'agreement',
        name: <Line icon={Receipt} first={dutyTitle(duty)} second={duty.duty && duty.result?.rawSemantics ? sourceText(duty.duty) : undefined} />,
        words: (
          <span className="flex min-w-0 items-center gap-2" title={line}>
            <StatusPill label={state.label} tone={state.tone} />
            <span className="min-w-0 truncate type-body text-idpxyz-text">{line}</span>
          </span>
        ),
      };
    }
    if (row.kind === 'decision') {
      const { decision } = row;
      return {
        ...base,
        kind: 'agreement',
        name: <Line icon={Landmark} first={decisionTitle(decision)} second={`${labelFor(decision.layer ?? '')} · ${dayText(decision.occurredAt ?? decision.recordedAt)}`} />,
        words: <span className="block truncate type-body text-idpxyz-breadcrumb">{row.batch.torn.has(decision.source) ? '和海关另一份说法对不上，先弄清哪一份作数' : '没有照它扣货；看原文，要扣的点「扣货」'}</span>,
      };
    }
    const { hold } = row;
    const from = heldFrom(row.batch, hold);
    return {
      ...base,
      kind: 'agreement',
      spaced: true,
      marks: { 'data-past': hold.open.length ? undefined : '' },
      name: <Line icon={hold.by === 'customs' ? Landmark : hold.open.length ? Hand : PackageX} first={holdReason(hold)} second={`${holdTitle(hold)}${hold.internal ? ` · ${hold.internal.source}` : ''} · ${dayText(hold.since)} 起${from ? ` · 扣的是 ${from} 那一批` : ''}`} />,
      cell: (column) => <Cell {...holdStep(row.batch, hold, column)} />,
    };
  };
  const wide = width >= 1000 ? 124 : width >= 860 ? 96 : 78;
  return <WorkspaceTree {...rest} label="各批税费与扣货" heading="报关批次" nameWidth={270} endWidth={104} rows={rows} columns={guardedSteps.map((step) => ({ key: step, header: stepLabel(step), width: wide }))} look={look} />;
}
