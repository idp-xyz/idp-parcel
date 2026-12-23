// 「网络与网点」左边那三棵树：线路按服务分、网点带出从它出发的运输、服务区域按国家分。
import type { PointerEvent } from 'react';
import { ArrowDown, MapPin, MapPinned, Truck, Warehouse } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { countryLabel } from '../refdata-names';
import { dayText } from '../party/party-network';
import { Two } from '../party/party-workspace-parts';
import { Quiet, WorkspaceTree, type LineLook, type NextStep, type TreeColumn, type TreeStage } from '../party/WorkspaceTree';
import { clockText, lineTitle, nodeName, problemAt, shownOf, spanText, type AreaEntry, type Halt, type Held, type NetworkBook, type Part } from './network-book';
import { timeZoneLabel } from './network-rows';
import { lineMinutes, standingWords, type NetworkRow, type NetworkShow } from './network-tree';

const nameWidths = { lines: 270, nodes: 250, areas: 220, list: 0 };
// 每一档都按「名称列、行尾、各列加间隔」算过放得下，不横着滚。
const columnsAt = (show: NetworkShow, width: number): TreeColumn[] =>
  show === 'lines'
    ? [
        { key: 'state', header: '走不走得通', width: width >= 1000 ? 280 : width >= 750 ? 220 : 150 },
        ...(width >= 680 ? [{ key: 'time', header: '全程', width: 100 }] : []),
        ...(width >= 935 ? [{ key: 'cost', header: '成本价', width: width >= 1230 ? 240 : 170 }] : []),
        ...(width >= 1155 ? [{ key: 'dest', header: '派到哪', width: 150 }] : []),
      ]
    : show === 'nodes'
      ? [
          { key: 'time', header: '处理／路上', width: width >= 850 ? 150 : 120 },
          ...(width >= 786 ? [{ key: 'delivery', header: '末端派送', width: 140 }] : []),
          ...(width >= 1030 ? [{ key: 'areas', header: '收派哪里', width: 170 }] : []),
          { key: 'used', header: '用在', width: width >= 850 ? 130 : 104 },
        ]
      : [
          { key: 'postal', header: '邮编开头', width: width >= 975 ? 240 : 130 },
          ...(width >= 640 ? [{ key: 'collects', header: '揽收', width: width >= 975 ? 170 : 130 }] : []),
          ...(width >= 782 ? [{ key: 'delivers', header: '派送', width: width >= 975 ? 170 : 130 }] : []),
          ...(width >= 1090 ? [{ key: 'used', header: '用在', width: 100 }] : []),
        ];

export const partMinutes = (part: Part) => (part.minutes === undefined ? '' : part.kind === 'stop' ? (part.minutes === 0 ? '不停留' : `处理 ${spanText(part.minutes)}`) : spanText(part.minutes));
export const costText = (reference: string) => reference.replace('/', ' ');
export const postalText = (area: Pick<AreaEntry, 'prefixes'>) => (area.prefixes.length ? area.prefixes.join('、') : '全境');
const areaText = (area: AreaEntry) => `${countryLabel(area.country)}${area.prefixes.length ? ' ' + area.prefixes.join('、') : ''}`;
export const haltText = (halt: Halt) => {
  const { kind, effectiveAt, liftedAt } = halt.record;
  const word = kind === 'CLOSURE' ? '关闭' : kind === 'SCOPE_ADJUSTMENT' ? '范围调整' : '停运';
  return halt.state === 'coming' ? `${dayText(effectiveAt ?? '')} 起${word}` : `${word}${liftedAt ? `到 ${dayText(liftedAt)}` : '中'}`;
};
/** 网点、运输、区域此刻能不能用：能用的不写。 */
export function usableNote(held: Held, halts: readonly Halt[] = []): { label: string; tone: 'warn' | 'info' | 'muted' } | null {
  const halt = halts.find((h) => h.state === 'on') ?? halts.find((h) => h.state === 'coming');
  if (!held.now && !held.next) return { label: '不用了', tone: 'muted' };
  if (!held.now) return { label: `${dayText(held.next?.effectiveFrom ?? '')} 起用`, tone: 'info' };
  return halt ? { label: haltText(halt), tone: 'warn' } : null;
}

export function NetworkTree({
  book,
  show,
  rows,
  width,
  scopeName,
  nextOf,
  verdictAt,
  lift,
  heading,
  ...rest
}: TreeStage & {
  book: NetworkBook;
  show: NetworkShow;
  rows: readonly NetworkRow[];
  width: number;
  current: string | null;
  selected: string | null;
  scopeName: (scope: string) => string;
  nextOf: (row: NetworkRow) => NextStep | null;
  /** 正拖着一个网点压在这一行上。 */
  verdictAt: (key: string) => string | undefined;
  /** 网点拿得起来：放到另一个网点上就连一条运输。 */
  lift: ((node: string) => { start: (event: PointerEvent) => void; held: boolean }) | null;
  heading: string;
  onPick: (row: NetworkRow) => void;
  onToggle: (row: NetworkRow) => void;
  onMenu: (row: NetworkRow, x: number, y: number) => void;
}) {
  const names = (codes: readonly string[]) => codes.map((code) => nodeName(book, code)).join('、');
  const Line = ({ icon: Icon, first, second, strong }: { icon: typeof MapPin; first: string; second?: string; strong?: boolean }) => (
    <span className="flex min-w-0 items-center gap-2">
      <Icon aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />
      {strong ? (
        <span className="min-w-0">
          <b className="block truncate font-semibold text-idpxyz-textBright" title={first}>
            {first}
          </b>
          {second ? <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{second}</span> : null}
        </span>
      ) : (
        <Two first={first} second={second} title={first} />
      )}
    </span>
  );
  const Note = ({ held, halts }: { held: Held; halts?: readonly Halt[] }) => {
    const note = usableNote(held, halts);
    return note ? <StatusPill label={note.label} tone={note.tone} /> : null;
  };
  const look = (row: NetworkRow): LineLook => {
    const base = { selectable: true, next: nextOf(row) };
    switch (row.kind) {
      case 'service': {
        const { service } = row;
        const rule = service.rules.length === 1 ? shownOf(service.rules[0]) : undefined;
        return {
          ...base,
          kind: 'group',
          folds: true,
          name: (
            <b className="block truncate font-semibold text-idpxyz-textBright" title={scopeName(service.scope)}>
              {scopeName(service.scope)}
            </b>
          ),
          words: (
            <span className="block truncate type-body text-idpxyz-text">
              {service.rules.length > 1
                ? `有 ${service.rules.length} 份选线规则在用，选不出来`
                : rule
                  ? `挑成本最低的${rule.comparisonCurrency ? `，换算成 ${rule.comparisonCurrency} 比` : ''}${rule.freezeRemainingSegments === undefined ? '；没定还剩几段路时不再改道' : ''}`
                  : service.follows
                    ? '跟着整个网络产品的选线规则'
                    : service.coming
                      ? `选线规则 ${dayText(service.coming.next?.effectiveFrom ?? '')} 起用`
                      : '还没定几条线路里怎么选'}
            </span>
          ),
        };
      }
      case 'line': {
        const { line } = row;
        const state = standingWords(line, dayText);
        const due = line.parts.filter((p) => p.kind === 'leg' || (p.kind === 'delivery' && !line.shown.segments?.length));
        const priced = due.filter((p) => p.kind !== 'stop' && p.cost).length;
        return {
          ...base,
          kind: 'agreement',
          marks: { 'data-past': line.standing === 'ended' ? '' : undefined },
          name: <Two first={lineTitle(book, line)} second={line.route.length > 2 ? `经 ${names(line.route.slice(1, -1))}` : line.code} title={line.code} />,
          cell: (column) => {
            if (column === 'time') return <Quiet>{lineMinutes(line)}</Quiet>;
            if (column === 'cost') return <Quiet>{!due.length ? '' : priced === due.length ? (due.length === 1 ? '挂了' : `${due.length} 段都挂了`) : `差 ${due.length - priced} 段`}</Quiet>;
            if (column === 'dest') return <Quiet>{[...new Set(line.destinations.map((a) => countryLabel(a.country)))].join('、')}</Quiet>;
            return (
              <span className="flex min-w-0 flex-col items-start gap-0.5" title={state.note || undefined}>
                <StatusPill label={state.label} tone={state.tone} />
                {state.note ? <span className="block max-w-full truncate type-caption leading-4 text-idpxyz-breadcrumb">{state.note}</span> : null}
              </span>
            );
          },
        };
      }
      case 'part': {
        const { part, line } = row;
        const problem = problemAt(line, part);
        const name =
          part.kind === 'stop' ? (
            <Line icon={MapPin} first={part.node?.name ?? part.code} />
          ) : part.kind === 'leg' ? (
            <Line icon={ArrowDown} first={`到 ${nodeName(book, part.to)}`} />
          ) : (
            <Line icon={Truck} first="派送给收件人" />
          );
        return {
          ...base,
          kind: 'part',
          name,
          cell: (column) => {
            if (column === 'time') return <Quiet>{partMinutes(part)}</Quiet>;
            if (column === 'cost') return <Quiet>{part.kind !== 'stop' && part.cost ? `${costText(part.cost.reference)}${part.zone ? ` · ${part.zone.zone} 区` : ''}` : ''}</Quiet>;
            if (column !== 'state') return null;
            const note = problem ? (problem.here ?? problem.say) : part.kind === 'stop' ? (part.cutoff === undefined ? '' : `${clockText(part.cutoff)} 截单`) : part.kind === 'delivery' && part.departure !== undefined ? `${clockText(part.departure)} 出车` : '';
            return (
              <span className={'block truncate type-body ' + (problem ? 'text-[color:var(--ds-status-warning-fg)]' : 'text-idpxyz-text')} title={problem?.say ?? (note || undefined)}>
                {note}
              </span>
            );
          },
        };
      }
      case 'node': {
        const { node } = row;
        const times = node.calendar && shownOf(node.calendar);
        const held = lift?.(node.code);
        return {
          ...base,
          kind: 'group',
          folds: true,
          marks: { 'data-place': row.key, 'data-past': !node.now && !node.next ? '' : undefined },
          lift: held,
          drop: verdictAt(row.key),
          name: <Line icon={Warehouse} first={node.name} second={timeZoneLabel(node.zone)} strong />,
          cell: (column) => {
            if (column === 'time') return <Two first={times?.processingMinutes === undefined ? '没写处理多久' : times.processingMinutes ? `处理 ${spanText(times.processingMinutes)}` : '不停留'} second={times?.cutoffLocalMinute === undefined ? '' : `${clockText(times.cutoffLocalMinute)} 截单`} />;
            if (column === 'delivery') return <Two first={times?.deliveryMinutes === undefined ? '' : spanText(times.deliveryMinutes)} second={times?.deliveryDepartureLocalMinute === undefined ? '' : `${clockText(times.deliveryDepartureLocalMinute)} 出车`} />;
            if (column === 'areas') return <Two first={node.collects.length ? `收 ${node.collects.map(areaText).join('、')}` : ''} second={node.delivers.length ? `派 ${node.delivers.map(areaText).join('、')}` : ''} />;
            return (
              <span className="flex min-w-0 flex-col items-start gap-0.5">
                <Note held={node} halts={node.halts} />
                <Quiet>{node.lines.length ? `${node.lines.length} 条线路` : '没有线路经过'}</Quiet>
              </span>
            );
          },
        };
      }
      case 'connection': {
        const { connection } = row;
        const times = connection.calendar && shownOf(connection.calendar);
        return {
          ...base,
          kind: 'agreement',
          marks: { 'data-past': !connection.now && !connection.next ? '' : undefined },
          name: <Line icon={ArrowDown} first={`到 ${nodeName(book, connection.to)}`} second={connection.code} />,
          cell: (column) => {
            if (column === 'time') return <Quiet>{times?.bufferMinutes === undefined ? '没写路上多久' : spanText(times.bufferMinutes)}</Quiet>;
            if (column !== 'used') return null;
            return (
              <span className="flex min-w-0 flex-col items-start gap-0.5">
                <Note held={connection} halts={connection.halts} />
                <Quiet>{connection.lines.length ? `${connection.lines.length} 条线路` : '没有线路用它'}</Quiet>
              </span>
            );
          },
        };
      }
      case 'country':
        return {
          ...base,
          selectable: false,
          kind: 'group',
          folds: true,
          name: <b className="block truncate font-semibold text-idpxyz-textBright">{countryLabel(row.country)}</b>,
          words: <span className="type-body text-idpxyz-breadcrumb">{row.areas.length} 个区域</span>,
        };
      case 'area': {
        const { area } = row;
        const note = usableNote(area);
        return {
          ...base,
          kind: 'agreement',
          marks: { 'data-past': !area.now && !area.next ? '' : undefined },
          name: <Line icon={MapPinned} first={area.code} second={note?.label} />,
          cell: (column) => {
            if (column === 'postal') return <Quiet>{postalText(area)}</Quiet>;
            if (column === 'collects') return <Quiet>{names(area.origins)}</Quiet>;
            if (column === 'delivers') return <Quiet>{names(area.destinations)}</Quiet>;
            return <Quiet>{area.lines.length ? `${area.lines.length} 条线路` : ''}</Quiet>;
          },
        };
      }
    }
  };
  return <WorkspaceTree {...rest} label={{ lines: '各项服务的线路', nodes: '网点和运输', areas: '服务区域', list: '' }[show]} nameWidth={nameWidths[show]} endWidth={104} heading={heading} rows={rows} columns={columnsAt(show, width)} look={look} />;
}
