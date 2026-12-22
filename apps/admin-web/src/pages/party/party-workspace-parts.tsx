import type { ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Copy } from 'lucide-react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import type { ProfileLogoRecord } from './api';
import { CompanyLogoMark } from './CompanyLogoMark';
import { Key } from './SupplyMenu';
import type { DragView } from './use-drop-drag';

export const outline = 'type-body text-idpxyz-breadcrumb';
export const linkClass = 'inline-flex items-center gap-1 whitespace-nowrap type-body text-idpxyz-accent hover:underline';
export const inputClass =
  'h-8 w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 type-body text-idpxyz-text placeholder:text-idpxyz-textMuted outline-none focus:border-idpxyz-accent';

export const Logo = ({ of }: { of: { logo?: ProfileLogoRecord; short: string } | undefined }) => <CompanyLogoMark logo={of?.logo} name={of?.short} />;

export function Two({ first, second, title }: { first: ReactNode; second?: ReactNode; title?: string }) {
  return (
    <span className="min-w-0 flex-1" title={title}>
      <span className="block truncate leading-5 text-idpxyz-textBright">{first}</span>
      {second ? <span className="block truncate type-caption leading-4 text-idpxyz-breadcrumb">{second}</span> : null}
    </span>
  );
}

/** 点一下复制，提示里写明复制的是谁的什么：一屏几十个号码，只说「已复制」分不清点中了哪一个。 */
export function useCopy() {
  const { addToast } = useToast();
  return (what: string, value: string, brief = value) => {
    navigator.clipboard.writeText(value).then(
      () => addToast({ type: 'success', title: '已复制' + what, message: brief, duration: 2200 }),
      () => addToast({ type: 'warning', title: '没能复制', message: '浏览器没有放行剪贴板，请手动选中复制' }),
    );
  };
}
export function CopyText({ what, value, className = '', children }: { what: string; value?: string; className?: string; children?: ReactNode }) {
  const copy = useCopy();
  if (!value) return <span className="text-idpxyz-breadcrumb">—</span>;
  return (
    <button
      type="button"
      tabIndex={-1}
      className={'bp-copy ' + className}
      title={'点一下复制' + what + '：' + value}
      onClick={(e) => {
        e.stopPropagation();
        copy(what, value);
      }}
    >
      <span className="truncate">{children ?? value}</span>
      <Copy aria-hidden className="h-3 w-3 shrink-0" />
    </button>
  );
}
/** 弹层从按钮右下角展开。 */
export const under = (el: Element, width = 208): [number, number] => {
  const box = el.getBoundingClientRect();
  return [box.right - width, box.bottom + 3];
};

/** 这一下按键该归焦点所在的控件，不归页面。 */
export function keysTaken(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest('[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"],[role="combobox"],[role="tablist"]')) return true;
  if (target.isContentEditable || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true;
  return target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'checkbox';
}
export function KeyTable({ title, lines }: { title: string; lines: readonly (readonly [string, string])[] }) {
  return (
    <section>
      <h3 className="mb-1 type-section font-semibold text-idpxyz-textBright">{title}</h3>
      <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2">
        {lines.map(([what, key]) => (
          <div key={what} className="flex items-center justify-between gap-3 border-b border-idpxyz-border py-1.5 type-body">
            <dt className="text-idpxyz-text">{what}</dt>
            <dd>
              <Key>{key}</Key>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
/** 拖动时跟着指针走的提示：拖的是什么，压着的地方放下会怎样；还没压到放得下的地方时写能放到哪。 */
export function DragCard<Source, Place>({ drag, hint }: { drag: { view: DragView<Source, Place> | null; ghostRef: RefObject<HTMLDivElement | null>; verdictAt: (place: Place | null) => { tone: string; text: string } | null }; hint: string }) {
  if (!drag.view) return null;
  const verdict = drag.verdictAt(drag.view.over);
  return createPortal(
    <div ref={drag.ghostRef} className="sw-ghost" data-tone={verdict?.tone} role="status">
      <div className="truncate type-value font-medium text-idpxyz-textBright">{drag.view.label}</div>
      <div className="type-body text-idpxyz-breadcrumb">{verdict?.text ?? (drag.view.over ? '原来就在这里' : hint)}</div>
    </div>,
    document.body,
  );
}
