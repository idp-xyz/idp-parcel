import { useState, type ReactNode } from 'react';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@idpxyz/ui-primitives';
import {
  DetailPageTemplate,
  type DetailSection,
  type TemplateViewState,
} from '../../templates';
import { moduleInfoById } from '../../navigation';
import type { ApiResult } from '../catalogue-api';
import type { CataloguePage } from '../catalogue-query';
import { formatInstant, formatRange } from '../catalogue-view';
import { CursorPager, pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor, type CatalogueCursor } from '../use-catalogue-cursor';
import { useRegisterRead } from '../use-register-read';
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
  type AuthorityIntervalRecord,
  type GovernanceRegisterConditions,
  type ResumptionRecord,
  type StageReviewRecord,
  type SuspensionRecord,
  type TakeoverRecord,
} from './api';
import { deviationLines, stageLabel, verdictText } from './stage-review-view';
import {
  coverageHeadline,
  latestDecisionLine,
  standingLabel,
  summarizeCoverage,
  suspensionLine,
  type CoverageSummary,
} from './admission-coverage-view';
import { PrincipalRef } from '../../components/PrincipalRef';
import { labelFor } from '../../vocabulary/status';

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
// 仍选 DetailPageTemplate：治理者看的是「这个产品实例」一个对象，不是从队列里逐条消化的复核件。页分两签：「概要」答现状——
// 最近一次阶段决定、有没有生效中的暂停、本公司的生产写入放行了哪些、没放行的卡在哪一步、跑哪条离线命令补；「登记记录」是
// 五册原文，阶段决定排头。只摆五册时这一页读起来像日志：人要的是「现在能不能写生产」，得自己拿区间册去对，而那一问的另一半
// （准入对照）根本不在这五册里。放行情况读 GET /admission-coverage，按本会话所在公司作答；阶段决定与暂停是整个产品实例一本。
// 决定动作不在本页——登记走受控 CLI，HTTP 命令入口不存在（ADR-0083 Consequences）；headerActions 只放一个重新读取，
// 跑完离线命令回来点它即可。
//
// 五册的读口已迁到 ADR-0144（票 catalogue-read-pagination-rollout/14）：各册按游标各自翻页，翻页条在区块表下；概况里的条数取
// 答复的 total，是整册的数，不是这一页的行数。读口另收 q，生产权威区间与暂停两册还各放了一维状态（open、resumed，
// ports.AuthorityIntervalRegistryPages 与 SuspensionRegistryPages）；本页是逐册的区块小表，没有检索框也没有筛选条，只接翻页，
// 不为它们新加控件。

const noConditions: GovernanceRegisterConditions = {};

/** 五册通用的区块小表：空册如实说「册空」而不是留白——留白读起来像数据缺件。 */
function registryTable<Row>(
  rows: Row[],
  headers: string[],
  renderRow: (row: Row) => ReactNode,
  emptyNote: string,
) {
  if (rows.length === 0) {
    return <p className="type-body text-idpxyz-textMuted">{emptyNote}</p>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          {headers.map((header) => (
            <TableHead key={header}>{header}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>{rows.map(renderRow)}</TableBody>
    </Table>
  );
}

const cellClass = 'font-mono type-body leading-4';

/** 能力与事实种类是封闭码时经词典译成一线的词；带「/」的是租户自定义引用，不是码，原样显示。 */
function kindLabel(code: string): string {
  return code.includes('/') ? code : labelFor(code);
}

// 空册文案五册同句：读取入口已配置是本态与未配置态的分界（ADR-0077 Decision 四）。
const emptyRegisterNote = '还没有登记。登记由管理员用命令行工具完成，本页只看。';

/**
 * 一册的区块内容：这一页的小表，表下一条翻页条。翻页在途只这一区显读取中，别的区照旧；翻过第一页答出零行说的是「往后没有了」，
 * 不是册空——册只增不减，多半碰不到，碰到了照实说、翻页条留着好往回翻。
 */
function registerContent(cursor: CatalogueCursor<{ page: CataloguePage }>, rowCount: number, table: ReactNode) {
  if (cursor.answer === null) return <p className="type-body text-idpxyz-textMuted">正在读取这一页…</p>;
  const past = pastFirstPage(cursor.pagination);
  return (
    <div className="space-y-2">
      {rowCount === 0 && past ? <p className="type-body text-idpxyz-textMuted">这一页往后没有登记了，往前翻看看。</p> : table}
      {cursor.pagination && (rowCount > 0 || past) ? <CursorPager pagination={cursor.pagination} /> : null}
    </div>
  );
}

/** 登记记录签里的一册：与模板给概要签区块的 Card 同一个样子。 */
function RegisterCard({ section }: { section: DetailSection }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{section.title}</CardTitle>
        {section.description && <CardDescription>{section.description}</CardDescription>}
      </CardHeader>
      <CardContent>{section.content}</CardContent>
    </Card>
  );
}

/** 页头一格的两行：主句与一行小字。 */
function twoLines(line: { headline: string; detail?: string }): ReactNode {
  return (
    <div className="space-y-0.5">
      <p>{line.headline}</p>
      {line.detail ? <p className="type-caption text-idpxyz-textMuted break-words">{line.detail}</p> : null}
    </div>
  );
}

/** 按类别的放行表：每一族几项、放了几项、没放几项、谁在提交。 */
function familyTable(summary: CoverageSummary): ReactNode {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>类别</TableHead>
          <TableHead>谁提交</TableHead>
          <TableHead className="text-right">已放行</TableHead>
          <TableHead className="text-right">未放行</TableHead>
          <TableHead className="text-right">共</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {summary.tallies.map((tally) => (
          <TableRow key={tally.family.code}>
            <TableCell className="whitespace-nowrap type-body leading-4">{tally.family.label}</TableCell>
            <TableCell className="type-body leading-4 text-idpxyz-textMuted">{tally.family.submitter}</TableCell>
            <TableCell className="text-right font-mono type-body leading-4 tabular-nums">{tally.admitted}</TableCell>
            <TableCell className={`text-right font-mono type-body leading-4 tabular-nums${tally.blocked > 0 ? ' text-idpxyz-danger' : ''}`}>
              {tally.blocked}
            </TableCell>
            <TableCell className="text-right font-mono type-body leading-4 tabular-nums">{tally.total}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/**
 * 未放行的各项，按族分小节；族内按「卡在哪 + 对象范围」归组，补法每组写一次——同一组十几行各抄一遍同一条命令，人读不出
 * 哪几行其实是一件事。组内各项列名字与登记文件要填的坐标（能力 · 事实类型）。
 */
function blockedGroups(summary: CoverageSummary): ReactNode {
  if (summary.blocked.length === 0) {
    return <p className="type-body text-idpxyz-textMuted">本公司的生产写入全部放行。</p>;
  }
  return (
    <div className="space-y-5">
      {summary.tallies
        .filter((tally) => tally.blocked > 0)
        .map((tally) => (
          <section key={tally.family.code} className="space-y-2">
            <h3 className="type-body font-bold text-idpxyz-textBright">
              {tally.family.label}
              <span className="ml-2 type-caption font-normal text-idpxyz-textMuted">
                {tally.blocked} 项 · {tally.family.submitter}
              </span>
            </h3>
            {summary.blocked
              .filter((group) => group.family.code === tally.family.code)
              .map((group) => (
                <div key={group.key} className="space-y-2 rounded border border-idpxyz-border p-3">
                  <p className="type-body leading-5 text-idpxyz-text">
                    <span className="text-idpxyz-danger">{standingLabel(group.standing)}</span>
                    {group.objectScope ? (
                      <>
                        {' · 对象范围 '}
                        <span className="font-mono break-all">{group.objectScope}</span>
                      </>
                    ) : null}
                    {` · ${group.writes.length} 项`}
                  </p>
                  <div className="space-y-1">
                    <p className="font-mono type-caption break-all text-idpxyz-text">{group.remedy.command}</p>
                    <p className="type-caption text-idpxyz-textMuted">{group.remedy.note}</p>
                  </div>
                  <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
                    {group.writes.map((write) => (
                      <li key={write.key} className="min-w-0 type-body leading-4">
                        <p>{write.label}</p>
                        <p className="font-mono type-caption text-idpxyz-textMuted break-all">
                          {write.capability} · {write.code}
                        </p>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
          </section>
        ))}
    </div>
  );
}

/** 概况里一册的条数：整册的 total；没答到业务答案、或读口不给总数时不报数。 */
function registerCount(answer: ApiResult<{ page: CataloguePage }> | null): string {
  return answer?.kind === 'outcome' && answer.body.page.total !== null ? `${answer.body.page.total} 条` : '—';
}

/**
 * 试点治理：概要签答现状，登记记录签是产品实例级治理登记册的五册原文（ADR-0083）——阶段评审决定、生产权威区间、暂停决定、
 * 恢复决定、对象级接管；恢复与接管的盘点明细住 jsonb，属详情读法，本页列引用与时点。页面只读，不设登记与决定动作。
 */
export function StageAdmissionPage() {
  const intervalsCursor = useCatalogueCursor(noConditions, listAuthorityIntervals);
  const suspensionsCursor = useCatalogueCursor(noConditions, listSuspensions);
  const resumptionsCursor = useCatalogueCursor(noConditions, listResumptions);
  const takeoversCursor = useCatalogueCursor(noConditions, listTakeovers);
  const reviewsCursor = useCatalogueCursor(noConditions, listStageReviews);
  // 现状三格各读一次，与登记记录签里各册的翻页互不牵连：人翻到阶段决定第二页，页头的「最近阶段决定」不该跟着变。
  const coverage = useRegisterRead(readAdmissionCoverage);
  const latestReviews = useRegisterRead(readLatestStageReviews);
  const unresumed = useRegisterRead(readUnresumedSuspensions);
  const cursors = [reviewsCursor, intervalsCursor, suspensionsCursor, resumptionsCursor, takeoversCursor];
  const reads = [coverage, latestReviews, unresumed];
  const answers: Array<ApiResult<unknown> | null> = [
    ...cursors.map((cursor) => cursor.answer),
    ...reads.map((read) => read.answer),
  ];
  // 重试一次重取现状三格与五册，各册取各自此刻所在的那一页。
  const retry = () => {
    cursors.forEach((cursor) => cursor.retry());
    reads.forEach((read) => read.reload());
  };
  // 头一次都答到之前整页显加载中；之后某一册翻页在途，只那一区显读取中（registerContent），整页不回加载态。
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
      description: '治理登记的读取入口当前不可用；这不是「还没有登记」。',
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

  const intervals =
    intervalsCursor.answer?.kind === 'outcome' ? intervalsCursor.answer.body.intervals : [];
  const suspensions =
    suspensionsCursor.answer?.kind === 'outcome' ? suspensionsCursor.answer.body.suspensions : [];
  const resumptions =
    resumptionsCursor.answer?.kind === 'outcome' ? resumptionsCursor.answer.body.resumptions : [];
  const takeovers =
    takeoversCursor.answer?.kind === 'outcome' ? takeoversCursor.answer.body.takeovers : [];
  const reviews = reviewsCursor.answer?.kind === 'outcome' ? reviewsCursor.answer.body.reviews : [];

  const coverageBody: AdmissionCoverageResponseBody | null =
    coverage.answer?.kind === 'outcome' ? coverage.answer.body : null;
  const coverageSummary = coverageBody?.configured ? summarizeCoverage(coverageBody) : null;
  const latestReviewRows = latestReviews.answer?.kind === 'outcome' ? latestReviews.answer.body.reviews : [];
  const unresumedRows = unresumed.answer?.kind === 'outcome' ? unresumed.answer.body.suspensions : [];
  const unresumedTotal = unresumed.answer?.kind === 'outcome' ? unresumed.answer.body.page.total : null;

  const summarySections: DetailSection[] = [
    {
      id: 'coverage-by-family',
      title: '放行情况',
      description:
        '本公司每一类生产写入此刻放行了几项。放行要两样同时在：准入对照把这一项指到一个对象范围，那个范围上有本产品生效中的生产权威区间。' +
        (coverageBody?.at ? `按 ${formatInstant(coverageBody.at)} 的登记算。` : ''),
      content:
        coverageSummary === null ? (
          <p className="type-body text-idpxyz-textMuted">本产品在治理登记册里的身份（部署参数）还没配置，本公司的生产写入一项都不放行；配好之后这里按类别列出。</p>
        ) : (
          familyTable(coverageSummary)
        ),
    },
    ...(coverageSummary === null
      ? []
      : [
          {
            id: 'blocked-writes',
            title: '未放行的写入',
            description:
              '这些写入现在提交会被拒，答 403 OUTSIDE_ADMISSION_SCOPE（不在准入范围）。按「怎么补」在服务器上跑离线命令登记，登完回来点「重新读取」。',
            content: blockedGroups(coverageSummary),
          },
        ]),
  ];

  const registerSections: DetailSection[] = [
    {
      id: 'stage-review',
      title: '阶段决定',
      description:
        '每次阶段评审对一组候选版本给出的 Go 或 No-Go，记下即定、不能改。No-Go 写明怎么处理；Go 列出带着上线的偏差，每件有责任人和关闭期限。',
      content: registerContent(reviewsCursor, reviews.length, registryTable<StageReviewRecord>(
        reviews,
        ['评审目标', '评审时所处阶段', '结论', '带着上线的偏差', '范围版本', '参数快照', '规则版本', '候选版本组', '证据包', '决定人', '决定时间', '生效时间'],
        (row) => (
          <TableRow key={`${row.objective}:${row.candidateSetId}`}>
            <TableCell className={cellClass}>{row.objective}</TableCell>
            <TableCell className="whitespace-nowrap type-body leading-4">{stageLabel(row.stage)}</TableCell>
            <TableCell className="whitespace-nowrap type-body leading-4">{verdictText(row)}</TableCell>
            <TableCell className="type-body leading-4">
              {deviationLines(row).map((line) => (
                <p key={line}>{line}</p>
              ))}
            </TableCell>
            <TableCell className={cellClass}>{row.scope}</TableCell>
            <TableCell className={cellClass}>{row.parameters}</TableCell>
            <TableCell className={cellClass}>{row.rules}</TableCell>
            <TableCell className={cellClass}>{row.candidateSetId}</TableCell>
            <TableCell className={cellClass}>{row.evidencePack}</TableCell>
            <TableCell className={cellClass}><PrincipalRef value={row.decidedBy} /></TableCell>
            <TableCell className={cellClass}>{formatInstant(row.decidedAt)}</TableCell>
            <TableCell className={cellClass}>{formatInstant(row.effectiveAt)}</TableCell>
          </TableRow>
        ),
        emptyRegisterNote,
      )),
    },
    {
      id: 'authority-intervals',
      title: '谁在写生产',
      description: '哪类对象的哪项能力、哪种事实，眼下由哪条线在生产上写；没有截止时间就是现行。',
      content: registerContent(intervalsCursor, intervals.length, registryTable<AuthorityIntervalRecord>(
        intervals,
        ['对象范围', '能力', '事实种类', '由谁写', '生效期间', '登记时间'],
        (row) => (
          <TableRow key={`${row.objectScope}:${row.capability}:${row.factKind}:${row.fromAt}`}>
            <TableCell className={cellClass}>{row.objectScope}</TableCell>
            <TableCell className="whitespace-nowrap type-body leading-4">{kindLabel(row.capability)}</TableCell>
            <TableCell className="whitespace-nowrap type-body leading-4">{kindLabel(row.factKind)}</TableCell>
            <TableCell className={cellClass}>{row.authority}</TableCell>
            <TableCell className={cellClass}>{formatRange(row.fromAt, row.toAt)}</TableCell>
            <TableCell className={cellClass}>{formatInstant(row.insertedAt)}</TableCell>
          </TableRow>
        ),
        emptyRegisterNote,
      )),
    },
    {
      id: 'suspensions',
      title: '暂停',
      description: '暂停立即生效；在途货物怎么处理照登原文。',
      content: registerContent(suspensionsCursor, suspensions.length, registryTable<SuspensionRecord>(
        suspensions,
        ['暂停编号', '范围', '触发来源', '依据', '证据', '执行人', '发生时间', '生效时间', '在途货物怎么办'],
        (row) => (
          <TableRow key={row.suspensionId}>
            <TableCell className={cellClass}>{row.suspensionId}</TableCell>
            <TableCell className={cellClass}>{row.scope}</TableCell>
            <TableCell className={cellClass}>{row.triggerSource}</TableCell>
            <TableCell className={cellClass}>{row.basis}</TableCell>
            <TableCell className={cellClass}>{row.evidence}</TableCell>
            <TableCell className={cellClass}><PrincipalRef value={row.executedBy} /></TableCell>
            <TableCell className={cellClass}>{formatInstant(row.occurredAt)}</TableCell>
            <TableCell className={cellClass}>{formatInstant(row.effectiveAt)}</TableCell>
            <TableCell className="type-body leading-4">{row.inTransitNote}</TableCell>
          </TableRow>
        ),
        emptyRegisterNote,
      )),
    },
    {
      id: 'resumptions',
      title: '恢复',
      description: '恢复要有放行证据和一致性核对；盘点明细另看，这里列引用与时间。',
      content: registerContent(resumptionsCursor, resumptions.length, registryTable<ResumptionRecord>(
        resumptions,
        ['暂停编号', '放行证据', '一致性核对', '盘点时间', '决定人', '决定时间', '生效时间'],
        (row) => (
          <TableRow key={`${row.suspensionId}:${row.decidedAt}`}>
            <TableCell className={cellClass}>{row.suspensionId}</TableCell>
            <TableCell className={cellClass}>{row.releaseEvidence}</TableCell>
            <TableCell className={cellClass}>{row.consistencyCheck}</TableCell>
            <TableCell className={cellClass}>{formatInstant(row.inventoryTakenAt)}</TableCell>
            <TableCell className={cellClass}><PrincipalRef value={row.decidedBy} /></TableCell>
            <TableCell className={cellClass}>{formatInstant(row.decidedAt)}</TableCell>
            <TableCell className={cellClass}>{formatInstant(row.effectiveAt)}</TableCell>
          </TableRow>
        ),
        emptyRegisterNote,
      )),
    },
    {
      id: 'takeover',
      title: '接管',
      description: '原来那条线停写之后，指定范围由新的一条线接着写。这里列停写证据、期间与时间；盘点明细另看。',
      content: registerContent(takeoversCursor, takeovers.length, registryTable<TakeoverRecord>(
        takeovers,
        [
          '对象范围',
          '能力',
          '事实种类',
          '由谁写',
          '生效期间',
          '停写证据',
          '已接受事实',
          '外部未决',
          '实际控制',
          '责任',
          '下一步',
          '盘点时间',
          '生效时间',
        ],
        (row) => (
          <TableRow
            key={`${row.objectScope}:${row.capability}:${row.factKind}:${row.authority}:${row.fromAt}`}
          >
            <TableCell className={cellClass}>{row.objectScope}</TableCell>
            <TableCell className="whitespace-nowrap type-body leading-4">{kindLabel(row.capability)}</TableCell>
            <TableCell className="whitespace-nowrap type-body leading-4">{kindLabel(row.factKind)}</TableCell>
            <TableCell className={cellClass}>{row.authority}</TableCell>
            <TableCell className={cellClass}>{formatRange(row.fromAt, row.toAt)}</TableCell>
            <TableCell className={cellClass}>{row.stopEvidence}</TableCell>
            <TableCell className="type-body leading-4">{row.acceptedFacts}</TableCell>
            <TableCell className="type-body leading-4">{row.pendingExternals}</TableCell>
            <TableCell className="type-body leading-4">{row.actualControl}</TableCell>
            <TableCell className="type-body leading-4">{row.responsibilities}</TableCell>
            <TableCell className="type-body leading-4">{row.nextAction}</TableCell>
            <TableCell className={cellClass}>{formatInstant(row.inventoryTakenAt)}</TableCell>
            <TableCell className={cellClass}>{formatInstant(row.effectiveAt)}</TableCell>
          </TableRow>
        ),
        emptyRegisterNote,
      )),
    },
  ];

  const registerCounts = [
    `阶段决定 ${registerCount(reviewsCursor.answer)}`,
    `谁在写生产 ${registerCount(intervalsCursor.answer)}`,
    `暂停 ${registerCount(suspensionsCursor.answer)}`,
    `恢复 ${registerCount(resumptionsCursor.answer)}`,
    `接管 ${registerCount(takeoversCursor.answer)}`,
  ].join(' · ');

  return (
    <DetailPageTemplate
      title="试点治理"
      description="本产品走到哪个阶段、停没停、本公司的生产写入放行了哪些；没放行的写明卡在哪、怎么补"
      headerActions={
        <Button type="button" variant="outline" size="sm" onClick={retry}>
          重新读取
        </Button>
      }
      meta={[
        { label: '登记方式', value: '管理员用命令行工具登记；本页只看' },
        { label: '登记记录', value: registerCounts },
      ]}
      basicTitle="现状"
      basicFields={[
        { label: '最近阶段决定', value: twoLines(latestDecisionLine(latestReviewRows)) },
        { label: '暂停', value: twoLines(suspensionLine(unresumedRows, unresumedTotal, new Date())) },
        { label: '本公司生产写入', value: coverageBody === null ? '—' : coverageHeadline(coverageBody) },
      ]}
      sections={summarySections}
      tabs={[
        {
          // 固定签表里「登记记录」这一签的稳定名是 identity-revisions：它原为公司主体的身份登记链而立，签上的词说的就是
          // 「一串登记」，五册正是一串只增不改的登记，借这一签而不另立一个同名的签。
          id: 'identity-revisions',
          content: (
            <>
              {registerSections.map((section) => (
                <RegisterCard key={section.id} section={section} />
              ))}
            </>
          ),
        },
      ]}
      viewState={viewState}
    />
  );
}
