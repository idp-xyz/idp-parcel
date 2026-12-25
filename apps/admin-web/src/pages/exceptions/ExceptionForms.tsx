import { useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, BadgeCheck, CircleCheck, FileLock2, FilePlus2, FolderInput, FolderPlus, GitMerge, Megaphone } from 'lucide-react';
import { useAnswer } from '../../query/answers';
import { labelFor } from '../../vocabulary/status';
import type { ApiResult } from '../catalogue-api';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import { goodsLinesOf, goodsNumberReaders, resolveGoods } from '../operations/handover-goods';
import type { TransportNames } from '../operations/use-transport-names';
import { exceptionCaseMergeDecision } from '../operator-grants';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { Apart, area, card, Known, Loading, PickOne, Reading, Unseen, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Pick, Results, useShipmentWrite, Words, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useParcelSearch } from '../shipment-request/use-parcel-search';
import { useSettledKeyword } from '../use-catalogue-cursor';
import type { CaseEvidenceRecord, ExceptionCaseRecord, ExceptionSignalRecordResponseBody, SignalEpisodeRecord } from '../visibility/case-api';
import { actOf, noticeTurn, type May } from './exception-acts';
import { loadCases, loadOpenCases, loadSignals, usePrecedents, type Precedents } from './exception-books';
import { establishJobs, job, recordJob, signalRef, tellIssues, type Lost, type Made, type Recorded } from './exception-run';
import { caseName, caseNote, conclusionWord, kindWord, noticePill, openStages, signalNote, type Who } from './exception-words';

// 异常页的几张表单。一条与几条是同一份：几条一起办时，要单独看的那几条点出来不混在里面。

type OwnForm = SheetForm & { names: TransportNames; may: May; who: Who };
type NumberOf = ReturnType<typeof useParcelNumbers>;
const useJobs = (sheet: OwnForm, unsaved: boolean, unit = '条') => useShipmentWrite({ unsaved, unit, domain: 'visibility', onDirty: sheet.onDirty, onDone: sheet.onDone });
const useLost = () => useRef<Lost>(new Set()).current;
const goodsName = (parcel: string, numberOf: NumberOf) => numberOf(parcel).documentNumber ?? parcelNoOf(parcel);
/** 这几件货分属哪几个客户账户；认不出的不算。 */
const accountsOf = (parcels: readonly string[], numberOf: NumberOf) => new Set(parcels.flatMap((parcel) => numberOf(parcel).customerAccountId ?? []));
const signalName = (numberOf: NumberOf) => (signal: SignalEpisodeRecord) => `${goodsName(signal.parcel, numberOf)} ${kindWord(signal.kind)}`;
const Small = ({ children }: { children: ReactNode }) => <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{children}</span>;
function Signals({ label, rows, nameOf }: { label: string; rows: readonly SignalEpisodeRecord[]; nameOf: (signal: SignalEpisodeRecord) => string }) {
  return (
    <ul aria-label={label} className="space-y-2">
      {rows.map((row) => (
        <li key={row.episodeId} className="type-body text-idpxyz-text">
          <span className="text-idpxyz-textBright">{nameOf(row)}</span>
          <Small>{[formatInstant(row.startedAt), signalNote(row)].filter(Boolean).join(' · ')}</Small>
        </li>
      ))}
    </ul>
  );
}
/** 点了名的几条重新读过再办；没读到、找不到的说一声。 */
function useRows<Row>(ids: readonly string[], load: (ids: readonly string[]) => Promise<ApiResult<Row[]>>, what: string) {
  const { body: rows, failed, retry } = useOnce(() => load(ids));
  return { rows, wait: failed ? <ReadAgain what={what} retry={retry} /> : !rows ? <Reading /> : !rows.length ? <p className="type-body text-idpxyz-breadcrumb">没有找到，或者这几件货不在你能看到的范围里。</p> : null };
}

// ── 一条信号归到哪 ──

export interface SignalFormProps extends OwnForm {
  ids: readonly string[];
  /** 几条里挑一条出来单独办。 */
  onOne: (id: string) => void;
}
/** 归了案件的不再归。 */
const apartOnCase = (rows: readonly SignalEpisodeRecord[], nameOf: (signal: SignalEpisodeRecord) => string) => rows.flatMap((row) => (row.case ? [{ key: row.episodeId, name: nameOf(row), why: `已经归在案件 ${caseName(row.case)} 上了` }] : []));
export function EstablishForm({ ids, onAttach, ...sheet }: SignalFormProps & { onAttach: (ids: readonly string[]) => void }) {
  const { rows, wait } = useRows(ids, loadSignals, '这几条异常');
  const precedents = usePrecedents();
  // 先例没读回就带，会当成没有先例。
  return rows?.length && precedents.ready ? (
    <EstablishBody {...sheet} {...{ rows, precedents, onAttach }} unseen={ids.length - rows.length} />
  ) : (
    <Loading icon={FolderPlus} title="立案" onClose={sheet.onClose}>
      {wait ?? <Reading />}
    </Loading>
  );
}
function EstablishBody({ rows, precedents, unseen, onAttach, ...sheet }: OwnForm & { rows: readonly SignalEpisodeRecord[]; precedents: Precedents; unseen: number; onAttach: (ids: readonly string[]) => void }) {
  const free = rows.filter((row) => !row.case);
  const numberOf = useParcelNumbers(rows.map(({ parcel }) => parcel));
  const nameOf = signalName(numberOf);
  const parcels = [...new Set(free.map(({ parcel }) => parcel))];
  const { draft, touched, put } = useTouched(() => ({ team: free[0] ? precedents.teamOf(free[0].kind) : '', grounds: '', takeUp: 'mine' as 'mine' | 'team', together: (parcels.length === 1 ? 'one' : 'each') as 'one' | 'each' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const made = useRef<Made>({}).current;
  const standing = useAnswer(['visibility', 'open-cases-of', ...parcels], () => loadOpenCases({ parcels, term: '', matched: [] }), { enabled: free.length > 0 });
  const open = standing.answer?.kind === 'outcome' && standing.answer.body.own ? standing.answer.body.cases : [];
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const issues = { team: draft.team.trim() ? undefined : '填交给哪个责任组', grounds: draft.grounds.trim() ? undefined : '写一句为什么要立' };
  const shown = write.tried ? issues : ({} as typeof issues);
  const several = free.length > 1;
  // 一件案件只办一个客户的货。
  const mixed = accountsOf(parcels, numberOf).size > 1;
  const together = several && !mixed && draft.together === 'one';
  const count = together ? 1 : free.length;
  return (
    <FormFrame
      icon={FolderPlus}
      title={count > 1 ? `立 ${count} 件案件` : '立案'}
      intro="要有人跟着办的，立一件案件交给责任组"
      write={{ ...write, doing: write.doing || '正在立…' }}
      submit={free.length ? (count > 1 ? `立 ${count} 件` : '立案') : null}
      onSubmit={() => void write.write(Object.values(issues).some(Boolean), establishJobs(free, { team: draft.team, grounds: draft.grounds, takeUp: draft.takeUp === 'mine', together }, nameOf, lost, made))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="条" />
      <Apart unit="条" rows={apartOnCase(rows, nameOf)} />
      {free.length ? (
        <>
          <Signals label="这次立的" rows={free} nameOf={nameOf} />
          {open.length ? (
            <Note>
              {`${parcels.length > 1 ? '其中有货' : '这件货'}上已经有开着的案件：${open.map(caseName).join('、')}。`}
              {sheet.may(exceptionCaseMergeDecision) ? (
                <>
                  是同一回事的，
                  <button type="button" className={linkClass} onClick={() => onAttach(free.map(({ episodeId }) => episodeId))}>
                    并进去
                  </button>
                  ，不用另立。
                </>
              ) : (
                '是同一回事的，请有「并案」授予的同事并进去，不用另立。'
              )}
            </Note>
          ) : null}
          {mixed ? <Hint>不是同一个客户账户的货，各立一件。是同一回事的，立好以后用「并到别的案件」归到一处</Hint> : several ? (
            <Slot label="立成几件" must as="div">
              <Choice
                label="立成几件"
                options={[
                  { value: 'one', label: '合成一件' },
                  { value: 'each', label: '各立一件' },
                ]}
                value={draft.together}
                onChange={(together) => edit({ together })}
              />
              <Hint>{draft.together === 'one' ? '是同一回事的合成一件，一起办、一起关' : '各是各的事，分开办、分开关'}</Hint>
            </Slot>
          ) : null}
          <Known label="交给哪个责任组" value={draft.team} known={precedents.teams} issue={shown.team} hint={precedents.teams.length ? '照追踪规则和以前的案件带的，可以改' : undefined} placeholder="客服、异常处理组" onChange={(team) => edit({ team })} />
          <Words label="为什么要立" value={draft.grounds} issue={shown.grounds} placeholder="客户催第二次了，承运商说找不到件" onChange={(grounds) => edit({ grounds })} />
          <Slot label="立上以后" must as="div">
            <Choice
              label="立上以后"
              options={[
                { value: 'mine', label: '我接着办' },
                { value: 'team', label: '留给这个组接单' },
              ]}
              value={draft.takeUp}
              onChange={(takeUp) => edit({ takeUp })}
            />
          </Slot>
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

/** 从开着的案件里挑一件：没搜时先列同一件货上的。 */
function OpenCasePick({ label, parcels: own, chosen, issue, except, within, who, numberOf: known, onChange }: { label: string; parcels: readonly string[]; chosen: string; issue?: string; /** 不列的那一件。 */ except?: string; /** 只收这几个客户账户的；别的列出来，选不了。 */ within?: ReadonlySet<string>; who: Who; numberOf: NumberOf; onChange: (caseId: string) => void }) {
  const [text, setText] = useState('');
  const { term, parcels } = useParcelSearch(useSettledKeyword(text));
  const matched = parcels ?? [];
  const { answer, retry } = useAnswer(['visibility', 'open-cases', except ?? '', term, ...matched, '|', ...own], () => loadOpenCases({ parcels: own, term, matched, except }));
  const found = answer?.kind === 'outcome' ? answer.body : null;
  const cases = found?.cases ?? [];
  const numbers = useParcelNumbers(cases.map(({ rootParcel }) => rootParcel));
  const nameOf = (parcel: string) => numbers(parcel).documentNumber ?? goodsName(parcel, known);
  const foreign = ({ rootParcel }: ExceptionCaseRecord) => {
    const { customerAccountId } = numbers(rootParcel);
    return !!within?.size && !!customerAccountId && !within.has(customerAccountId);
  };
  const listed = [...cases.filter((row) => !foreign(row)), ...cases.filter(foreign)];
  const relation = (row: ExceptionCaseRecord) => (foreign(row) ? '另一个客户账户的，并不进' : own.includes(row.rootParcel) ? '' : found?.own ? '这件货也在上面' : '是另一件货的');
  return (
    <>
      <Slot label="找案件">
        <input className={inputClass} placeholder="案件号、运单号、责任组" value={text} onChange={(event) => (setText(event.target.value), onChange(''))} />
        <Hint>{cases.length && cases.every(foreign) ? '列出来的都是别的客户账户的；同一个账户的，照案件号、运单号搜' : term ? '搜的是还没关的' : found?.own ? '先列同一件货上还没关的' : '同一件货上没有别的开着的，这里列的是最近立的'}</Hint>
      </Slot>
      {answer && answer.kind !== 'outcome' ? <ReadAgain what="开着的案件" retry={retry} /> : !found ? <Reading /> : cases.length ? (
        <Pick
          label={label}
          options={listed.map((row) => ({ value: row.caseId, disabled: foreign(row), first: <span className="font-mono">{caseName(row)}</span>, second: [nameOf(row.rootParcel), row.signal ? kindWord(row.signal.kind) : '', caseNote(row, who), relation(row)].filter(Boolean).join(' · ') }))}
          chosen={chosen ? [chosen] : []}
          issue={issue}
          onChange={([caseId = '']) => onChange(caseId)}
        />
      ) : (
        <p className="type-body text-idpxyz-breadcrumb">{term ? '没有匹配的，换个号再找。' : '现在没有开着的案件。'}</p>
      )}
    </>
  );
}
export function AttachForm({ ids, onOne: _onOne, ...sheet }: SignalFormProps) {
  const { rows, wait } = useRows(ids, loadSignals, '这几条异常');
  return rows?.length ? (
    <AttachBody {...sheet} rows={rows} unseen={ids.length - rows.length} />
  ) : (
    <Loading icon={FolderInput} title="并入案件" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function AttachBody({ rows, unseen, ...sheet }: OwnForm & { rows: readonly SignalEpisodeRecord[]; unseen: number }) {
  const free = rows.filter((row) => !row.case);
  const numberOf = useParcelNumbers(rows.map(({ parcel }) => parcel));
  const nameOf = signalName(numberOf);
  const { draft, touched, put } = useTouched(() => ({ caseId: '', grounds: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const parcels = [...new Set(free.map(({ parcel }) => parcel))];
  const issues = { caseId: draft.caseId ? undefined : '选并进哪一件', grounds: draft.grounds.trim() ? undefined : '写一句凭什么说是同一回事' };
  const shown = write.tried ? issues : ({} as typeof issues);
  return (
    <FormFrame
      icon={FolderInput}
      title={free.length > 1 ? `把 ${free.length} 条并入案件` : '并入案件'}
      intro="和办着的一件是同一回事，并进去一起办"
      write={{ ...write, doing: write.doing || '正在并…' }}
      submit={free.length ? '并进去' : null}
      onSubmit={() => void write.write(Object.values(issues).some(Boolean), free.map((row) => job('attach', { key: row.episodeId, name: nameOf(row), body: { ...signalRef(row), caseId: draft.caseId, grounds: draft.grounds.trim() }, done: ({ documentNumber, caseId }) => `并进 ${documentNumber ?? caseId ?? '那件案件'} 了`, lost })))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="条" />
      <Apart unit="条" rows={apartOnCase(rows, nameOf)} />
      {free.length ? (
        <>
          <Signals label="这次并的" rows={free} nameOf={nameOf} />
          <OpenCasePick label="并进哪一件" parcels={parcels} within={accountsOf(parcels, numberOf)} chosen={draft.caseId} issue={shown.caseId} who={sheet.who} numberOf={numberOf} onChange={(caseId) => edit({ caseId })} />
          <Words label="凭什么说是同一回事" value={draft.grounds} issue={shown.grounds} placeholder="同一趟车上丢的，承运商一起在查" onChange={(grounds) => edit({ grounds })} />
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}
export function EndForm({ ids, onOne: _onOne, ...sheet }: SignalFormProps) {
  const { rows, wait } = useRows(ids, loadSignals, '这几条异常');
  return rows?.length ? (
    <EndBody {...sheet} rows={rows} unseen={ids.length - rows.length} />
  ) : (
    <Loading icon={CircleCheck} title="结束异常" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function EndBody({ rows, unseen, ...sheet }: OwnForm & { rows: readonly SignalEpisodeRecord[]; unseen: number }) {
  const live = rows.filter((row) => !row.endedAt);
  const numberOf = useParcelNumbers(rows.map(({ parcel }) => parcel));
  const nameOf = signalName(numberOf);
  const { draft, touched, put } = useTouched(() => ({ basis: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const issue = draft.basis.trim() ? undefined : '写凭什么说已经过去了';
  return (
    <FormFrame
      icon={CircleCheck}
      title={live.length > 1 ? `结束 ${live.length} 条异常` : '结束异常'}
      intro="已经过去了、不用再跟的"
      write={{ ...write, doing: write.doing || '正在结束…' }}
      submit={live.length ? '结束' : null}
      onSubmit={() => void write.write(!!issue, live.map((row) => job('end', { key: row.episodeId, name: nameOf(row), body: { ...signalRef(row), releaseBasis: draft.basis.trim() }, done: '在「过去了」里查得到', lost })))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="条" />
      <Apart unit="条" rows={rows.flatMap((row) => (row.endedAt ? [{ key: row.episodeId, name: nameOf(row), why: `${formatInstant(row.endedAt)} 已经结束了` }] : []))} />
      {live.length ? (
        <>
          <Signals label="这次结束的" rows={live} nameOf={nameOf} />
          <Words label="凭什么说已经过去了" value={draft.basis} issue={write.tried ? issue : undefined} placeholder="放行结果的编号、复核的结论" hint="结束以后撤不回来；同一个缘故再发生，会另记一条" onChange={(basis) => (write.edited(), put({ basis }))} />
          {live.some((row) => row.case && row.case.phase !== 'CLOSED') ? <Note>归在案件上的，结束的只是这条异常；案件还开着，办完另外关。</Note> : null}
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 案件 ──

export interface CaseFormProps extends OwnForm {
  ids: readonly string[];
}
export function CloseForm({ ids, ...sheet }: CaseFormProps) {
  const { rows, wait } = useRows(ids, loadCases, '这几件案件');
  const { conclusions } = usePrecedents();
  return rows?.length ? (
    <CloseBody {...sheet} {...{ rows, conclusions }} unseen={ids.length - rows.length} />
  ) : (
    <Loading icon={BadgeCheck} title="关闭案件" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function CloseBody({ rows, conclusions, unseen, ...sheet }: OwnForm & { rows: readonly ExceptionCaseRecord[]; conclusions: readonly string[]; unseen: number }) {
  const open = rows.filter(({ phase }) => phase !== 'CLOSED');
  const numberOf = useParcelNumbers(rows.map(({ rootParcel }) => rootParcel));
  const { draft, touched, put } = useTouched(() => ({ conclusion: '' }));
  const write = useJobs(sheet, touched.current, '件');
  const lost = useLost();
  const issue = draft.conclusion.trim() ? undefined : '写怎么处理完的';
  const untold = open.filter(({ notices }) => notices?.some((stage) => openStages.includes(stage)));
  return (
    <FormFrame
      icon={BadgeCheck}
      title={open.length > 1 ? `关闭 ${open.length} 件案件` : '关闭案件'}
      intro="处理完了，写明怎么处理的"
      write={{ ...write, doing: write.doing || '正在关…' }}
      submit={open.length ? (open.length > 1 ? `关闭 ${open.length} 件` : '关闭') : null}
      onSubmit={() => void write.write(!!issue, open.map((row) => job('close', { key: row.caseId, name: caseName(row), body: { caseId: row.caseId, conclusion: draft.conclusion.trim() }, done: '在「关了的」里查得到', lost })))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="件" />
      <Apart unit="件" rows={rows.flatMap((row) => (row.phase === 'CLOSED' ? [{ key: row.caseId, name: caseName(row), why: `已经关了${row.conclusion ? `：${conclusionWord(row.conclusion)}` : ''}` }] : []))} />
      {open.length ? (
        <>
          {untold.length ? <Note>{`${open.length > 1 ? untold.map(caseName).join('、') : '这件'}还有要告诉客户、没告诉到的。关了以后照样可以告诉，在「要告诉客户」里。`}</Note> : null}
          <ul aria-label="这次关的" className="space-y-2">
            {open.map((row) => (
              <li key={row.caseId} className="type-body text-idpxyz-text">
                <span className="font-mono text-idpxyz-textBright">{caseName(row)}</span>
                <Small>{[goodsName(row.rootParcel, numberOf), row.signal ? kindWord(row.signal.kind) : '', caseNote(row, sheet.who)].filter(Boolean).join(' · ')}</Small>
              </li>
            ))}
          </ul>
          <Known label="怎么处理完的" value={draft.conclusion} known={conclusions} issue={write.tried ? issue : undefined} placeholder="找回来重新派送、已退回寄件人、按丢失赔付" hint={open.length > 1 ? '这几件写一样的；关了以后开不回来' : '关了以后开不回来；同一件货再出事，另立一件'} onChange={(conclusion) => (write.edited(), put({ conclusion }))} />
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}
export function MergeForm({ ids, ...sheet }: CaseFormProps) {
  const { rows, wait } = useRows(ids, loadCases, '这件案件');
  return rows?.length ? (
    <MergeBody {...sheet} record={rows[0]} />
  ) : (
    <Loading icon={GitMerge} title="并到别的案件" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function MergeBody({ record, ...sheet }: OwnForm & { record: ExceptionCaseRecord }) {
  const numberOf = useParcelNumbers([record.rootParcel]);
  const { draft, touched, put } = useTouched(() => ({ main: '' }));
  const write = useJobs(sheet, touched.current, '件');
  const lost = useLost();
  const open = record.phase !== 'CLOSED';
  const issue = draft.main ? undefined : '选并到哪一件';
  return (
    <FormFrame
      icon={GitMerge}
      title="并到别的案件"
      intro={`${caseName(record)} · ${goodsName(record.rootParcel, numberOf)}`}
      write={{ ...write, doing: write.doing || '正在并…' }}
      submit={open ? '并过去' : null}
      onSubmit={() => void write.write(!!issue, [job('merge', { key: record.caseId, body: { caseId: record.caseId, mainCaseId: draft.main }, done: '并过去了，后面的在那一件上办', lost })])}
      onClose={sheet.onClose}
    >
      {open ? (
        <>
          <Note>并过去以后，这一件就关了，分不回来；它的异常和材料还留在这一件上，那一件里点得开。</Note>
          <OpenCasePick label="并到哪一件" parcels={[record.rootParcel]} except={record.caseId} chosen={draft.main} issue={write.tried ? issue : undefined} who={sheet.who} numberOf={numberOf} onChange={(main) => (write.edited(), put({ main }))} />
        </>
      ) : (
        <Note>这件已经关了，并不了。</Note>
      )}
    </FormFrame>
  );
}

// ── 告诉客户 ──

const methods = ['电话', '邮件', '企业微信', '当面'];
export function NotifyForm({ ids, onOne, ...sheet }: SignalFormProps) {
  const [said, setSaid] = useState('');
  // 每走一步换一张：下一步要办什么，照重新读过的定。
  const [round, setRound] = useState(0);
  return <NotifyRound key={round} {...sheet} ids={ids} onOne={onOne} said={said} onStep={(text) => (setSaid(text), setRound((now) => now + 1))} />;
}
function NotifyRound({ ids, onOne, said, onStep, ...sheet }: SignalFormProps & { said: string; onStep: (said: string) => void }) {
  const { rows, wait } = useRows(ids, loadSignals, '这几条异常');
  return rows?.length ? (
    <NotifyBody {...sheet} {...{ rows, onOne, said, onStep }} unseen={ids.length - rows.length} />
  ) : (
    <Loading icon={Megaphone} title="告诉客户" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
const stepOf = (row: SignalEpisodeRecord) => (row.notice?.stage === 'SEND_FAILED' ? 'TO_SEND' : row.notice?.stage);
function NotifyBody({ rows, unseen, onOne, said, onStep, ...sheet }: OwnForm & { rows: readonly SignalEpisodeRecord[]; unseen: number; onOne: (id: string) => void; said: string; onStep: (said: string) => void }) {
  const numberOf = useParcelNumbers(rows.map(({ parcel }) => parcel));
  const nameOf = signalName(numberOf);
  const able = rows.filter((row) => actOf(noticeTurn(row, sheet.may)));
  const [first] = able;
  const step = first ? stepOf(first) : undefined;
  const customerOf = (row: SignalEpisodeRecord) => sheet.names.customer(row.notice?.customer ?? '');
  // 走到同一步、同一家客户的才一起：一通电话只告诉得了一家。一家开了几个账户的还是一家。
  const same = able.filter((row) => stepOf(row) === step && (step !== 'TO_SEND' || customerOf(row) === customerOf(first)));
  const { draft, touched, put } = useTouched(() => ({ way: 'told' as 'told' | 'send', method: '', original: '' }));
  const lost = useLost();
  const last = step === 'TO_SEND';
  const write = useJobs({ ...sheet, onDone: last ? sheet.onDone : onStep }, touched.current);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const issues = last && draft.way === 'told' ? tellIssues(draft) : {};
  const shown = write.tried ? issues : {};
  const jobs = () =>
    same.map((row) => {
      const base = { key: row.episodeId, name: nameOf(row), lost };
      if (step === 'NOT_JUDGED') return job('judge', { ...base, body: signalRef(row), done: '照规则看过了' });
      if (step === 'AWAITING_AUTHORIZATION') return job('authorize', { ...base, body: signalRef(row), done: '确认过了，可以告诉客户' });
      if (draft.way === 'send') return job('send', { ...base, body: signalRef(row), done: '发给客户了' });
      return job('tell', { ...base, body: { ...signalRef(row), method: draft.method.trim(), original: draft.original.trim() }, done: `记好了：用${draft.method.trim()}告诉的` });
    });
  const words = {
    NOT_JUDGED: { submit: '照规则看', intro: '照「对客显示与通知」里的规则，看这条要不要告诉客户' },
    AWAITING_AUTHORIZATION: { submit: '确认可以告诉', intro: '规则要有人确认过才能告诉客户' },
    TO_SEND: { submit: draft.way === 'told' ? '记一笔' : '发给客户', intro: '电话、邮件告诉了记一笔，或者由系统发' },
  }[step as 'NOT_JUDGED' | 'AWAITING_AUTHORIZATION' | 'TO_SEND'];
  const customer = first?.notice?.customer;
  return (
    <FormFrame icon={Megaphone} title={same.length > 1 ? `告诉客户（${same.length} 条）` : '告诉客户'} intro={words?.intro ?? ''} write={{ ...write, doing: write.doing || '正在办…' }} submit={words ? words.submit : null} onSubmit={() => void write.write(Object.values(issues).some(Boolean), jobs())} onClose={sheet.onClose}>
      {said ? <Note good>{said}</Note> : null}
      <Unseen count={unseen} unit="条" />
      <Apart
        unit="条"
        rows={
          rows.length > 1
            ? rows
                .filter((row) => !same.includes(row))
                .map((row) => {
                  const turn = noticeTurn(row, sheet.may);
                  const can = !!actOf(turn);
                  return { key: row.episodeId, name: nameOf(row), why: can && stepOf(row) === step ? `是另一家客户的：${customerOf(row)}` : turn && 'waits' in turn ? turn.title : noticePill(row.notice?.stage).label, one: can ? () => onOne(row.episodeId) : undefined };
                })
            : []
        }
      />
      {!first ? <Settled row={rows[0]} may={sheet.may} many={rows.length > 1} /> : null}
      {same.length ? (
        <>
          <Signals label="这次办的" rows={same} nameOf={nameOf} />
          {customer ? <p className="type-body text-idpxyz-text">{`要告诉的客户：${customerOf(first)}${first.notice?.content ? `；告诉什么照规则里定的「${first.notice.content}」` : ''}`}</p> : null}
        </>
      ) : null}
      {step === 'NOT_JUDGED' ? <Hint>看过以后结果就定了：规则说不告诉的不再往下走，说要告诉的接着告诉</Hint> : null}
      {last ? (
        <>
          {first.notice?.stage === 'SEND_FAILED' ? <Note>系统上回没发出去。可以再发一次，或者自己告诉了记一笔。</Note> : null}
          <Slot label="怎么告诉" must as="div">
            <Choice
              label="怎么告诉"
              options={[
                { value: 'told', label: '我已经告诉了，记一笔' },
                { value: 'send', label: '让系统发' },
              ]}
              value={draft.way}
              onChange={(way) => edit({ way })}
            />
            {draft.way === 'send' ? <Hint>发到客户登记的推送地址；没登记过地址的发不了</Hint> : null}
          </Slot>
          {draft.way === 'told' ? (
            <>
              <Known label="用什么告诉的" value={draft.method} known={methods} issue={shown.method} placeholder="电话、邮件" onChange={(method) => edit({ method })} />
              <Line label="凭什么说告诉了" value={draft.original} issue={shown.original} placeholder="邮件主题、通话记录或工单的编号" hint="以后客户说不知道，照它找得到" onChange={(original) => edit({ original })} />
            </>
          ) : null}
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}
/** 没有要这个人办的了：说停在哪。 */
function Settled({ row, may, many }: { row: SignalEpisodeRecord; may: May; many: boolean }) {
  if (many) return null;
  const turn = noticeTurn(row, may);
  if (turn && 'waits' in turn) return <Note>{`接下来${turn.title.replace('办', '接着办')}。`}</Note>;
  const stage = row.notice?.stage;
  return <Note good={stage !== 'WITHHELD'}>{stage === 'WITHHELD' ? '规则说这种异常不告诉这家客户，到这里就完了。规则不对的，到「对客显示与通知」改；改了以后，新发生的才照新的看。' : `${noticePill(stage).label}，不用再办。`}</Note>;
}

// ── 登记异常 ──

const outcomeHint = ({ outcome, team }: { outcome: string; team?: string }) =>
  ({ AUTO_ESTABLISH: `登上就照规则立案${team ? `，交给 ${team}` : ''}`, MANUAL_REVIEW: '登上以后要人看过再定，会列在「要复核」里', ATTACH_TO_EXISTING: '登上以后要并进办着的案件，会列在「要复核」里', NO_CASE: '照规则记着就行，不立案' })[outcome] ?? labelFor(outcome);
export function RecordForm({ onRecorded, onRules, ...sheet }: OwnForm & { onRecorded: (bodies: readonly ExceptionSignalRecordResponseBody[]) => void; /** 去登分诊规则的地方。 */ onRules: string }) {
  const { choices, ready } = usePrecedents();
  const { draft, touched, put } = useTouched(() => ({ numbers: '', choice: '', original: '', account: '' }));
  const recorded = useRef<Recorded>(new Map()).current;
  const names = useRef(new Map<string, string>()).current;
  const write = useJobs({ ...sheet, onDone: (text, results) => (sheet.onDone(text, results), onRecorded([...recorded.values()])) }, touched.current, '张');
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const chosen = choices.find(({ id }) => id === draft.choice);
  const issues = { numbers: goodsLinesOf(draft.numbers).length ? undefined : '填运单号或包裹号', choice: chosen ? undefined : '选出了什么事', original: draft.original.trim() ? undefined : '填原件的编号', account: draft.account.trim() ? undefined : '写一句经过' };
  const shown = write.tried ? issues : ({} as typeof issues);
  const find = async () => {
    const written = goodsLinesOf(draft.numbers);
    const found = await resolveGoods(written, { ...goodsNumberReaders, units: async () => [] });
    if (found.kind === 'unavailable') return { wrong: '这次没有读到货号，再按一次。', stop: true };
    if (found.goods.problems.length) return { wrong: found.goods.problems.join('') };
    for (const [parcel, number] of found.goods.written) names.set(parcel, number);
    return { parcels: found.goods.objects };
  };
  const none = ready && !choices.length;
  return (
    <FormFrame
      icon={AlertTriangle}
      title="登记异常"
      intro="承运商说派送失败、海关扣了货、客户投诉破损，照原件登进来"
      write={{ ...write, doing: '正在登…' }}
      submit={none ? null : '登记'}
      onSubmit={() => chosen ? void write.write(Object.values(issues).some(Boolean), [recordJob(draft.numbers, { signalKind: chosen.signalKind, confidence: chosen.confidence, original: draft.original, account: draft.account }, find, (parcel) => names.get(parcel) ?? parcelNoOf(parcel), recorded)]) : void write.write(true, [])}
      onClose={sheet.onClose}
    >
      {none ? (
        <Note>
          还没定哪几种异常要怎么办，登进来也没人接。先到
          <a className={linkClass} href={onRules}>
            「追踪规则」
          </a>
          登上生效的分诊规则。
        </Note>
      ) : (
        <>
          <Slot label="哪几件货" must issue={shown.numbers}>
            <textarea rows={3} className={area + ' font-mono'} placeholder="运单号、包裹号或客户件号，一行一个" value={draft.numbers} data-wrong={shown.numbers ? '' : undefined} onChange={(event) => edit({ numbers: event.target.value })} />
            <Hint>一张通知上写了几件，一次登完，一件记一条</Hint>
          </Slot>
          <PickOne label="出了什么事" options={choices.map(({ id, label }) => ({ value: id, label }))} value={draft.choice} empty={ready ? '选一种' : '正在读…'} issue={shown.choice} hint={chosen ? outcomeHint(chosen) : '列的是「追踪规则」里定了怎么办的几种'} onChange={(choice) => edit({ choice })} />
          <Line label="凭哪份原件" value={draft.original} issue={shown.original} placeholder="承运商通知、客户工单、海关通知的编号" hint="同一份原件登两次只算一次，不会重复立案" onChange={(original) => edit({ original })} />
          <Words label="经过" value={draft.account} issue={shown.account} placeholder="谁、什么时候、说了什么" hint="接手的人照它办，写清楚一点" onChange={(account) => edit({ account })} />
        </>
      )}
    </FormFrame>
  );
}

// ── 材料 ──

/** 在浏览器里算文件的指纹；文件本身不传、不存。算不了的（不是安全连接）交回空。 */
async function digestOf(file: File): Promise<string> {
  if (!globalThis.crypto?.subtle) return '';
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return `sha256:${[...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}
interface Fingerprint {
  name: string;
  digest: string;
}
function FileSlot({ label, value, issue, hint, onChange }: { label: string; value: Fingerprint; issue?: string; hint: string; onChange: (value: Fingerprint) => void }) {
  const [state, setState] = useState<'' | 'reading' | 'failed'>('');
  const turn = useRef(0);
  const take = async (file: File | undefined) => {
    if (!file) return;
    const mine = (turn.current += 1);
    setState('reading');
    const digest = await digestOf(file).catch(() => '');
    if (mine !== turn.current) return;
    setState(digest ? '' : 'failed');
    onChange({ name: file.name, digest });
  };
  return (
    <>
      <Slot label={label} must as="div" issue={state === 'failed' ? undefined : issue}>
        <span
          className="block rounded-lg border border-dashed border-idpxyz-border px-3 py-2.5 type-body"
          data-wrong={issue ? '' : undefined}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            void take(event.dataTransfer.files[0]);
          }}
        >
          <input type="file" aria-label={label} className="max-w-full" onChange={(event) => void take(event.target.files?.[0])} />
          {value.name && value.digest ? <Small>{`认下了「${value.name}」`}</Small> : null}
        </span>
        <Hint>{state === 'reading' ? '正在读这份文件…' : hint}</Hint>
      </Slot>
      {state === 'failed' ? <Line label="文件的指纹（SHA-256）" value={value.digest} issue={issue} hint="这台电脑的浏览器算不出来，请在别处算好贴进来" onChange={(digest) => onChange({ ...value, digest })} /> : null}
    </>
  );
}
const noFile: Fingerprint = { name: '', digest: '' };
interface EvidenceProps extends OwnForm {
  record: ExceptionCaseRecord;
}
export function EvidenceForm({ record, ...sheet }: EvidenceProps) {
  const { draft, touched, put } = useTouched(() => ({ file: noFile, label: '', provider: '' }));
  const write = useJobs(sheet, touched.current, '份');
  const lost = useLost();
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const issues = { file: draft.file.digest.trim() ? undefined : '选一份文件', label: draft.label.trim() ? undefined : '写这是什么材料', provider: draft.provider.trim() ? undefined : '写谁交来的' };
  const shown = write.tried ? issues : ({} as typeof issues);
  return (
    <FormFrame icon={FilePlus2} title="登一份材料" intro={caseName(record)} write={{ ...write, doing: '正在登…' }} submit="登记" onSubmit={() => void write.write(Object.values(issues).some(Boolean), [job('evidence', { key: 'evidence', body: { provider: draft.provider.trim(), contentDigest: draft.file.digest.trim(), caseId: record.caseId, label: draft.label.trim() }, done: `「${draft.label.trim()}」列在案件上了`, lost })])} onClose={sheet.onClose}>
      <FileSlot label="哪份文件" value={draft.file} issue={shown.file} hint="文件不上传，系统只记它的指纹：以后拿出来的是不是这一份，对得出来。原件请自己存好" onChange={(file) => edit({ file, ...(draft.label ? {} : { label: file.name }) })} />
      <Line label="这是什么" value={draft.label} issue={shown.label} placeholder="破损照片、签收单" onChange={(label) => edit({ label })} />
      <Known label="谁交来的" value={draft.provider} known={['客户', '承运商', '收件人', '本公司网点']} issue={shown.provider} placeholder="客户、承运商" onChange={(provider) => edit({ provider })} />
    </FormFrame>
  );
}
export function AppraiseForm({ record, evidence, ...sheet }: EvidenceProps & { evidence: CaseEvidenceRecord }) {
  const { draft, touched, put } = useTouched(() => ({ appraisal: '' as 'CREDITED' | 'DISCREDITED' | '', basis: '' }));
  const write = useJobs(sheet, touched.current, '份');
  const lost = useLost();
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const issues = { appraisal: draft.appraisal ? undefined : '选采信还是不采信', basis: draft.basis.trim() ? undefined : '写凭什么' };
  const shown = write.tried ? issues : ({} as typeof issues);
  return (
    <FormFrame icon={BadgeCheck} title="评一评这份材料" intro={`${caseName(record)} · ${evidence.label}`} write={{ ...write, doing: '正在记…' }} submit="记下" onSubmit={() => void write.write(Object.values(issues).some(Boolean), [job('appraise', { key: evidence.evidenceId, body: { evidenceId: evidence.evidenceId, appraisal: draft.appraisal, basis: draft.basis.trim() }, done: draft.appraisal === 'CREDITED' ? '记下了：采信' : '记下了：不采信', lost })])} onClose={sheet.onClose}>
      <Slot label="采不采信" must as="div" issue={shown.appraisal}>
        <Choice
          label="采不采信"
          options={[
            { value: 'CREDITED', label: '采信' },
            { value: 'DISCREDITED', label: '不采信' },
          ]}
          value={draft.appraisal}
          wrong={!!shown.appraisal}
          onChange={(appraisal) => edit({ appraisal })}
        />
        <Hint>评过就定了，改不了；不采信的也留着底</Hint>
      </Slot>
      <Words label="凭什么" value={draft.basis} issue={shown.basis} placeholder="照片上的面单号对得上，拍的时间在签收之后" onChange={(basis) => edit({ basis })} />
    </FormFrame>
  );
}
export function RedactForm({ record, evidence, ...sheet }: EvidenceProps & { evidence: CaseEvidenceRecord }) {
  const { draft, touched, put } = useTouched(() => ({ file: noFile, scope: '' }));
  const write = useJobs(sheet, touched.current, '份');
  const lost = useLost();
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const digest = draft.file.digest.trim();
  const issues = { file: !digest ? '选遮好的那一份' : digest === evidence.contentDigest ? '这就是原件，没有遮过' : undefined, scope: draft.scope.trim() ? undefined : '写给谁看' };
  const shown = write.tried ? issues : ({} as typeof issues);
  return (
    <FormFrame icon={FileLock2} title="备一份给人看" intro={`${caseName(record)} · ${evidence.label}`} write={{ ...write, doing: '正在记…' }} submit="记下" onSubmit={() => void write.write(Object.values(issues).some(Boolean), [job('redact', { key: evidence.evidenceId, body: { evidenceId: evidence.evidenceId, redactedDigest: digest, scope: draft.scope.trim() }, done: `给「${draft.scope.trim()}」看的那一份记下了`, lost })])} onClose={sheet.onClose}>
      <div className={card + ' type-body text-idpxyz-text'}>原件上有收件人电话、地址、别家客户的，先遮掉另存一份，再在这里登那一份。原件不动。</div>
      <FileSlot label="遮好的那一份" value={draft.file} issue={shown.file} hint="文件不上传，系统只记它的指纹" onChange={(file) => edit({ file })} />
      <Known label="给谁看" value={draft.scope} known={['客户', '承运商', '保险公司']} issue={shown.scope} placeholder="客户、保险公司" onChange={(scope) => edit({ scope })} />
    </FormFrame>
  );
}
