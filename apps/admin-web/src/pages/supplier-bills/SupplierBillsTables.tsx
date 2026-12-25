import type { ReactNode } from 'react';
import type { WorkbenchColumn, WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { CatalogueConditions } from '../catalogue-query';
import { actOf } from '../exceptions/exception-acts';
import { customersNamed } from '../exceptions/exception-words';
import { goodsMenu, searched, unfound, useFound } from '../exceptions/parts';
import { bookOf, Only, Turning, type BookProps } from '../operations/book';
import { Moment, Quiet, Since, Standing, TwoLines, type NumberOf } from '../operations/node-ops-parts';
import { GoodsName } from '../operations/SegmentSheet';
import type { TransportNames } from '../operations/use-transport-names';
import { listAuditedPayables, listSettlementCharges, listSettlementStatements, registryConditions, type AuditedPayableRecord, type SupplierBillReceptionRecord, type SupplierCostRecord, type UnbilledSupplierRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { billNumberOf } from '../settlement/supplier-bills';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { billAlso, billTurn, manualAlso, payableTurn, waitingTurn, type BillAct, type Hands, type ManualAct, type PayableAct, type WaitingAct } from './supplier-bills-acts';
import { billKey, mineOnly, hasMine, progressOfTask, supplierBillsPage, waitingKey, type BillShow, type BillTask } from './supplier-bills-address';
import { costNote, costPill, costReason, manualOptions, matchNote, payableName, payableNote, payableOptions, payablePill, progressNote, progressOptions, progressPill, taskWords, versionNote, waitingNote } from './supplier-bills-words';

// 供应商账单与应付页的四张表：收到的账单、审过该付的、还在等账单的供应商、人工登记的成本。点一行开右栏。

export interface BillTableProps extends BookProps {
  names: TransportNames;
  hands: Hands;
  /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */
  round: number;
  task: BillTask | '';
  /** 只看哪一步；空着是都看。 */
  only: string;
  onOnly: (only: string) => void;
  onAll: () => void;
}
const { usePage, Book } = bookOf({ page: supplierBillsPage, prefix: 'supplier-bills', endpoint: 'GET /settlement-statements' });
export const billHints: Readonly<Record<BillShow, string>> = { bills: '搜账单号、供应商、运单号…', payables: '搜应付单号、供应商、账单号…', waiting: '搜供应商…', manual: '搜供应商、运单号、报关批次、单据…' };

const Money = ({ children }: { children: string }) => <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{children}</span>;
const Mono = ({ children }: { children: ReactNode }) => <span className="break-all font-mono text-idpxyz-textBright">{children}</span>;
const Company = ({ children }: { children: string }) => <span className="line-clamp-2 max-w-[16rem] break-words text-idpxyz-textBright">{children}</span>;
export const supplierName = (supplier: string | undefined, names: TransportNames): string => (supplier ? (names.parties.get(supplier) ?? supplier) : '');
export const billName = (row: Pick<SupplierBillReceptionRecord, 'claim' | 'supplier' | 'supplierBillNumber'>): string => billNumberOf(row) ?? row.claim;
/** 照名称认到的几家供应商，和照号认到的几件货；认到供应商的不再拿名称去搜别的格。 */
function useSearched({ search, round, names }: Pick<BillTableProps, 'search' | 'round' | 'names'>, dimension: 'supplier' | 'suppliers') {
  const found = useFound({ search, round });
  const { q, parcel } = searched(found);
  const suppliers = customersNamed(found.parcels ? '' : found.term, names.parties);
  return { found, q: suppliers.length ? {} : q, filters: { ...parcel, ...(suppliers.length ? { [dimension]: suppliers } : {}) } as Readonly<Record<string, readonly string[]>> };
}

// ── 账单 ──

const loadBillRows = (conditions: CatalogueConditions, after: string | null) => listSettlementStatements(registryConditions('supplier-bill-reception', conditions), after);
export function BillsTable({ onAct, ...table }: BillTableProps & { onAct: (act: BillAct, bill: SupplierBillReceptionRecord) => void }) {
  const { task, only, onOnly, onAll, names, hands } = table;
  const queued = task && task !== 'unpaid' ? task : '';
  // 队里收到最久的在前；平时最近收到的在前。
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`supplier-bills.sort.${queued || 'all'}`, { key: 'at', dir: queued ? 1 : -1 });
  const { found, q, filters } = useSearched(table, 'suppliers');
  const mine = queued && only === mineOnly;
  // 只看该自己审的，要先认出登录的是谁；没认出来就照看全部的说，不拿一个空名字去筛。
  const step = queued ? { progress: [progressOfTask[queued]], ...(mine && hands.me ? { auditor: [hands.me] } : {}) } : only ? { progress: [only] } : {};
  const page = usePage(queued || 'all', { ...q, sort: `${sort.dir === 1 ? '' : '-'}receivedAt`, filters: { ...step, ...filters } }, loadBillRows, (body) => body.receptions, 'settlement');
  const turnFor = (row: SupplierBillReceptionRecord) => billTurn(row, hands);
  const act = (row: SupplierBillReceptionRecord) => {
    const next = actOf(turnFor(row));
    return next ? onAct(next, row) : table.onPick(billKey(row));
  };
  const now = Date.now();
  const columns: WorkbenchColumn<SupplierBillReceptionRecord>[] = [
    { key: 'number', header: '账单', render: (row) => <TwoLines first={<Mono>{billName(row)}</Mono>} second={[`账期 ${row.period}`, versionNote(row)].filter(Boolean).join('，')} /> },
    { key: 'supplier', header: '供应商', minListWidth: 560, render: (row) => <Company>{supplierName(row.supplier, names)}</Company> },
    { key: 'amount', header: '账单金额', right: true, render: (row) => <TwoLines first={<Money>{formatMoney(row.totalClaimedAmount, row.currency)}</Money>} second={matchNote(row)} /> },
    { key: 'progress', header: '走到哪了', minListWidth: 420, render: (row) => <Standing pill={progressPill(row)} note={progressNote(row)} /> },
    { key: 'at', header: queued ? '收到多久了' : '几时收到的', sortKey: 'at', width: queued ? '128px' : undefined, minListWidth: 820, hideWhenDetailOpen: true, render: (row) => (queued ? <Since at={row.receivedAt} now={now} /> : <Moment at={row.receivedAt} />) },
    // 平时那张表里审完了的占多数：没有要办的就不空出一列。
    ...(queued || page.rows.some((row) => turnFor(row)) ? [{ key: 'next', header: '怎么办', width: '116px', render: (row: SupplierBillReceptionRecord) => <Turning turn={turnFor(row)} run={() => act(row)} /> }] : []),
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={billHints.bills}
      keyOf={billKey}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onOnly('')}
      narrowed={!!only}
      queue={!!queued}
      noMatch={unfound(found, queued ? (mine ? '这一队里没有登记给你审的' : '这一队里没有匹配的') : '没有匹配的账单')}
      empty={
        queued
          ? { title: taskWords[queued].none, text: '这一队都办完了。', action: { label: '看全部账单', onClick: onAll } }
          : { title: '还没有供应商账单', text: '收到供应商的账单以后点「登记账单」，对着我们算好的成本逐行核；核过、审过的形成应付。' }
      }
      extra={queued ? hasMine(queued) && hands.me ? <Only label="谁来审" all="谁审的都看" options={[{ value: mineOnly, label: '只看我审的' }]} value={only} onChange={onOnly} /> : null : <Only label="走到哪了" all="哪一步都看" options={progressOptions} value={only} onChange={onOnly} />}
      menuOf={(row) => {
        const turn = turnFor(row);
        return {
          copies: [{ label: '账单号', value: billName(row) }],
          steps: [...(turn && 'act' in turn ? [turn] : []), ...billAlso(row, hands, actOf(turn))].map(({ act: each, label }) => ({ label, run: () => onAct(each, row) })),
        };
      }}
    />
  );
}

// ── 应付 ──

export const Lot = ({ parcels, numberOf, none }: { parcels: readonly string[]; numberOf: NumberOf; none: string }) =>
  parcels.length ? (
    <>
      <GoodsName object={parcels[0]} numberOf={numberOf} />
      {parcels.length > 1 ? <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{`一共 ${parcels.length} 件`}</span> : null}
    </>
  ) : (
    <Quiet>{none}</Quiet>
  );
const lotMenu = (parcels: readonly string[], numberOf: NumberOf) => (parcels.length ? goodsMenu(parcels[0], numberOf) : { shipment: undefined, copies: [] });

const loadPayableRows = (conditions: CatalogueConditions, after: string | null) => listAuditedPayables(conditions, after);
export function PayablesTable({ onAct, ...table }: BillTableProps & { onAct: (act: PayableAct, payable: AuditedPayableRecord) => void }) {
  const { task, only, onOnly, onAll, names, hands } = table;
  const queued = task === 'unpaid';
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`supplier-bills.sort.${queued ? 'unpaid' : 'payables'}`, { key: 'at', dir: queued ? 1 : -1 });
  const { found, q, filters } = useSearched(table, 'suppliers');
  const settled: Readonly<Record<string, readonly string[]>> = queued || only === 'open' ? { settled: ['false'] } : only === 'settled' ? { settled: ['true'] } : {};
  const page = usePage(queued ? 'unpaid' : 'payables', { ...q, sort: `${sort.dir === 1 ? '' : '-'}auditedAt`, filters: { ...settled, ...filters } }, loadPayableRows, (body) => body.payables, 'settlement');
  const numberOf = useParcelNumbers(page.rows.flatMap(({ parcels = [] }) => parcels.slice(0, 1)));
  const turnFor = (row: AuditedPayableRecord) => payableTurn(row, hands);
  const now = Date.now();
  const columns: WorkbenchColumn<AuditedPayableRecord>[] = [
    { key: 'number', header: '应付单', render: (row) => <TwoLines first={<Mono>{payableName(row)}</Mono>} second={`账单 ${row.supplierBillNumber ?? row.claim}`} /> },
    { key: 'supplier', header: '供应商', minListWidth: 560, render: (row) => <Company>{supplierName(row.supplier, names)}</Company> },
    { key: 'what', header: '付的是什么', minListWidth: 700, render: (row) => <TwoLines first={row.feeItem ? feeItemLabel(row.feeItem) : ''} second={<Lot parcels={row.parcels ?? []} numberOf={numberOf} none="不分到货上" />} /> },
    { key: 'amount', header: '该付多少', right: true, render: (row) => <Money>{formatMoney(row.amount, row.currency)}</Money> },
    { key: 'progress', header: '付了没有', minListWidth: 420, render: (row) => <Standing pill={payablePill(row)} note={payableNote(row)} /> },
    { key: 'at', header: queued ? '审过多久了' : '几时审的', sortKey: 'at', width: queued ? '128px' : undefined, minListWidth: 860, hideWhenDetailOpen: true, render: (row) => (queued ? <Since at={row.auditedAt} now={now} /> : <Moment at={row.auditedAt} />) },
    ...(queued || page.rows.some((row) => turnFor(row)) ? [{ key: 'next', header: '怎么办', width: '116px', render: (row: AuditedPayableRecord) => <Turning turn={turnFor(row)} run={() => onAct('collect', row)} /> }] : []),
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={billHints.payables}
      keyOf={(row) => row.payable}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onOnly('')}
      narrowed={!!only}
      queue={queued}
      noMatch={unfound(found, queued ? '这一队里没有匹配的' : '没有匹配的应付')}
      empty={queued ? { title: taskWords.unpaid.none, text: '审过该付的都付清了。', action: { label: '看全部应付', onClick: onAll } } : { title: '还没有应付', text: '供应商账单审过以后，通过的每一笔在这里列成应付。' }}
      extra={queued ? null : <Only label="付清了没有" all="付没付清都看" options={payableOptions} value={only} onChange={onOnly} />}
      menuOf={(row) => {
        const { shipment, copies } = lotMenu(row.parcels ?? [], numberOf);
        const turn = turnFor(row);
        return { shipment, copies: [{ label: '应付单号', value: payableName(row) }, { label: '账单号', value: row.supplierBillNumber ?? row.claim }, ...copies], steps: turn && 'act' in turn ? [{ label: turn.label, run: () => onAct('collect', row) }] : [] };
      }}
    />
  );
}

// ── 等账单 ──

const loadWaitingRows = (conditions: CatalogueConditions, after: string | null) => listSettlementCharges(registryConditions('unbilled-supplier', conditions), after);
export function WaitingTable({ onAct, extra, ...table }: BillTableProps & { extra: ReactNode; onAct: (act: WaitingAct, row: UnbilledSupplierRecord) => void }) {
  const { names, hands, search } = table;
  const term = useSettledKeyword(search);
  const suppliers = customersNamed(term, names.parties);
  const [sort, setSort] = useTabViewState<WorkbenchSort>('supplier-bills.sort.waiting', { key: 'at', dir: 1 });
  const page = usePage('waiting', { ...(suppliers.length || !term ? {} : { q: term }), sort: `${sort.dir === 1 ? '' : '-'}earliestAt`, filters: suppliers.length ? { supplier: suppliers } : {} }, loadWaitingRows, (body) => body.suppliers, 'settlement');
  const turn = waitingTurn(hands);
  const now = Date.now();
  const columns: WorkbenchColumn<UnbilledSupplierRecord>[] = [
    { key: 'supplier', header: '供应商', render: (row) => <Company>{supplierName(row.supplier, names)}</Company> },
    { key: 'costs', header: '等账单的成本', render: (row) => <TwoLines first={`${row.costCount} 笔`} second={waitingNote(row) || undefined} /> },
    { key: 'amount', header: '按我们算的', right: true, render: (row) => <Money>{formatMoney(row.costAmount, row.currency)}</Money> },
    { key: 'at', header: '最早的一笔', sortKey: 'at', width: '128px', minListWidth: 520, render: (row) => <Since at={row.earliestAt} now={now} /> },
    { key: 'latest', header: '最近的一笔', minListWidth: 760, hideWhenDetailOpen: true, render: (row) => <Moment at={row.latestAt} /> },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => <Turning turn={turn} run={() => onAct('enter', row)} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={billHints.waiting}
      keyOf={waitingKey}
      columns={columns}
      sort={sort}
      onSort={setSort}
      extra={extra}
      noMatch="没有匹配的供应商"
      empty={{ title: '没有等账单的成本', text: '货走到该付钱的那一步，系统照协议算出要付给供应商多少；还没上账单的都按供应商列在这里。' }}
      menuOf={(row) => ({ copies: [{ label: '供应商名称', value: supplierName(row.supplier, names) }], steps: turn && 'act' in turn ? [{ label: turn.label, run: () => onAct('enter', row) }] : [] })}
    />
  );
}

// ── 人工登记的成本 ──

const loadManualRows = ({ filters, ...conditions }: CatalogueConditions, after: string | null) => listSettlementCharges(registryConditions('supplier-cost', { ...conditions, filters: { ...filters, manual: ['true'] } }), after);
export function ManualTable({ onAct, ...table }: BillTableProps & { onAct: (act: ManualAct, cost: SupplierCostRecord) => void }) {
  const { only, onOnly, names, hands } = table;
  const [sort, setSort] = useTabViewState<WorkbenchSort>('supplier-bills.sort.manual', { key: 'at', dir: -1 });
  const { found, q, filters } = useSearched(table, 'supplier');
  const page = usePage('manual', { ...q, sort: `${sort.dir === 1 ? '' : '-'}recordedAt`, filters: { ...(only ? { progress: [only] } : {}), ...filters } }, loadManualRows, (body) => body.costs, 'settlement');
  const numberOf = useParcelNumbers(page.rows.flatMap(({ parcels }) => parcels.slice(0, 1)));
  const columns: WorkbenchColumn<SupplierCostRecord>[] = [
    { key: 'what', header: '什么钱', render: (row) => <TwoLines first={<span className="text-idpxyz-textBright">{feeItemLabel(row.feeItem)}</span>} second={costReason(row)} /> },
    { key: 'supplier', header: '供应商', minListWidth: 560, render: (row) => <Company>{supplierName(row.supplier, names)}</Company> },
    {
      key: 'where',
      header: '算在哪里',
      minListWidth: 700,
      render: (row) => (row.declaration ? <TwoLines first={<Mono>{row.declaration}</Mono>} second={`报关批次，${row.parcels.length} 件`} /> : <Lot parcels={row.parcels} numberOf={numberOf} none="不分到货上" />),
    },
    { key: 'amount', header: '多少钱', right: true, render: (row) => <Money>{formatMoney(row.amount, row.currency)}</Money> },
    { key: 'progress', header: '走到哪了', minListWidth: 420, render: (row) => <Standing pill={costPill(row)} note={costNote(row)} /> },
    { key: 'at', header: '几时登的', sortKey: 'at', minListWidth: 860, hideWhenDetailOpen: true, render: (row) => <Moment at={row.recordedAt} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={billHints.manual}
      keyOf={(row) => row.version}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onOnly('')}
      narrowed={!!only}
      noMatch={unfound(found, '没有匹配的成本')}
      empty={{ title: '没有人工登记的成本', text: '仓租、查验、代办、承运商事后加的钱，系统照协议算不出来、又真要付的，在这里登一笔，收到账单时对得上。' }}
      extra={<Only label="走到哪了" all="哪一步都看" options={manualOptions} value={only} onChange={onOnly} />}
      menuOf={(row) => {
        const { shipment, copies } = lotMenu(row.parcels, numberOf);
        return { shipment, copies: [...(row.original ? [{ label: '单据号', value: row.original }] : []), ...copies], steps: manualAlso(row, hands).map(({ act, label }) => ({ label, run: () => onAct(act, row) })) };
      }}
    />
  );
}
