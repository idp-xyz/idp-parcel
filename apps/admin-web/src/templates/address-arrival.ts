// 地址真的变过一次（点链接、点菜单、前进后退、刷新）才算「进来」；页面自己换队、换看法改写地址不算。要在进来那一刻做一次的事
// （套上保存的视图）照这里问，不能照「表格重新挂上」判：换队也会重挂，那样人刚点到的一队会被弹回去。零依赖，node:test 直接加载。

let pending = typeof window === 'undefined' ? '' : window.location.hash;

/** 外壳在页面读地址之前记下新来的地址。 */
export function noteArrival(hash: string): void {
  pending = hash;
}

/** 认领这一次进来的地址，只交一回；没有新来的，或来的不归它，答 null。 */
export function takeArrival(mine: (hash: string) => boolean): string | null {
  if (pending === '' || !mine(pending)) return null;
  const arrived = pending;
  pending = '';
  return arrived;
}
