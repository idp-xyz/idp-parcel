// 「网络与网点」几张表单共用的格子，和「登上去」那一套：取号、一步一步登、登到一半接着登。
import { useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { invalidateAnswers } from '../../query/answers';
import { assignMasterCode, readMasterRules } from '../document-numbering/master-api';
import { masterIssue, type MasterKind } from '../document-numbering/master-codes';
import { useMasterRules } from '../document-numbering/use-master-rules';
import { supportedTimeZones, timeZoneOptionsOf } from '../document-numbering/rows';
import { currentDisplayTimeZone, formatInstant, wallTimeToRfc3339, zoneLabel, zoneOffsetMinutes } from '../moment';
import { localClock } from '../party/agreement-period';
import { dayText } from '../party/party-network';
import { inputClass, Sheet } from '../party/party-workspace-parts';
import { SearchableSelect, type PickerOption } from '../party/PublicationFormFields';
import { ruleIn, unanswered } from '../party/publication-run';
import { Hint, Slot } from '../party/PublicationRun';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { spanUnits, startNow, type Landed, type Plan, type Span, type Start } from './network-draft';
import { networkService, type NetworkBook } from './network-book';
import { runPlan } from './network-run';
import { networkAnswersDomain } from './use-network-book';

export const readWall = (wall: string) => (wall ? wallTimeToRfc3339(wall, currentDisplayTimeZone()) : null);
/** 起用的那一刻；「马上」就是此刻，没填好答不出来。 */
export const startAt = (start: Start) => (start.mode === 'now' ? Date.now() : Date.parse(readWall(start.at) ?? ''));
/** 定到那一刻起用；已经过了、没给的就是马上。起用时刻只能填到分，不满一分的往后进，免得比它早。 */
export const startOn = (at: string): Start => {
  const minute = Math.ceil(Date.parse(at) / 60000) * 60000;
  return minute > Date.now() ? { mode: 'at', at: localClock(new Date(minute).toISOString(), currentDisplayTimeZone()) } : startNow;
};
export const momentText = (at: string) => formatInstant(at, { timeZone: currentDisplayTimeZone(), precision: 'minute' });
export const rangeText = (from: string | undefined, to: string | undefined) => (from ? `${momentText(from)} 起${to ? `，到 ${momentText(to)}` : ''}` : '');
export const startText = (start: Start) => (start.mode === 'now' ? '现在起用' : `${momentText(readWall(start.at) ?? '')} 起用`);

/** 要取的一个编号：`slot` 认得出是给谁的，再按一次拿回同一个。 */
export interface CodeNeed {
  slot: string;
  kind: MasterKind;
  /** 人自己填的。 */
  typed?: string;
}
export type Codes = Readonly<Record<string, string>>;
export interface Writing {
  busy: boolean;
  alarm: string;
  /** 按过一次「登记」了，格子上开始点名。 */
  tried: boolean;
}

/** 一张表单从点「登记」到登完：没填对的点名，取号，几步连着登；断了停在原处，再按一次从没登的那一步接着。 */
export function useNetworkWrite({ unsaved, onDirty, onDone }: { unsaved: boolean; onDirty: (dirty: boolean, running: boolean) => void; onDone: (codes: Codes) => void }) {
  const [state, setState] = useState<Writing>({ busy: false, alarm: '', tried: false });
  const { form, live, point, finish } = useSheetForm(registrationGroup('network'), { unsaved, running: state.busy, onDirty });
  const rules = useMasterRules(true).answer;
  const keys = useRef(new Map<string, string>());
  const taken = useRef<Record<string, string>>({});
  const landed = useRef<Landed>(new Map());
  const take = async ({ slot, kind }: CodeNeed): Promise<string> => {
    if (taken.current[slot]) return '';
    let rule = rules && ruleIn(rules, kind);
    for (let turn = 0; turn < 2; turn += 1) {
      if (!rule) break;
      if (!keys.current.has(slot)) keys.current.set(slot, crypto.randomUUID());
      const answer = await assignMasterCode(rule, keys.current.get(slot)!);
      if (answer.kind !== 'outcome') return unanswered(answer, '取号');
      if (answer.body.outcome === 'ASSIGNED' && answer.body.code) {
        taken.current[slot] = answer.body.code;
        return '';
      }
      if (answer.body.outcome !== 'STALE_RULE') return masterIssue(answer.body) || '没取到编号，请再试一次';
      rule = ruleIn(await readMasterRules(), kind);
    }
    return '没取到编号，请再试一次；还不行就自己填一个';
  };
  const stop = (alarm: string) => setState({ busy: false, alarm, tried: true });
  /** `check` 答出还差几格；`needs`、`plan` 在格子都对了以后才问。 */
  const write = async ({ check, needs, plan, start }: { check: () => number | Promise<number>; needs: readonly CodeNeed[]; plan: (codes: Codes) => Plan; start: Start }) => {
    if (state.busy) return;
    setState({ busy: true, alarm: '', tried: true });
    const wrong = await check();
    if (!live.current) return;
    if (wrong) {
      stop('');
      return point();
    }
    const codes: Record<string, string> = {};
    for (const need of needs) {
      const issue = need.typed ? '' : await take(need);
      if (!live.current) return;
      if (issue) return stop(issue);
      codes[need.slot] = need.typed || taken.current[need.slot];
    }
    const steps = plan(codes);
    if (!steps.records.length && !steps.zones) return stop(start.mode === 'now' ? '没有改动，不用登记。' : '内容没变，只改时间不起作用：在用的这一版到那天以前照旧用着。要先停下来，用「停运」。');
    const at = start.mode === 'now' ? new Date().toISOString() : (readWall(start.at) ?? '');
    const issue = await runPlan(steps, at, landed.current, undefined, () => live.current);
    if (!live.current) return;
    if (issue) {
      // 没登成多半是册上变了：左边先重读，取消了再打开照的就是新的。这张表单照谁改的早已定下，不跟着变。
      invalidateAnswers([networkAnswersDomain]);
      // 自动取的编号被人占了：换一个键，下一次取到的才是新的。
      for (const need of needs) {
        if (need.typed || !issue.includes(`编码 ${codes[need.slot]} 已经有人用了`)) continue;
        keys.current.delete(need.slot);
        delete taken.current[need.slot];
      }
      return stop(issue);
    }
    finish();
    onDone(codes);
  };
  return { ...state, form, rules, landed: landed.current, codes: taken.current as Codes, write, edited: () => setState((now) => (now.alarm ? { ...now, alarm: '' } : now)) };
}
export type NetworkWrite = ReturnType<typeof useNetworkWrite>;

/** 右栏里的一张表单：上面填，底下「登记」。 */
export function FormFrame({ icon, title, intro, write, submit, onSubmit, onClose, children }: { icon: LucideIcon; title: string; intro: string; write: Pick<NetworkWrite, 'form' | 'busy' | 'alarm'> & { /** 办着时按钮上写什么；不给就写「正在登记…」。 */ doing?: string; /** 交之前还要等的：只停用这一颗键并写上它，格子照样能填。 */ waits?: string }; /** 现在办不了的给 null：只留关掉。 */ submit: string | null; onSubmit: () => void; onClose: () => void; children: ReactNode }) {
  // 切走的标签页还挂在页面里：编号写死的话，这一颗「登记」提交的会是另一个标签里开着的那张。
  const id = 'network-form' + useId();
  return (
    <>
      <Sheet icon={icon} title={title} intro={intro} onClose={onClose}>
        <form
          ref={write.form}
          id={id}
          noValidate
          className="pb-5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (submit !== null && !write.waits) onSubmit();
          }}
        >
          <fieldset disabled={write.busy} className="m-0 min-w-0 space-y-5 border-0 p-0">
            {children}
          </fieldset>
        </form>
      </Sheet>
      <div className="shrink-0 space-y-2 border-t border-idpxyz-border px-5 py-3">
        {write.alarm ? (
          <p role="alert" className="type-body text-idpxyz-danger">
            {write.alarm}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={write.busy} onClick={onClose}>
            {submit === null ? '关闭' : '取消'}
          </Button>
          {submit === null ? null : (
            <Button type="submit" form={id} variant="default" size="sm" className={primaryActionClass} disabled={write.busy || !!write.waits}>
              {write.busy ? write.doing || '正在登记…' : write.waits || submit}
            </Button>
          )}
        </div>
      </div>
    </>
  );
}

export const wrongMark = (issue?: string) => (issue ? '' : undefined);

export function SpanField({ label, must, value, issue, hint, onChange }: { label: string; must?: boolean; value: Span; issue?: string; hint?: string; onChange: (value: Span) => void }) {
  return (
    <Slot label={label} must={must} as="div" issue={issue}>
      <span className="grid max-w-[14rem] grid-cols-[minmax(0,1fr)_5.5rem] gap-2" data-wrong={wrongMark(issue)}>
        <input inputMode="decimal" aria-label={label} className={inputClass} value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })} />
        <select aria-label={`${label}的单位`} className={inputClass} value={value.unit} onChange={(e) => onChange({ ...value, unit: e.target.value as Span['unit'] })}>
          {spanUnits.map((u) => (
            <option key={u.value} value={u.value}>
              {u.label}
            </option>
          ))}
        </select>
      </span>
      {hint && !issue ? <Hint>{hint}</Hint> : null}
    </Slot>
  );
}

/** 两态切换。 */
export function Choice<Value extends string>({ label, options, value, wrong, onChange }: { label: string; options: readonly { value: Value; label: string }[]; /** 空着是一个都没选。 */ value: Value | ''; wrong?: boolean; onChange: (value: Value) => void }) {
  return (
    <span role="group" aria-label={label} className="bp-seg w-fit type-body" data-wrong={wrong ? '' : undefined}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </span>
  );
}

export function StartField({ label = '从何时起用', words = ['登记后马上', '定个时间'], value, issue, hint, onChange }: { label?: string; words?: readonly [string, string]; value: Start; issue?: string; hint?: ReactNode; onChange: (value: Start) => void }) {
  return (
    <Slot label={label} as="div" issue={issue}>
      <span className="flex flex-wrap items-center gap-2" data-wrong={wrongMark(issue)}>
        <Choice
          label={label}
          options={[
            { value: 'now', label: words[0] },
            { value: 'at', label: words[1] },
          ]}
          value={value.mode}
          onChange={(mode) => onChange(mode === 'now' ? startNow : { ...value, mode })}
        />
        {value.mode === 'at' ? <input type="datetime-local" aria-label={label} className={inputClass + ' !w-auto font-mono'} value={value.at} onChange={(e) => onChange({ mode: 'at', at: e.target.value })} /> : null}
      </span>
      {hint && !issue ? <Hint>{hint}</Hint> : null}
    </Slot>
  );
}

/** 编码平时由系统接着排；规则许可、或规则没读到时才给人填。 */
export function CodeField({ kind, value, write, onChange }: { kind: MasterKind; value: string; write: NetworkWrite; onChange: (value: string) => void }) {
  const rule = write.rules && ruleIn(write.rules, kind);
  if (!write.rules || (rule && !rule.allowManual)) return null;
  return (
    <Slot label="编码" must={!rule} issue={!rule && write.tried && !value.trim() ? '没读到编码规则，先自己填一个' : undefined}>
      <input className={inputClass + ' font-mono'} placeholder={rule ? `可空，自动编为 ${rule.next}` : '如 HUB-SHA'} value={value} data-wrong={!rule && write.tried && !value.trim() ? '' : undefined} onChange={(e) => onChange(e.target.value.replace(/\s/g, ''))} />
      <Hint>登记以后不能改</Hint>
    </Slot>
  );
}
/** 编码这一格还差不差。 */
export const codeMissing = (write: NetworkWrite, kind: MasterKind, value: string) => !!write.rules && !ruleIn(write.rules, kind) && !value.trim();

export const nodeOptions = (book: NetworkBook): PickerOption[] =>
  [...book.nodes.values()]
    .filter((n) => n.now || n.next)
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
    .map((n) => ({ value: n.code, label: [n.name === n.code ? n.code : `${n.name}（${n.code}）`, n.now ? '' : `${dayText(n.next?.effectiveFrom ?? '')} 起用`].filter(Boolean).join('，') }));

/** 选好的一排，能一个个去掉，也能接着加。 */
export function ManyField({ label, options, chosen, nameOf, add, onChange }: { label: string; options: readonly PickerOption[]; chosen: readonly string[]; nameOf: (value: string) => string; add: string; onChange: (chosen: string[]) => void }) {
  const left = options.filter((o) => !chosen.includes(o.value));
  return (
    <span className="block space-y-2">
      {chosen.length ? (
        <span className="flex flex-wrap gap-1.5">
          {chosen.map((value) => (
            <span key={value} className="inline-flex items-center gap-1 rounded-md border border-idpxyz-border py-0.5 pl-2 pr-1 type-body leading-5 text-idpxyz-text">
              {nameOf(value)}
              <button type="button" className="rounded p-0.5 text-idpxyz-breadcrumb hover:text-idpxyz-textBright" aria-label={`去掉${nameOf(value)}`} title="去掉" onClick={() => onChange(chosen.filter((v) => v !== value))}>
                <X aria-hidden className="h-3 w-3" />
              </button>
            </span>
          ))}
        </span>
      ) : null}
      {left.length ? <SearchableSelect key={chosen.length} ariaLabel={label} options={left} value="" emptyLabel={add} onChange={(value) => value && onChange([...chosen, value])} /> : null}
    </span>
  );
}

export interface ServiceChoice extends PickerOption {}
/** 管哪些服务：整个网络产品，或者点名几个产品。 */
export function ScopesField({ label, chosen, products, issue, scopeName, onChange }: { label: string; chosen: readonly string[]; products: readonly ServiceChoice[]; issue?: string; scopeName: (scope: string) => string; onChange: (chosen: string[]) => void }) {
  const whole = chosen.includes(networkService);
  const [named, setNamed] = useState<string[]>(() => chosen.filter((s) => s !== networkService));
  return (
    <Slot label={label} must as="div" issue={issue}>
      <span className="block space-y-2" data-wrong={wrongMark(issue)}>
        <Choice
          label={label}
          options={[
            { value: 'all', label: scopeName(networkService) },
            { value: 'named', label: '指定产品' },
          ]}
          value={whole ? 'all' : 'named'}
          onChange={(value) => onChange(value === 'all' ? [networkService] : named)}
        />
        {whole ? null : products.length || chosen.length ? (
          <ManyField
            label="加一个产品"
            options={products}
            nameOf={scopeName}
            add="加一个产品"
            {...{ chosen }}
            onChange={(next) => {
              setNamed(next);
              onChange(next);
            }}
          />
        ) : (
          <Hint>还没有网络运输的服务产品，先到「产品与渠道」建一个</Hint>
        )}
      </span>
    </Slot>
  );
}

/** 时区候选有几百项，按当前时区算一次留着。 */
export function useZoneOptions(): PickerOption[] {
  return useMemo(() => {
    const present = currentDisplayTimeZone();
    const now = new Date();
    const zones = timeZoneOptionsOf(
      supportedTimeZones(present),
      (zone) => zoneLabel(zone, now),
      (zone) => zoneOffsetMinutes(now, zone),
    );
    return [...zones.filter((z) => z.zone === present), ...zones.filter((z) => z.zone !== present)].map(({ zone, label }) => ({ value: zone, label }));
  }, []);
}
