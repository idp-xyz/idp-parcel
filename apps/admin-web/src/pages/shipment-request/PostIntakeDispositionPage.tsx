import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { ReviewFlowTemplate, type DetailField, type ReviewDecisionOption } from '../../templates';
import { ReloginButton } from '../../auth/ReloginButton';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { moduleInfoById } from '../../navigation';
import { useCatalogueCursor } from '../use-catalogue-cursor';
import { Field, inputClass, Section } from './controls';
import { ParcelNo } from './refs';
import { postIntakeDispositionDecision, postIntakeManualItemDecision } from '../operator-grants';
import { useMayMakeDecision } from '../use-operator-grants';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { localInputToInstant } from '../settlement/dispute-forms';
import { placeLabel } from '../network/place-names';
import { useNodeNames } from '../network/use-place-names';
import {
  completePostIntakeDisposition,
  decidePostIntakeDisposition,
  findPostIntakeDispositionChain,
  findPostIntakeManualItemsOfParcel,
  listPostIntakeDispositionRequests,
  listPostIntakeManualItems,
  registerPostIntakeManualItemResult,
  type ApiResult,
  type ManualItemOutcome,
  type PostIntakeCompletionEntry,
  type PostIntakeCompletionOutcomeKind,
  type PostIntakeDirection,
  type PostIntakeDispositionChainEntry,
  type PostIntakeDispositionRequestRow,
  type PostIntakeManualItemRow,
  type PostIntakeManualItemsResponseBody,
} from './api';
import { CursorPager, CursorPagerBar, pastFirstPage } from './cursor-pager';
import { parcelIdsOfDisplay } from './ref-no';
import type { OperatorNames } from '../operator-access/operator-names';
import {
  chainEntryLineOf,
  completionBlockedReason,
  completionDraftOf,
  completionLineOf,
  completionNoteOf,
  completionOptionsOf,
  decisionClearsRequest,
  decisionDraftOf,
  decisionNoteOf,
  directionBlockedReason,
  directionLabel,
  directionOptions,
  manualItemLineOf,
  manualItemKeyOf,
  manualItemsEmptyState,
  manualNodeBlockedReason,
  manualNodeChoiceOf,
  manualOutcomeOptions,
  manualResultBlockedReason,
  manualResultDraftOf,
  manualResultNoteOf,
  manualSummaryText,
  redecisionDraftOf,
  requestDetailRows,
  requestKeyOf,
  requestQueueRowOf,
  requestQueueViewState,
  requestSummaryText,
  requestTechnicalRows,
  whereaboutsText,
  type OperatorNote,
} from './post-intake-disposition';

// 页面标题取导航登记的那一份;主责上下文(parcel-shipment)只在代码里出现,屏上不说系统的话。
const info = moduleInfoById['post-intake-disposition'];

function NoteLine({ note }: { note: OperatorNote | null }) {
  if (!note) return null;
  return (
    <div className={`type-body ${note.tone === 'outcome' ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}`}>
      {note.text}
      {note.tone === 'refused' && note.kind === 'loginRequired' ? <ReloginButton size="inline" /> : null}
      <TechnicalDetails rows={note.technical} />
    </div>
  );
}

/**
 * 货物处置(UC-PS-006 的收寄后服务处置决定;ADR-0332、ADR-0341)。上半是客户收寄后申请停止、等运营决定去向的运单
 * (去向五选一);下半是决定留下的待办事项(领域词「待人工处理项」):登记已办 / 办不了,并可按包裹读回各项结果。
 *
 * 写入口按授予收起(ADR-0315):处置决定与待办登记是两种分开授予的运营决定(ADR-0341 决定三)。
 * 摆不摆只是呈现,每个写口照旧由服务端判授予。取消先于收寄的入口在「取消运单」页,不在这里。
 *
 * 上下两份清单都已迁到 ADR-0144,各按游标翻页:上半的翻页条在队列下沿,下半的在待办清单之后;两处的计数都是整册积压,
 * 不随翻页变。两处都没有检索框与筛选条,读口收的检索词与筛选维不接,只翻页。「按包裹号查」是有界查找,不翻页。
 */
export function PostIntakeDispositionPage() {
  const operatorNames = useOperatorNames();
  const mayDecide = useMayMakeDecision(postIntakeDispositionDecision);
  const mayRegister = useMayMakeDecision(postIntakeManualItemDecision);

  const [selectedId, setSelectedId] = useTabViewState<string | null>('PostIntakeDispositionPage.selectedId', null);
  // 决定之后重取停在当前这一页(游标不动)。
  const { answer, pagination, retry } = useCatalogueCursor('shipment-request', {}, listPostIntakeDispositionRequests, 'listPostIntakeDispositionRequests');
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);
  const [destination, setDestination] = useState('');

  const body = answer?.kind === 'outcome' ? answer.body : null;
  const requests = body?.requests ?? [];
  const selected: PostIntakeDispositionRequestRow | null = requests.find((row) => requestKeyOf(row) === selectedId) ?? null;
  const viewState = requestQueueViewState(answer, retry, info, pastFirstPage(pagination));
  // 形成决定会让待办事项多出几项,下半部随之重读。
  const [itemsReloadKey, setItemsReloadKey] = useState(0);

  const decisions: ReviewDecisionOption<PostIntakeDirection>[] = mayDecide
    ? directionOptions.map((option) => {
        const blocked = directionBlockedReason(option.id, destination);
        return { id: option.id, label: option.label, variant: option.variant, disabled: blocked !== undefined, disabledReason: blocked };
      })
    : [];

  const onDecide = ({ itemId, decision, reason }: { itemId: string; decision: PostIntakeDirection; reason: string }) => {
    const row = requests.find((candidate) => requestKeyOf(candidate) === itemId);
    if (!row) return;
    const label = `处置:${directionLabel(decision)}`;
    setPending(true);
    setNote(null);
    void decidePostIntakeDisposition(decisionDraftOf(row, decision, reason, destination)).then((result) => {
      setPending(false);
      setNote(decisionNoteOf(label, result));
      if (result.kind === 'outcome') {
        if (decisionClearsRequest(result)) setSelectedId(null);
        setDestination('');
        retry();
        setItemsReloadKey((value) => value + 1);
      }
    });
  };

  const detailFields: DetailField[] | undefined = selected
    ? requestDetailRows(selected, operatorNames).map((r) => ({
        label: r.label,
        value: r.mono ? <ParcelNo parcelId={selected.parcelId} /> : r.title ? <span title={r.title}>{r.value}</span> : r.value,
      }))
    : undefined;

  return (
    <div className="flex flex-1 flex-col overflow-auto">
      {/* 决定成立后这一票离开队列、右栏随之清空,结果只能在队列外面说;不说,运营看不出刚才那一下成没成。 */}
      {!selected && note ? (
        <div className="px-4 pt-3">
          <NoteLine note={note} />
        </div>
      ) : null}
      <div className="flex min-h-[460px] flex-col">
        <ReviewFlowTemplate<PostIntakeDirection>
          title={info.title}
          description={`客户在货物收寄后申请停止运送的运单,在这里决定去向;系统办不了的事项列在下方待办事项。${body ? requestSummaryText(body) : ''}`}
          queueTitle="等待处置的运单"
          queue={requests.map((row) => {
            const line = requestQueueRowOf(row);
            return {
              id: line.id,
              title: line.title,
              subtitle: line.subtitle,
              status: <span className="shrink-0 type-caption text-idpxyz-textMuted">{line.statusText}</span>,
              meta: line.meta,
            };
          })}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectedId(id);
            setDestination('');
          }}
          detailTitle="处置这票货"
          detailFields={detailFields}
          detailExtra={
            <div className="flex flex-col gap-3">
              {mayDecide ? (
                <>
                  <Field label="新目的地" hint="选「改送」时填;其他去向不用填。">
                    <input
                      className={inputClass}
                      value={destination}
                      onChange={(event) => setDestination(event.target.value)}
                      placeholder="改送到哪里"
                    />
                  </Field>
                  <p className="type-body text-idpxyz-textMuted">
                    在下方写明处置理由后选择去向。决定会留下记录,之后要改去向,再做一次新的决定。
                  </p>
                </>
              ) : (
                <p className="type-body text-idpxyz-textMuted">只有获得「货物处置」权限的操作员能在这里做决定。</p>
              )}
              <NoteLine note={note} />
              {selected ? <TechnicalDetails rows={requestTechnicalRows(selected)} /> : null}
            </div>
          }
          decisions={decisions}
          decisionPending={pending}
          onDecide={onDecide}
          viewState={viewState}
        />
        {pagination && viewState.kind === 'ready' && <CursorPagerBar pagination={pagination} />}
      </div>
      <RedecideSection mayDecide={mayDecide} names={operatorNames} onDecided={() => setItemsReloadKey((value) => value + 1)} />
      <ManualItemsSection mayRegister={mayRegister} reloadKey={itemsReloadKey} />
    </div>
  );
}

type ChainLookup =
  | { kind: 'idle' }
  | { kind: 'reading' }
  | { kind: 'found'; parcelId: string; chain: PostIntakeDispositionChainEntry[]; completions: PostIntakeCompletionEntry[] }
  | { kind: 'empty'; display: string }
  | { kind: 'failed'; text: string };

/**
 * 改处置:一票做过决定就离开上面的队列,客户改主意(退运改回继续、拦截改成改送)时从这里按包裹号读出决定链,再做一次新的决定。
 * 新决定不回应哪份请求,服务端记成运营发起,取代链尾那一份;前一份留在链上。
 *
 * 现行处置是退运或终止服务的,货真退到、真终止或确认丢失后也在这里登记办完:决定不等于办成,登了包裹才到终局。
 */
function RedecideSection({ mayDecide, names, onDecided }: { mayDecide: boolean; names: OperatorNames; onDecided: () => void }) {
  const [input, setInput] = useState('');
  const [lookup, setLookup] = useState<ChainLookup>({ kind: 'idle' });
  const [direction, setDirection] = useState<PostIntakeDirection>('CONTINUE');
  const [destination, setDestination] = useState('');
  const [basis, setBasis] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);

  const read = async (display: string): Promise<ChainLookup> => {
    // 屏上的包裹号去了 DPCL- 前缀:原样问一次,空了再补前缀问一次。看不见与没决定过同样答空链,不区分。
    for (const candidate of parcelIdsOfDisplay(display)) {
      const answer = await findPostIntakeDispositionChain(candidate);
      if (answer.kind !== 'outcome') return { kind: 'failed', text: '这次没读到处置记录,稍后再查。' };
      if (answer.body.decisions.length > 0) {
        return { kind: 'found', parcelId: answer.body.parcelId, chain: answer.body.decisions, completions: answer.body.completions ?? [] };
      }
    }
    return { kind: 'empty', display };
  };

  const search = () => {
    const display = input.trim();
    if (display === '') return;
    setNote(null);
    setLookup({ kind: 'reading' });
    void read(display).then(setLookup);
  };

  const blocked = basis.trim() === '' ? '先写明为什么改。' : directionBlockedReason(direction, destination);
  const submit = () => {
    if (lookup.kind !== 'found' || blocked) return;
    const label = `改处置:${directionLabel(direction)}`;
    setSending(true);
    setNote(null);
    void decidePostIntakeDisposition(redecisionDraftOf(lookup.parcelId, lookup.chain, direction, basis, destination)).then(async (result) => {
      setSending(false);
      setNote(decisionNoteOf(label, result));
      if (result.kind === 'outcome') {
        setBasis('');
        setDestination('');
        setLookup(await read(lookup.parcelId));
        onDecided();
      }
    });
  };

  return (
    <div className="px-4 pb-4">
      <Section title="改处置与登记办完">
        <p className="mb-3 type-body text-idpxyz-textMuted">
          已经处置过的包裹不在上面的队列里。客户改了主意,按包裹号查出处置记录,再做一次新的决定;前一次的记录保留,新决定取代它。
          退运已退到、服务已终止或货已丢失的,也从这里查出来登记办完。
        </p>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <div className="w-[260px]">
            <Field label="包裹号">
              <input className={inputClass} value={input} onChange={(event) => setInput(event.target.value)} placeholder="包裹号" />
            </Field>
          </div>
          <Button variant="secondary" disabled={lookup.kind === 'reading'} onClick={search}>
            查处置记录
          </Button>
        </div>
        {lookup.kind === 'reading' ? <p className="type-body text-idpxyz-textMuted">正在读…</p> : null}
        {lookup.kind === 'failed' ? <p className="type-body text-idpxyz-textMuted">{lookup.text}</p> : null}
        {lookup.kind === 'empty' ? (
          <p className="type-body text-idpxyz-textMuted">
            {lookup.display} 没有处置记录(或不在你看得见的客户里)。还没处置过的在上面的队列里定。
          </p>
        ) : null}
        {lookup.kind === 'found' ? (
          <div className="flex flex-col gap-3">
            <ol className="flex flex-col gap-1 type-body">
              {lookup.chain.map((entry, index) => (
                <li key={entry.version} className={index === lookup.chain.length - 1 ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}>
                  {chainEntryLineOf(entry, names)}
                  {index === lookup.chain.length - 1 ? '(现行)' : '(已被取代)'}
                </li>
              ))}
            </ol>
            {lookup.completions.length > 0 ? (
              <ul className="flex flex-col gap-1 type-body text-idpxyz-text">
                {lookup.completions.map((entry) => (
                  <li key={`${entry.outcome}#${entry.registeredAt}`}>{completionLineOf(entry, names)}</li>
                ))}
              </ul>
            ) : null}
            {mayDecide ? (
              <CompletionForm
                key={`${lookup.parcelId}#${lookup.chain.length}`}
                parcelId={lookup.parcelId}
                chain={lookup.chain}
                onRegistered={async () => setLookup(await read(lookup.parcelId))}
              />
            ) : null}
            {mayDecide ? (
              <div className="flex max-w-[560px] flex-col gap-2">
                <Field label="改成">
                  <select className={inputClass} value={direction} onChange={(event) => setDirection(event.target.value as PostIntakeDirection)}>
                    {directionOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </Field>
                {direction === 'REDIRECT' ? (
                  <Field label="新目的地" required>
                    <input className={inputClass} value={destination} onChange={(event) => setDestination(event.target.value)} placeholder="改送到哪里" />
                  </Field>
                ) : null}
                <Field label="为什么改" required>
                  <textarea className={inputClass} rows={2} value={basis} onChange={(event) => setBasis(event.target.value)} placeholder="写明客户的新指令或运营的依据,随决定留痕。" />
                </Field>
                <div className="flex items-center gap-3">
                  <Button variant="default" disabled={sending || blocked !== undefined} onClick={submit}>
                    {sending ? '提交中…' : '做新的决定'}
                  </Button>
                  {blocked ? <span className="type-caption text-idpxyz-textMuted">{blocked}</span> : null}
                </div>
              </div>
            ) : (
              <p className="type-body text-idpxyz-textMuted">只有获得「货物处置」权限的操作员能改处置。</p>
            )}
          </div>
        ) : null}
        <NoteLine note={note} />
      </Section>
    </div>
  );
}

/** 登记处置办完了;现行处置是继续、拦截、改送时没有收尾可登,整块不出。 */
function CompletionForm({
  parcelId,
  chain,
  onRegistered,
}: {
  parcelId: string;
  chain: PostIntakeDispositionChainEntry[];
  onRegistered: () => Promise<void>;
}) {
  const options = completionOptionsOf(chain);
  const [outcome, setOutcome] = useState<PostIntakeCompletionOutcomeKind | undefined>(options[0]?.id);
  const [evidence, setEvidence] = useState('');
  const [occurredAt, setOccurredAt] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);
  if (outcome === undefined) return null;
  const instant = localInputToInstant(occurredAt);
  const blocked = completionBlockedReason(evidence, instant);
  const submit = () => {
    if (blocked || instant === null) return;
    setSending(true);
    setNote(null);
    void completePostIntakeDisposition(completionDraftOf(parcelId, chain, outcome, evidence, instant)).then(async (result) => {
      setSending(false);
      setNote(completionNoteOf(result));
      if (result.kind === 'outcome') await onRegistered();
    });
  };
  return (
    <div className="flex max-w-[560px] flex-col gap-2 rounded border border-idpxyz-border p-3">
      <Field label="登记办完" required>
        <select className={inputClass} value={outcome} onChange={(event) => setOutcome(event.target.value as PostIntakeCompletionOutcomeKind)}>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="凭哪份原件" required hint="退件签收单、销毁证明、承运方的丢失确认等的编号;原件登错了,换成对的再登一次就是更正。">
        <input className={inputClass} value={evidence} onChange={(event) => setEvidence(event.target.value)} />
      </Field>
      <Field label="哪天办完的" required>
        <input type="datetime-local" className={inputClass} value={occurredAt} onChange={(event) => setOccurredAt(event.target.value)} />
      </Field>
      <div className="flex items-center gap-3">
        <Button variant="default" disabled={sending || blocked !== undefined} onClick={submit}>
          {sending ? '提交中…' : '登记办完'}
        </Button>
        {blocked ? <span className="type-caption text-idpxyz-textMuted">{blocked}</span> : null}
      </div>
      <NoteLine note={note} />
    </div>
  );
}

function ManualItemsSection({ mayRegister, reloadKey }: { mayRegister: boolean; reloadKey: number }) {
  const [localReload, setLocalReload] = useState(0);
  const [parcelInput, setParcelInput] = useState('');
  const [parcel, setParcel] = useState<string | undefined>(undefined);
  const pendingItems = useCatalogueCursor('shipment-request', {}, listPostIntakeManualItems, 'listPostIntakeManualItems');
  const [readback, setReadback] = useState<ApiResult<PostIntakeManualItemsResponseBody> | null>(null);
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('ManualItemsSection.selectedKey', null);
  const [outcome, setOutcome] = useState<ManualItemOutcome>('HANDLED');
  const [noteText, setNoteText] = useState('');
  const [node, setNode] = useState('');
  const [nodeBlocked, setNodeBlocked] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);
  const nodeNames = useNodeNames();
  const nodeLabel = (code: string) => placeLabel(nodeNames, code);

  useEffect(() => {
    if (parcel === undefined) return;
    let cancelled = false;
    setReadback(null);
    void findPostIntakeManualItemsOfParcel(parcel).then((result) => {
      if (!cancelled) setReadback(result);
    });
    return () => {
      cancelled = true;
    };
  }, [parcel, reloadKey, localReload]);

  // 上半形成决定、本节登记了结果,待登记清单都重取当前这一页(游标不动);首次挂载由 useCatalogueCursor 自己取,这里只认变化。
  const seenReloads = useRef({ reloadKey, localReload });
  useEffect(() => {
    if (seenReloads.current.reloadKey === reloadKey && seenReloads.current.localReload === localReload) return;
    seenReloads.current = { reloadKey, localReload };
    pendingItems.retry();
  }, [reloadKey, localReload]);

  const answer = parcel === undefined ? pendingItems.answer : readback;
  const pagination = parcel === undefined ? pendingItems.pagination : undefined;
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const items: PostIntakeManualItemRow[] = body?.items ?? [];
  const selected = items.find((item) => manualItemKeyOf(item) === selectedKey) ?? null;
  const nodeChoice = selected ? manualNodeChoiceOf(selected, nodeLabel) : null;
  // 换一项就要重选网点:两件货多半不在同一个地方。
  useEffect(() => {
    setNode('');
    setNodeBlocked(null);
  }, [selectedKey]);

  const register = () => {
    if (!selected) return;
    const nodeReason = manualNodeBlockedReason(nodeChoice, outcome, node);
    setNodeBlocked(nodeReason ?? null);
    const reason = manualResultBlockedReason(noteText);
    setBlocked(reason ?? null);
    if (reason || nodeReason) return;
    const label = `登记${outcome === 'HANDLED' ? '已办' : '办不了'}`;
    setSending(true);
    setNote(null);
    void registerPostIntakeManualItemResult(manualResultDraftOf(selected, outcome, noteText, node)).then((result) => {
      setSending(false);
      setNote(manualResultNoteOf(label, result));
      if (result.kind === 'outcome' || (result.kind === 'callerProblem' && result.status === 409)) {
        // 网点核不过去的没有登成:说明留着,改了网点还要用。
        if (result.kind === 'outcome' || (result.code !== 'GOODS_ELSEWHERE' && result.code !== 'NODE_NOT_STATED')) setNoteText('');
        setLocalReload((value) => value + 1);
      }
    });
  };

  return (
    <div className="px-4 pb-6">
      <Section title="待办事项">
        <p className="mb-3 type-body text-idpxyz-textMuted">
          处置决定里要人去办的事(扣件、安排退运等),办完后在这里登记「已办」或「办不了」。办不了也要登记,这票货仍归当前网点看管。
          之后又做过新决定的事项不会消失,办之前先看最新一次决定怎么说。
        </p>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <div className="w-[260px]">
            <Field label="按包裹号查">
              <input className={inputClass} value={parcelInput} onChange={(event) => setParcelInput(event.target.value)} placeholder="包裹号" />
            </Field>
          </div>
          <Button
            variant="secondary"
            onClick={() => {
              setParcel(parcelInput.trim() || undefined);
              setSelectedKey(null);
            }}
          >
            查询
          </Button>
          {parcel && (
            <Button
              variant="ghost"
              onClick={() => {
                setParcelInput('');
                setParcel(undefined);
                setSelectedKey(null);
              }}
            >
              回到全部待办
            </Button>
          )}
        </div>
        {!answer && <p className="type-body text-idpxyz-textMuted">读取中…</p>}
        {answer && answer.kind !== 'outcome' && (
          <div className="type-body text-idpxyz-textMuted">
            待办事项这次没有读到,不代表没有待办。请稍后刷新。
            {answer.kind === 'callerProblem' && answer.detail !== undefined ? ` ${answer.detail}` : null}
            <TechnicalDetails
              rows={
                answer.kind === 'callerProblem' || answer.kind === 'noAnswer'
                  ? [
                      { label: 'HTTP 状态', value: String(answer.status) },
                      { label: '问题码', value: answer.code },
                    ]
                  : [{ label: '原因', value: answer.kind === 'transport' ? answer.message : answer.kind }]
              }
            />
          </div>
        )}
        {body && <p className="mb-2 type-body text-idpxyz-text">{manualSummaryText(body, parcel)}</p>}
        {body && items.length === 0 && (
          <p className="type-body text-idpxyz-textMuted">
            {parcel ? manualItemsEmptyState.readback : pastFirstPage(pagination) ? manualItemsEmptyState.pastFirstPage : manualItemsEmptyState.pending}
          </p>
        )}
        <ul className="flex flex-col gap-2">
          {items.map((item) => {
            const line = manualItemLineOf(item);
            const active = line.id === selectedKey;
            return (
              <li key={line.id} className={`rounded border p-3 ${active ? 'border-idpxyz-accent' : 'border-idpxyz-border'}`}>
                {/* 号码签自带复制按钮,放在行按钮外面:按钮套按钮是无效 HTML,点复制也会顺带选中这一行。 */}
                <div className="flex flex-wrap items-baseline gap-x-2 type-body">
                  <ParcelNo parcelId={line.parcelId} className="text-idpxyz-textBright" />
                  <button type="button" className="text-left text-idpxyz-text" onClick={() => setSelectedKey(line.id)}>
                    {line.task}
                  </button>
                </div>
                <button type="button" className="block w-full text-left" onClick={() => setSelectedKey(line.id)}>
                  <div className="type-caption text-idpxyz-textMuted">
                    {line.decisionText} · {line.decidedAt}
                  </div>
                  <div className="type-caption text-idpxyz-text">{whereaboutsText(item, nodeLabel)}</div>
                  {line.superseded && <div className="type-caption text-idpxyz-accent">{line.supersededText}</div>}
                  <div className="type-caption text-idpxyz-textMuted" title={line.resultTitle || undefined}>{line.resultText ? `结果:${line.resultText}` : '还没登记结果'}</div>
                </button>
                {active && <TechnicalDetails rows={line.technical} />}
                {active && !item.result && (
                  mayRegister ? (
                    <div className="mt-3 flex flex-col gap-2">
                      <Field label="办得怎么样" required>
                        <select className={inputClass} value={outcome} onChange={(event) => setOutcome(event.target.value as ManualItemOutcome)}>
                          {manualOutcomeOptions.map((option) => (
                            <option key={option.id} value={option.id}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </Field>
                      {outcome === 'HANDLED' && nodeChoice && (
                        <Field label={nodeChoice.label} required error={nodeBlocked ?? undefined} hint={nodeChoice.blocked ?? (nodeChoice.unknown ? '网点作业没有这件货的记录,系统核不了,按你填的网点编码记。' : '只列货在的网点;货不在你那里就登「办不了」。')}>
                          {nodeChoice.unknown ? (
                            <input className={inputClass} value={node} onChange={(event) => setNode(event.target.value)} placeholder="网点编码" />
                          ) : (
                            <select className={inputClass} value={node} disabled={nodeChoice.options.length === 0} onChange={(event) => setNode(event.target.value)}>
                              <option value="">请选择</option>
                              {nodeChoice.options.map((code) => (
                                <option key={code} value={code}>
                                  {nodeLabel(code)}
                                </option>
                              ))}
                            </select>
                          )}
                        </Field>
                      )}
                      <Field label="说明" required error={blocked ?? undefined} hint="做了什么,或为什么办不了。">
                        <textarea className={inputClass} rows={3} value={noteText} onChange={(event) => setNoteText(event.target.value)} />
                      </Field>
                      <div>
                        <Button variant="default" disabled={sending} onClick={register}>
                          登记结果
                        </Button>
                        {sending && <span className="ml-2 type-caption text-idpxyz-textMuted">提交中…</span>}
                      </div>
                    </div>
                  ) : (
                    <p className="mt-2 type-body text-idpxyz-textMuted">只有获得「待办登记」权限的操作员能登记结果。</p>
                  )
                )}
              </li>
            );
          })}
        </ul>
        {pagination && (
          <div className="mt-2">
            <CursorPager pagination={pagination} />
          </div>
        )}
        <div className="mt-2">
          <NoteLine note={note} />
        </div>
      </Section>
    </div>
  );
}
