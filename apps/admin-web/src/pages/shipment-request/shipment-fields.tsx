import { useId, useRef, useState, type ClipboardEvent, type ReactNode } from 'react';
import { Check, CircleAlert, CircleCheck, CircleX } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { invalidateAnswers } from '../../query/answers';
import type { QueryDomain } from '../../query/resources';
import { serverNow } from '../../query/server-clock';
import { inputClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { matchNumbers } from './pasted-numbers';
import { runShipmentJobs, type Settled, type ShipmentJob } from './shipment-draft';

// 运单页那几张表单共用的几样：送出去、说结果、几选一、写依据。

export interface SheetForm {
  onDirty: (dirty: boolean, running?: boolean) => void;
  onClose: () => void;
  /** 办成了，交回一句怎么说，与各件办得怎样。 */
  onDone: (said: string, results: readonly Settled[]) => void;
}

/** 几件一起办的，结果一样的合成一句。 */
function sumUp(results: readonly Settled[], unit: string): string {
  if (results.length <= 1) return results[0]?.text ?? '';
  const words = new Map<string, string[]>();
  for (const { name, text } of results) words.set(text, [...(words.get(text) ?? []), name ?? '']);
  return [...words].map(([text, names]) => `${names.length === results.length ? `${names.length} ${unit}` : names.join('、')}：${text}`).join('；');
}

export function useShipmentWrite({ unsaved, unit = '件', domain = 'shipment-request', onDirty, onDone }: { unsaved: boolean; /** 几样一起办时按什么数。 */ unit?: string; /** 登的是哪一块的册：没等到答复时，那一块的旧答案一并作废。 */ domain?: QueryDomain } & Pick<SheetForm, 'onDirty' | 'onDone'>) {
  const [state, setState] = useState({ busy: false, doing: '', alarm: '', tried: false, results: [] as Settled[] });
  const { form, live, point, finish } = useSheetForm(registrationGroup(domain), { unsaved: unsaved || state.busy, running: state.busy, onDirty });
  const landed = useRef(new Map<string, Settled>());
  const running = useRef(false);
  const write = async (wrong: boolean, jobs: readonly ShipmentJob[]) => {
    if (running.current) return;
    if (wrong) {
      setState((now) => ({ ...now, alarm: '', tried: true }));
      return point();
    }
    running.current = true;
    setState((now) => ({ ...now, busy: true, alarm: '', tried: true }));
    const halted = await runShipmentJobs(jobs, serverNow().toISOString(), landed.current, () => live.current, (at) => jobs.length > 1 && setState((now) => ({ ...now, doing: `正在办第 ${at} ${unit}，共 ${jobs.length} ${unit}` })));
    running.current = false;
    if (!live.current) return;
    const results = jobs.flatMap((job) => landed.current.get(job.key) ?? []);
    const failed = results.filter((result) => !result.done);
    if (!halted && !failed.length) {
      finish();
      // 办完以后留着给人看结果的表单，不能还停在「正在办」：一按就关的那些随后就不在了。
      setState({ busy: false, doing: '', alarm: '', tried: false, results });
      return onDone(sumUp(results, unit), results);
    }
    // 没等到答复的那一件可能已经登上了：别的页手里的旧答案一并作废。
    invalidateAnswers([domain]);
    setState({ busy: false, doing: '', tried: true, results, alarm: halted || (jobs.length === 1 ? failed[0].text : `${failed.length} ${unit}没办成，原因写在各${unit}后面。`) });
  };
  /** 这张表单送过的一件：登上了，或没等到答复、说不准登没登上。答了没收的不算。 */
  const sent = (key: string): Settled | undefined => {
    const one = landed.current.get(key);
    return one?.done || one?.unsure ? one : undefined;
  };
  return { ...state, form, sent, write, edited: () => setState((now) => (now.alarm ? { ...now, alarm: '' } : now)) };
}
export function Note({ good, children }: { good?: boolean; children: ReactNode }) {
  const Icon = good ? CircleCheck : CircleAlert;
  const tone = good ? 'success' : 'warning';
  return (
    <div role="status" className="flex items-start gap-2 rounded-lg border px-3 py-2 type-body text-idpxyz-text" style={{ borderColor: `var(--ds-status-${tone}-border)` }}>
      <Icon aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: `var(--ds-status-${tone}-fg)` }} />
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}

export interface PickOption {
  value: string;
  first: ReactNode;
  second?: ReactNode;
  disabled?: boolean;
  /** 这一条叫得出的几个号：贴一串号就照它勾。 */
  numbers?: readonly string[];
}
/** 多到这么多条，一条条勾就太慢了：给全选和贴号，列表自己滚。 */
const crowded = 6;

/** 一串号贴进来就勾上；认不出的留在格子里点名，不悄悄丢掉。 */
function PasteNumbers({ options, chosen, unit, charges, onChange }: { options: readonly PickOption[]; chosen: readonly string[]; unit: string; charges?: boolean; onChange: (chosen: string[]) => void }) {
  const [text, setText] = useState('');
  const [said, setSaid] = useState('');
  const take = (typed: string) => {
    const { found, unknown } = matchNumbers(typed, options.map(({ value, numbers = [] }) => ({ value, numbers })), charges);
    if (!found.length && !unknown.length) return;
    onChange([...new Set([...chosen, ...found])]);
    setText(unknown.join(' '));
    setSaid([found.length ? `勾上了 ${found.length} ${unit}` : '', unknown.length ? `这 ${unknown.length} 个号不在下面：${unknown.slice(0, 5).join('、')}${unknown.length > 5 ? ' 等' : ''}` : ''].filter(Boolean).join('；'));
  };
  return (
    <>
      <span className="flex gap-2">
        <input
          className={inputClass}
          aria-label="贴一串号来勾"
          placeholder={charges ? '贴一串运单号或包裹号，一次勾上' : '贴一串包裹号或客户件号，一次勾上'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            take(text);
          }}
          onPaste={(e: ClipboardEvent<HTMLInputElement>) => {
            e.preventDefault();
            take(`${text} ${e.clipboardData.getData('text')}`);
          }}
        />
        <Button type="button" size="sm" variant="outline" className="shrink-0 whitespace-nowrap text-idpxyz-text" disabled={!text.trim()} onClick={() => take(text)}>
          勾上
        </Button>
      </span>
      {said ? (
        <span role="status" className="block type-caption leading-5 text-idpxyz-text">
          {said}
        </span>
      ) : null}
    </>
  );
}

/** 每条两行字的几选一；`many` 时可以勾几条。挑的是费用时给 `charges`：贴一个运单号，这一票的几笔都勾上。 */
export function Pick({ label, options, chosen, many, unit = '件', charges, issue, onChange }: { label: string; options: readonly PickOption[]; chosen: readonly string[]; many?: boolean; unit?: string; charges?: boolean; issue?: string; onChange: (chosen: string[]) => void }) {
  const group = useId();
  const open = options.filter((option) => !option.disabled).map((option) => option.value);
  const all = open.every((value) => chosen.includes(value));
  const long = many && options.length >= crowded;
  return (
    <Slot label={label} must as="div" issue={issue}>
      {long ? (
        <span className="mb-1.5 block space-y-1.5">
          {options.some((option) => option.numbers?.length) ? <PasteNumbers options={options} chosen={chosen} unit={unit} charges={charges} onChange={onChange} /> : null}
          <span className="flex items-center justify-between gap-2 type-body text-idpxyz-text">
            勾了 {chosen.length} {unit}，共 {options.length} {unit}
            <Button type="button" size="sm" variant="outline" className="text-idpxyz-text" onClick={() => onChange(all ? [] : open)}>
              {all ? '全不勾' : '全勾上'}
            </Button>
          </span>
        </span>
      ) : null}
      <span role={many ? 'group' : 'radiogroup'} aria-label={label} className={`block space-y-1.5${long ? ' max-h-80 overflow-y-auto pr-1' : ''}`} data-wrong={issue ? '' : undefined}>
        {options.map(({ value, first, second, disabled }) => {
          const on = chosen.includes(value);
          return (
            <label
              key={value}
              className={`flex items-start gap-2 rounded-lg border px-3 py-2 type-body ${disabled ? 'opacity-60' : 'cursor-pointer'} ${on ? 'border-[color:var(--ds-status-info-border)] bg-[color:var(--ds-status-info-bg-subtle)]' : 'border-idpxyz-border'}`}
            >
              <input
                type={many ? 'checkbox' : 'radio'}
                name={group}
                className="mt-1"
                disabled={disabled}
                checked={on}
                onChange={() => onChange(many ? (on ? chosen.filter((each) => each !== value) : [...chosen, value]) : [value])}
              />
              <span className="min-w-0">
                <span className="block break-words text-idpxyz-text">{first}</span>
                {second ? <span className="block break-words type-caption leading-5 text-idpxyz-breadcrumb">{second}</span> : null}
              </span>
            </label>
          );
        })}
      </span>
    </Slot>
  );
}

export function Words({ label, value, issue, hint, placeholder, onChange }: { label: string; value: string; issue?: string; hint?: string; placeholder?: string; onChange: (value: string) => void }) {
  return (
    <Slot label={label} must issue={issue}>
      <textarea rows={3} className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ')} placeholder={placeholder} value={value} data-wrong={issue ? '' : undefined} onChange={(e) => onChange(e.target.value)} />
      {hint ? <Hint>{hint}</Hint> : null}
    </Slot>
  );
}
export function Line({ label, value, issue, hint, placeholder, onChange, onLeave }: { label: string; value: string; issue?: string; hint?: string; placeholder?: string; onChange: (value: string) => void; /** 离开这一格时：把写的规整过来。边敲边改字会打断输入法，也会把光标挪走。 */ onLeave?: () => void }) {
  return (
    <Slot label={label} must issue={issue}>
      <input className={inputClass} placeholder={placeholder} value={value} data-wrong={issue ? '' : undefined} onChange={(e) => onChange(e.target.value)} onBlur={onLeave} />
      {hint ? <Hint>{hint}</Hint> : null}
    </Slot>
  );
}

/** 送出去就不能改的一格：接着办的时候照送的那一份写着，不再给改。 */
export const Sent = ({ label, value, by }: { label: string; value: string; by: Settled }) => (
  <Slot label={label} as="div">
    <span className="block break-words type-body text-idpxyz-textBright">{value}</span>
    <Hint>{by.done ? '已经登上了' : '已经送出去，没等到答复，说不准登没登上；接着办还照它'}</Hint>
  </Slot>
);

/** 几件一起办、有没办成的：各件说到哪了。 */
export function Results({ results }: { results: readonly Settled[] }) {
  if (results.length <= 1) return null;
  return (
    <ul aria-label="各件办得怎样" className="space-y-1">
      {results.map(({ key, name, done, text }) => {
        const Icon = done ? Check : CircleX;
        return (
          <li key={key} className="flex items-start gap-2 type-body text-idpxyz-text">
            <Icon aria-hidden className="mt-0.5 h-3.5 w-3.5 shrink-0" style={{ color: `var(--ds-status-${done ? 'success' : 'danger'}-fg)` }} />
            <span className="min-w-0 break-words">
              {name}：{text}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
