import type { WorkbenchColumn, WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { CatalogueConditions } from '../catalogue-query';
import { actOf, type May, type Turn } from '../exceptions/exception-acts';
import { customersNamed } from '../exceptions/exception-words';
import { goodsMenu, searched, unfound, useFound } from '../exceptions/parts';
import { bookOf, Only, tickColumn, Turning, type BookProps, type Ticks } from '../operations/book';
import { Moment, Quiet, Since, Standing, TwoLines } from '../operations/node-ops-parts';
import { Goods } from '../operations/TransportTables';
import type { TransportNames } from '../operations/use-transport-names';
import { recoveryClosureDecision, recoveryHandlingDecision } from '../operator-grants';
import { listClaimCompensations, type CompensationDecisionRecord } from '../settlement/claim-compensation-api';
import { compensationMethodText, entryNote } from '../settlement/claim-compensation-words';
import { formatMoney } from '../settlement/money';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { claimsRecoveryConditions, listClaimsRecoveryRecords, type ClaimItemRecord, type RecoveryMatterRecord } from '../visibility/case-api';
import type { ClaimWords } from '../visibility/claim-handling';
import { claimTurn, compensationTurn, recoveryTurn, type ClaimAct, type RecoveryAct } from './claims-acts';
import { claimIdOf, claimsPage, showStages, stagesOfTask, type ClaimShow, type ClaimTask } from './claims-address';
import { claimName, claimNote, compensationNote, dueOf, paidText, recoveryNote, stageOptions, stagePill, taskWords } from './claims-words';

// 索赔与追偿页的三张表：客户向我方索的、核定给客户的、我方向别人追的。点一行开右栏；队里一样的几行勾上一起办。

export interface ClaimTableProps extends BookProps {
  names: TransportNames;
  words: ClaimWords;
  may: May;
  /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */
  round: number;
  task: ClaimTask | '';
  /** 只看哪一步；空着是都看。 */
  only: string;
  onOnly: (only: string) => void;
  /** 只看哪种索赔；空着是都看。 */
  kind: string;
  kinds: readonly { value: string; label: string }[];
  onKind: (kind: string) => void;
  onAll: () => void;
}
const { usePage, Book } = bookOf({ page: claimsPage, prefix: 'claims', endpoint: 'GET /claims-recovery-records' });
export const claimHints: Readonly<Record<ClaimShow, string>> = { claims: '搜索赔号、运单号、包裹号、客户…', compensations: '搜运单号、包裹号、客户、赔付编号…', recoveries: '搜对方、运单号、包裹号、索赔号、案件号…' };

const stagesIn = (show: ClaimShow, task: ClaimTask | '', only: string): readonly string[] => (only ? [only] : task ? stagesOfTask(task) : showStages[show]);
/** 看全部时不带这一维。 */
const stageFilter = (name: string, { show, task, only }: { show: ClaimShow; task: ClaimTask | ''; only: string }) => (task || only ? { [name]: stagesIn(show, task, only) } : {});
const sortParam = ({ key, dir }: WorkbenchSort, fields: Readonly<Record<string, string>>) => `${dir === 1 ? '' : '-'}${fields[key]}`;
const Narrow = ({ show, task, only, onOnly, kind, kinds, onKind }: Pick<ClaimTableProps, 'task' | 'only' | 'onOnly' | 'kind' | 'kinds' | 'onKind'> & { show: ClaimShow }) => {
  const stages = task ? stagesOfTask(task) : showStages[show];
  return (
    <>
      {stages.length > 1 ? <Only label="走到哪了" all={task ? '这一队都看' : '哪一步都看'} options={stageOptions(show, stages)} value={only} onChange={onOnly} /> : null}
      {show === 'compensations' ? null : <Only label={show === 'claims' ? '哪种索赔' : '哪种损失'} all={show === 'claims' ? '哪种索赔都看' : '哪种损失都看'} options={kinds} value={kind} onChange={onKind} />}
    </>
  );
};
const stepsOf = (turn: Turn<string>, run: () => void) => (turn && 'act' in turn ? [{ label: turn.label, run }] : []);
const Money = ({ children }: { children: string }) => <span className="whitespace-nowrap font-mono tabular-nums text-idpxyz-text">{children}</span>;
/** 索赔号短，一行放得下；还没有号的显登记标识，长的照折。 */
const ClaimNumber = ({ numbered, children }: { numbered: boolean; children: string }) => <span className={`font-mono text-idpxyz-textBright ${numbered ? 'whitespace-nowrap' : 'break-all'}`}>{children}</span>;
const Customer = ({ name }: { name: string }) => <span className="line-clamp-2 max-w-[14rem] break-words">{name}</span>;

// ── 客户索赔 ──

const loadClaimItems = (conditions: CatalogueConditions, after: string | null) => listClaimsRecoveryRecords(claimsRecoveryConditions('claim-item', conditions), after);
export function ClaimsTable({ onAct, ticked, onTick, ...table }: ClaimTableProps & Ticks<ClaimItemRecord> & { onAct: (act: ClaimAct, claim: ClaimItemRecord) => void }) {
  const { task, only, onOnly, kind, onKind, onAll, names, words, may } = table;
  // 队里提得最早的在前；平时最近提的在前。
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`claims.sort.claims.${task || 'all'}`, { key: 'at', dir: task ? 1 : -1 });
  const found = useFound(table);
  const { q, parcel } = searched(found);
  const customers = customersNamed(found.parcels ? '' : found.term, useCustomerNames());
  const filters = { ...stageFilter('stage', { ...table, show: 'claims' }), ...(kind ? { kind: [kind] } : {}), ...parcel, ...(customers.length ? { customer: customers } : {}) };
  const page = usePage(`claims.${task || 'all'}`, { ...(customers.length ? {} : q), sort: sortParam(sort, { at: 'submittedAt' }), filters }, loadClaimItems, (body) => body.items, 'visibility');
  const numberOf = useParcelNumbers(page.rows.map(({ target }) => target));
  const keyOf = ({ batch, itemId }: ClaimItemRecord) => claimIdOf(batch, itemId);
  const turnFor = (row: ClaimItemRecord) => claimTurn(row, may);
  const act = (row: ClaimItemRecord) => {
    const next = actOf(turnFor(row));
    return next ? onAct(next, row) : table.onPick(keyOf(row));
  };
  const now = Date.now();
  const columns: WorkbenchColumn<ClaimItemRecord>[] = [
    ...(task ? [tickColumn<ClaimItemRecord>({ rows: page.rows, unit: '项', keyOf, able: (row) => !!actOf(turnFor(row)), ticked, onTick })] : []),
    { key: 'claim', header: '索赔', render: (row) => <TwoLines first={<ClaimNumber numbered={!!row.documentNumber}>{claimName(row)}</ClaimNumber>} second={words.kind(row.kind)} /> },
    { key: 'goods', header: '哪件货', minListWidth: 560, render: (row) => <Goods object={row.target} numberOf={numberOf} /> },
    { key: 'customer', header: '客户', minListWidth: task ? 880 : 760, render: (row) => <Customer name={names.customer(row.customer)} /> },
    { key: 'stage', header: '走到哪了', render: (row) => <Standing pill={stagePill('claims', row.stage)} note={claimNote(row, now)} /> },
    { key: 'paid', header: '赔了多少', right: true, minListWidth: 1000, hideWhenDetailOpen: true, render: (row) => (paidText(row) ? <Money>{paidText(row)}</Money> : <Quiet>—</Quiet>) },
    { key: 'at', header: task ? '提了' : '几时提的', sortKey: 'at', width: task ? '104px' : undefined, minListWidth: task ? 460 : 900, hideWhenDetailOpen: !task, render: (row) => (task ? <Since at={row.submittedAt} now={now} /> : <Moment at={row.submittedAt} />) },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => <Turning turn={turnFor(row)} run={() => act(row)} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={claimHints.claims}
      keyOf={keyOf}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => (onOnly(''), onKind(''))}
      narrowed={!!only || !!kind}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的索赔')}
      empty={
        task
          ? { title: taskWords[task].none, text: '这一队都办完了。', action: { label: '看全部索赔', onClick: onAll } }
          : { title: '还没有索赔', text: '客户自己提交的，和照客户的邮件、来电登记的，都列在这里。' }
      }
      extra={<Narrow {...table} show="claims" />}
      menuOf={(row) => {
        const { shipment, copies } = goodsMenu(row.target, numberOf);
        return { shipment, copies: [{ label: '索赔号', value: claimName(row) }, ...copies], steps: stepsOf(turnFor(row), () => act(row)) };
      }}
    />
  );
}

// ── 赔付 ──

export function CompensationsTable({ onCollect, ...table }: ClaimTableProps & { /** 去收付款核销那一页办。 */ onCollect: (id: string) => void }) {
  const { task, only, onOnly, onAll, names, may } = table;
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`claims.sort.compensations.${task || 'all'}`, { key: 'at', dir: task ? 1 : -1 });
  const found = useFound(table);
  const { q, parcel } = searched(found);
  const customers = customersNamed(found.parcels ? '' : found.term, useCustomerNames());
  const filters = { ...stageFilter('progress', { ...table, show: 'compensations' }), ...parcel, ...(customers.length ? { customer: customers } : {}) };
  const page = usePage(`compensations.${task || 'all'}`, { ...(customers.length ? {} : q), sort: sortParam(sort, { at: 'decidedAt' }), filters }, listClaimCompensations, (body) => body.compensations, 'settlement');
  const numberOf = useParcelNumbers(page.rows.map((row) => row.parcel));
  const turnFor = (row: CompensationDecisionRecord) => compensationTurn(row, may);
  const act = (row: CompensationDecisionRecord) => (actOf(turnFor(row)) ? onCollect(row.compensation) : table.onPick(row.compensation));
  const now = Date.now();
  const columns: WorkbenchColumn<CompensationDecisionRecord>[] = [
    { key: 'claim', header: '索赔', render: (row) => <ClaimNumber numbered>{row.reference}</ClaimNumber> },
    { key: 'goods', header: '哪件货', minListWidth: 560, render: (row) => <Goods object={row.parcel} numberOf={numberOf} /> },
    { key: 'customer', header: '赔给谁', minListWidth: task ? 880 : 760, render: (row) => <Customer name={names.customer(row.customer)} /> },
    { key: 'amount', header: '赔多少', render: (row) => <TwoLines first={<Money>{row.totalMinor === '0' ? '不赔' : formatMoney(row.totalMinor, row.currency)}</Money>} second={entryNote(row) ?? (row.totalMinor === '0' ? undefined : compensationMethodText(row.method))} /> },
    { key: 'progress', header: '给到了没有', render: (row) => <Standing pill={stagePill('compensations', row.progress)} note={compensationNote(row)} /> },
    { key: 'at', header: task ? '等了' : '几时核定的', sortKey: 'at', width: task ? '104px' : undefined, minListWidth: task ? 460 : 980, hideWhenDetailOpen: !task, render: (row) => (task ? <Since at={row.decidedAt} now={now} /> : <Moment at={row.decidedAt} />) },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => <Turning turn={turnFor(row)} run={() => act(row)} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={claimHints.compensations}
      keyOf={(row) => row.compensation}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onOnly('')}
      narrowed={!!only}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的赔付')}
      empty={
        task
          ? { title: taskWords[task].none, text: '这一队都办完了。', action: { label: '看全部赔付', onClick: onAll } }
          : { title: '还没有核定过赔付', text: '责任认定了的索赔，在「客户索赔」里核定赔多少；核定过的都列在这里，看给到客户没有。' }
      }
      extra={<Narrow {...table} show="compensations" />}
      menuOf={(row) => {
        const { shipment, copies } = goodsMenu(row.parcel, numberOf);
        return { shipment, copies: [{ label: '索赔号', value: row.reference }, { label: '赔付编号', value: row.compensation }, ...copies], steps: stepsOf(turnFor(row), () => act(row)) };
      }}
    />
  );
}

// ── 追偿 ──

const loadRecoveryMatters = (conditions: CatalogueConditions, after: string | null) => listClaimsRecoveryRecords(claimsRecoveryConditions('recovery-matter', conditions), after);
export function RecoveriesTable({ onAct, ticked, onTick, ...table }: ClaimTableProps & Ticks<RecoveryMatterRecord> & { onAct: (act: RecoveryAct, row: RecoveryMatterRecord) => void }) {
  const { task, only, onOnly, kind, onKind, onAll, names, words, may } = table;
  // 要办的那一队，期限最近的在前；等收款的，等得最久的在前。
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`claims.sort.recoveries.${task || 'all'}`, task === 'recover' ? { key: 'due', dir: 1 } : { key: 'at', dir: task ? 1 : -1 });
  const found = useFound(table);
  const { q, parcel } = searched(found);
  const parties = customersNamed(found.parcels ? '' : found.term, names.parties);
  const filters = { ...stageFilter('stage', { ...table, show: 'recoveries' }), ...(kind ? { kind: [kind] } : {}), ...parcel, ...(parties.length ? { counterparty: parties } : {}) };
  const page = usePage(`recoveries.${task || 'all'}`, { ...(parties.length ? {} : q), sort: sortParam(sort, { at: task ? 'stageSince' : 'openedAt', due: 'dueAt' }), filters }, loadRecoveryMatters, (body) => body.matters, 'visibility');
  const numberOf = useParcelNumbers(page.rows.map((row) => row.parcel));
  const turnFor = (row: RecoveryMatterRecord) => recoveryTurn(row, may);
  const act = (row: RecoveryMatterRecord) => {
    const next = actOf(turnFor(row));
    return next ? onAct(next, row) : table.onPick(row.matterId);
  };
  const now = new Date();
  // 能一起办的只有提出和不追了：只会核定金额的人不用勾。
  const together = task === 'recover' && (may(recoveryHandlingDecision) || may(recoveryClosureDecision));
  const columns: WorkbenchColumn<RecoveryMatterRecord>[] = [
    ...(together ? [tickColumn<RecoveryMatterRecord>({ rows: page.rows, unit: '项', keyOf: (row) => row.matterId, able: (row) => !!actOf(turnFor(row)), ticked, onTick })] : []),
    { key: 'party', header: '向谁追', render: (row) => <TwoLines first={<span className="text-idpxyz-textBright">{names.parties.get(row.counterparty) ?? row.counterparty}</span>} second={words.kind(row.kind)} /> },
    { key: 'goods', header: '哪件货', minListWidth: 560, render: (row) => <Goods object={row.parcel} numberOf={numberOf} /> },
    { key: 'stage', header: '走到哪了', render: (row) => <Standing pill={stagePill('recoveries', row.stage)} note={recoveryNote(row)} /> },
    {
      key: 'due',
      header: '最晚',
      sortKey: 'due',
      minListWidth: 620,
      hideWhenDetailOpen: task !== 'recover',
      render: (row) => {
        const due = dueOf(row.nextDeadline, now);
        return due ? <Standing pill={due.pill} note={due.note} /> : <Quiet title="协议没写、也没登过期限，或者期限都赶上了">—</Quiet>;
      },
    },
    { key: 'amount', header: '应追偿', right: true, minListWidth: 1080, hideWhenDetailOpen: true, render: (row) => (row.amount ? <Money>{formatMoney(row.amount.totalMinor, row.amount.currency)}</Money> : <Quiet>没核定</Quiet>) },
    { key: 'at', header: task ? '等了' : '几时立的', sortKey: 'at', width: task ? '104px' : undefined, minListWidth: 960, hideWhenDetailOpen: true, render: (row) => (task ? <Since at={row.stageSince} now={now.getTime()} /> : <Moment at={row.openedAt} />) },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => <Turning turn={turnFor(row)} run={() => act(row)} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={claimHints.recoveries}
      keyOf={(row) => row.matterId}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => (onOnly(''), onKind(''))}
      narrowed={!!only || !!kind}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的追偿')}
      empty={
        task
          ? { title: taskWords[task].none, text: '这一队都办完了。', action: { label: '看全部追偿', onClick: onAll } }
          : { title: '还没有追偿', text: '包裹丢了、坏了、误了，责任在承运商或别人一方的，立一项向它追；系统会列出经手过它的各家、照协议最晚哪天要提。' }
      }
      extra={<Narrow {...table} show="recoveries" />}
      menuOf={(row) => {
        const { shipment, copies } = goodsMenu(row.parcel, numberOf);
        return { shipment, copies: [...copies, { label: '追偿编号', value: row.matterId }], steps: stepsOf(turnFor(row), () => act(row)) };
      }}
    />
  );
}
