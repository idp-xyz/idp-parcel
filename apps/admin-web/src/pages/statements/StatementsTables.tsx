import type { WorkbenchColumn, WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { CatalogueConditions } from '../catalogue-query';
import { actOf } from '../exceptions/exception-acts';
import { customersNamed } from '../exceptions/exception-words';
import { searched, unfound, useFound } from '../exceptions/parts';
import { bookOf, Only, Turning, type BookProps } from '../operations/book';
import { Moment, Since, Standing, TwoLines } from '../operations/node-ops-parts';
import type { TransportNames } from '../operations/use-transport-names';
import { listSettlementStatements, registryConditions, type CustomerStatementRecord, type UnbilledAccountRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { accountTurn, statementAlso, statementTurn, type AccountAct, type Hands, type StatementAct } from './statements-acts';
import { liveOnly, progressOfTask, statementsPage, type StatementShow, type StatementTask } from './statements-address';
import { amountNote, attributionText, autoCutText, extrasText, periodText, progressNote, progressOptions, progressPill, taskWords, unbilledTotal } from './statements-words';

// 对账单页的两张表：发给客户的单，和还有钱没出账的客户账户。点一行开右栏。

export interface StatementTableProps extends BookProps {
  names: TransportNames;
  hands: Hands;
  /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */
  round: number;
  task: StatementTask | '';
  /** 只看哪一步；空着是都看。 */
  only: string;
  onOnly: (only: string) => void;
  onAll: () => void;
}
const { usePage, Book } = bookOf({ page: statementsPage, prefix: 'statements', endpoint: 'GET /settlement-statements' });
export const statementHints: Readonly<Record<StatementShow, string>> = { statements: '搜单号、客户、运单号、争议号…', unbilled: '搜客户、客户账户…' };

const Money = ({ children }: { children: string }) => <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{children}</span>;
/** 一家公司可以有几个账户：名称下面写明是哪一个。 */
const Account = ({ name, account }: { name: string; account: string }) => <TwoLines first={<span className="line-clamp-2 max-w-[16rem] break-words text-idpxyz-textBright">{name}</span>} second={<span className="break-all font-mono">{account}</span>} />;
export const customerOf = ({ counterparty, account }: { counterparty?: string; account: string }, names: TransportNames): string => (counterparty ? (names.parties.get(counterparty) ?? counterparty) : account);

// ── 对账单 ──

const progressIn = (only: string): Readonly<Record<string, readonly string[]>> => (!only ? {} : only === liveOnly ? { voided: ['false'] } : { progress: [only] });
const loadStatementRows = (conditions: CatalogueConditions, after: string | null) => listSettlementStatements(registryConditions('customer-statement', conditions), after);
export function StatementsTable({ onAct, ...table }: StatementTableProps & { onAct: (act: StatementAct, statement: CustomerStatementRecord) => void }) {
  const { task, only, onOnly, onAll, names, hands } = table;
  // 队里发出去最久的在前；平时最近出的在前。
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`statements.sort.${task || 'all'}`, { key: 'at', dir: task ? 1 : -1 });
  const found = useFound(table);
  const { q, parcel } = searched(found);
  const customers = customersNamed(found.parcels ? '' : found.term, names.parties);
  const filters = { ...(task ? { progress: [progressOfTask[task]] } : progressIn(only)), ...parcel, ...(customers.length ? { customer: customers } : {}) };
  const page = usePage(task || 'all', { ...(customers.length ? {} : q), sort: `${sort.dir === 1 ? '' : '-'}publishedAt`, filters }, loadStatementRows, (body) => body.statements, 'settlement');
  const turnFor = (row: CustomerStatementRecord) => statementTurn(row, hands.may);
  const act = (row: CustomerStatementRecord) => {
    const next = actOf(turnFor(row));
    return next ? onAct(next, row) : table.onPick(row.statementNumber);
  };
  const now = Date.now();
  const columns: WorkbenchColumn<CustomerStatementRecord>[] = [
    { key: 'number', header: '对账单', render: (row) => <TwoLines first={<span className="whitespace-nowrap font-mono text-idpxyz-textBright">{row.statementNumber}</span>} second={periodText(row.period)} /> },
    { key: 'customer', header: '客户', minListWidth: 560, render: (row) => <Account name={customerOf(row, names)} account={row.account} /> },
    { key: 'amount', header: '一共多少', right: true, render: (row) => <TwoLines first={<Money>{formatMoney(row.totalAmount, row.currency)}</Money>} second={amountNote(row) || undefined} /> },
    { key: 'progress', header: '走到哪了', minListWidth: 420, render: (row) => <Standing pill={progressPill(row)} note={progressNote(row)} /> },
    { key: 'at', header: task ? '发出多久了' : '几时出的', sortKey: 'at', width: task ? '128px' : undefined, minListWidth: 820, hideWhenDetailOpen: true, render: (row) => (task ? <Since at={row.publishedAt} now={now} /> : <Moment at={row.publishedAt} />) },
    // 平时那张表里结清了的占多数：没有要办的就不空出一列。
    ...(task || page.rows.some((row) => turnFor(row)) ? [{ key: 'next', header: '怎么办', width: '116px', render: (row: CustomerStatementRecord) => <Turning turn={turnFor(row)} run={() => act(row)} /> }] : []),
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={statementHints.statements}
      keyOf={(row) => row.statementNumber}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onOnly('')}
      narrowed={!!only}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的对账单')}
      empty={
        task
          ? { title: taskWords[task].none, text: '这一队都办完了。', action: { label: '看全部对账单', onClick: onAll } }
          : { title: '还没有对账单', text: '费用确认以后，登过对账周期的账户到点自己出单；没登的、急着要的，在「待出账」里出。' }
      }
      extra={task ? null : <Only label="走到哪了" all="哪一步都看" options={progressOptions} value={only} onChange={onOnly} />}
      menuOf={(row) => {
        const turn = turnFor(row);
        const main = actOf(turn);
        return {
          copies: [
            { label: '对账单号', value: row.statementNumber },
            { label: '客户账户', value: row.account },
          ],
          steps: [...(turn && 'act' in turn ? [turn] : []), ...statementAlso(row, hands.may, main)].map(({ act: each, label }) => ({ label, run: () => onAct(each, row) })),
        };
      }}
    />
  );
}

// ── 待出账 ──

const loadAccountRows = (conditions: CatalogueConditions, after: string | null) => listSettlementStatements(registryConditions('unbilled-account', conditions), after);
export function UnbilledTable({ onAct, ...table }: StatementTableProps & { onAct: (act: AccountAct, account: UnbilledAccountRecord) => void }) {
  const { names, hands, search } = table;
  const term = useSettledKeyword(search);
  const customers = customersNamed(term, names.parties);
  const page = usePage('unbilled', { ...(customers.length || !term ? {} : { q: term }), filters: customers.length ? { customer: customers } : {} }, loadAccountRows, (body) => body.accounts, 'settlement');
  const turnFor = (row: UnbilledAccountRecord) => accountTurn(row, hands);
  const act = (row: UnbilledAccountRecord) => {
    const next = actOf(turnFor(row));
    return next ? onAct(next, row) : table.onPick(row.account);
  };
  const now = Date.now();
  const columns: WorkbenchColumn<UnbilledAccountRecord>[] = [
    { key: 'customer', header: '客户', render: (row) => <Account name={customerOf(row, names)} account={row.account} /> },
    { key: 'charges', header: '没出账的费用', minListWidth: 620, render: (row) => (row.chargeCount ? <TwoLines first={`${row.chargeCount} 笔 ${formatMoney(row.chargeAmount, row.currency)}`} second={attributionText(row) || undefined} /> : '') },
    { key: 'extras', header: '另外要带的', minListWidth: 860, hideWhenDetailOpen: true, render: (row) => extrasText(row) },
    { key: 'total', header: '合计', right: true, render: (row) => <Money>{formatMoney(unbilledTotal(row).toString(), row.currency)}</Money> },
    {
      key: 'next-cut',
      header: '下一张几时出',
      minListWidth: 460,
      render: (row) => {
        const { first, second, late } = autoCutText(row, now);
        return <TwoLines first={first ? late ? <span className="text-[color:var(--ds-status-warning-fg)]">{first}</span> : first : row.nextCutAt ? <Moment at={row.nextCutAt} /> : ''} second={second || undefined} />;
      },
    },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => <Turning turn={turnFor(row)} run={() => act(row)} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={statementHints.unbilled}
      keyOf={(row) => row.account}
      columns={columns}
      noMatch="没有匹配的客户账户"
      empty={{ title: '没有等着出账的钱', text: '确认了的费用、登了的调整、定了记进对账单的赔付，还没上单的都按客户账户列在这里。' }}
      menuOf={(row) => {
        const turn = turnFor(row);
        return { copies: [{ label: '客户账户', value: row.account }], steps: turn && 'act' in turn ? [{ label: turn.label, run: () => act(row) }] : [] };
      }}
    />
  );
}
