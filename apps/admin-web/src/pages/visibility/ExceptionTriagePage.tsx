import { ViewTabs } from '../../templates/ViewTabs';
import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useState } from 'react';
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from '@idpxyz/ui-primitives';
import { FilePlus2 } from 'lucide-react';
import { primaryActionClass } from '../../components/primary-action';
import { parcelIdsOfDisplay } from '../shipment-request/ref-no';
import { listVisibilityCatalogues, visibilityCatalogueConditions } from './catalogue-api';
import {
  signalRecordBlockedReason,
  signalRecordChoicesOf,
  signalRecordDraftOf,
  signalRecordOutcomeText,
  operatorRecordFactsOf,
  type SignalRecordChoice,
} from './signal-record';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { confirmDialogFooter } from '../../components/confirm-dialog-footer';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { exceptionSignalRecordDecision, signalEpisodeEndDecision } from '../operator-grants';
import { useMayMakeDecision } from '../use-operator-grants';
import { Field, inputClass } from '../shipment-request/controls';
import { commandNoteOf, type OperatorNote } from '../shipment-request/words';
import {
  releaseBasisBlockedReason,
  signalEpisodeEndConfirmText,
  signalEpisodeEndDraftOf,
  signalEpisodeEndOutcomeText,
} from './signal-episode-end';
import {
  WorkbenchPageTemplate,
  toggleWorkbenchSort,
  useAddressKeyword,
  type WorkbenchChip,
  type WorkbenchColumn,
  type WorkbenchSort,
} from '../../templates';
import { moduleInfoById } from '../../navigation';
import { StatusPill } from '../../components/StatusPill';
import type { TechnicalRow } from '../../components/TechnicalDetails';
import { labelFor } from '../../vocabulary/status';
import { objectNouns } from '../../vocabulary/objects';
import { formatInstant } from '../moment';
import { matchesSearch } from '../party/list-order';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import {
  endSignalEpisode,
  listExceptionTriageRecords,
  recordExceptionSignal,
  type ExceptionSignalRecordResponseBody,
  type DispositionRequestRecord,
  type ExceptionTriageConditions,
  type SignalEpisodeRecord,
} from './case-api';
import { dispositionJudgmentCodes, handlerLabel, triageOutcomeCodes } from './case-presentation';
import { caseNumberName } from './document-number';
import { DocumentNumberCell } from './DocumentNumberCell';
import { ExceptionDetailPanel, RowStatusPill } from './ExceptionDetailPanel';
import { awaitingJudgmentLabel, dispositionStatus, episodeStatus, untriagedLabel } from './exception-list';
import { exceptionViewState } from './exception-view-state';
import {
  allStatuses,
  awaitingJudgmentOnPage,
  defaultEpisodeSort,
  defaultRequestSort,
  dispositionRequestConditions,
  episodeOnPage,
  requestOnPage,
  signalEpisodeConditions,
  supersededOnPage,
  untriagedOnPage,
} from './list-conditions';
import { PageOnlySearch } from './page-only';
import { sourceContextLabels } from './presentation';

// 页面标题与主责出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['exception-triage'];

// 异常处理（visibility-exception「异常识别、分诊与分级」与处置协调），对 GET /exception-triage-records 两本册取数，
// 改版换成两签工作台：「异常信号」是进来的信号连同分诊结论，「处置请求」是案件发给各环节的处置。
//
// 改版前信号签是复核模板，四个分诊决定按钮全部禁用（分诊决定的命令端点未建）。一排永远点不动的按钮对运营只是噪音，
// 改成右栏一句话说清楚「分诊按规则自动做，这里查看」；端点建成后再把决定区接回来。
// 信号类型、可信度、处置动作是租户登记的开放引用，经词典分册取参考译法，查不到的码原样显示；规则、因果条件、事实依据、
// 各种编号进右栏「技术详情」。处置请求以所属案件的案件号（单据号，ADR-0355 决定十一）指认案件，案件内部标识进技术详情。
//
// 两本册已迁到 ADR-0144，各按游标翻页（工具条右端）。检索词、分诊结论（outcome）与处置答复（judgment）的胶囊、表头的先后下推
// （list-conditions 的 signalEpisodeConditions 与 dispositionRequestConditions）。读口不认的派生状态（待分诊、等对方答复、已替代）
// 留成只筛本页的胶囊；读口检索只认码与编号，码的中文词（异常类型、处置动作、交给哪个环节）留一个只筛本页的小框。胶囊不带计数、
// 命令头不摆指标——一页里数出来的不是各状态的总数。

const episodeKindScope = 'exception-signal';
const confidenceScope = 'signal-confidence';
const actionScope = 'disposition-action';
const judgmentScope = 'disposition-judgment';
// 存量发作期的因果条件（VE 迁移 0029 回填的那一格）：不是一个真条件，不进技术详情。
const recordedBeforeCauses = 'RECORDED_BEFORE_CAUSAL_CONDITION';

/** 胶囊一格；只筛本页的那几格词尾写明，不让人当成整册的筛选。 */
function chip(id: string, label: string, active: string, setActive: (id: string) => void): WorkbenchChip {
  return { id, label, active: active === id, onClick: () => setActive(active === id ? allStatuses : id) };
}

function pageOnlyLabel(word: string): string {
  return `${word} · 只筛本页`;
}

// —— 异常信号签 ——

const loadEpisodes = (conditions: ExceptionTriageConditions<'signal-episode'>, after: string | null) =>
  listExceptionTriageRecords(conditions, after);

const episodeColumns: WorkbenchColumn<SignalEpisodeRecord>[] = [
  {
    key: 'parcel',
    header: objectNouns.parcelNumber,
    sortKey: 'parcel',
    render: (row) => (
      <span className="truncate font-mono font-medium text-[color:var(--ds-text-link-hover)]" title={row.parcel}>
        {row.parcel}
      </span>
    ),
  },
  { key: 'kind', header: objectNouns.exception, render: (row) => <StatusPill code={row.kind} scope={episodeKindScope} /> },
  { key: 'status', header: '分诊', render: (row) => <RowStatusPill status={episodeStatus(row)} /> },
  {
    key: 'started',
    header: '发生时间',
    sortKey: 'started',
    render: (row) => (
      <time className="font-mono text-idpxyz-breadcrumb" dateTime={row.startedAt}>
        {formatInstant(row.startedAt)}
      </time>
    ),
  },
  {
    key: 'last-hit',
    header: '最近一次',
    sortKey: 'last-hit',
    hideWhenDetailOpen: true,
    render: (row) => (
      <span className="text-idpxyz-breadcrumb">
        <time className="font-mono" dateTime={row.lastHitAt}>
          {formatInstant(row.lastHitAt)}
        </time>
        {row.hits > 1 ? ` · 共 ${row.hits} 次` : ''}
      </span>
    ),
  },
];

function episodeTechnical(episode: SignalEpisodeRecord): TechnicalRow[] {
  return [
    { label: '信号编号', value: episode.episodeId },
    { label: '包裹标识', value: episode.parcel },
    { label: '异常类型码', value: episode.kind },
    { label: '可信度码', value: episode.confidence },
    { label: '识别规则', value: episode.rule },
    { label: '因果条件', value: episode.causalCondition === recordedBeforeCauses ? '' : episode.causalCondition },
    ...episode.factBasis.map((basis) => ({
      label: `${sourceContextLabels[basis.source] ?? basis.source}事实`,
      value: `${basis.fact} @ ${basis.version}${basis.judgement ? ` · 判断 ${basis.judgement}` : ''}`,
    })),
    { label: '上一次信号', value: episode.priorEpisode ?? '' },
    { label: '结束依据', value: episode.releaseBasis ?? '' },
    { label: '结束人', value: episode.endedBy ?? '' },
    { label: '分诊规则', value: episode.triage?.rule ?? '' },
    { label: '分诊结果码', value: episode.triage?.outcome ?? '' },
  ];
}

/**
 * 结束这条信号：写明解除依据，确认后提交。只在信号还在发生、且操作者持有这一种运营决定时摆；摆不摆只是呈现，写口照旧由
 * 服务端判授予。结束不能撤回，所以按下之后再拦一道确认。
 */
function EndEpisodeAction({ episode, onEnded }: { episode: SignalEpisodeRecord; onEnded: () => void }) {
  const mayEnd = useMayMakeDecision(signalEpisodeEndDecision);
  const [basis, setBasis] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);
  const kindLabel = labelFor(episode.kind, episodeKindScope);

  const submit = () => {
    setConfirming(false);
    setPending(true);
    setNote(null);
    void endSignalEpisode(signalEpisodeEndDraftOf(episode, basis)).then((answer) => {
      setPending(false);
      setNote(commandNoteOf('结束这条信号', answer, signalEpisodeEndOutcomeText, (body) => body.outcome));
      if (answer.kind === 'outcome') {
        setBasis('');
        onEnded();
      }
    });
  };

  return (
    <div className="space-y-2">
      {episode.endedAt ? null : mayEnd ? (
        <>
          <Field label="解除依据" hint="凭什么说这条信号已经过去，例如放行结果的编号、复核结论。结束后同一原因再出现会另开一条信号。">
            <input
              className={inputClass}
              value={basis}
              onChange={(event) => {
                setBasis(event.target.value);
                setBlocked(null);
              }}
              placeholder="依据的编号或一句话结论"
            />
          </Field>
          {blocked ? <p className="type-caption text-idpxyz-text">{blocked}</p> : null}
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => {
              const reason = releaseBasisBlockedReason(basis);
              setBlocked(reason ?? null);
              if (!reason) setConfirming(true);
            }}
          >
            {pending ? '正在提交…' : '结束这条信号'}
          </Button>
        </>
      ) : (
        <p>只有获得「结束异常信号」权限的操作员能结束这条信号。</p>
      )}
      {note ? (
        <div className={note.tone === 'outcome' ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}>
          {note.text}
          <TechnicalDetails rows={note.technical} />
        </div>
      ) : null}
      <ConfirmDialog
        renderFooter={confirmDialogFooter}
        open={confirming}
        tone="danger"
        title="结束这条信号"
        message={signalEpisodeEndConfirmText(episode.parcel, kindLabel, basis)}
        confirmLabel="确认结束"
        cancelLabel="先不结束"
        onConfirm={submit}
        onCancel={() => setConfirming(false)}
      />
    </div>
  );
}

function EpisodeDetail({ episode, onClose, onChanged }: { episode: SignalEpisodeRecord; onClose: () => void; onChanged: () => void }) {
  const status = episodeStatus(episode);
  const operatorNames = useOperatorNames();
  return (
    <ExceptionDetailPanel
      ariaLabel={`${objectNouns.exception} ${episode.parcel}`}
      title={episode.parcel}
      status={status}
      subtitle={`${labelFor(episode.kind, episodeKindScope)} · 开始于 ${formatInstant(episode.startedAt)}`}
      facts={[
        { label: '可信度', value: labelFor(episode.confidence, confidenceScope) },
        { label: '发生次数', value: `${episode.hits} 次` },
        { label: '最近一次', value: formatInstant(episode.lastHitAt) },
        { label: '是否还在发生', value: episode.endedAt ? `已于 ${formatInstant(episode.endedAt)} 结束` : '仍在发生' },
        { label: '分诊时间', value: episode.triage ? formatInstant(episode.triage.triagedAt) : '还没有分诊' },
        ...operatorRecordFactsOf(episode.factBasis, operatorNames),
      ]}
      technical={episodeTechnical(episode)}
      onClose={onClose}
    >
      <p>
        {episode.triage ? `分诊结论：${status.label}。` : '这条信号还没有分诊结论。'}
        信号按「设置 · 追踪规则」里的分诊规则自动分诊，管理台里不能改分诊结论；复核过、确认这段影响已经过去的信号，可以在下面结束它。
      </p>
      {episode.factBasis.length === 0 ? <p>这条信号记录得较早，当时没有保存它依据的业务事实。</p> : null}
      <EndEpisodeAction key={episode.episodeId} episode={episode} onEnded={onChanged} />
    </ExceptionDetailPanel>
  );
}

/**
 * 从哪一个包裹标识登进去：屏上的包裹号多半去了 `DPCL-` 前缀，先试补回前缀的那一个，再试原样的；认不出包裹的那一格什么也
 * 不记，换一个再问是安全的。
 */
async function recordForDisplay(display: string, choice: SignalRecordChoice, original: string, account: string) {
  const candidates = parcelIdsOfDisplay(display.trim()).reverse();
  let answer = await recordExceptionSignal(signalRecordDraftOf(candidates[0], { parcel: display, choice, original, account }));
  for (const candidate of candidates.slice(1)) {
    if (answer.kind !== 'outcome' || answer.body.outcome !== 'PARCEL_NOT_TRACKED') break;
    answer = await recordExceptionSignal(signalRecordDraftOf(candidate, { parcel: display, choice, original, account }));
  }
  return answer;
}

/**
 * 登记异常：承运商来电说派送失败、海关发了扣货通知、客户投诉破损——这些今天没有来源自动形成信号，照原件登进来，与自动形成的
 * 信号走同一个分诊。类型只能选租户分诊规则里登过的那几对，选项上写着会怎么分诊。
 */
function SignalRecordDialog({ open, onOpenChange, onRecorded }: { open: boolean; onOpenChange: (open: boolean) => void; onRecorded: () => void }) {
  const [choices, setChoices] = useState<SignalRecordChoice[] | null>(null);
  const [parcel, setParcel] = useState('');
  const [choiceId, setChoiceId] = useState('');
  const [original, setOriginal] = useState('');
  const [account, setAccount] = useState('');
  const [blocked, setBlocked] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<OperatorNote | null>(null);

  useEffect(() => {
    if (!open || choices !== null) return;
    void listVisibilityCatalogues(visibilityCatalogueConditions('TRIAGE_RULE')).then((answer) =>
      setChoices(answer.kind === 'outcome' ? signalRecordChoicesOf(answer.body.catalogues, new Date()) : []),
    );
  }, [open, choices]);

  const choice = choices?.find((candidate) => candidate.id === choiceId);
  const submit = () => {
    const reason = signalRecordBlockedReason({ parcel, choice, original, account });
    setBlocked(reason ?? null);
    if (reason || !choice) return;
    setPending(true);
    setNote(null);
    void recordForDisplay(parcel, choice, original, account).then((answer) => {
      setPending(false);
      setNote(commandNoteOf('登记异常', answer, signalRecordOutcomeText, (body: ExceptionSignalRecordResponseBody) => body.outcome));
      if (answer.kind === 'outcome' && (answer.body.outcome === 'SIGNAL_RECORDED' || answer.body.outcome === 'HIT_RECORDED')) {
        setOriginal('');
        setAccount('');
        onRecorded();
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" className="max-h-[90vh] overflow-y-auto">
        <DialogHeader className="items-start">
          <div>
            <DialogTitle>登记异常</DialogTitle>
            <DialogDescription className="mt-1">
              承运商通知派送失败、海关发来扣货通知、客户投诉破损这类事，照原件登进来。登记后与系统识别的信号走同一个分诊：按规则自动立案的会出现在「异常案件」，要人工复核的留在下面的列表里。
            </DialogDescription>
          </div>
        </DialogHeader>
        <DialogBody className="type-body leading-5 text-idpxyz-text space-y-3">
          <Field label={objectNouns.parcelNumber}>
            <input className={inputClass} value={parcel} onChange={(event) => setParcel(event.target.value)} placeholder="运单详情或面单上的包裹号" />
          </Field>
          <Field label="异常类型" hint="只列「设置 · 追踪规则」分诊规则里登过的类型；要登别的类型，先在那里加一条分诊规则。">
            {choices === null ? (
              <p>正在读分诊规则…</p>
            ) : choices.length === 0 ? (
              <p>现在没有生效的分诊规则，登进来也没人接；先到「设置 · 追踪规则」登分诊规则。</p>
            ) : (
              <select className={inputClass} value={choiceId} onChange={(event) => setChoiceId(event.target.value)}>
                <option value="">请选择</option>
                {choices.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="所凭原件" hint="承运商通知、客户工单或海关通知的编号。同一份原件登两次只记一次，不会重复立案。">
            <input className={inputClass} value={original} onChange={(event) => setOriginal(event.target.value)} placeholder="例如 工单号、通知编号" />
          </Field>
          <Field label="经过" hint="谁、什么时候、说了什么。这句话会留在信号的依据里，处理案件的人看得到。">
            <textarea className={inputClass} rows={3} value={account} onChange={(event) => setAccount(event.target.value)} />
          </Field>
          {blocked ? <p className="type-caption text-idpxyz-text">{blocked}</p> : null}
          {note ? (
            <div className={note.tone === 'outcome' ? 'text-idpxyz-text' : 'text-idpxyz-textMuted'}>
              {note.text}
              <TechnicalDetails rows={note.technical} />
            </div>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button type="button" disabled={pending || !choices?.length} onClick={submit}>
            {pending ? '正在登记…' : '登记'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SignalEpisodesWorkbench() {
  const mayRecord = useMayMakeDecision(exceptionSignalRecordDecision);
  const [recording, setRecording] = useState(false);
  const [search, setSearch] = useAddressKeyword();
  const [refine, setRefine] = useTabViewState('SignalEpisodesWorkbench.refine', '');
  const [status, setStatus] = useTabViewState<string>('SignalEpisodesWorkbench.status', allStatuses);
  const [sort, setSort] = useTabViewState<WorkbenchSort>('SignalEpisodesWorkbench.sort', defaultEpisodeSort);
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('SignalEpisodesWorkbench.selectedKey', null);
  const conditions = signalEpisodeConditions(useSettledKeyword(search), status, sort);
  const { answer, pagination, retry } = useCatalogueCursor('visibility', conditions, loadEpisodes, 'loadEpisodes');
  const rows = answer?.kind === 'outcome' ? answer.body.episodes : [];
  const visible = rows.filter(
    (row) => episodeOnPage(row, status) && matchesSearch(refine, [labelFor(row.kind, episodeKindScope)]),
  );
  const statusChips: WorkbenchChip[] = [
    chip(allStatuses, '全部', status, setStatus),
    ...triageOutcomeCodes.map((code) => chip(code, labelFor(code), status, setStatus)),
    chip(untriagedOnPage, pageOnlyLabel(untriagedLabel), status, setStatus),
  ];

  return (
    <WorkbenchPageTemplate<SignalEpisodeRecord>
      title={info.title}
      subtitle="运输、清关、派送中识别出的异常信号与人工登记的异常，以及每条的分诊结论。待分诊的信号行首亮灯。"
      primaryAction={
        mayRecord ? (
          <>
            <Button size="sm" className={`${primaryActionClass} h-7 gap-1.5 type-body`} onClick={() => setRecording(true)}>
              <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
              登记异常
            </Button>
            <SignalRecordDialog open={recording} onOpenChange={setRecording} onRecorded={retry} />
          </>
        ) : null
      }
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: setSearch, placeholder: '搜包裹号、信号编号…' }}
      statusChips={statusChips}
      extraFilters={<PageOnlySearch value={refine} onChange={setRefine} subject="异常类型" />}
      pagination={pagination}
      columns={episodeColumns}
      rows={visible}
      rowKey={(row) => row.episodeId}
      selectedKey={selectedKey}
      onSelect={setSelectedKey}
      rowAttention={(row) => !row.triage}
      sort={sort}
      onSort={(key) => setSort(toggleWorkbenchSort(sort, key))}
      noMatchText={
        rows.length > 0 ? '这一页上没有匹配的异常信号；只筛本页的条件不看其余几页，翻页看看' : '当前筛选条件下没有匹配的异常信号'
      }
      onClearFilters={() => {
        setSearch('');
        setRefine('');
        setStatus(allStatuses);
      }}
      renderDetail={(key) => {
        const episode = visible.find((row) => row.episodeId === key);
        return episode ? <EpisodeDetail episode={episode} onClose={() => setSelectedKey(null)} onChanged={retry} /> : null;
      }}
      viewState={exceptionViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /exception-triage-records?registry=signal-episode',
        subject: '异常信号',
        emptyTitle: '还没有异常信号',
        emptyDescription:
          '系统识别出的异常（改单分叉、出发前放行检查拦下）与操作员照原件登记的异常（派送失败、海关扣货、客户投诉）会出现在这里，并按规则分诊。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

// —— 处置请求签 ——

const loadRequests = (conditions: ExceptionTriageConditions<'disposition-request'>, after: string | null) =>
  listExceptionTriageRecords(conditions, after);

/** 处置请求所属的案件：有案件号显案件号；案件没有号照旧显案件内部标识。 */
function caseReference(request: DispositionRequestRecord) {
  return <DocumentNumberCell documentNumber={request.caseDocumentNumber} internal={request.caseId} />;
}

const requestColumns: WorkbenchColumn<DispositionRequestRecord>[] = [
  {
    key: 'action',
    header: '处置',
    render: (row) => <span className="truncate font-medium text-idpxyz-textBright">{labelFor(row.action, actionScope)}</span>,
  },
  { key: 'case', header: caseNumberName, render: caseReference },
  { key: 'handler', header: '交给', render: (row) => handlerLabel(row.targetContext) },
  { key: 'status', header: objectNouns.status, render: (row) => <RowStatusPill status={dispositionStatus(row)} /> },
  {
    key: 'sent',
    header: '发出时间',
    sortKey: 'sent',
    render: (row) => (
      <time className="font-mono text-idpxyz-breadcrumb" dateTime={row.sentAt}>
        {formatInstant(row.sentAt)}
      </time>
    ),
  },
  {
    key: 'cancellation',
    header: '取消',
    hideWhenDetailOpen: true,
    render: (row) => (row.cancellation ? <StatusPill code={row.cancellation} /> : <span className="text-idpxyz-breadcrumb">—</span>),
  },
];

function RequestDetail({ request, onClose }: { request: DispositionRequestRecord; onClose: () => void }) {
  return (
    <ExceptionDetailPanel
      ariaLabel={`处置请求 ${request.requestId}`}
      title={labelFor(request.action, actionScope)}
      status={dispositionStatus(request)}
      subtitle={`交给${handlerLabel(request.targetContext)} · 发出于 ${formatInstant(request.sentAt)}`}
      facts={[
        { label: caseNumberName, value: caseReference(request) },
        { label: '交给', value: handlerLabel(request.targetContext) },
        { label: '第几版', value: `第 ${request.intentVersion} 版` },
        { label: '对方答复时间', value: request.judgedAt ? formatInstant(request.judgedAt) : '还没有答复' },
        { label: '答复期限', value: request.acceptanceWindow ? formatInstant(request.acceptanceWindow) : '未设定' },
        { label: '取消', value: request.cancellation ? labelFor(request.cancellation) : '没有取消' },
      ]}
      technical={[
        { label: '请求编号', value: request.requestId },
        { label: '案件内部标识', value: request.caseId },
        { label: '处置动作码', value: request.action },
        { label: '处置范围', value: request.scope },
        { label: '原因', value: request.reason },
        { label: '证据', value: request.evidence },
        { label: '答复码', value: request.judgment ?? '' },
        { label: '取消答复码', value: request.cancellation ?? '' },
        { label: '被替代为', value: request.supersededBy ?? '' },
      ]}
      onClose={onClose}
    >
      {request.supersededBy ? <p>这项处置已经被新的一版替代，原请求保留在这里备查。</p> : null}
      <p>对方答复的是接不接这项处置；实际办成没有，由接手的环节按实际情况回报，在运单的物流动态里看。</p>
    </ExceptionDetailPanel>
  );
}

function DispositionRequestsWorkbench() {
  const [search, setSearch] = useTabViewState('DispositionRequestsWorkbench.search', '');
  const [refine, setRefine] = useTabViewState('DispositionRequestsWorkbench.refine', '');
  const [status, setStatus] = useTabViewState<string>('DispositionRequestsWorkbench.status', allStatuses);
  const [sort, setSort] = useTabViewState<WorkbenchSort>('DispositionRequestsWorkbench.sort', defaultRequestSort);
  const [selectedKey, setSelectedKey] = useTabViewState<string | null>('DispositionRequestsWorkbench.selectedKey', null);
  const conditions = dispositionRequestConditions(useSettledKeyword(search), status, sort);
  const { answer, pagination, retry } = useCatalogueCursor('visibility', conditions, loadRequests, 'loadRequests');
  const rows = answer?.kind === 'outcome' ? answer.body.requests : [];
  const visible = rows.filter(
    (row) =>
      requestOnPage(row, status) &&
      matchesSearch(refine, [labelFor(row.action, actionScope), handlerLabel(row.targetContext)]),
  );
  // 答复胶囊按读口口径筛：被替代的旧版也按它自己的答复参与筛选，行上照旧示「已替代」。
  const statusChips: WorkbenchChip[] = [
    chip(allStatuses, '全部', status, setStatus),
    ...dispositionJudgmentCodes.map((code) => chip(code, labelFor(code, judgmentScope), status, setStatus)),
    chip(awaitingJudgmentOnPage, pageOnlyLabel(awaitingJudgmentLabel), status, setStatus),
    chip(supersededOnPage, pageOnlyLabel(labelFor('SUPERSEDED')), status, setStatus),
  ];

  return (
    <WorkbenchPageTemplate<DispositionRequestRecord>
      title="处置请求"
      subtitle="异常案件发给运单、网点、运输、清关等环节的处置，以及对方接不接。被新版替代的请求保留备查。"
      onRefresh={retry}
      refreshing={answer === null}
      search={{ value: search, onChange: setSearch, placeholder: '搜案件号、请求编号…' }}
      statusChips={statusChips}
      extraFilters={<PageOnlySearch value={refine} onChange={setRefine} subject="处置、交给哪个环节" />}
      pagination={pagination}
      columns={requestColumns}
      rows={visible}
      rowKey={(row) => row.requestId}
      selectedKey={selectedKey}
      onSelect={setSelectedKey}
      rowAttention={(row) => row.judgment === 'SUPPLEMENT_REQUIRED'}
      sort={sort}
      onSort={(key) => setSort(toggleWorkbenchSort(sort, key))}
      noMatchText={
        rows.length > 0 ? '这一页上没有匹配的处置请求；只筛本页的条件不看其余几页，翻页看看' : '当前筛选条件下没有匹配的处置请求'
      }
      onClearFilters={() => {
        setSearch('');
        setRefine('');
        setStatus(allStatuses);
      }}
      renderDetail={(key) => {
        const request = visible.find((row) => row.requestId === key);
        return request ? <RequestDetail request={request} onClose={() => setSelectedKey(null)} /> : null;
      }}
      viewState={exceptionViewState(answer, rows.length, retry, {
        module: info,
        endpoint: 'GET /exception-triage-records?registry=disposition-request',
        subject: '处置请求',
        emptyTitle: '还没有处置请求',
        emptyDescription: '异常案件需要别的环节动手（改路、退运、补资料）时，发出的请求会出现在这里。',
        narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
      })}
    />
  );
}

/** 异常处理：两签各接一本册。可以登记异常、结束信号；分诊按规则自动做，这里不改分诊结论、不发处置请求。 */
export function ExceptionTriagePage() {
  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      <ViewTabs defaultValue="signals" className="flex-1 flex flex-col overflow-hidden gap-0">
        <TabsList className="px-4 shrink-0">
          <TabsTrigger value="signals">异常信号</TabsTrigger>
          <TabsTrigger value="requests">处置请求</TabsTrigger>
        </TabsList>
        <TabsContent value="signals" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <SignalEpisodesWorkbench />
        </TabsContent>
        <TabsContent value="requests" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <DispositionRequestsWorkbench />
        </TabsContent>
      </ViewTabs>
    </div>
  );
}
