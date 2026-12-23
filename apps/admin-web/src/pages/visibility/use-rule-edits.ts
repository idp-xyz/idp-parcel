// 页上攒着的改动：记在标签里，册子每重读一次就接到新的那一份上。三页、五本册都用它。
import { useLayoutEffect, useMemo, useRef } from 'react';
import { useTabViewState } from '../../templates/workspace-view-state';
import { caughtUp, changesOf, dropped, landedWith, put, withEdits, type Edits, type EditState, type Held, type Merge, type RuleVersion } from './rule-draft';
import { contentOf, type Pressed } from './rule-register';

interface Read<Value> {
  /** 照着改的是哪一版；一份一登的册子不给。 */
  version?: string;
  held: Held<Value>;
  /** 登过的各版：没等到答复的那一回，在这里认得出它其实登上了。 */
  versions?: readonly (RuleVersion & { entries: readonly object[] })[];
}

export function useRuleEdits<Value>(name: string, read: Read<Value> | null, same: (one: Value, other: Value) => boolean, merge?: Merge<Value>) {
  const [stored, setStored] = useTabViewState<EditState<Value> | null>(name, null, false);
  const pressed = useRef<Pressed | null>(null);
  const sent = useRef<Edits<Value>>(new Map());
  const found = useRef('');
  const blank = useMemo((): EditState<Value> => ({ base: read?.held ?? new Map(), version: read?.version, edits: new Map(), clashes: new Set(), sending: null }), [read?.held, read?.version]);
  const state = stored ?? blank;
  const change = (step: (state: EditState<Value>) => EditState<Value>) => setStored((now) => step(now ?? blank));
  useLayoutEffect(() => {
    if (!read) return;
    const asked = pressed.current;
    const mine = asked && found.current !== asked.version && read.versions?.find((row) => row.version === asked.version && row.approvedBy === asked.approvedBy && contentOf(row.entries) === asked.content);
    if (mine) found.current = mine.version;
    const landed = sent.current;
    change((now) => caughtUp(mine ? landedWith(now, landed, mine.version, same) : now, read, same, merge));
  }, [read?.held, read?.version]);
  const now = useMemo(() => withEdits(state.base, state.edits), [state.base, state.edits]);
  const changes = useMemo(() => changesOf(state.base, state.edits, same), [state.base, state.edits]);
  return {
    /** 登着的；`now` 是套上改动以后的。 */
    held: state.base,
    version: state.version,
    edits: state.edits,
    now,
    changes,
    clashes: state.clashes,
    busy: state.sending !== null,
    /** 改几处；要照着此刻的样子改的给函数。 */
    put: (next: Iterable<readonly [string, Value | null]> | ((now: ReadonlyMap<string, Value>) => Iterable<readonly [string, Value | null]>)) => change((s) => put(s, typeof next === 'function' ? next(withEdits(s.base, s.edits)) : next, same)),
    drop: (keys?: readonly string[]) => change((s) => dropped(s, keys)),
    pressed,
    /** 送出去之前记下这一份，送完说成没成：表单半途收掉了也照样算。 */
    sending: async <Answer extends { issue: string; version?: string }>(send: () => Promise<Answer>): Promise<Answer> => {
      sent.current = state.edits;
      change((s) => ({ ...s, sending: state.edits }));
      let answer: Answer | null = null;
      try {
        answer = await send();
        return answer;
      } finally {
        const done = answer && !answer.issue ? answer : null;
        if (done) pressed.current = null;
        // 分几步登的，头一步登上以后册子可能已经重读过，那时就接好了。
        const caught = !!done?.version && found.current === done.version;
        change((s) => (done && !caught ? landedWith(s, state.edits, done.version, same) : put({ ...s, sending: null }, [], same)));
      }
    },
  };
}
export type RuleEdits<Value> = ReturnType<typeof useRuleEdits<Value>>;
