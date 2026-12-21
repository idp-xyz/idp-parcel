import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { ChevronRight, Plus, Trash2 } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';

/**
 * 逐行的区（收款账户、联系人、监管登记号）里的一行：平时收成一行摘要，点开才出那一行的全部格。一个账户九格、一位联系人七八格，
 * 几行全摊开时人要在几十格里找自己要改的那一格；收着的时候一眼看得出有哪几行、各是谁。
 *
 * `forcedOpen` 的行不许收：还缺必填的、登记册点了问题的——收起来人就看不见要补哪一格，「滚到第一个缺项」也找不到它
 * （收着的行不渲染格）。移除钮在行尾，收着也点得到。
 */
export function ProfileFormRow({
  title,
  summary,
  open,
  forcedOpen,
  onToggle,
  onStick,
  onRemove,
  removeLabel,
  locked,
  children,
}: {
  /** 行的名字：有名的显名（用途标签、联系人姓名），没填时显「收款账户 2」这样的序号名。 */
  title: string;
  /** 名字后面的摘要，弱显、一行截断；收着时才显。 */
  summary?: ReactNode;
  open: boolean;
  forcedOpen: boolean;
  onToggle: () => void;
  /** 这一行被强制打开时调一次，让调用方把它记成「点开着」：不然人填上最后一格必填，行就在手底下自己收起来。 */
  onStick: () => void;
  onRemove: () => void;
  removeLabel: string;
  locked: boolean;
  children: ReactNode;
}) {
  const shown = open || forcedOpen;
  useEffect(() => {
    if (forcedOpen && !open) onStick();
    // 只看这两个值：onStick 每次渲染都是新函数，列进去就成了每次渲染都跑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forcedOpen, open]);
  return (
    <div className="min-w-0 rounded-md border border-idpxyz-border">
      <div className={`flex items-center gap-1 pl-1 pr-1.5 ${shown ? 'border-b border-idpxyz-border bg-idpxyz-editor' : ''}`}>
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-2 text-left hover:bg-idpxyz-editor disabled:cursor-default"
          aria-expanded={shown}
          disabled={forcedOpen}
          onClick={onToggle}
        >
          <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-idpxyz-breadcrumb transition-transform ${shown ? 'rotate-90' : ''}`} aria-hidden="true" />
          <span className="shrink-0 type-value font-medium text-idpxyz-text">{title}</span>
          {!shown && summary ? <span className="min-w-0 truncate type-body text-idpxyz-breadcrumb">{summary}</span> : null}
        </button>
        <RemoveIconButton aria-label={removeLabel} disabled={locked} onClick={onRemove} />
      </div>
      {shown ? (
        <fieldset disabled={locked} className="min-w-0 px-3 py-3">
          {children}
        </fieldset>
      ) : null}
    </div>
  );
}

/**
 * 哪几行点开着。按行号记；移除一行后它后面的行号都减一，点开的那几个跟着挪，不然会张冠李戴地打开下一行。
 * 新添的行不用记——它还缺必填，本来就是 forcedOpen；填完之后人自己收。
 */
export function useOpenRows(initialRow?: number) {
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set(initialRow === undefined ? [] : [initialRow]));
  return {
    has: (index: number) => open.has(index),
    toggle: (index: number) =>
      setOpen((previous) => {
        const next = new Set(previous);
        if (!next.delete(index)) next.add(index);
        return next;
      }),
    add: (index: number) => setOpen((previous) => new Set(previous).add(index)),
    removed: (index: number) =>
      setOpen((previous) => new Set([...previous].filter((at) => at !== index).map((at) => (at > index ? at - 1 : at)))),
  };
}

/** 问题表里有没有落在这一行身上的：行的路径本身，或它下面任何一格。 */
export function rowHasProblems(problems: Record<string, string[]>, rowPath: string): boolean {
  return Object.entries(problems).some(([path, lines]) => lines.length > 0 && (path === rowPath || path.startsWith(`${rowPath}.`) || path.startsWith(`${rowPath}[`)));
}

type ButtonProps = ComponentProps<typeof Button>;

/** 表单里「添加一行 / 一项」的钮：一律描边小钮带加号。此前有的是描边钮、有的是一行灰字，看不出是同一类动作。 */
export function AddRowButton({ children, className, ...props }: Omit<ButtonProps, 'variant' | 'size'>) {
  return (
    <Button variant="outline" size="sm" className={`type-body text-idpxyz-text ${className ?? ''}`} {...props}>
      <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
      {children}
    </Button>
  );
}

/** 表单里「移除这一行 / 这一项」的钮：行尾一枚垃圾桶，名字在 aria-label 与悬停里。 */
export function RemoveIconButton({ className, ...props }: Omit<ButtonProps, 'variant' | 'size' | 'children'> & { 'aria-label': string }) {
  return (
    <Button variant="ghost" size="sm" title={props['aria-label']} className={`shrink-0 px-2 text-idpxyz-breadcrumb ${className ?? ''}`} {...props}>
      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
    </Button>
  );
}
