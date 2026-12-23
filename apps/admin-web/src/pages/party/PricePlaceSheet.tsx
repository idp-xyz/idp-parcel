import { ChevronRight, FilePlus2, FileText } from 'lucide-react';
import type { CustomerContractRecord } from './api';
import { Sheet } from './party-workspace-parts';

const row = 'flex w-full items-center gap-3 px-3 py-2.5 text-left type-body hover:bg-idpxyz-hover';

/**
 * 报价谈成了，这个账户在用的合同却没有一份是同一个业务范围的：写进哪一份由人定。写进去，那份合同管的新运单都跟着按新价算，
 * 不能替人猜。
 */
export function PricePlaceSheet({ price, contracts, scopeName, onPick, onClose }: { price: string; contracts: readonly CustomerContractRecord[]; scopeName: (scope: string) => string; onPick: (contract: CustomerContractRecord | null) => void; onClose: () => void }) {
  return (
    <Sheet icon={FileText} title="这套价写进哪份合同" intro={`谈成的是「${scopeName(price)}」的价`} onClose={onClose}>
      <ul className="rounded-lg border border-idpxyz-border">
        {contracts.map((c) => {
          const sources = c.sellPriceArrangement?.sources ?? [];
          return (
            <li key={`${c.objectId}@${c.version}`} className="border-b border-idpxyz-border">
              <button type="button" className={row} onClick={() => onPick(c)}>
                <FileText aria-hidden className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-idpxyz-textBright">写进合同 {c.objectId}，签新版本</span>
                  <span className="block text-idpxyz-text">
                    业务范围是「{scopeName(c.scope)}」，{sources.length ? `现在按${sources.map((s) => `「${scopeName(s.pricingScope)}」`).join('、')}的价算` : c.sellPriceArrangement?.noSellPriceBasis ? '写明不计价' : '没写按什么价收'}
                  </span>
                  <span className="block text-idpxyz-breadcrumb">它管的新运单会先按新价算</span>
                </span>
                <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" />
              </button>
            </li>
          );
        })}
        <li>
          <button type="button" className={row} onClick={() => onPick(null)}>
            <FilePlus2 aria-hidden className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-idpxyz-textBright">另签一份</span>
              <span className="block text-idpxyz-text">只管「{scopeName(price)}」，原来的合同不动</span>
            </span>
            <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-idpxyz-breadcrumb" />
          </button>
        </li>
      </ul>
    </Sheet>
  );
}
