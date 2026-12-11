import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';
import { formatInstant } from '../catalogue-view';

// 各册共用的摆法：一条登记一段（标题行 + 两列「名称 / 值」），空册一块说明。只有生产权威区间用表——它每行同形、成百上千；
// 其余几册一条有十来格、其中几格是整句话，排成表要横向滚。逐条的登记限了宽：页是占满屏幕的，两列「名称 / 值」跟着拉到
// 两千像素宽时，名称与值、左列与右列都隔得对不上。

/** 空册：一块说明，说清这一册记什么、怎么会有第一条。一行灰字读起来像数据缺件。 */
export function EmptyRegister({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="flex max-w-[1080px] flex-col items-center px-4 py-12 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-idpxyz-hover">
        <Inbox className="h-5 w-5 text-idpxyz-textMuted" aria-hidden />
      </span>
      <p className="mt-3 type-body font-bold text-idpxyz-textBright">{title}</p>
      <p className="mt-1 max-w-md type-caption leading-5 text-idpxyz-textMuted">{hint}</p>
    </div>
  );
}

/** 时刻：显到分钟、不折行；悬停给到秒带时区的全文。 */
export function Instant({ value }: { value: string }) {
  return (
    <time dateTime={value} title={formatInstant(value)} className="whitespace-nowrap tabular-nums">
      {formatInstant(value, { precision: 'minute' })}
    </time>
  );
}

export interface RecordField {
  label: string;
  value: ReactNode;
  /** 引用、编号这类要逐字比对的值用等宽。 */
  mono?: boolean;
  /** 整句话的格占满一行。 */
  wide?: boolean;
}

/** 一条登记的各格：两列「名称 / 值」，写法与详情页「基本信息」一致。 */
export function RecordFields({ fields, className, columns = 2 }: { fields: readonly RecordField[]; className?: string; /** 窄栏里（右侧一栏）排一列。 */ columns?: 1 | 2 }) {
  return (
    <dl className={`grid grid-cols-1 gap-x-8 gap-y-2 ${columns === 2 ? 'sm:grid-cols-2' : ''} ${className ?? ''}`.trim()}>
      {fields.map((field) => (
        <div key={field.label} className={`flex gap-3 type-body leading-5 ${field.wide ? 'sm:col-span-2' : ''}`}>
          <dt className="w-[84px] shrink-0 text-idpxyz-textMuted">{field.label}</dt>
          <dd className={`min-w-0 flex-1 break-words text-idpxyz-text ${field.mono ? 'font-mono' : ''}`}>{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** 一册里逐条排下来的登记：条与条之间一道线，不各套一个框。 */
export function RecordList({ children }: { children: ReactNode }) {
  return <ul className="-my-4 max-w-[1080px] divide-y divide-idpxyz-border">{children}</ul>;
}

export function RecordItem({ heading, aside, children }: { heading: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <li className="py-4">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        {heading}
        {aside ? <span className="ml-auto type-caption text-idpxyz-textMuted">{aside}</span> : null}
      </div>
      {children}
    </li>
  );
}
