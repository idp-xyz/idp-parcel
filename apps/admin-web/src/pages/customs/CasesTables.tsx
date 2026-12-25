import type { ReactNode } from 'react';
import type { WorkbenchColumn, WorkbenchSort } from '../../templates';
import { useTabViewState } from '../../templates/workspace-view-state';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import type { CatalogueConditions } from '../catalogue-query';
import { bookOf, Only, type BookProps } from '../operations/book';
import { Act, Moment, Quiet, Since, Standing, TwoLines, type NumberOf } from '../operations/node-ops-parts';
import { Goods } from '../operations/TransportTables';
import type { TransportNames } from '../operations/use-transport-names';
import { countryLabel } from '../refdata-names';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Numbered } from '../shipment-request/ShipmentTables';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { useSettledKeyword } from '../use-catalogue-cursor';
import {
  listAdmissionJudgements,
  listCredentials,
  listCustomsCases,
  listExternalManifestReferences,
  listExternalResults,
  listUnadmittedObjects,
  type AdmissionJudgementBody,
  type CaseStep,
  type CredentialRecord,
  type CustomsCaseBody,
  type ExternalManifestReferenceBody,
  type ExternalResultBody,
  type PendingCaseParcelsResponseBody,
} from './api';
import { actOf, turnOf, type CaseAct, type Turn } from './case-acts';
import { pendingWatch, type Pending } from './case-establish';
import { caseNumberOf, nextDeclaration, type PreparedOf } from './case-plan';
import { answerPill, caseNote, credentialPill, layerOptions, resultTitle, sourceText, standingOptions, standingPill, stepPills, stuckOn, taskSteps, taskWords } from './case-words';
import { casesPage, type CaseTask } from './cases-address';
import { waybillOf } from './duty-book';
import { usePrepared } from './use-case-books';

// 清关单页的几张表：待建单、清关单、海关回执、放行检查、舱单、监管凭证。点一行开右栏；等人的几队里勾几行可以一起办。

export interface CasesTableProps extends BookProps {
  names: TransportNames;
  /** 按过几次刷新：运单号没认成的，刷新时再认一次。 */
  round: number;
}
interface Kinds {
  kind: string;
  onKind: (kind: string) => void;
  side: string;
  onSide: (side: string) => void;
}
/** 勾着的几行；换到别的队就清掉。 */
export interface Ticks<Row> {
  ticked: ReadonlyMap<string, Row>;
  onTick: (rows: readonly (readonly [string, Row])[], on: boolean) => void;
}
const { usePage, Book } = bookOf({ page: casesPage, prefix: 'cases', endpoint: 'GET /customs-case-records' });
export const casesHints = {
  cases: '搜清关单号、运单号、包裹号…',
  receipts: '搜批次号、受理号、回执原文…',
  checks: '搜运单号、包裹号…',
  manifests: '搜舱单号、承运商…',
  credentials: '搜凭证号、签发机构、持有人…',
} as const;
const useFound = ({ search, round }: Pick<CasesTableProps, 'search' | 'round'>) => useParcelSearch(useSettledKeyword(search), round);
const unfound = (found: ReturnType<typeof useFound>, text: string) => (found.unread ? '运单号这次没有认成，刷新再搜' : text);
const sideOptions = [
  { value: 'EXPORT', label: '出口' },
  { value: 'IMPORT', label: '进口' },
];
const sideWord = (direction: string) => labelFor(direction);

/** 勾选的一列。没有能办的那几行不给勾。 */
function tickColumn<Row>({ rows, keyOf, able, ticked, onTick }: Ticks<Row> & { rows: readonly Row[]; keyOf: (row: Row) => string; able: (row: Row) => boolean }): WorkbenchColumn<Row> {
  const open = rows.filter(able);
  const all = open.length > 0 && open.every((row) => ticked.has(keyOf(row)));
  return {
    key: 'tick',
    width: '40px',
    header: open.length ? <input type="checkbox" aria-label={all ? '这一页全不勾' : '这一页全勾上'} title={all ? '这一页全不勾' : '这一页全勾上'} checked={all} onChange={() => onTick(open.map((row) => [keyOf(row), row] as const), !all)} onClick={(event) => event.stopPropagation()} /> : '',
    render: (row) =>
      able(row) ? (
        <span className="flex" onClick={(event) => event.stopPropagation()}>
          <input type="checkbox" aria-label="勾上，几张一起办" checked={ticked.has(keyOf(row))} onChange={(event) => onTick([[keyOf(row), row]], event.target.checked)} />
        </span>
      ) : null,
  };
}

// ── 待建单 ──

const pendingName = ({ documentNumber, parcels }: Pick<Pending, 'documentNumber' | 'parcels'>) => documentNumber || parcelNoOf(parcels[0]);
export function PendingTable({ answer, retry, rows: all, search, names, mayEstablish, onEstablish, onAll, ended, extra, ticked, onTick, round, ...table }: CasesTableProps & Ticks<Pending> & { answer: ApiResult<PendingCaseParcelsResponseBody> | null; retry: () => void; rows: readonly Pending[]; mayEstablish: boolean; onEstablish: (row: Pending) => void; onAll: () => void; /** 看的是已经走完、一直没建过单的那几票。 */ ended: boolean; extra: ReactNode }) {
  const found = useFound({ search, round });
  const typed = search.trim().toLowerCase();
  const rows = all.filter((row) => !typed || (found.parcels ?? []).some((parcel) => row.parcels.includes(parcel)) || [row.documentNumber, names.customer(row.customer), ...row.parcels.map(parcelNoOf)].some((text) => text.toLowerCase().includes(typed)));
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const now = Date.now();
  const columns: WorkbenchColumn<Pending>[] = [
    ...(mayEstablish ? [tickColumn<Pending>({ rows, keyOf: (row) => row.key, able: () => true, ticked, onTick })] : []),
    { key: 'goods', header: '哪一票', render: (row) => <Numbered first={pendingName(row)} title={row.shipmentRequest} second={`${row.parcels.length} 件 · ${names.customer(row.customer)}`} /> },
    { key: 'side', header: '哪边报', render: (row) => <TwoLines first={`${sideWord(row.direction)} · ${countryLabel(row.country)}`} second={row.candidates.length === 1 ? `${row.candidates[0].jurisdiction} ${row.candidates[0].procedure}` : `有 ${row.candidates.length} 种报法`} /> },
    { key: 'watch', header: ended ? '怎么走完的' : '建之前', minListWidth: 760, render: (row) => (row.ended ? <TwoLines first={labelFor(row.ended.outcome)} second={row.ended.at ? <Moment at={row.ended.at} /> : undefined} /> : <span className="line-clamp-2 max-w-[20rem] break-words">{pendingWatch(row, countryLabel).join('；') || <Quiet>没有要留意的</Quiet>}</span>) },
    { key: 'since', header: ended ? '几时受理' : '等了', width: ended ? undefined : '104px', minListWidth: 560, render: (row) => (ended ? <Moment at={row.submittedAt} /> : <Since at={row.submittedAt} now={now} />) },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => (mayEstablish ? <Act label="建单" title="照这一票带好的建，建之前可以改" run={() => onEstablish(row)} /> : <Quiet title="要由有「立清关单」授予的同事建">等立清关单</Quiet>) },
  ];
  const none = body?.requiredRules === 0;
  return (
    <Book
      {...table}
      search={search}
      page={{ name: 'establish', conditions: {}, answer, retry, rows }}
      hint={casesHints.cases}
      keyOf={(row) => row.key}
      columns={columns}
      narrowed={!!typed}
      queue
      noMatch={unfound(found, '这一队里没有匹配的')}
      empty={
        none
          ? { title: '还没定哪些货要立清关单', text: '「清关设置」里没有一种报法要立清关单，所以这里不列运单。跨境运单要清关的，先去那里定。', action: { label: '看全部清关单', onClick: onAll } }
          : ended
            ? { title: '没有走完了还没建过单的', text: '走完的跨境运单，要立清关单的都立过。' }
            : { title: taskWords.establish.none, text: body?.olderUnscanned ? '只查了最近受理的一批，那一批都建好了；更早受理的没有再查，还没建的点「建清关单」照运单号建。' : '要立清关单的跨境运单都建好了。', action: { label: '看全部清关单', onClick: onAll } }
      }
      extra={
        <>
          {extra}
          {body?.truncated && rows.length ? <span className="type-caption text-idpxyz-breadcrumb">{body.olderUnscanned ? '只查了最近受理的一批，更早的没列' : '没列全，建掉前面的后面的才会出来'}</span> : null}
        </>
      }
      menuOf={(row) => ({ shipment: row.shipmentRequest, copies: row.documentNumber ? [{ label: '运单号', value: row.documentNumber }] : [], steps: mayEstablish ? [{ label: '建单', run: () => onEstablish(row) }] : [] })}
    />
  );
}

// ── 清关单 ──

export const caseGoods = (record: Pick<CustomsCaseBody, 'parcels' | 'obligation'>, numberOf: NumberOf): string => [waybillOf(record) || numberOf(record.parcels[0]?.parcel ?? '').documentNumber || parcelNoOf(record.parcels[0]?.parcel ?? ''), record.parcels.length > 1 ? `${record.parcels.length} 件` : ''].filter(Boolean).join(' · ');
export const caseShipment = (record: Pick<CustomsCaseBody, 'parcels'>, numberOf: NumberOf): string | undefined => {
  const [first, ...rest] = [...new Set(record.parcels.map(({ parcel }) => numberOf(parcel).shipmentRequestId))];
  return rest.length ? undefined : first;
};
const openSteps: readonly CaseStep[] = ['REVIEW', 'DECLARE', 'LODGE', 'AWAIT_RECEIPT', 'CLOSE'];
const stepFilter = (task: CaseTask | '', kind: string): readonly string[] => {
  const step = task ? taskSteps[task] : undefined;
  return step ? [step] : kind === 'open' ? openSteps : kind === 'closed' ? ['CLOSED'] : [];
};
export const Turning = ({ turn, run }: { turn: Turn; run: () => void }) => (!turn ? null : 'waits' in turn ? <Quiet title={turn.title}>{turn.waits}</Quiet> : <Act label={turn.label} title={turn.title} run={run} />);
export function CasesTable({ task, kind, onKind, side, onSide, may, onAct, onAll, ticked, onTick, extra, names, ...table }: CasesTableProps & Kinds & Ticks<CustomsCaseBody> & { task: CaseTask | ''; may: (decision: string) => boolean; onAct: (act: CaseAct, record: CustomsCaseBody) => void; onAll: () => void; extra: ReactNode }) {
  // 队里等得最久的在前；平时最近有动静的在前。
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`cases.sort.cases.${task || 'all'}`, { key: 'at', dir: task ? 1 : -1 });
  const found = useFound(table);
  const steps = stepFilter(task, kind);
  const conditions: CatalogueConditions = {
    ...(found.term ? { q: found.term } : {}),
    sort: sort.dir === 1 ? 'lastMovedAt' : '-lastMovedAt',
    filters: { ...(steps.length ? { nextStep: steps } : {}), ...(side ? { direction: [side] } : {}), ...(found.parcels?.length ? { parcel: found.parcels } : {}) },
  };
  const page = usePage(`cases.${task || 'all'}`, conditions, listCustomsCases, (body) => body.cases, 'customs');
  const numberOf = useParcelNumbers(page.rows.flatMap(({ parcels }) => (parcels[0] ? [parcels[0].parcel] : [])));
  const prepared = usePrepared(page.rows.filter(({ nextStep }) => nextStep === 'DECLARE'));
  const preparedFor = (record: CustomsCaseBody) => (record.nextStep === 'DECLARE' && prepared.of ? nextDeclaration(record, prepared.of) : null);
  const turnFor = (record: CustomsCaseBody) => turnOf(record, may, preparedFor(record));
  const act = (record: CustomsCaseBody) => {
    const chosen = actOf(turnFor(record));
    return chosen ? onAct(chosen, record) : table.onPick(record.case);
  };
  const now = Date.now();
  const columns: WorkbenchColumn<CustomsCaseBody>[] = [
    ...(task && task !== 'review' ? [tickColumn<CustomsCaseBody>({ rows: page.rows, keyOf: (row) => row.case, able: (row) => !!actOf(turnFor(row)), ticked, onTick })] : []),
    { key: 'case', header: '清关单', render: (row) => <Numbered first={caseNumberOf(row)} title={row.obligation} second={caseGoods(row, numberOf)} /> },
    { key: 'side', header: '哪边报', minListWidth: 560, render: (row) => <TwoLines first={`${sideWord(row.direction)} · ${row.jurisdiction}`} second={row.procedure} /> },
    { key: 'step', header: '走到哪了', render: (row) => <Standing pill={stepPills[row.nextStep]} note={caseNote(row, preparedFor(row))} /> },
    { key: 'customer', header: '客户', minListWidth: 900, hideWhenDetailOpen: true, render: (row) => <span className="line-clamp-2 max-w-[14rem] break-words">{[...new Set(row.parcels.map(({ customer }) => names.customer(customer)))].join('、')}</span> },
    { key: 'at', header: task ? '等了' : '最近动静', sortKey: 'at', width: task ? '104px' : undefined, minListWidth: 460, render: (row) => (task ? <Since at={row.lastMovedAt} now={now} /> : <Moment at={row.lastMovedAt} />) },
    { key: 'next', header: '怎么办', width: '116px', render: (row) => <Turning turn={turnFor(row)} run={() => act(row)} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={casesHints.cases}
      keyOf={(row) => row.case}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => (onKind(''), onSide(''))}
      narrowed={!!side || !!kind}
      queue={!!task}
      noMatch={unfound(found, task ? '这一队里没有匹配的' : '没有匹配的清关单')}
      empty={task ? { title: taskWords[task].none, text: '这一队都办完了。', action: { label: '看全部清关单', onClick: onAll } } : { title: '还没有清关单', text: '跨境运单受理以后，要立清关单的会列在「待建单」里。' }}
      extra={
        <>
          {task ? null : (
            <Only
              label="只看哪一种"
              all="全部清关单"
              options={[
                { value: 'open', label: '还没关的' },
                { value: 'closed', label: '关了的' },
              ]}
              value={kind}
              onChange={onKind}
            />
          )}
          <Only label="出口还是进口" all="出口和进口" options={sideOptions} value={side} onChange={onSide} />
          {extra}
        </>
      }
      menuOf={(row) => {
        const turn = turnFor(row);
        const waybill = waybillOf(row);
        return { shipment: caseShipment(row, numberOf), copies: [{ label: '清关单号', value: caseNumberOf(row) }, ...(waybill ? [{ label: '运单号', value: waybill }] : [])], steps: turn && 'act' in turn && turn.act ? [{ label: turn.label, run: () => act(row) }] : [] };
      }}
    />
  );
}

// ── 海关回执 ──

export function ReceiptsTable({ kind, onKind, side: layer, onSide: onLayer, onCase, names: _names, round: _round, ...table }: CasesTableProps & Kinds & { onCase: (id: string) => void }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>('cases.sort.receipts', { key: 'at', dir: -1 });
  const term = useSettledKeyword(table.search).trim();
  const page = usePage('receipts', { ...(term ? { q: term } : {}), sort: sort.dir === 1 ? 'recordedAt' : '-recordedAt', filters: { ...(kind ? { standing: [kind] } : {}), ...(layer ? { layer: [layer] } : {}) } }, listExternalResults, (body) => body.results, 'customs');
  const columns: WorkbenchColumn<ExternalResultBody>[] = [
    { key: 'case', header: '哪张清关单', render: (row) => <Numbered first={row.caseNumber ?? row.case ?? '对不上单'} title={row.unit ?? row.claimedVersion} second={row.unit ?? (row.claimedVersion ? `对方写的是 ${row.claimedVersion}` : undefined)} /> },
    { key: 'said', header: '海关怎么说', render: (row) => <TwoLines first={resultTitle(row)} second={<span className="line-clamp-2 max-w-[20rem]">{row.rawSemantics}</span>} title={row.rawSemantics} /> },
    { key: 'standing', header: '作不作数', minListWidth: 460, render: (row) => <Standing pill={standingPill(row.standing)} /> },
    { key: 'occurred', header: '回执上的时间', minListWidth: 700, render: (row) => (row.occurredAt ? <Moment at={row.occurredAt} /> : <Quiet>没写</Quiet>) },
    { key: 'at', header: '几时记下的', sortKey: 'at', minListWidth: 860, hideWhenDetailOpen: true, render: (row) => <TwoLines first={<Moment at={row.recordedAt} />} second={row.manualEntry ? '人录的' : '接口送来的'} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={casesHints.receipts}
      keyOf={(row) => row.source}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => (onKind(''), onLayer(''))}
      narrowed={!!kind || !!layer}
      noMatch="没有匹配的回执"
      empty={{ title: '还没有海关回执', text: '申报递给海关以后，受理、放行都照回执录在各张清关单上，这里列全部。' }}
      extra={
        <>
          <Only label="作不作数" all="全部回执" options={standingOptions} value={kind} onChange={onKind} />
          <Only label="海关说的是哪一种" all="哪一种都看" options={layerOptions} value={layer} onChange={onLayer} />
        </>
      }
      menuOf={(row) => ({ copies: [{ label: '回执标识', value: sourceText(row.source) }], steps: row.case ? [{ label: '看这张清关单', run: () => onCase(row.case ?? '') }] : [] })}
    />
  );
}

// ── 放行检查 ──

const answerOptions = ['ADMITTED', 'NOT_GUARDED', 'BLOCKED', 'UNDECIDED', 'NOT_CONFIGURED'].map((value) => ({ value, label: labelFor(value) }));
export function ChecksTable({ stuck, kind, onKind, mayCheck, onAgain, onAll, names, ...table }: CasesTableProps & Omit<Kinds, 'side' | 'onSide'> & { stuck: boolean; mayCheck: boolean; onAgain: (row: AdmissionJudgementBody) => void; onAll: () => void }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>(`cases.sort.checks.${stuck ? 'stuck' : 'all'}`, { key: 'at', dir: stuck ? 1 : -1 });
  const found = useFound(table);
  // 卡着的那一册只认字面：号认成了包裹的，拿包裹号去搜。
  const term = stuck && found.parcels?.length === 1 ? found.parcels[0] : !stuck && found.parcels?.length ? '' : found.term;
  const field = stuck ? 'actionAt' : 'judgedAt';
  const conditions: CatalogueConditions = { ...(term ? { q: term } : {}), sort: sort.dir === 1 ? field : `-${field}`, filters: { ...(kind && !stuck ? { answer: [kind] } : {}), ...(!stuck && found.parcels?.length ? { object: found.parcels } : {}) } };
  const page = usePage(
    `checks.${stuck ? 'stuck' : 'all'}`,
    conditions,
    (now, after): Promise<ApiResult<{ judgements: AdmissionJudgementBody[]; page: Extract<Awaited<ReturnType<typeof listAdmissionJudgements>>, { kind: 'outcome' }>['body']['page'] }>> => (stuck ? listUnadmittedObjects(now, after) : listAdmissionJudgements(now, after)),
    (body) => body.judgements,
    'customs',
  );
  const numberOf = useParcelNumbers(page.rows.map(({ object }) => object));
  const now = Date.now();
  const columns: WorkbenchColumn<AdmissionJudgementBody>[] = [
    { key: 'goods', header: '哪件货', render: (row) => <Goods object={row.object} numberOf={numberOf} /> },
    { key: 'where', header: '哪一步', minListWidth: 560, render: (row) => <TwoLines first={labelFor(row.intent)} second={row.onwardNode ? `${names.place(row.node)} → ${names.place(row.onwardNode)}` : names.place(row.node)} /> },
    { key: 'answer', header: '放不放', render: (row) => <Standing pill={answerPill(row.answer)} note={stuckOn(row) || (row.closure ? `了结了：${row.closure.reason}` : undefined)} /> },
    { key: 'at', header: stuck ? '卡了' : '几时查的', sortKey: 'at', width: stuck ? '104px' : undefined, minListWidth: 700, render: (row) => (stuck ? <Since at={row.actionAt} now={now} /> : <Moment at={row.judgedAt} />) },
    ...(stuck ? [{ key: 'next', header: '怎么办', width: '116px', render: (row: AdmissionJudgementBody) => (mayCheck ? <Act label="再查一次" title="缘故办好了，照现在的情形再查" run={() => onAgain(row)} /> : <Quiet title="要由有「放行检查」授予的同事再查">等放行检查</Quiet>) }] : []),
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={casesHints.checks}
      keyOf={(row) => row.judgement}
      columns={columns}
      sort={sort}
      onSort={setSort}
      onClear={() => onKind('')}
      narrowed={!!kind && !stuck}
      queue={stuck}
      noMatch={unfound(found, stuck ? '卡着的里面没有匹配的' : '没有匹配的检查')}
      empty={stuck ? { title: taskWords.stuck.none, text: '货走到要等海关放行的那一步，查过没过的会列在这里。', action: { label: '看全部放行检查', onClick: onAll } } : { title: '还没有查过放行', text: '货要出库、装车出发或交给收件人时，系统会先查海关放行没有，查一次记一条。' }}
      extra={stuck ? null : <Only label="放不放" all="全部检查" options={answerOptions} value={kind} onChange={onKind} />}
      menuOf={(row) => {
        const { documentNumber, shipmentRequestId } = numberOf(row.object);
        return { shipment: shipmentRequestId, copies: [...(documentNumber ? [{ label: '运单号', value: documentNumber }] : []), { label: '包裹号', value: parcelNoOf(row.object) }], steps: stuck && mayCheck ? [{ label: '再查一次', run: () => onAgain(row) }] : [] };
      }}
    />
  );
}

// ── 舱单 ──

export const manifestKey = ({ carrier, manifest }: Pick<ExternalManifestReferenceBody, 'carrier' | 'manifest'>) => `${carrier}|${manifest}`;
export function ManifestsTable({ onNew, onRevise, names, round: _round, ...table }: CasesTableProps & { onNew?: () => void; onRevise?: (row: ExternalManifestReferenceBody) => void }) {
  const term = useSettledKeyword(table.search).trim();
  const page = usePage('manifests', term ? { q: term } : {}, listExternalManifestReferences, (body) => body.manifests, 'customs');
  const columns: WorkbenchColumn<ExternalManifestReferenceBody>[] = [
    { key: 'manifest', header: '舱单', render: (row) => <Numbered first={row.manifest} second={names.who(row.carrier)} /> },
    { key: 'side', header: '哪边报', minListWidth: 560, render: (row) => <TwoLines first={sideWord(row.direction)} second={row.procedure} /> },
    { key: 'version', header: '版本', render: (row) => <TwoLines first={<span className="font-mono">{row.version}</span>} second={row.scope} /> },
    { key: 'unit', header: '对上哪一批', minListWidth: 700, render: (row) => (row.associationUnit ? <span className="break-all font-mono">{row.associationUnit}</span> : <Quiet>还没对上</Quiet>) },
    { key: 'at', header: '几时收的', minListWidth: 860, hideWhenDetailOpen: true, render: (row) => <TwoLines first={<Moment at={row.acceptedAt} />} second={row.manualEntry ? '人录的' : '承运商系统送来的'} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={casesHints.manifests}
      keyOf={manifestKey}
      columns={columns}
      noMatch="没有匹配的舱单"
      empty={{ title: '还没有舱单', text: '承运商报给海关的舱单，在这里记下它的号和版本，和报关批次对上。', ...(onNew ? { action: { label: '录舱单', onClick: onNew } } : {}) }}
      menuOf={(row) => ({ copies: [{ label: '舱单号', value: row.manifest }], steps: onRevise ? [{ label: '换版本', run: () => onRevise(row) }] : [] })}
    />
  );
}

// ── 监管凭证 ──

export function CredentialsTable({ onNew, names, round: _round, ...table }: CasesTableProps & { onNew?: () => void }) {
  const [sort, setSort] = useTabViewState<WorkbenchSort>('cases.sort.credentials', { key: 'at', dir: -1 });
  const term = useSettledKeyword(table.search).trim();
  const page = usePage('credentials', { ...(term ? { q: term } : {}), sort: sort.dir === 1 ? 'registeredAt' : '-registeredAt' }, listCredentials, (body) => body.credentials, 'customs');
  const now = Date.now();
  const columns: WorkbenchColumn<CredentialRecord>[] = [
    { key: 'credential', header: '凭证', render: (row) => <Numbered first={row.credential} second={row.issuer} /> },
    { key: 'holder', header: '谁持有', minListWidth: 560, render: (row) => <TwoLines first={names.who(row.holder)} second={row.procedure} /> },
    { key: 'valid', header: '有效期', render: (row) => <Standing pill={credentialPill(row, now)} note={`到 ${row.validTo.slice(0, 10)}`} /> },
    { key: 'uses', header: '能用几次', minListWidth: 700, render: (row) => (row.uses ? `${row.uses} 次` : <Quiet>原件没写</Quiet>) },
    { key: 'at', header: '几时登的', sortKey: 'at', minListWidth: 860, hideWhenDetailOpen: true, render: (row) => <Moment at={row.registeredAt} /> },
  ];
  return (
    <Book
      {...table}
      page={page}
      hint={casesHints.credentials}
      keyOf={(row) => row.credential}
      columns={columns}
      sort={sort}
      onSort={setSort}
      noMatch="没有匹配的凭证"
      empty={{ title: '还没有登过监管凭证', text: '海关备案、许可证这些有期限的证件登在这里，建清关单时按持有人带出来。', ...(onNew ? { action: { label: '登凭证', onClick: onNew } } : {}) }}
      menuOf={(row) => ({ copies: [{ label: '凭证号', value: row.credential }], steps: [] })}
    />
  );
}
