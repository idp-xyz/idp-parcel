import type { ReactNode } from 'react';
import { Copy } from 'lucide-react';
import { useToast } from '@idpxyz/ui-theme-runtime';
import type { ProfileLogoRecord } from './api';
import { CompanyLogoMark } from './CompanyLogoMark';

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
