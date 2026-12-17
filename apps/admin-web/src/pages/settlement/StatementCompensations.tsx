import { useEffect, useState } from 'react';
import type { ApiResult } from '../catalogue-api';
import { getStatementLines, type CustomerStatementRecord, type StatementLinesResponseBody } from './api';
import { deductionText } from './claim-compensation-words';

// 一张对账单减掉的赔付：总额比单上的费用少，差在哪几项索赔，对账的人要当场答得出。没有赔付的单不摆这一段。

export function StatementCompensations({ statement }: { statement: CustomerStatementRecord }) {
  const { statementNumber, compensationCount, currency } = statement;
  const [answer, setAnswer] = useState<ApiResult<StatementLinesResponseBody> | null>(null);
  useEffect(() => {
    if (!compensationCount) return undefined;
    let live = true;
    setAnswer(null);
    void getStatementLines(statementNumber).then((next) => {
      if (live) setAnswer(next);
    });
    return () => {
      live = false;
    };
  }, [statementNumber, compensationCount]);
  if (!compensationCount) return null;
  const rows = answer?.kind === 'outcome' ? (answer.body.compensations ?? []) : [];
  return (
    <section className="mt-4">
      <h3 className="mb-1.5 type-body font-bold text-idpxyz-textBright">这张单减掉的赔付</h3>
      {answer === null ? (
        <p className="type-body text-idpxyz-textMuted">正在读…</p>
      ) : answer.kind !== 'outcome' ? (
        <p className="type-body leading-5 text-idpxyz-textMuted">这次没有读到，共 {compensationCount} 笔；稍后重新点这张单再看。</p>
      ) : (
        <ul className="divide-y divide-idpxyz-border border-y border-idpxyz-border">
          {rows.map((row) => (
            <li key={row.compensation} className="flex items-baseline justify-between gap-3 py-1.5 type-body leading-5">
              <span className="min-w-0 break-words text-idpxyz-text">
                <span className="font-mono">{row.claim}</span>
                <span className="ml-1.5 type-caption text-idpxyz-textMuted">包裹 {row.parcel}</span>
              </span>
              <span className="shrink-0 whitespace-nowrap font-mono tabular-nums text-idpxyz-textBright">{deductionText(row.amount, currency)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
