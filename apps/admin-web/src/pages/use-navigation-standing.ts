import { useEffect, useMemo, useState } from 'react';
import { navigationStandingOf, type NavigationStanding } from '../navigation-access';
import { standingWithoutRead, type StandingWithoutRead } from './operator-grants';
import { useHeldGrants } from './use-operator-grants';

// 自查口被挡住的人只管人还是什么都没有，多问一次操作者册的读口来分（standingWithoutRead）。左栏与首页都要这一问：同
// loadHeldGrants 一样记在模块级，一页加载只问一次；答不出（unknown）不记，下一次挂载再问。那一页的 api 动态引入，静态引会
// 把它钉进入口块。
let pending: Promise<StandingWithoutRead> | null = null;

function loadStandingWithoutRead(): Promise<StandingWithoutRead> {
  if (pending === null) {
    pending = import('./operator-access/api')
      .then(({ listOperators }) => listOperators())
      .then((answer) => standingWithoutRead(answer))
      .then((standing) => {
        if (standing === 'unknown') pending = null;
        return standing;
      });
  }
  return pending;
}

/** 没有查阅授予的人站在哪。只在自查口被挡住时才问；答出之前是 unknown。 */
export function useStandingWithoutRead(refused: boolean): StandingWithoutRead {
  const [standing, setStanding] = useState<StandingWithoutRead>('unknown');
  useEffect(() => {
    if (!refused) return;
    let cancelled = false;
    void loadStandingWithoutRead().then((next) => {
      if (!cancelled) setStanding(next);
    });
    return () => {
      cancelled = true;
    };
  }, [refused]);
  return standing;
}

/** 左栏与「全部功能」收起哪些页要的两格；连同自查口被挡住时那一问的答案，首页据它说话。 */
export function useNavigationStanding(): { navigation: NavigationStanding; withoutRead: StandingWithoutRead } {
  const held = useHeldGrants();
  const withoutRead = useStandingWithoutRead(held?.readProbeRefused === true);
  const navigation = useMemo(() => navigationStandingOf(held, withoutRead), [held, withoutRead]);
  return { navigation, withoutRead };
}
