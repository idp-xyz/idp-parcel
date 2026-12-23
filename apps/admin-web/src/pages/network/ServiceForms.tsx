// 登服务区域、停运与恢复、几条线路里怎么选。
import { useState } from 'react';
import { CircleSlash, MapPinned, Play, Scale } from 'lucide-react';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { SearchableSelect, useLoaded } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { listCountryEnablements } from '../reference-data/api';
import { enableCountriesHint, enabledCodesFromAnswer, enabledCountryOptions, notEnabledNote } from '../reference-data/enabled-codes';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { countryLabel, currencyMinorScale } from '../refdata-names';
import { majorOfMinor, minorOfMajor } from '../settlement/money';
import { useRefdataNames } from '../use-refdata-names';
import type { AreaEntry, Halt, Held } from './network-book';
import { nodeName } from './network-book';
import { areaDraftOf, areaIssues, areaPlan, haltIssues, haltPlan, liftPlan, overlapping, prefixesOf, startNow, strategyDraftOf, strategyIssues, strategyPlan, type AreaDraft, type HaltDraft, type HaltTarget, type StrategyDraft } from './network-draft';
import { Choice, CodeField, codeMissing, FormFrame, ManyField, momentText, nodeOptions, readWall, ScopesField, startAt, StartField, useNetworkWrite, wrongMark, type Codes, type ServiceChoice } from './network-fields';
import { basedOn, startTrouble, type NetworkFormProps } from './PlaceForms';

export function AreaForm({
  area,
  add,
  onInstead,
  book,
  onDirty,
  onClose,
  onDone,
}: NetworkFormProps & {
  area?: AreaEntry;
  /** 为哪个网点来的：替人把它加进揽收或派送。 */
  add?: AreaAddition;
  /** 不另开一片，把这个网点加进已有的那一片。 */
  onInstead?: (area: AreaEntry) => void;
}) {
  const [base] = useState(area);
  // 替人加进去的那个网点不算人动过：没填别的就换一片、关掉，不必问。
  const [initial] = useState<AreaDraft>(() => {
    const own = areaDraftOf(base);
    return add && !own[add.role].includes(add.node) ? { ...own, [add.role]: [...own[add.role], add.node] } : own;
  });
  const [draft, setDraft] = useState(initial);
  const [typed, setTyped] = useState('');
  const names = useRefdataNames();
  const enabled = enabledCodesFromAnswer(useLoaded(listCountryEnablements, { fresh: true }));
  const write = useNetworkWrite({
    unsaved: JSON.stringify(draft) !== JSON.stringify(initial) || !!typed,
    onDirty,
    onDone: (codes) => onDone('area:' + (base?.code ?? codes.area), `${base ? '改好了' : '登好了'}${countryLabel(draft.country, names)}的服务区域`),
  });
  const patch = (change: Partial<AreaDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  const plan = (codes: Codes) => areaPlan(draft, base, base?.code ?? codes.area ?? '', startAt(draft.start));
  const issues = areaIssues(draft);
  const start = startTrouble(draft.start, plan(write.codes), book, write.landed);
  const shown = write.tried ? issues : {};
  const nodes = nodeOptions(book);
  const prefixes = prefixesOf(draft.prefixes);
  const rivals = draft.country ? overlapping(draft, book.areas.values()) : [];
  const nameOf = (code: string) => nodeName(book, code);
  // 本来就管揽收（或派送）的那几片排在前面。
  const others =
    !base && add && onInstead
      ? [...book.areas.values()].filter((a) => a.now || a.next).sort((a, b) => Number(!!b[add.role].length) - Number(!!a[add.role].length) || a.country.localeCompare(b.country) || a.code.localeCompare(b.code))
      : [];
  return (
    <FormFrame
      icon={MapPinned}
      title={base ? `改服务区域 ${base.code}` : '登服务区域'}
      intro={base ? basedOn(base.versions, book.at) || '改完接着登一版，旧的那一版留着' : '哪一片由哪个网点收、哪个网点派'}
      write={write}
      submit={base ? '登记改动' : '登记服务区域'}
      onClose={onClose}
      onSubmit={() =>
        void write.write({
          check: () => Object.keys(issues).length + Number(!!start) + Number(!base && codeMissing(write, 'SERVICE_AREA', typed)),
          needs: base ? [] : [{ slot: 'area', kind: 'SERVICE_AREA', typed }],
          plan,
          start: draft.start,
        })
      }
    >
      {others.length && add ? (
        <div className="rounded-lg border border-idpxyz-border px-3 py-2 type-body text-idpxyz-text">
          已经划过这一片的，直接把「{nameOf(add.node)}」加进去{add.role === 'origins' ? '揽收' : '派送'}：
          <span className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {others.map((a) => (
              <button key={a.code} type="button" className={linkClass} onClick={() => onInstead?.(a)}>
                {countryLabel(a.country, names)} {a.prefixes.length ? a.prefixes.join('、') : '全境'}
              </button>
            ))}
          </span>
        </div>
      ) : null}
      <Slot label="国家或地区" must as="div" issue={shown.country}>
        <span className="block" data-wrong={wrongMark(shown.country)}>
          <SearchableSelect ariaLabel="国家或地区" options={enabledCountryOptions(enabled ?? [...names.countries.keys()], names)} value={draft.country} unknownNote={notEnabledNote} onChange={(country) => patch({ country })} />
        </span>
        {enabled && !shown.country ? <Hint>只列已启用的；要用别的，{enableCountriesHint}</Hint> : null}
      </Slot>
      <Slot label="邮编以什么开头" issue={shown.prefixes}>
        <textarea rows={3} className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ') + ' font-mono'} placeholder="如 200、201、202，可以从表格里整列粘" value={draft.prefixes} data-wrong={wrongMark(shown.prefixes)} onChange={(e) => patch({ prefixes: e.target.value })} />
        {shown.prefixes ? null : <Hint>{prefixes.length ? `${prefixes.length} 段` : '不写就是整个国家或地区都算'}</Hint>}
      </Slot>
      {rivals.length ? (
        <p role="status" className="type-body text-[color:var(--ds-status-warning-fg)]">
          和 {rivals.map((r) => r.code).join('、')} 有重着的邮编：落在里面的地址两边的网点都能收、能派，由选线规则挑。
        </p>
      ) : null}
      <div className="space-y-5" data-wrong={wrongMark(shown.nodes)}>
        <Slot label="由哪些网点揽收" as="div">
          <ManyField label="加一个揽收网点" options={nodes} chosen={draft.origins} add="加一个网点" {...{ nameOf }} onChange={(origins) => patch({ origins })} />
        </Slot>
        <Slot label="由哪些网点派送" as="div" issue={shown.nodes}>
          <ManyField label="加一个派送网点" options={nodes} chosen={draft.destinations} add="加一个网点" {...{ nameOf }} onChange={(destinations) => patch({ destinations })} />
        </Slot>
      </div>
      <StartField value={draft.start} issue={write.tried ? start : ''} onChange={(value) => patch({ start: value })} />
      {base ? null : <CodeField kind="SERVICE_AREA" value={typed} write={write} onChange={setTyped} />}
    </FormFrame>
  );
}

export interface AreaAddition {
  role: 'origins' | 'destinations';
  node: string;
}
/** 停运的编号没有编码规则：按登的那天起一个，收在技术详情里。 */
const haltCode = () => `ADJ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

export function HaltForm({ target, what, back, onDirty, onClose, onDone }: NetworkFormProps & { target: HaltTarget; what: string; /** 办完左边落在哪一行。 */ back: string }) {
  const [initial] = useState<HaltDraft>(() => ({ target, kind: 'SUSPENSION', source: '', start: startNow, ends: false, until: '' }));
  const [draft, setDraft] = useState(initial);
  const [code] = useState(haltCode);
  /** 「马上」是哪一刻，头一次按登记时定：断了再试还是同一条。 */
  const [at, setAt] = useState('');
  const write = useNetworkWrite({ unsaved: JSON.stringify(draft) !== JSON.stringify(initial), onDirty, onDone: () => onDone(back, `${what}${draft.kind === 'CLOSURE' ? '关了' : '停运登好了'}，经过它的线路这段时间选不上`) });
  const patch = (change: Partial<HaltDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  const issues = haltIssues(draft, readWall, Date.now());
  const shown = write.tried ? issues : {};
  return (
    <FormFrame
      icon={CircleSlash}
      title={`${what}停运`}
      intro="停着的时候，经过它的线路都选不上；恢复了再登一次"
      write={write}
      submit={draft.kind === 'CLOSURE' ? '登记关闭' : '登记停运'}
      onClose={onClose}
      onSubmit={() => {
        const now = at || new Date().toISOString();
        setAt(now);
        void write.write({ check: () => Object.keys(issues).length, needs: [], plan: () => haltPlan(draft, what, code, readWall, now), start: startNow });
      }}
    >
      <Slot label="停多久" as="div">
        <Choice
          label="停多久"
          options={[
            { value: 'SUSPENSION', label: '临时停运' },
            { value: 'CLOSURE', label: '不再用了' },
          ]}
          value={draft.kind}
          onChange={(kind) => patch({ kind })}
        />
        <Hint>{draft.kind === 'CLOSURE' ? '记成关闭。以后要重新用，再登一次恢复' : '天气、罢工、检修这类，过了会恢复'}</Hint>
      </Slot>
      <Slot label="谁通知的" must issue={shown.source}>
        <input className={inputClass} placeholder="如 承运商公告编号、运营值班" value={draft.source} data-wrong={wrongMark(shown.source)} onChange={(e) => patch({ source: e.target.value })} />
      </Slot>
      <StartField label="从何时起停" words={['现在', '定个时间']} value={draft.start} issue={shown.start} onChange={(start) => patch({ start })} />
      {draft.kind === 'SUSPENSION' ? (
        <Slot label="何时恢复" as="div" issue={shown.until}>
          <span className="flex flex-wrap items-center gap-2" data-wrong={wrongMark(shown.until)}>
            <Choice
              label="何时恢复"
              options={[
                { value: 'open', label: '还说不准' },
                { value: 'set', label: '定了时间' },
              ]}
              value={draft.ends ? 'set' : 'open'}
              onChange={(value) => patch({ ends: value === 'set' })}
            />
            {draft.ends ? <input type="datetime-local" aria-label="何时恢复" className={inputClass + ' !w-auto font-mono'} value={draft.until} onChange={(e) => patch({ until: e.target.value })} /> : null}
          </span>
          {draft.ends || shown.until ? null : <Hint>恢复那天回来点一下「恢复」</Hint>}
        </Slot>
      ) : null}
    </FormFrame>
  );
}

export function LiftForm({ halt, what, back, onDirty, onClose, onDone }: NetworkFormProps & { halt: Halt; what: string; back: string }) {
  const [base] = useState(halt);
  const [start, setStart] = useState(startNow);
  const [at, setAt] = useState('');
  const { effectiveAt, liftedAt, source } = base.record;
  const waiting = base.state === 'coming';
  const write = useNetworkWrite({ unsaved: start.mode === 'at', onDirty, onDone: () => onDone(back, waiting ? `${what}不停了` : `${what}恢复登好了`) });
  const picked = start.mode === 'now' ? '' : readWall(start.at);
  const issue = start.mode === 'now' ? '' : !picked ? '填何时恢复' : Date.parse(picked) <= Date.parse(effectiveAt ?? '') ? `要晚于停下来的时间（${momentText(effectiveAt ?? '')}）` : '';
  return (
    <FormFrame
      icon={Play}
      title={`${what}${waiting ? '不停了' : '恢复'}`}
      intro={`${source ?? ''}：${momentText(effectiveAt ?? '')} 起停${liftedAt ? `，原定 ${momentText(liftedAt)} 恢复` : ''}`}
      write={write}
      submit={waiting && start.mode === 'now' ? '取消这次停运' : '登记恢复'}
      onClose={onClose}
      onSubmit={() => {
        const now = at || new Date().toISOString();
        setAt(now);
        void write.write({ check: () => Number(!!issue), needs: [], plan: () => liftPlan(base, what, picked || now), start: startNow });
      }}
    >
      <StartField label="从何时起恢复" words={[waiting ? '不停了' : '现在', '定个时间']} value={start} issue={write.tried ? issue : ''} hint={start.mode === 'now' ? '登记以后，经过它的线路马上又选得上' : undefined} onChange={(value) => (write.edited(), setAt(''), setStart(value))} />
    </FormFrame>
  );
}

export function StrategyForm({ rule, scope, products, scopeName, book, onDirty, onClose, onDone }: NetworkFormProps & { rule?: Held; scope: string; products: readonly ServiceChoice[]; scopeName: (scope: string) => string }) {
  useRefdataNames();
  const [base] = useState(rule);
  const [initial] = useState(() => strategyDraftOf(base, scope, (minor, currency) => majorOfMinor(BigInt(minor), currencyMinorScale(currency) ?? 2)));
  const [draft, setDraft] = useState(initial);
  const [typed, setTyped] = useState('');
  const minorOf = (text: string, currency: string) => {
    const scale = currencyMinorScale(currency);
    const minor = scale === undefined ? null : minorOfMajor(text, scale);
    return minor === null || minor <= 0n ? null : Number(minor);
  };
  const write = useNetworkWrite({
    unsaved: JSON.stringify(draft) !== JSON.stringify(initial) || !!typed,
    onDirty,
    onDone: () => onDone('service:' + draft.scopes[0], `${draft.scopes.map(scopeName).join('、')}：几条线路都走得通时，挑成本最低的`),
  });
  const patch = (change: Partial<StrategyDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...change }));
  };
  // 同一项服务同时有两份在用就选不出来：已经有别的一份管着的先指出来。
  const taken = draft.scopes.filter((s) => [...book.rules.values()].some((r) => r.code !== base?.code && (r.now ?? r.next)?.applicableScopes?.includes(s))).map(scopeName);
  const plan = (codes: Codes) => strategyPlan(draft, base, base?.code ?? codes.rule ?? '', minorOf, startAt(draft.start));
  const issues = strategyIssues(draft, taken, minorOf);
  const start = startTrouble(draft.start, plan(write.codes), book, write.landed);
  const shown = write.tried ? issues : taken.length ? { scopes: issues.scopes } : {};
  return (
    <FormFrame
      icon={Scale}
      title={base ? '改选线规则' : '定选线规则'}
      intro={base ? basedOn(base.versions, book.at) || '改完接着登一版，已经定好的路线不受影响' : '几条线路都走得通时，系统按它挑一条'}
      write={write}
      submit={base ? '登记改动' : '登记规则'}
      onClose={onClose}
      onSubmit={() =>
        void write.write({
          check: () => Object.keys(issues).length + Number(!!start) + Number(!base && codeMissing(write, 'ROUTE_STRATEGY', typed)),
          needs: base ? [] : [{ slot: 'rule', kind: 'ROUTE_STRATEGY', typed }],
          plan,
          start: draft.start,
        })
      }
    >
      <ScopesField label="管哪些服务" chosen={draft.scopes} issue={shown.scopes} {...{ products, scopeName }} onChange={(scopes) => patch({ scopes })} />
      <Slot label="怎么挑" as="div">
        <p className="type-value text-idpxyz-textBright">挑各段成本加起来最低的一条</p>
        <Hint>
          成本照线路每一段挂的价卡算；两条一样低时交给人选，在
          <a className={linkClass} href="#/route-plans">
            路线规划
          </a>
          里办
        </Hint>
      </Slot>
      <Slot label="换算成哪种货币来比" must as="div" issue={shown.currency}>
        <span className="block" data-wrong={wrongMark(shown.currency)}>
          <EnabledCurrencyPicker ariaLabel="换算成哪种货币来比" value={draft.currency} onChange={(currency) => patch({ currency })} />
        </span>
      </Slot>
      <Slot label="还剩几段路时不再改道" must issue={shown.freeze}>
        <input inputMode="numeric" className={inputClass + ' !w-24'} value={draft.freeze} data-wrong={wrongMark(shown.freeze)} onChange={(e) => patch({ freeze: e.target.value })} />
        {shown.freeze ? null : <Hint>货快到了再改划不来。写 1，就是最后一段不改</Hint>}
      </Slot>
      <Slot label="路上发现更便宜的线路" as="div">
        <Choice
          label="路上发现更便宜的线路"
          options={[
            { value: 'ask', label: '提醒人来定' },
            { value: 'auto', label: '省得多就自动改' },
          ]}
          value={draft.auto ? 'auto' : 'ask'}
          onChange={(value) => patch({ auto: value === 'auto' })}
        />
      </Slot>
      {draft.auto ? (
        <Slot label={`至少省多少才自动改${draft.currency ? `（${draft.currency}）` : ''}`} must issue={shown.threshold}>
          <input inputMode="decimal" className={inputClass + ' !w-32'} placeholder="如 50" value={draft.threshold} data-wrong={wrongMark(shown.threshold)} onChange={(e) => patch({ threshold: e.target.value })} />
        </Slot>
      ) : null}
      <StartField value={draft.start} issue={write.tried ? start : ''} onChange={(value) => patch({ start: value })} />
      {base ? null : <CodeField kind="ROUTE_STRATEGY" value={typed} write={write} onChange={setTyped} />}
    </FormFrame>
  );
}
