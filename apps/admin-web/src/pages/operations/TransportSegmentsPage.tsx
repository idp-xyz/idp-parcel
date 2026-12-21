import { useTabViewState } from '../../templates/workspace-view-state';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Maximize2, RefreshCw, ArrowLeft, Timer } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { MultiRegistrationPanel, type RegistrationResponseBody, type RegistrationTarget } from '../../components/registration';
import { DetailPageTemplate, type WorkbenchChip, type WorkbenchColumn } from '../../templates';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { moduleInfoById } from '../../navigation';
import { postMasterData, type ApiResult } from '../catalogue-api';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { formatInstant } from '../moment';
import { RecordDetailPanel, RouteWorkbench, techRows, type RowStatus } from '../network/route-workbench';
import { operatorLabel } from '../operator-access/operator-names';
import { hiddenDecisionHint } from '../operator-grants';
import { useMayMakeDecision } from '../use-operator-grants';
import { labelFor } from '../../vocabulary/status';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { usePartyNames } from '../settlement/party-names';
import { pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { RowStatusPill } from '../visibility/ExceptionDetailPanel';
import { openDocument, useDocumentParts, useReturnToList } from '../warehouse/use-document';
import { allStatuses } from './list-conditions';
import { SegmentAutoClosureDialog } from './SegmentAutoClosureDialog';
import { autoClosureDueAt, autoClosureNote, segmentAutoClosureLabel, segmentClosureDecision } from './segment-auto-closure';
import { useSegmentAutoClosure } from './use-segment-auto-closure';
import {
  adoptionLine,
  adoptionStandingLabels,
  carrierLine,
  carrierStandingLabels,
  carrierSubjectKindLabels,
  endKindLabels,
  entryKindLabels,
  listSegmentRecords,
  participationStateLabels,
  participationTerminationEndpoint,
  participationTerminationForm,
  participationTerminationOutcomeLabels,
  pendingCarrierReasonLabels,
  segmentClosureEndpoint,
  segmentClosureForm,
  segmentClosureOutcomeLabels,
  segmentConditions,
  segmentModuleId,
  segmentProblemNote,
  segmentServiceActionLabels,
  segmentStandingLabels,
  segmentStandingTone,
  selfPerformanceActions,
  selfPerformanceDeclarationDecision,
  selfPerformanceDeclarationEndpoint,
  selfPerformanceDeclarationForm,
  selfPerformanceDeclarationOutcomeLabels,
  selfPerformanceWithdrawalDecision,
  selfPerformanceWithdrawalEndpoint,
  selfPerformanceWithdrawalForm,
  selfPerformanceWithdrawalOutcomeLabels,
  selfPerformedCostText,
  startChangeLabels,
  wordOf,
  type ActualCarrierJudgmentRecord,
  type ActualFulfillmentSegmentRecord,
  type FulfillmentParticipationRecord,
  type SegmentAdoptionGenerationRecord,
  type SegmentBodyByRegistry,
  type SegmentConditions,
} from './segment-records';
import {
  adoptionWithdrawalEndpoint,
  adoptionWithdrawalForm,
  adoptionWithdrawalOutcomeLabels,
  readCommissionWorkbench,
  segmentAdoptionEndpoint,
  segmentAdoptionForm,
  segmentAdoptionOutcomeLabels,
  segmentStandingText,
  type WorkbenchCommission,
  type WorkbenchSegment,
} from './transport-commissions';

const info = moduleInfoById[segmentModuleId];

/**
 * 运输段页：实际履约段一段一行，点一段在右边看要点，整页打开是这一段的单据页（`#/transport-segments/<段>`）——参与的货、承运商
 * 判断的各版、委托采用的各代，与关段、终止参与、指定与解除委托、声明与解除本公司自营几张表。段状况、承运商与采用的状况由读口派生
 * 好交回，页面只译词。
 */
export function TransportSegmentsPage() {
  const parts = useDocumentParts();
  return parts ? <SegmentDocument segment={parts[0]} /> : <SegmentList />;
}

// useCatalogueCursor 要稳定引用。
const loadSegments = (conditions: SegmentConditions<'actual-fulfillment-segment'>, after: string | null) =>
  listSegmentRecords(conditions, after);

function segmentStatusOf(row: ActualFulfillmentSegmentRecord): RowStatus {
  return { label: wordOf(segmentStandingLabels, row.standing), tone: segmentStandingTone(row.standing) };
}

const instant = (value: string | undefined) => (value ? formatInstant(value) : '—');

function SegmentList() {
  const parties = usePartyNames();
  const partyText = (id: string) => (parties.party(id) ? `${parties.party(id)} · ${id}` : id);
  const operators = useOperatorNames();
  const operatorText = (id: string) => operatorLabel(id, operators) ?? id;
  const autoClosure = useSegmentAutoClosure();
  const [autoClosureOpen, setAutoClosureOpen] = useState(false);
  const mayClose = useMayMakeDecision(segmentClosureDecision);
  const [keyword, setKeyword] = useAddressKeyword();
  const [standing, setStanding] = useTabViewState('segments.standing', allStatuses);
  const [carrierStanding, setCarrierStanding] = useTabViewState('segments.carrierStanding', '');
  const [adoptionStanding, setAdoptionStanding] = useTabViewState('segments.adoptionStanding', '');
  const conditions = segmentConditions('actual-fulfillment-segment', {
    q: useSettledKeyword(keyword),
    filters: {
      ...(standing === allStatuses ? {} : { standing: [standing] }),
      ...(carrierStanding ? { carrierStanding: [carrierStanding] } : {}),
      ...(adoptionStanding ? { adoptionStanding: [adoptionStanding] } : {}),
    },
  });
  const { answer, pagination, retry } = useCatalogueCursor('operations', conditions, loadSegments, 'loadSegments');
  const body = answer?.kind === 'outcome' ? answer.body : null;
  const rows = body?.segments ?? [];
  // 分面不含段状况自己那一维（ADR-0378 决定五）：各格就是点下它会得到几段，「全部」是三格之和。
  const counts = new Map((body?.facets?.standing ?? []).map((entry) => [entry.value, entry.count]));
  const facetsAnswered = body?.facets?.standing !== undefined;
  const chips: WorkbenchChip[] = [
    {
      id: allStatuses,
      label: '全部',
      ...(facetsAnswered ? { count: [...counts.values()].reduce((sum, count) => sum + count, 0) } : {}),
      active: standing === allStatuses,
      onClick: () => setStanding(allStatuses),
    },
    ...Object.entries(segmentStandingLabels).map(([code, label]) => ({
      id: code,
      label,
      ...(facetsAnswered ? { count: counts.get(code) ?? 0 } : {}),
      active: standing === code,
      onClick: () => setStanding(standing === code ? allStatuses : code),
    })),
  ];

  const columns: WorkbenchColumn<ActualFulfillmentSegmentRecord>[] = [
    {
      key: 'segment',
      header: '运输段',
      render: (row) => <span className="font-mono type-body text-idpxyz-textBright">{row.segment}</span>,
    },
    { key: 'standing', header: '状况', render: (row) => <RowStatusPill status={segmentStatusOf(row)} /> },
    { key: 'action', header: '做什么', hideWhenDetailOpen: true, render: (row) => wordOf(segmentServiceActionLabels, row.serviceAction) },
    {
      key: 'objects',
      header: '货',
      right: true,
      hideWhenDetailOpen: true,
      render: (row) => <span className="font-mono type-body">{row.inControl > 0 ? `${row.inControl} / ${row.objectCount}` : row.objectCount}</span>,
    },
    { key: 'carrier', header: '承运商', hideWhenDetailOpen: true, render: (row) => carrierLine(row, partyText) },
    { key: 'adoption', header: '委托', hideWhenDetailOpen: true, render: (row) => adoptionLine(row) },
    {
      key: 'established',
      header: '成立',
      hideWhenDetailOpen: true,
      render: (row) => <span className="font-mono type-body whitespace-nowrap">{instant(row.establishedAt)}</span>,
    },
  ];

  const select = (label: string, value: string, onChange: (next: string) => void, labels: Record<string, string>) => (
    <select
      aria-label={label}
      className="h-8 rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{label}：全部</option>
      {Object.entries(labels).map(([code, word]) => (
        <option key={code} value={code}>
          {word}
        </option>
      ))}
    </select>
  );

  return (
    <>
      <RouteWorkbench<ActualFulfillmentSegmentRecord>
        title={info.title}
        subtitle="货真的交到谁手里才成立的那一段：谁在运、运了哪几件、有没有指定委托或声明本公司自营、能不能关段。计划里排的段在「路线规划」里，叫计划段。"
        extraFilters={
          <span className="inline-flex items-center gap-2">
            {select('承运商', carrierStanding, setCarrierStanding, carrierStandingLabels)}
            {select('委托', adoptionStanding, setAdoptionStanding, adoptionStandingLabels)}
          </span>
        }
        primaryAction={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              // 打开时重读：别人可能改过，上一回也可能没读到。
              autoClosure.reload();
              setAutoClosureOpen(true);
            }}
          >
            <Timer className="mr-1 h-3.5 w-3.5" aria-hidden />
            {segmentAutoClosureLabel(autoClosure.state)}
          </Button>
        }
        answered={body !== null}
        rows={rows}
        rowKey={(row) => row.segment}
        statusChips={chips}
        onClearFilters={() => {
          setStanding(allStatuses);
          setCarrierStanding('');
          setAdoptionStanding('');
        }}
        // 开了自动关段，等着系统关的段不用人去看；说不出从哪一刻起等的那些（货全部改判失效）仍要人关。
        rowAttention={(row) => row.standing === 'AWAITING_CLOSURE' && !autoClosureDueAt(row.awaitingClosureSince, autoClosure.state.quietHours)}
        searchCells={() => []}
        search={{ value: keyword, onChange: setKeyword, pushedDown: true }}
        searchPlaceholder="搜运输段、段上的货、承运方编码或委托标识"
        columns={columns}
        renderDetail={(row, close) => (
          <RecordDetailPanel
            title={row.segment}
            status={segmentStatusOf(row)}
            subtitle="运输段"
            facts={segmentFacts(row, partyText, operatorText, autoClosure.state.quietHours)}
            technical={techRows([
              { label: '段标识', value: row.segment },
              { label: '服务动作原词', value: row.serviceAction },
              { label: '登记时间', value: instant(row.recordedAt) },
            ])}
            actions={
              <Button variant="outline" size="sm" onClick={() => openDocument(segmentModuleId, [row.segment])}>
                <Maximize2 className="mr-1 h-3.5 w-3.5" aria-hidden />
                整页打开
              </Button>
            }
            onClose={close}
          />
        )}
        onRefresh={retry}
        pagination={pagination}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module: info,
          endpoint: 'GET /transport-fulfillment-records?registry=actual-fulfillment-segment',
          emptyTitle: '还没有运输段',
          emptyDescription: '货交给承运方、登了交接或场外揽收之后，段会出现在这里。',
          narrowed: catalogueConditionsNarrow(conditions) || pastFirstPage(pagination),
        })}
      />
      <SegmentAutoClosureDialog
        open={autoClosureOpen}
        onOpenChange={setAutoClosureOpen}
        state={autoClosure.state}
        mayWrite={mayClose}
        operatorText={operatorText}
        onChanged={() => {
          autoClosure.reload();
          retry();
        }}
      />
    </>
  );
}

// 关段人、终止人、指定人与解除人都是令牌主体原串：屏上换成操作者名册里的姓名，查不到时说主体那一截（operatorLabel）。
function segmentFacts(
  row: ActualFulfillmentSegmentRecord,
  partyText: (id: string) => string,
  operatorText: (id: string) => string,
  autoClosureHours: number | undefined,
) {
  const dueAt = autoClosureDueAt(row.awaitingClosureSince, autoClosureHours);
  return [
    { label: '做什么', value: wordOf(segmentServiceActionLabels, row.serviceAction) },
    { label: '货', value: `${row.objectCount} 件，在段上 ${row.inControl} 件` },
    { label: '成立', value: instant(row.establishedAt) },
    { label: '承运商', value: carrierLine(row, partyText) },
    { label: '委托', value: adoptionLine(row) },
    {
      label: '关段',
      value: row.closedAt
        ? `${instant(row.closedAt)} · ${
            row.closedByRule ? `系统按第 ${row.closedByRule} 版自动关段规则关` : row.closedBy ? operatorText(row.closedBy) : '—'
          }`
        : row.awaitingClosureSince
          ? `货已离段，${instant(row.awaitingClosureSince)} 起待关${autoClosureNote(dueAt, Date.now(), instant)}`
          : '—',
    },
  ];
}

// ---- 单据页 ----

interface SegmentDocumentData {
  head: ApiResult<SegmentBodyByRegistry['actual-fulfillment-segment']>;
  participations: ApiResult<SegmentBodyByRegistry['fulfillment-participation']>;
  judgments: ApiResult<SegmentBodyByRegistry['actual-carrier-judgment']>;
  adoptions: ApiResult<SegmentBodyByRegistry['segment-commission-adoption']>;
}

async function readSegmentDocument(segment: string): Promise<SegmentDocumentData> {
  const filters = { segment: [segment] };
  const [head, participations, judgments, adoptions] = await Promise.all([
    listSegmentRecords(segmentConditions('actual-fulfillment-segment', { filters })),
    listSegmentRecords(segmentConditions('fulfillment-participation', { filters, pageSize: 200 })),
    listSegmentRecords(segmentConditions('actual-carrier-judgment', { filters, pageSize: 200 })),
    listSegmentRecords(segmentConditions('segment-commission-adoption', { filters, pageSize: 200 })),
  ]);
  return { head, participations, judgments, adoptions };
}

const post = (endpoint: string) => (snapshot: unknown) =>
  postMasterData<RegistrationResponseBody>(endpoint, snapshot) as Promise<ApiResult<RegistrationResponseBody>>;

function SegmentDocument({ segment }: { segment: string }) {
  const back = useReturnToList(segmentModuleId);
  const parties = usePartyNames();
  const partyText = (id: string) => (parties.party(id) ? `${parties.party(id)} · ${id}` : id);
  const operators = useOperatorNames();
  const operatorText = (id: string) => operatorLabel(id, operators) ?? id;
  const autoClosure = useSegmentAutoClosure();
  const [data, setData] = useState<SegmentDocumentData | null>(null);
  const [workbench, setWorkbench] = useState<{ segments: WorkbenchSegment[]; commissions: WorkbenchCommission[] }>({
    segments: [],
    commissions: [],
  });
  // 读到第几次：每读到一次就把列表行带出的标识重写进表单（采用之后代数变了，解除那一口要带新的那一代）。
  const [reads, setReads] = useState(0);
  // 悄悄重读：不先清空，单据页不回加载中，下面登记面板里刚答回来的那句留着。同页登成一笔之后走这条。
  const reload = useCallback(() => {
    void readSegmentDocument(segment).then((read) => {
      setData(read);
      setReads((count) => count + 1);
    });
    // 委托选单与发生项的说法借运输委托签那一份读面：它只列最近的一批段，这一段不在其中时发生项那一格不出。
    void readCommissionWorkbench().then((answer) => {
      if (answer.kind === 'outcome') setWorkbench({ segments: answer.body.segments, commissions: answer.body.commissions });
    });
  }, [segment]);
  const load = useCallback(() => {
    setData(null);
    reload();
  }, [reload]);
  useEffect(load, [load]);

  const head = data?.head.kind === 'outcome' ? data.head.body.segments.find((row) => row.segment === segment) : undefined;
  const headRows = head ? [head] : [];
  const participations = data?.participations.kind === 'outcome' ? data.participations.body.participations : [];
  const judgments = data?.judgments.kind === 'outcome' ? data.judgments.body.judgments : [];
  const adoptions = data?.adoptions.kind === 'outcome' ? data.adoptions.body.adoptions : [];
  const partial =
    data !== null && [data.participations, data.judgments, data.adoptions].some((answer) => answer.kind !== 'outcome');
  const truncated =
    data !== null &&
    [data.participations, data.judgments, data.adoptions].some((answer) => answer.kind === 'outcome' && answer.body.page.next !== null);
  // 参与超过一页时选单列不全：退回手填，翻不到的那一件也终止得了。
  const participationsTruncated = data?.participations.kind === 'outcome' && data.participations.body.page.next !== null;
  const inControl = [...new Set(participations.filter((row) => row.state === 'IN_CONTROL').map((row) => row.object))];
  const workbenchSegment = workbench.segments.find((row) => row.segment === segment);
  const current = head?.adoptionStanding === 'ADOPTED' ? head.adoption : undefined;
  const selfPerformed = head?.adoptionStanding === 'SELF_PERFORMED' ? head.selfPerformance : undefined;
  const selfRun = selfPerformanceActions(head, {
    declare: useMayMakeDecision(selfPerformanceDeclarationDecision),
    withdraw: useMayMakeDecision(selfPerformanceWithdrawalDecision),
  });
  const hiddenSelfRun = selfRun.hiddenForGrant.map((action) =>
    action === 'declare'
      ? hiddenDecisionHint('声明本公司自营', labelFor(selfPerformanceDeclarationDecision))
      : hiddenDecisionHint('解除自营声明', labelFor(selfPerformanceWithdrawalDecision)),
  );

  const targets: RegistrationTarget[] = [
    {
      id: 'segment-closure',
      label: '关段',
      title: '关闭这一段',
      endpoint: `POST ${segmentClosureEndpoint}`,
      form: segmentClosureForm,
      snapshotHint: '段上的货都已离段才关得了。关段人取登录的你，不用填。',
      submit: post(segmentClosureEndpoint),
      outcomeLabels: segmentClosureOutcomeLabels,
    },
    {
      id: 'participation-termination',
      label: '终止参与',
      title: '终止一件货在这一段上的参与',
      endpoint: `POST ${participationTerminationEndpoint}`,
      form: participationTerminationForm(participationsTruncated ? [] : inControl),
      snapshotHint: '货因处置决定不再往下走时用；交出与签收会自动离段，不走这里。终止人取登录的你。',
      submit: post(participationTerminationEndpoint),
      outcomeLabels: participationTerminationOutcomeLabels,
    },
    {
      id: 'segment-adoption',
      label: '指定委托',
      title: '把这一段指到一份委托上',
      endpoint: `POST ${segmentAdoptionEndpoint}`,
      form: segmentAdoptionForm([], workbench.commissions),
      snapshotHint: '一段此刻只采用一份委托。开始依据与时刻取自段的首个参与，不用填。',
      submit: post(segmentAdoptionEndpoint),
      outcomeLabels: segmentAdoptionOutcomeLabels,
    },
    {
      id: 'adoption-withdrawal',
      label: '解除委托',
      title: '解除这一段当前那一代采用',
      endpoint: `POST ${adoptionWithdrawalEndpoint}`,
      form: adoptionWithdrawalForm,
      snapshotHint: '指错了委托时用。这一段已按该委托形成了仍有效的发生项就解除不了。',
      submit: post(adoptionWithdrawalEndpoint),
      outcomeLabels: adoptionWithdrawalOutcomeLabels,
    },
    ...(selfRun.declare
      ? [
          {
            id: 'self-performance-declaration',
            label: '声明本公司自营',
            title: '声明这一段由本公司自营',
            endpoint: `POST ${selfPerformanceDeclarationEndpoint}`,
            form: selfPerformanceDeclarationForm,
            snapshotHint: '本公司自己的人与车跑的段采用不了委托，声明之后不再等供应商成本；段照样要关。与指定委托二选一。声明人取登录的你。',
            submit: post(selfPerformanceDeclarationEndpoint),
            outcomeLabels: selfPerformanceDeclarationOutcomeLabels,
          },
        ]
      : []),
    ...(selfRun.withdraw
      ? [
          {
            id: 'self-performance-withdrawal',
            label: '解除自营声明',
            title: '解除这一段当前那一代自营声明',
            endpoint: `POST ${selfPerformanceWithdrawalEndpoint}`,
            form: selfPerformanceWithdrawalForm,
            snapshotHint: '声明错了时用；解除之后这一段要指定委托或重新声明，结算才算得出毛利。解除人取登录的你。',
            submit: post(selfPerformanceWithdrawalEndpoint),
            outcomeLabels: selfPerformanceWithdrawalOutcomeLabels,
          },
        ]
      : []),
  ];
  const prefill = {
    'segment-closure': { segment },
    'participation-termination': { segment, ...(inControl.length === 1 ? { object: inControl[0] } : {}) },
    'segment-adoption': {
      segment,
      ...(head?.carrier?.subject ? { provider: head.carrier.subject } : {}),
      // 最新一代已解除才接在它之后；从没采用过不填，填了读口答 INPUT_NOT_ACCEPTED。
      ...(head?.adoption && head.adoptionStanding === 'NOT_ADOPTED' ? { afterGeneration: String(head.adoption.generation) } : {}),
    },
    'adoption-withdrawal': current
      ? { segment, commission: current.commission, generation: String(current.generation) }
      : { segment },
    'self-performance-declaration': {
      segment,
      // 最新一代已解除才接在它之后；从没声明过不填，填了读口答 INPUT_NOT_ACCEPTED。
      ...(head?.selfPerformance?.withdrawn ? { afterGeneration: String(head.selfPerformance.generation) } : {}),
    },
    'self-performance-withdrawal': selfPerformed ? { segment, generation: String(selfPerformed.generation) } : { segment },
  };

  return (
    <DetailPageTemplate
      title="运输段"
      identifier={segment}
      status={head ? <RowStatusPill status={segmentStatusOf(head)} /> : undefined}
      headerActions={
        <div className="flex gap-2">
          <Button variant="outline" size="sm" onClick={back}>
            <ArrowLeft className="mr-1 h-3.5 w-3.5" aria-hidden />
            返回列表
          </Button>
          <Button variant="outline" size="sm" onClick={load}>
            <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />
            刷新
          </Button>
        </div>
      }
      basicTitle="概要"
      basicFields={
        head
          ? [
              ...segmentFacts(head, partyText, operatorText, autoClosure.state.quietHours),
              ...(selfPerformed
                ? [{ label: '发生项', value: selfPerformedCostText }]
                : workbenchSegment
                  ? [{ label: '发生项', value: segmentStandingText(workbenchSegment) }]
                  : []),
              ...(selfPerformed ? [{ label: '自营依据', value: `${selfPerformed.basis} · ${operatorText(selfPerformed.declaredBy)}` }] : []),
            ]
          : []
      }
      sections={[
        ...(partial || truncated
          ? [
              {
                id: 'reading-note',
                title: '读得不全',
                content: (
                  <p className="type-body text-idpxyz-textMuted">
                    {partial ? '下面几块里有的这次没读到，点「刷新」再读一次。' : '这一段的记录超过一页，下面只列了前 200 条。'}
                  </p>
                ),
              },
            ]
          : []),
        {
          id: 'participations',
          // 件数取段头上读口数好的那一个（只数有效参与），不按下面列出的各版自己数：表里也列着被更正与改判失效的版本。
          title: `参与的货（${head ? head.objectCount : '—'} 件）`,
          description: '一行一版：来源更正出新版时旧版标「已被更正」，改判失效的一版不算走过。集包运输时段上记的是袋，不是袋里的各件。',
          content: <ParticipationTable rows={participations} operatorText={operatorText} />,
        },
        {
          id: 'carrier-judgments',
          title: `承运商判断（${judgments.length} 版）`,
          description: '谁在实际承运这一段，凭收寄证据判断；只追加新版，不改旧版。',
          content: <JudgmentTable rows={judgments} partyText={partyText} />,
        },
        {
          id: 'adoptions',
          title: `委托采用（${adoptions.length} 代）`,
          description: '段在哪份委托下履约由运营逐段指定，本公司自己跑的段改为声明自营；两样都没有的段运完也说不出成本，结算答成本不全。',
          content: <AdoptionTable rows={adoptions} partyText={partyText} operatorText={operatorText} />,
        },
        {
          id: 'operations',
          title: '关段、终止、委托与自营',
          content: (
            <>
              {hiddenSelfRun.map((hint) => (
                <p key={hint} className="mb-2 type-body text-idpxyz-breadcrumb">
                  {hint}
                </p>
              ))}
              <MultiRegistrationPanel
                moduleId={segmentModuleId}
                targets={targets}
                problemNote={segmentProblemNote}
                prefillByTarget={prefill}
                pickNonce={data === null ? 0 : reads}
                onRegistered={() => reload()}
              />
            </>
          ),
        },
      ]}
      viewState={catalogueViewState(data?.head ?? null, headRows.length, load, {
        module: info,
        endpoint: 'GET /transport-fulfillment-records?registry=actual-fulfillment-segment',
        emptyTitle: '没有这一段',
        emptyDescription: `运输段册上找不到 ${segment}。地址可能抄错了，或这一段在别的公司名下。`,
      })}
    />
  );
}

function RecordTable({ headers, empty, children }: { headers: readonly string[]; empty: string; children: ReactNode[] }) {
  if (children.length === 0) return <p className="type-body text-idpxyz-textMuted">{empty}</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left type-body leading-6">
        <thead className="border-b border-idpxyz-border text-idpxyz-breadcrumb">
          <tr>
            {headers.map((header) => (
              <th key={header} scope="col" className="py-2 pr-3 font-medium whitespace-nowrap">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const cell = 'py-2 pr-3 align-top';

function ParticipationTable({
  rows,
  operatorText,
}: {
  rows: readonly FulfillmentParticipationRecord[];
  operatorText: (id: string) => string;
}) {
  return (
    <RecordTable headers={['货', '状况', '进段', '离段', '计划段', '依据']} empty="这一段上没有参与记录。">
      {rows.map((row) => (
        <tr key={`${row.object}/${row.entryBasis}`} className="border-b border-idpxyz-border last:border-0">
          <td className={`${cell} font-mono`}>{row.object}</td>
          <td className={cell}>{wordOf(participationStateLabels, row.state)}</td>
          <td className={cell}>
            {wordOf(entryKindLabels, row.entryKind)}
            <span className="block font-mono text-idpxyz-textMuted">{instant(row.enteredAt)}</span>
          </td>
          <td className={cell}>
            {row.endedAt ? (
              <>
                {wordOf(endKindLabels, row.endKind)}
                <span className="block font-mono text-idpxyz-textMuted">{instant(row.endedAt)}</span>
                {row.terminatedBy ? <span className="block text-idpxyz-textMuted">终止人 {operatorText(row.terminatedBy)}</span> : null}
              </>
            ) : (
              '—'
            )}
          </td>
          <td className={`${cell} font-mono`}>{row.plannedLeg ?? '没指'}</td>
          <td className={`${cell} font-mono`}>
            {row.entryBasis}
            {row.supersedes ? <span className="block font-sans text-idpxyz-textMuted">更正了 {row.supersedes}</span> : null}
          </td>
        </tr>
      ))}
    </RecordTable>
  );
}

function JudgmentTable({ rows, partyText }: { rows: readonly ActualCarrierJudgmentRecord[]; partyText: (id: string) => string }) {
  return (
    <RecordTable headers={['版本', '承运商', '业务时刻', '形成']} empty="这一段还没有承运商判断。">
      {rows.map((row) => (
        <tr key={row.version} className="border-b border-idpxyz-border last:border-0">
          <td className={`${cell} font-mono`}>第 {row.version} 版</td>
          <td className={cell}>
            {row.subject
              ? `${partyText(row.subject)}（${wordOf(carrierSubjectKindLabels, row.subjectKind)}）`
              : `待确认：${wordOf(pendingCarrierReasonLabels, row.pendingReason)}`}
          </td>
          <td className={`${cell} font-mono whitespace-nowrap`}>{instant(row.businessTime)}</td>
          <td className={`${cell} font-mono whitespace-nowrap`}>{instant(row.formedAt)}</td>
        </tr>
      ))}
    </RecordTable>
  );
}

function AdoptionTable({
  rows,
  partyText,
  operatorText,
}: {
  rows: readonly SegmentAdoptionGenerationRecord[];
  partyText: (id: string) => string;
  operatorText: (id: string) => string;
}) {
  return (
    <RecordTable headers={['代', '委托', '服务方', '委托开始', '解除']} empty="这一段还没指定过委托。">
      {rows.map((row) => (
        <tr key={row.generation} className="border-b border-idpxyz-border last:border-0">
          <td className={`${cell} font-mono`}>第 {row.generation} 代</td>
          <td className={`${cell} font-mono`}>
            {row.commissionDocumentNumber ?? row.commission}
            {row.adoptedBy ? <span className="block font-sans text-idpxyz-textMuted">指定人 {operatorText(row.adoptedBy)}</span> : null}
          </td>
          <td className={cell}>{partyText(row.provider)}</td>
          <td className={cell}>
            <span className="font-mono">{instant(row.startedAt)}</span>
            <span className="block font-mono text-idpxyz-textMuted">{row.startBasis}</span>
          </td>
          <td className={cell}>
            {row.withdrawal ? (
              <>
                {instant(row.withdrawal.recordedAt)} · {operatorText(row.withdrawal.withdrawnBy)}
                <span className="block text-idpxyz-textMuted">{wordOf(startChangeLabels, row.withdrawal.startChange)}</span>
              </>
            ) : (
              '—'
            )}
          </td>
        </tr>
      ))}
    </RecordTable>
  );
}
