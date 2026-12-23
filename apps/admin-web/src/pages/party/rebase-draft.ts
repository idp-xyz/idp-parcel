// 改册上的一条，填着的时候同事先改了它：登记口认得出来，不收。等册重读回最新的一笔，把填着的挪到它上面，不叫人关掉重填。
import { useEffect, useState } from 'react';

/** 我没动的格换成最新的，我改过的留着。 */
export function rebaseDraft<D extends object>(opened: D, draft: D, fresh: D): D {
  const next = { ...fresh };
  for (const key of Object.keys(draft) as (keyof D)[]) if (draft[key] !== opened[key]) next[key] = draft[key];
  return next;
}

/** `revision` 与 `fresh` 是册上最新的一笔和照它开出来的样子。登记口说刚被改过时调 `moved`，最新的一读回来就 `apply`。 */
export function useRebase<D extends object>({ revision, fresh, opened, draft, apply }: { revision: number; fresh: D; opened: D; draft: D; apply: (opened: D, draft: D) => void }): { moved: () => void } {
  const [waiting, setWaiting] = useState(false);
  const [from, setFrom] = useState(revision);
  useEffect(() => {
    if (!waiting || revision === from) return;
    setWaiting(false);
    setFrom(revision);
    apply(fresh, rebaseDraft(opened, draft, fresh));
  }, [waiting, revision]);
  return { moved: () => setWaiting(true) };
}
