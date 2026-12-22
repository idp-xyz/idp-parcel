import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject, type UIEvent } from 'react';
import { createPortal } from 'react-dom';
import { useVirtualizer } from '@tanstack/react-virtual';
import { MoreHorizontal } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { periodText } from './agreement-period';
import { agreementStateWord, companyById, unitName, type SupplyAgreement, type SupplyNetwork } from './supplier-network';
import {
  barTextsOf,
  barToneOf,
  placeBarText,
  pullableBar,
  reminderFrom,
  renewalReachOf,
  renewalStopNear,
  renewalWords,
  timeRowAt,
  timeRowSpot,
  timeTicksOf,
  type BarTone,
  type RenewalReach,
  type RenewalStop,
  type TimeBar,
  type TimeLine,
  type TimeRow,
} from './supplier-timeline';
import { lifePercent, selectionOf, treeGroupLabel, type LifeScale, type SupplySelection } from './supplier-tree';
import { UnitMark } from './SupplierTree';
import { trackDrag } from './use-supply-drag';

const headHeight = 44;
const laneHeight = 28;
const rowHeight = (row: TimeRow) => (row.kind === 'company' ? 32 : 44 + (row.lanes - 1) * laneHeight);
/** 一格刻度至少这么宽，字才摆得下。 */
const tickWidth = 46;
const month = 30 * 86400000;

export interface SupplierTimelineProps {
  network: SupplyNetwork;
  rows: readonly TimeRow[];
  scale: LifeScale;
  now: number;
  /** 键盘光标与右栏里打开的那一样，都是 selectionText 的写法。 */
  current: string | null;
  selected: string | null;
  mayWrite: boolean;
  scroll: { ref: RefObject<HTMLDivElement | null>; style: object; onScroll: (event: UIEvent<HTMLDivElement>) => void };
  gridRef: RefObject<HTMLDivElement | null>;
  renewalIssueOf: (a: SupplyAgreement) => string;
  onSelect: (selection: SupplySelection) => void;
  onMenu: (selection: SupplySelection, companyId: string, x: number, y: number) => void;
  /** 右端拖到了哪天（含）。 */
  onRenew: (a: SupplyAgreement, until: string) => void;
}

// ── 图例 ────────────────────────────────────────────────────

/** 图例只说眼前画着的，没有的不占地方；怎么续签也只在有一条拖得动时才说。 */
export function TimelineKey({ rows, scale, mayWrite, renewalIssueOf, children }: Pick<SupplierTimelineProps, 'rows' | 'scale' | 'mayWrite' | 'renewalIssueOf'> & { children?: ReactNode }) {
  const pullable = mayWrite && rows.some((r) => r.kind === 'line' && pullableBar(r, scale, renewalIssueOf));
  const bars = rows.flatMap((r) => (r.kind === 'line' ? r.bars : []));
  const tones = new Set(bars.map((b) => barToneOf(b.agreement)));
  const late = [bars.some((b) => b.agreement.due) ? '即将到期' : '', bars.some((b) => b.agreement.lapsed) ? '已到期' : ''].filter(Boolean).join('、');
  const items: [string, BarTone | 'remind', boolean][] = [
    ['到期提醒期', 'remind', bars.some((b) => reminderFrom(b) !== null)],
    [late, 'warn', tones.has('warn')],
    ['还没生效', 'next', tones.has('next')],
    ['还没发布', 'draft', tones.has('draft')],
    ['已结束', 'past', tones.has('past')],
  ];
  return (
    <div role="group" aria-label="图例" className="sw-levels">
      {pullable ? <span className="text-idpxyz-breadcrumb">把右端向右拖就是续签。已发布的版本不变，续签另起新版</span> : null}
      <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1">
        {items.map(([label, tone, shown]) =>
          shown ? (
            <span key={tone} className="inline-flex items-center gap-1.5 whitespace-nowrap text-idpxyz-breadcrumb">
              <i aria-hidden className="sw-swatch" data-tone={tone} />
              {label}
            </span>
          ) : null,
        )}
        {children}
      </span>
    </div>
  );
}

// ── 拖动续签 ────────────────────────────────────────────────

interface Pull {
  key: string;
  reach: RenewalReach;
  stop: RenewalStop | null;
  words: ReturnType<typeof renewalWords>;
}

/** 按住右端往右拖，停在哪天就续签到哪天；松手只交出日子，表单由页面去开。 */
function useRenewalPull({ scale, now, trackRef, onRenew }: { scale: LifeScale; now: number; trackRef: RefObject<HTMLDivElement | null>; onRenew: SupplierTimelineProps['onRenew'] }) {
  const [pull, setPull] = useState<Pull | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);
  const placeGhost = () => {
    const ghost = ghostRef.current;
    if (!ghost) return;
    const { x, y } = pointer.current;
    ghost.style.left = Math.max(8, Math.min(window.innerWidth - ghost.offsetWidth - 8, x + 14)) + 'px';
    ghost.style.top = Math.max(8, Math.min(window.innerHeight - ghost.offsetHeight - 8, y + 18)) + 'px';
  };
  useLayoutEffect(placeGhost);
  const start = (event: PointerEvent, a: SupplyAgreement) => {
    if (event.button !== 0 || !trackRef.current) return;
    const track = trackRef.current;
    const reach = renewalReachOf(a, scale, now);
    // 抓在把手的哪一侧都从原截止日算起，不然一按下去日子就先跳几天。
    const grabbed = event.clientX - track.getBoundingClientRect().left;
    let stop: RenewalStop | null = null;
    cancel.current = trackDrag(event, {
      start: () => document.body.classList.add('sw-pulling'),
      move: (x, y) => {
        pointer.current = { x, y };
        const box = track.getBoundingClientRect();
        const at = Math.max(scale.from, reach.endsAt) + ((x - box.left - grabbed) / box.width) * (scale.to - scale.from);
        stop = renewalStopNear(reach, at);
        const words = renewalWords(reach, stop, at);
        setPull((last) => (last?.words.title === words.title && last.words.note === words.note ? last : { key: a.key, reach, stop, words }));
        placeGhost();
      },
      drop: () => {
        if (stop) onRenew(a, stop.until);
      },
      end: () => {
        document.body.classList.remove('sw-pulling');
        cancel.current = null;
        setPull(null);
      },
    });
  };
  return { pull, ghostRef, start };
}

// ── 图 ──────────────────────────────────────────────────────

export function SupplierTimeline(props: SupplierTimelineProps) {
  const { rows, scale, now, current, scroll, gridRef } = props;
  const id = useId();
  const trackRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const track = trackRef.current!;
    // 切到别的标签时宽度是零，留着原来的，切回来不闪。
    const measure = () => {
      if (track.clientWidth) setWidth(track.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, []);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.ref.current,
    estimateSize: (i) => rowHeight(rows[i]),
    getItemKey: (i) => rows[i].key,
    overscan: 12,
    scrollMargin: headHeight,
    scrollPaddingStart: headHeight,
    scrollPaddingEnd: 8,
    paddingEnd: 24,
  });
  // 行高随层数走，行换了要让它重新量。
  useLayoutEffect(() => virtual.measure(), [rows, virtual]);
  const at = timeRowAt(rows, current);
  const shown = useRef(current);
  useLayoutEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    if (at >= 0) virtual.scrollToIndex(at);
  }, [current, at, virtual]);
  const { pull, ghostRef, start } = useRenewalPull({ scale, now, trackRef, onRenew: props.onRenew });

  const perMonth = (width * month) / (scale.to - scale.from);
  const every = !width || perMonth * 3 >= tickWidth ? 3 : perMonth * 6 >= tickWidth ? 6 : 12;
  const ticks = useMemo(() => timeTicksOf(scale, every), [scale, every]);
  const today = lifePercent(scale, now);
  // 每行的刻度线画成背景，几十行不必各摆十来个元素。
  const grid = useMemo(() => {
    const color = (year: boolean) => (year ? 'var(--idpxyz-border)' : 'color-mix(in srgb, var(--idpxyz-border) 50%, transparent)');
    return {
      '--sw-lines': ticks.map((t) => `linear-gradient(${color(t.year)}, ${color(t.year)})`).join(', ') || 'none',
      '--sw-lines-at': ticks.map((t) => lifePercent(scale, t.at) + '% 0').join(', ') || '0 0',
    } as CSSProperties;
  }, [ticks, scale]);
  const items = virtual.getVirtualItems();
  return (
    <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="sw-scroll" data-pane="list">
      <div
        ref={gridRef}
        role="grid"
        aria-label="供应商协议有效期"
        aria-rowcount={rows.length + 1}
        aria-activedescendant={items.some((i) => i.index === at) ? id + at : undefined}
        tabIndex={0}
        className="sw-time"
        style={grid}
      >
        <div role="row" aria-rowindex={1} className="sw-time-row sw-time-head">
          <div role="columnheader" className="sw-time-name">
            协议，先到期的在前
          </div>
          <div ref={trackRef} role="columnheader" aria-label="有效期" className="sw-track">
            {ticks.map((t) => (
              <span key={t.at} className="sw-tick" style={{ left: lifePercent(scale, t.at) + '%' }}>
                {t.label}
              </span>
            ))}
            <span className="sw-now" style={{ left: today + '%' }}>
              今天
            </span>
          </div>
        </div>
        <div role="rowgroup" style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {items.map((item) => (
            <Row
              key={item.key}
              {...props}
              row={rows[item.index]}
              id={id + item.index}
              index={item.index}
              width={width}
              today={today}
              pull={pull}
              onPull={start}
              style={{ height: item.size, transform: `translateY(${item.start - headHeight}px)` }}
            />
          ))}
        </div>
      </div>
      {pull
        ? createPortal(
            <div ref={ghostRef} className="sw-ghost" data-tone={pull.words.tone} role="status">
              <div className="truncate type-value font-medium text-idpxyz-textBright">{pull.words.title}</div>
              <div className="type-body text-idpxyz-breadcrumb">{pull.words.note}</div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

interface RowProps extends SupplierTimelineProps {
  row: TimeRow;
  id: string;
  index: number;
  width: number;
  today: number;
  pull: Pull | null;
  onPull: (event: PointerEvent, a: SupplyAgreement) => void;
  style: CSSProperties;
}

function Row(props: RowProps) {
  const { row, network, current, selected, onSelect, onMenu } = props;
  const spot = timeRowSpot(row);
  const holds = (text: string | null) => text !== null && (row.kind === 'company' ? text === spot : row.bars.some((b) => 'agreement:' + b.agreement.key === text));
  const pulling = row.kind === 'line' && props.pull !== null && props.pull.key === row.tail?.agreement.key;
  const target = selectionOf(spot);
  const menuAt = (event: MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onMenu(target!, row.companyId, box.right - 208, box.bottom + 2);
  };
  return (
    <div
      role="row"
      id={props.id}
      aria-rowindex={props.index + 2}
      aria-selected={holds(selected)}
      data-kind={row.kind}
      data-key={row.key}
      data-current={holds(current) || undefined}
      data-pulling={pulling || undefined}
      className="sw-time-row sw-time-body"
      style={props.style}
      onClick={(e) => {
        if (target?.id && !(e.target instanceof Element && e.target.closest('button'))) onSelect(target);
      }}
      onContextMenu={(e) => {
        if (!target?.id || (e.target instanceof Element && e.target.closest('.sw-bar'))) return;
        e.preventDefault();
        onMenu(target, row.companyId, e.clientX, e.clientY);
      }}
    >
      <div role="rowheader" className="sw-time-name">
        {row.kind === 'company' ? <CompanyName network={network} companyId={row.companyId} count={row.count} /> : <LineName network={network} a={row.lead} />}
        {target?.id ? (
          <span className="sw-actions">
            <button type="button" tabIndex={-1} className="sw-icon" aria-haspopup="menu" aria-label="更多操作" title="更多操作" onClick={menuAt}>
              <MoreHorizontal aria-hidden className="h-4 w-4" />
            </button>
          </span>
        ) : null}
      </div>
      <div role="gridcell" className="sw-track">
        <u aria-hidden className="sw-today" style={{ left: props.today + '%' }} />
        {row.kind === 'line' ? <Bars {...props} row={row} pulling={pulling} /> : null}
      </div>
    </div>
  );
}

function CompanyName({ network, companyId, count }: { network: SupplyNetwork; companyId: string; count: number }) {
  const company = companyById(network, companyId);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2" title={company?.name}>
      <b className="truncate font-semibold text-idpxyz-textBright">{company?.short ?? treeGroupLabel(network, 'company', companyId)}</b>
      <span className="shrink-0 text-idpxyz-breadcrumb">{count} 份</span>
      {company?.closed ? <StatusPill label={company.closed} tone="muted" /> : null}
    </span>
  );
}

function LineName({ network, a }: { network: SupplyNetwork; a: SupplyAgreement }) {
  return (
    <>
      <UnitMark network={network} partyId={a.supplierId} />
      <span className="min-w-0 flex-1" title={a.name}>
        <span className="block truncate leading-5 text-idpxyz-textBright">{a.name}</span>
        <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">
          {a.supplierId ? unitName(network, a.supplierId) + ' · ' : ''}
          <span className="font-mono">{a.record.objectId}</span>
        </span>
      </span>
    </>
  );
}

function Bars({ row, scale, now, width, today, current, selected, mayWrite, renewalIssueOf, onSelect, onMenu, onPull, pull, pulling }: RowProps & { row: TimeLine; pulling: boolean }) {
  const { tail } = row;
  const px = (percent: number) => (percent / 100) * width;
  const top = (bar: TimeBar) => 10 + bar.lane * laneHeight;
  // 拖不动的不摆把手，续不了的缘由在右键菜单里说。
  const grip = mayWrite ? pullableBar(row, scale, renewalIssueOf) : null;
  return (
    <>
      {row.bars.map((bar, i) => {
        const a = bar.agreement;
        const self: SupplySelection = { kind: 'agreement', id: a.key };
        const left = lifePercent(scale, bar.from);
        const right = lifePercent(scale, bar.to);
        const next = row.bars.slice(i + 1).find((b) => b.lane === bar.lane);
        // 横跨今天的条，字从「今天」往后写：一列看下来对得齐，线也不压着字。
        const skip = bar.from < now && now < bar.to ? px(Math.max(0, today - left)) : 0;
        // 写在条外的也一样，已经过去的从「今天」的右边写起。
        const beside = Math.max(px(right - left) + 12, bar.to <= now ? px(today - left) + 8 : 0);
        const room = pulling && bar === tail ? 0 : px((next ? lifePercent(scale, next.from) : 100) - left) - beside - 4;
        const label = width ? placeBarText(barTextsOf(a, now), px(right - left) - skip - 16, room) : null;
        const remind = reminderFrom(bar);
        const striped = remind === null ? 0 : right - lifePercent(scale, Math.max(remind, bar.from));
        const days = a.record.profile?.reminderDays ?? 30;
        const many = row.bars.length > 1;
        const words = `${a.record.version} ${agreementStateWord(a)}，${periodText(a.startsAt, a.endsAt)}`;
        return (
          <button
            key={a.key}
            type="button"
            tabIndex={-1}
            className="sw-bar"
            data-agreement={a.key}
            data-tone={barToneOf(a)}
            data-before={bar.from < scale.from || undefined}
            data-beyond={bar.to > scale.to || undefined}
            data-picked={(many && selected === 'agreement:' + a.key) || undefined}
            data-at={(many && current === 'agreement:' + a.key) || undefined}
            aria-label={words}
            title={words + (remind === null ? '' : `\n到期前 ${days} 天提醒`)}
            style={{ left: left + '%', width: right - left + '%', top: top(bar) }}
            onClick={() => onSelect(self)}
            onContextMenu={(e) => {
              e.preventDefault();
              onMenu(self, row.companyId, e.clientX, e.clientY);
            }}
          >
            {striped > 0 ? <i aria-hidden className="sw-bar-remind" style={{ width: (striped / (right - left)) * 100 + '%' }} /> : null}
            {label ? (
              <span className="sw-bar-text" data-outside={label.outside || undefined} style={{ left: label.outside ? beside : skip + 8 }}>
                {label.text}
              </span>
            ) : null}
          </button>
        );
      })}
      {pulling && pull?.stop ? (
        <span
          aria-hidden
          className="sw-bar"
          data-tone="draft"
          data-preview
          style={{ left: lifePercent(scale, pull.reach.startsAt) + '%', width: lifePercent(scale, pull.stop.at) - lifePercent(scale, pull.reach.startsAt) + '%', top: top(tail!) }}
        >
          <span className="sw-bar-text" style={{ left: 8 }}>
            新版
          </span>
        </span>
      ) : null}
      {grip ? (
        <span
          aria-hidden
          className="sw-grip"
          title="向右拖，续签到新的截止日"
          style={{ left: lifePercent(scale, pulling && pull?.stop ? pull.stop.at : grip.to) + '%', top: top(grip) - 3 }}
          onPointerDown={(e) => onPull(e, grip.agreement)}
        />
      ) : null}
    </>
  );
}
