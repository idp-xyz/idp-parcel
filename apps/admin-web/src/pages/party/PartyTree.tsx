import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject, type UIEventHandler } from 'react';
import { ArrowDown, ArrowUp, Building2, ChevronRight, CircleAlert, CircleDashed, GripVertical, Handshake, History, ListChecks, MapPin, MoreHorizontal, Plus, Truck, X } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { StatusPill } from '../../components/StatusPill';
import { PartyTile, partyRoleTileKind } from './party-role-visuals';
import { ReadyBar } from './SupplierTree';
import { trackDrag } from './use-supply-drag';
import { PageSelectAllCheckbox } from '../../templates/selection-checkbox';
import type { PageSelectionState } from '../../templates/list-selection';
import type { Column } from './party-tree-columns';
import { CopyText, Logo, Two, under } from './party-workspace-parts';
import {
  companyOf,
  dayText,
  dimensionLabels,
  dimensions,
  groupLabel,
  groupReady,
  issueNames,
  leadOf,
  linkPill,
  looseHints,
  missingOf,
  placeDimension,
  readyText,
  roleCounts,
  roleName,
  rolesOf,
  spanText,
  stagePills,
  stepsOf,
  unitOf,
  waits,
  untilText,
  type Book,
  type Dimension,
  type Link,
  type Relation,
  type Row,
  type Sort,
  type Task,
  type Unit,
} from './party-network';
import { nextLabels } from './party-next-steps';
import type { PartyDrag } from './use-party-drag';

// ── 层级条 ──────────────────────────────────────────────────

export function Levels({ order, onChange, children }: { order: readonly Dimension[]; onChange: (next: Dimension[]) => void; children?: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ dimension: Dimension; slot: number | null } | null>(null);
  const [focusAfter, setFocusAfter] = useState<Dimension | null>(null);
  useLayoutEffect(() => {
    if (!focusAfter) return;
    bar.current?.querySelector<HTMLElement>(`[data-dimension="${focusAfter}"]`)?.focus();
    setFocusAfter(null);
  }, [focusAfter]);
  const start = (event: PointerEvent, dimension: Dimension) => {
    if (event.button !== 0 || event.pointerType === 'touch') return;
    let slot: number | null = null;
    trackDrag(event, {
      start: () => setDrag({ dimension, slot }),
      move: (x, y) => {
        const box = bar.current!.getBoundingClientRect();
        const slots = [...bar.current!.querySelectorAll<HTMLElement>('[data-slot]')];
        slot = y < box.top - 24 || y > box.bottom + 24 ? null : slots.reduce((best, el, i) => (Math.abs(el.getBoundingClientRect().left - x) < Math.abs(slots[best].getBoundingClientRect().left - x) ? i : best), 0);
        setDrag({ dimension, slot });
      },
      drop: () => {
        if (slot !== null) onChange(placeDimension(order, dimension, slot));
      },
      end: () => setDrag(null),
    });
  };
  const keys = (event: KeyboardEvent, dimension: Dimension) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    const to = order.indexOf(dimension) + (event.key === 'ArrowLeft' ? -1 : 2);
    if (to < 0 || to > order.length) return;
    onChange(placeDimension(order, dimension, to));
    setFocusAfter(dimension);
  };
  const slot = (at: number) => <span data-slot={at} className={'sw-slot' + (drag?.slot === at ? ' sw-slot-over' : '')} aria-hidden />;
  const arrow = <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />;
  return (
    <div ref={bar} role="group" aria-label="层级" className={'sw-levels' + (drag ? ' sw-levels-dragging' : '')}>
      <span className="mr-1 text-idpxyz-breadcrumb">层级</span>
      {slot(0)}
      {order.map((dimension, i) => (
        <span key={dimension} className="contents">
          <span className={'sw-level' + (drag?.dimension === dimension ? ' opacity-50' : '')}>
            <button type="button" data-dimension={dimension} className="sw-level-grip" title="拖动换层级，也可以用左右方向键" aria-label={`${dimensionLabels[dimension]}，第 ${i + 1} 层，用左右方向键换位置`} onPointerDown={(e) => start(e, dimension)} onKeyDown={(e) => keys(e, dimension)}>
              <GripVertical aria-hidden className="h-3.5 w-3.5" />
              {dimensionLabels[dimension]}
            </button>
            <button type="button" className="sw-level-off" title={order.length === 1 ? '去掉这一层，就是一张平铺的名单' : undefined} aria-label={`去掉${dimensionLabels[dimension]}这一层`} onClick={() => onChange(order.filter((d) => d !== dimension))}>
              <X aria-hidden className="h-3 w-3" />
            </button>
          </span>
          {slot(i + 1)}
          {arrow}
        </span>
      ))}
      <span className="sw-level-fixed">往来单位</span>
      {dimensions
        .filter((d) => !order.includes(d))
        .map((dimension) => (
          <button key={dimension} type="button" className={'sw-level-add' + (drag?.dimension === dimension ? ' opacity-50' : '')} title="点一下加到最里层，也可以拖到想要的位置" onPointerDown={(e) => start(e, dimension)} onClick={() => onChange([...order, dimension])}>
            <Plus aria-hidden className="h-3 w-3" />
            {dimensionLabels[dimension]}
          </button>
        ))}
      {children}
    </div>
  );
}

// ── 树表 ────────────────────────────────────────────────────

export interface TreeProps {
  book: Book;
  rows: readonly Row[];
  order: readonly Dimension[];
  columns: readonly Column[];
  sort: Sort;
  current: string | null;
  selected: string | null;
  /** 选中的单位在几家公司名下各占一行时，标的是正看着的那一行。 */
  focus: string;
  checked: ReadonlySet<string>;
  mayWrite: boolean;
  /** 眼下列出几家、勾了没有，收起的分组里的也算。 */
  listed: { count: number; state: PageSelectionState };
  drag: PartyDrag;
  scroll: { ref: RefObject<HTMLDivElement | null>; style?: CSSProperties; onScroll?: UIEventHandler };
  stageRef: RefObject<HTMLDivElement | null>;
  onSort: (key: string) => void;
  onPick: (row: Row) => void;
  onToggle: (row: Row) => void;
  onCheck: (id: string) => void;
  onCheckAll: () => void;
  onMenu: (row: Row, x: number, y: number) => void;
  onNext: (unit: Unit, task: Task, companyId: string) => void;
  onConfirm: (link: Link) => void;
  onCooperate: (companyId: string) => void;
}
const headHeight = 32;
const nameWidth = 268;
const endWidth = 112;
const heightOf = (row: Row) => (row.kind !== 'group' ? 44 : row.level === 0 ? 46 : 36);
const sortKeys: Record<string, string> = { period: 'end', ready: 'ready', 'effective-from': 'effective-from', 'registered-at': 'registered-at' };

export function Tree(props: TreeProps) {
  const { rows, columns, current, listed, drag, scroll, stageRef, sort } = props;
  const id = useId();
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.ref.current,
    estimateSize: (i) => heightOf(rows[i]),
    getItemKey: (i) => rows[i].key,
    overscan: 12,
    scrollMargin: headHeight,
    scrollPaddingStart: headHeight,
    scrollPaddingEnd: 10,
    paddingEnd: 72,
  });
  useLayoutEffect(() => virtual.measure(), [rows, virtual]);
  const at = current === null ? -1 : rows.findIndex((r) => r.key === current);
  const shown = useRef(current);
  useLayoutEffect(() => {
    if (shown.current === current) return;
    shown.current = current;
    if (at >= 0) virtual.scrollToIndex(at);
  }, [current, at, virtual]);
  const items = virtual.getVirtualItems();
  // 列宽由人定；摆不下时整张表横着滚，名称留在左边。
  const layout = {
    '--bp-cols': [`minmax(${nameWidth}px,1fr)`, ...columns.map((c) => c.width + 'px'), endWidth + 'px'].join(' '),
    minWidth: nameWidth + endWidth + columns.reduce((sum, c) => sum + c.width + 12, 12) + 20,
  } as CSSProperties;
  const head = (key: string, label: ReactNode) => (
    <button type="button" className="bp-sort" data-on={sort.key === key || undefined} title={sort.key === key ? (sort.dir === 1 ? '从小到大，再点一下反过来' : '从大到小，再点一下恢复按名称') : '按这一列排序'} onClick={() => props.onSort(key)}>
      <span className="truncate">{label}</span>
      {sort.key !== key ? null : sort.dir === 1 ? <ArrowUp aria-hidden className="h-3 w-3" /> : <ArrowDown aria-hidden className="h-3 w-3" />}
    </button>
  );
  const direction = (key: string) => (sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined);
  return (
    <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="sw-scroll" data-pane="list">
      <div ref={stageRef} role="treegrid" aria-label="往来单位层级" aria-rowcount={rows.length + 1} aria-multiselectable aria-activedescendant={items.some((i) => i.index === at) ? id + at : undefined} tabIndex={0} className="sw-tree bp-tree" style={layout}>
        <div role="rowgroup" className="sw-head">
          <div role="row" aria-rowindex={1} className="sw-row sw-row-head">
            <div role="columnheader" aria-sort={direction('name')} className="bp-stick flex items-center gap-2 pl-1">
              <span className="inline-flex" title={listed.state === 'all' ? '取消勾选' : `勾选列出的 ${listed.count} 家单位`}>
                <PageSelectAllCheckbox label={`勾选列出的 ${listed.count} 家单位`} state={listed.state} disabled={!listed.count} onToggle={props.onCheckAll} />
              </span>
              {head('name', '往来单位')}
              {listed.count ? <span className="whitespace-nowrap text-idpxyz-text">{listed.count} 家</span> : null}
            </div>
            {columns.map((c) => (
              <div key={c.key} role="columnheader" aria-sort={sortKeys[c.key] ? direction(sortKeys[c.key]) : undefined} title={c.hint} className="truncate">
                {sortKeys[c.key] ? head(sortKeys[c.key], c.header) : c.header}
              </div>
            ))}
            <div role="columnheader">
              <span className="sr-only">下一步与更多操作</span>
            </div>
          </div>
        </div>
        <div role="rowgroup" style={{ height: virtual.getTotalSize() - headHeight, position: 'relative' }}>
          {items.map((item) => (
            <Line key={item.key} {...props} row={rows[item.index]} id={id + item.index} index={item.index} drop={toneFor(rows[item.index], drag, props.book)} style={{ height: item.size, transform: `translateY(${item.start - headHeight}px)` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** 拖动中这一行画成什么；压着公司那一行时整家一起亮，压着某个角色时只亮那一组。 */
function toneFor(row: Row, drag: PartyDrag, book: Book): string | undefined {
  if (!drag.view) return undefined;
  if (!companyOf(book, row.companyId)) return 'no';
  const verdict = drag.verdictAt({ companyId: row.companyId, role: row.role || undefined });
  if (!verdict) return undefined;
  const { over } = drag.view;
  const same = over?.companyId === row.companyId && (!over.role || over.role === row.role);
  return verdict.tone + (same ? ' over' : '');
}

function Guides({ row }: { row: Row }) {
  if (row.level === 0) return null;
  return (
    <>
      {row.guides.map((on, i) => (
        <span key={i} aria-hidden className={'sw-guide' + (on ? ' sw-guide-line' : '')} />
      ))}
      <span aria-hidden className={'sw-guide ' + (row.last ? 'sw-guide-end' : 'sw-guide-tee')} />
    </>
  );
}

function liftOf(row: Row, book: Book) {
  if (row.kind === 'unit' && row.unit.status !== 'DEACTIVATED' && !row.unit.nameless) return { source: { id: row.unit.id, from: row.companyId, role: row.role || row.relations[0]?.role || '' }, label: row.unit.short };
  if (row.kind === 'group' && row.dimension === 'company' && book.companies.length > 1) return { source: { id: row.id, from: row.id, role: 'SUPPLIER' }, label: companyOf(book, row.id)?.short ?? row.id };
  return null;
}

function Line(props: TreeProps & { row: Row; id: string; index: number; drop?: string; style: CSSProperties }) {
  const { row, book, current, selected, focus, drag, mayWrite, onPick, onToggle, onMenu } = props;
  const company = row.kind === 'group' && row.dimension === 'company' ? companyOf(book, row.id) : undefined;
  const picked = row.kind === 'unit' ? 'unit:' + row.unit.id : row.kind === 'link' ? 'relation:' + row.link.id : company ? 'company:' + company.id : null;
  const lift = mayWrite ? liftOf(row, book) : null;
  const lifted = !!lift && drag.view?.source.id === lift.source.id && drag.view.source.from === lift.source.from && drag.view.source.role === lift.source.role;
  const inert = (target: EventTarget) => target instanceof Element && !!target.closest('button,input,a');
  return (
    <div
      role="row"
      id={props.id}
      aria-rowindex={props.index + 2}
      aria-level={row.level + 1}
      aria-posinset={row.position}
      aria-setsize={row.siblings}
      aria-expanded={row.kind === 'group' ? row.open : undefined}
      aria-selected={picked ? picked === selected && (row.kind !== 'unit' || !focus || !row.companyId || row.companyId === focus) : undefined}
      data-kind={row.kind}
      data-level={row.level}
      data-key={row.key}
      data-company={row.companyId || undefined}
      data-role={row.role || undefined}
      data-current={current === row.key || undefined}
      data-drop={props.drop}
      data-lifted={lifted || undefined}
      data-draggable={lift ? '' : undefined}
      className="sw-row sw-row-body bp-row"
      style={props.style}
      onPointerDown={lift ? (e) => drag.start(e, lift.source, lift.label) : undefined}
      onClick={(e) => {
        if (!inert(e.target)) onPick(row);
      }}
      onDoubleClick={(e) => {
        if (company && !inert(e.target)) onToggle(row);
      }}
      onContextMenu={(e) => {
        if (!picked) return;
        e.preventDefault();
        onMenu(row, e.clientX, e.clientY);
      }}
    >
      <div role="gridcell" className="sw-name bp-stick">
        <Guides row={row} />
        {row.kind === 'group' ? (
          <button type="button" tabIndex={-1} className="sw-twisty" aria-label={row.open ? '收起' : '展开'} onClick={() => onToggle(row)}>
            <ChevronRight aria-hidden className={'h-3.5 w-3.5 transition-transform' + (row.open ? ' rotate-90' : '')} />
          </button>
        ) : (
          <span className="w-[10px] shrink-0" />
        )}
        <Name {...props} />
      </div>
      <Cells {...props} />
      <div role="gridcell" className="bp-end">
        <Next {...props} />
        {picked ? (
          <button type="button" tabIndex={-1} className="sw-icon bp-more" aria-haspopup="menu" aria-label="更多操作" title="更多操作（右键也可以）" onClick={(e) => onMenu(row, ...under(e.currentTarget))}>
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

const groupIcons = { stage: ListChecks, city: MapPin, company: CircleDashed, role: Building2, loose: CircleDashed };

function Name({ row, book, order, checked, onCheck, onCooperate, mayWrite }: TreeProps & { row: Row }) {
  if (row.kind === 'bare')
    return mayWrite ? (
      <button type="button" tabIndex={-1} className="sw-link" onClick={() => onCooperate(row.companyId)}>
        <Handshake aria-hidden className="h-3.5 w-3.5" />
        还没有往来单位，建立第一段合作
      </button>
    ) : (
      <span className="text-idpxyz-breadcrumb">还没有往来单位</span>
    );
  if (row.kind === 'link') {
    const { link } = row;
    const [holder, other] = [unitOf(book, link.holderId), unitOf(book, link.otherId)];
    const delivery = link.kind === 'delivery';
    return (
      <>
        <Logo of={holder} />
        <Two
          first={
            <>
              {holder?.short}
              <span className="text-idpxyz-breadcrumb">{delivery ? ' 替 ' : ' 是 '}</span>
              {other?.short}
              <span className="text-idpxyz-breadcrumb">{delivery ? ' 送货' : ' 的' + roleName(link.record.role)}</span>
            </>
          }
          second={delivery ? [link.accountId, link.node ? '只送 ' + link.node : '不限网点'].filter(Boolean).join(' · ') : link.record.scope}
          title={`${holder?.name}\n${other?.name}\n${link.id}`}
        />
      </>
    );
  }
  if (row.kind === 'group') {
    const label = groupLabel(book, row);
    const company = row.dimension === 'company' ? companyOf(book, row.id) : undefined;
    if (company)
      return (
        <>
          <Logo of={company} />
          <Two first={<b className="font-semibold">{label}</b>} second={[company.short, company.entityIds.join('、'), company.closed ? '已停用' : ''].filter(Boolean).join(' · ')} title={label} />
        </>
      );
    const Icon = row.id === 'delivery' ? Truck : row.id === 'legacy' ? History : groupIcons[row.dimension];
    const count = row.links.length ? `${row.links.length} 条` : `${row.units.length} 家`;
    return (
      <>
        {row.dimension === 'role' && row.id ? (
          <span className="bp-tile">
            <PartyTile kind={partyRoleTileKind(row.id.replace('~', ''))} small />
          </span>
        ) : (
          <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-idpxyz-hover text-idpxyz-breadcrumb">
            <Icon className="h-3.5 w-3.5" />
          </span>
        )}
        <span className="truncate font-medium text-idpxyz-textBright" title={looseHints[row.id as 'over']}>
          {label}
        </span>
        <span className="shrink-0 type-body text-idpxyz-breadcrumb">{count}</span>
      </>
    );
  }
  const { unit, relations } = row;
  const roles = [...new Set(relations.map((r) => roleName(r.role)))].join('、');
  const issues = (unit.row.directory?.issues ?? []).filter((k) => issueNames[k]);
  const standing = standingOf(unit, relations);
  return (
    <>
      <input type="checkbox" tabIndex={-1} className="h-3.5 w-3.5 shrink-0" checked={checked.has(unit.id)} aria-label={'选择 ' + unit.name} onChange={() => onCheck(unit.id)} />
      <Logo of={unit} />
      <Two
        first={unit.name}
        second={
          <>
            {unit.id}
            {standing ? <span className={standingTones[standing.tone]}>{' · ' + standing.label}</span> : null}
            {[order.includes('role') ? '' : roles, unit.ours ? '我方公司' : order.includes('city') ? '' : unit.city].filter(Boolean).map((s) => ' · ' + s)}
          </>
        }
        title={[unit.name, unit.english].filter(Boolean).join('\n')}
      />
      {!unit.ours && issues.length && unit.status !== 'DEACTIVATED' ? (
        <span className={'shrink-0 ' + (issues.includes('EXPIRED') ? 'text-idpxyz-danger' : 'text-[color:var(--ds-status-warning-fg)]')} title={issues.map((k) => issueNames[k]).join('，')}>
          <CircleAlert aria-hidden className="h-3.5 w-3.5" />
          <span className="sr-only">{issues.map((k) => issueNames[k]).join('，')}</span>
        </span>
      ) : null}
    </>
  );
}
/** 单位或合作不是平常的「在用」时才写一个词：停用、待生效、待确认、已结束。写在编码后面，挂在名称旁边会把名称挤得只剩几个字。 */
function standingOf(unit: Unit, relations: readonly Relation[]) {
  if (unit.status === 'DEACTIVATED') return { label: '已停用', tone: 'muted' as const };
  if (unit.status === 'REGISTERED') return { label: '单位待生效', tone: 'info' as const };
  if (unit.nameless) return { label: '名录里查不到', tone: 'warn' as const };
  const stages = [...new Set(relations.map((r) => r.stage))];
  return stages.length !== 1 || stages[0] === 'EFFECTIVE' ? null : stagePills[stages[0]];
}
const standingTones = {
  good: '',
  muted: 'text-idpxyz-textBright',
  info: 'text-[color:var(--ds-status-info-fg)]',
  warn: 'text-[color:var(--ds-status-warning-fg)]',
};

const quiet = (text: string) => (
  <span className="block truncate text-idpxyz-breadcrumb" title={text}>
    {text}
  </span>
);
function Cells(props: TreeProps & { row: Row }) {
  const { row, book, columns } = props;
  if (row.kind === 'bare') return <div role="gridcell" style={{ gridColumn: 'span ' + columns.length }} />;
  if (row.kind === 'group') {
    // 一家公司名下各角色几家占满前面几列；那句结论与各行的「准备情况」对齐。
    const counts = row.dimension === 'company' ? roleCounts(row.relations) : row.dimension === 'loose' ? (looseHints[row.id as 'over'] ?? '') : '';
    const ready = columns.findIndex((c) => c.key === 'ready');
    // 「还没建立合作」「合作已结束」这两组的组名就是结论，不再写一遍。
    const words = row.links.length || row.dimension === 'stage' || (row.dimension === 'loose' && ['none', 'over'].includes(row.id)) || (row.open && row.units.length === 1 && row.level > 0) ? '' : groupReady(book, row.units);
    const spread = (n: number, text: string) => (n > 0 ? (
      <div role="gridcell" style={{ gridColumn: 'span ' + n }}>
        {quiet(text)}
      </div>
    ) : null);
    if (ready < 0) return spread(columns.length, [counts, words].filter(Boolean).join(' · '));
    return (
      <>
        {spread(ready, counts)}
        <div role="gridcell">{quiet(words)}</div>
        {spread(columns.length - ready - 1, ready ? '' : counts)}
      </>
    );
  }
  if (row.kind === 'link') {
    const { link } = row;
    const pill = linkPill(link);
    return (
      <>
        {columns.map((c) => (
          <div key={c.key} role="gridcell">
            {c.key === 'scope' ? quiet(link.kind === 'delivery' ? '代送授权' : link.record.scope) : c.key === 'period' ? <Period record={link.record} stage={link.stage} /> : c.key === 'ready' ? <StatusPill label={pill.label} tone={pill.tone} /> : null}
          </div>
        ))}
      </>
    );
  }
  return (
    <>
      {columns.map((c) => (
        <div key={c.key} role="gridcell" className="min-w-0 overflow-hidden">
          {own[c.key]?.(props, row.unit, row.relations) ?? c.render?.(row.unit.row)}
        </div>
      ))}
    </>
  );
}
function Period({ record, stage }: { record: Relation['record']; stage: Relation['stage'] }) {
  return (
    <span className="block min-w-0" title={spanText(record, stage)}>
      <span className="block truncate leading-[18px]">{stage === 'ENDED' ? dayText(record.endedAt ?? record.effectiveEndsAt ?? record.registeredAt) + ' 结束' : untilText(record.effectiveEndsAt)}</span>
      <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{dayText(record.effectiveStartsAt)} 起</span>
    </span>
  );
}
/** 这张表自己的四列；其余各列在 party-tree-columns.tsx。 */
const own: Record<string, (props: TreeProps, unit: Unit, relations: readonly Relation[]) => ReactNode> = {
  scope: ({ book, order }, unit, relations) => {
    const all = order.includes('company') ? relations.map((r) => r.record.scope) : relations.map((r) => companyOf(book, r.companyId)?.short ?? '');
    const text = [...new Set(all)].join(order.includes('company') ? '；' : '、');
    return (
      <span className="line-clamp-2 leading-[17px]" title={text}>
        {text || <span className="text-idpxyz-breadcrumb">{unit.status === 'DEACTIVATED' ? dayText(unit.row.deactivatedAt ?? '') + ' 停用' : '—'}</span>}
      </span>
    );
  },
  period: (_, __, relations) => {
    if (!relations.length) return quiet('—');
    const soonest = [...relations].sort((a, b) => Date.parse(a.record.effectiveEndsAt ?? '9999-01-01') - Date.parse(b.record.effectiveEndsAt ?? '9999-01-01'))[0];
    return <Period record={soonest.record} stage={soonest.stage} />;
  },
  lead: (_, unit) => {
    const lead = leadOf(unit)?.record;
    const name = lead?.name ?? unit.row.leadContact?.name;
    const phone = lead?.phone ?? unit.row.leadContact?.phone;
    if (!name) return quiet('—');
    return (
      <span className="block min-w-0">
        <span className="block truncate leading-5">
          {name}
          {unit.row.contactCount > 1 ? <span className="ml-1 type-caption text-idpxyz-breadcrumb">另 {unit.row.contactCount - 1} 位</span> : null}
        </span>
        <CopyText what={`${unit.short} ${name}的电话`} value={phone} className="!flex w-fit font-mono type-caption leading-4" />
      </span>
    );
  },
  ready: ({ book }, unit, relations) => {
    const steps = stepsOf(book, unit);
    // 这一行说的那段合作还没确认时，先说这件事：行尾那一枚做的也是它。
    const ready = unit.status === 'EFFECTIVE' && relations.some((r) => waits(book, r)) ? { text: '合作还没确认', missing: true } : readyText(book, unit);
    return (
      <span className="block" title={steps.map((s) => s.label + '：' + s.text).join('\n')}>
        <span className={'block truncate leading-4' + (ready.missing ? '' : ' text-idpxyz-breadcrumb')}>{ready.text}</span>
        {steps.length ? <ReadyBar steps={steps} /> : null}
      </span>
    );
  },
};
export const csvOf: Record<string, (book: Book, unit: Unit, relations: readonly Relation[]) => string> = {
  scope: (book, _, relations) => relations.map((r) => `${companyOf(book, r.companyId)?.short}（${roleName(r.role)}）：${r.record.scope}`).join('；'),
  period: (book, _, relations) => relations.map((r) => `${companyOf(book, r.companyId)?.short}（${roleName(r.role)}）${spanText(r.record, r.stage)}`).join('；'),
  lead: (_, unit) => [leadOf(unit)?.record.name, leadOf(unit)?.record.phone].filter(Boolean).join(' '),
  ready: (book, unit) => readyText(book, unit).text,
};

function Next({ row, book, onNext, onConfirm, mayWrite }: TreeProps & { row: Row }) {
  if (!mayWrite) return null;
  if (row.kind === 'link')
    return row.link.kind === 'delivery' && waits(book, row.link) ? (
      <button type="button" tabIndex={-1} className="bp-next" title="登记了还没确认" onClick={() => onConfirm(row.link)}>
        {nextLabels.confirm}
      </button>
    ) : null;
  if (row.kind !== 'unit') return null;
  // 这一行说的是哪段合作，就先办那一段；别的步骤照这家单位还差的第一步。
  const closed = row.unit.status === 'DEACTIVATED';
  const waiting = row.relations.some((r) => waits(book, r));
  const step = missingOf(stepsOf(book, row.unit)).find((s) => s.task);
  const task: Task | undefined = closed ? (readyText(book, row.unit).missing ? 'orphan' : undefined) : waiting ? 'confirm' : step?.task;
  if (!task || !nextLabels[task] || (task === 'cooperation' && rolesOf(book, row.unit.id).length)) return null;
  return (
    <button type="button" tabIndex={-1} className="bp-next" title={closed ? '停用单位不会连带结束合作、停用账户' : waiting ? '登记了还没确认' : step?.text} onClick={() => onNext(row.unit, task, row.companyId)}>
      {nextLabels[task]}
    </button>
  );
}
