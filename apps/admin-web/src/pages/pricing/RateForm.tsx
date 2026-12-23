import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';
import { ChevronRight, Plus, TrendingUp, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { useToast } from '@idpxyz/ui-theme-runtime';
import { primaryActionClass } from '../../components/primary-action';
import { useAnswer } from '../../query/answers';
import { accessRefusalHeadline } from '../../auth/access-refusal';
import type { ApiResult } from '../catalogue-api';
import { inputClass, linkClass, Sheet } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { registrationGroup } from '../party/unsaved-guard';
import { useSheetForm } from '../party/WorkspaceFrame';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { listQuoteBasisCandidates, registerReferenceSeriesPayload, registerSeriesPublicationSchedule, registrationOutcomeLabels } from './api';
import { directionLabels, labelOf, problemNote } from './presentation';
import { pricingAnswersDomain } from './pricing-writes';
import { rateDraftIssues, ratePayload, settled, valueBefore, type RateDraft, type RateKind, type RateTurn } from './rate-draft';
import { blankLine, evened, filledLines, gapsIn, parseRateTable, periodsOf, retime, timedLines, todayIn, withoutLine, type RateIssues, type RateLine } from './rate-lines';
import { periodMomentText, publicationCadenceLabels, publicationCadences, seriesValueText, valueCaution, valueChangeText } from './series-values';
import { currentDisplayTimeZone } from '../moment';

export const rateKindWords: Record<Exclude<RateKind, ''>, string> = { EXCHANGE_RATE: '汇率', FUEL_RATE: '燃油费率', PUBLISHED_AMOUNT: '按期公布的金额' };
const valueHint: Record<RateKind, string> = { '': '', EXCHANGE_RATE: '7.12', FUEL_RATE: '20.25', PUBLISHED_AMOUNT: '1.50' };
const idHint: Record<RateKind, string> = { '': '如 UPS-US-FUEL', EXCHANGE_RATE: '如 FX-USD-CNY', FUEL_RATE: '如 UPS-US-FUEL', PUBLISHED_AMOUNT: '如 UPS-PEAK-HANDLING' };

/** 写口没办成时说给人听的一句；办成了是空串。 */
export function writeIssue(answer: ApiResult<{ outcome: string }>, done: readonly string[], labels: Readonly<Record<string, string>>, what: string): string {
  switch (answer.kind) {
    case 'outcome':
      return done.includes(answer.body.outcome) ? '' : (labels[answer.body.outcome] ?? `没有${what}：${answer.body.outcome}`);
    case 'loginRequired':
    case 'notGranted':
    case 'unconfigured':
      return `没有${what}：${accessRefusalHeadline(answer.kind)}`;
    case 'callerProblem':
      return `没有${what}：${problemNote(answer.code)}`;
    case 'noAnswer':
      return `这次没处理完，${what}了没有还不确定；刷新看一眼再决定要不要重来。`;
    default:
      return `没有${what}：没有连上服务，检查网络后再试一次。`;
  }
}

/** 登一项新的、接着登下一期、更正一版。三样都登成一版新的，换人复核通过才参与计价。 */
export function RateForm({
  turn,
  initial,
  given = false,
  taken,
  versions,
  onDirty,
  onClose,
  onDone,
}: {
  turn: RateTurn;
  initial: RateDraft;
  /** 几行是拖文件带进来的：一格没动也算没交的。 */
  given?: boolean;
  taken: ReadonlySet<string>;
  /** 这一项用过的版本号。 */
  versions: readonly string[];
  onDirty: (dirty: boolean, running: boolean) => void;
  onClose: () => void;
  onDone: (row: { seriesId: string; kind: string }) => void;
}) {
  const { addToast } = useToast();
  const [draft, setDraft] = useState(initial);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alarm, setAlarm] = useState('');
  const [named, setNamed] = useState(false);
  const [askVersion] = useState(!initial.version);
  const fresh = turn.kind === 'new';
  const { form, live, point, finish } = useSheetForm(registrationGroup('reference-series'), { unsaved: given || JSON.stringify(draft) !== JSON.stringify(initial), running: busy, onDirty });
  const patch = (change: Partial<RateDraft>) => {
    setAlarm('');
    setDraft((now) => ({ ...now, ...change }));
  };
  const issues = rateDraftIssues(draft, turn, taken, versions);
  const shown = tried ? issues : { lines: {} as RateIssues };
  const kept = turn.kind === 'next' ? turn.base.periods : [];
  const gaps = draft.kind && draft.kind !== 'PUBLISHED_AMOUNT' && !Object.keys(issues.lines).length ? gapsIn(periodsOf(draft.lines, kept).slice(Math.max(0, kept.length - 1))) : [];
  const pickPair = (at: 0 | 1, code: string) => {
    const pair: [string, string] = [draft.pair[0], draft.pair[1]];
    pair[at] = code;
    patch({ pair, ...(named ? {} : { id: pair[0] && pair[1] ? `FX-${pair[0]}-${pair[1]}` : '' }) });
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setTried(true);
    if (!settled(issues)) return point();
    setBusy(true);
    const answer = await registerReferenceSeriesPayload(ratePayload(draft, turn));
    if (!live.current) return;
    const issue = writeIssue(answer, ['RECORDED', 'ALREADY_REGISTERED'], { ...registrationOutcomeLabels, CONTENT_CONFLICT: `${draft.version.trim()} 刚被登过别的内容，刷新看看同事登了什么` }, '登记');
    if (issue) {
      setBusy(false);
      return setAlarm(issue);
    }
    const row = { seriesId: draft.id.trim(), kind: draft.kind };
    let late = '';
    if (draft.cadence) late = writeIssue(await registerSeriesPublicationSchedule({ ...row, cadence: draft.cadence, graceDays: 0, timeZone: currentDisplayTimeZone() }), ['RECORDED', 'ALREADY_REGISTERED', 'REGISTERED'], {}, '记下');
    if (!live.current) return;
    setBusy(false);
    addToast({ type: late ? 'warning' : 'success', title: `${row.seriesId} ${draft.version.trim()} 登好了`, message: late ? '多久公布一次没有记上，点开它再定一次' : '换一位同事对着来源复核，通过了才参与计价' });
    finish();
    onDone(row);
  };
  const line = (field: 'id' | 'source' | 'version', placeholder = '') => (
    <input className={inputClass} value={draft[field]} placeholder={placeholder} data-wrong={shown[field] ? '' : undefined} onChange={(e) => (field === 'id' && setNamed(true), patch({ [field]: e.target.value }))} />
  );
  return (
    <>
      <Sheet
        icon={TrendingUp}
        title={fresh ? '登一项新的' : turn.kind === 'next' ? `${draft.id} 登下一期` : `更正 ${draft.id}`}
        intro={fresh ? '来源每公布一期新的，就接着它登下一期' : turn.kind === 'next' ? `前面 ${kept.length} 期照旧，只填新的` : `照 ${turn.base.seriesVersion} 带出来改，登成新的一版，原来那版留着`}
        onClose={onClose}
      >
        <form ref={form} id="rate-form" className="space-y-5 pb-5" noValidate onSubmit={(e) => void submit(e)}>
          <fieldset disabled={busy} className="m-0 min-w-0 space-y-5 border-0 p-0">
            {turn.kind === 'correct' && turn.base.lastReviewDecision === 'RETURNED' && turn.base.lastReviewBasis ? (
              <p className="rounded-lg border border-[color:var(--ds-status-warning-border)] px-3 py-2 type-body text-idpxyz-text">退回的原因：{turn.base.lastReviewBasis}</p>
            ) : null}
            {fresh ? (
              <Slot label="登哪一种" must as="div" issue={shown.kind}>
                <span role="group" aria-label="登哪一种" className="bp-seg w-fit type-body" data-wrong={shown.kind ? '' : undefined}>
                  {(Object.keys(rateKindWords) as Exclude<RateKind, ''>[]).map((kind) => (
                    <button key={kind} type="button" aria-pressed={draft.kind === kind} onClick={() => patch({ kind, ...(named || !draft.id.startsWith('FX-') || kind === 'EXCHANGE_RATE' ? {} : { id: '' }) })}>
                      {rateKindWords[kind]}
                    </button>
                  ))}
                </span>
              </Slot>
            ) : null}
            {fresh && draft.kind === 'EXCHANGE_RATE' ? (
              <div>
                <div className="grid grid-cols-2 gap-3">
                  <Slot label="从哪种货币">
                    <EnabledCurrencyPicker bare value={draft.pair[0]} ariaLabel="从哪种货币" onChange={(code) => pickPair(0, code)} />
                  </Slot>
                  <Slot label="换成哪种货币">
                    <EnabledCurrencyPicker bare value={draft.pair[1]} ariaLabel="换成哪种货币" onChange={(code) => pickPair(1, code)} />
                  </Slot>
                </div>
                <Hint>只列已启用的；要用别的，先到「基础数据 › 币种」启用</Hint>
              </div>
            ) : null}
            {fresh ? (
              <Slot label="编号" must issue={shown.id}>
                {line('id', idHint[draft.kind])}
                <Hint>价卡上引用的就是它，登了以后不能改</Hint>
              </Slot>
            ) : null}
            <div className={draft.kind === 'PUBLISHED_AMOUNT' || askVersion ? 'grid grid-cols-2 gap-3' : ''}>
              <Slot label="谁公布的" must issue={shown.source}>
                {line('source', draft.kind === 'EXCHANGE_RATE' ? '如 中国银行外汇牌价' : '如 承运商官网燃油表')}
              </Slot>
              {draft.kind === 'PUBLISHED_AMOUNT' ? (
                <Slot label="币种" must issue={shown.currency}>
                  <EnabledCurrencyPicker value={draft.currency} ariaLabel="币种" onChange={(currency) => patch({ currency })} />
                </Slot>
              ) : null}
              {askVersion ? (
                <Slot label="版本号" must issue={shown.version}>
                  {line('version', '接着以前的写法往下起')}
                </Slot>
              ) : shown.version ? (
                <Slot label="版本号" must issue={shown.version}>
                  {line('version')}
                </Slot>
              ) : null}
            </div>
            {draft.kind === 'EXCHANGE_RATE' ? <Basis value={draft.basis} issue={shown.basis} onChange={(basis) => patch({ basis })} /> : null}
            {kept.length ? <Kept periods={kept} kind={draft.kind} currency={draft.currency} /> : null}
            <Lines lines={draft.lines} kind={draft.kind} currency={draft.currency} pair={draft.pair} before={valueBefore(turn)} issues={shown.lines} onChange={(lines) => patch({ lines })} />
            {gaps.map((gap) => (
              <p key={gap.from} role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
                {gap.from} 到 {gap.until} 之间没有数，那几天的单算不出这一项。
              </p>
            ))}
            {turn.kind === 'correct' ? (
              <Slot label="为什么更正" must issue={shown.reason}>
                <textarea rows={2} className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ')} value={draft.reason} placeholder="如 11 月那一期录错了，按来源公布的改" data-wrong={shown.reason ? '' : undefined} onChange={(e) => patch({ reason: e.target.value })} />
              </Slot>
            ) : null}
            {fresh ? (
              <Slot label="多久公布一次">
                <select className={inputClass} value={draft.cadence} onChange={(e) => patch({ cadence: e.target.value })}>
                  <option value="">先不定</option>
                  {publicationCadences.map((code) => (
                    <option key={code} value={code}>
                      {publicationCadenceLabels[code]}
                    </option>
                  ))}
                </select>
                <Hint>到了该有新一期的那天还没登，这里和工作台都会提醒；不影响计价</Hint>
              </Slot>
            ) : null}
          </fieldset>
        </form>
      </Sheet>
      <div className="shrink-0 space-y-2 border-t border-idpxyz-border px-5 py-3">
        {alarm ? (
          <p role="alert" className="type-body text-idpxyz-danger">
            {alarm}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button type="submit" form="rate-form" variant="default" size="sm" className={primaryActionClass} disabled={busy}>
            {busy ? '登记中…' : '登好，等复核'}
          </Button>
        </div>
      </div>
    </>
  );
}

/** 汇率按哪条价格政策的口径取：只有定了汇率口径的能选，只有一条就直接用它。 */
function Basis({ value, issue, onChange }: { value: RateDraft['basis']; issue?: string; onChange: (basis: RateDraft['basis']) => void }) {
  const { answer } = useAnswer([pricingAnswersDomain, 'quote-basis-candidates'], listQuoteBasisCandidates, { fresh: true });
  const policies = answer?.kind === 'outcome' ? answer.body.policies.filter((p) => p.caliberDeclared && p.caliber?.fx) : null;
  const only = policies?.length === 1 ? policies[0] : null;
  const settle = useRef(onChange);
  settle.current = onChange;
  useEffect(() => {
    if (only && !value) settle.current({ policyId: only.objectId, policyVersion: only.version });
  }, [only, value]);
  const key = value ? `${value.policyId}@${value.policyVersion}` : '';
  if (answer && !policies)
    return (
      <Slot label="按哪条价格政策的汇率口径" must as="div" issue={issue}>
        <span className="grid grid-cols-2 gap-3">
          <input className={inputClass} aria-label="价格政策编号" placeholder="价格政策编号" value={value?.policyId ?? ''} data-wrong={issue ? '' : undefined} onChange={(e) => onChange({ policyId: e.target.value, policyVersion: value?.policyVersion ?? '' })} />
          <input className={inputClass} aria-label="价格政策版本" placeholder="版本，如 v1" value={value?.policyVersion ?? ''} onChange={(e) => onChange({ policyId: value?.policyId ?? '', policyVersion: e.target.value })} />
        </span>
        <Hint>价格政策这会儿没有读到，先照编号填</Hint>
      </Slot>
    );
  return (
    <Slot label="按哪条价格政策的汇率口径" must issue={issue}>
      <select className={inputClass} value={key} disabled={!policies} data-wrong={issue ? '' : undefined} onChange={(e) => onChange(e.target.value ? { policyId: e.target.value.split('@')[0], policyVersion: e.target.value.split('@')[1] } : null)}>
        <option value="">{policies ? '未选' : '正在读…'}</option>
        {value && policies && !policies.some((p) => `${p.objectId}@${p.version}` === key) ? <option value={key}>{key.replace('@', ' ')}（现在选不到了）</option> : null}
        {policies?.map((p) => (
          <option key={`${p.objectId}@${p.version}`} value={`${p.objectId}@${p.version}`}>
            {p.objectId} {p.version} · {labelOf(directionLabels, p.direction)}
          </option>
        ))}
      </select>
      {policies && !policies.length ? (
        <Hint>
          还没有定了汇率口径的价格政策。
          <a className={linkClass} href="#/commercial-policies?register=PRICE_RULE">
            去商业规则定一条
          </a>
        </Hint>
      ) : null}
    </Slot>
  );
}

function Kept({ periods, kind, currency }: { periods: readonly { startsAt: string; endsAt?: string; value: string }[]; kind: RateKind; currency: string }) {
  const last = periods[periods.length - 1];
  return (
    <details className="group rounded-lg border border-idpxyz-border px-3 py-2 type-body text-idpxyz-text">
      <summary className="flex cursor-pointer list-none items-center gap-1.5">
        <ChevronRight aria-hidden className="h-3.5 w-3.5 text-idpxyz-breadcrumb transition-transform group-open:rotate-90" />
        现在最后一期 <b className="font-semibold tabular-nums text-idpxyz-textBright">{seriesValueText(kind, last.value, currency)}</b>
        <span className="text-idpxyz-breadcrumb">{periodMomentText(last.startsAt)} 起</span>
      </summary>
      <ul className="mt-2 max-h-48 overflow-auto">
        {[...periods].reverse().map((p) => (
          <li key={p.startsAt} className="flex justify-between py-0.5 tabular-nums">
            <span className="text-idpxyz-breadcrumb">{periodMomentText(p.startsAt)} 起</span>
            {seriesValueText(kind, p.value, currency)}
          </li>
        ))}
      </ul>
    </details>
  );
}

/** 一期一行。从 Excel 里复制两列粘进哪一格，就从那一行起铺开。 */
function Lines({ lines, kind, currency, pair, before, issues, onChange }: { lines: RateLine[]; kind: RateKind; currency: string; pair: RateDraft['pair']; before?: string; issues: RateIssues; onChange: (lines: RateLine[]) => void }) {
  const { addToast } = useToast();
  const timed = timedLines(lines);
  const [bounded, setBounded] = useState(() => lines.some((l) => l.until));
  /** 截止日和钟点少有人填，用得到的才露出来。 */
  const [finer, setFiner] = useState(bounded || timed);
  const until = kind === 'PUBLISHED_AMOUNT' || bounded || lines.some((l) => l.until);
  const unit = kind === 'FUEL_RATE' ? '%' : kind === 'PUBLISHED_AMOUNT' ? currency : '';
  const order = useMemo(() => filledLines(lines), [lines]);
  const paste = (at: number) => (e: ClipboardEvent) => {
    const text = e.clipboardData.getData('text');
    if (!/[\t\n]/.test(text.trim())) return;
    e.preventDefault();
    const { lines: read, skipped } = parseRateTable(text);
    if (!read.length) return addToast({ type: 'info', title: '没认出日期和数值', message: '在 Excel 里选中日期、数值两列再复制' });
    // 替人排好、还没填数的几行让给粘进来的。
    const typed = (l: RateLine) => l.value.trim() !== '' || l.evidence.trim() !== '' || l.until !== '';
    onChange(evened([...lines.slice(0, at).filter(typed), ...read, ...lines.slice(at + 1).filter(typed)]));
    if (skipped.length) addToast({ type: 'warning', title: `有 ${skipped.length} 行没认出来`, message: skipped.slice(0, 3).join('；') });
  };
  const table = useRef<HTMLElement>(null);
  const land = (at: number, column: string) => table.current?.querySelector<HTMLElement>(`[data-line="${at}"] [data-column="${column}"]`)?.focus();
  /** 回车新加的那一行，画出来以后才落得过去。 */
  const added = useRef('');
  useEffect(() => {
    if (added.current) land(lines.length - 1, added.current);
    added.current = '';
  }, [lines.length]);
  /** 回车往下走一行，照 Excel 的习惯；不拦下来会把填了一半的表直接交上去。 */
  const down = (at: number) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const column = e.currentTarget.dataset.column ?? '';
    if (at + 1 < lines.length) return land(at + 1, column);
    added.current = 'from';
    onChange([...lines, blankLine()]);
  };
  const set = (at: number, change: Partial<RateLine>) => onChange(lines.map((l, i) => (i === at ? { ...l, ...change } : l)));
  const grid = `grid gap-2 ${until ? 'grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.9fr)_1.5rem]' : 'grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1fr)_1.5rem]'}`;
  const day = (at: number, field: 'from' | 'until', label: string) => (
    <input
      type={timed ? 'datetime-local' : 'date'}
      step={timed && lines[at][field].length > 16 ? 'any' : undefined}
      data-column={field}
      onKeyDown={down(at)}
      className={inputClass}
      aria-label={`第 ${at + 1} 行${label}`}
      value={lines[at][field]}
      data-wrong={issues[at]?.[field] ? '' : undefined}
      onPaste={paste(at)}
      onChange={(e) => set(at, { [field]: e.target.value })}
    />
  );
  return (
    <section ref={table} aria-label="每期多少" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h3 className="mr-auto type-section font-semibold text-idpxyz-textBright">每期多少</h3>
        {finer ? null : (
          <button type="button" className={linkClass} onClick={() => setFiner(true)}>
            要填截止日或钟点
          </button>
        )}
        {!finer || kind === 'PUBLISHED_AMOUNT' ? null : (
          <label className="flex items-center gap-1.5 type-body text-idpxyz-text">
            <input type="checkbox" checked={until} disabled={lines.some((l) => l.until)} onChange={(e) => setBounded(e.target.checked)} />
            有截止日
          </label>
        )}
        {finer ? (
          <label className="flex items-center gap-1.5 type-body text-idpxyz-text">
            <input type="checkbox" checked={timed} onChange={(e) => onChange(retime(lines.map((l) => (e.target.checked && !l.from ? { ...l, from: todayIn() } : l)), e.target.checked))} />
            精确到几点
          </label>
        ) : null}
      </div>
      <div className={grid + ' type-body text-idpxyz-breadcrumb'}>
        <span>从哪天起</span>
        {until ? <span>{timed ? '到' : '最后一天'}</span> : null}
        <span>{kind === 'EXCHANGE_RATE' && pair[0] && pair[1] ? `1 ${pair[0]} 合多少 ${pair[1]}` : `数值${unit ? `（${unit}）` : ''}`}</span>
        <span>公告编号</span>
        <span />
      </div>
      {lines.map((l, at) => {
        const prior = order[order.indexOf(l) - 1]?.value.trim() ?? before;
        const value = l.value.trim();
        const number = value !== '' && Number.isFinite(Number(value));
        const caution = number && kind ? valueCaution(kind, value, prior) : null;
        const change = number && prior && kind && !caution ? valueChangeText(kind, value, prior, currency) : '';
        const said = Object.values(issues[at] ?? {});
        return (
          <div key={at} data-line={at} className="space-y-1">
            <div className={grid}>
              {day(at, 'from', '从哪天起')}
              {until ? day(at, 'until', timed ? '到' : '最后一天') : null}
              <input className={inputClass + ' tabular-nums'} data-column="value" onKeyDown={down(at)} inputMode="decimal" aria-label={`第 ${at + 1} 行数值`} placeholder={valueHint[kind]} value={l.value} data-wrong={issues[at]?.value ? '' : undefined} onPaste={paste(at)} onChange={(e) => set(at, { value: e.target.value })} />
              <input className={inputClass} data-column="evidence" onKeyDown={down(at)} aria-label={`第 ${at + 1} 行公告编号`} placeholder="可空" value={l.evidence} onChange={(e) => set(at, { evidence: e.target.value })} />
              <button type="button" className="grid place-items-center rounded text-idpxyz-breadcrumb hover:text-idpxyz-text disabled:opacity-30" aria-label={`去掉第 ${at + 1} 行`} title="去掉这一行" disabled={lines.length < 2} onClick={() => onChange(withoutLine(lines, at))}>
                <X aria-hidden className="h-3.5 w-3.5" />
              </button>
            </div>
            {said.length ? <p className="type-body text-idpxyz-danger">{said.join('；')}</p> : null}
            {caution ? (
              <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
                {caution}
              </p>
            ) : change ? (
              <p className="type-body text-idpxyz-breadcrumb">比上一期 {change}</p>
            ) : null}
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...lines, blankLine()])}>
          <Plus aria-hidden className="mr-1 h-3.5 w-3.5" />
          加一期
        </Button>
        <span className="type-body text-idpxyz-breadcrumb">也可以在 Excel 里复制日期、数值两列，粘到这里</span>
      </div>
    </section>
  );
}
