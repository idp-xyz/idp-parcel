// 登线路：按先后排好经过的网点，两站之间照现成的运输走，没有的连同要多久一起登；每一段照哪张价算成本也在这里选。
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Waypoints, X } from 'lucide-react';
import { useAnswer } from '../../query/answers';
import { DragCard, inputClass, linkClass } from '../party/party-workspace-parts';
import { SearchableSelect, type PickerOption } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { useDropDrag } from '../party/use-drop-drag';
import { pricingAnswersDomain } from '../pricing/pricing-writes';
import { between, lateParts, lineDraftOf, lineIssues, linePlan, newLegs, pairsOf, withLegs, type LegDraft, type LineDraft } from './network-draft';
import { lineTitle, nodeName, shownOf, spanText, type ConnectionEntry, type LineEntry } from './network-book';
import { CodeField, codeMissing, FormFrame, momentText, nodeOptions, ScopesField, SpanField, startAt, StartField, startOn, useNetworkWrite, wrongMark, type Codes, type ServiceChoice } from './network-fields';
import { basedOn, startTrouble, type NetworkFormProps } from './PlaceForms';
import { zonedCards } from './use-network-book';

/** 一段能挂的成本价：值是「种类|引用」。`from` 是它从何时起用。 */
export interface CostChoice extends PickerOption {
  from: string;
}
/** 换成让位给的新一版：旧的换成哪个新的，新的最晚从何时起用。 */
export interface Renewal {
  costs: ReadonlyMap<string, string>;
  from: string;
}
const roadTime = (road: ConnectionEntry) => {
  const minutes = road.calendar && shownOf(road.calendar).bufferMinutes;
  return minutes === undefined ? '没写多久' : spanText(minutes);
};
const splitCost = (cost: string) => cost.slice(cost.indexOf('|') + 1);

export function LineForm({
  line,
  copy,
  scope,
  renewed,
  at,
  costs,
  cardOf,
  products,
  scopeName,
  book,
  onDirty,
  onClose,
  onDone,
}: NetworkFormProps & {
  line?: LineEntry;
  /** 照这一条另登一条。 */
  copy?: LineEntry;
  scope?: string;
  /** 旧价卡让位给新版的那几段，换好再打开；新价还没到日子的，起用时间一起定到那天。 */
  renewed?: Renewal;
  /** 为哪一段来的（见 partPlace）：打开就落在那一段上。 */
  at?: string;
  costs: readonly CostChoice[];
  /** 这一段成本背后是哪张价卡：让位了的不在候选里，也要认得出它绑没绑分区表。 */
  cardOf: (cost: string) => string | undefined;
  products: readonly ServiceChoice[];
  scopeName: (scope: string) => string;
}) {
  const [base] = useState(line);
  const [initial] = useState<LineDraft>(() => {
    const own = withLegs({ ...lineDraftOf(book, base ?? copy, scope), ...(base ? {} : { code: '' }) }, book);
    if (!renewed?.costs.size) return own;
    const swap = <Part extends { cost: string; zone: string }>(part: Part): Part => (renewed.costs.has(part.cost) ? { ...part, cost: renewed.costs.get(part.cost)! } : part);
    return { ...own, start: startOn(renewed.from), legs: Object.fromEntries(Object.entries(own.legs).map(([key, leg]) => [key, swap(leg)])), last: swap(own.last) };
  });
  const [draft, setDraft] = useState(initial);
  const [typed, setTyped] = useState('');
  const patch = (change: Partial<LineDraft>) => {
    write.edited();
    setDraft((now) => withLegs({ ...now, ...change }, book));
  };
  const patchLeg = (key: string, change: Partial<LegDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, legs: { ...now.legs, [key]: { ...now.legs[key], ...change } } }));
  };
  const priceFrom = useMemo(() => new Map(costs.map((c) => [c.value, { name: `成本价 ${splitCost(c.value).replace('/', ' ')}`, from: c.from }])), [costs]);
  const pairs = pairsOf(draft.stops);
  const lastNode = book.nodes.get(draft.stops[draft.stops.length - 1] ?? '');
  const sole = draft.stops.length === 1;
  const finalLeg = sole || !!draft.last.cost || lastNode?.calendar?.versions[0]?.deliveryMinutes !== undefined;

  // ── 选的价卡绑没绑分区表 ──
  const chosen = [...pairs.map((p) => draft.legs[p.key].cost), draft.last.cost].filter(Boolean);
  const cards = [...new Set(chosen.flatMap((cost) => cardOf(cost) ?? []))].sort();
  const bound = useAnswer([pricingAnswersDomain, 'zoned-cards', ...cards], () => zonedCards(cards), { enabled: cards.length > 0 }).answer;
  const needsZone = (zoned: ReadonlyMap<string, boolean> | null) => (cost: string) => zoned?.get(cardOf(cost) ?? '') === false;
  const needs = needsZone(bound?.kind === 'outcome' ? bound.body : null);

  const write = useNetworkWrite({
    unsaved: JSON.stringify(draft) !== JSON.stringify(initial) || !!typed,
    onDirty,
    onDone: (codes) => onDone(`line:${draft.scopes[0]}/${base?.code ?? codes.line}`, `${base ? '改好了' : '登好了'}线路「${lineTitle(book, { code: '', route: draft.stops })}」`),
  });
  const plan = (codes: Codes) => linePlan(draft, base, base?.code ?? codes.line ?? '', codes, book, startAt(draft.start));
  const issues = lineIssues(draft, needs);
  const steps = plan({ ...Object.fromEntries(newLegs(draft).map((p) => [p.key, ''])), ...write.codes });
  const start = startTrouble(draft.start, steps, book, write.landed);
  // 只给已经登好的一版补分区，线路本身不另起用，起用时间不相干。
  const late = !steps.records.some((step) => step.family === 'line') ? [] : lateParts(draft, book, startAt(draft.start), (cost) => priceFrom.get(cost));
  const shown = write.tried ? issues : { legs: {}, count: 0 };

  // ── 排先后 ──
  const scroller = useRef<HTMLElement | null>(null);
  const move = (from: number, to: number) => {
    if (to < 0 || to >= draft.stops.length || from === to) return;
    const stops = [...draft.stops];
    const [taken] = stops.splice(from, 1);
    stops.splice(to, 0, taken);
    patch({ stops });
  };
  const drag = useDropDrag<number, number, { tone: 'go' | 'no'; text: string; run?: () => void }>({
    scrollRef: scroller,
    sticky: { top: 0 },
    skip: 'select,input',
    placeOf: (x, y) => {
      const at = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-stop]')?.dataset.stop;
      return at === undefined ? null : Number(at);
    },
    keyOf: (place) => String(place),
    judge: (from, to) => (from === to ? null : { tone: 'go', text: `排到第 ${to + 1} 站`, run: () => move(from, to) }),
    onDrop: ({ run }) => run?.(),
  });
  useEffect(() => {
    const leg = at && write.form.current?.querySelector(`[data-leg="${at}"]`);
    if (!leg) return;
    leg.scrollIntoView({ block: 'center' });
    [...leg.querySelectorAll<HTMLElement>('input,select,[role=combobox]')].find((el) => !(el instanceof HTMLInputElement) || !el.value)?.focus({ preventScroll: true });
  }, []);
  const nodes = nodeOptions(book);
  /** 替人换过来的那几段，写明原来挂的是哪一版。 */
  const replaced = (cost: string) => {
    const old = [...(renewed?.costs ?? [])].find(([, next]) => next === cost)?.[0];
    return old ? `原来是 ${splitCost(old).split('/')[1]}，换成了让位给的这一版${Date.parse(renewed?.from ?? '') > book.at ? `，${momentText(renewed!.from)} 起用` : ''}` : undefined;
  };
  const costField = (label: string, value: { cost: string; zone: string }, issue: string | undefined, must: boolean, change: (value: { cost?: string; zone?: string }) => void) => (
    <>
      <Slot label={label} must={must} as="div">
        <SearchableSelect ariaLabel={label} options={costs} value={value.cost} emptyLabel="先空着" unknownLabel={value.cost ? `${splitCost(value.cost).replace('/', ' ')}（不再新挂）` : undefined} onChange={(cost) => change({ cost, zone: '' })} />
        {replaced(value.cost) ? <Hint>{replaced(value.cost)}</Hint> : null}
      </Slot>
      {value.cost && (needs(value.cost) || value.zone) ? (
        <Slot label="按价卡上的哪个分区算" must={needs(value.cost)} issue={issue}>
          <input className={inputClass + ' !w-32'} placeholder="如 Z2" value={value.zone} data-wrong={wrongMark(issue)} onChange={(e) => change({ zone: e.target.value })} />
        </Slot>
      ) : null}
    </>
  );
  return (
    <>
      <FormFrame
        icon={Waypoints}
        title={base ? `改线路 ${base.code}` : copy ? `照 ${copy.code} 另登一条` : '登线路'}
        intro={base ? basedOn(base.versions, book.at) || '改完接着登一版，已经定好的路线照旧走' : '货依次经过哪些网点。只派送、不转运的，加一个网点就行'}
        write={write}
        submit={base ? '登记改动' : '登记线路'}
        onClose={onClose}
        onSubmit={() =>
          void write.write({
            // 价卡绑没绑分区表要读到了才算数：正读着就等它答。
            check: async () => {
              const zoned = cards.length ? await zonedCards(cards) : null;
              return lineIssues(draft, needsZone(zoned?.kind === 'outcome' ? zoned.body : null)).count + Number(!!start || late.length > 0) + Number(!base && codeMissing(write, 'NETWORK_LINE', typed));
            },
            needs: [...(base ? [] : [{ slot: 'line', kind: 'NETWORK_LINE' as const, typed }]), ...newLegs(draft).map((p) => ({ slot: p.key, kind: 'NETWORK_CONNECTION' as const }))],
            plan,
            start: draft.start,
          })
        }
      >
        <ScopesField label="给哪些服务用" chosen={draft.scopes} issue={shown.scopes} {...{ products, scopeName }} onChange={(scopes) => patch({ scopes })} />
        <Slot label="依次经过" must as="div" issue={shown.stops}>
          <ol
            ref={(el) => {
              scroller.current = el?.closest<HTMLElement>('.overflow-y-auto') ?? null;
            }}
            className="space-y-2"
            data-wrong={wrongMark(shown.stops)}
          >
            {draft.stops.map((code, i) => {
              const pair = pairs[i];
              const leg = pair && draft.legs[pair.key];
              const roads = pair ? between(book, pair.from, pair.to) : [];
              const wrong = pair ? shown.legs[pair.key] : undefined;
              return (
                <li key={`${code}#${draft.stops.slice(0, i).filter((s) => s === code).length}`} data-stop={i} className={'rounded-lg ' + (drag.view?.over === i && drag.view.source !== i ? 'outline outline-2 outline-[color:var(--ds-status-info-fg)]' : '')}>
                  <div className={'flex items-center gap-1.5 rounded-lg border border-idpxyz-border bg-idpxyz-bg px-2 py-1.5 ' + (drag.view?.source === i ? 'opacity-50' : '')} onPointerDown={(e) => drag.start(e, i, nodeName(book, code))}>
                    <GripVertical aria-hidden className="h-3.5 w-3.5 shrink-0 cursor-grab text-idpxyz-breadcrumb" />
                    <span className="w-4 shrink-0 text-center type-body text-idpxyz-breadcrumb">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate type-value text-idpxyz-textBright" title={code}>
                      {nodeName(book, code)}
                    </span>
                    {(
                      [
                        [ArrowUp, '往前挪', i > 0, () => move(i, i - 1)],
                        [ArrowDown, '往后挪', i < draft.stops.length - 1, () => move(i, i + 1)],
                        [X, '去掉', true, () => patch({ stops: draft.stops.filter((_, at) => at !== i) })],
                      ] as const
                    ).map(([Icon, words, able, run]) => (
                      <button key={words} type="button" className="rounded p-1 text-idpxyz-breadcrumb hover:text-idpxyz-textBright disabled:opacity-30" disabled={!able} aria-label={`${words}${nodeName(book, code)}`} title={words} onClick={run}>
                        <Icon aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    ))}
                  </div>
                  {pair && leg && pair.from !== pair.to ? (
                    <div role="group" data-leg={`leg:${i}`} aria-label={`${nodeName(book, pair.from)} 到 ${nodeName(book, pair.to)}`} className="ml-4 space-y-3 border-l-2 border-idpxyz-border py-3 pl-4">
                      {roads.length === 1 && roads[0].code === leg.connection ? (
                        <p className="flex items-center gap-3 type-body text-idpxyz-text" title={roads[0].code}>
                          路上 {roadTime(roads[0])}
                          <button type="button" className={linkClass} onClick={() => patchLeg(pair.key, { connection: 'new' })}>
                            不走这一条，另登
                          </button>
                        </p>
                      ) : roads.length ? (
                        <Slot label={`怎么从${nodeName(book, pair.from)}到${nodeName(book, pair.to)}`}>
                          <select className={inputClass} value={leg.connection} onChange={(e) => patchLeg(pair.key, { connection: e.target.value })}>
                            {roads.every((r) => r.code !== leg.connection) && leg.connection !== 'new' ? <option value={leg.connection}>{leg.connection}（现在用不了）</option> : null}
                            {roads.map((r) => (
                              <option key={r.code} value={r.code}>
                                走 {r.code}，{roadTime(r)}
                              </option>
                            ))}
                            <option value="new">另登一条运输</option>
                          </select>
                        </Slot>
                      ) : null}
                      {leg.connection === 'new' ? <SpanField label="路上多久" must value={leg.transit} issue={wrong?.transit} hint={roads.length ? undefined : '这两站之间还没有运输，随线路一起登'} onChange={(transit) => patchLeg(pair.key, { transit })} /> : null}
                      {costField('这一段照哪张价算成本', leg, wrong?.zone, false, (change) => patchLeg(pair.key, change))}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
          <span className="mt-2 block">
            <SearchableSelect key={draft.stops.length} ariaLabel={draft.stops.length ? '再加一站' : '先选第一站'} options={nodes.filter((n) => n.value !== draft.stops[draft.stops.length - 1])} value="" emptyLabel={draft.stops.length ? '再加一站' : '先选第一站'} onChange={(code) => code && patch({ stops: [...draft.stops, code] })} />
          </span>
          {draft.stops.length > 1 ? <Hint>拖着换先后，填好的那几段还在</Hint> : null}
        </Slot>
        {draft.stops.length && finalLeg ? (
          <div role="group" data-leg={`delivery:${pairs.length}`} aria-label="末端派送" className="space-y-3 rounded-lg border border-idpxyz-border p-3">
            <p className="type-body text-idpxyz-text">从{nodeName(book, draft.stops[draft.stops.length - 1])}派送给收件人</p>
            {costField('派送照哪张价算成本', draft.last, shown.lastZone, false, (change) => patch({ last: { ...draft.last, ...change } }))}
            {sole ? null : <Hint>派送不另外付钱的，空着就行</Hint>}
          </div>
        ) : null}
        {draft.stops.length && chosen.length < pairs.length + Number(sole) ? (
          <Hint>
            没挂成本价的线路先登得进来，挂齐了才参加比价、才选得上。
            {costs.length ? null : (
              <>
                现在一张能用的采购价卡都没有，先去
                <a className={linkClass} href="#/price-card-catalog">
                  价格表
                </a>
                录一张。
              </>
            )}
          </Hint>
        ) : null}
        <StartField value={draft.start} issue={write.tried && !late.length ? start : ''} onChange={(value) => patch({ start: value })} />
        {late.length ? (
          <p role="status" className="!mt-2 type-body text-idpxyz-danger" data-wrong="">
            {late[0].from ? `${late[0].name}${late[0].name.endsWith('」') ? '' : ' '}${momentText(late[0].from)} 才起用，线路不能比它早。` : `${late[0].name}已经不用了：换一站，或者先把它重新起用。`}
            {late[0].from ? (
              <button type="button" className={linkClass} onClick={() => patch({ start: startOn(late[0].from) })}>
                定到那时起用
              </button>
            ) : null}
          </p>
        ) : null}
        {base ? null : <CodeField kind="NETWORK_LINE" value={typed} write={write} onChange={setTyped} />}
      </FormFrame>
      <DragCard drag={drag} hint="放到要排的那一站上" />
    </>
  );
}
