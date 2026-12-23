// 右栏里看的两样：一份合同的各项费用怎么结，还没有合同时各家客户卡在哪一步。结算政策本身的一版看 PolicyVersionPanel。
import { ExternalLink, FileText } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { currencyLabel } from '../refdata-names';
import { DetailRow } from './detail-primitives';
import { dayText, type Book } from './party-network';
import { linkClass, Logo, Sheet } from './party-workspace-parts';
import { resolutionKeyForAccountHash } from './party-contracts-address';
import { companyShort, customerNote, feePill, methodName, methodOf, partyShort, type Cover, type CoverContract, type CoverRow, type Fee } from './settlement-cover';
import { untilOf } from './SettlementTree';
import type { NextStep } from './WorkspaceTree';
import { versionObjectHash } from './version-object-address';

/** 接单依据写的是哪一项：接单时照它去找，这里定的对不上就接不了单。 */
function basisLines(book: Book, contract: CoverContract): string[] {
  return (contract.basis ?? []).map((v, i) => {
    const from = i && v.effectiveFrom ? dayText(v.effectiveFrom) + ' 起，' : '';
    if (v.scope !== contract.record?.scope) return from + '按别的业务范围接单，不找这份合同';
    if (!v.settlement || !v.requiredBases.includes('SETTLEMENT_POLICY')) return from + '接单时不看结算政策';
    return `${from}接单时找${v.settlement.chargeScope}、${currencyLabel(v.settlement.currency)}，${companyShort(book, v.legalEntity)} 和 ${partyShort(book, v.settlement.counterparty)} 结`;
  });
}

export function ContractPanel({
  cover: { book },
  contract,
  mayWrite,
  scopeName,
  nextOf,
  onFee,
  onSettle,
  onClose,
}: {
  cover: Cover;
  contract: CoverContract;
  mayWrite: boolean;
  scopeName: (scope: string) => string;
  nextOf: (fee: Fee) => NextStep | null;
  onFee: (fee: Fee) => void;
  /** 还有没定的：一起定。 */
  onSettle?: () => void;
  onClose: () => void;
}) {
  const { record } = contract;
  const fees = contract.fees.filter((f) => f.state !== 'gone' || contract.stage === 'past');
  const lines = basisLines(book, contract);
  return (
    <Sheet
      icon={FileText}
      title={[contract.objectId, contract.version].filter(Boolean).join(' ')}
      intro={partyShort(book, contract.customerId) || '没写客户账户'}
      aside={
        record ? (
          <a className={linkClass + ' mt-1.5'} href={versionObjectHash('party-contracts', contract.objectId, contract.version)}>
            看合同
            <ExternalLink aria-hidden className="h-3.5 w-3.5" />
          </a>
        ) : undefined
      }
      onClose={onClose}
    >
      <div className="pb-5">
        <section>
          <div className="mb-2 flex items-center gap-2">
            <h3 className="min-w-0 flex-1 type-section font-semibold text-idpxyz-textBright">各项费用怎么结</h3>
            {onSettle ? (
              <Button size="sm" variant="outline" className="type-body" onClick={onSettle}>
                定怎么结
              </Button>
            ) : null}
          </div>
          {fees.length ? (
            <ul className="rounded-lg border border-idpxyz-border">
              {fees.map((fee) => {
                const pill = feePill(fee);
                const method = methodOf(fee);
                const next = nextOf(fee);
                return (
                  <li key={fee.key} className="sw-list-item !px-3">
                    <span className="min-w-0 flex-1">
                      {fee.term ? (
                        <button type="button" className="block max-w-full truncate type-value text-idpxyz-accent hover:underline" onClick={() => onFee(fee)}>
                          {fee.chargeScope}
                        </button>
                      ) : (
                        <span className="block truncate type-value text-idpxyz-textBright">{fee.chargeScope}</span>
                      )}
                      <span className="block type-caption leading-4 text-idpxyz-breadcrumb">
                        {[method && fee.state !== 'missing' ? methodName(method) : '', fee.currency ? currencyLabel(fee.currency) : '', fee.legalEntity ? companyShort(book, fee.legalEntity) : '', fee.why].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <StatusPill label={pill.label} tone={pill.tone} />
                    {next ? (
                      <button type="button" className="bp-next shrink-0" title={next.title} onClick={next.run}>
                        {next.label}
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="type-body text-idpxyz-text">一项都还没定。接单时找不到怎么结，就会停下来。</p>
          )}
        </section>
        <section className="mt-5">
          <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">合同</h3>
          <dl>
            <DetailRow label="业务范围">{record ? scopeName(record.scope) : '合同册上查不到这一版'}</DetailRow>
            <DetailRow label="有效期">{record ? `${dayText(record.effectiveStartsAt)} 起，${untilOf(contract)}` : '—'}</DetailRow>
            <DetailRow label="客户账户">{contract.accountId || '合同上没写'}</DetailRow>
            <DetailRow label="接单依据">
              {contract.basis === null ? (
                '这会儿没读到'
              ) : lines.length ? (
                lines.map((line) => (
                  <span key={line} className="block">
                    {line}
                  </span>
                ))
              ) : (
                <>
                  还没登，接单时不知道按哪份合同
                  {mayWrite && contract.accountId ? (
                    <a className={linkClass + ' ml-2'} href={resolutionKeyForAccountHash(contract.accountId, contract.fees.find((f) => f.legalEntity)?.legalEntity, 'commercial-policies')}>
                      去登记
                    </a>
                  ) : null}
                </>
              )}
            </DetailRow>
          </dl>
        </section>
      </div>
    </Sheet>
  );
}

/** 还没有一份能定的合同：说清要先有什么，列出各家客户卡在哪一步。 */
export function BeforeContracts({ cover, nextOf, onClose }: { cover: Cover; nextOf: (row: CoverRow) => NextStep | null; onClose: () => void }) {
  const waiting = cover.customers.filter((c) => c.step);
  return (
    <Sheet icon={FileText} title="先要有客户合同" intro="怎么结是照着一份合同定的：开客户账户、签合同，再回来定" onClose={onClose}>
      <div className="pb-5">
        {waiting.length ? (
          <ul className="rounded-lg border border-idpxyz-border">
            {waiting.map((customer) => {
              const next = nextOf({ kind: 'customer', key: '', level: 0, position: 1, siblings: 1, last: true, guides: [], customer });
              return (
                <li key={customer.id} className="sw-list-item !px-3">
                  <Logo of={customer.unit ?? { short: customer.short }} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate type-value text-idpxyz-textBright">{customer.short}</span>
                    <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{customerNote(customer)}</span>
                  </span>
                  {next ? (
                    <button type="button" className="bp-next shrink-0" title={next.title} onClick={next.run}>
                      {next.label}
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="type-body text-idpxyz-text">
            还没有客户。
            <a className={linkClass + ' ml-1'} href="#/business-parties">
              去往来单位登记
            </a>
          </p>
        )}
      </div>
    </Sheet>
  );
}
