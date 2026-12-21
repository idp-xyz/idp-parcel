import { Button } from '@idpxyz/ui-primitives';
import { ListPageTemplate, useAddressKeyword, type ListColumn } from '../../templates';
import { moduleInfoById } from '../../navigation';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { useRetryWhenChanged } from '../../query/answers';
import { catalogueConditionsNarrow } from '../catalogue-query';
import { catalogueViewState } from '../catalogue-view';
import { formatInstant } from '../moment';
import { useCatalogueCursor, useSettledKeyword } from '../use-catalogue-cursor';
import { useApprovalEntry } from '../use-operator-grants';
import { listReferenceSeriesCoverage, type ReferenceSeriesCoverageRecord } from './api';
import type { SeriesKey } from './catalogue-filter';
import { labelOf, seriesKindLabels } from './presentation';
import { PendingEvaluationsNote } from './PendingEvaluationsNote';
import type { SeriesTask } from './SeriesTaskPanel';
import { pendingNotesOf, periodRangeText, scheduleText, seriesValueText, valueChangeText, valueStandingOf } from './series-values';

const info = moduleInfoById['reference-series'];
const caption = 'type-caption text-idpxyz-textMuted';

function valueColumns(asOf: string): ListColumn<ReferenceSeriesCoverageRecord>[] {
  return [
    {
      id: 'series',
      header: '名称',
      render: (row) => (
        <div className="min-w-40">
          <div className="break-all font-mono type-body text-idpxyz-textBright">{row.seriesId}</div>
          <div className={caption}>{labelOf(seriesKindLabels, row.kind)}</div>
        </div>
      ),
    },
    {
      id: 'value',
      header: '现在用的数值',
      className: 'whitespace-nowrap',
      render: ({ currentPeriod: period, kind, currency }) =>
        period ? (
          <div>
            <div className="font-mono type-value text-idpxyz-textBright">{seriesValueText(kind, period.value, currency)}</div>
            <div className={caption}>{periodRangeText(period)}</div>
          </div>
        ) : (
          <span className="text-idpxyz-textMuted">—</span>
        ),
    },
    {
      id: 'change',
      header: '比上一期',
      className: 'whitespace-nowrap',
      render: ({ currentPeriod: period, previousPeriod: before, kind, currency }) =>
        before ? (
          <div>
            <div>{period ? valueChangeText(kind, period.value, before.value, currency) : ''}</div>
            <div className={caption}>上一期 {seriesValueText(kind, before.value, currency)}</div>
          </div>
        ) : (
          <span className="text-idpxyz-textMuted">{period ? '第一期' : '—'}</span>
        ),
    },
    {
      id: 'standing',
      header: '状态',
      render: (row) => {
        const standing = valueStandingOf(row, asOf);
        return (
          <div className="min-w-48">
            <StatusPill label={standing.label} tone={standing.tone} />
            {standing.detail ? <div className={`mt-0.5 ${caption}`}>{standing.detail}</div> : null}
            {row.upcomingPeriod && row.currentPeriod ? (
              <div className={caption}>
                已登好下一期 {seriesValueText(row.kind, row.upcomingPeriod.value, row.currency)}，{periodRangeText(row.upcomingPeriod)}
              </div>
            ) : null}
            {pendingNotesOf(row).map((note) => (
              <div key={note} className={caption}>
                {note}
              </div>
            ))}
          </div>
        );
      },
    },
    {
      id: 'schedule',
      header: '多久公布一次',
      render: (row) => (row.standing === undefined ? '—' : scheduleText(row.schedule)),
    },
  ];
}

/**
 * 现行数值：一条序列一行，答「现在按多少算、旧不旧、该我做什么」。在用是相对某一刻的结论，截至时刻摆在表头右侧；翻页之后每页各按自己
 * 那一问的时刻答。
 *
 * 动作按谁能办来摆：等复核的给持复核授予的人，登下一期与定周期给有登记册写授予的人。有版本在等复核时「登记下一期」不可点——接着在用版本
 * 再登一版，会把等复核的那一版里的新数值漏掉。
 */
export function SeriesCurrentValues({
  reloadToken,
  mayWrite,
  onTask,
  onVersions,
  onRegister,
}: {
  reloadToken: number;
  mayWrite: boolean;
  onTask: (task: SeriesTask) => void;
  onVersions: (series: SeriesKey) => void;
  onRegister: () => void;
}) {
  const mayReview = useApprovalEntry('/pricing-reference-series-reviews');
  const [keyword, setKeyword] = useAddressKeyword();
  const conditions = { q: useSettledKeyword(keyword) };
  const { answer, pagination, retry } = useCatalogueCursor('pricing', conditions, listReferenceSeriesCoverage, 'listReferenceSeriesCoverage');
  useRetryWhenChanged(reloadToken, retry);
  const rows = answer?.kind === 'outcome' ? answer.body.series : [];
  const asOf = answer?.kind === 'outcome' ? answer.body.asOf : '';

  const actions: ListColumn<ReferenceSeriesCoverageRecord> = {
    id: 'actions',
    header: '操作',
    render: (row) => {
      const series = { seriesId: row.seriesId, kind: row.kind };
      const waiting = row.unreviewedVersionCount > 0;
      return (
        <div className="flex flex-wrap items-center gap-2">
          {mayReview && waiting ? <Button className={primaryActionClass} onClick={() => onTask({ kind: 'review', series })}>去复核</Button> : null}
          {mayWrite && row.inForce ? (
            <Button
              variant="outline"
              disabled={waiting}
              title={waiting ? '新登的版本还在等复核，复核完再登下一期' : undefined}
              onClick={() => onTask({ kind: 'next', series, row, asOf })}
            >
              登记下一期
            </Button>
          ) : null}
          {mayWrite && row.standing !== undefined ? (
            <Button variant="outline" onClick={() => onTask({ kind: 'schedule', series, row, asOf })}>
              定公布周期
            </Button>
          ) : null}
          <Button variant="outline" onClick={() => onVersions(series)}>
            各版本
          </Button>
        </div>
      );
    },
  };

  return (
    <div className="flex-1 flex flex-col overflow-hidden">
      <ListPageTemplate<ReferenceSeriesCoverageRecord>
        title={info.title}
        description="计价现在按多少算。来源公布新一期后在这里登记，复核通过才参与计价"
        search={{ value: keyword, onChange: setKeyword, placeholder: '搜名称' }}
        filterSummary={asOf ? `截至 ${formatInstant(asOf, { precision: 'minute' })}` : undefined}
        columns={[...valueColumns(asOf), actions]}
        rows={rows}
        rowKey={(row) => `${row.seriesId}/${row.kind}`}
        emptyRowsNote="没有这个名称的汇率或费率"
        pagination={pagination}
        viewState={catalogueViewState(answer, rows.length, retry, {
          module: info,
          endpoint: 'GET /pricing-reference-series-coverage',
          emptyTitle: '还没有登记任何汇率或燃油费率',
          emptyAction: mayWrite ? { label: '登记第一条数值', onClick: onRegister } : undefined,
          emptyDescription: mayWrite
            ? '登记并复核通过后，价格表才能使用相应的汇率或燃油费率计算费用。'
            : '请有登记权限的同事登记；价格表里用到汇率或燃油费率的费用项要等它登记、复核通过后才算得出来。',
          narrowed: catalogueConditionsNarrow(conditions),
        })}
      />
      <PendingEvaluationsNote reloadToken={reloadToken} />
    </div>
  );
}
