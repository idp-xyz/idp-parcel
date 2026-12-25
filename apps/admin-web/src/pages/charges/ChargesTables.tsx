import type { WorkbenchColumn, WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { labelFor } from '../../vocabulary/status';
import type { CatalogueConditions } from '../catalogue-query';
import { actOf } from '../exceptions/exception-acts';
import { customersNamed } from '../exceptions/exception-words';
import { goodsMenu, searched, unfound, useFound } from '../exceptions/parts';
import { bookOf, Only, tickColumn, Turning, type BookProps, type Ticks } from '../operations/book';
import { Moment, Quiet, Since, Standing, TwoLines, type NumberOf } from '../operations/node-ops-parts';
import { Goods } from '../operations/TransportTables';
import type { TransportNames } from '../operations/use-transport-names';
import { listSettlementCharges, registryConditions, type CustomerChargeRecord, type SupplierExpectedCostRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { chargeTurn, type ChargeAct, type Hands } from './charges-acts';
import { chargesPage, progressOfTask, type ChargeShow, type ChargeTask } from './charges-address';
import { amountNote, costNote, costPill, originText, parcelsOf, partyOf, progressNote, progressOptions, progressPill, taskWords } from './charges-words';

// 客户费用页的两张表：向客户收的，和估着要付给供应商的。点一行开右栏；要人确认的几笔勾上一起办。

export interface ChargeTableProps extends BookProps {
  names: TransportNames;
  hands: Hands;
  /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */
  round: number;
  task: ChargeTask | '';
  /** 只看哪一步、哪几版；空着是默认的那些。 */
  only: string;
  onOnly: (only: string) => void;
  /** 只看哪个费用项目；空着是都看。 */
  feeItem: string;
  feeItems: readonly { value: string; label: string }[];
  onFeeItem: (feeItem: string) => void;
  onAll: () => void;
  /** 停着没算出来的那一句：册子空着时说清不是没有费用要收。 */
  stalled?: string;
}
const { usePage, Book } = bookOf({ page: chargesPage, prefix: 'charges', endpoint: 'GET /settlement-charges' });
export const chargeHints: Readonly<Record<ChargeShow, string>> = { charges: '搜运单号、包裹号、客户、费用编号…', costs: '搜运单号、包裹号、供应商、协议…' };

const direction = ({ dir }: WorkbenchSort) => (dir === 1 ? '' : '-');
const Money = ({ children }: { children: string }) => <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{children}</span>;
const Party = ({ name }: { name: string }) => <span className="line-clamp-2 max-w-[14rem] break-words">{name}</span>;
/** 一票几件一起收的，摆第一件、说一共几件；不按件收的说从哪算出来的。 */
const Lot = ({ parcels, numberOf, none }: { parcels: readonly string[]; numberOf: NumberOf; none: string }) =>
  parcels.length ? (
    <>
      <Goods object={parcels[0]} numberOf={numberOf} />
      {parcels.length > 1 ? <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{`一共 ${parcels.length} 件`}</span> : null}
    </>
  ) : (
    <Quiet>{none}</Quiet>
  );
const lotMenu = (parcels: readonly string[], numberOf: NumberOf) => (parcels.length ? goodsMenu(parcels[0], numberOf) : { shipment: undefined, copies: [] });
const FeeItems = ({ feeItem, feeItems, onFeeItem }: Pick<ChargeTableProps, 'feeItem' | 'feeItems' | 'onFeeItem'>) => (feeItems.length > 1 || feeItem ? <Only label="哪种费用" all="哪种费用都看" options={feeItems} value={feeItem} onChange={onFeeItem} /> : null);

// ── 客户费用 ──

const loadChargeRows = (conditions: CatalogueConditions, after: string | null) => listSettlementCharges(registryConditions('customer-charge', conditions), after);
export function ChargesTable({ onAct, ticked, onTick, ...table }: ChargeTableProps & Ticks<CustomerChargeRecord> & { onAct: (act: ChargeAct, charge: CustomerChargeRecord) => void }) {
  const { task, only, onOnly, feeItem, onFeeItem, onAll, names, hands, stalled } = table;
  // 队里算出来最久的在前；平时最近算出来的在前。
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`charges.sort.charges.${task || 'all'}`, { key: 'at', dir: task ? 1 : -1 });
  const found = useFound(table);
  const { q, parcel } = searched(found);
  const customers = customersNamed(found.parcels ? '' : found.term, names.parties);
  const progress = task ? progressOfTask[task] : only;
  const filters = { ...(progress ? { progress: [progress] } : {}), ...(feeItem ? { feeItem: [feeItem] } : {}), ...parcel, ...(customers.length ? { customer: customers } : {}) };
  const page = usePage(`charges.${task || 'all'}`, { ...(customers.length ? {} : q), sort: `${direction(sort)}formedAt`, filters }, loadChargeRows, (body) => body.charges, 'settlement');
  const numberOf = useParcelNumbers(page.rows.flatMap((row) => parcelsOf(row).slice(0, 1)));
  const turnFor = (row: CustomerChargeRecord) => chargeTurn(row, hands);
  const act = (row: CustomerChargeRecord) => {
    const next = actOf(turnFor(row));
    return next ? onAct(next, row) : table.onPick(row.charge);
  };
  const now = Date.now();
  const columns: WorkbenchColumn<CustomerChargeRecord>[] = [
    ...(task === 'confirm' ? [tickColumn<CustomerChargeRecord>({ rows: page.rows, unit: '笔', keyOf: (row) => row.charge, able: (row) => !!actOf(turnFor(row)), ticked, onTick })] : []),
    { key: 'goods', header: '哪件货', render: (row) => <Lot parcels={parcelsOf(row)} numberOf={numberOf} none={originText(row)} /> },
    {
      key: 'customer',
      header: '向谁收',
      minListWidth: 700,
      render: (row) => {
        const party = partyOf(row);
        return party ? <Party name={names.parties.get(party) ?? party} /> : <Quiet title="算出来的时候没有记下向谁收，要系统管理员从后台补登才确认得了">没有记下</Quiet>;
      },
    },
    { key: 'fee', header: '什么费用', minListWidth: 520, render: (row) => feeItemLabel(row.feeItem) },
    { key: 'amount', header: '收多少', right: true, render: (row) => <TwoLines first={<Money>{formatMoney(row.settlementAmount, row.settlementCurrency)}</Money>} second={amountNote(row) || undefined} /> },
    { key: 'progress', header: '走到哪了', minListWidth: 420, render: (row) => <Standing pill={progressPill(row)} note={progressNote(row)} /> },
    { key: 'at', header: task ? '算出来多久了' : '几时算的', sortKey: 'at', width: task ? '128px' : undefined, minListWidth: 900, hideWhenDetailOpen: true, render: (row) => (task ? <Since at={row.formedAt} now={now} /> : <Moment at={row.formedAt} />) },
    // 平时那张表大半没有要办的：不为它们空出一列。
    ...(task || page.rows.some((row) => turnFor(row)) ? [{ key: 'next', header: '怎么办', width: '116px', render: (row: CustomerChargeRecord) => <Turning turn={turnFor(row)} run={() => act(row)} /> }] : []),
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={chargeHints.charges}
      keyOf={(row) => row.charge}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => (onOnly(''), onFeeItem(''))}
      narrowed={!!only || !!feeItem}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的费用')}
      empty={
        task
          ? { title: taskWords[task].none, text: '这一队都办完了。', action: { label: '看全部费用', onClick: onAll } }
          : { title: '还没有客户费用', text: stalled ? `${stalled}去「结算参数 › 待处理」看停在哪一格。` : '货收进来以后，系统照价格表自动算出每一票该收多少，算出来的都列在这里。' }
      }
      extra={
        <>
          {task ? null : <Only label="走到哪了" all="哪一步都看" options={progressOptions} value={only} onChange={onOnly} />}
          <FeeItems {...table} />
        </>
      }
      menuOf={(row) => {
        const { shipment, copies } = lotMenu(parcelsOf(row), numberOf);
        const turn = turnFor(row);
        return { shipment, copies: [...copies, { label: '费用编号', value: row.charge }], steps: turn && 'act' in turn ? [{ label: turn.label, run: () => act(row) }] : [] };
      }}
    />
  );
}

// ── 预期成本 ──

const costOptions = [
  { value: 'old', label: '只看改掉的旧版' },
  { value: 'all', label: '新旧各版都看' },
];
const currentOf = (only: string): Readonly<Record<string, readonly string[]>> => (only === 'all' ? {} : { current: [only === 'old' ? 'false' : 'true'] });
const loadCostRows = (conditions: CatalogueConditions, after: string | null) => listSettlementCharges(registryConditions('supplier-expected-cost', conditions), after);
export function CostsTable(table: ChargeTableProps) {
  const { only, onOnly, feeItem, onFeeItem, names } = table;
  const [sort, setSort] = useTabViewState<WorkbenchSort>('charges.sort.costs', { key: 'at', dir: -1 });
  const found = useFound(table);
  const { q, parcel } = searched(found);
  const suppliers = customersNamed(found.parcels ? '' : found.term, names.parties);
  const filters = { ...currentOf(only), ...(feeItem ? { feeItem: [feeItem] } : {}), ...parcel, ...(suppliers.length ? { supplier: suppliers } : {}) };
  const page = usePage('costs', { ...(suppliers.length ? {} : q), sort: `${direction(sort)}recordedAt`, filters }, loadCostRows, (body) => body.costs, 'settlement');
  const numberOf = useParcelNumbers(page.rows.flatMap((row) => row.occurrenceMembers?.slice(0, 1) ?? []));
  const columns: WorkbenchColumn<SupplierExpectedCostRecord>[] = [
    { key: 'supplier', header: '付给谁', render: (row) => <TwoLines first={<span className="text-idpxyz-textBright">{row.supplier ? (names.parties.get(row.supplier) ?? row.supplier) : '没记是哪一家'}</span>} second={<span className="font-mono">{row.agreement}</span>} /> },
    { key: 'goods', header: '哪件货', minListWidth: 560, render: (row) => <Lot parcels={row.occurrenceMembers ?? []} numberOf={numberOf} none="没记是哪件" /> },
    { key: 'why', header: '为哪件事', minListWidth: 820, hideWhenDetailOpen: true, render: (row) => <TwoLines first={labelFor(row.occurrenceReason)} second={row.occurrenceReason === 'CUSTOMS_CLEARANCE' ? row.occurrenceScope : undefined} /> },
    { key: 'fee', header: '什么费用', minListWidth: 420, render: (row) => feeItemLabel(row.feeItem) },
    { key: 'amount', header: '估多少', right: true, render: (row) => <TwoLines first={<Money>{formatMoney(row.settlementAmount, row.settlementCurrency)}</Money>} second={row.originalCurrency === row.settlementCurrency ? undefined : `原币 ${formatMoney(row.originalAmount, row.originalCurrency)}`} /> },
    ...(only ? [{ key: 'version', header: '哪一版', minListWidth: 640, render: (row: SupplierExpectedCostRecord) => <Standing pill={costPill(row)} note={costNote(row)} /> }] : []),
    { key: 'at', header: '几时算的', sortKey: 'at', minListWidth: 960, hideWhenDetailOpen: true, render: (row) => <Moment at={row.recordedAt} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={chargeHints.costs}
      keyOf={(row) => row.version}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => (onOnly(''), onFeeItem(''))}
      narrowed={!!only || !!feeItem}
      // 只看作数的是这张表平时的看法，不算筛选。
      queue
      noMatch={unfound(found, '没有匹配的成本')}
      empty={{ title: '还没有预期成本', text: '货交给承运商、海关放行以后，系统照供应商协议估出要付多少。协议算不出来的，在「供应商账单与应付」里人工登。' }}
      extra={
        <>
          <Only label="哪一版" all="只看作数的" options={costOptions} value={only} onChange={onOnly} />
          <FeeItems {...table} />
        </>
      }
      menuOf={(row) => {
        const { shipment, copies } = lotMenu(row.occurrenceMembers ?? [], numberOf);
        return { shipment, copies: [...copies, { label: '协议编号', value: row.agreement }], steps: [] };
      }}
    />
  );
}
