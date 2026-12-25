import type { ReactNode } from 'react';
import type { WorkbenchColumn, WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import type { CatalogueConditions } from '../catalogue-query';
import { bookOf, Only, tickColumn, Turning, type BookProps, type Ticks } from '../operations/book';
import { Moment, Quiet, Since, Standing, TwoLines, type NumberOf } from '../operations/node-ops-parts';
import { Goods } from '../operations/TransportTables';
import type { TransportNames } from '../operations/use-transport-names';
import { parcelNoOf } from '../shipment-request/ref-no';
import { useCustomerNames } from '../shipment-request/use-customer-names';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { exceptionTriageConditions, listExceptionCaseRecords, listExceptionTriageRecords, type ExceptionCaseRecord, type SignalEpisodeRecord } from '../visibility/case-api';
import { actOf, caseTurn, noticeTurn, signalTurn, type CaseAct, type May, type SignalAct } from './exception-acts';
import { caseName, caseNote, casePill, customersNamed, judgedStages, kindWord, noticeNote, noticePill, openPhases, openStages, reviewSteps, signalNote, signalPill, stageOptions, stepOptions, taskWords, urgentStage, type Who } from './exception-words';
import { exceptionsPage, type ExceptionTask } from './exceptions-address';

// 异常页的几张表：案件、信号、告诉客户。告诉客户与信号读的是同一本册，看的是另一面。点一行开右栏；队里勾几行可以一起办。

export interface ExceptionTableProps extends BookProps {
  names: TransportNames;
  who: Who;
  may: May;
  /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */
  round: number;
  /** 只看哪一种，空着是全看。 */
  only: string;
  onOnly: (only: string) => void;
  onAll: () => void;
}
const { usePage, Book } = bookOf({ page: exceptionsPage, prefix: 'exceptions', endpoint: 'GET /exception-case-records' });
export const exceptionHints = { cases: '搜案件号、运单号、包裹号、责任组…', signals: '搜运单号、包裹号…', notices: '搜运单号、包裹号、客户…' } as const;
const useFound = ({ search, round }: Pick<ExceptionTableProps, 'search' | 'round'>) => useParcelSearch(useSettledKeyword(search), round);
type Found = ReturnType<typeof useFound>;
const unfound = (found: Found, text: string) => (found.unread ? '运单号这次没有认成，刷新再搜' : text);
const searched = ({ term, parcels }: Found): { q: { q?: string }; parcel: Readonly<Record<string, readonly string[]>> } => ({ q: term ? { q: term } : {}, parcel: parcels?.length ? { parcel: parcels } : {} });
const goodsMenu = (parcel: string, numberOf: NumberOf) => {
  const { documentNumber, shipmentRequestId } = numberOf(parcel);
  return { shipment: shipmentRequestId, copies: [...(documentNumber ? [{ label: '运单号', value: documentNumber }] : []), { label: '包裹号', value: parcelNoOf(parcel) }] };
};

// ── 案件 ──

export function CasesTable({ task, only, onOnly, onAct, onAll, ticked, onTick, names, who, may, ...table }: ExceptionTableProps & Ticks<ExceptionCaseRecord> & { task: Extract<ExceptionTask, 'respond' | 'progress'> | ''; onAct: (act: CaseAct, record: ExceptionCaseRecord) => void }) {
  // 队里等得最久的在前；平时最近立的在前。
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`exceptions.sort.cases.${task || 'all'}`, { key: 'at', dir: task ? 1 : -1 });
  const found = useFound(table);
  const phases = task === 'respond' ? ['AWAITING_RESPONSE'] : task === 'progress' ? ['IN_PROGRESS'] : only === 'open' ? openPhases : only === 'closed' ? ['CLOSED'] : [];
  const { q, parcel } = searched(found);
  const conditions: CatalogueConditions = { ...q, sort: sort.dir === 1 ? 'establishedAt' : '-establishedAt', filters: { ...(phases.length ? { phase: phases } : {}), ...parcel } };
  const page = usePage(`cases.${task || 'all'}`, conditions, listExceptionCaseRecords, (body) => body.cases, 'visibility');
  const numberOf = useParcelNumbers(page.rows.map(({ rootParcel }) => rootParcel));
  const turnFor = (record: ExceptionCaseRecord) => caseTurn(record, may);
  const act = (record: ExceptionCaseRecord) => {
    const chosen = actOf(turnFor(record));
    return chosen ? onAct(chosen, record) : table.onPick(record.caseId);
  };
  const now = Date.now();
  const columns: WorkbenchColumn<ExceptionCaseRecord>[] = [
    ...(task ? [tickColumn<ExceptionCaseRecord>({ rows: page.rows, unit: '件', keyOf: (row) => row.caseId, able: (row) => !!actOf(turnFor(row)), ticked, onTick })] : []),
    { key: 'case', header: '案件', render: (row) => <TwoLines title={row.caseId} first={<span className="whitespace-nowrap font-mono text-idpxyz-textBright">{caseName(row)}</span>} second={row.signal ? kindWord(row.signal.kind) : undefined} /> },
    { key: 'goods', header: '哪件货', minListWidth: 560, render: (row) => <><Goods object={row.rootParcel} numberOf={numberOf} />{found.parcels && !found.parcels.includes(row.rootParcel) ? <Quiet>搜的那件也在这件案件上</Quiet> : null}</> },
    { key: 'standing', header: '走到哪了', render: (row) => <Standing pill={casePill(row)} note={caseNote(row, who)} /> },
    {
      key: 'notice',
      header: '告诉客户没有',
      minListWidth: 760,
      render: (row) => {
        const stage = urgentStage(row.notices);
        return stage ? <Standing pill={noticePill(stage)} /> : <Quiet>—</Quiet>;
      },
    },
    { key: 'team', header: '责任组', minListWidth: 900, hideWhenDetailOpen: true, render: (row) => <span className="line-clamp-2 max-w-[12rem] break-words">{row.responsibleTeam}</span> },
    { key: 'at', header: task ? '立了' : '几时立的', sortKey: 'at', width: task ? '104px' : undefined, minListWidth: 460, hideWhenDetailOpen: !task, render: (row) => (task ? <Since at={row.establishedAt} now={now} /> : <Moment at={row.establishedAt} />) },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => <Turning turn={turnFor(row)} run={() => act(row)} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={exceptionHints.cases}
      keyOf={(row) => row.caseId}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onOnly('')}
      narrowed={!task && !!only}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的案件')}
      empty={
        task
          ? { title: taskWords[task].none, text: '这一队都办完了。', action: { label: '看全部案件', onClick: onAll } }
          : { title: '还没有立过案', text: '要有人跟着办的异常会立成案件：规则定了自动立的系统自己立，其余在「要复核」里由人立。' }
      }
      extra={
        task ? null : (
          <Only
            label="只看哪一种"
            all="全部案件"
            options={[
              { value: 'open', label: '还没关的' },
              { value: 'closed', label: '关了的' },
            ]}
            value={only}
            onChange={onOnly}
          />
        )
      }
      menuOf={(row) => {
        const turn = turnFor(row);
        const { shipment, copies } = goodsMenu(row.rootParcel, numberOf);
        return { shipment, copies: [{ label: '案件号', value: caseName(row) }, ...copies], steps: turn && 'act' in turn ? [{ label: turn.label, run: () => act(row) }] : [] };
      }}
    />
  );
}

// ── 信号与告诉客户 ──

const loadSignals = (conditions: CatalogueConditions, after: string | null) => listExceptionTriageRecords(exceptionTriageConditions('signal-episode', conditions), after);
export function SignalsTable({ told, queue, only, onOnly, onAct, onAll, ticked, onTick, names, may, who: _who, extra, ...table }: ExceptionTableProps & Ticks<SignalEpisodeRecord> & { /** 看的是告诉客户那一面。 */ told: boolean; /** 只看等人的那几条。 */ queue: boolean; onAct: (act: SignalAct, signal: SignalEpisodeRecord) => void; extra?: ReactNode }) {
  const view = `${told ? 'notices' : 'signals'}.${queue ? 'queue' : 'all'}`;
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`exceptions.sort.${view}`, { key: 'at', dir: queue ? 1 : -1 });
  const found = useFound(table);
  const { q, parcel } = searched(found);
  const customers = customersNamed(told && !found.parcels ? found.term : '', useCustomerNames());
  const chosen: Record<string, readonly string[]> = told ? { notice: queue ? openStages : only ? [only] : judgedStages } : queue || only ? { step: queue ? reviewSteps : [only] } : {};
  const conditions: CatalogueConditions = { ...(customers.length ? {} : q), sort: sort.dir === 1 ? 'startedAt' : '-startedAt', filters: { ...chosen, ...parcel, ...(customers.length ? { customer: customers } : {}) } };
  const page = usePage(view, conditions, loadSignals, (body) => body.episodes, 'visibility');
  const numberOf = useParcelNumbers(page.rows.map((row) => row.parcel));
  const turnFor = (row: SignalEpisodeRecord) => (told ? noticeTurn(row, may) : signalTurn(row, may));
  const act = (row: SignalEpisodeRecord) => {
    const next = actOf(turnFor(row));
    return next ? onAct(next, row) : table.onPick(row.episodeId);
  };
  const now = Date.now();
  const columns: WorkbenchColumn<SignalEpisodeRecord>[] = [
    ...(queue ? [tickColumn<SignalEpisodeRecord>({ rows: page.rows, unit: '条', keyOf: (row) => row.episodeId, able: (row) => !!actOf(turnFor(row)), ticked, onTick })] : []),
    { key: 'goods', header: '哪件货', render: (row) => <Goods object={row.parcel} numberOf={numberOf} /> },
    { key: 'kind', header: '出了什么事', render: (row) => <TwoLines first={kindWord(row.kind)} second={row.hits > 1 ? `发生过 ${row.hits} 次` : undefined} /> },
    ...(told
      ? [
          { key: 'notice', header: '告诉到哪一步', render: (row: SignalEpisodeRecord) => <Standing pill={noticePill(row.notice?.stage)} note={noticeNote(row.notice, now)} /> },
          { key: 'customer', header: '客户', minListWidth: 620, render: (row: SignalEpisodeRecord) => (row.notice?.customer ? <span className="line-clamp-2 max-w-[14rem] break-words">{names.customer(row.notice.customer)}</span> : <Quiet>—</Quiet>) },
        ]
      : [
          { key: 'step', header: '归到哪了', render: (row: SignalEpisodeRecord) => <Standing pill={signalPill(row)} note={signalNote(row)} /> },
          { key: 'notice', header: '告诉客户没有', minListWidth: 760, render: (row: SignalEpisodeRecord) => (row.notice && row.notice.stage !== 'NOT_JUDGED' ? <Standing pill={noticePill(row.notice.stage)} /> : <Quiet>—</Quiet>) },
        ]),
    { key: 'at', header: !queue ? '几时发生的' : told ? '发生了' : '等了', sortKey: 'at', width: queue ? '104px' : undefined, minListWidth: 460, hideWhenDetailOpen: !queue, render: (row) => (queue ? <Since at={row.startedAt} now={now} /> : <Moment at={row.startedAt} />) },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => <Turning turn={turnFor(row)} run={() => act(row)} /> },
  ];
  const task = told ? taskWords.notify : taskWords.review;
  return (
    <Book
      {...table}
      page={page}
      hint={exceptionHints[told ? 'notices' : 'signals']}
      keyOf={(row) => row.episodeId}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onOnly('')}
      narrowed={!queue && !!only}
      queue={queue || told}
      noMatch={unfound(found, queue ? '这一队里没有匹配的' : told ? '没有匹配的' : '没有匹配的信号')}
      empty={
        queue
          ? { title: task.none, text: '这一队都办完了。', action: { label: told ? '看全部通知' : '看全部信号', onClick: onAll } }
          : told
            ? { title: '还没有看过要不要告诉客户的', text: '出了异常，照「对客显示与通知」里的规则看要不要告诉客户；看过的都列在这里。' }
            : { title: '还没有异常信号', text: '系统认出来的（改单对不上、放行没过）和人照原件登的（派送失败、海关扣货、客户投诉）都列在这里。' }
      }
      extra={
        <>
          {queue ? null : told ? <Only label="告诉到哪一步" all="哪一步都看" options={stageOptions} value={only} onChange={onOnly} /> : <Only label="归到哪了" all="全部信号" options={stepOptions} value={only} onChange={onOnly} />}
          {extra}
        </>
      }
      menuOf={(row) => {
        const turn = turnFor(row);
        const { shipment, copies } = goodsMenu(row.parcel, numberOf);
        return { shipment, copies: [...copies, { label: '信号编号', value: row.episodeId }], steps: turn && 'act' in turn ? [{ label: turn.label, run: () => act(row) }] : [] };
      }}
    />
  );
}
