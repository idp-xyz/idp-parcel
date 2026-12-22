import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { BadgeDollarSign, CalendarCheck, ChevronRight, FilePlus2, GripVertical, Handshake, Layers, MoreHorizontal, Plus, X } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import type { PageSelectionState } from '../../templates/list-selection';
import { PageSelectAllCheckbox } from '../../templates/selection-checkbox';
import { statusWordBadge } from './detail-primitives';
import { CompanyLogoMark } from './CompanyLogoMark';
import { endLabel, startLabel } from './agreement-period';
import { chargeSummary, planBrief, pricingMode } from './agreement-terms';
import { labelOf, partyRoleLabels, partyServiceCategoryLabels } from './presentation';
import { PartyServiceIcon, PartyTile } from './party-role-visuals';
import {
  agreementStateWord,
  companyById,
  cooperationBetween,
  readinessOf,
  unitName,
  type ReadyStep,
  type SupplyAction,
  type SupplyAgreement,
  type SupplyDragSource,
  type SupplyNetwork,
} from './supplier-network';
import {
  lifeBarOf,
  lifePercent,
  placeTreeDimension,
  rowExpandable,
  rowOpen,
  rowSelection,
  selectionText,
  treeDimensionLabels,
  treeDimensions,
  treeGroupLabel,
  type LifeScale,
  type TreeDimension,
  type TreeRow,
} from './supplier-tree';
import { trackDrag, type SupplyDrag } from './use-supply-drag';

const headHeight = 32;
const rowHeight = (row: TreeRow) => (row.kind === 'group' && row.level === 0 ? 46 : 44);
const day = (at?: string) => endLabel(at).slice(0, 10);
const serviceText = (codes: readonly string[]) => codes.map((c) => labelOf(partyServiceCategoryLabels, c)).join('、');

/** 有标志用标志，没有就用类型图标。 */
export function UnitMark({ network, partyId, ours }: { network: SupplyNetwork; partyId: string; ours?: boolean }) {
  const party = network.units.get(partyId)?.party;
  return party?.directory?.logo ? <CompanyLogoMark logo={party.directory.logo} name={party.partyName} /> : <PartyTile kind={ours ? 'OURS' : 'SUPPLIER'} small />;
}

/** 协议此刻的状态。快到期、已到期、待审批、已退回都等着人去办，用词典给一般状态的灰色会被看漏。 */
export function AgreementPill({ a }: { a: SupplyAgreement }) {
  const word = agreementStateWord(a);
  return a.due || a.lapsed || a.draft ? <StatusPill label={word} tone="warn" /> : <>{statusWordBadge(word)}</>;
}

// ── 层级条 ──────────────────────────────────────────────────

/** 按哪几层分组：拖动或用左右方向键换次序，叉掉或点回来。协议与价格表两层固定在最里面。 */
export function TreeLevels({ dimensions, onChange, children }: { dimensions: readonly TreeDimension[]; onChange: (next: TreeDimension[]) => void; children?: ReactNode }) {
  const barRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ dimension: TreeDimension; slot: number | null } | null>(null);
  const [focusAfter, setFocusAfter] = useState<TreeDimension | null>(null);
  useLayoutEffect(() => {
    if (!focusAfter) return;
    barRef.current?.querySelector<HTMLElement>(`[data-dimension="${focusAfter}"]`)?.focus();
    setFocusAfter(null);
  }, [focusAfter]);
  const start = (event: PointerEvent, dimension: TreeDimension) => {
    if (event.button !== 0 || event.pointerType === 'touch') return;
    let slot: number | null = null;
    trackDrag(event, {
      start: () => setDrag({ dimension, slot }),
      move: (x, y) => {
        const box = barRef.current!.getBoundingClientRect();
        const slots = [...barRef.current!.querySelectorAll<HTMLElement>('[data-slot]')];
        slot =
          y < box.top - 24 || y > box.bottom + 24
            ? null
            : slots.reduce((best, el, i) => (Math.abs(el.getBoundingClientRect().left - x) < Math.abs(slots[best].getBoundingClientRect().left - x) ? i : best), 0);
        setDrag({ dimension, slot });
      },
      drop: () => {
        if (slot !== null) onChange(placeTreeDimension(dimensions, dimension, slot));
      },
      end: () => setDrag(null),
    });
  };
  const keys = (event: KeyboardEvent, dimension: TreeDimension) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const at = dimensions.indexOf(dimension);
    const to = event.key === 'ArrowLeft' ? at - 1 : at + 2;
    if (to < 0 || to > dimensions.length) return;
    onChange(placeTreeDimension(dimensions, dimension, to));
    setFocusAfter(dimension);
  };
  const slot = (at: number) => <span data-slot={at} className={'sw-slot' + (drag?.slot === at ? ' sw-slot-over' : '')} aria-hidden />;
  const arrow = <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb" />;
  return (
    <div ref={barRef} role="group" aria-label="层级" className={'sw-levels' + (drag ? ' sw-levels-dragging' : '')}>
      <span className="mr-1 text-idpxyz-breadcrumb">层级</span>
      {slot(0)}
      {dimensions.map((dimension, i) => (
        <span key={dimension} className="contents">
          <span className={'sw-level' + (drag?.dimension === dimension ? ' opacity-50' : '')}>
            <button
              type="button"
              data-dimension={dimension}
              className="sw-level-grip"
              title="拖动换层级，也可以用左右方向键"
              aria-label={`${treeDimensionLabels[dimension]}，第 ${i + 1} 层，用左右方向键换位置`}
              onPointerDown={(e) => start(e, dimension)}
              onKeyDown={(e) => keys(e, dimension)}
            >
              <GripVertical aria-hidden className="h-3.5 w-3.5" />
              {treeDimensionLabels[dimension]}
            </button>
            {dimensions.length > 1 ? (
              <button type="button" className="sw-level-off" aria-label={`去掉${treeDimensionLabels[dimension]}这一层`} onClick={() => onChange(dimensions.filter((d) => d !== dimension))}>
                <X aria-hidden className="h-3 w-3" />
              </button>
            ) : null}
          </span>
          {slot(i + 1)}
          {arrow}
        </span>
      ))}
      <span className="sw-level-fixed">协议</span>
      {arrow}
      <span className="sw-level-fixed">价格表</span>
      {treeDimensions
        .filter((d) => !dimensions.includes(d))
        .map((dimension) => (
          <button
            key={dimension}
            type="button"
            className={'sw-level-add' + (drag?.dimension === dimension ? ' opacity-50' : '')}
            title="点一下加到最里层，也可以拖到想要的位置"
            onPointerDown={(e) => start(e, dimension)}
            onClick={() => onChange([...dimensions, dimension])}
          >
            <Plus aria-hidden className="h-3 w-3" />
            {treeDimensionLabels[dimension]}
          </button>
        ))}
      {children}
    </div>
  );
}

// ── 树表 ────────────────────────────────────────────────────

export interface SupplierTreeProps {
  network: SupplyNetwork;
  rows: readonly TreeRow[];
  dimensions: readonly TreeDimension[];
  scale: LifeScale;
  now: number;
  current: string | null;
  /** 变一次就把光标那一行滚回眼前。 */
  reveal: number;
  selected: string | null;
  checked: ReadonlySet<string>;
  /** 眼下列出的协议有几份、勾了没有，收起的分组里的也算。 */
  listed: { count: number; state: PageSelectionState };
  mayWrite: boolean;
  drag: SupplyDrag;
  scroll: { ref: RefObject<HTMLDivElement | null>; style: object; onScroll: (event: React.UIEvent<HTMLDivElement>) => void };
  treeRef: RefObject<HTMLDivElement | null>;
  renewalIssueOf: (a: SupplyAgreement) => string;
  onPick: (row: TreeRow) => void;
  onToggle: (row: TreeRow) => void;
  onCheck: (key: string) => void;
  onCheckAll: () => void;
  onMenu: (row: TreeRow, x: number, y: number) => void;
  onRenew: (a: SupplyAgreement) => void;
  onAction: (action: SupplyAction) => void;
  /** 给一家还没有供应商的主体建第一段合作。 */
  onCooperate: (companyId: string) => void;
}

function Guides({ row }: { row: TreeRow }) {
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

export function ReadyBar({ steps }: { steps: readonly { key: string; state: string }[] }) {
  return (
    <span aria-hidden className="sw-ready">
      {steps.map((s) => (
        <i key={s.key} data-state={s.state} />
      ))}
    </span>
  );
}
const stepsTitle = (steps: readonly ReadyStep[]) => steps.map((s) => s.label + '：' + s.text).join('\n');

function dragSourceOf(row: TreeRow, network: SupplyNetwork): { source: SupplyDragSource; label: string } | null {
  if (row.kind === 'agreement') return { source: { kind: 'agreement', id: row.agreement.key, from: row.agreement.companyId }, label: row.agreement.name };
  if (row.kind !== 'group' || !row.id) return null;
  if (row.dimension === 'supplier') return { source: { kind: 'supplier', id: row.id, from: row.companyId }, label: unitName(network, row.id) };
  if (row.dimension === 'company') return { source: { kind: 'company', id: row.id, from: row.id }, label: companyById(network, row.id)?.short ?? row.id };
  return null;
}

export function SupplierTree(props: SupplierTreeProps) {
  const { network, rows, now, current, reveal, scroll, treeRef, drag, scale, listed } = props;
  const id = useId();
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.ref.current,
    estimateSize: (i) => rowHeight(rows[i]),
    getItemKey: (i) => rows[i].key,
    overscan: 12,
    scrollMargin: headHeight,
    scrollPaddingStart: headHeight,
    scrollPaddingEnd: 8,
    paddingEnd: 72,
  });
  // 行高随行的种类走，行换了之后要让它重新量，不然收起一家主体后下面的行还按原来那一行的高度排。
  useLayoutEffect(() => virtual.measure(), [rows, virtual]);
  const at = current === null ? -1 : rows.findIndex((r) => r.key === current);
  const shown = useRef({ current, reveal });
  useLayoutEffect(() => {
    if (shown.current.current === current && shown.current.reveal === reveal) return;
    shown.current = { current, reveal };
    if (at >= 0) virtual.scrollToIndex(at);
  }, [current, reveal, at, virtual]);
  const items = virtual.getVirtualItems();
  const today = lifePercent(scale, now);
  return (
    <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="sw-scroll" data-pane="list">
      <div
        ref={treeRef}
        role="treegrid"
        aria-label="供应商协议层级"
        aria-rowcount={rows.length + 1}
        aria-multiselectable
        aria-activedescendant={items.some((i) => i.index === at) ? id + at : undefined}
        tabIndex={0}
        className="sw-tree"
      >
        <div role="rowgroup" className="sw-head">
          <div role="row" aria-rowindex={1} className="sw-row sw-row-head">
            <div role="columnheader" className="flex items-center gap-2 pl-1">
              <span className="inline-flex" title={listed.state === 'all' ? '取消勾选' : `勾选列出的 ${listed.count} 份协议`}>
                <PageSelectAllCheckbox label={`勾选列出的 ${listed.count} 份协议`} state={listed.state} disabled={!listed.count} onToggle={props.onCheckAll} />
              </span>
              名称
            </div>
            <div role="columnheader" data-col="service">
              采购服务
            </div>
            <div role="columnheader">有效期</div>
            <div role="columnheader" data-col="pricing">
              价格与计费
            </div>
            <div role="columnheader" data-col="ready" title="合作关系、协议、签署凭证、价格表与计费约定是不是都齐了；渠道商另看渠道产品">
              准备情况
            </div>
            <div role="columnheader">
              <span className="sr-only">操作</span>
            </div>
          </div>
        </div>
        <div role="rowgroup" style={{ height: virtual.getTotalSize() - headHeight, position: 'relative' }}>
          {items.map((item) => (
            <Row
              key={item.key}
              {...props}
              row={rows[item.index]}
              id={id + item.index}
              index={item.index}
              today={today}
              dropTone={drag.view ? toneFor(rows[item.index], drag) : undefined}
              style={{ height: item.size, transform: `translateY(${item.start - headHeight}px)` }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/** 拖动中这一行画成什么：能放、先办前一步、放不了，正压着的整家主体一起亮。 */
function toneFor(row: TreeRow, drag: SupplyDrag): string | undefined {
  if (!row.companyId) return undefined;
  const verdict = drag.verdictAt({ companyId: row.companyId });
  if (!verdict) return undefined;
  return verdict.tone + (drag.view?.over?.companyId === row.companyId ? ' over' : '');
}

function Row(props: SupplierTreeProps & { row: TreeRow; id: string; index: number; today: number; dropTone?: string; style: object }) {
  const { row, network, current, selected, checked, drag, onPick, onToggle, onMenu, dropTone } = props;
  const picked = rowSelection(row);
  const isSelected = picked !== null && selectionText(picked) === selected;
  const source = props.mayWrite ? dragSourceOf(row, network) : null;
  const expandable = rowExpandable(row);
  const lifted =
    !!source && drag.view?.source.kind === source.source.kind && drag.view.source.id === source.source.id && drag.view.source.from === source.source.from;
  const menuAt = (event: MouseEvent<HTMLButtonElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onMenu(row, box.right - 208, box.bottom + 2);
  };
  return (
    <div
      role="row"
      id={props.id}
      aria-rowindex={props.index + 2}
      aria-level={row.level + 1}
      aria-posinset={row.position}
      aria-setsize={row.siblings}
      aria-expanded={expandable ? rowOpen(row) : undefined}
      aria-selected={picked ? isSelected : undefined}
      data-kind={row.kind}
      data-level={row.level}
      data-key={row.key}
      data-company={row.companyId || undefined}
      data-current={current === row.key || undefined}
      data-drop={dropTone}
      data-lifted={lifted || undefined}
      data-draggable={source ? '' : undefined}
      className="sw-row sw-row-body"
      style={props.style}
      onPointerDown={source ? (e) => drag.start(e, source.source, source.label) : undefined}
      onClick={(e) => {
        if (!(e.target instanceof Element && e.target.closest('button,input,a'))) onPick(row);
      }}
      onDoubleClick={(e) => {
        if (expandable && !(e.target instanceof Element && e.target.closest('button,input,a'))) onToggle(row);
      }}
      onContextMenu={(e) => {
        if (!picked) return;
        e.preventDefault();
        onMenu(row, e.clientX, e.clientY);
      }}
    >
      <div role="gridcell" className="sw-name">
        <Guides row={row} />
        {expandable ? (
          <button type="button" tabIndex={-1} className="sw-twisty" aria-label={rowOpen(row) ? '收起' : '展开'} onClick={() => onToggle(row)}>
            <ChevronRight aria-hidden className={'h-3.5 w-3.5 transition-transform' + (rowOpen(row) ? ' rotate-90' : '')} />
          </button>
        ) : (
          <span className="w-[22px] shrink-0" />
        )}
        <Name {...props} checked={checked} />
      </div>
      <Cells {...props} />
      <div role="gridcell" className="sw-actions">
        {row.kind === 'agreement' && props.mayWrite && !row.agreement.draft && !props.renewalIssueOf(row.agreement) ? (
          <button type="button" tabIndex={-1} className="sw-icon" aria-label={`续签 ${row.agreement.record.objectId}`} title="续签（R）" onClick={() => props.onRenew(row.agreement)}>
            <CalendarCheck aria-hidden className="h-4 w-4" />
          </button>
        ) : null}
        {picked ? (
          <button type="button" tabIndex={-1} className="sw-icon" aria-haspopup="menu" aria-label="更多操作" title="更多操作" onClick={menuAt}>
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function Two({ first, second, title }: { first: ReactNode; second?: ReactNode; title?: string }) {
  return (
    <span className="min-w-0 flex-1" title={title}>
      <span className="block truncate leading-5 text-idpxyz-textBright">{first}</span>
      {second ? <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{second}</span> : null}
    </span>
  );
}

function Name({ row, network, dimensions, mayWrite, checked, onCheck, onAction, onCooperate }: SupplierTreeProps & { row: TreeRow }) {
  if (row.kind === 'group') {
    const label = treeGroupLabel(network, row.dimension, row.id);
    if (row.dimension === 'company') {
      const company = companyById(network, row.id);
      return (
        <>
          {company ? <UnitMark network={network} partyId={company.partyId} ours /> : <PartyTile kind="NONE" small />}
          <Two first={<b className="font-semibold">{label}</b>} second={company ? company.short + ' · ' + row.id : undefined} title={label} />
          {company?.closed ? <StatusPill label={company.closed} tone="muted" /> : null}
        </>
      );
    }
    if (row.dimension === 'supplier') {
      const cooperation = row.companyId ? cooperationBetween(network, row.id, row.companyId) : null;
      const role = cooperation?.relationship?.role;
      return (
        <>
          <UnitMark network={network} partyId={row.id} />
          <Two first={label} second={[row.id, role ? labelOf(partyRoleLabels, role) : '', network.units.get(row.id)?.party?.directory?.city].filter(Boolean).join(' · ')} title={label} />
          {cooperation?.state === 'CANDIDATE' ? <StatusPill label="合作待确认" tone="warn" /> : null}
        </>
      );
    }
    return (
      <>
        <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-idpxyz-hover text-idpxyz-breadcrumb">
          {row.dimension === 'service' ? <PartyServiceIcon code={row.id} className="h-[15px] w-[15px]" /> : <Layers className="h-[15px] w-[15px]" />}
        </span>
        <Two first={label} />
      </>
    );
  }
  if (row.kind === 'agreement') {
    const a = row.agreement;
    return (
      <>
        <input
          type="checkbox"
          tabIndex={-1}
          className="h-3.5 w-3.5 shrink-0"
          checked={checked.has(a.key)}
          aria-label={`选择 ${a.record.objectId} ${a.record.version}`}
          onChange={() => onCheck(a.key)}
        />
        <Two
          first={a.name}
          title={a.name}
          second={
            <>
              <span className="font-mono">
                {a.record.objectId} · {a.record.version}
              </span>
              {dimensions.includes('supplier') ? '' : ' · ' + unitName(network, a.supplierId)}
              {dimensions.includes('company') ? '' : ' · ' + (companyById(network, a.companyId)?.short ?? a.companyId)}
            </>
          }
        />
        {agreementStateWord(a) === '已生效' ? null : <AgreementPill a={a} />}
      </>
    );
  }
  if (row.kind === 'plan')
    return (
      <>
        <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-idpxyz-hover text-idpxyz-breadcrumb">
          <BadgeDollarSign className="h-[15px] w-[15px]" />
        </span>
        <span className="truncate font-mono text-idpxyz-text">{row.plan.split('@')[0]}</span>
      </>
    );
  if (row.kind === 'bare')
    return mayWrite ? (
      <button type="button" tabIndex={-1} className="sw-link" onClick={() => onCooperate(row.companyId)}>
        <Handshake aria-hidden className="h-3.5 w-3.5" />
        还没有供应商，建立第一段合作
      </button>
    ) : (
      <span className="text-idpxyz-breadcrumb">还没有供应商</span>
    );
  const { cooperation, hadAgreements } = row.vacancy;
  const pending = cooperation.state === 'CANDIDATE';
  // 上面没按哪一方分组，这一行就得自己说是谁。
  const who = [dimensions.includes('supplier') ? '' : unitName(network, cooperation.supplierId), dimensions.includes('company') ? '' : companyById(network, cooperation.companyId)?.short].filter(Boolean).join(' · ');
  const text = (who ? who + '：' : '') + (pending ? '合作还没确认' : hadAgreements ? '没有在用的协议' : '还没有协议');
  if (!mayWrite) return <span className="text-idpxyz-breadcrumb">{text}</span>;
  return (
    <button
      type="button"
      tabIndex={-1}
      className="sw-link"
      onClick={() => onAction({ kind: pending ? 'confirm' : 'draft', supplierId: cooperation.supplierId, companyId: cooperation.companyId })}
    >
      {pending ? <Handshake aria-hidden className="h-3.5 w-3.5" /> : <FilePlus2 aria-hidden className="h-3.5 w-3.5" />}
      {text}，{pending ? '去确认' : hadAgreements ? '起草一份' : '起草第一份'}
    </button>
  );
}

function Cells({ row, network, scale, today }: SupplierTreeProps & { row: TreeRow; today: number }) {
  const cells = (service: ReactNode, life: ReactNode, pricing: ReactNode, ready: ReactNode) => (
    <>
      <div role="gridcell" data-col="service">
        {service}
      </div>
      <div role="gridcell">{life}</div>
      <div role="gridcell" data-col="pricing">
        {pricing}
      </div>
      <div role="gridcell" data-col="ready">
        {ready}
      </div>
    </>
  );
  const quiet = (text: ReactNode, title?: string) => (
    <span className="block truncate text-idpxyz-breadcrumb" title={title}>
      {text}
    </span>
  );
  if (row.kind === 'group') {
    const s = row.summary;
    const services = row.dimension === 'supplier' ? serviceText(network.units.get(row.id)?.party?.serviceCategories ?? []) : '';
    // 展开着又只有一份协议时，下一行就是同样的几个字，不写第二遍。
    const repeated = row.open && s.agreements === 1 && row.level > 0;
    const life = !s.agreements ? '还没有协议' : s.lapsed ? `${s.lapsed} 份已到期` : s.due ? `${s.due} 份即将到期` : s.earliestEnd ? `最早 ${day(s.earliestEnd)}` : s.ended === s.agreements ? '都已结束' : '长期有效';
    const running = s.agreements - s.ended;
    return cells(
      row.dimension === 'supplier' ? quiet(services, services) : row.supplierId ? null : quiet(s.suppliers + ' 家供应商'),
      repeated ? null : quiet(life, s.earliestEnd && !s.lapsed && !s.due ? life + ' 到期' : life),
      null,
      repeated || !running ? null : quiet(`${s.ready}/${running} 份已齐`),
    );
  }
  if (row.kind === 'plan') {
    const note = row.agreement.planNotes?.[row.agreement.plans.indexOf(row.plan)];
    return cells(
      quiet(pricingMode(row.plan)),
      quiet(row.plan.includes('@') ? '锁定 ' + row.plan.split('@')[1] : '跟随最新版'),
      null,
      quiet(note === undefined ? '没核对' : note || '已发布', note),
    );
  }
  if (row.kind !== 'agreement') return cells(null, null, null, null);
  const a = row.agreement;
  const end = a.endsAt;
  const bar = lifeBarOf(scale, a);
  const charge = a.draft ? '计费见审批稿' : chargeSummary(a.record);
  const ready = readinessOf(a.steps);
  const services = serviceText(a.services);
  return cells(
    <span className="block truncate" title={services}>
      {services || '—'}
    </span>,
    <span className="block" title={`${startLabel(a.startsAt)} 至 ${endLabel(end)}`}>
      <span className="block truncate leading-4">{end ? '至 ' + day(end) : '长期有效'}</span>
      <span aria-hidden className="sw-life" data-tone={a.draft ? 'draft' : a.due || a.lapsed ? 'warn' : undefined}>
        <i style={{ left: bar.left + '%', right: bar.right + '%' }} />
        <u style={{ left: today + '%' }} />
      </span>
    </span>,
    <span className="block" title={charge}>
      <span className="block truncate leading-4">{planBrief(a.plans)}</span>
      <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{charge}</span>
    </span>,
    <span className="block" title={stepsTitle(a.steps)}>
      <span className={'block truncate leading-4' + (ready.state === 'missing' ? '' : ' text-idpxyz-breadcrumb')}>{ready.text}</span>
      <ReadyBar steps={a.steps} />
    </span>,
  );
}
