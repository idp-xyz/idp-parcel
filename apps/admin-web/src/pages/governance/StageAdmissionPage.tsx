import { useTabViewState } from '../../templates/workspace-view-state';
import { useRef, useState, type ReactNode } from 'react';
import { PauseCircle, RefreshCw } from 'lucide-react';
import { PageHeader, PageHeaderActions, PageHeaderContent, PageHeaderDescription, PageHeaderTitle } from '@idpxyz/ui-patterns';
import { Button, Tabs, TabsList, TabsTrigger } from '@idpxyz/ui-primitives';
import type { TemplateViewState } from '../../templates';
import { StateSlot } from '../../templates/state-slot';
import { moduleInfoById } from '../../navigation';
import { StatusPill } from '../../components/StatusPill';
import { statusToneBanner, statusToneText } from '../../components/status-tone';
import type { ApiResult } from '../catalogue-api';
import type { CataloguePage } from '../catalogue-query';
import { formatInstant } from '../catalogue-view';
import { CursorPagerBar, pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor, type CatalogueCursor } from '../use-catalogue-cursor';
import { useRegisterRead } from '../use-register-read';
import { stageLabel } from './stage-review-view';
import {
  listAuthorityIntervals,
  listResumptions,
  listStageReviews,
  listSuspensions,
  listTakeovers,
  readAdmissionCoverage,
  readLatestStageReviews,
  readUnresumedSuspensions,
  type AdmissionCoverageResponseBody,
  type GovernanceRegisterConditions,
} from './api';
import { summarizeCoverage, suspensionLine } from './admission-coverage-view';
import { AdmissionCoveragePanel } from './AdmissionCoveragePanel';
import { GovernanceActions } from './GovernanceActions';
import { ProposalsPanel } from './ProposalsPanel';
import { EmptyRegister } from './record-parts';
import { AuthorityIntervalTable, ResumptionRecords, StageReviewRecords, SuspensionRecords, TakeoverRecords, VerdictPill, verdictRemark } from './register-records';
import { listProposals, listScopeNames } from './registration-api';
import { ScopeNameDialog, ScopeNamesProvider } from './ScopeNames';
import { knownScopes, scopeNamesOf } from './scope-names';
import { useMayMakeDecision } from '../use-operator-grants';
import { SidePane } from './SidePane';
import { scopesInUse, suggestedScope, writeOptionsOf } from './registration-forms';
import { useActingOperator } from './use-acting-operator';

// 主责上下文与场景出处的唯一来源是 navigation 的 moduleInfoById，只读引用，不抄第二份。
const info = moduleInfoById['stage-admission'];

// 本页接 GET /governance-registers 五册（票 admin-skeleton-closure-batch/02 阶段二，
// 接管册 ADR-0155）。
// 旧骨架「归属尚未裁定，不在本管理台接线」的未配置文案由 ADR-0083 取代：归属已裁定
// ——受众是运营方的治理操作员（与运行 parcel-governance-register 的是同一方，
// syn-wall-door-audit 票 12），承载面就是本管理台（ADR-0020），此前错的不是位置，
// 是页面没把作用域说出口。本页依 ADR-0083 Decision 四明示：登记的是产品实例级治理
// 事实（本产品此刻拿什么去评审、谁在写生产），不按租户隔离。
//
// 版式照公司主体页：页头、一行现状、下面左右两栏，都从同一条左边线起、占满屏幕。左栏是办事与查册的地方，一排页签——
// 生产写入放行（没放行的就地办）与五本册，一次摆一本；右栏是不管翻到哪一册都要在的：等人确认的提议、最近的阶段决定、
// 办理规则与名词说明。没有用 DetailPageTemplate：它的内容列限宽居中，而页签贴左，宽屏上页签在左、内容悬在中间，对不上。
// 只摆五册时这一页读起来像日志：人要的是「现在能不能写生产」，而答这一问的准入对照根本不在这五册里。放行情况读准入现状
// 读口，按本会话所在公司作答；阶段决定与暂停是整个产品实例一本。
//
// 登记动作在本页（2026-12-10 定）：开通（准入对照连同生产权威区间）与暂停一人即成；阶段评审、恢复、接管与改归范围一人提议、另一位
// 操作者确认才落册。每一种写是一种运营决定，逐人授予；登记走受控命令行同一条执行链，命令行仍可用，两条路登的是同一本册。
//
// 五册的读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/14）：各册按游标各自翻页，翻页条在册下；条数取答复的
// total，是整册的数，不是这一页的行数。读口另收 q，生产权威区间与暂停两册还各放了一维状态（open、resumed，
// ports.AuthorityIntervalRegistryPages 与 SuspensionRegistryPages）；本页各册没有检索框也没有筛选条，只接翻页。

const noConditions: GovernanceRegisterConditions = {};

/**
 * 重读在途时照旧交出上一次答到的。读口的钩子一重读就先交回空，页面若照着空去画，放行清单会整块换成「尚未配置」再换回来，
 * 开在清单上的开通对话框连同刚答回来的结果一起被卸掉——人办完一件事，恰好看不到它办成了没有。
 */
function useLastAnswer<Answer>(answer: Answer | null): Answer | null {
  const last = useRef(answer);
  if (answer !== null) last.current = answer;
  return last.current;
}

/**
 * 一册的内容。翻页在途只这一册显读取中；册空给一块说明；翻过第一页答出零行说的是「往后没有了」，不是册空——册只增不减，
 * 多半碰不到，碰到了照实说。翻页条不在这里：它钉在左栏底（registerPager），不跟着内容滚。
 */
function registerContent(cursor: CatalogueCursor<{ page: CataloguePage }>, rowCount: number, empty: { title: string; hint: string }, records: ReactNode) {
  if (cursor.answer === null) return <p className="py-6 type-body text-idpxyz-textMuted">正在读取…</p>;
  if (rowCount > 0) return records;
  if (pastFirstPage(cursor.pagination)) return <p className="type-body text-idpxyz-textMuted">后面没有更多登记了，请往前翻页。</p>;
  return <EmptyRegister title={empty.title} hint={empty.hint} />;
}

/** 一册的翻页条：有行，或翻过了第一页（好往回翻）才出；册空不出。 */
function registerPager(cursor: CatalogueCursor<{ page: CataloguePage }>, rowCount: number): ReactNode {
  if (cursor.answer === null || cursor.pagination === undefined) return null;
  return rowCount > 0 || pastFirstPage(cursor.pagination) ? <CursorPagerBar pagination={cursor.pagination} /> : null;
}

/** 一册的条数：整册的 total；没答到业务答案、或读口不给总数时不报数。 */
function registerCount(answer: ApiResult<{ page: CataloguePage }> | null): number | null {
  return answer?.kind === 'outcome' ? answer.body.page.total : null;
}

/**
 * 试点治理：概要签答现状并办登记，登记记录签是产品实例级治理登记册的五册原文（ADR-0083）——阶段评审决定、生产权威区间、
 * 暂停决定、恢复决定、对象级接管；恢复与接管的盘点明细住 jsonb，属详情读法，本页列引用与时点。
 */
export function StageAdmissionPage() {
  const intervalsCursor = useCatalogueCursor('governance', noConditions, listAuthorityIntervals, 'listAuthorityIntervals');
  const suspensionsCursor = useCatalogueCursor('governance', noConditions, listSuspensions, 'listSuspensions');
  const resumptionsCursor = useCatalogueCursor('governance', noConditions, listResumptions, 'listResumptions');
  const takeoversCursor = useCatalogueCursor('governance', noConditions, listTakeovers, 'listTakeovers');
  const reviewsCursor = useCatalogueCursor('governance', noConditions, listStageReviews, 'listStageReviews');
  // 页头指标各读一次，与登记记录签里各册的翻页互不牵连：人翻到阶段决定第二页，页头的「最近阶段决定」不该跟着变。
  const coverage = useRegisterRead('governance', readAdmissionCoverage);
  const latestReviews = useRegisterRead('governance', readLatestStageReviews);
  const unresumed = useRegisterRead('governance', readUnresumedSuspensions);
  // 提议册不进整页的页面态：它读不到只是那一张卡说读不到，不该把现状与五册一起挡掉。
  const proposals = useRegisterRead('governance', listProposals);
  // 名称表同提议册一样不进整页的页面态：读不到时各处照旧显示范围编号，页面照常可用。
  const scopeNameRead = useRegisterRead('governance', listScopeNames);
  const shownScopeNames = useLastAnswer(scopeNameRead.answer);
  const mayNameScopes = useMayMakeDecision('GOVERNANCE_ADMISSION_OPENING');
  const [namingScope, setNamingScope] = useState<string | null>(null);
  const shownCoverage = useLastAnswer(coverage.answer);
  const shownLatestReviews = useLastAnswer(latestReviews.answer);
  const shownUnresumed = useLastAnswer(unresumed.answer);
  const shownProposals = useLastAnswer(proposals.answer);
  const acting = useActingOperator();
  const [tab, setTab] = useTabViewState('StageAdmissionPage.tab', 'admission');
  const cursors = [reviewsCursor, intervalsCursor, suspensionsCursor, resumptionsCursor, takeoversCursor];
  const reads = [coverage, latestReviews, unresumed];
  const answers: Array<ApiResult<unknown> | null> = [
    ...cursors.map((cursor) => cursor.answer),
    ...reads.map((read) => read.answer),
  ];
  // 重试一次重取页头指标、提议与五册，各册取各自此刻所在的那一页。
  const retry = () => {
    cursors.forEach((cursor) => cursor.retry());
    reads.forEach((read) => read.reload());
    proposals.reload();
    scopeNameRead.reload();
  };
  const reading = answers.some((answer) => answer === null) || proposals.answer === null;
  // 头一次都答到之前整页显加载中；之后重读在途照旧摆上一次答到的，整页不回加载态。
  const [settled, setSettled] = useState(false);
  if (!settled && answers.every((answer) => answer !== null)) setSettled(true);

  // 五册合成一个页面态。接入那一格（未配置、需要登录、没有授予）优先于错误：五册共用同一个 Intake，
  // 那是对整个读取入口的确定陈述；错误态只取第一个失败册的事实，重试一次重取五册。
  let viewState: TemplateViewState = { kind: 'ready' };
  const unconfigured = answers.find((answer) => answer?.kind === 'unconfigured');
  const refused = answers.find(
    (answer) => answer?.kind === 'loginRequired' || answer?.kind === 'notGranted',
  );
  const failed = answers.find(
    (answer) =>
      answer !== null &&
      answer.kind !== 'outcome' &&
      answer.kind !== 'unconfigured' &&
      answer.kind !== 'loginRequired' &&
      answer.kind !== 'notGranted',
  );
  if (unconfigured) {
    viewState = {
      kind: 'unconfigured',
      title: '访问通道尚未配置',
      description: '治理登记的读取入口当前不可用。这不表示「暂无登记」。',
      facts: {
        owner: info.owner,
        source: info.source,
        unlock: '配置该上下文的访问通道后重新查询；页面不会用演示数据代替。',
      },
    };
  } else if (refused) {
    viewState = { kind: refused.kind, facts: { owner: info.owner, source: info.source } };
  } else if (failed) {
    viewState =
      failed.kind === 'transport'
        ? {
            kind: 'error',
            title: '暂时读不到治理登记',
            description: failed.message,
            onRetry: retry,
          }
        : {
            kind: 'error',
            title: failed.kind === 'noAnswer' ? '系统暂时没能读出治理登记' : '读取方式有问题',
            // 4xx 带回的理由散文（如游标与条件不符）原样接在后面，不查表。
            description:
              failed.kind === 'noAnswer'
                ? '请稍后重试，重试会重新读取现状与五本登记。'
                : `请刷新页面后重试；仍然不行请联系系统管理员（错误码 ${failed.code}）。${failed.kind === 'callerProblem' && failed.detail ? ` ${failed.detail}` : ''}`,
            onRetry: failed.kind === 'noAnswer' ? retry : undefined,
          };
  } else if (!settled) {
    viewState = { kind: 'loading' };
  }

  const bodyOf = <Body,>(answer: ApiResult<Body> | null): Body | null => (answer?.kind === 'outcome' ? answer.body : null);
  const intervals = bodyOf(intervalsCursor.answer)?.intervals ?? [];
  const suspensions = bodyOf(suspensionsCursor.answer)?.suspensions ?? [];
  const resumptions = bodyOf(resumptionsCursor.answer)?.resumptions ?? [];
  const takeovers = bodyOf(takeoversCursor.answer)?.takeovers ?? [];
  const reviews = bodyOf(reviewsCursor.answer)?.reviews ?? [];

  const coverageBody: AdmissionCoverageResponseBody | null = bodyOf(shownCoverage);
  const scopeNames = scopeNamesOf(bodyOf(shownScopeNames)?.names ?? []);
  const coverageSummary = coverageBody?.configured ? summarizeCoverage(coverageBody) : null;
  const latestReviewRows = bodyOf(shownLatestReviews)?.reviews ?? [];
  const latestReview = latestReviewRows[0];
  const unresumedRows = bodyOf(shownUnresumed)?.suspensions ?? [];
  const unresumedTotal = bodyOf(shownUnresumed)?.page.total ?? null;
  const pendingProposals = bodyOf(shownProposals)?.proposals.filter((proposal) => proposal.state === 'PENDING').length ?? null;

  // 现状一行只放读口原样给的：结论取阶段决定册头一行，暂停取未恢复那一问的 total，放行数取准入现状读口（它不分页、一次给全）。
  const facts: { label: string; value: ReactNode }[] = [
    {
      label: '最近阶段决定',
      value: latestReview ? (
        <span className="flex flex-wrap items-center gap-2">
          <VerdictPill verdict={latestReview.verdict} />
          <span className="font-normal text-idpxyz-text">{verdictRemark(latestReview)}</span>
        </span>
      ) : (
        '暂无'
      ),
    },
    { label: '未恢复的暂停', value: unresumedRows.length === 0 ? '无' : <StatusPill label={`${unresumedTotal ?? unresumedRows.length} 项`} tone="bad" /> },
    {
      label: '已放行的生产写入',
      value: coverageSummary ? (
        <span className="tabular-nums">
          {coverageSummary.admitted}
          <span className="font-normal text-idpxyz-textMuted"> / {coverageSummary.total} 项</span>
        </span>
      ) : coverageBody ? (
        '未配置'
      ) : (
        '—'
      ),
    },
    { label: '待确认的提议', value: pendingProposals === null ? '—' : pendingProposals === 0 ? '无' : <span className="tabular-nums">{pendingProposals} 条</span> },
  ];
  const suspension = suspensionLine(unresumedRows, unresumedTotal, new Date());

  const admission =
    coverageBody === null || coverageSummary === null ? (
      <div>
        <p className="type-body text-idpxyz-text">本产品在治理登记册中的身份尚未配置。</p>
        <p className="mt-1 type-caption leading-5 text-idpxyz-textMuted">这是一项部署参数。配置之前本公司的生产写入一项都不放行；配置后这里按类别列出。</p>
      </div>
    ) : (
      <AdmissionCoveragePanel
        body={coverageBody}
        summary={coverageSummary}
        // 候选是本公司对照用着的，加上起过名还没用上的（阶段评审先定下、还没往里放行的范围）。
        scopes={knownScopes(scopeNames, scopesInUse(coverageBody))}
        scopeFor={(writes) => suggestedScope(coverageBody, writes)}
        // 最近一次阶段决定是 Go 才给引用：后面跟着一条 No-Go 的旧 Go 不再是放行的依据。
        basisSuggestion={
          latestReview?.verdict === 'GO'
            ? `${stageLabel(latestReview.stage)}阶段评审 ${latestReview.objective} 于 ${formatInstant(latestReview.decidedAt, { precision: 'day' })} 决定 Go`
            : undefined
        }
        onChanged={retry}
      />
    );

  const howToRegister = '可由页头的「发起提议」办理，也可以由管理员用命令行工具登记。';
  const sections: { id: string; title: string; description: string; count: ReactNode; content: ReactNode; pager?: ReactNode }[] = [
    {
      id: 'admission',
      title: '生产写入放行',
      description: '本公司提交的每一项生产写入都要先放行，系统才会接受。' + (coverageBody?.at ? `数据截至 ${formatInstant(coverageBody.at, { precision: 'minute' })}。` : ''),
      count: coverageSummary ? `${coverageSummary.admitted}/${coverageSummary.total}` : null,
      content: admission,
    },
    {
      id: 'stage-review',
      title: '阶段决定',
      description: '每次阶段评审对一个试点范围（连同当时的配置与规则）作出的 Go 或 No-Go 决定，登记后不可更改。No-Go 写明处理方式；Go 列出保留的偏差，每件都有责任人和关闭期限。',
      count: registerCount(reviewsCursor.answer),
      pager: registerPager(reviewsCursor, reviews.length),
      content: registerContent(reviewsCursor, reviews.length, { title: '暂无阶段决定', hint: `阶段评审确认后，决定会登记在这里。${howToRegister}` }, <StageReviewRecords reviews={reviews} />),
    },
    {
      id: 'authority-intervals',
      title: '生产权威区间',
      description: '哪个对象范围上的哪一项写入，在哪段时间由谁在生产上写入。没有截止时间的持续有效。',
      count: registerCount(intervalsCursor.answer),
      pager: registerPager(intervalsCursor, intervals.length),
      content: registerContent(
        intervalsCursor,
        intervals.length,
        { title: '暂无生产权威区间', hint: '在「生产写入放行」页签放行写入时，会同时登记对应的区间；阶段评审与接管也可以带出区间。' },
        <AuthorityIntervalTable intervals={intervals} />,
      ),
    },
    {
      id: 'suspensions',
      title: '暂停',
      description: '暂停拦住指定范围版本上的新委托纳入，登记后立即生效；不取消、不回退在途的货物。',
      count: registerCount(suspensionsCursor.answer),
      pager: registerPager(suspensionsCursor, suspensions.length),
      content: registerContent(
        suspensionsCursor,
        suspensions.length,
        { title: '暂无暂停登记', hint: '需要立即拦住某个范围上的新委托时，由页头的「登记暂停」办理，一人即可完成。' },
        <SuspensionRecords
          suspensions={suspensions}
          unresumedIds={new Set(unresumedRows.map((row) => row.suspensionId))}
          unresumedComplete={unresumedTotal !== null && unresumedTotal <= unresumedRows.length}
        />,
      ),
    },
    {
      id: 'resumptions',
      title: '恢复',
      description: '恢复解除一条指名的暂停，需有放行证据和一致性核对。这里列出引用与时间，不含盘点明细。',
      count: registerCount(resumptionsCursor.answer),
      pager: registerPager(resumptionsCursor, resumptions.length),
      content: registerContent(resumptionsCursor, resumptions.length, { title: '暂无恢复登记', hint: `有暂停需要解除时，恢复确认后会登记在这里。${howToRegister}` }, <ResumptionRecords resumptions={resumptions} />),
    },
    {
      id: 'takeover',
      title: '接管',
      description: '原来那条线确实无法继续写入时，指定对象范围改由新的一条线写入。这里列出停写证据、期间与时间，不含盘点明细。',
      count: registerCount(takeoversCursor.answer),
      pager: registerPager(takeoversCursor, takeovers.length),
      content: registerContent(takeoversCursor, takeovers.length, { title: '暂无接管登记', hint: `接管确认后会登记在这里。${howToRegister}` }, <TakeoverRecords takeovers={takeovers} />),
    },
  ];

  const active = sections.find((section) => section.id === tab) ?? sections[0];
  // 右栏列的范围：本公司对照用着的在前，其次是最近阶段决定、暂停与此刻翻到的区间页上出现的，最后是起过名还没用上的。
  const listedScopes = knownScopes(
    scopeNames,
    scopesInUse(coverageBody),
    latestReviewRows.map((review) => review.scope),
    unresumedRows.map((row) => row.scope),
    intervals.map((interval) => interval.objectScope),
  );

  return (
    <ScopeNamesProvider names={scopeNames}>
    <div className="flex flex-1 flex-col overflow-hidden bg-idpxyz-sidebar">
      <PageHeader>
        <PageHeaderContent>
          <PageHeaderTitle className="shrink-0">试点治理</PageHeaderTitle>
          <PageHeaderDescription>管理本产品的阶段评审、暂停与生产写入的放行</PageHeaderDescription>
        </PageHeaderContent>
        <PageHeaderActions>
          <GovernanceActions
            actingName={acting.name}
            unresumedSuspensionIds={unresumedRows.map((row) => row.suspensionId)}
            formContext={{
              writes: writeOptionsOf(coverageBody),
              scopes: listedScopes.map((scope) => ({ value: scope, label: scopeNames.get(scope)?.name ?? scope })),
              authorities: [...new Set(intervals.map((interval) => interval.authority))],
            }}
            onChanged={retry}
          />
          <Button type="button" variant="ghost" size="sm" onClick={retry} aria-label="重新读取" title="重新读取">
            <RefreshCw className={`h-3.5 w-3.5 ${reading ? 'animate-spin' : ''}`} aria-hidden />
          </Button>
        </PageHeaderActions>
      </PageHeader>
      {viewState.kind !== 'ready' ? (
        <div className="flex flex-1 items-center justify-center overflow-auto bg-idpxyz-editor">
          <StateSlot state={viewState} />
        </div>
      ) : active === undefined ? null : (
        <>
          <dl className="flex shrink-0 flex-wrap items-center gap-x-8 gap-y-1.5 border-b border-idpxyz-border bg-idpxyz-editor px-4 py-2.5">
            {facts.map((fact) => (
              <div key={fact.label} className="flex items-center gap-2 type-body">
                <dt className="text-idpxyz-textMuted">{fact.label}</dt>
                <dd className="font-bold text-idpxyz-textBright">{fact.value}</dd>
              </div>
            ))}
          </dl>
          {unresumedRows.length > 0 ? (
            <div className={`flex shrink-0 items-start gap-3 border-b px-4 py-2.5 ${statusToneBanner.danger}`}>
              <PauseCircle className={`mt-0.5 h-4 w-4 shrink-0 ${statusToneText.danger}`} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="type-body font-bold text-idpxyz-textBright">有未恢复的暂停：{suspension.headline}</p>
                {suspension.detail ? <p className="mt-0.5 break-words type-body text-idpxyz-text">{suspension.detail}</p> : null}
              </div>
              <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => setTab('suspensions')}>
                查看暂停登记
              </Button>
            </div>
          ) : null}
          {/* 宽屏上左右两栏各滚各的；窄屏上右栏排到左栏下面，整页一起滚——等人确认的提议不能因为屏窄就看不见。 */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto xl:flex-row xl:overflow-hidden">
            <div className="flex min-w-0 flex-col xl:flex-1 xl:overflow-hidden">
              <Tabs value={active.id} onValueChange={setTab} className="shrink-0 gap-0">
                <TabsList className="overflow-x-auto px-1" aria-label="放行与登记册">
                  {sections.map((section) => (
                    <TabsTrigger key={section.id} value={section.id} className="shrink-0 px-3">
                      {section.title}
                      {section.count !== null ? <span className="type-caption font-normal tabular-nums text-idpxyz-textMuted">{section.count}</span> : null}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              {/* 滚动条的位置一直留着：各册长短不一，不留位时换册整栏宽度跟着变，内容左右跳。 */}
              <div className="xl:flex-1 xl:overflow-y-auto xl:[scrollbar-gutter:stable]">
                <p className="px-4 pt-3 type-caption text-idpxyz-textMuted">{active.description}</p>
                <div className="p-4">{active.content}</div>
              </div>
              {/* 翻页条钉在左栏底，与公司主体列表同一个位置：册再长也不用滚到底才翻页。 */}
              {active.pager}
            </div>
            <aside className="flex shrink-0 flex-col gap-3 border-t border-idpxyz-border p-4 xl:w-[400px] xl:overflow-y-auto xl:border-l xl:border-t-0 2xl:w-[440px]">
              <SidePane
                proposals={<ProposalsPanel answer={proposals.answer} me={acting.id} onChanged={retry} />}
                pendingProposals={pendingProposals}
                latestReviews={latestReviewRows}
                reviewCount={registerCount(reviewsCursor.answer)}
                onSeeAllReviews={() => setTab('stage-review')}
                scopes={listedScopes}
                onNameScope={mayNameScopes ? setNamingScope : undefined}
              />
            </aside>
          </div>
        </>
      )}
      {namingScope !== null ? (
        <ScopeNameDialog scope={namingScope} current={scopeNames.get(namingScope)} onClose={() => setNamingScope(null)} onNamed={() => scopeNameRead.reload()} />
      ) : null}
    </div>
    </ScopeNamesProvider>
  );

}
