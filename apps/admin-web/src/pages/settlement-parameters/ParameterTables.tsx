import { useEffect, type ReactNode } from 'react';
import type { WorkbenchColumn } from '../../templates';
import type { ApiResult } from '../catalogue-api';
import { bookOf, tickColumn, type BookProps, type Ticks } from '../operations/book';
import { Act, Quiet, Since, TwoLines } from '../operations/node-ops-parts';
import { usePaged } from '../operations/use-paged';
import { feeItemLabel } from '../settlement/fee-item-names';
import { formatMoney } from '../settlement/money';
import { clockText } from './settlement-parameters-draft';
import { parametersPage } from './settlement-parameters-address';
import { basesText, customerGapWords, customsStall, cycleText, momentsText, seriesText, stallCause, supplierGapWords, type Bases, type CompanyRow, type Conversions, type CustomerRow, type Stall, type SupplierRow } from './settlement-parameters-words';

// 结算参数的四张表：客户、供应商、全公司，和停着的计费。点一行开右栏；客户与停着的能勾几行一起办。

const { Book } = bookOf({ page: parametersPage, prefix: 'settlement-parameters', endpoint: 'GET /settlement-parameters' });
export const hints = {
  customers: '搜客户、账户、公司主体、币种…',
  suppliers: '搜供应商、应付账户、公司主体、审核人…',
  company: '搜要定的事、费用项目、供应商…',
  stalls: '搜运单号、供应商、运输段、停因…',
} as const;

/** 编号换成人认得的写法。 */
export interface Names {
  party: (id: string) => string;
  entity: (id: string) => string;
  auditor: (id: string | undefined) => string;
  /** 停着的是哪件货；一票货没有运单号时写编号。 */
  parcel: (id: string) => string;
}
/** 四张表共有的几样。`answer` 是要对着看的几本册都有了答复以后，结算参数那一册的答复。 */
export type TableProps<Row> = BookProps & {
  rows: readonly Row[];
  names: Names;
  answer: ApiResult<unknown> | null;
  retry: () => void;
  /** 只看着等人的那一队，而且这张表上本来就有行。 */
  queued: boolean;
  /** 队里一个都没有时，靠它判的那一册其实没读到。 */
  unsure?: string;
  extra?: ReactNode;
  onAll: () => void;
  /** 只能看的人没有。 */
  onFix?: (row: Row) => void;
};
function useRows<Row>(rows: readonly Row[], keyOf: (row: Row) => string, { search, picked }: Pick<BookProps, 'search' | 'picked'>, look: string) {
  const paged = usePaged(rows, 100, `${search}/${look}`);
  // 点名打开的那一个不在眼前这一页的，翻过去。
  const at = rows.findIndex((row) => keyOf(row) === picked);
  useEffect(() => {
    if (at >= 0) paged.showRow(at);
  }, [picked, at >= 0]);
  return paged;
}
const Lacks = ({ children }: { children: ReactNode }) => <span className="text-idpxyz-danger">{children}</span>;
const Code = ({ children }: { children: ReactNode }) => <span className="font-mono">{children}</span>;
const noneLeft = (unsure: string | undefined, title: string, text: string) => (unsure ? { title: unsure, text: '读到了才知道还缺什么。' } : { title, text });

// ── 客户 ──

export function CustomersTable({ rows, names, answer, retry, queued, unsure, unsettled, extra, onAll, onFix, ticks, ...table }: TableProps<CustomerRow> & { ticks?: Ticks<CustomerRow>; /** 在用、却没有结算政策管着的合同有几份。 */ unsettled: number }) {
  const paged = useRows(rows, ({ key }) => key, table, String(queued));
  const cell = (row: CustomerRow, gap: 'moment' | 'cutoff' | 'cycle' | 'estimate', text: string | undefined) => (text !== undefined ? text : row.gaps.includes(gap) && row.account ? <Lacks>没定</Lacks> : <Quiet>没定</Quiet>);
  const columns: WorkbenchColumn<CustomerRow>[] = [
    ...(ticks ? [tickColumn<CustomerRow>({ ...ticks, rows: paged.rows, keyOf: ({ key }) => key, able: ({ account }) => !!account, unit: '户' })] : []),
    { key: 'customer', header: '客户', render: ({ customer, account }) => <TwoLines first={<span className="text-idpxyz-textBright">{names.party(customer)}</span>} second={account ? <Code>{account}</Code> : <Lacks>还没开户</Lacks>} /> },
    { key: 'entity', header: '本公司', minListWidth: 820, render: ({ entity }) => names.entity(entity) },
    { key: 'currency', header: '币种', minListWidth: 420, render: ({ currency }) => <Code>{currency}</Code> },
    { key: 'moment', header: '几时计费', minListWidth: 560, render: (row) => (row.free && !momentsText(row, 'short') ? <Quiet title="合同写明不向客户收销售价">不用定</Quiet> : row.whole && row.gaps.includes('moment') ? <TwoLines first={momentsText(row, 'short')} second={<Lacks>逐件的没定</Lacks>} /> : cell(row, 'moment', momentsText(row, 'short') || undefined)) },
    {
      key: 'statement',
      header: '对账单',
      minListWidth: 700,
      render: (row) => <TwoLines first={cell(row, 'cycle', row.cycle && cycleText(row.cycle))} second={row.cutoff ? `每天 ${clockText(row.cutoff.minute)} 截单` : row.gaps.includes('cutoff') && row.account ? <Lacks>没定几点截单</Lacks> : '没定几点截单'} />,
    },
    { key: 'estimate', header: '下单前估价', minListWidth: 940, render: (row) => (row.estimate ? '估' : row.gaps.includes('estimate') ? cell(row, 'estimate', undefined) : <Quiet title={row.unsure ? '合同没有读到，说不准要不要估' : row.controlled ? undefined : '合同不要求接单前冻结或占用额度'}>{row.unsure ? '没定' : '不用估'}</Quiet>) },
    ...(rows.some(({ gaps, idle }) => gaps.length || idle)
      ? [
          {
            key: 'next',
            header: '怎么办',
            minListWidth: 480,
            render: (row: CustomerRow) => (row.gaps.length ? onFix ? <Act label={!row.account ? '开户' : row.gaps.every((gap) => gap === 'reweigh') ? '定调不调' : '去定'} title={row.gaps.map((gap) => customerGapWords[gap].short).join('、')} run={() => onFix(row)} /> : <Quiet>等人定</Quiet> : row.idle ? <Quiet title="没有在用的合同照它结">合同不在用</Quiet> : null),
          },
        ]
      : []),
  ];
  return (
    <Book
      {...table}
      page={{ name: 'customers', conditions: {}, answer, retry, rows: paged.rows, pagination: paged.pagination }}
      hint={hints.customers}
      keyOf={({ key }) => key}
      columns={columns}
      queue
      extra={extra}
      noMatch={queued ? '这一队里没有匹配的' : '没有匹配的客户'}
      empty={queued ? { ...noneLeft(unsure, unsettled ? '开了户的都定齐了' : '客户都定齐了', unsettled ? `还有 ${unsettled} 份在用的合同没有结算政策，要先定怎么结，才列到这里等着开户。` : '在用合同的客户都开了户，几时计费、几点截单、多久出一张账单都定了。'), action: { label: '看全部客户', onClick: onAll } } : { title: unsure ?? '还没有要结算的客户', text: unsure ? '读到了才知道哪几家还没开户。' : '客户的合同和结算政策发布以后，会列在这里等着开户。' }}
      menuOf={({ account, customer }) => ({ copies: [...(account ? [{ label: '账户编号', value: account }] : []), { label: '客户编号', value: customer }], steps: [] })}
    />
  );
}

// ── 供应商 ──

export function SuppliersTable({ rows, names, answer, retry, queued, unsure, extra, onAll, onFix, ...table }: TableProps<SupplierRow>) {
  const paged = useRows(rows, ({ key }) => key, table, String(queued));
  const columns: WorkbenchColumn<SupplierRow>[] = [
    { key: 'supplier', header: '供应商', render: ({ supplier }) => <TwoLines first={<span className="text-idpxyz-textBright">{names.party(supplier)}</span>} second={<Code>{supplier}</Code>} /> },
    { key: 'entity', header: '本公司', minListWidth: 640, render: ({ entity }) => names.entity(entity) },
    { key: 'payable', header: '应付账户', minListWidth: 420, render: ({ payables, gaps }) => (payables.length ? <TwoLines first={payables.map(({ currency }) => currency).join('、')} second={<Code>{payables.map(({ account }) => account).join('、')}</Code>} /> : gaps.includes('payable') ? <Lacks>没开</Lacks> : <Quiet>没开</Quiet>) },
    { key: 'auditor', header: '谁审账单', minListWidth: 560, render: ({ auditor, auditorVoid, gaps }) => (auditorVoid ? <TwoLines first={names.auditor(auditor)} second={<Lacks>不是操作者，审不了</Lacks>} /> : auditor ? names.auditor(auditor) : gaps.includes('auditor') ? <Lacks>没定</Lacks> : <Quiet>没定</Quiet>) },
    {
      key: 'ceiling',
      header: '多少以上要升级',
      minListWidth: 780,
      render: ({ ceilings, open, gaps, approver }) => {
        const set = [...ceilings].map(([currency, minor]) => formatMoney(minor, currency)).join('、');
        const left = gaps.includes('ceiling') ? <Lacks>{open.length && ceilings.size ? `${open.join('、')} 没定` : '没定'}</Lacks> : null;
        const next = approver ? `${names.auditor(approver)}再批` : <Quiet title="超过的那几行谁都通过不了">没定谁再批</Quiet>;
        return set ? <TwoLines first={set} second={left ?? next} /> : (left ?? <Quiet>没定</Quiet>);
      },
    },
    ...(rows.some(({ gaps, idle }) => gaps.length || idle)
      ? [{ key: 'next', header: '怎么办', minListWidth: 480, render: (row: SupplierRow) => (row.gaps.length ? onFix ? <Act label="去定" title={row.gaps.map((gap) => supplierGapWords[gap].short).join('、')} run={() => onFix(row)} /> : <Quiet>等人定</Quiet> : row.idle ? <Quiet title="没有在用的协议">协议不在用</Quiet> : null) }]
      : []),
  ];
  return (
    <Book
      {...table}
      page={{ name: 'suppliers', conditions: {}, answer, retry, rows: paged.rows, pagination: paged.pagination }}
      hint={hints.suppliers}
      keyOf={({ key }) => key}
      columns={columns}
      queue
      extra={extra}
      noMatch={queued ? '这一队里没有匹配的' : '没有匹配的供应商'}
      empty={queued ? { ...noneLeft(unsure, '供应商都定齐了', '在用协议的供应商都开了应付账户，谁审账单、多少钱以上要升级都定了。'), action: { label: '看全部供应商', onClick: onAll } } : { title: unsure ?? '还没有要结算的供应商', text: unsure ? '读到了才知道有哪几家。' : '供应商协议发布以后，会列在这里等着开应付账户。' }}
      menuOf={({ supplier, payables }) => ({ copies: [{ label: '供应商编号', value: supplier }, ...payables.map(({ currency, account }) => ({ label: `${currency} 应付账户`, value: account }))], steps: [] })}
    />
  );
}

// ── 全公司 ──

/** 一样现在怎么定的。 */
export function companyText(row: CompanyRow, bases: Bases | undefined, conversions: Conversions): string {
  if (row.kind === 'trigger') return row.feeItem ? feeItemLabel(row.feeItem) : '';
  if (row.kind === 'basis') return bases ? basesText(bases) : '';
  if (row.kind === 'conversion') return seriesText(conversions);
  return row.state === 'set' ? '放行了' : '';
}
export function CompanyTable({ rows, names, answer, retry, queued, unsure, extra, onAll, onFix, bases, conversions, ...table }: TableProps<CompanyRow> & { bases: Bases | undefined; conversions: Conversions }) {
  const paged = useRows(rows, ({ key }) => key, table, String(queued));
  const spare: Partial<Record<CompanyRow['kind'], string>> = { trigger: '现在没有协议按这种情形收费', conversion: '结算账户上只用着一种币' };
  const columns: WorkbenchColumn<CompanyRow>[] = [
    { key: 'title', header: '要定的事', render: ({ title, why, kind }) => (kind === 'trigger' ? <span className="text-idpxyz-textBright" title={why}>{title}</span> : <TwoLines first={<span className="text-idpxyz-textBright">{title}</span>} second={<span className="whitespace-normal">{why}</span>} />) },
    {
      key: 'now',
      header: '现在',
      minListWidth: 380,
      render: (row) => {
        const text = companyText(row, bases, conversions);
        if (text) return text;
        return row.state === 'missing' ? <span className="whitespace-nowrap"><Lacks>{row.kind === 'confirm' || row.kind === 'cut' ? '没放行' : '没定'}</Lacks></span> : row.state === 'unknown' ? <Quiet title="供应商协议没有读到">没定，不知道用不用得到</Quiet> : <span className="whitespace-nowrap"><Quiet title={spare[row.kind]}>不用定</Quiet></span>;
      },
    },
    { key: 'used', header: '用在哪几家', minListWidth: 760, render: ({ suppliers }) => (suppliers.length ? <span className="line-clamp-2" title={suppliers.map(names.party).join('、')}>{suppliers.map(names.party).join('、')}</span> : null) },
    ...(rows.some(({ state }) => state === 'missing') ? [{ key: 'next', header: '怎么办', minListWidth: 480, render: (row: CompanyRow) => (row.state !== 'missing' ? null : onFix ? <Act label={row.kind === 'confirm' || row.kind === 'cut' ? '放行' : '去定'} title={row.why} run={() => onFix(row)} /> : <Quiet>等人定</Quiet>) }] : []),
  ];
  return (
    <Book
      {...table}
      page={{ name: 'company', conditions: {}, answer, retry, rows: paged.rows, pagination: paged.pagination }}
      hint={hints.company}
      keyOf={({ key }) => key}
      columns={columns}
      queue
      extra={extra}
      noMatch={queued ? '这一队里没有匹配的' : '没有匹配的'}
      empty={{ ...noneLeft(unsure, '全公司的都定齐了', '费用确认、截单出账都放行了，成本记哪项、毛利怎么算都定了。'), action: { label: '看全部', onClick: onAll } }}
      menuOf={({ title }) => ({ copies: [{ label: '名称', value: title }], steps: [] })}
    />
  );
}

// ── 停着的计费 ──

/** 停着的是什么：客户费用写运单号，供应商成本写哪家的哪一段、哪几件。 */
export function stallTitle(stall: Stall, names: Names): string {
  if (!stall.buy) return names.parcel(stall.subject);
  const goods = stall.parcel ? names.parcel(stall.parcel) + (stall.parcels > 1 ? ` 等 ${stall.parcels} 件` : '') : '';
  return goods || (stall.scope ? stall.scope : stall.subject);
}
export const stallSide = (stall: Stall, names: Names): string => (stall.buy ? `${customsStall(stall) ? '报关费' : '供应商成本'}${stall.supplier ? ` · ${names.party(stall.supplier)}` : ''}` : '客户费用');

export function StallsTable({ rows, names, answer, retry, extra, onAll, onFix, ticks, narrowed, onClear, now, fixLabel, ...table }: TableProps<Stall> & { ticks?: Ticks<Stall>; narrowed: boolean; onClear: () => void; now: number; /** 接下来那一步叫什么；没有可点的是空的。 */ fixLabel: (row: Stall) => string }) {
  const { queued: _queued, unsure: _unsure, ...book } = table;
  const paged = useRows(rows, ({ key }) => key, table, String(narrowed));
  const columns: WorkbenchColumn<Stall>[] = [
    ...(ticks ? [tickColumn<Stall>({ ...ticks, rows: paged.rows, keyOf: ({ key }) => key, able: () => true, unit: '笔' })] : []),
    { key: 'goods', header: '哪件货', render: (row) => <TwoLines first={<span className="text-idpxyz-textBright">{stallTitle(row, names)}</span>} second={stallSide(row, names)} /> },
    { key: 'cause', header: '缺什么', minListWidth: 380, render: ({ cause }) => <span title={stallCause(cause).text}>{stallCause(cause).short}</span> },
    { key: 'since', header: '停了多久', minListWidth: 620, render: ({ stoppedAt }) => <Since at={stoppedAt} now={now} /> },
    ...(onFix ? [{ key: 'next', header: '怎么办', minListWidth: 480, render: (row: Stall) => (fixLabel(row) ? <Act label={fixLabel(row)} title={stallCause(row.cause).text} run={() => onFix(row)} /> : null) }] : []),
  ];
  return (
    <Book
      {...book}
      page={{ name: 'stalls', conditions: {}, answer, retry, rows: paged.rows, pagination: paged.pagination }}
      hint={hints.stalls}
      keyOf={({ key }) => key}
      columns={columns}
      queue
      extra={extra}
      narrowed={narrowed}
      onClear={onClear}
      noMatch="停着的里面没有匹配的"
      empty={{ title: '没有停着的计费', text: '客户费用和供应商成本都算得出来。缺了什么算不下去的，会列在这里。', action: { label: '看客户的结算参数', onClick: onAll } }}
      menuOf={({ subject, parcel, buy }) => ({ copies: [...(parcel ? [{ label: '包裹编号', value: parcel }] : []), ...(buy ? [{ label: '这一笔成本的编号', value: subject }] : [])], steps: [] })}
    />
  );
}
