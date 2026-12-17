import { useCallback, useEffect, useState } from 'react';
import { listSegmentAutoClosureRules, segmentAutoClosureStateOf, type SegmentAutoClosureState } from './segment-auto-closure';

/** 自动关段此刻的规则，与重读它的口。读不到不挡页面：`known` 为假，运输段照常列。 */
export function useSegmentAutoClosure(): { state: SegmentAutoClosureState; reload: () => void } {
  const [state, setState] = useState<SegmentAutoClosureState>(() => segmentAutoClosureStateOf(null));
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let cancelled = false;
    void listSegmentAutoClosureRules().then((answer) => {
      if (!cancelled) setState(segmentAutoClosureStateOf(answer));
    });
    return () => {
      cancelled = true;
    };
  }, [reads]);
  const reload = useCallback(() => setReads((count) => count + 1), []);
  return { state, reload };
}
