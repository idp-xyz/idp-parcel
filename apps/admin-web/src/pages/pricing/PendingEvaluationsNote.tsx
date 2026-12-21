import { useAnswer, useRetryWhenChanged } from '../../query/answers';
import { formatInstant } from '../moment';
import { countPendingSeriesEvaluations } from './api';
import { pendingEvaluationsCellOf, pendingEvaluationsNote } from './pending-evaluations';
import { labelOf, seriesKindLabels } from './presentation';
import { pricingAnswersDomain } from './pricing-writes';

/**
 * 「因缺汇率或费率而暂未算出的计费」那一句（ADR-0105 Decision 五）。它走自己的读口、有自己的截至时刻，不假装与上面那张表是同一刻。
 * 判读在 `pending-evaluations.ts`：没问到与真零不折成同一个 0。数不出该登哪条序列的哪一期，所以不做「跳去登记」。
 */
export function PendingEvaluationsNote({ reloadToken }: { reloadToken: number }) {
  const { answer, retry } = useAnswer([pricingAnswersDomain, 'pending-series-evaluations'], countPendingSeriesEvaluations);
  useRetryWhenChanged(reloadToken, retry);
  const cell = pendingEvaluationsCellOf(answer);
  return (
    <p className="shrink-0 border-t border-idpxyz-border px-4 py-2 type-caption text-idpxyz-textMuted">
      {pendingEvaluationsNote(cell)}
      {cell.state === 'counted'
        ? cell.byKind.map((count) => ` ${labelOf(seriesKindLabels, count.kind)} ${count.evaluationCount}`).join('，')
        : null}
      {cell.state === 'counted' ? `（截至 ${formatInstant(cell.asOf, { precision: 'minute' })}；更早的计费不在这个数里）` : null}
    </p>
  );
}
