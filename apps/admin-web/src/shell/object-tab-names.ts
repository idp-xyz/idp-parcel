// 对象页把自己这个对象的名称告诉外壳，标签上就能写名称而不是编码（2026-12-15 定）。
//
// 外壳照旧不为补名字发请求（workspace-state.ts 的 tabForHash）：名称是对象页读自己那一行时本来就拿到的，这里只是把它递
// 过去。还没打开过的对象、读不到名称的对象，标签照旧写编码。递的入口在对象头区模板（DetailPageTemplate 的 name），
// 收的一头在 Layout——它订阅后把名称记到那张标签上（nameObjectTab），随标签一起存，刷新后不必等页面重读。
//
// 模块级的一条小总线而不是上下文：递名称的是模板，收名称的是外壳，中间隔着保活的标签面板；用上下文要让外壳的状态更新
// 函数穿过每一层面板。纯 TypeScript，node:test 直接测。

type Listener = (tabId: string, name: string) => void;

const listeners = new Set<Listener>();

/** 对象页递名称；没人订阅就丢掉，下次这一页重挂会再递。 */
export function reportObjectTabName(tabId: string, name: string): void {
  for (const listener of listeners) listener(tabId, name);
}

/** 外壳订阅；交回退订函数。 */
export function subscribeObjectTabNames(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
