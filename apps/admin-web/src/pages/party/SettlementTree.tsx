import { useId, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject, type UIEventHandler } from 'react';
import { ChevronRight, FileText, MoreHorizontal } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { StatusPill } from '../../components/StatusPill';
import { currencyLabel } from '../refdata-names';
import { dayText, untilText } from './party-network';
import { Guides, Logo, Two, under } from './party-workspace-parts';
import { companyShort, contractWords, customerNote, feePill, lacksTerms, methodName, methodOf, partyShort, waitingWords, type Cover, type CoverContract, type CoverRow, type Fee } from './settlement-cover';
import type { SettlementDrag } from './use-settlement-drag';

/** 行尾那一枚：这一行接下来该办的一件事。 */
export interface NextStep {
  label: string;
  title: string;
  run: () => void;
}
interface TreeProps {
  cover: Cover;
  rows: readonly CoverRow[];
  /** 列出几家客户，收着的也算。 */
  count: number;
  width: number;
  current: string | null;
  /** 右栏里看着的、表单正在办的那一行。 */
  selected: string | null;
  mayWrite: boolean;
  drag: SettlementDrag;
  scroll: { ref: RefObject<HTMLDivElement | null>; style?: CSSProperties; onScroll?: UIEventHandler };
  stageRef: RefObject<HTMLDivElement | null>;
  scopeName: (scope: string) => string;
  nextOf: (row: CoverRow) => NextStep | null;
  onPick: (row: CoverRow) => void;
  onToggle: (row: CoverRow) => void;
  onMenu: (row: CoverRow, x: number, y: number) => void;
}

const headHeight = 32;
const nameWidth = 230;
const endWidth = 112;
type ColumnKey = 'method' | 'company' | 'period' | 'state';
/** 左栏多宽摆几列：怎么结永远在，它自己会写「还没定」。 */
const columnsAt = (width: number): { key: ColumnKey; header: string; width: number }[] => [
  { key: 'method', header: '怎么结', width: 132 },
  ...(width >= 960 ? [{ key: 'company' as const, header: '由哪家公司结', width: 136 }] : []),
  ...(width >= 760 ? [{ key: 'period' as const, header: '有效期', width: 156 }] : []),
  ...(width >= 620 ? [{ key: 'state' as const, header: '状态', width: width >= 1080 ? 250 : 190 }] : []),
];

export function SettlementTree(props: TreeProps) {
  const { rows, count, current, width, scroll, stageRef } = props;
  const id = useId();
  const columns = columnsAt(width);
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.ref.current,
    estimateSize: (i) => (rows[i].level === 0 ? 46 : 44),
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
  const layout = {
    '--bp-cols': [`minmax(${nameWidth}px,1fr)`, ...columns.map((c) => c.width + 'px'), endWidth + 'px'].join(' '),
    minWidth: nameWidth + endWidth + columns.reduce((sum, c) => sum + c.width + 12, 12) + 20,
  } as CSSProperties;
  return (
    <div ref={scroll.ref} style={scroll.style} onScroll={scroll.onScroll} className="sw-scroll" data-pane="list">
      <div ref={stageRef} role="treegrid" aria-label="各客户怎么结" aria-rowcount={rows.length + 1} aria-activedescendant={items.some((i) => i.index === at) ? id + at : undefined} tabIndex={0} className="sw-tree st-tree" style={layout}>
        <div role="rowgroup" className="sw-head">
          <div role="row" aria-rowindex={1} className="sw-row sw-row-head">
            <div role="columnheader" className="bp-stick flex items-center gap-2 pl-3">
              客户、合同与费用
              {count ? <span className="whitespace-nowrap text-idpxyz-text">{count} 家</span> : null}
            </div>
            {columns.map((c) => (
              <div key={c.key} role="columnheader" className="truncate">
                {c.header}
              </div>
            ))}
            <div role="columnheader">
              <span className="sr-only">下一步与更多操作</span>
            </div>
          </div>
        </div>
        <div role="rowgroup" style={{ height: virtual.getTotalSize() - headHeight, position: 'relative' }}>
          {items.map((item) => (
            <Line key={item.key} {...props} columns={columns} row={rows[item.index]} id={id + item.index} index={item.index} style={{ height: item.size, transform: `translateY(${item.start - headHeight}px)` }} />
          ))}
        </div>
      </div>
    </div>
  );
}

type LineProps = TreeProps & { row: CoverRow; columns: ReturnType<typeof columnsAt> };

/** 能拿起来照着定的：定好的一项，或有定好的几项的整份合同。 */
function liftOf(row: CoverRow) {
  if (row.kind === 'customer') return null;
  const feeKey = row.kind === 'fee' ? row.fee.key : undefined;
  return { source: { contractKey: row.contract.key, feeKey }, label: row.kind === 'fee' ? row.fee.chargeScope + (row.fee.term ? '，' + methodName(row.fee.term.record.method) : '') : `${row.contract.objectId} 定的几项` };
}
function dropTone(row: CoverRow, drag: SettlementDrag): string | undefined {
  if (!drag.view) return undefined;
  if (row.kind === 'customer') return 'no';
  const verdict = drag.verdictAt(row.contract.key);
  return verdict ? verdict.tone + (drag.view.over === row.contract.key ? ' over' : '') : undefined;
}

function Line(props: LineProps & { id: string; index: number; style: CSSProperties }) {
  const { row, current, selected, drag, mayWrite, nextOf, onPick, onToggle, onMenu, columns } = props;
  const lift = mayWrite && drag.lifts(row) ? liftOf(row) : null;
  const held = drag.view?.source;
  const lifted = !!lift && held?.contractKey === lift.source.contractKey && held.feeKey === lift.source.feeKey;
  const inert = (target: EventTarget) => target instanceof Element && !!target.closest('button,a');
  const next = nextOf(row);
  return (
    <div
      role="row"
      id={props.id}
      aria-rowindex={props.index + 2}
      aria-level={row.level + 1}
      aria-posinset={row.position}
      aria-setsize={row.siblings}
      aria-expanded={row.open}
      aria-selected={row.kind === 'customer' ? undefined : row.key === selected}
      data-kind={row.kind === 'customer' ? 'group' : row.kind}
      data-level={row.level}
      data-key={row.key}
      data-contract={row.kind === 'customer' ? undefined : row.contract.key}
      data-past={(row.kind === 'contract' ? row.contract.stage === 'past' : row.kind === 'fee' && row.fee.state === 'gone') || undefined}
      data-current={current === row.key || undefined}
      data-drop={dropTone(row, drag)}
      data-lifted={lifted || undefined}
      data-draggable={lift ? '' : undefined}
      className="sw-row sw-row-body bp-row"
      style={props.style}
      onPointerDown={lift ? (e) => drag.start(e, lift.source, lift.label) : undefined}
      onClick={(e) => {
        if (!inert(e.target)) onPick(row);
      }}
      onDoubleClick={(e) => {
        if (row.kind === 'contract' && row.open !== undefined && !inert(e.target)) onToggle(row);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(row, e.clientX, e.clientY);
      }}
    >
      <div role="gridcell" className="sw-name bp-stick">
        <Guides row={row} />
        {row.open !== undefined ? (
          <button type="button" tabIndex={-1} className="sw-twisty" aria-label={row.open ? '收起' : '展开'} onClick={() => onToggle(row)}>
            <ChevronRight aria-hidden className={'h-3.5 w-3.5 transition-transform' + (row.open ? ' rotate-90' : '')} />
          </button>
        ) : (
          <span className={row.kind === 'fee' ? 'w-[6px] shrink-0' : 'w-[14px] shrink-0'} />
        )}
        <Name {...props} />
      </div>
      {row.kind === 'fee' ? (
        columns.map((c) => (
          <div key={c.key} role="gridcell" className="min-w-0 overflow-hidden">
            <FeeCell {...props} fee={row.fee} contract={row.contract} column={c.key} />
          </div>
        ))
      ) : (
        <div role="gridcell" className="min-w-0" style={{ gridColumn: 'span ' + columns.length }}>
          <Words row={row} />
        </div>
      )}
      <div role="gridcell" className="bp-end">
        {next ? (
          <button type="button" tabIndex={-1} className="bp-next" title={next.title} onClick={next.run}>
            {next.label}
          </button>
        ) : null}
        <button type="button" tabIndex={-1} className="sw-icon bp-more" aria-haspopup="menu" aria-label="更多操作" title="更多操作（右键也可以）" onClick={(e) => onMenu(row, ...under(e.currentTarget))}>
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

function Name({ row, scopeName }: LineProps) {
  if (row.kind === 'customer') {
    const { customer } = row;
    return (
      <>
        <Logo of={customer.unit ?? { short: customer.short }} />
        <Two first={<b className="font-semibold">{customer.name}</b>} second={customer.unit ? [customer.id, customer.short !== customer.name ? customer.short : ''].filter(Boolean).join(' · ') : ''} title={customer.name} />
      </>
    );
  }
  if (row.kind === 'contract') {
    const { contract } = row;
    const scope = contract.record ? scopeName(contract.record.scope) : '合同册上查不到';
    return (
      <>
        <span aria-hidden className="grid h-6 w-6 shrink-0 place-items-center rounded-md bg-idpxyz-hover text-idpxyz-breadcrumb">
          <FileText className="h-3.5 w-3.5" />
        </span>
        <Two
          first={
            <>
              {contract.objectId} <span className="text-idpxyz-breadcrumb">{contract.version}</span>
            </>
          }
          second={scope}
          title={[contract.objectId, contract.version, scope].filter(Boolean).join(' ')}
        />
      </>
    );
  }
  const { fee } = row;
  const code = fee.term ? `${fee.term.record.objectId} ${fee.term.record.version}` : fee.draft ? `${fee.draft.objectId} ${fee.draft.version}` : '';
  return <Two first={fee.chargeScope} second={code} title={[fee.chargeScope, code].filter(Boolean).join('\n')} />;
}

const quiet = (text: ReactNode, title?: string) => (
  <span className="block truncate text-idpxyz-breadcrumb" title={title ?? (typeof text === 'string' ? text : undefined)}>
    {text}
  </span>
);
/** 客户与合同那两行不分列，一句话说到哪了。 */
function Words({ row }: { row: Exclude<CoverRow, { kind: 'fee' }> }) {
  if (row.kind === 'customer') return quiet(customerNote(row.customer));
  const { contract } = row;
  const { record } = contract;
  const stage = { now: '', later: '还没开始', past: '已结束', unlisted: '' }[contract.stage];
  const text = [stage, contract.stage === 'past' ? '' : contractWords(contract), record ? `合同${contract.stage === 'later' ? dayText(record.effectiveStartsAt) + ' 起，' : ''}${untilOf(contract)}` : ''].filter(Boolean).join(' · ');
  return (
    <span className={'block truncate ' + (lacksTerms(contract) ? 'text-idpxyz-text' : 'text-idpxyz-breadcrumb')} title={text}>
      {text}
    </span>
  );
}
export const untilOf = (contract: CoverContract) => (Number.isFinite(contract.endsAt) ? untilText(new Date(contract.endsAt).toISOString()) : '长期有效');

function FeeCell({ cover: { book }, contract, fee, column, columns }: LineProps & { contract: CoverContract; fee: Fee; column: ColumnKey }) {
  const { term, draft, state } = fee;
  const pill = feePill(fee);
  if (column === 'method') {
    const method = methodOf(fee);
    // 状态那一列收起来时，不平常的情形并在这一格里说。
    const said = columns.some((c) => c.key === 'state') || state === 'using' ? '' : pill.label;
    const lacking = !method || state === 'missing';
    return (
      <span className="block min-w-0" title={fee.why || undefined}>
        <span className="block truncate leading-[18px]">
          {lacking ? <span className={toneText.warn}>还没定</span> : <span className={state === 'gone' || state === 'over' ? 'text-idpxyz-breadcrumb' : 'st-method'}>{methodName(method)}</span>}
          {said && !lacking ? <span className={toneText[pill.tone]}> · {said}</span> : null}
        </span>
        {fee.currency ? <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{currencyLabel(fee.currency)}</span> : null}
      </span>
    );
  }
  if (column === 'company') {
    if (!fee.legalEntity) return quiet('—');
    const other = fee.counterparty !== contract.customerId;
    return (
      <span className="block min-w-0">
        <span className="block truncate leading-[18px]">{companyShort(book, fee.legalEntity)}</span>
        {other ? <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">和 {partyShort(book, fee.counterparty)} 结</span> : null}
      </span>
    );
  }
  if (column === 'period') {
    const from = term?.record.effectiveStartsAt ?? draft?.startsAt;
    if (!from) return quiet('—');
    const to = term ? (Number.isFinite(term.endsAt) ? new Date(term.endsAt).toISOString() : undefined) : draft?.endsAt;
    return (
      <span className="block min-w-0">
        <span className="block truncate leading-[18px]">{untilText(to)}</span>
        <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{dayText(from)} 起</span>
      </span>
    );
  }
  // 在用的那条另有一份新的在审批时，说审批那一份：接下来要办的是它。
  const why = fee.why || waitingWords(fee);
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5" title={why || undefined}>
      {/* 「还没定」已经写在怎么结那一格，这里只说为什么。 */}
      {state === 'missing' ? null : <StatusPill label={pill.label} tone={pill.tone} />}
      {why ? <span className={state === 'missing' ? 'line-clamp-2 leading-[17px] text-idpxyz-breadcrumb' : 'block max-w-full truncate type-caption leading-4 text-idpxyz-breadcrumb'}>{why}</span> : null}
    </span>
  );
}
const toneText = {
  good: '',
  muted: 'text-idpxyz-breadcrumb',
  info: 'text-[color:var(--ds-status-info-fg)]',
  warn: 'text-[color:var(--ds-status-warning-fg)]',
  bad: 'text-idpxyz-danger',
} as const;
