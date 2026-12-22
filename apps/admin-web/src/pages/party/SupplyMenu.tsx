import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';

export interface SupplyMenuItem {
  icon: LucideIcon;
  label: string;
  /** 同一件事的快捷键。 */
  hint?: string;
  /** 办不了时的原因；给了就置灰。 */
  issue?: string;
  run: () => void;
}
export type SupplyMenuEntry = SupplyMenuItem | 'separator';
export interface SupplyMenuState {
  x: number;
  y: number;
  label: string;
  entries: SupplyMenuEntry[];
}

/** 在指针处打开的菜单。组件库的 DropdownMenu 只能从自己的按钮下面打开，右键没有按钮可挂；样式照它。 */
export function SupplyMenu({ menu, onClose }: { menu: SupplyMenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useLayoutEffect(() => {
    const el = ref.current!;
    el.style.left = Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, menu.x)) + 'px';
    el.style.top = Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, menu.y)) + 'px';
    const back = document.activeElement;
    el.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    return () => {
      // 菜单项可能打开表单、把焦点带走了，那时不抢回来。
      if ((document.activeElement === document.body || el.contains(document.activeElement)) && back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    };
  }, [menu]);
  useEffect(() => {
    const outside = (e: Event) => {
      if (!(e.target instanceof Node && ref.current?.contains(e.target))) close.current();
    };
    const away = () => close.current();
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('wheel', outside, { capture: true, passive: true });
    window.addEventListener('resize', away);
    window.addEventListener('blur', away);
    window.addEventListener('hashchange', away);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('wheel', outside, true);
      window.removeEventListener('resize', away);
      window.removeEventListener('blur', away);
      window.removeEventListener('hashchange', away);
    };
  }, []);
  const step = (by: number) => {
    const items = [...ref.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + by + items.length) % items.length]?.focus();
  };
  return createPortal(
    <div
      ref={ref}
      role="menu"
      aria-label={menu.label}
      className="sw-menu fixed z-50 min-w-[13rem] max-w-[22rem] rounded-md border border-idpxyz-border bg-idpxyz-sidebar py-1 shadow-xl"
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') step(1);
        else if (e.key === 'ArrowUp') step(-1);
        else if (e.key === 'Escape' || e.key === 'Tab') onClose();
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {menu.entries.map((entry, i) =>
        entry === 'separator' ? (
          <div key={i} role="separator" className="my-1 h-px bg-idpxyz-border" />
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            tabIndex={-1}
            disabled={!!entry.issue}
            title={entry.issue}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left type-body text-idpxyz-text outline-none hover:bg-idpxyz-hover focus:bg-idpxyz-hover disabled:opacity-40"
            onClick={() => {
              onClose();
              entry.run();
            }}
          >
            <entry.icon aria-hidden className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            {entry.hint ? <Key>{entry.hint}</Key> : null}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

export function Key({ children }: { children: ReactNode }) {
  return <kbd className="shrink-0 rounded border border-idpxyz-border bg-idpxyz-bg px-1 font-mono type-caption leading-4 text-idpxyz-breadcrumb">{children}</kbd>;
}
