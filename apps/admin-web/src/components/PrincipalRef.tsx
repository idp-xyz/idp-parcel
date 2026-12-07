import { shortPrincipalRef, shortenEmbeddedPrincipalRefs } from './principal-ref';

/**
 * 主体引用格：登了姓名的示姓名，没登的显短名；悬停给全文（title 里的全文可由浏览器选中复制）。
 * 姓名表由调用的页面读一次传进来：每格各读一遍，一张表就是几十次请求。
 */
export function PrincipalRef({
  value,
  className,
  names,
}: {
  value: string;
  className?: string;
  names?: ReadonlyMap<string, string>;
}) {
  const name = names?.get(value);
  return (
    <span className={name ? className : (className ?? 'font-mono')} title={value}>
      {name ?? shortPrincipalRef(value)}
    </span>
  );
}

/** 文本里嵌着主体引用的格（如「授权类型@发行方#主体」）：显缩短后的文本，悬停给原文。 */
export function PrincipalText({ value, className }: { value: string; className?: string }) {
  return (
    <span className={className} title={value}>
      {shortenEmbeddedPrincipalRefs(value)}
    </span>
  );
}
