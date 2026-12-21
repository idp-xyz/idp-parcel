import { useAnswer } from '../query/answers';
import { useMemo } from 'react';
import { navigationStandingOf, type NavigationStanding } from '../navigation-access';
import { standingWithoutRead, type StandingWithoutRead } from './operator-grants';
import { useHeldGrants } from './use-operator-grants';

// 自查被拒后，再从操作者册判断能否管理账号（standingWithoutRead）。左栏与首页都要这一问，同
// loadHeldGrants 一样记在模块级，一页加载只问一次；答不出（unknown）不记，下一次挂载再问。那一页的 api 动态引入，静态引会
// 把它钉进入口块。
async function loadOperators() {
  return (await import('./operator-access/api')).listOperators();
}

export function useStandingWithoutRead(refused: boolean): StandingWithoutRead {
  const { answer } = useAnswer(['operator-access', 'standing'], loadOperators, { enabled: refused });
  return refused && answer ? standingWithoutRead(answer) : 'unknown';
}

export function useNavigationStanding(): { navigation: NavigationStanding; withoutRead: StandingWithoutRead } {
  const held = useHeldGrants();
  const withoutRead = useStandingWithoutRead(held?.readProbeRefused === true);
  const navigation = useMemo(() => navigationStandingOf(held, withoutRead), [held, withoutRead]);
  return { navigation, withoutRead };
}
