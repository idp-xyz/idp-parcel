import { useSyncExternalStore } from 'react';

// 窄到摆不下常驻的左栏时，左栏收成按钮后面的一张抽屉。界线取 900：左栏 240 加上列表页最窄能用的六百多。
const query = '(max-width: 899.98px)';

const subscribe = (changed: () => void) => {
  const list = window.matchMedia(query);
  list.addEventListener('change', changed);
  return () => list.removeEventListener('change', changed);
};

export function useNarrowShell(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches);
}
