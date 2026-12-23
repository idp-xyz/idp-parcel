// 「汇率与燃油费率」左边那一棵：按种类分，一项一行，看得到现在按多少算、比上一期差多少、还差哪一步。
import { ArrowLeftRight, Fuel, TicketPercent, type LucideIcon } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { Pair, Quiet, WorkspaceTree, type LineLook, type NextStep, type TreeColumn, type TreeStage } from '../party/WorkspaceTree';
import { Two } from '../party/party-workspace-parts';
import type { RateRow } from './rate-book';
import { kindWord } from './RateSheet';
import { periodMomentText, scheduleText, seriesValueText, valueChangeText, valueStandingOf } from './series-values';

const icons: Record<string, LucideIcon> = { EXCHANGE_RATE: ArrowLeftRight, FUEL_RATE: Fuel, PUBLISHED_AMOUNT: TicketPercent };

const columnsAt = (width: number): TreeColumn[] => [
  { key: 'value', header: '现在按多少算', width: width >= 700 ? 150 : 110 },
  ...(width >= 860 ? [{ key: 'change', header: '比上一期', width: 168 }] : []),
  ...(width >= 1040 ? [{ key: 'schedule', header: '多久公布一次', width: 120 }] : []),
  { key: 'state', header: '到哪一步', width: width >= 1040 ? 270 : width >= 860 ? 220 : width >= 760 ? 260 : width >= 700 ? 210 : 130 },
];

export function RateTree({
  rows,
  count,
  width,
  asOf,
  nextOf,
  over,
  ...rest
}: TreeStage & {
  rows: readonly RateRow[];
  count: number;
  width: number;
  asOf: string;
  current: string | null;
  selected: string | null;
  nextOf: (row: RateRow) => NextStep | null;
  /** 拖着文件悬在哪一行上。 */
  over: string | null;
  onPick: (row: RateRow) => void;
  onToggle: (row: RateRow) => void;
  onMenu: (row: RateRow, x: number, y: number) => void;
}) {
  const look = (row: RateRow): LineLook => {
    const next = nextOf(row);
    if (row.kind === 'group') {
      const Icon = icons[row.rate] ?? TicketPercent;
      return {
        kind: 'group',
        selectable: false,
        name: (
          <span className="flex min-w-0 items-center gap-2">
            <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-idpxyz-hover text-idpxyz-breadcrumb">
              <Icon className="h-3.5 w-3.5" />
            </span>
            <b className="truncate font-semibold text-idpxyz-textBright">{kindWord(row.rate)}</b>
            <span className="shrink-0 type-body text-idpxyz-breadcrumb">{row.count} 项</span>
          </span>
        ),
        words: null,
        next,
      };
    }
    const { series } = row;
    const { currentPeriod: period, previousPeriod: before, upcomingPeriod: after } = series;
    const standing = valueStandingOf(series, asOf);
    const said = (value: string) => seriesValueText(series.kind, value, series.currency);
    return {
      kind: 'agreement',
      selectable: true,
      marks: { 'data-place': row.key },
      drop: over === row.key ? 'go over' : undefined,
      name: <Two first={series.seriesId} second={series.registeredVersionCount > 1 ? `登过 ${series.registeredVersionCount} 版` : '登过 1 版'} />,
      cell: (column) => {
        if (column === 'value') return period ? <Pair first={<span className="font-medium tabular-nums text-idpxyz-textBright">{said(period.value)}</span>} second={`${periodMomentText(period.startsAt)} 起`} /> : <Quiet>—</Quiet>;
        if (column === 'change') return before ? <Pair first={<span className="tabular-nums">{period ? valueChangeText(series.kind, period.value, before.value, series.currency) : '—'}</span>} second={`上一期 ${said(before.value)}`} /> : <Quiet>{period ? '第一期' : '—'}</Quiet>;
        if (column === 'schedule') return series.standing === undefined ? <Quiet>—</Quiet> : <Quiet>{scheduleText(series.schedule)}</Quiet>;
        const why = [standing.detail, after && period ? `${periodMomentText(after.startsAt)} 起 ${said(after.value)}` : ''].filter(Boolean).join('；');
        return (
          <span className="flex min-w-0 flex-col items-start gap-0.5" title={why || undefined}>
            <StatusPill label={standing.label} tone={standing.tone} />
            {why ? <span className="block max-w-full truncate type-caption leading-4 text-idpxyz-breadcrumb">{why}</span> : null}
          </span>
        );
      },
      next,
    };
  };
  return (
    <WorkspaceTree
      {...rest}
      label="汇率与费率"
      nameWidth={210}
      endWidth={104}
      heading={
        <>
          编号
          {count ? <span className="whitespace-nowrap text-idpxyz-text">{count} 项</span> : null}
        </>
      }
      rows={rows}
      columns={columnsAt(width)}
      look={look}
    />
  );
}
