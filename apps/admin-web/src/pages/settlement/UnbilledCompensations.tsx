import { useEffect, useState } from 'react';
import { listClaimCompensations, type CompensationDecisionRecord } from './claim-compensation-api';
import { deductionText, unbilledCompensationsOf, unbilledNote } from './claim-compensation-words';

// 发布对账单时这个账户还没进单的赔付：勾了随单带走的说清会减多少，没勾的提醒一句——漏掉了客户要等到下一期才抵得到。

export function UnbilledCompensations({ account, currency, carried }: { account: string; currency: string; carried: boolean }) {
  const [rows, setRows] = useState<CompensationDecisionRecord[] | null>([]);
  const [more, setMore] = useState(false);
  useEffect(() => {
    let live = true;
    setRows([]);
    void listClaimCompensations({ sort: 'decidedAt', filters: { progress: ['AWAITING_STATEMENT'] }, q: account, pageSize: 200 }).then((answer) => {
      if (!live) return;
      setRows(answer.kind === 'outcome' ? unbilledCompensationsOf(answer.body.compensations, account, currency) : null);
      setMore(answer.kind === 'outcome' && answer.body.page.next !== null);
    });
    return () => {
      live = false;
    };
  }, [account, currency]);
  if (rows === null) return <p className="type-body text-idpxyz-textMuted">没读到这个账户还没进单的赔付，提交之前到「索赔与追偿」的「赔付」看一眼。</p>;
  if (rows.length === 0) return null;
  return (
    <section className="flex flex-col gap-1.5">
      <h4 className="type-body font-semibold text-idpxyz-textBright">还没进对账单的赔付</h4>
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.compensation} className="flex items-center gap-2 type-body">
            <span className="font-mono">{row.reference}</span>
            <span className="min-w-0 truncate text-idpxyz-textMuted">包裹 {row.parcel}</span>
            <span className="ml-auto font-mono text-idpxyz-textBright">{deductionText(row.entryMinor, row.currency)}</span>
          </li>
        ))}
      </ul>
      <p className={`type-body ${carried ? 'text-idpxyz-text' : 'text-[color:var(--ds-status-warning-fg)]'}`}>
        {unbilledNote(rows, currency, carried)}
        {more ? ' 没有列全，还有更多。' : ''}
      </p>
    </section>
  );
}
