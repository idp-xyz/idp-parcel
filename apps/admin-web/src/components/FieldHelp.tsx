import {
  Children,
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  type ReactNode,
} from 'react';
import { Info } from 'lucide-react';
import { Input, Popover, PopoverAnchor, PopoverContent, Textarea } from '@idpxyz/ui-primitives';
import { fieldCaption, nextHelpState, type HelpAction } from './field-help';

// 点击固定后再悬停其他说明时，也只保留最后打开的一条。
let closeActiveHelp: (() => void) | undefined;

interface FieldHelpProps {
  label: string;
  help: string;
}

/** 仅用于简短的补充说明。必填、风险、错误和操作入口保留在表单内。 */
export function FieldHelp({ label, help }: FieldHelpProps) {
  const [state, dispatch] = useReducer(nextHelpState, 'closed');
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const id = useId();
  const open = state !== 'closed' && !!help.trim();
  const cancel = () => window.clearTimeout(timer.current);
  useEffect(() => cancel, []);
  useLayoutEffect(() => {
    if (!open) return;
    closeActiveHelp?.();
    const close = () => send('dismiss');
    closeActiveHelp = close;
    return () => {
      if (closeActiveHelp === close) closeActiveHelp = undefined;
    };
  }, [open]);
  function send(action: HelpAction, delay = 0) {
    cancel();
    if (delay) timer.current = window.setTimeout(() => dispatch(action), delay);
    else dispatch(action);
  }
  if (!help.trim()) return null;

  // 共用浮层定位与弹窗栈。用锚点避免点击与聚焦各触发一次开关；浮层不夺走录入焦点。
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        if (!value) send('dismiss');
      }}
    >
      <PopoverAnchor asChild>
        <button
          type="button"
          ref={trigger}
          aria-label={label + '说明'}
          aria-expanded={open}
          aria-describedby={id}
          className="-my-1 -mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-idpxyz-breadcrumb hover:text-idpxyz-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-idpxyz-accent aria-expanded:text-idpxyz-accent"
          onPointerEnter={(event) => {
            if (event.pointerType === 'mouse') send('enter', 300);
          }}
          onPointerLeave={() => send('leave', 150)}
          onFocus={(event) => {
            if (event.currentTarget.matches(':focus-visible')) send('focus');
          }}
          onBlur={() => send('dismiss')}
          onClick={(event) => {
            event.stopPropagation();
            send('toggle');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
          }}
        >
          <Info size={14} aria-hidden="true" />
        </button>
      </PopoverAnchor>
      {!open && (
        <span hidden id={id}>
          {help}
        </span>
      )}
      <PopoverContent
        role="tooltip"
        id={id}
        side="top"
        align="center"
        sideOffset={4}
        collisionPadding={10}
        hideWhenDetached
        className="z-[100] w-max min-w-0 max-w-[min(320px,calc(100vw-20px))] whitespace-normal break-words px-3 py-2 text-start type-body leading-5"
        onPointerEnter={cancel}
        onPointerLeave={() => send('leave', 150)}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (trigger.current?.contains(event.target as Node)) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          send('dismiss');
        }}
      >
        {help}
      </PopoverContent>
    </Popover>
  );
}

interface FieldLabelProps {
  label: string;
  help?: string;
  helpLabel?: string;
  required?: boolean;
  htmlFor?: string;
  className?: string;
}

/** 帮助按钮与标签同级。点字段名聚焦输入框，点图标仅切换说明。 */
export function FieldLabel({ label, help, helpLabel, required, htmlFor, className }: FieldLabelProps) {
  const caption = fieldCaption(label, required);
  const Label = htmlFor ? 'label' : 'span';
  return (
    <span className={'inline-flex items-center align-middle ' + (className ?? '')}>
      <Label htmlFor={htmlFor}>
        {caption.text}
        {caption.required && <span className="ml-1 text-idpxyz-danger">*</span>}
      </Label>
      {help && <FieldHelp label={helpLabel ?? caption.text} help={help} />}
    </span>
  );
}

/** 单个直接输入控件用显式标签。组合字段以组名标识，各控件需各自提供可访问名称。 */
export function LabeledField({
  label,
  required,
  help,
  helpLabel,
  labelClassName,
  children,
}: Omit<FieldLabelProps, 'className' | 'htmlFor'> & {
  labelClassName?: string;
  children: ReactNode;
}) {
  const generatedId = useId();
  const caption = fieldCaption(label, required);
  let htmlFor: string | undefined;
  const controls = Children.map(children, (child) => {
    if (htmlFor || !isValidElement<{ id?: string; 'aria-required'?: boolean }>(child)) return child;
    const tag = child.type;
    if (tag !== Input && tag !== Textarea && tag !== 'input' && tag !== 'textarea' && tag !== 'select') return child;
    htmlFor = child.props.id ?? generatedId;
    return cloneElement(child, { id: htmlFor, 'aria-required': caption.required || child.props['aria-required'] });
  });
  return (
    <div className="min-w-0" role={htmlFor ? undefined : 'group'} aria-label={htmlFor ? undefined : caption.text}>
      <div className={labelClassName ?? 'mb-1 type-body text-idpxyz-breadcrumb'}>
        <FieldLabel label={caption.text} required={caption.required} help={help} helpLabel={helpLabel} htmlFor={htmlFor} />
      </div>
      {controls}
    </div>
  );
}
