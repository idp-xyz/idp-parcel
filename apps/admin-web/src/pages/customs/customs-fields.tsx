// 「清关设置」几张表单共用的格子，和「登上去」那一套：没填对的点名、几条连着登、断了接着登。
import { useRef, useState } from 'react';
import { invalidateAnswers } from '../../query/answers';
import { inputClass } from '../party/party-workspace-parts';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { SearchableSelect, type PickerOption } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { ManyField, readWall } from '../network/network-fields';
import type { Start } from '../network/network-draft';
import { countryLabel } from '../refdata-names';
import { guardedSteps, stepLabel, type Direction, type GuardedStep, type StepEntry } from './customs-book';
import { stepWrong, type CustomsStep, type PayerChoice, type StepDraft, type StepDrafts } from './customs-draft';
import { runCustoms, type LandedCustoms } from './customs-run';
import { stepWords } from './CustomsTree';
import { customsAnswersDomain } from './use-customs-book';
import { Choice } from '../network/network-fields';

export function useCustomsWrite({ unsaved, onDirty, onDone }: { unsaved: boolean; onDirty: (dirty: boolean, running: boolean) => void; onDone: () => void }) {
  const [state, setState] = useState({ busy: false, alarm: '', tried: false });
  const { form, live, point, finish } = useSheetForm(registrationGroup('customs-setup'), { unsaved, running: state.busy, onDirty });
  const landed = useRef<LandedCustoms>(new Map());
  const stop = (alarm: string) => setState({ busy: false, alarm, tried: true });
  const write = async ({ wrong, steps, start }: { wrong: boolean; steps: readonly CustomsStep[]; start: Start }) => {
    if (state.busy) return;
    if (wrong) {
      stop('');
      return point();
    }
    if (!steps.length) return stop(start.mode === 'at' ? '内容没变，只改时间不起作用：在用的这一版照旧用着。' : '没有改动，不用登记。');
    setState({ busy: true, alarm: '', tried: true });
    const issue = await runCustoms(steps, { pressed: new Date().toISOString(), chosen: start.mode === 'now' ? undefined : (readWall(start.at) ?? undefined) }, landed.current, undefined, () => live.current);
    if (!live.current) return;
    if (issue) {
      // 没登成多半是册上变了：左边先重读，取消了再打开照的就是新的。这张表单照谁改的早已定下，不跟着变。
      invalidateAnswers([customsAnswersDomain]);
      return stop(issue);
    }
    finish();
    onDone();
  };
  return { ...state, form, write, edited: () => setState((now) => (now.alarm ? { ...now, alarm: '' } : now)) };
}

/** 能从用过的里挑、也能写新的一格。 */
export function KnownInput({ id, label, value, known, nameOf, wrong, placeholder, onChange, onLeave }: { id: string; label: string; value: string; known: readonly string[]; /** 候选是编号时，名称写在旁边。 */ nameOf?: (text: string) => string; wrong?: boolean; placeholder?: string; onChange: (value: string) => void; onLeave?: () => void }) {
  return (
    <>
      <input aria-label={label} className={inputClass} list={known.length ? id : undefined} placeholder={placeholder} value={value} data-wrong={wrong ? '' : undefined} onChange={(e) => onChange(e.target.value)} onBlur={onLeave} />
      {known.length ? (
        <datalist id={id}>
          {known.map((text) => (
            <option key={text} value={text} label={nameOf && nameOf(text) !== text ? nameOf(text) : undefined} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

export interface CountryGroupChoice extends PickerOption {
  members: readonly string[];
}
export function CountriesField({ chosen, countries, groups, wrong, onChange }: { chosen: readonly string[]; countries: readonly PickerOption[]; groups: readonly CountryGroupChoice[]; wrong?: boolean; onChange: (chosen: string[]) => void }) {
  return (
    <span className="block space-y-2" data-wrong={wrong ? '' : undefined}>
      <ManyField label="加一个国家" options={countries} nameOf={(code) => countryLabel(code)} add="加一个国家" {...{ chosen, onChange }} />
      {groups.length ? <SearchableSelect key={'groups ' + chosen.length} ariaLabel="整组加上" options={[...groups]} value="" emptyLabel="整组加上（如欧盟）" onChange={(code) => onChange([...new Set([...chosen, ...(groups.find((group) => group.value === code)?.members ?? [])])])} /> : null}
    </span>
  );
}

/** 付税费的流水上要不要写明付款人；一种清关方式登一次。`must` 在核对付款时：没登就核对不了。 */
export function PayerField({ value, must, wrong, onChange }: { value: PayerChoice; must?: boolean; wrong?: boolean; onChange: (value: PayerChoice) => void }) {
  return (
    <Slot label="付税费的流水上要不要写明是谁付的" must={must} as="div" issue={wrong ? '选一个' : undefined}>
      <Choice
        label="付税费的流水上要不要写明是谁付的"
        options={[
          { value: 'yes', label: '必须写明' },
          { value: 'no', label: '不用' },
        ]}
        value={value as 'yes' | 'no'}
        wrong={wrong}
        onChange={(next) => onChange(!must && value === next ? '' : next)}
      />
      {value === 'yes' ? <Hint>没写付款人的流水，要先到「收付款核销」补上付款人才对得了</Hint> : null}
      <Hint>{must ? '这种清关方式头一次核对税费付款，先定下来；定了不能改' : '看这种清关方式的海关认不认没写付款人的流水；可以先空着，核对第一笔付款时再定'}</Hint>
    </Slot>
  );
}

const waits = [
  { value: 'release', label: '等放行' },
  { value: 'open', label: '不用等' },
] as const;
/** 货走到哪几步要等海关放行。登过的那几步照写、不给改。 */
export function StepsField({ steps, direction, held, drafts, units, tried, onChange }: { steps: readonly GuardedStep[]; direction: Direction; held: readonly StepEntry[]; drafts: StepDrafts; units: readonly PickerOption[]; tried: boolean; onChange: (drafts: StepDrafts) => void }) {
  return (
    <ul className="space-y-2">
      {guardedSteps
        .filter((step) => steps.includes(step))
        .map((step) => {
          const own = held.find((entry) => entry.step === step);
          const label = stepLabel(step, direction);
          const draft = drafts[step];
          const patch = (change: Partial<StepDraft>) => onChange({ ...drafts, [step]: { ...draft, ...change } });
          const wrong = tried ? stepWrong(draft) : undefined;
          const settled = own?.state === 'open' || own?.state === 'release';
          const words = own && settled ? stepWords(own) : null;
          return (
            <li key={step} className="space-y-2.5 rounded-lg border type-body border-idpxyz-border px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <b className="w-16 shrink-0 font-semibold text-idpxyz-textBright">{label}</b>
                {words ? (
                  <span className="text-idpxyz-text">{[words.first, words.second].filter(Boolean).join('，')}</span>
                ) : own?.gate ? (
                  <span className="text-idpxyz-text">等放行</span>
                ) : (
                  <Choice label={`${label}等不等放行`} options={waits} value={draft.wait as 'release' | 'open'} onChange={(wait) => patch({ wait: draft.wait === wait ? '' : wait })} />
                )}
              </div>
              {!settled && draft.wait === 'release' ? (
                <div className="space-y-2 pl-1">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={draft.duty === 'paid'} disabled={!!own?.duty} onChange={(e) => patch({ duty: e.target.checked ? 'paid' : 'ignore' })} />
                    税费也要付清
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={draft.weight === 'limit'} disabled={!!own?.weight} onChange={(e) => patch({ weight: e.target.checked ? 'limit' : 'ignore' })} />
                      实测毛重和申报的也要对得上
                    </label>
                    {draft.weight === 'limit' ? (
                      <span className="flex items-center gap-1.5" data-wrong={wrong ? '' : undefined}>
                        最多差
                        <input inputMode="decimal" aria-label={`${label}最多差多少`} className={inputClass + ' !w-20'} disabled={!!own?.weight} value={draft.delta} onChange={(e) => patch({ delta: e.target.value })} />
                        <select aria-label={`${label}毛重单位`} className={inputClass + ' !w-24'} disabled={!!own?.weight} value={draft.unit} onChange={(e) => patch({ unit: e.target.value })}>
                          {units.map((unit) => (
                            <option key={unit.value} value={unit.value}>
                              {unit.label}
                            </option>
                          ))}
                        </select>
                      </span>
                    ) : null}
                  </div>
                  {wrong ? <span className="block text-idpxyz-danger">{wrong}</span> : null}
                </div>
              ) : null}
            </li>
          );
        })}
    </ul>
  );
}
