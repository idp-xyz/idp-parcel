import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Copy, X, type LucideIcon } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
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

/** 树表行首的连线：上面各层还要不要往下接、这一行是不是同辈里最后一个。 */
export function Guides({ row }: { row: { level: number; guides: readonly boolean[]; last: boolean } }) {
  if (row.level === 0) return null;
  return (
    <>
      {row.guides.map((on, i) => (
        <span key={i} aria-hidden className={'sw-guide' + (on ? ' sw-guide-line' : '')} />
      ))}
      <span aria-hidden className={'sw-guide ' + (row.last ? 'sw-guide-end' : 'sw-guide-tee')} />
    </>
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
/** 右栏里的一张：表头与下面自己滚的内容。`aside` 是表头右边另摆的去处。 */
export function Sheet({ icon: Icon, title, intro, aside, onClose, children }: { icon: LucideIcon; title: string; intro: ReactNode; aside?: ReactNode; onClose: () => void; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  // 打开就能接着打字：光标落在头一个还空着、又不是可空的格里。那一格在下面、要滚过去才看得见的就不去，先让人看见已经填好的。没有要填的
  // 是只看的右栏，光标留在左边，方向键接着走。
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      const fields = [...(body.current?.querySelectorAll<HTMLInputElement>('input,textarea,select,button[aria-expanded]') ?? [])];
      // 选单是一枚按钮，没选时字是「未选」。
      const empty = (f: HTMLElement & { value?: string }) => (f.tagName === 'BUTTON' ? f.textContent === '未选' : !f.value);
      if (!body.current || fields.includes(document.activeElement as HTMLInputElement)) return;
      // 顺手用的那种（照别家的来、往名单里加人）不是要填的。
      const first = fields.find((f) => !f.closest('[data-shortcut]') && !f.disabled && !f.readOnly && empty(f) && f.placeholder !== '可空' && !['checkbox', 'radio'].includes(f.type));
      if (!first) return;
      if (first.getBoundingClientRect().bottom <= body.current.getBoundingClientRect().bottom) first.focus();
      else body.current.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <>
      <div className="flex shrink-0 items-start gap-2 border-b border-idpxyz-border px-5 py-3">
        <Icon aria-hidden className="mt-1 h-4 w-4 shrink-0 text-idpxyz-accent" />
        <div className="min-w-0 flex-1">
          {/* 有的标题照抄海关或对方的原文，可以很长；挤掉下面的内容不如收着，悬停看全。 */}
          <h2 className="line-clamp-3 break-words type-title font-semibold text-idpxyz-textBright" title={title.length > 40 ? title : undefined}>
            {title}
          </h2>
          <p className="type-body text-idpxyz-breadcrumb">{intro}</p>
        </div>
        {aside}
        <Button type="button" size="icon" variant="ghost" className="text-idpxyz-breadcrumb" aria-label="关闭" title="关闭（Esc）" onClick={onClose}>
          <X aria-hidden className="h-4 w-4" />
        </Button>
      </div>
      <div ref={body} tabIndex={-1} className="relative min-h-0 flex-1 overflow-y-auto px-5 pt-4 outline-none">
        {children}
      </div>
    </>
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
