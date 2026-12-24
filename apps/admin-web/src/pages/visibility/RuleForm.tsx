// 右栏里的「登记」：把页上改过的几处列出来核一遍，补上缺的，写明谁定的、从何时起用，登上去。
import { useRef, useState, type ReactNode } from 'react';
import { ClipboardCheck, Undo2 } from 'lucide-react';
import { invalidateAnswers } from '../../query/answers';
import { startIssue, startNow, type Start } from '../network/network-draft';
import { FormFrame, momentText, readWall, StartField } from '../network/network-fields';
import { useActingOperator } from '../governance/use-acting-operator';
import { inputClass } from '../party/party-workspace-parts';
import { Slot } from '../party/PublicationRun';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { visibilityAnswersDomain } from './claim-api';
import { KnownInput } from '../customs/customs-fields';
import { fromTheStart, type RuleVersion } from './rule-draft';

export interface FormLine {
  key: string;
  label: string;
  before: string;
  after: string;
  /** 别人也刚改过这一处。 */
  clash?: boolean;
  /** 这一处不改了。 */
  drop: () => void;
}
/** 还缺的一样，填一次补上用得着它的每一处。 */
export interface FormGap {
  id: string;
  label: string;
  placeholder: string;
  known: readonly string[];
  /** 几处要用。 */
  count: number;
  fill: (value: string) => void;
}

const mark = (issue: string) => (issue ? '' : undefined);

/** 一格改过没有：改过的写出原来是什么。 */
export const Was = ({ children }: { children: ReactNode }) => <p className="type-caption leading-5 text-[color:var(--ds-status-info-fg)]">{children}</p>;

/** 右栏里要写字的一格（团队、文案）。候选在打开时定下：每敲一个字就去改那一格，候选跟着变会跳。 */
export function WordInput({ id, label, value, known, missing, placeholder, autoFocus = false, onChange }: { id: string; label: string; value: string; known: readonly string[]; missing: string; placeholder: string; autoFocus?: boolean; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  const [offered] = useState(() => known);
  // 照别家的来、改回原样时，这一格从外面变了，字要跟上；自己敲的空格不算变。
  const sent = useRef(value);
  if (value !== sent.current) {
    sent.current = value;
    setText(value);
  }
  const focused = useRef(false);
  return (
    <span
      className="block"
      ref={(at) => {
        if (!at || !autoFocus || focused.current) return;
        focused.current = true;
        at.querySelector('input')?.focus();
      }}
    >
      <Slot label={label} must issue={text.trim() ? undefined : missing}>
        <KnownInput
          {...{ id, label, placeholder }}
          value={text}
          known={offered}
          onChange={(next) => {
            setText(next);
            sent.current = next.trim();
            onChange(next.trim());
          }}
        />
      </Slot>
    </span>
  );
}

export function RuleForm({
  title,
  intro,
  lines,
  gaps = [],
  dated,
  children,
  extraWrong = false,
  submit = '登记',
  go,
  onDirty,
  onClose,
  onDone,
}: {
  title: string;
  intro: string;
  lines: readonly FormLine[];
  gaps?: readonly FormGap[];
  /** 整本出一版的册子：新的接在哪几版后面、头一版能不能从头算起。登上马上算的不给。 */
  dated?: { versions: readonly RuleVersion[]; first?: 'start'; /** 新的一版接上以后，哪些已经发生的不跟着变。 */ hint?: string };
  children?: (tried: boolean) => ReactNode;
  extraWrong?: boolean;
  submit?: string;
  /** 登上去；没登成的 `issue` 是一句为什么。`at` 是定下的起用时刻，「登记后马上」的是按下的这一刻。 */
  /** 办到一半关了表单的，`going` 就答不接着办了。 */
  go: (when: { at: string; now: boolean; approvedBy: string; going: () => boolean }) => Promise<{ issue: string; note?: string }>;
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  /** `note` 是登上了、可是和刚才填的有出入，要告诉人的一句。 */
  onDone: (note?: string) => void;
}) {
  const [state, setState] = useState({ busy: false, alarm: '', tried: false });
  const [start, setStart] = useState<Start>(startNow);
  const [filled, setFilled] = useState<Readonly<Record<string, string>>>({});
  const [by, setBy] = useState<string | null>(null);
  const own = useActingOperator().name;
  const approvedBy = (by ?? own).trim();
  // 没等到答复的那一次其实登上了，左边一重读，要登的几处就都不剩；一处一处撤回也到这儿。
  const settled = !lines.length && !children;
  const unsaved = state.busy || (!settled && (by !== null || start.mode === 'at' || Object.values(filled).some((v) => v.trim())));
  const { form, live, point, finish } = useSheetForm(registrationGroup('visibility-rules'), { unsaved, running: state.busy, onDirty });
  // 填了头一个字就不算缺了，格子还要摆着让人写完；补的一直是头一回缺它的那几处。
  const [asked] = useState(() => new Map<string, FormGap>());
  for (const gap of gaps) if (!asked.has(gap.id)) asked.set(gap.id, gap);
  const missing = (id: string) => (gaps.some((gap) => gap.id === id) && !(filled[id] ?? '').trim() ? '要填' : '');
  const fromStart = dated?.first === 'start' && !dated.versions.length && start.mode === 'now';
  const early = dated && !fromStart ? startIssue(start, dated.versions, readWall, Date.now(), momentText) : '';
  const wrong = [...asked.keys()].some((id) => missing(id)) || !approvedBy || !!early || extraWrong;
  const press = async () => {
    if (state.busy) return;
    if (wrong) {
      setState({ busy: false, alarm: '', tried: true });
      return point();
    }
    setState({ busy: true, alarm: '', tried: true });
    const at = fromStart ? fromTheStart : start.mode === 'now' ? new Date().toISOString() : (readWall(start.at) ?? '');
    const { issue, note } = await go({ at, now: start.mode === 'now', approvedBy, going: () => live.current });
    if (!live.current) return;
    invalidateAnswers([visibilityAnswersDomain]);
    if (issue) return setState({ busy: false, alarm: issue, tried: true });
    finish();
    onDone(note);
  };
  const { tried } = state;
  return (
    <FormFrame icon={ClipboardCheck} title={title} intro={intro} write={{ form, busy: state.busy, alarm: settled ? '' : state.alarm }} submit={settled ? null : submit} onSubmit={() => void press()} onClose={onClose}>
      {lines.length ? (
        <ul className="m-0 list-none divide-y divide-idpxyz-border rounded border border-idpxyz-border p-0" aria-label="改了哪几处">
          {lines.map((line) => (
            <li key={line.key} className="flex items-start gap-2 px-3 py-2 type-body">
              <span className="min-w-0 flex-1">
                <span className="block text-idpxyz-textBright">{line.label}</span>
                <span className="block text-idpxyz-text">
                  <span className="text-idpxyz-breadcrumb">{line.before}</span>
                  <span className="mx-1.5 text-idpxyz-breadcrumb" aria-label="改成">
                    →
                  </span>
                  {line.after}
                </span>
                {line.clash ? <span className="block text-[color:var(--ds-status-warning-fg)]">刚有人改过这一处，登下去会换成你的</span> : null}
              </span>
              <button type="button" className="sw-icon shrink-0" aria-label={`${line.label}不改了`} title="不改这一处" disabled={state.busy} onClick={line.drop}>
                <Undo2 aria-hidden className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {settled ? (
        <p className="type-body text-idpxyz-text">没有要登的改动了，册上现在就是这样。</p>
      ) : (
        <>
          {[...asked.values()].filter((gap) => gaps.some((g) => g.id === gap.id) || filled[gap.id]).map((gap) => (
            <Slot key={gap.id} label={gap.label} must issue={tried ? missing(gap.id) || undefined : undefined}>
              <KnownInput
                id={`gap-${gap.id}`}
                label={gap.label}
                value={filled[gap.id] ?? ''}
                known={gap.known}
                wrong={tried && !!missing(gap.id)}
                placeholder={gap.placeholder}
                onChange={(value) => {
                  setFilled((before) => ({ ...before, [gap.id]: value }));
                  gap.fill(value.trim());
                }}
              />
            </Slot>
          ))}
          {children?.(tried)}
          {dated ? (
            <StartField
              value={start}
              words={dated.first === 'start' && !dated.versions.length ? ['从头算起', '定个时间'] : undefined}
              issue={(tried || start.at) && early ? early : undefined}
              hint={dated.hint ?? (dated.first === 'start' ? '按动态发生的时间算：这一刻以前发生的，照旧的归' : dated.versions.length ? '到那一刻新的接上，旧的自动停用' : undefined)}
              onChange={setStart}
            />
          ) : null}
          <Slot label="谁定的" must issue={tried && !approvedBy ? '写上谁定的' : undefined}>
            <input className={inputClass} placeholder="如 客服主管" value={by ?? own} data-wrong={mark(tried && !approvedBy ? '1' : '')} onChange={(e) => setBy(e.target.value)} />
          </Slot>
        </>
      )}
    </FormFrame>
  );
}
