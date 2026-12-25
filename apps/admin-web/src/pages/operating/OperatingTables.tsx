import { useRef, type ReactNode } from 'react';
import type { WorkbenchColumn, WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { CatalogueFacets } from '../catalogue-query';
import { customersNamed } from '../exceptions/exception-words';
import { goodsMenu, searched, unfound, useFound } from '../exceptions/parts';
import { bookOf, Only, type BookProps } from '../operations/book';
import { Act, Moment, Quiet, Standing, TwoLines } from '../operations/node-ops-parts';
import { Goods } from '../operations/TransportTables';
import type { TransportNames } from '../operations/use-transport-names';
import type { CostAllocationRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { operatingPage, progressCodes, reasonCodes, type OperatingPlace, type OperatingShow } from './operating-address';
import { loadAllocations, loadParcels, type ParcelInHand } from './operating-books';
import { fixOf, hasLeft, isLoss, lackOption, missingText, placeOf, progressWord, resultAt, sideText, silentBases, sourceName, standingOf, taskWords } from './operating-words';

// 经营核算页的两张表：一件货赚了多少、算不出来的缺什么；一笔几件货一起的成本怎么分的。点一行开右栏。

export interface OperatingTableProps extends BookProps {
  names: TransportNames;
  /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */
  round: number;
  place: OperatingPlace;
  onPlace: (change: Partial<Pick<OperatingPlace, 'only' | 'lack'>>) => void;
  onAll: () => void;
}
const { usePage, Book } = bookOf({ page: operatingPage, prefix: 'operating', endpoint: 'GET /settlement-operating-results' });
export const operatingHints: Readonly<Record<OperatingShow, string>> = { parcels: '搜运单号、包裹号、客户…', allocations: '搜运单号、包裹号、规则…' };

const direction = ({ dir }: WorkbenchSort) => (dir === 1 ? '' : '-');
const Money = ({ children, loss }: { children: string; loss?: boolean }) => <span className={`whitespace-nowrap font-mono tabular-nums ${loss ? 'text-[color:var(--ds-status-danger-fg)]' : 'text-idpxyz-textBright'}`}>{children}</span>;
/** 去别的页补：点它不打开这一行的右栏。 */
const go = (href: string) => () => {
  window.location.hash = href;
};

// ── 每件毛利 ──

/** 有几件才列出来；点着的那一项总在。 */
const counted = <Code extends string>(codes: readonly Code[], counts: CatalogueFacets[string] | undefined, chosen: string, word: (code: Code) => string) =>
  codes.flatMap((value) => {
    const count = counts?.find((each) => each.value === value)?.count ?? 0;
    return count || value === chosen ? [{ value, label: count ? `${word(value)}（${count}）` : word(value) }] : [];
  });
function Margin({ row, basis }: { row: ParcelInHand; basis: string }): ReactNode {
  const result = resultAt(row, basis);
  if (result) return <Money loss={isLoss(result.margin)}>{formatMoney(result.margin, result.currency)}</Money>;
  const missing = row.dispositions.find((each) => each.basis === basis);
  if (missing) return <Quiet title={missingText(missing, row)}>还没有</Quiet>;
  return silentBases(row).includes(basis) ? <Quiet title="收付两侧都还没有数">还没有</Quiet> : null;
}
export function ParcelsTable(table: OperatingTableProps) {
  const { place, onPlace, onAll, names } = table;
  const { task, only, lack } = place;
  const customers = useCustomerNames();
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`operating.sort.parcels.${task || 'all'}`, { key: 'at', dir: -1 });
  const found = useFound(table);
  const { q, parcel } = searched(found);
  const goods = parcel.parcel;
  const customer = goods ? [] : customersNamed(found.term, customers);
  const progress = task === 'fix' ? 'TO_FIX' : only;
  const filters = {
    ...(progress ? { progress: [progress] } : {}),
    ...(task === 'loss' ? { loss: ['true'] } : {}),
    ...(lack ? { reason: [lack] } : {}),
    ...(goods ? { scope: goods } : {}),
    ...(customer.length ? { customer } : {}),
  };
  const page = usePage(`parcels.${task || 'all'}`, { ...(goods ? {} : q), sort: `${direction(sort)}recordedAt`, filters }, loadParcels, (body) => body.parcels, 'settlement');
  const numberOf = useParcelNumbers(page.rows.map(({ scope }) => scope));
  const unadopted = page.answer?.kind === 'outcome' && page.answer.body.outcome === 'OPERATING_BASIS_UNCONFIGURED';
  // 各步、各样的件数跟着眼前的条件数；换条件等答复的那一会儿照旧摆着上一份。
  const counts = useRef<CatalogueFacets>(undefined);
  if (page.answer?.kind === 'outcome') counts.current = page.answer.body.facets;
  const facets = counts.current;
  const bases = new Set(page.rows.flatMap(({ adopted }) => adopted));
  const steps = counted(progressCodes, facets?.progress, only, progressWord);
  const reasons = counted(reasonCodes, facets?.reason, lack, lackOption);
  const columns: WorkbenchColumn<ParcelInHand>[] = [
    { key: 'goods', header: '哪件货', render: ({ scope }) => <Goods object={scope} numberOf={numberOf} /> },
    {
      key: 'customer',
      header: '客户',
      minListWidth: 760,
      render: ({ scope }) => {
        const account = numberOf(scope).customerAccountId;
        return account ? <span className="line-clamp-2 max-w-[14rem] break-words">{names.customer(account)}</span> : null;
      },
    },
    // 没采用的口径从来不会有数，不为它摆一列。
    ...(bases.has('CONFIRMED') || !bases.size ? [{ key: 'confirmed', header: '已确认毛利', right: true, render: (row: ParcelInHand) => <Margin row={row} basis="CONFIRMED" /> }] : []),
    ...(bases.has('ESTIMATED') || !bases.size ? [{ key: 'estimated', header: '预估毛利', right: true, minListWidth: 480, render: (row: ParcelInHand) => <Margin row={row} basis="ESTIMATED" /> }] : []),
    { key: 'standing', header: '走到哪了', minListWidth: 380, render: (row) => <Standing {...standingOf(row)} /> },
    { key: 'at', header: '几时算的', sortKey: 'at', minListWidth: 960, hideWhenDetailOpen: true, render: ({ recordedAt }) => <Moment at={recordedAt} /> },
    // 平时那张表大半没有要办的：不为它们空出一列。
    ...(task === 'fix' || page.rows.some((row) => fixOf(row))
      ? [
          {
            key: 'next',
            header: '怎么办',
            minListWidth: 560,
            render: (row: ParcelInHand) => {
              const fix = fixOf(row);
              return fix ? <Act label={fix.label} title={standingOf(row).note} run={go(fix.href)} /> : null;
            },
          },
        ]
      : []),
  ];
  const adopt = '还没有定按哪种口径算毛利';
  return (
    <Book
      {...table}
      page={page}
      hint={operatingHints.parcels}
      keyOf={({ scope }) => scope}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onPlace({ only: '', lack: '' })}
      narrowed={!unadopted && (!!only || !!lack)}
      queue={!!task || unadopted}
      noMatch={unadopted ? adopt : unfound(found, task ? '这一队里没有匹配的' : '没有匹配的货')}
      empty={
        unadopted
          ? { title: adopt, text: '按预估算、按已确认算，还是两种都要，定了系统才开始算。在「结算参数 › 经营核算」里登「经营口径」。', action: { label: '去登经营口径', onClick: go('#/settlement-parameters?tab=operating') } }
          : task
            ? { title: taskWords[task].none, text: '这一队都办完了。', action: { label: '看全部货', onClick: onAll } }
            : { title: '还没有算过毛利', text: '一件货有了客户费用或供应商成本，系统就开始算：收进来的减付出去的，算不出来的写明缺什么。' }
      }
      extra={
        unadopted ? null : (
          <>
            {!task && steps.length > 1 ? <Only label="走到哪了" all="哪一步都看" options={steps} value={only} onChange={(next) => onPlace({ only: next })} /> : null}
            {task !== 'loss' && (reasons.length > 1 || lack) ? <Only label="缺什么" all="缺什么都看" options={reasons} value={lack} onChange={(next) => onPlace({ lack: next })} /> : null}
          </>
        )
      }
      menuOf={(row) => {
        const fix = fixOf(row);
        return { ...goodsMenu(row.scope, numberOf), steps: fix ? [{ label: fix.label, run: go(fix.href) }] : [] };
      }}
    />
  );
}

// ── 成本分摊 ──

export function AllocationsTable(table: OperatingTableProps) {
  const { place, names, onAll } = table;
  const { task } = place;
  const [sort, setSort] = useTabViewState<WorkbenchSort>('operating.sort.allocations', { key: 'at', dir: -1 });
  const found = useFound(table);
  const { q, parcel } = searched(found);
  const filters = { ...(task === 'left' ? { left: ['true'] } : {}), ...(parcel.parcel ? { target: parcel.parcel } : {}) };
  const page = usePage(`allocations.${task || 'all'}`, { ...q, sort: `${direction(sort)}recordedAt`, filters }, loadAllocations, (body) => body.allocations, 'settlement');
  const columns: WorkbenchColumn<CostAllocationRecord>[] = [
    {
      key: 'source',
      header: '哪笔钱',
      render: (row) => {
        const place = placeOf(row);
        return <TwoLines first={<span className="text-idpxyz-textBright">{sourceName(row, names.who) || row.source}</span>} second={place ? `${place.lead} ${place.label}` : undefined} />;
      },
    },
    { key: 'side', header: '是哪种钱', minListWidth: 400, render: (row) => <span className="break-words">{sideText(row)}</span> },
    { key: 'amount', header: '一共多少', right: true, render: (row) => <Money>{formatMoney(row.sourceAmount, row.currency)}</Money> },
    { key: 'portions', header: '分给几件', right: true, minListWidth: 480, render: ({ portions }) => (portions.length ? <span className="whitespace-nowrap">{portions.length} 件</span> : <Quiet>一件都没分</Quiet>) },
    { key: 'left', header: '没分出去', right: true, minListWidth: 420, render: (row) => (hasLeft(row) ? <Money>{formatMoney(row.unallocatedAmount, row.currency)}</Money> : <Quiet>0</Quiet>) },
    { key: 'rule', header: '照哪条规则', minListWidth: 860, hideWhenDetailOpen: true, render: ({ rule }) => <span className="break-all font-mono text-idpxyz-breadcrumb">{rule}</span> },
    { key: 'at', header: '几时分的', sortKey: 'at', minListWidth: 760, hideWhenDetailOpen: true, render: ({ recordedAt }) => <Moment at={recordedAt} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={operatingHints.allocations}
      keyOf={({ allocation }) => allocation}
      columns={columns}
      sort={sort}
      onSort={setSort}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的分摊')}
      empty={
        task
          ? { title: taskWords[task].none, text: '每一笔都整笔分到货上了。', action: { label: '看全部分摊', onClick: onAll } }
          : { title: '还没有分摊过成本', text: '一车拉几票、一批报关几件，这样几件货一起的成本，和整票收的客户费用，系统照「结算参数 › 经营核算」里登的规则分到每一件。只影响每件货的毛利，不改该收谁、该付谁多少。牵涉几家客户的，每一家都看得到的人才看得见。' }
      }
      menuOf={(row) => ({ copies: [{ label: '分摊编号', value: row.allocation }, { label: '规则', value: row.rule }], steps: [] })}
    />
  );
}
