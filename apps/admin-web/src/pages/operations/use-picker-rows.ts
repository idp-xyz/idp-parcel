import { useEffect, useState } from 'react';
import { useSettledKeyword } from '../use-catalogue-cursor';

export type PickerRows<Row> = { kind: 'loading' } | { kind: 'rows'; rows: Row[] } | { kind: 'unavailable' };

/** 按检索词读一册挑选行；读不到时只说读不到，表单照样能手填。 */
export function usePickerRows<Row>(read: (q: string) => Promise<Row[] | null>, keyword: string): PickerRows<Row> {
  const settled = useSettledKeyword(keyword);
  const [state, setState] = useState<PickerRows<Row>>({ kind: 'loading' });
  useEffect(() => {
    let live = true;
    setState({ kind: 'loading' });
    void read(settled.trim()).then((rows) => {
      if (live) setState(rows === null ? { kind: 'unavailable' } : { kind: 'rows', rows });
    });
    return () => {
      live = false;
    };
  }, [settled]);
  return state;
}
