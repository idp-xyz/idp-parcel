import { useAnswer } from '../../query/answers';
import { quotationHash } from './quotation-address';
import { listQuotationSends, quotationAnswersDomain } from './quotation-api';
import { quotationReadingLabels, quotationValidityText } from './quotation-reading';

const outstanding = ['PENDING', 'NOT_YET_VALID'];

/**
 * 同一位客户、同一张价格表还有没答复的报价时说一声。填错了重发一条，旧的那条不会自己失效：两条都在有效期里，
 * 客户接受哪一条都算数。刚从这张表单发出的那条也列：发完当场发现填错、改了再按一次，正是最容易发重的时候。只提醒不拦：给同一位客户分两段有效期各报一条是正当的。
 */
export function OutstandingQuotationsNote({ counterpartyPartyId, planId }: { counterpartyPartyId: string; planId: string }) {
  const { answer } = useAnswer([quotationAnswersDomain, 'outstanding-quotations', counterpartyPartyId, planId], () =>
    listQuotationSends({ filters: { counterpartyPartyId: [counterpartyPartyId], planId: [planId], status: outstanding } }),
  );
  if (answer === null) return null;
  // 读不到要说出来，不然和「没有未答复的报价」看着一样。
  if (answer.kind !== 'outcome') {
    return <p className="type-caption text-idpxyz-textMuted">没查到这位客户还有没有未答复的报价，发出前请到「报价发出」核对。</p>;
  }
  const items = answer.body.items;
  if (items.length === 0) return null;
  return (
    <div className="type-caption rounded border border-[color:var(--ds-status-warning-border)] bg-[color:var(--ds-status-warning-bg-subtle)] px-2 py-1.5 text-idpxyz-text">
      <p>这位客户在这张价格表上还有没答复的报价。再发一条，旧的仍然有效；旧的不用了，先去作废：</p>
      <ul className="mt-1 flex flex-col gap-0.5">
        {items.map((item) => (
          <li key={item.quotationId}>
            <a className="text-idpxyz-accent hover:underline" href={quotationHash('#/quotation-sends', item.quotationId)}>
              版本 {item.planVersion}，{quotationValidityText(item.validFrom, item.validUntil)}，{quotationReadingLabels[item.reading] ?? item.reading}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
