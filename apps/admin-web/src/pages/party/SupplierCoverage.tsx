import { memo, useId, useLayoutEffect, useMemo, useRef, type CSSProperties, type MouseEvent, type PointerEvent, type RefObject, type UIEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ChevronRight, Clock, MoreHorizontal, Plus, UserPlus } from 'lucide-react';
import { StatusPill } from '../../components/StatusPill';
import { statusToneText } from '../../components/status-tone';
import { endLabel, periodText, startLabel } from './agreement-period';
import { partyServiceCategoryHints } from './presentation';
import { PartyServiceIcon } from './party-role-visuals';
import type { Coverage, CoverageCell, CoverageColumn, CoverageRow, PoolUnit } from './supplier-coverage';
import { readinessOf, serviceName, unitName, type SupplyAgreement, type SupplyDragSource, type SupplyNetwork } from './supplier-network';
import { selectionText, treeGroupLabel, type SupplySelection } from './supplier-tree';
import { UnitMark } from './SupplierTree';
import type { SupplyDrag } from './use-supply-drag';

const unitHeight = 50;
/** 一格最多摆几张，多的收成「还有几份」：几十家末端供应商摊开，下面几个环节就都看不见了。 */
const cellLimit = 4;
const day = (at?: string) => endLabel(at).slice(0, 10);

export interface SupplierCoverageProps {
  network: SupplyNetwork;
  coverage: Coverage;
  pool: readonly PoolUnit[];
  /** 名单是筛过的；一家都没有时话要说得不一样。 */
  filtered: boolean;
  mayWrite: boolean;
  selection: SupplySelection | null;
  /** 键盘光标：格子的编号，与名单里的供应商。 */
  cell: string | null;
  unit: string | null;
  drag: SupplyDrag;
  scroll: { ref: RefObject<HTMLDivElement | null>; style: object; onScroll: (event: UIEvent<HTMLDivElement>) => void };
  gridRef: RefObject<HTMLDivElement | null>;
  poolRef: RefObject<HTMLDivElement | null>;
  /** cell 是点在哪一格里，光标跟过去。 */
  onSelect: (selection: SupplySelection, cell?: string) => void;
  onMenu: (selection: SupplySelection, x: number, y: number, cell?: string) => void;
  onNewSupplier: () => void;
}

/** 点击、右键与拖动的几个入口。身份不变，格子才能不跟着拖动的每一步重画。 */
interface Hands {
  select: SupplierCoverageProps['onSelect'];
  menu: SupplierCoverageProps['onMenu'];
  menuUnder: (selection: SupplySelection, event: MouseEvent<HTMLElement>, cell?: string) => void;
  drag: (event: PointerEvent, source: SupplyDragSource, label: string) => void;
}

export function SupplierCoverage(props: SupplierCoverageProps) {
  const { network, coverage, mayWrite, selection, cell: current, drag, scroll, gridRef } = props;
  const id = useId();
  const latest = useRef(props);
  latest.current = props;
  const hands = useMemo(
    (): Hands => ({
      select: (...args) => latest.current.onSelect(...args),
      menu: (...args) => latest.current.onMenu(...args),
      menuUnder: (target, event, cell) => {
        const box = event.currentTarget.getBoundingClientRect();
        latest.current.onMenu(target, box.right - 208, box.bottom + 2, cell);
      },
      drag: (...args) => latest.current.drag.start(...args),
    }),
    [],
  );
  const rows = coverage.groups.flatMap((g) => g.rows);
  const at = rows.findIndex((r) => r.cells.some((c) => c.id === current));
  const active = at < 0 ? undefined : id + at + '-' + rows[at].cells.findIndex((c) => c.id === current);
  const shown = useRef(active);
  useLayoutEffect(() => {
    if (shown.current === active) return;
    shown.current = active;
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  const source = drag.view?.source;
  const over = drag.view?.over;
  const dropOf = (c: CoverageCell): string | undefined => {
    if (!source) return undefined;
    const verdict = drag.verdictAt({ companyId: c.companyId, service: c.service });
    if (!verdict) return undefined;
    // 资料上登记了这项服务的那几行先亮出来：拖的时候一眼看得出往哪放最合适。
    const fits = source.kind === 'agreement' || !!network.units.get(source.id)?.party?.serviceCategories?.includes(c.service);
    return verdict.tone + (fits ? ' fits' : '') + (over?.companyId === c.companyId && over.service === c.service ? ' over' : '');
  };
  /** 这一格里有没有选中的那一样；没有就不必跟着选中重画。 */
  const markOf = (c: CoverageCell): string | null => {
    if (!selection) return null;
    const here = selection.kind === 'segment' ? selection.id === c.id : c.agreements.some((a) => (selection.kind === 'agreement' ? a.key : selection.kind === 'supplier' ? a.supplierId : null) === selection.id);
    return here ? selectionText(selection) : null;
  };
  let index = -1;
  const row = (r: CoverageRow, line?: 'first' | 'mid' | 'last') => {
    index += 1;
    const position = index;
    return (
      <div key={r.service} role="row" className="sw-matrix-row">
        <div role="rowheader" className="sw-segment" data-covered={r.covered || undefined} data-line={line} title={(partyServiceCategoryHints as Record<string, string>)[r.service] ?? serviceName(r.service)}>
          <span aria-hidden className="sw-segment-mark">
            <PartyServiceIcon code={r.service} className="h-3.5 w-3.5" />
          </span>
          <span className="truncate">{serviceName(r.service)}</span>
        </div>
        {r.cells.map((c, i) => (
          <Cell
            key={c.id}
            id={id + position + '-' + i}
            cell={c}
            closed={shut[i]}
            current={c.id === current}
            mark={markOf(c)}
            drop={dropOf(c)}
            lifted={source?.kind === 'agreement' && c.agreements.some((a) => a.key === source.id) ? source.id : null}
            {...{ network, mayWrite, hands }}
          />
        ))}
      </div>
    );
  };
  const heading = { legs: '物流环节', wholes: '综合服务', others: '其他' };
  const shut = coverage.columns.map((c) => !c.company || !!c.company.closed);
  return (
    <div className="sw-cover">
      <Pool {...props} hands={hands} />
      <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="sw-matrix-scroll" data-pane="list">
        <div
          ref={gridRef}
          role="grid"
          aria-label="每家签约主体在各物流环节用的供应商"
          aria-activedescendant={active}
          tabIndex={0}
          className="sw-matrix"
          style={{ '--sw-n': coverage.columns.length } as CSSProperties}
        >
          <div role="row" className="sw-matrix-row sw-matrix-head">
            <div role="columnheader" className="sw-segment sw-corner">
              {heading.legs}
            </div>
            {coverage.columns.map((c) => (
              <Column key={c.companyId} column={c} selected={selection?.kind === 'company' && selection.id === c.companyId} {...{ network, drag, hands }} />
            ))}
          </div>
          {coverage.groups.map((g) => (
            <div key={g.key} role="rowgroup" aria-label={heading[g.key]}>
              {g.key === 'legs' ? null : (
                <div aria-hidden className="sw-matrix-group">
                  {heading[g.key]}
                </div>
              )}
              {g.rows.map((r, i) => row(r, g.key === 'legs' ? (i === 0 ? 'first' : i === g.rows.length - 1 ? 'last' : 'mid') : undefined))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Column({ column, network, drag, selected, hands }: { column: CoverageColumn; network: SupplyNetwork; drag: SupplyDrag; selected: boolean; hands: Hands }) {
  const { company, companyId } = column;
  const total = column.agreements + column.hidden;
  const count = column.hidden ? `${column.agreements} / ${total} 份协议` : total ? total + ' 份协议' : '还没有协议';
  const urgent = column.lapsed ? column.lapsed + ' 份已到期' : column.due ? column.due + ' 份即将到期' : '';
  if (!company)
    return (
      <div role="columnheader" className="sw-column px-1.5">
        <span className="min-w-0">
          <span className="block truncate font-semibold text-idpxyz-textBright">{treeGroupLabel(network, 'company', companyId)}</span>
          <span className="block truncate type-caption text-idpxyz-breadcrumb">{count}</span>
        </span>
      </div>
    );
  const verdict = drag.view ? drag.verdictAt({ companyId }) : null;
  const over = drag.view?.over?.companyId === companyId && drag.view.over.service === undefined;
  return (
    <div role="columnheader" className="sw-column" data-company={companyId} data-drop={verdict ? verdict.tone + (over ? ' over' : '') : undefined}>
      <button
        type="button"
        className="sw-column-button"
        aria-pressed={selected}
        title={company.name}
        onClick={() => hands.select({ kind: 'company', id: companyId })}
        onContextMenu={(e) => {
          e.preventDefault();
          hands.menu({ kind: 'company', id: companyId }, e.clientX, e.clientY);
        }}
      >
        <UnitMark network={network} partyId={company.partyId} ours />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-semibold leading-4 text-idpxyz-textBright">{company.short}</span>
          <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{[count, urgent].filter(Boolean).join(' · ')}</span>
        </span>
        {company.closed ? <StatusPill label={company.closed} tone="muted" /> : null}
      </button>
    </div>
  );
}

interface CellProps {
  id: string;
  cell: CoverageCell;
  closed: boolean;
  current: boolean;
  mark: string | null;
  drop?: string;
  lifted: string | null;
  network: SupplyNetwork;
  mayWrite: boolean;
  hands: Hands;
}

const Cell = memo(function Cell({ id, cell, closed, current, mark, drop, lifted, network, mayWrite, hands }: CellProps) {
  const { agreements, hidden, able, service, companyId } = cell;
  const self: SupplySelection = { kind: 'segment', id: cell.id };
  const shown = agreements.length > cellLimit ? agreements.slice(0, cellLimit - 1) : agreements;
  const twice = new Set(shown.flatMap((a, i) => (shown.some((b, j) => i !== j && a.supplierId === b.supplierId) ? [a.supplierId] : [])));
  const open = !agreements.length && !hidden;
  const More = mayWrite ? Plus : ChevronRight;
  return (
    <div
      role="gridcell"
      id={id}
      className="sw-cell"
      data-company={closed ? undefined : companyId}
      data-service={closed ? undefined : service}
      data-open={open || undefined}
      data-idle={cell.idle || undefined}
      data-aside={cell.aside || undefined}
      data-current={current || undefined}
      data-drop={drop}
      aria-selected={mark === selectionText(self)}
      title={able.length > 1 ? able.slice(0, 8).map((s) => unitName(network, s)).join('、') + (able.length > 8 ? ' 等' : '') : undefined}
      onClick={(e) => {
        if (!cell.idle && !(e.target instanceof Element && e.target.closest('.sw-card,button'))) hands.select(self, cell.id);
      }}
      onContextMenu={(e) => {
        if (cell.idle || (e.target instanceof Element && e.target.closest('.sw-card'))) return;
        e.preventDefault();
        hands.menu(self, e.clientX, e.clientY, cell.id);
      }}
    >
      {open ? (
        cell.idle ? null : able.length ? (
          <span className="sw-cell-able">
            {mayWrite ? <Plus aria-hidden className="h-3.5 w-3.5 shrink-0" /> : null}
            <span className="truncate">{unitName(network, able[0])}</span>
            <span className="shrink-0">{able.length > 1 ? `等 ${able.length} 家可承接` : '可承接'}</span>
          </span>
        ) : (
          <span className="sw-cell-none">暂无可承接的供应商</span>
        )
      ) : (
        <>
          <div className="sw-cards">
            {shown.map((a) => (
              <Card key={a.key} a={a} named={twice.has(a.supplierId)} mark={mark} lifted={a.key === lifted} cell={cell.id} {...{ network, mayWrite, hands }} />
            ))}
            {agreements.length > shown.length ? (
              <button type="button" tabIndex={-1} className="sw-cell-rest" onClick={() => hands.select(self, cell.id)}>
                还有 {agreements.length - shown.length} 份
              </button>
            ) : null}
            {agreements.length ? null : <span className="px-2 text-idpxyz-breadcrumb">另有 {hidden} 份协议</span>}
          </div>
          {service && !closed ? (
            <button type="button" tabIndex={-1} className="sw-cell-more" aria-label="查看可承接的供应商" title="查看可承接的供应商" onClick={() => hands.select(self, cell.id)}>
              <More aria-hidden className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </>
      )}
    </div>
  );
});

/** 卡片第二行：到哪天为止，不是正常在用的再说一句。日期在前——格子窄的时候截掉的是后面那几个字，前面的图标和提示还说着。 */
function untilText(a: SupplyAgreement): string {
  const end = a.endsAt ? '至 ' + day(a.endsAt) : '长期有效';
  if (a.draft) return a.state + ' · ' + end;
  if (a.lapsed) return day(a.endsAt) + ' 已到期';
  if (a.due) return end + ' 即将到期';
  if (a.state === '待生效') return startLabel(a.startsAt).slice(0, 10) + ' 起生效';
  return a.state === '已生效' ? end : a.state + ' · ' + end;
}

function Card({ a, named, mark, lifted, cell, network, mayWrite, hands }: { a: SupplyAgreement; named: boolean; mark: string | null; lifted: boolean; cell: string; network: SupplyNetwork; mayWrite: boolean; hands: Hands }) {
  const self: SupplySelection = { kind: 'agreement', id: a.key };
  const urgent = a.due || a.lapsed;
  return (
    <div
      className="sw-card"
      data-agreement={a.key}
      data-draft={a.draft ? '' : undefined}
      data-mark={mark === selectionText(self) ? 'self' : mark === 'supplier:' + a.supplierId ? 'same' : undefined}
      data-draggable={mayWrite ? '' : undefined}
      data-lifted={lifted || undefined}
      title={[a.name, `${a.record.objectId} · ${a.record.version}`, periodText(a.startsAt, a.endsAt), '准备情况：' + readinessOf(a.steps).text].join('\n')}
      onPointerDown={mayWrite ? (e) => hands.drag(e, { kind: 'agreement', id: a.key, from: a.companyId }, a.name) : undefined}
      onClick={(e) => {
        if (!(e.target instanceof Element && e.target.closest('button'))) hands.select(self, cell);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        hands.menu(self, e.clientX, e.clientY, cell);
      }}
    >
      <UnitMark network={network} partyId={a.supplierId} />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium leading-4 text-idpxyz-textBright">{a.supplierId ? unitName(network, a.supplierId) : a.name}</span>
        <span className="flex items-center gap-1 type-caption leading-4 text-idpxyz-breadcrumb">
          {urgent ? <Clock aria-hidden className={'h-3 w-3 shrink-0 ' + statusToneText.warning} /> : null}
          <span className="truncate">{untilText(a) + (named ? ' · ' + a.name : '')}</span>
        </span>
      </span>
      <button type="button" tabIndex={-1} className="sw-icon sw-card-menu" aria-haspopup="menu" aria-label="更多操作" title="更多操作" onClick={(e) => hands.menuUnder(self, e, cell)}>
        <MoreHorizontal aria-hidden className="h-4 w-4" />
      </button>
    </div>
  );
}

// ── 供应商名单 ──────────────────────────────────────────────

function Pool({ network, pool, filtered, mayWrite, selection, unit, drag, poolRef, hands, onNewSupplier }: SupplierCoverageProps & { hands: Hands }) {
  const id = useId();
  const virtual = useVirtualizer({ count: pool.length, getScrollElement: () => poolRef.current, estimateSize: () => unitHeight, getItemKey: (i) => pool[i].supplierId, overscan: 8 });
  const at = unit === null ? -1 : pool.findIndex((u) => u.supplierId === unit);
  const shown = useRef(unit);
  useLayoutEffect(() => {
    if (shown.current === unit) return;
    shown.current = unit;
    if (at >= 0) virtual.scrollToIndex(at);
  }, [unit, at, virtual]);
  const items = virtual.getVirtualItems();
  const source = drag.view?.source;
  return (
    <section className="sw-pool" aria-label="供应商名单">
      <header className="sw-pool-head">
        <h2 className="font-semibold text-idpxyz-textBright">
          供应商<span className="ml-1.5 font-normal text-idpxyz-breadcrumb">{pool.length} 家</span>
        </h2>
        {mayWrite && pool.length ? <p className="sw-pool-tip">拖进右边的格子，起草协议</p> : null}
      </header>
      <div ref={poolRef} role="listbox" aria-label="供应商" tabIndex={0} className="sw-pool-list" aria-activedescendant={items.some((i) => i.index === at) ? id + at : undefined}>
        {pool.length ? (
          <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
            {items.map((item) => {
              const u = pool[item.index];
              const self: SupplySelection = { kind: 'supplier', id: u.supplierId };
              const name = unitName(network, u.supplierId);
              const services = u.services.map(serviceName).join('、') || '没有登记服务类型';
              const apart = u.cooperation === 'NONE' || u.cooperation === 'ENDED';
              return (
                <div
                  key={item.key}
                  id={id + item.index}
                  role="option"
                  aria-selected={selection?.kind === 'supplier' && selection.id === u.supplierId}
                  className="sw-unit"
                  data-supplier={u.supplierId}
                  data-current={u.supplierId === unit || undefined}
                  data-draggable={mayWrite ? '' : undefined}
                  data-lifted={(source?.kind === 'supplier' && source.id === u.supplierId) || undefined}
                  style={{ transform: `translateY(${item.start}px)` }}
                  title={[network.units.get(u.supplierId)?.name ?? name, services, u.cooperation === 'CANDIDATE' ? '合作待确认' : apart ? '未合作' : ''].filter(Boolean).join('\n')}
                  onPointerDown={mayWrite ? (e) => hands.drag(e, { kind: 'supplier', id: u.supplierId, from: '' }, name) : undefined}
                  onClick={() => hands.select(self)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    hands.menu(self, e.clientX, e.clientY);
                  }}
                >
                  <UnitMark network={network} partyId={u.supplierId} />
                  <span className="sw-unit-text">
                    <span className="block truncate font-medium leading-4 text-idpxyz-textBright">{name}</span>
                    <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{services}</span>
                  </span>
                  {u.cooperation === 'CANDIDATE' ? (
                    <Clock role="img" aria-label="合作待确认" className={'h-3.5 w-3.5 shrink-0 ' + statusToneText.warning} />
                  ) : apart ? (
                    <span className="sw-unit-note type-caption text-idpxyz-breadcrumb">未合作</span>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="px-1 py-2 type-body text-idpxyz-breadcrumb">{filtered ? '没有符合条件的供应商' : '还没有供应商'}</p>
        )}
      </div>
      {mayWrite ? (
        <button type="button" className="sw-pool-add" title="新增供应商" onClick={onNewSupplier}>
          <UserPlus aria-hidden className="h-3.5 w-3.5 shrink-0" />
          <span className="sw-pool-add-text">新增供应商</span>
        </button>
      ) : null}
    </section>
  );
}
