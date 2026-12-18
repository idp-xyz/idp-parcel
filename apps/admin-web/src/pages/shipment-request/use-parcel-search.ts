import { useEffect, useState } from 'react';
import { lookUpParcelNumbers } from './api';
import { parcelsMatchedBy, type ParcelSearch } from './parcel-numbers';

// 别的上下文的页面只认包裹标识，人手里拿的却是运单号或客户包裹号：检索词先经照号认包裹认成包裹（规则在 parcel-numbers.ts），页面
// 再按这几件筛。认回来之前沿用上一次的答案，免得先按字面查一遍「没有匹配」再换成认到的那几件。

const idle: ParcelSearch = { term: '', parcels: null };

/** 已稳定的检索词 → 认到的包裹；空词即不检索。 */
export function useParcelSearch(keyword: string): ParcelSearch {
  const term = keyword.trim();
  const [settled, setSettled] = useState<ParcelSearch>(idle);

  useEffect(() => {
    if (term === '') {
      setSettled(idle);
      return;
    }
    let cancelled = false;
    void lookUpParcelNumbers([term]).then((answer) => {
      if (!cancelled) setSettled({ term, parcels: parcelsMatchedBy(answer) });
    });
    return () => {
      cancelled = true;
    };
  }, [term]);

  return term === '' ? idle : settled;
}
