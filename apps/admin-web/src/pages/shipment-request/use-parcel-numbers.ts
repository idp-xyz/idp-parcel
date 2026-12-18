import { useEffect, useMemo, useState } from 'react';
import { lookUpParcelNumbers } from './api';
import { parcelIdBatches, parcelNumberIndexOf, parcelNumberReader, type ParcelNumberCell, type ParcelNumberIndex } from './parcel-numbers';

// 别的上下文的页面按页上出现的包裹标识取回运单号(规则在 parcel-numbers.ts)。标识集合按排序去重后的 JSON 判变,行数组每次渲染
// 换新引用也不重问。再问期间沿用上一份索引:包裹属于哪张运单、运单号开立后都不变,旧索引里有的照旧对。

/** 包裹标识 → 屏上那一格。读回之前只显包裹号。 */
export function useParcelNumbers(parcelIds: readonly string[]): (parcel: string) => ParcelNumberCell {
  const key = JSON.stringify([...new Set(parcelIds)].sort());
  const [index, setIndex] = useState<ParcelNumberIndex | undefined>(undefined);

  useEffect(() => {
    const batches = parcelIdBatches(JSON.parse(key) as string[]);
    if (batches.length === 0) return;
    let cancelled = false;
    void Promise.all(batches.map((batch) => lookUpParcelNumbers(batch))).then((answers) => {
      if (!cancelled) setIndex(parcelNumberIndexOf(answers));
    });
    return () => {
      cancelled = true;
    };
  }, [key]);

  return useMemo(() => parcelNumberReader(index), [index]);
}
