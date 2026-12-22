import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent, type ReactNode, type RefObject, type UIEvent } from 'react';
import { flushSync } from 'react-dom';
import { Clock, FilePlus2, Handshake, Lock, MoreHorizontal } from 'lucide-react';
import { statusToneText } from '../../components/status-tone';
import { periodText } from './agreement-period';
import { pricingMode } from './agreement-terms';
import {
  chainOf,
  companyAt,
  companyRails,
  companyStops,
  graphColumnNames,
  graphColumnsOf,
  graphLegend,
  graphNodeHeights,
  graphSubject,
  wirePath,
  type GraphNode,
  type SupplyGraph,
  type WireEnd,
} from './supplier-graph';
import { companyById, readinessOf, serviceName, unitName, untilText, type SupplyDragSource, type SupplyNetwork } from './supplier-network';
import { treeGroupLabel } from './supplier-tree';
import { UnitMark } from './SupplierTree';
import type { SupplyDrag } from './use-supply-drag';

const headHeight = 32;
/** 窗口上下各多画这么多，滚动时线不会到了边上才冒出来。 */
const overscan = 320;

export interface SupplierGraphProps {
  network: SupplyNetwork;
  graph: SupplyGraph;
  /** 正筛着的主体，没筛是空串。 */
  companyId: string;
  mayWrite: boolean;
  /** 键盘光标与右栏里打开的那一样，都是点的编号。 */
  current: string | null;
  selected: string | null;
  /** 右栏里正填着的那段合作：线先虚着画上，提交了才算数。 */
  pending: { supplierId: string; companyId: string } | null;
  drag: SupplyDrag;
  scroll: { ref: RefObject<HTMLDivElement | null>; style: object; onScroll: (event: UIEvent<HTMLDivElement>) => void };
  graphRef: RefObject<HTMLDivElement | null>;
  onPick: (node: GraphNode) => void;
  onMenu: (node: GraphNode, x: number, y: number) => void;
}

// ── 图例 ────────────────────────────────────────────────────

/** 怎么拉线只在真有供应商可拉时才说。 */
export function GraphKey({ graph, mayWrite, children }: Pick<SupplierGraphProps, 'graph' | 'mayWrite'> & { children?: ReactNode }) {
  const pullable = mayWrite && graph.columns[1].some((n) => n.kind === 'supplier' && n.supplierId);
  return (
    <div role="group" aria-label="图例" className="sw-levels">
      {pullable ? <span className="sw-pool-tip">供应商往左拉到签约主体，建立合作；往右拉到协议一列，起草协议</span> : null}
      <span className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1">
        {graphLegend(graph).map(({ tone, label }) => (
          <span key={tone} className="inline-flex items-center gap-1.5 whitespace-nowrap text-idpxyz-breadcrumb">
            <i aria-hidden className="sw-wire-swatch" data-tone={tone} />
            {label}
          </span>
        ))}
        {children}
      </span>
    </div>
  );
}

// ── 图 ──────────────────────────────────────────────────────

/** 点击、右键与拖动的几个入口。身份不变，点才能不跟着滚动和拖动的每一步重画。 */
interface Hands {
  pick: (node: GraphNode) => void;
  menu: (node: GraphNode, x: number, y: number) => void;
  menuUnder: (node: GraphNode, event: MouseEvent<HTMLElement>) => void;
  drag: (event: PointerEvent, source: SupplyDragSource, label: string) => void;
  point: (id: string | null) => void;
}

function dragSourceOf(node: GraphNode, network: SupplyNetwork): { source: SupplyDragSource; label: string } | null {
  if (node.kind === 'agreement') return { source: { kind: 'agreement', id: node.agreement.key, from: node.agreement.companyId }, label: node.agreement.name };
  if (node.kind === 'supplier' && node.supplierId) return { source: { kind: 'supplier', id: node.supplierId, from: '' }, label: unitName(network, node.supplierId) };
  if (node.kind !== 'company') return null;
  const company = companyById(network, node.companyId);
  return company ? { source: { kind: 'company', id: company.entityId, from: company.entityId }, label: company.short } : null;
}

export function SupplierGraph(props: SupplierGraphProps) {
  const { network, graph, companyId, mayWrite, current, selected, pending, drag, scroll, graphRef } = props;
  const id = useId();
  const latest = useRef(props);
  latest.current = props;
  const [pointed, setPointed] = useState<string | null>(null);
  const hands = useMemo(
    (): Hands => ({
      pick: (node) => latest.current.onPick(node),
      menu: (...args) => latest.current.onMenu(...args),
      menuUnder: (node, event) => {
        const box = event.currentTarget.getBoundingClientRect();
        latest.current.onMenu(node, box.right - 208, box.bottom + 2);
      },
      drag: (...args) => latest.current.drag.start(...args),
      point: setPointed,
    }),
    [],
  );

  // ── 窗口 ──
  const [pane, setPane] = useState({ width: 0, height: 0 });
  const [top, setTop] = useState(0);
  useLayoutEffect(() => {
    const el = scroll.ref.current!;
    // 切到别的标签时宽高是零，留着原来的，切回来不闪。
    const measure = () => {
      if (el.clientWidth) setPane((last) => (last.width === el.clientWidth && last.height === el.clientHeight ? last : { width: el.clientWidth, height: el.clientHeight }));
      setTop(el.scrollTop);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [scroll.ref]);
  const { width, columns } = useMemo(() => graphColumnsOf(pane.width - 32), [pane.width]);
  const room = pane.height - headHeight;
  const stops = useMemo(() => companyStops(graph, room), [graph, room]);
  const rails = useMemo(() => companyRails(graph), [graph]);
  const middleOf = (node: GraphNode) => {
    const rail = rails.get(node.id);
    const stop = stops?.get(node.id);
    return rail && stop !== undefined ? companyAt(rail, stop, top) : node.y;
  };
  const inView = (from: number, to: number) => to >= top - overscan && from <= top + room + overscan;
  const boxOf = (node: GraphNode) => ({ ...columns[node.column], y: middleOf(node) });
  /** 眼前要画的点。主体能停的那一段还在眼前，它就在眼前。 */
  const drawn = (node: GraphNode) => {
    const { from, to } = rails.get(node.id) ?? { from: node.y, to: node.y };
    return inView(from, to);
  };

  /** 滚到这一处全在眼前；横向只在列宽摆不下时才要滚。 */
  const reveal = (nodeId: string | null, sideways = false) => {
    const node = nodeId === null ? undefined : graph.nodes.get(nodeId);
    const el = scroll.ref.current;
    if (!node || !el) return;
    const half = graphNodeHeights[node.column] / 2 + 10;
    const { x, width: wide, y } = boxOf(node);
    const nearest = (at: number, from: number, to: number, size: number) => (from < at ? from : to > at + size ? to - size : at);
    const across = nearest(el.scrollLeft, node.column ? x : 0, x + wide + 32, el.clientWidth);
    const down = sideways ? el.scrollTop : node.kind === 'company' && (y + half < top || y - half > top + room) ? node.y - room / 2 : nearest(el.scrollTop, y - half, y + half, room);
    if (Math.abs(across - el.scrollLeft) > 1 || Math.abs(down - el.scrollTop) > 1) el.scrollTo(across, down);
  };
  const show = useRef(reveal);
  show.current = reveal;
  const followed = useRef(false);
  useLayoutEffect(() => {
    if (followed.current) show.current(current);
  }, [current]);
  useLayoutEffect(() => {
    if (followed.current) show.current(selected);
  }, [selected]);
  // 右栏一开列就变窄，选中的那一处可能落到右边界外。
  useLayoutEffect(() => {
    if (followed.current) show.current(latest.current.selected, true);
  }, [width]);
  // 带着选中的一处换到这个视图来时，要等页面恢复完上次滚到的位置再挪过去：别处都淡着，看不见它就像一张空图。
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      followed.current = true;
      show.current(latest.current.selected);
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // ── 链路 ──
  const source = drag.view?.source;
  const over = drag.view?.over;
  const chain = useMemo(() => chainOf(graph, selected), [graph, selected]);
  const hovered = useMemo(() => chainOf(graph, pointed), [graph, pointed]);
  const ends = pending && ['company:' + pending.companyId, 'supplier:' + pending.supplierId];
  const expected = ends?.every((end) => graph.nodes.has(end)) ? ends : null;
  // 正填着合作时只亮这两头，指针停在主体上也不把它的整片链带出来，不然看不出要连的是哪一条。
  const focus = source ? null : expected ? { nodes: new Set(expected), edges: new Set<string>() } : chain;
  const lit = source ? null : (focus ?? hovered);
  const shown = graph.edges.filter((e) => {
    const a = graph.nodes.get(e.from)!;
    const b = graph.nodes.get(e.to)!;
    // 停在窗口里的主体只向眼前这几家拉线，几百条全画出来就糊成一片。
    if (a.kind === 'company' && stops) return inView(b.y, b.y);
    return inView(Math.min(a.y, b.y), Math.max(a.y, b.y));
  });
  const pathOf = (fromId: string, toId: string) => {
    const a = boxOf(graph.nodes.get(fromId)!);
    const b = boxOf(graph.nodes.get(toId)!);
    return wirePath({ x: a.x + a.width, y: a.y, toward: 1 }, { x: b.x, y: b.y, toward: -1 });
  };
  const paths = new Map(shown.map((e) => [e.key, pathOf(e.from, e.to)]));

  // ── 拉线 ──
  const rubber = useRef<SVGPathElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const pull = () => {
    const el = canvas.current;
    const from = source && graph.nodes.get(source.kind + ':' + source.id);
    if (!el || !from || !rubber.current) return;
    const box = el.getBoundingClientRect();
    const at = { x: drag.pointer.current.x - box.left, y: drag.pointer.current.y - box.top };
    const a = boxOf(from);
    const leftward = from.kind === 'agreement' || (from.kind === 'supplier' && at.x < a.x + a.width / 2);
    const start: WireEnd = { x: leftward ? a.x : a.x + a.width, y: a.y, toward: leftward ? -1 : 1 };
    // 压在放得下的那一处时，线头接到它的边上，看得出会连到谁。
    const target = over && !over.drafting && drag.verdictAt(over)?.action ? graph.nodes.get(over.supplierId ? 'supplier:' + over.supplierId : 'company:' + over.companyId) : undefined;
    const b = target && boxOf(target);
    const end: WireEnd = b ? { x: target.column ? b.x : b.x + b.width, y: b.y, toward: target.column ? -1 : 1 } : { ...at, toward: leftward ? 1 : -1 };
    rubber.current.setAttribute('d', wirePath(start, end));
  };
  const redraw = useRef(pull);
  redraw.current = pull;
  useLayoutEffect(() => redraw.current());
  useEffect(() => {
    if (!source) return;
    const follow = () => redraw.current();
    window.addEventListener('pointermove', follow);
    return () => window.removeEventListener('pointermove', follow);
  }, [source]);

  const dropOf = (node: GraphNode): string | undefined => {
    if (!source || (node.kind !== 'company' && node.kind !== 'supplier')) return undefined;
    const place = node.kind === 'company' ? { companyId: node.companyId } : { companyId: '', supplierId: node.supplierId };
    const verdict = drag.verdictAt(place);
    if (!verdict) return undefined;
    const here = node.kind === 'company' ? !over?.supplierId && !over?.drafting && over?.companyId === node.companyId : over?.supplierId === node.supplierId;
    return verdict.tone + (here ? ' over' : '');
  };
  const drafting = source && source.kind !== 'agreement' ? drag.verdictAt({ companyId, drafting: true }) : null;
  const several = graph.columns[0].length > 1;
  const counts = graph.columns.map((column) => column.filter((n) => n.kind !== 'todo').length);
  const held = current === null ? undefined : graph.nodes.get(current);
  const node = (n: GraphNode) => (
    <Node
      key={n.id}
      node={n}
      id={id + n.id}
      lit={!!lit?.nodes.has(n.id)}
      current={n.id === current}
      picked={n.id === selected}
      drop={dropOf(n)}
      pulled={!!source && n.id === source.kind + ':' + source.id}
      stop={n.kind === 'company' ? stops?.get(n.id) : undefined}
      rail={rails.get(n.id)}
      {...{ network, mayWrite, several, hands }}
    />
  );
  return (
    <div
      ref={scroll.ref}
      style={scroll.style}
      onScroll={(e) => {
        scroll.onScroll(e);
        // 主体由样式停在窗口里，线要在同一帧接上去，晚一帧就看得出脱开。
        const at = e.currentTarget.scrollTop;
        flushSync(() => setTop(at));
        redraw.current();
      }}
      className="sw-scroll sw-graph-scroll"
      data-pane="list"
    >
      <div
        ref={graphRef}
        role="tree"
        aria-label="签约主体、供应商、协议与价格表的关系图"
        aria-activedescendant={held && drawn(held) ? id + held.id : undefined}
        tabIndex={0}
        className="sw-graph"
        data-focused={!!focus || undefined}
        data-pulling={source?.kind}
        style={
          {
            width: width + 32,
            ...Object.fromEntries(columns.flatMap((c, i) => [[`--sw-x${i}`, c.x + 'px'], [`--sw-w${i}`, c.width + 'px']])),
          } as CSSProperties
        }
      >
        <div aria-hidden className="sw-graph-head">
          {graphColumnNames.map((name, i) => (
            <span key={name} data-column={i}>
              {name}
              {counts[i] ? <span className="ml-1.5">{counts[i]}</span> : null}
            </span>
          ))}
        </div>
        <div ref={canvas} className="sw-canvas" style={{ height: graph.height, width }}>
          <svg aria-hidden className="sw-wires" width={width} height={graph.height}>
            <g className="sw-wires-all">
              {shown.map((e) => (
                <path key={e.key} d={paths.get(e.key)} data-tone={e.tone} />
              ))}
            </g>
            <g className="sw-wires-lit">
              {shown.map((e) => (lit?.edges.has(e.key) ? <path key={e.key} d={paths.get(e.key)} data-tone={e.tone} /> : null))}
              {expected ? <path d={pathOf(expected[0], expected[1])} data-tone="next" /> : null}
            </g>
            <g className="sw-wires-touch">
              {shown.map((e) => (
                <path key={e.key} d={paths.get(e.key)} data-edge={e.key} onClick={() => hands.pick(graph.nodes.get(e.to)!)}>
                  <title>{e.text}</title>
                </path>
              ))}
            </g>
          </svg>
          {drafting ? (
            <div className="sw-drafting" data-drafting={companyId} data-drop={drafting.tone + (over?.drafting ? ' over' : '')}>
              <span>{drafting.tone === 'go' ? '放到这里，起草协议' : drafting.text}</span>
            </div>
          ) : null}
          {graph.apartFrom !== undefined && inView(graph.apartFrom, graph.apartFrom) ? (
            <div aria-hidden className="sw-apart" style={{ top: graph.apartFrom }}>
              眼下没有合作的供应商
            </div>
          ) : null}
          {graph.columns.map((column) => column.filter(drawn).map(node))}
          {source ? (
            <svg aria-hidden className="sw-rubber" width={width} height={graph.height}>
              <path ref={rubber} />
            </svg>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// ── 点 ──────────────────────────────────────────────────────

interface NodeProps {
  node: GraphNode;
  id: string;
  network: SupplyNetwork;
  mayWrite: boolean;
  /** 图上不止一家主体，协议与待办要说清是哪家的。 */
  several: boolean;
  lit: boolean;
  current: boolean;
  picked: boolean;
  drop?: string;
  pulled: boolean;
  /** 主体停在窗口里多高，可以停的是哪一段。 */
  stop?: number;
  rail?: { from: number; to: number };
  hands: Hands;
}

const Node = memo(function Node({ node, id, network, mayWrite, several, lit, current, picked, drop, pulled, stop, rail, hands }: NodeProps) {
  const pull = mayWrite ? dragSourceOf(node, network) : null;
  const height = graphNodeHeights[node.column];
  const face = faceOf(node, network, mayWrite, several);
  const menu = graphSubject(node).selection !== null;
  const box = (
    <div
      role="treeitem"
      id={id}
      aria-level={node.column + 1}
      aria-posinset={node.position}
      aria-setsize={node.siblings}
      aria-selected={picked}
      aria-label={face.label}
      className="sw-node"
      data-node={node.id}
      data-kind={node.kind}
      data-column={node.column}
      data-lit={lit || undefined}
      data-current={current || undefined}
      data-open={face.open || undefined}
      data-past={face.past || undefined}
      data-idle={!face.live || undefined}
      data-drop={drop}
      data-pulled={pulled || undefined}
      data-draggable={pull ? '' : undefined}
      data-company={node.kind === 'company' && companyById(network, node.companyId) ? node.companyId : undefined}
      data-partner={node.kind === 'supplier' && node.supplierId ? node.supplierId : undefined}
      title={face.title}
      style={node.kind === 'company' ? { height, ...(stop === undefined ? { marginTop: node.y - height / 2 - rail!.from } : { position: 'sticky', top: headHeight + stop - height / 2 }) } : { height, top: node.y - height / 2 }}
      onPointerDown={pull ? (e) => hands.drag(e, pull.source, pull.label) : undefined}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') hands.point(node.id);
      }}
      onPointerLeave={() => hands.point(null)}
      onClick={(e) => {
        if (face.live && !(e.target instanceof Element && e.target.closest('button'))) hands.pick(node);
      }}
      onContextMenu={(e) => {
        if (!menu) return;
        e.preventDefault();
        hands.menu(node, e.clientX, e.clientY);
      }}
    >
      {face.mark ? <span className="sw-node-mark">{face.mark}</span> : null}
      <span className="min-w-0 flex-1">
        <span className={'block truncate leading-[18px] ' + face.first}>{face.name}</span>
        {face.note ? (
          <span className="flex items-center gap-1 type-caption leading-4">
            {face.urgent ? <Clock aria-hidden className={'h-3 w-3 shrink-0 ' + statusToneText.warning} /> : null}
            <span className="sw-node-note truncate">{face.note}</span>
          </span>
        ) : null}
      </span>
      {face.end}
      {pull && node.column ? <i aria-hidden className="sw-port" data-side="left" /> : null}
      {pull && node.column < 2 ? <i aria-hidden className="sw-port" data-side="right" /> : null}
      {menu && node.kind !== 'todo' ? (
        <button type="button" tabIndex={-1} className="sw-icon sw-card-menu" aria-haspopup="menu" aria-label="更多操作" title="更多操作" onClick={(e) => hands.menuUnder(node, e)}>
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </button>
      ) : null}
    </div>
  );
  if (node.kind !== 'company') return box;
  return (
    <div className="sw-rail" style={{ top: rail!.from, height: rail!.to - rail!.from }}>
      {box}
    </div>
  );
});

interface Face {
  /** 读屏念的一整句。 */
  label: string;
  title: string;
  name: ReactNode;
  first: string;
  note?: string;
  urgent?: boolean;
  mark?: ReactNode;
  end?: ReactNode;
  /** 边框画虚的：还没发布、还缺着的。 */
  open?: boolean;
  /** 已经结束的，退到后面。 */
  past?: boolean;
  /** 点得开，或点了有事可办。 */
  live: boolean;
}

function faceOf(node: GraphNode, network: SupplyNetwork, mayWrite: boolean, several: boolean): Face {
  const strong = 'font-medium text-idpxyz-textBright';
  const buyer = (companyId: string) => (several ? (companyById(network, companyId)?.short ?? (companyId || '没有登记签约主体')) + ' · ' : '');
  if (node.kind === 'company') {
    const company = companyById(network, node.companyId);
    const name = company?.short ?? treeGroupLabel(network, 'company', node.companyId);
    const note = [company?.closed, node.suppliers ? node.suppliers + ' 家供应商' : '还没有供应商'].filter(Boolean).join(' · ');
    return { label: `签约主体 ${name}，${note}`, title: company?.name ?? name, name, first: 'font-semibold', note, mark: company ? <UnitMark network={network} partyId={company.partyId} ours /> : null, live: !!company };
  }
  if (node.kind === 'supplier') {
    const unit = network.units.get(node.supplierId);
    const name = unit?.short ?? treeGroupLabel(network, 'supplier', node.supplierId);
    const services = (unit?.party?.serviceCategories ?? []).map(serviceName).join('、');
    const note = unit?.closed ? '已停用' : services || '没有登记服务类型';
    return {
      label: `供应商 ${name}，${note}${node.waiting ? '，合作待确认' : ''}`,
      title: [unit?.name ?? name, note, node.waiting ? '合作待确认' : ''].filter(Boolean).join('\n'),
      name,
      first: strong,
      note,
      mark: <UnitMark network={network} partyId={node.supplierId} />,
      end: node.waiting ? <Clock role="img" aria-label="合作待确认" className={'h-3.5 w-3.5 shrink-0 ' + statusToneText.warning} /> : null,
      live: !!node.supplierId,
    };
  }
  if (node.kind === 'agreement') {
    const a = node.agreement;
    const until = untilText(a);
    return {
      label: `协议 ${a.name}，${buyer(a.companyId)}${until}`,
      title: [a.name, `${a.record.objectId} · ${a.record.version}`, periodText(a.startsAt, a.endsAt), '准备情况：' + readinessOf(a.steps).text].join('\n'),
      name: a.name,
      first: a.ended ? '' : 'text-idpxyz-textBright',
      note: buyer(a.companyId) + until,
      urgent: a.due || a.lapsed,
      open: !!a.draft,
      past: a.ended,
      live: true,
    };
  }
  if (node.kind === 'plan') {
    const [planId, version] = node.plan.split('@');
    const state = node.note === null ? '没核对' : node.note || '已发布';
    const pin = version ? '锁定 ' + version : '跟随最新版';
    return {
      label: `价格表 ${planId}，${pin}，${state}`,
      title: [planId, `${pricingMode(node.plan)}，${pin}`, state].join('\n'),
      name: planId,
      first: 'font-mono type-caption text-idpxyz-text',
      end: version ? (
        <span className="flex shrink-0 items-center gap-0.5 type-caption text-idpxyz-breadcrumb">
          <Lock aria-hidden className="h-3 w-3" />
          {version}
        </span>
      ) : null,
      open: !!node.note,
      live: true,
    };
  }
  if (node.todo === 'pricing') return { label: '还没选采购价格表', title: '还没选采购价格表。发一版新条款把它选上', name: '没选价格表', first: 'type-caption', open: true, live: true };
  if (node.todo === 'cooperate') {
    const note = '还没有供应商';
    return mayWrite
      ? { label: note + '，建立第一段合作', title: '建立第一段合作', name: '建立第一段合作', first: '', note, mark: <Handshake aria-hidden className="h-4 w-4 shrink-0" />, open: true, live: true }
      : { label: note, title: note, name: note, first: '', open: true, live: false };
  }
  const { cooperation, hadAgreements } = node.vacancy;
  const pending = cooperation.state === 'CANDIDATE';
  const state = pending ? '合作还没确认' : hadAgreements ? '没有在用的协议' : '还没有协议';
  const act = pending ? '确认合作关系' : hadAgreements ? '起草一份协议' : '起草第一份协议';
  const Icon = pending ? Handshake : FilePlus2;
  const note = buyer(cooperation.companyId) + state;
  return mayWrite
    ? { label: note + '，' + act, title: note, name: act, first: '', note, mark: <Icon aria-hidden className="h-4 w-4 shrink-0" />, open: true, live: true }
    : { label: note, title: note, name: state, first: '', note: buyer(cooperation.companyId).slice(0, -3) || undefined, open: true, live: false };
}
