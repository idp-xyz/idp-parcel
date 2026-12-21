import { useTabViewState } from '../../templates/workspace-view-state';
import { useEffect, useState } from 'react';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@idpxyz/ui-primitives';
import { ListPageTemplate, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { RegistrationRefreshScope, MultiRegistrationPanel, chipClass } from '../../components/registration';
import type { GuidedFormValues } from '../../components/guided-form/guided-forms';
import { OperatorRefusalNote } from '../../components/states';
import { StatusPill } from '../../components/StatusPill';
import { CodeRef } from '../../components/CodeRef';
import { ParcelNo } from '../shipment-request/refs';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { formatInstant } from '../catalogue-view';
import { useCatalogueCursor } from '../use-catalogue-cursor';
import { useAddressKeyword } from '../../templates/use-address-keyword';
import { ShipmentNo } from '../shipment-request/refs';
import {
  findChannelSelectionDecision,
  listTiedChannelSelectionDecisions,
  tiedChannelSelectionConditions,
  type ApiResult,
  type ChannelSelectionDecisionRecord,
  type ChannelSelectionDecisionResponseBody,
  type ChannelSelectionSubjectFilter,
  type TiedChannelSelectionView,
} from './api';
import { ChannelSelectionSourcingsView } from './ChannelSelectionSourcingsView';
import {
  channelSelectionEntryProblemNote,
  channelSelectionSourcingTargetWith,
  emptySourcingRegisters,
  tieRulingPrefill,
  tieRulingTarget,
  type SourcingRegisters,
} from './sourcing-entry';
import { useRegisterRead } from '../use-register-read';
import { listChannelAccountUses, listChannelProducts, listScopeNames, listSupplierAgreements } from '../party/api';
import { listPriceCards } from '../pricing/api';
import { channelProductOptionsOf } from '../party/channel-product-form';
import {
  candidateRowsOf,
  conclusionLabels,
  decisionDetailState,
  decisionRowsOf,
  decisionTechnicalRows,
  ruleLabels,
  rulerWords,
  shipmentDetailHash,
  unselectedStandingNote,
  tiedListViewState,
  tieRulable,
  tieStandingNote,
  wordOf,
  type DecisionDetailState,
  type DecisionRow,
} from './channel-selection-decisions';

// 页面标题取导航登记的那一份;主责上下文(parcel-shipment)只在代码里出现,屏上不说系统的话。
const info = moduleInfoById['channel-selection-decisions'];

/**
 * 渠道择优决定的运营查阅面(票 label-channel/23;票 14 裁决「谁读它:运营查阅面」)。
 *
 * 列表列的是停在**并列冲突**的择优——`PAR-NET-16`「并列且无法选出唯一一条时为冲突,交人工裁决」那一格的
 * 待办面:哪一件包裹、何时、哪几家并列。缺省只列还等人裁的;「全部并列」连处理过的一起列。「没选出的」列出面单时一个
 * 渠道都没选出、此后还没补齐重出的:哪张运单哪件包裹、哪条映射、每个渠道为什么出局,面板里逐个渠道写续办。地址带 `?q=`
 * 决定号时直接打开那一条——出面单答「没有合格的候选」时给的就是这个链接。点一行展开逐候选结果:
 * 选中 / 落选 / 出局(带因由)/ 并列。按决定号也能查一条不在列表里的决定(选出唯一者的、无人参选的)。商业范围与
 * 产品—渠道映射引用是收窄条件与技术详情,不上列。
 *
 * 还等不等人裁是服务端从这条决定之后发生的事判的(同一件包裹有没有更新的决定、有没有建成面单交易),页面只照去向的词
 * 说话、不自己推。裁决在「裁决并列」签:面板里并列的候选各有「裁给它」,点了带过去商业范围、映射、点名的渠道与包裹,
 * 依据由裁的人填。裁决是重比一遍再按点名的建立面单交易,记在重比出的那条决定上。
 * 「取数登记」「登记取数」两签管择优去哪里取约束、授权、协议与价卡。**没有金额**:金额留在 parcel-pricing 的评价上,
 * 这里只透评价引用;不按时间隐式截断,窄口只有对象一维,由输入框显式给。
 *
 * 列表读口已迁到 ADR-0144,接模板的游标翻页;换收窄对象回第一页。商业范围与映射是选择器,随查询一起带、不算检索条件。
 * 本页没有检索框,读口收的检索词不接。
 */
function col(id: string, header: string, options?: { mono?: boolean; className?: string }): ListColumn<DecisionRow> {
  return {
    id,
    header,
    className: options?.className,
    render: (row) => {
      const value = row.values[id] ?? '—';
      return options?.mono ? <span className="font-mono type-body">{value}</span> : value;
    },
  };
}

// 参与比较的家数与比法不上列:比法今天只有一种,两样都在决定面板里。
const columns: ListColumn<DecisionRow>[] = [
  col('decidedAt', '比较时间', { className: 'w-[190px]' }),
  {
    id: 'parcel',
    header: '包裹',
    className: 'w-[250px]',
    render: (row) =>
      row.values.parcel ? <ParcelNo parcelId={row.values.parcel} /> : <span className="type-caption text-idpxyz-textMuted">没记</span>,
  },
  {
    id: 'tiedCandidates',
    header: '并列的渠道',
    render: (row) => (
      <div className="flex flex-col gap-0.5 font-mono type-caption text-idpxyz-text">
        {(row.values.tiedCandidates ?? '').split('、').map((candidate) => (
          <span key={candidate}>{candidate}</span>
        ))}
      </div>
    ),
  },
  col('standing', '去向', { className: 'w-[250px]' }),
];

/** 没选出那一看法的列:哪张运单、哪件包裹、按哪条映射、每个渠道为什么出局。决定号与范围引用照旧进面板的技术详情。 */
const unselectedColumns: ListColumn<DecisionRow>[] = [
  col('decidedAt', '比较时间', { className: 'w-[170px]' }),
  {
    id: 'shipment',
    header: '运单',
    className: 'w-[170px]',
    render: (row) =>
      row.values.shipment ? (
        <span className="font-mono type-body">{row.values.shipment}</span>
      ) : (
        <span className="type-caption text-idpxyz-textMuted">没对上运单</span>
      ),
  },
  columns[1],
  col('mapping', '产品—渠道映射', { mono: true, className: 'w-[180px]' }),
  {
    id: 'exclusions',
    header: '各渠道为什么出局',
    render: (row) => (
      <div className="flex flex-col gap-0.5 type-caption text-idpxyz-text">
        {(row.values.exclusions ?? '').split('\n').filter(Boolean).map((line) => (
          <span key={line}>{line}</span>
        ))}
      </div>
    ),
  },
  col('standing', '去向', { className: 'w-[160px]' }),
];

/** 渠道择优页:并列的决定、裁决并列、取数登记与登记取数四签。 */
export function ChannelSelectionDecisionsPage() {
  const [tab, setTab] = useTabViewState('ChannelSelectionDecisionsPage.tab', 'tied');
  const [ruling, setRuling] = useState<GuidedFormValues | undefined>(undefined);
  const [pickNonce, setPickNonce] = useState(0);
  return (
    <RegistrationRefreshScope>
      <Tabs value={tab} onValueChange={setTab} className="flex-1 flex flex-col overflow-hidden gap-0 bg-idpxyz-editor">
        <TabsList className="px-4 shrink-0">
          <TabsTrigger value="tied">并列的择优</TabsTrigger>
          <TabsTrigger value="ruling">裁决并列</TabsTrigger>
          <TabsTrigger value="sourcings">取数登记</TabsTrigger>
          <TabsTrigger value="sourcing-entry">登记取数</TabsTrigger>
        </TabsList>
        <TabsContent value="tied" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <TiedDecisions
            onRule={(decision, candidate) => {
              setRuling(tieRulingPrefill(decision, candidate));
              setPickNonce((nonce) => nonce + 1);
              setTab('ruling');
            }}
          />
        </TabsContent>
        {/* forceMount:回并列签再点一家,填了一半的包裹与依据还在。 */}
        <TabsContent value="ruling" forceMount className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <MultiRegistrationPanel
            moduleId="channel-selection-decisions"
            targets={[tieRulingTarget]}
            problemNote={channelSelectionEntryProblemNote}
            prefillByTarget={{ [tieRulingTarget.id]: ruling }}
            pickNonce={pickNonce}
          />
        </TabsContent>
        <TabsContent value="sourcings" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <ChannelSelectionSourcingsView />
        </TabsContent>
        <TabsContent value="sourcing-entry" className="flex-1 flex flex-col overflow-hidden data-[state=inactive]:hidden">
          <SourcingEntry />
        </TabsContent>
      </Tabs>
    </RegistrationRefreshScope>
  );
}

const loadChannelProducts = () => listChannelProducts({ pageSize: 200 });
const loadScopeNames = () => listScopeNames();
const loadPriceCards = () => listPriceCards({ pageSize: 200 });
const loadChannelAccountUses = () => listChannelAccountUses({ pageSize: 200 });
const loadSupplierAgreements = () => listSupplierAgreements({ pageSize: 200 });

/**
 * 登记取数签：候选渠道从渠道产品册里选；商业范围、计价范围、授权、协议与价卡方案各挂建议值，授权与协议按这一行的候选渠道
 * 收窄、价卡方案按这一行的协议收窄。哪本册读不到，那几格就只能手填；候选渠道册读不到退回手填编号。
 */
function SourcingEntry() {
  const products = useRegisterRead('party', loadChannelProducts).answer;
  const scopes = useRegisterRead('party', loadScopeNames).answer;
  const cards = useRegisterRead('pricing', loadPriceCards).answer;
  const uses = useRegisterRead('party', loadChannelAccountUses).answer;
  const agreements = useRegisterRead('party', loadSupplierAgreements).answer;
  const channels = products?.kind === 'outcome' ? channelProductOptionsOf(products.body.channelProducts, new Map(), new Date()) : null;
  const registers: SourcingRegisters = {
    ...emptySourcingRegisters,
    ...(scopes?.kind === 'outcome' ? { scopes: scopes.body.scopes } : {}),
    ...(cards?.kind === 'outcome' ? { priceCards: cards.body.cards } : {}),
    ...(uses?.kind === 'outcome' ? { authorizations: uses.body.channelAccountUses } : {}),
    ...(agreements?.kind === 'outcome' ? { agreements: agreements.body.agreements } : {}),
    ...(products?.kind === 'outcome' ? { channelProducts: products.body.channelProducts } : {}),
  };
  return (
    <MultiRegistrationPanel
      moduleId="channel-selection-decisions"
      targets={[channelSelectionSourcingTargetWith(channels, registers)]}
      problemNote={channelSelectionEntryProblemNote}
    />
  );
}

type RuleTie = (decision: ChannelSelectionDecisionRecord, candidate: string) => void;

function TiedDecisions({ onRule }: { onRule: RuleTie }) {
  // 收窄入参分两格:输入框里的草稿与已提交的那一个。合成一格就会逐键触发查询,而每问一次都是一次真请求。
  const [subject, setSubject] = useTabViewState<ChannelSelectionSubjectFilter | undefined>('TiedDecisions.subject', undefined);
  const [scopeDraft, setScopeDraft] = useState(subject?.scope ?? '');
  const [mappingDraft, setMappingDraft] = useState(subject?.mapping ?? '');
  const [view, setView] = useTabViewState<TiedChannelSelectionView>('TiedDecisions.view', 'awaiting');
  const { answer, pagination, retry } = useCatalogueCursor('channel-selection', tiedChannelSelectionConditions(view, subject), listTiedChannelSelectionDecisions, 'listTiedChannelSelectionDecisions');
  // 地址上的检索词是决定号:从出面单的答复点过来时直接打开那一条。
  const [addressedDecision, changeAddress] = useAddressKeyword();
  const [inspecting, selectDecision] = useTabViewState<string | null>('TiedDecisions.selected', addressedDecision.trim() === '' ? null : addressedDecision.trim());
  const [inspectDraft, setInspectDraft] = useState('');
  useEffect(() => {
    if (addressedDecision.trim() !== '') selectDecision(addressedDecision.trim());
  }, [addressedDecision, selectDecision]);
  const setInspecting = (id: string | null) => {
    if (addressedDecision) changeAddress('');
    selectDecision(id);
  };

  const body = answer?.kind === 'outcome' ? answer.body : null;
  const rows = body ? decisionRowsOf(body) : [];

  // 两个都填才收窄:服务端只给一半答 400,那条 400 说的是「你问错了」,页面不替它兜成「没收窄」。
  const draftComplete = scopeDraft.trim() !== '' && mappingDraft.trim() !== '';
  const applySubject = () => {
    if (!draftComplete) return;
    setSubject({ scope: scopeDraft.trim(), mapping: mappingDraft.trim() });
  };
  const clearSubject = () => {
    setScopeDraft('');
    setMappingDraft('');
    setSubject(undefined);
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden bg-idpxyz-editor">
      <ListPageTemplate<DecisionRow>
        title={info.title}
        description={
          view === 'unselected'
            ? '出面单时一个渠道都没选出来的择优;点一行看每个渠道为什么出局、该去补什么。'
            : '几家并列、选不出唯一一家的择优;点一行看比较结果,在并列的那一家上点「裁给它」。'
        }
        headerActions={
          <div className="flex items-center gap-2">
            <Input
              value={inspectDraft}
              className="font-mono type-body w-[220px]"
              placeholder="按决定号查看"
              onChange={(event) => setInspectDraft(event.target.value)}
            />
            <Button variant="outline" disabled={inspectDraft.trim() === ''} onClick={() => setInspecting(inspectDraft.trim())}>
              查看
            </Button>
          </div>
        }
        filters={
          <>
            <button type="button" className={chipClass(view === 'awaiting')} onClick={() => setView('awaiting')}>
              等人裁
            </button>
            <button type="button" className={chipClass(view === 'tied')} onClick={() => setView('tied')}>
              全部并列
            </button>
            <button type="button" className={chipClass(view === 'unselected')} onClick={() => setView('unselected')}>
              没选出的
            </button>
            <Input
              value={scopeDraft}
              className="font-mono type-body w-[200px]"
              placeholder="商业范围"
              onChange={(event) => setScopeDraft(event.target.value)}
            />
            <Input
              value={mappingDraft}
              className="font-mono type-body w-[200px]"
              placeholder="产品—渠道映射"
              onChange={(event) => setMappingDraft(event.target.value)}
            />
            <button type="button" className={chipClass(draftComplete)} onClick={applySubject} disabled={!draftComplete}>
              只看这个范围
            </button>
            {subject ? (
              <button type="button" className={chipClass(false)} onClick={clearSubject}>
                看全部
              </button>
            ) : null}
          </>
        }
        // 计数只在拿到业务答案后显示,未配置态不报「0 行」;整册多少条在翻页条上,这里只数本页。
        filterSummary={body ? `本页 ${rows.length} 条${subject ? '(已收窄)' : ''}` : undefined}
        columns={view === 'unselected' ? unselectedColumns : columns}
        rows={rows}
        rowKey={(row) => row.key}
        pagination={pagination}
        onRowClick={(row) => setInspecting(row.decisionId)}
        viewState={tiedListViewState(answer, view, subject, rows.length, retry, {
          module: info,
          endpoint: `GET /channel-selection-decisions?view=${view}`,
        })}
      />
      {inspecting ? (
        <DecisionPanel
          // 换一条决定时重建面板:上一条的候选留着会让人把 A 的出局因由读成 B 的。
          key={inspecting}
          decisionId={inspecting}
          onRule={onRule}
          onClose={() => setInspecting(null)}
        />
      ) : null}
    </div>
  );
}

/**
 * 一条决定的逐候选面板。走单份分支(`?decisionId=`)而不是复用列表行上的候选:列表只列并列冲突,按标识
 * 查看要能拿到不在列表里的决定(选出唯一者的、无人参选的),两条分支各自是读面的一半。
 */
function DecisionPanel({ decisionId, onRule, onClose }: { decisionId: string; onRule: RuleTie; onClose: () => void }) {
  const [answer, setAnswer] = useState<ApiResult<ChannelSelectionDecisionResponseBody> | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setAnswer(null);
    void findChannelSelectionDecision(decisionId).then((result) => {
      if (!cancelled) setAnswer(result);
    });
    return () => {
      cancelled = true;
    };
  }, [decisionId, reloadKey]);

  const state = decisionDetailState(answer, decisionId);

  return (
    <Card className="m-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          这次择优的结果 <CodeRef value={decisionId} title="决定号" />
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <DecisionPanelBody state={state} onRule={onRule} retry={() => setReloadKey((value) => value + 1)} />
        <div>
          <Button variant="outline" onClick={onClose}>
            收起
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function DecisionPanelBody({ state, onRule, retry }: { state: DecisionDetailState; onRule: RuleTie; retry: () => void }) {
  switch (state.kind) {
    case 'loading':
      return <p className="type-body leading-4 text-idpxyz-textMuted">读取中…</p>;
    case 'notVisible':
      return (
        <div className="type-body leading-4 text-idpxyz-textMuted">
          没有这条决定,可能是号填错了;请核对后再查。
          <TechnicalDetails
            rows={[
              { label: '决定标识', value: state.decisionId },
              { label: 'HTTP 状态', value: '404' },
              { label: '问题码', value: 'CHANNEL_SELECTION_DECISION_NOT_VISIBLE' },
            ]}
          />
        </div>
      );
    case 'unconfigured':
      return (
        <div className="type-body leading-4 text-idpxyz-textMuted">
          管理台还没接上操作者登录渠道,读不到这条决定;请部署的人配置后再试。
          <TechnicalDetails
            rows={[
              { label: 'HTTP 状态', value: '403' },
              { label: '问题码', value: 'ACCESS_CHANNEL_NOT_CONFIGURED' },
            ]}
          />
        </div>
      );
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={state.kind} />;
    case 'error':
      return (
        <div className="flex flex-col gap-1 type-body leading-4 text-idpxyz-textMuted">
          <div className="flex items-center gap-3">
            <span>{state.message}</span>
            {state.canRetry ? (
              <Button variant="outline" onClick={retry}>
                重试
              </Button>
            ) : null}
          </div>
          <TechnicalDetails rows={state.technical} />
        </div>
      );
    case 'decision': {
      const decision = state.decision;
      const candidates = candidateRowsOf(decision);
      const rulable = tieRulable(decision);
      const standingNote = tieStandingNote(decision) ?? unselectedStandingNote(decision);
      const unselected = decision.conclusion === 'NONE_QUALIFIED';
      return (
        <>
          <p className="type-body leading-4 text-idpxyz-text">
            结论:<strong>{wordOf(conclusionLabels, decision.conclusion)}</strong>
            {decision.selectedCandidate ? (
              <>
                ,选中 <span className="font-mono">{decision.selectedCandidate}</span>
              </>
            ) : null}
            ;比法:{wordOf(ruleLabels, decision.rule)};比较时间 {formatInstant(decision.decidedAt)}
            {decision.parcel ? (
              <>
                ;包裹 <ParcelNo parcelId={decision.parcel} />
              </>
            ) : null}
            {decision.shipmentRequest ? (
              <>
                ;运单{' '}
                <a className="text-idpxyz-link hover:underline" href={shipmentDetailHash(decision.shipmentRequest)}>
                  <ShipmentNo shipmentRequestId={decision.shipmentRequest} documentNumber={decision.documentNumber} />
                </a>
              </>
            ) : null}
            。
          </p>
          {standingNote ? <p className="type-body leading-4 text-idpxyz-text">{standingNote}</p> : null}
          {decision.ruling ? (
            <p className="type-body leading-4 text-idpxyz-text">
              已裁给 <span className="font-mono">{decision.ruling.candidate}</span>;依据:{decision.ruling.basis};裁的人{' '}
              <span className="font-mono" title={decision.ruling.ruledBy}>
                {rulerWords(decision.ruling.ruledBy)}
              </span>
              ;裁决时间 {formatInstant(decision.ruling.ruledAt)}。
            </p>
          ) : null}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>候选渠道</TableHead>
                <TableHead className="w-[88px]">结果</TableHead>
                <TableHead>出局原因</TableHead>
                {unselected ? <TableHead>怎么办</TableHead> : null}
                {rulable ? <TableHead className="w-[96px]">裁决</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {candidates.map((row, index) => (
                <TableRow key={row.key}>
                  <TableCell className="font-mono type-body">{row.values.candidate}</TableCell>
                  <TableCell>
                    <StatusPill code={decision.candidates[index]?.outcome ?? ''} label={row.values.outcome} />
                  </TableCell>
                  <TableCell>{row.values.exclusion || '—'}</TableCell>
                  {unselected ? <TableCell>{row.values.advice || '—'}</TableCell> : null}
                  {rulable ? (
                    <TableCell>
                      {decision.candidates[index]?.outcome === 'TIED' ? (
                        <Button variant="outline" size="sm" onClick={() => onRule(decision, decision.candidates[index].candidate)}>
                          裁给它
                        </Button>
                      ) : null}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {/* 择优时的评价是现算现比的试算，不落 parcel-pricing 的价格评价，按评价引用去那页查不到；这里如实说只留比较结果。 */}
          <p className="type-caption text-idpxyz-textMuted">报价金额不留在这条决定上:择优时按取数登记的采购价卡现算现比,只留比较结果。</p>
          <TechnicalDetails rows={decisionTechnicalRows(decision)} />
        </>
      );
    }
  }
}
