import { Building2 } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { StatusPill } from '../../components/StatusPill';
import { linkClass, Sheet } from '../party/party-workspace-parts';
import { refHash } from '../party/ref-links';
import type { QuoteCustomer, QuoteLine } from './quote-book';
import { quotationValidityText, quoteStandingOf } from './quotation-reading';

/** 一家客户：合同上写的是哪几套价，报过哪几条。 */
export function QuoteCustomerSheet({
  customer,
  asOf,
  scopeName,
  onOpen,
  onQuote,
  onClose,
}: {
  customer: QuoteCustomer;
  asOf: string;
  scopeName: (scope: string) => string;
  onOpen: (line: QuoteLine) => void;
  /** 能给它报价的才有。 */
  onQuote: (() => void) | null;
  onClose: () => void;
}) {
  const { prices } = customer;
  return (
    <>
      <Sheet icon={Building2} title={customer.name} intro={customer.quotes.length ? `报过 ${customer.quotes.length} 条` : '还没报过价'} onClose={onClose}>
        <div className="space-y-6 pb-5">
          {prices ? (
            <section aria-label="现在按哪套价算" className="space-y-2">
              <h3 className="type-section font-semibold text-idpxyz-textBright">合同上写的价</h3>
              {prices.length > 1 ? <p className="type-body text-idpxyz-breadcrumb">同一份合同从上往下找，先找到的先用。</p> : null}
              {prices.length ? (
                <ul className="rounded-lg border border-idpxyz-border px-3">
                  {prices.map((p) => (
                    <li key={`${p.contract.objectId}@${p.contract.version}:${p.scope}`} className="border-b border-idpxyz-border py-2 type-body text-idpxyz-text last:border-0">
                      <span className="font-medium text-idpxyz-textBright">{p.cards.length ? p.cards.map((k) => `${k.planId} ${k.planVersion}`).join('、') : '还没有在用的价格'}</span>
                      {p.clash ? <span className="block text-[color:var(--ds-status-warning-fg)]">这几张都在用，算价时选不出一张</span> : null}
                      <span className="block text-idpxyz-breadcrumb">
                        {scopeName(p.scope)}，
                        <a className={linkClass} href={refHash('contract', p.contract.objectId)}>
                          合同 {p.contract.objectId}
                        </a>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="type-body text-idpxyz-breadcrumb">{customer.contracted ? '在用的合同上没写按哪张价收。' : '还没有在用的合同。'}</p>
              )}
            </section>
          ) : null}
          {customer.quotes.length ? (
            <section aria-label="报过的" className="space-y-2">
              <h3 className="type-section font-semibold text-idpxyz-textBright">报过的</h3>
              <ul className="rounded-lg border border-idpxyz-border">
                {customer.quotes.map((line) => {
                  const standing = quoteStandingOf(line, asOf);
                  return (
                    <li key={line.key} className="border-b border-idpxyz-border last:border-0">
                      <button type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left type-body hover:bg-idpxyz-hover" onClick={() => onOpen(line)}>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium text-idpxyz-textBright">
                            {line.item.planId} {line.item.planVersion}
                          </span>
                          <span className="block truncate text-idpxyz-breadcrumb">{quotationValidityText(line.item.validFrom, line.item.validUntil)}</span>
                        </span>
                        <StatusPill label={standing.label} tone={standing.tone} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      </Sheet>
      {onQuote ? (
        <div className="flex shrink-0 justify-end border-t border-idpxyz-border px-5 py-3">
          <Button type="button" variant="default" size="sm" className={primaryActionClass} onClick={onQuote}>
            给它报价
          </Button>
        </div>
      ) : null}
    </>
  );
}
