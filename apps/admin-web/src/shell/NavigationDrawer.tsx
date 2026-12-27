import { useLayoutEffect, useRef, type ReactNode } from 'react';

/**
 * 抽屉开着时按键不归底下盖着的那一页：Esc 只收抽屉，右栏与填着的表单不动；上下键不换行。由外壳一直挂着，不等抽屉打开才挂：
 * 页面也在 window 的捕获阶段认键，同一处先挂的先得，外壳用 layout effect 挂才排得到前面。焦点在菜单、弹窗或点得开菜单的钮上时归它们；
 * 只拦传递、不拦浏览器自己的动作，Tab 与回车按钮照常。
 */
export function useDrawerKeys(open: boolean, onClose: () => void) {
  const state = useRef({ open, onClose });
  state.current = { open, onClose };
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!state.current.open || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[role="menu"],[role="dialog"],[role="alertdialog"]')) return;
      if (event.key !== 'Escape' && target?.closest('[aria-haspopup]')) return;
      event.stopImmediatePropagation();
      if (event.key !== 'Escape') return;
      event.preventDefault();
      state.current.onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}

/** 窄屏的左栏：压在页面上，选了一项、点旁边或按 Esc 就收起。盖不住顶栏，开它的那枚钮一直点得到；顶栏点开的菜单要压在它上面。 */
export function NavigationDrawer({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-x-0 bottom-0 top-12 z-40 flex">
      <nav id="navigation-drawer" aria-label="菜单" className="flex max-w-[85vw] shrink-0 flex-col border-r border-idpxyz-border bg-idpxyz-sidebar shadow-xl">
        {children}
      </nav>
      <button type="button" aria-label="收起菜单" tabIndex={-1} className="flex-1 bg-black/45" onClick={onClose} />
    </div>
  );
}
