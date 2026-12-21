import { useEffect, useState } from 'react';
import { accessRefusalHeadline, isOperatorRefusal } from '../../auth/access-refusal';
import { useRetryWhenChanged } from '../../query/answers';
import type { ApiResult } from '../catalogue-api';
import { CursorPager, pastFirstPage } from '../shipment-request/cursor-pager';
import { useCatalogueCursor } from '../use-catalogue-cursor';
import {
  countPendingSeriesEvaluations,
  listReferenceSeriesCoverage,
  type PendingSeriesEvaluationsResponseBody,
} from './api';
import { coverageNote, coverageRowOf, type CoverageRow } from './coverage-rows';
import { sameSeries, type SeriesKey } from './catalogue-filter';
import { pendingEvaluationsCellOf, pendingEvaluationsNote } from './pending-evaluations';
import { labelOf, reviewDecisionLabels, seriesKindLabels } from './presentation';
import { formatInstant } from '../moment';

interface CoverageSummaryBarProps {
  /**
   * 「一键跳到该序列的复核动作」的落法：点一格，页面把下方目录只看到这条序列（标识 + 种类），
   * 行上的「复核」按钮就收到眼前；再点同一格取消。传 `null` 即取消。
   *
   * 为什么不是直接开复核面板：复核面板吃的是（标识 + 版本 + 登记责任方），而覆盖响应一条序列
   * 一行、没有责任方，「今天没有在用版本」那一格更没有可指的版本——摘要条拿不出一个能直接开
   * 面板的目标，硬拼一个就是替人挑了要复核哪一版。收窄目录让人自己挑，是不造数据的那条路。
   */
  onSelectSeries?: (key: SeriesKey | null) => void;
  /** 当前只看的那条；由页面持有，摘要条只据它高亮与切换。 */
  focusedSeries?: SeriesKey | null;
  /** 登记、更正或复核落册后页面递增它：在用版本跟着复核变，摘要条不重取就还说「待复核」。 */
  reloadToken?: number;
}

/**
 * 参考序列页顶部的覆盖地平线摘要条（票 pricing-reference-series-operations/05 第 3 项）。
 *
 * **它存在的理由是让缺口在当天被看见，而不是月底对账时**——所以它摆在目录之上而不是另开
 * 一页。判读全在 `coverage-rows.ts`（有 node:test 钉着），本组件只负责摆。
 *
 * **三件不做，逐条写明，因为它们看起来都像是顺手就能加的：**
 *
 * 1. **不标黄不标红。** 「剩余低于 N 天告警」的 N 是租户参数（票面第 4 项：机制只把数算
 *    出来摆在读面，阈值留在配置里显式未决）。没有 N 而先上颜色，等于替租户定了一个。
 * 2. **不把两个待办计数合成一个。** 等复核人与等登记方更正的续办动作不同，合成之后看的人
 *    不知道该去找谁。
 * 3. **不隐藏 `asOf`。** 「在用」只对某一刻成立；不把那一刻说出来，这一条摘要就成了一个
 *    看起来永久的权威答案。同一条判据下目录页的状态列被裁为不含「在用」——那一页没有正当
 *    的时刻源，本端点有，代价就是把它显出来。翻页之后每一页各按自己那一问的时刻解，「截至」跟着换。
 *
 * 覆盖读口已迁到 ADR-0144，一条序列一格、按游标翻页；只有不止一页时才在「截至」旁摆翻页钮。读口另有种类一维与按标识的 q，
 * 本条没有对应的筛选条，不另加。
 */
export function CoverageSummaryBar({
  onSelectSeries,
  focusedSeries = null,
  reloadToken = 0,
}: CoverageSummaryBarProps = {}) {
  const { answer, pagination, retry } = useCatalogueCursor('pricing', {}, listReferenceSeriesCoverage, 'listReferenceSeriesCoverage');
  useRetryWhenChanged(reloadToken, retry);
  const [pendingAnswer, setPendingAnswer] =
    useState<ApiResult<PendingSeriesEvaluationsResponseBody> | null>(null);

  useEffect(() => {
    let cancelled = false;
    // 挂起评价数走另一只读口（ADR-0105 Decision 五：伴生读端口，不拓宽覆盖读口）；两次请求各回各的
    // asOf，摆在一起时各标各的时刻，不假装是同一刻。
    void countPendingSeriesEvaluations().then((result) => {
      if (!cancelled) setPendingAnswer(result);
    });
    return () => {
      cancelled = true;
    };
  }, [reloadToken]);

  if (answer === null) return null;

  if (answer.kind !== 'outcome') {
    // 摘要条取不到不挡目录：下面那张表有自己的三态呈现，这里再铺一遍同样的话是噪声。
    // 但**接入那一格（未配置、需要登录、没有授予）要说一句**——静默消失会让人以为这一册没有覆盖问题，而实际上是没问过。
    return (
      <div className="shrink-0 px-4 pt-3 type-body leading-4 text-idpxyz-textMuted">
        {answer.kind === 'unconfigured'
          ? '各项数值还能用多久：没查到，访问通道尚未配置（403）。这是今天没问到，不等于都够用。'
          : isOperatorRefusal(answer)
            ? `各项数值还能用多久：没查到，${accessRefusalHeadline(answer.kind)}。这是今天没问到，不等于都够用。`
            : '各项数值还能用多久：没查到，稍后刷新再看；下方列表照常显示各版本。'}
        <PendingEvaluationsCell answer={pendingAnswer} />
      </div>
    );
  }

  const asOf = answer.body.asOf;
  const rows = answer.body.series.map((record) => coverageRowOf(record, asOf));
  const pager = pagination;
  if (rows.length === 0 && !pastFirstPage(pagination)) {
    return (
      <div className="shrink-0 px-4 pt-3 type-body leading-4 text-idpxyz-textMuted">
        还没有登记任何汇率或燃油费率；在「登记数值」签里登记第一条。
        <PendingEvaluationsCell answer={pendingAnswer} />
      </div>
    );
  }

  return (
    <div className="shrink-0 px-4 pt-3">
      <div className="flex items-baseline justify-between">
        <span className="type-body leading-4 text-idpxyz-textMuted">
          各项数值还能用多久 —— 一项一格
          {onSelectSeries ? (focusedSeries ? '；下方列表只看所选' : '；点一格只看它的各版本') : null}
          {onSelectSeries && focusedSeries ? (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => onSelectSeries(null)}
            >
              取消只看
            </button>
          ) : null}
        </span>
        <span className="inline-flex items-center gap-3 type-caption text-idpxyz-textMuted">
          <span>
            截至 <span className="font-mono">{formatInstant(asOf)}</span>
          </span>
          {pager ? <CursorPager pagination={pager} /> : null}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {rows.map((row) => {
          const focused = focusedSeries !== null && sameSeries(row, focusedSeries);
          return (
            <CoverageChip
              key={`${row.seriesId}/${row.kind}`}
              row={row}
              focused={focused}
              // 再点已选中的那格即取消，与「取消只看」同义；不选中的格点了就换成它。
              onSelect={
                onSelectSeries
                  ? () => onSelectSeries(focused ? null : { seriesId: row.seriesId, kind: row.kind })
                  : undefined
              }
            />
          );
        })}
      </div>
      <PendingEvaluationsCell answer={pendingAnswer} />
      <p className="mt-2 type-caption text-idpxyz-textMuted">
        提醒天数未配置：还剩几天该提醒补登下一期，贵公司还没设置，所以这里只列天数、不标颜色。
      </p>
    </div>
  );
}

/**
 * 「挂起评价数」那一格（ADR-0105 Decision 五；票 05 第 2 项）。判读在 `pending-evaluations.ts`，
 * 这里只摆。**不摆 0 占位**：请求未回、403、故障三种形态都不显示数字，措辞明说「没问到」；只有服务端
 * 作答且为空才说「没有」。
 *
 * 数的是问题项子表有行的评价——子表随 ADR-0105 落地且不回填，此前落册的待判断评价不在这个数里，
 * 文案如实写出，不包装成「全部挂起评价」。**不做「跳到登记」**：一格数指不出该登记哪条序列的哪一版，
 * 硬拼一个目标就是替人挑（理由同摘要条不直接开复核面板那条）。
 */
function PendingEvaluationsCell({
  answer,
}: {
  answer: ApiResult<PendingSeriesEvaluationsResponseBody> | null;
}) {
  const cell = pendingEvaluationsCellOf(answer);
  return (
    <div className="mt-2 type-caption text-idpxyz-textMuted">
      <span>{pendingEvaluationsNote(cell)}</span>
      {cell.state === 'counted' && cell.byKind.length > 0 ? (
        <span className="ml-1">
          {cell.byKind.map((count) => (
            <span key={count.kind} className="mr-2 font-mono">
              {labelOf(seriesKindLabels, count.kind)} {count.evaluationCount}
            </span>
          ))}
        </span>
      ) : null}
      {cell.state === 'counted' ? (
        <span className="ml-1">（截至 <span className="font-mono">{formatInstant(cell.asOf)}</span>；更早的计费不在这个数里）</span>
      ) : null}
    </div>
  );
}

function CoverageChip({
  row,
  focused,
  onSelect,
}: {
  row: CoverageRow;
  focused: boolean;
  onSelect?: () => void;
}) {
  const body = (
    <>
      <div className="font-mono type-body text-idpxyz-accent">{row.seriesId}</div>
      <div className="type-caption text-idpxyz-textMuted">
        {labelOf(seriesKindLabels, row.kind)} · 共 {row.registeredVersionCount} 个版本
      </div>
      <div className="mt-1">
        {coverageNote(row.coverage)}
        {row.coverage.inForceVersion ? (
          <span className="ml-1 font-mono type-caption text-idpxyz-textMuted">
            （在用 {row.coverage.inForceVersion}）
          </span>
        ) : null}
      </div>
      {row.pending.attention ? (
        <div className="mt-1 type-caption text-idpxyz-textMuted">
          {/* 两格分列而不是相加：一格等复核人、一格等登记方更正。 */}
          待复核 {row.pending.unreviewed} 个版本 · 已退回待更正 {row.pending.returned} 个版本
        </div>
      ) : null}
      <div className="mt-1 type-caption text-idpxyz-textMuted">
        {row.lastReview
          ? `最近复核 ${formatInstant(row.lastReview.at)}（${labelOf(reviewDecisionLabels, row.lastReview.decision)}）`
          : '还没有人复核过'}
      </div>
    </>
  );

  // 高亮只标「选中」，不标颜色等级——这一格仍然不判紧急（阈值未配置，见上）。
  const frame = `rounded border px-3 py-2 type-body leading-4 text-left ${
    focused ? 'border-idpxyz-accent' : 'border-idpxyz-border'
  }`;
  if (!onSelect) return <div className={frame}>{body}</div>;
  return (
    <button
      type="button"
      className={frame}
      onClick={onSelect}
      aria-pressed={focused}
      title={focused ? '取消只看这一项' : '在下方列表里只看这一项'}
    >
      {body}
    </button>
  );
}
