import { Button } from '@idpxyz/ui-primitives';
import { ListPageTemplate, useAddressKeyword, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { useRetryWhenChanged } from '../../query/answers';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { operatorLabel, type OperatorNames } from '../operator-access/operator-names';
import { useOperatorNames } from '../operator-access/use-operator-names';
import { technicalRows } from '../settlement/ops-ui';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useApprovalEntry } from '../use-operator-grants';
import { listReferenceSeries, type ReferenceSeriesRecord } from './api';
import { seriesConditions, type SeriesKey } from './catalogue-filter';
import { evidenceGradeLabels, labelOf, seriesKindLabels } from './presentation';
import type { SeriesTask } from './SeriesTaskPanel';
import { periodMomentText, readPeriods, seriesValueText, valueChangeText, versionStandingOf } from './series-values';

const info = moduleInfoById['reference-series'];
const caption = 'type-caption text-idpxyz-textMuted';

/** 一版里直接摆出来的期数；更早的收在「前面还有」里，长期接着登的序列不至于一行占满一屏。 */
const shownPeriods = 3;

function seriesTechnicalRows(row: ReferenceSeriesRecord) {
  return technicalRows([
    { label: '序列', value: `${row.seriesId}@${row.seriesVersion}` },
    { label: '种类码', value: row.kind },
    { label: '凭证', value: labelOf(evidenceGradeLabels, row.evidenceGrade) },
    {
      label: '汇率口径',
      value: row.quoteBasisId ? `${row.quoteBasisId}@${row.quoteBasisVersion ?? ''}` : undefined,
    },
    { label: '更正自', value: row.priorVersion },
    { label: '更正理由', value: row.correctionBasis },
    { label: '规范化版本', value: row.canonicalization },
    { label: '内容摘要', value: row.contentDigest },
    { label: '引用摘要', value: row.referenceDigest },
    { label: '登记人', value: row.registrant },
  ]);
}

function PeriodLines({ row }: { row: ReferenceSeriesRecord }) {
  const { rows } = readPeriods(row.periods);
  const line = (period: (typeof rows)[number]) => (
    <div key={period.startsAt} className="whitespace-nowrap">
      <span className="font-mono text-idpxyz-textBright">{seriesValueText(row.kind, period.value, row.currency)}</span>
      <span className={`ml-2 ${caption}`}>
        {periodMomentText(period.startsAt)} 起
        {period.previousValue === undefined ? '' : `，${valueChangeText(row.kind, period.value, period.previousValue, row.currency)}`}
      </span>
    </div>
  );
  const last = rows[rows.length - 1];
  const earlier = rows.slice(0, -shownPeriods);
  return (
    <div className="min-w-56">
      {rows.slice(-shownPeriods).reverse().map(line)}
      {earlier.length > 0 ? (
        <details>
          <summary className={`cursor-pointer ${caption}`}>前面还有 {earlier.length} 期</summary>
          {[...earlier].reverse().map(line)}
        </details>
      ) : null}
      {last?.endsAt ? <div className={caption}>到 {periodMomentText(last.endsAt)} 为止</div> : null}
    </div>
  );
}

function versionColumns(names: OperatorNames): ListColumn<ReferenceSeriesRecord>[] {
  return [
    {
      id: 'series',
      header: '名称',
      render: (row) => (
        <div className="min-w-40">
          <div className="break-all font-mono type-body text-idpxyz-textBright">{row.seriesId}</div>
          <div className={caption}>
            {labelOf(seriesKindLabels, row.kind)} · 版本 {row.seriesVersion}
            {row.priorVersion ? `，更正 ${row.priorVersion}` : ''}
          </div>
        </div>
      ),
    },
    { id: 'periods', header: '每期数值（新的在上）', render: (row) => <PeriodLines row={row} /> },
    {
      id: 'review',
      header: '复核',
      render: (row) => {
        const standing = versionStandingOf(row);
        return (
          <div className="whitespace-nowrap">
            <StatusPill label={standing.label} tone={standing.tone} />
            {standing.note ? <div className={`mt-0.5 ${caption}`}>{standing.note}</div> : null}
            {row.lastReviewedAt ? <div className={caption}>{periodMomentText(row.lastReviewedAt)} 复核</div> : null}
          </div>
        );
      },
    },
    {
      id: 'registered',
      header: '登记',
      render: (row) => (
        <div>
          <div className="whitespace-nowrap">{periodMomentText(row.registeredAt)}</div>
          <div className={caption}>
            {operatorLabel(row.registrant, names)}，来源 <span className="break-all font-mono">{row.sourceIdentifier}</span>
          </div>
        </div>
      ),
    },
    {
      id: 'technical',
      header: <span aria-label="技术详情" />,
      render: (row) => <TechnicalDetails rows={seriesTechnicalRows(row)} className="max-w-md open:min-w-[22rem]" />,
    },
  ];
}

/**
 * 登记过的各版本，新的在前。行级动作只有「复核」与「更正」，没有修改或删除：登记册不可覆盖（ADR-0013），更正是登记一个回指原版的新版本。
 * 哪一版还给哪个动作由 `versionStandingOf` 定。
 *
 * 检索词下推成 q，「只看这一项」下推成 seriesId 与 kind 两个精确筛选维（catalogue-filter.ts），不在答回来的那一页上再筛。
 */
export function SeriesVersionsTable({
  reloadToken,
  mayWrite,
  focus,
  onFocus,
  onTask,
  onRegister,
}: {
  reloadToken: number;
  mayWrite: boolean;
  focus: SeriesKey | null;
  onFocus: (series: SeriesKey | null) => void;
  onTask: (task: SeriesTask) => void;
  onRegister: () => void;
}) {
  const mayReview = useApprovalEntry('/pricing-reference-series-reviews');
  const names = useOperatorNames();
  const [keyword, setKeyword] = useAddressKeyword();
  const conditions = seriesConditions({ focus, keyword: useSettledKeyword(keyword) });
  const { answer, pagination, retry } = useCatalogueCursor('pricing', conditions, listReferenceSeries, 'listReferenceSeries');
  useRetryWhenChanged(reloadToken, retry);
  const rows = answer?.kind === 'outcome' ? answer.body.series : [];

  const columns = versionColumns(names);
  if (mayReview || mayWrite) {
    columns.push({
      id: 'actions',
      header: '操作',
      render: (row) => {
        const standing = versionStandingOf(row);
        const series = { seriesId: row.seriesId, kind: row.kind };
        return (
          <div className="flex items-center gap-2">
            {mayReview && standing.mayReview ? (
              <Button variant="outline" onClick={() => onTask({ kind: 'review', series, version: row.seriesVersion })}>
                复核
              </Button>
            ) : null}
            {mayWrite && standing.mayCorrect ? (
              <Button variant="outline" onClick={() => onTask({ kind: 'correct', series, version: row.seriesVersion })}>
                更正
              </Button>
            ) : null}
          </div>
        );
      },
    });
  }

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <ListPageTemplate<ReferenceSeriesRecord>
        title="登记过的版本"
        description="每登一次是一个版本，带着全部期次。登错了用「更正」另登一版，原来那一版不改"
        search={{ value: keyword, onChange: setKeyword, placeholder: '搜名称、数据来源、登记人' }}
        filters={
          focus ? (
            <span className="inline-flex items-center gap-2 type-body">
              只看 <span className="font-mono">{focus.seriesId}</span>（{labelOf(seriesKindLabels, focus.kind)}）
              <button type="button" className="text-idpxyz-accent hover:underline" onClick={() => onFocus(null)}>
                看全部
              </button>
            </span>
          ) : undefined
        }
        columns={columns}
        rows={rows}
        rowKey={(row) => `${row.seriesId}@${row.seriesVersion}`}
        emptyRowsNote="当前条件下没有版本"
        pagination={pagination}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module: info,
          endpoint: 'GET /pricing-reference-series',
          emptyTitle: '还没有登记任何汇率或燃油费率',
          emptyAction: mayWrite ? { label: '登记第一条数值', onClick: onRegister } : undefined,
          emptyDescription: '登记并复核通过后，价格表才能使用相应的汇率或燃油费率计算费用。',
          narrowed: catalogueConditionsNarrow(conditions),
        })}
      />
    </div>
  );
}
