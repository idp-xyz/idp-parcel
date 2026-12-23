import '../party/party-workspace.css';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Calculator, ChevronRight, X } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { primaryActionClass } from '../../components/primary-action';
import { EmptyState, OperatorRefusalNote } from '../../components/states';
import { StatusPill } from '../../components/StatusPill';
import { TechnicalDetails } from '../../components/TechnicalDetails';
import { moduleInfoById } from '../../navigation';
import { StateSlot } from '../../templates/state-slot';
import { useOwnAddressChange, useOwnHash } from '../../templates/use-own-address-change';
import { useTabViewState } from '../../templates/workspace-view-state';
import { lengthUnitLabels, weightUnitLabels } from '../../vocabulary/price-card';
import type { ApiResult } from '../catalogue-api';
import { catalogueViewState } from '../catalogue-view';
import { currentDisplayTimeZone } from '../moment';
import { agreementInstant, localClock } from '../party/agreement-period';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { SearchableSelect } from '../party/PublicationFormFields';
import { listServiceProducts } from '../party/api';
import { useRegisterList } from '../party/register-list';
import { useCommercialNameDirectory } from '../party/RefLink';
import { currencyMinorScale } from '../refdata-names';
import { useRefdataNames } from '../use-refdata-names';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { decimalMoney } from '../shipment-request/major-unit-money';
import { formEstimate, type EstimateMoney, type EstimateResponseBody } from './api';
import { estimateCardsOf, estimateParcelOf, estimatePlainHash } from './estimate-address';
import { asksOf, comparisonOf, gapToSell, productsAskedFor, sidesOf, type EstimateAsk, type EstimateColumn, type EstimateMiss, type EstimateSide } from './estimate-compare';
import { ADDRESS_NATURE_CODES, emptyEstimateDraft, estimateCardOptions, estimateLocalProblems, estimateMissingFields, estimatePayloadOf, estimateServiceProductNote, type EstimateDraft } from './estimate-form';
import { estimateLengthUnits, estimateWeightUnits } from './estimate-units';
import {
  addressNatureLabels,
  directionLabels,
  estimateMissingLabels,
  estimateReasonLabels,
  evaluationIssueCodesShownAsWritten,
  evaluationIssueText,
  evidenceLevelLabels,
  labelOf,
  problemNote,
} from './presentation';
import { plainSteps } from './estimate-steps';
import { priceCardHash } from './price-card-address';
import { priceCardStatus, priceCardStatusLabel } from './price-card-content';
import { useChargeCodeCatalogue } from './use-charge-code-catalogue';
import { usePriceBook } from './use-price-book';
import { useRuleNames } from './use-rule-names';

const sideWords: Record<EstimateSide, string> = { SELL: '给客户的价', BUY: '供应商的价', BOTH: '两边对着看' };
const directionWords: Record<string, string> = { SELL: '给客户的价', BUY: '供应商的价' };
/** 价卡还缺的那几格：叫什么，光标放到表单哪一格上。 */
const lackOf: Record<string, readonly [string, string]> = { ZONE: ['分区', 'zone'], POSTAL_ROUTE: ['邮编', 'destination'], ORIGIN_POSTAL: ['始发邮编', 'origin'], ADDRESS_NATURE: ['收件地址性质', 'addressNature'], DIMENSIONS: ['长宽高', 'length'], MEASUREMENT: ['重量', 'weightValue'] };
/** 价卡算不出来、改这一格就能解的几种。 */
const fixOf: Record<string, string> = { ZONE_UNRESOLVED: 'destination', REMOTE_TIER_UNRESOLVED: 'destination', DIMENSIONS_REQUIRED: 'length', PIECE_MEASUREMENTS_REQUIRED: 'length', PACKAGE_FEATURES_UNAVAILABLE: 'weightValue', ADDRESS_NATURE_REQUIRED: 'addressNature', VERSION_NOT_APPLICABLE: 'basisAt' };
const rareFields: ReadonlySet<string> = new Set(['zone', 'addressNature']);

interface Result {
  /** 照哪一件算的。改了表单还没重算完时，摆着的仍是这一件的数。 */
  draft: EstimateDraft;
  answers: { ask: EstimateAsk; answer: ApiResult<EstimateResponseBody> }[];
  signature: string;
}

/**
 * 计价试算：填一件包裹，看几张价卡各收多少。选业务范围，就用此刻真正会用上的那几张；也可以指名几张来比，例如新旧两版。
 * 算过一次以后，改哪一格都马上重算。只是看看：不报价、不记账、不留记录。
 */
export function PricingEstimatePage() {
  // 费用行按「费用代码」目录上的名称显示：目录读回时重绘。
  useChargeCodeCatalogue();
  // 金额的小数位按币种目录补齐，同上。
  useRefdataNames();
  const timeZone = currentDisplayTimeZone();
  const names = useCommercialNameDirectory();
  const prices = usePriceBook();
  // 去价格表看一眼再回来，填的都还在。这几格是查询条件，不提交也不登记；只记在内存里，不落浏览器的存储。
  const [typed, setTyped] = useTabViewState<EstimateDraft>('estimate.draft', () => ({ ...emptyEstimateDraft(), weightUnit: 'KG', lengthUnit: 'CM' }), false);
  const [side, setSide] = useTabViewState<EstimateSide>('estimate.side', 'SELL', false);
  const [cards, setCards] = useTabViewState<readonly string[]>('estimate.cards', [], false);
  /** 选了「别的时间」没有。单独记着：时间改到一半浏览器交回来的也是空，不能当成「此刻」。 */
  const [pinned, setPinned] = useTabViewState('estimate.pinned', false, false);
  /** 算过没有：算过的，回来接着算出来。 */
  const [asked, setAsked] = useTabViewState('estimate.asked', false, false);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  // 填过的收起来就看不见，却仍算在里面。
  const [rare, setRare] = useState(!!(typed.zone || typed.addressNature || typed.settlementCurrency));
  const form = useRef<HTMLFormElement>(null);
  const turn = useRef(0);
  const patch = (next: Partial<EstimateDraft>) => setTyped((now) => ({ ...now, ...next }));
  // 此刻是算的那一下才定的。
  const nowText = () => localClock(new Date().toISOString(), timeZone).slice(0, 16);
  const draft = pinned ? typed : { ...typed, basisAt: nowText() };
  const pin = (on: boolean) => {
    setPinned(on);
    if (on && !typed.basisAt) patch({ basisAt: nowText() });
  };
  /** 计价的那个时间；没填完时先照此刻说。 */
  const instantOf = (wall: string) => new Date(agreementInstant(wall, timeZone) || prices.now);

  const scopeName = useCallback((scope: string) => names.scopes.get(scope) ?? scope, [names.scopes]);
  const options = useMemo(() => estimateCardOptions(prices.cards, new Date(prices.now), scopeName), [prices.cards, prices.now, scopeName]);
  const scopes = useMemo(() => {
    const wanted = side === 'BOTH' ? ['SELL', 'BUY'] : [side];
    const own = new Set(prices.cards.filter((c) => wanted.includes(c.direction) && !c.retiredAt).map((c) => c.scope));
    if (draft.scope) own.add(draft.scope);
    return [...own].map((id) => ({ value: id, label: scopeName(id) })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  }, [prices.cards, side, scopeName, draft.scope]);
  // 产品册没读到时，价卡上写明的那几个照样选得了。
  const productBook = useRegisterList(listServiceProducts).answer;
  const unreadProducts = productBook !== null && productBook.kind !== 'outcome';
  const products = useMemo(() => {
    const own = new Map(prices.cards.filter((c) => c.direction === 'SELL').flatMap((c) => c.serviceProducts ?? []).map((id) => [id, id]));
    return [...new Map([...own, ...names.serviceProducts])].map(([value, label]) => ({ value, label }));
  }, [names.serviceProducts, prices.cards]);
  const suppliersOf = (planId: string) => [...new Set(prices.book?.lines.get('plan:' + planId)?.users.map((u) => u.agreement.supplier ?? '') ?? [])].filter(Boolean).map((id) => names.parties.get(id) ?? id);

  // ── 算 ──
  const asks = asksOf(draft, side, cards);
  const problems = estimateLocalProblems(draft, timeZone);
  // 范围和价卡都没选时，别的格照样点名，不让人填一格才看见下一格。
  const missing = asks.length ? [...new Set(asks.flatMap((a) => estimateMissingFields(a.draft)))] : ['业务范围', ...estimateMissingFields({ ...draft, scope: '-', direction: 'SELL' })];
  const ready = !missing.length && !Object.keys(problems).length;
  const signature = JSON.stringify(asks.map((a) => ({ ...estimatePayloadOf(a.draft, timeZone), ...(pinned ? {} : { basisAt: '此刻' }) })));
  const run = async () => {
    const mine = (turn.current += 1);
    setBusy(true);
    setAsked(true);
    const answers = await Promise.all(asks.map(async (ask) => ({ ask, answer: await formEstimate(estimatePayloadOf(ask.draft, timeZone)) })));
    // 又改了一格、已经有后一次在算的，这一次的不要。
    if (mine !== turn.current) return;
    setBusy(false);
    setResult({ draft, answers, signature });
  };
  const runNow = useRef(run);
  runNow.current = run;
  useEffect(() => {
    if (!asked) return;
    if (!ready || result?.signature === signature) {
      // 填到一半，或者改了又改回来：在路上的那一次作废，摆着的数照旧；不是眼前这一件的，上面另写明。
      turn.current += 1;
      setBusy(false);
      return;
    }
    const id = window.setTimeout(() => void runNow.current(), result ? 350 : 0);
    return () => window.clearTimeout(id);
  }, [signature, ready]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (ready) return void run();
    window.setTimeout(() => form.current?.querySelector<HTMLElement>('[data-wrong]:is(input,select), [data-wrong] :is(input,select,button)')?.focus());
  };
  const focusField = (name: string) => {
    if (rareFields.has(name)) setRare(true);
    if (name === 'basisAt') pin(true);
    window.setTimeout(() => form.current?.querySelector<HTMLElement>(`[name="${name}"], [data-part="${name}"] :is(select,input,button)`)?.focus());
  };

  // ── 从价格表带着几版价卡过来 ──
  const ownHash = useOwnHash();
  const readAddress = () => {
    const now = ownHash();
    const asked = now ? estimateCardsOf(now) : [];
    if (!asked.length) return;
    const parcel = estimateParcelOf(now!);
    if (parcel) {
      // 从一笔计费记录过来：照那一笔的包裹、价卡和计价时间先算出来，再改着看。
      const { basisAt = '', ...rest } = parcel;
      setTyped({ ...emptyEstimateDraft(), weightUnit: 'KG', lengthUnit: 'CM', ...rest, basisAt: basisAt && localClock(basisAt, timeZone) });
      setPinned(!!basisAt);
      setRare(!!(rest.zone || rest.addressNature || rest.settlementCurrency));
      setAsked(true);
    }
    setCards((before) => (parcel ? asked : [...new Set([...before, ...asked])]));
    window.history.replaceState(window.history.state, '', estimatePlainHash(now!));
    window.setTimeout(() => form.current?.querySelector<HTMLElement>('[name="weightValue"]')?.focus());
  };
  useEffect(readAddress, []);
  useOwnAddressChange(readAddress);

  // ── 摆 ──
  const comparison = useMemo(() => (result ? comparisonOf(result.answers, prices.cards, instantOf(result.draft.basisAt)) : null), [result, prices.cards]);
  const current = !busy && result?.signature === signature;
  const wrong = (key: string) => (tried && missing.includes(key) ? '要填' : undefined);
  const seg = <T extends string>(label: string, values: readonly T[], value: T, words: Record<string, string>, onChange: (next: T) => void) => (
    <span role="group" aria-label={label} className="bp-seg w-fit shrink-0 type-body">
      {values.map((v) => (
        <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>
          {words[v] ?? v}
        </button>
      ))}
    </span>
  );
  const box = (name: keyof EstimateDraft, label: string, more: { placeholder?: string; wrong?: boolean; mode?: 'decimal' } = {}) => (
    <input
      name={name}
      aria-label={label}
      className={inputClass}
      value={draft[name]}
      placeholder={more.placeholder}
      inputMode={more.mode}
      data-wrong={more.wrong ? '' : undefined}
      onChange={(e) => patch({ [name]: e.target.value })}
      onPaste={(e) => {
        if (!['length', 'width', 'height'].includes(name)) return;
        const sides = sidesOf(e.clipboardData.getData('text'));
        if (!sides) return;
        e.preventDefault();
        patch(sides);
      }}
    />
  );
  /** 指名的这一版照计价时间不在用时怎么说；在用的、册上没有的是空串。 */
  const standingOf = (card: string) => {
    const row = prices.cards.find((c) => `${c.planId}@${c.planVersion}` === card);
    const standing = row ? priceCardStatus(row, instantOf(draft.basisAt)) : 'IN_FORCE';
    return standing === 'IN_FORCE' ? '' : priceCardStatusLabel(standing).label;
  };
  const extra = { inForce: options.inForce.filter((o) => !cards.includes(o.value)), others: options.others.filter((o) => !cards.includes(o.value)) };
  const blocked = prices.blocked ? catalogueViewState<unknown>(prices.blocked, 0, prices.refresh, { module: moduleInfoById['pricing-estimate'], endpoint: 'GET /pricing-price-cards', emptyTitle: '', emptyDescription: '' }) : null;
  if (blocked && blocked.kind !== 'ready') return <Page><StateSlot state={blocked} /></Page>;
  if (prices.book && !prices.cards.length)
    return (
      <Page>
        <EmptyState title="还没有能算的价卡" description="价卡发布以后才能试算。" action={<Button onClick={() => void (window.location.hash = '#/price-card-catalog')}>去价格表</Button>} />
      </Page>
    );
  return (
    <Page>
      <div className="flex min-h-0 flex-1 flex-wrap overflow-auto lg:flex-nowrap lg:overflow-hidden">
        <form ref={form} aria-label="要算的包裹" noValidate onSubmit={submit} className="flex w-full shrink-0 flex-col border-idpxyz-border lg:w-[400px] lg:border-r">
          <div className="min-h-0 flex-1 space-y-5 overflow-auto px-6 py-5">
            <Slot label="算哪边的价" as="div">
              {seg<EstimateSide>('算哪边的价', ['SELL', 'BUY', 'BOTH'], side, sideWords, setSide)}
            </Slot>
            <Slot label="业务范围" must={!cards.length} issue={wrong('业务范围')} as="div">
              <div data-wrong={wrong('业务范围') ? '' : undefined}>
                <SearchableSelect ariaLabel="业务范围" options={scopes} value={draft.scope} emptyLabel={cards.length ? '不按范围，只算下面几张' : '未选'} onChange={(scope) => patch({ scope })} />
              </div>
              <Hint>{draft.scope ? '用计价时间那一刻有效的价卡' : '和合同、协议上写的是同一个范围'}</Hint>
            </Slot>
            {draft.scope && side !== 'BUY' && (products.length || unreadProducts) ? (
              <Slot label="服务产品" as="div">
                <div data-part="serviceProduct">
                  <SearchableSelect ariaLabel="服务产品" options={products} value={draft.serviceProduct} emptyLabel="不指定" onChange={(serviceProduct) => patch({ serviceProduct })} />
                </div>
                <Hint>
                  {estimateServiceProductNote(draft)}
                  {unreadProducts ? '。产品册这次没读到，先列价卡上写明的，只显编号' : ''}
                </Hint>
              </Slot>
            ) : null}
            <Slot label={draft.scope ? '再指名几张来比' : '或者指名几张价卡'} as="div">
              {cards.length ? (
                <span className="mb-2 flex flex-wrap gap-2">
                  {cards.map((card) => (
                    <span key={card} className="inline-flex items-center gap-1 rounded-md border border-idpxyz-border px-2 leading-6 type-body text-idpxyz-text">
                      {card.replace('@', ' ')}
                      {standingOf(card) ? <span className="text-[color:var(--ds-status-warning-fg)]">{standingOf(card)}</span> : null}
                      <button type="button" aria-label={`不比 ${card.replace('@', ' ')}`} className="text-idpxyz-breadcrumb hover:text-idpxyz-text" onClick={() => setCards(cards.filter((c) => c !== card))}>
                        <X aria-hidden className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </span>
              ) : null}
              <select aria-label="加一张价卡" className={inputClass} value="" onChange={(e) => e.target.value && setCards([...cards, e.target.value])}>
                <option value="">加一张价卡…</option>
                {extra.inForce.length ? (
                  <optgroup label="现在在用">
                    {extra.inForce.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {extra.others.length ? (
                  <optgroup label="现在用不上，核对以前或以后的价格时选">
                    {extra.others.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </Slot>
            <Slot label="实重" must as="div" issue={problems.weight ?? wrong('实重')}>
              <span className="flex items-center gap-2">
                {box('weightValue', '实重', { placeholder: '如 1.2', wrong: tried && (missing.includes('实重') || !!problems.weight), mode: 'decimal' })}
                {seg('重量单位', estimateWeightUnits, draft.weightUnit, weightUnitLabels, (weightUnit) => patch({ weightUnit }))}
              </span>
            </Slot>
            <Slot label="长 × 宽 × 高" as="div" issue={problems.dimensions}>
              <span className="flex items-center gap-2">
                {box('length', '长', { placeholder: '长', wrong: !!problems.dimensions, mode: 'decimal' })}
                {box('width', '宽', { placeholder: '宽', mode: 'decimal' })}
                {box('height', '高', { placeholder: '高', mode: 'decimal' })}
                {seg('尺寸单位', estimateLengthUnits, draft.lengthUnit, lengthUnitLabels, (lengthUnit) => patch({ lengthUnit }))}
              </span>
              {!problems.dimensions ? <Hint>可以整串粘进来，如 40x30x20</Hint> : null}
            </Slot>
            <div className="grid grid-cols-2 gap-3">
              <Slot label="始发邮编">{box('origin', '始发邮编')}</Slot>
              <Slot label="收件邮编" issue={problems.postalRoute}>
                {box('destination', '收件邮编', { wrong: !!problems.postalRoute })}
              </Slot>
            </div>
            <Slot label="按什么时间计价" as="div" issue={problems.basisAt ?? (pinned && !typed.basisAt ? '没填完，或者没有这一天' : undefined)}>
              <span className="flex items-center gap-2">
                {seg('按什么时间计价', ['now', 'set'] as const, pinned ? 'set' : 'now', { now: '此刻', set: '别的时间' }, (next) => pin(next === 'set'))}
                {pinned ? <input name="basisAt" aria-label="计价时间" type="datetime-local" className={inputClass} value={typed.basisAt} data-wrong={typed.basisAt ? undefined : ''} onChange={(e) => patch({ basisAt: e.target.value })} /> : null}
              </span>
            </Slot>
            <details className="type-body" open={rare} onToggle={(e) => setRare(e.currentTarget.open)}>
              <summary className="cursor-pointer text-idpxyz-breadcrumb hover:text-idpxyz-text">有的价卡才用得到：分区、地址性质、结算币种</summary>
              <div className="mt-4 space-y-5">
                <Slot label="分区">
                  {box('zone', '分区', { placeholder: '如 Z1' })}
                  <Hint>价卡不按邮编查分区时填</Hint>
                </Slot>
                <Slot label="收件地址性质">
                  <select name="addressNature" className={inputClass} value={draft.addressNature} onChange={(e) => patch({ addressNature: e.target.value })}>
                    <option value="">不说</option>
                    {ADDRESS_NATURE_CODES.map((code) => (
                      <option key={code} value={code}>
                        {labelOf(addressNatureLabels, code)}
                      </option>
                    ))}
                  </select>
                </Slot>
                <Slot label="结算币种" as="div">
                  <EnabledCurrencyPicker value={draft.settlementCurrency} ariaLabel="结算币种" bare onChange={(settlementCurrency) => patch({ settlementCurrency })} />
                  <Hint>要换币种结算时填，按计价时间的汇率换</Hint>
                </Slot>
              </div>
            </details>
          </div>
          <div className="flex shrink-0 items-center gap-3 border-t border-idpxyz-border px-6 py-3">
            <Button type="submit" variant="default" size="sm" className={primaryActionClass} disabled={busy}>
              <Calculator aria-hidden className="mr-1 h-3.5 w-3.5" />
              {busy ? '正在算…' : '试算'}
            </Button>
            <span className="type-body text-idpxyz-breadcrumb">{result ? '改哪一格都会马上重算' : '不报价、不记账，算着看'}</span>
          </div>
        </form>
        <section aria-label="算出来的价" aria-busy={busy} className="min-w-0 flex-1 overflow-auto px-6 py-5">
          {comparison && result ? (
            <div className="space-y-5">
              <p role="status" className="type-body text-idpxyz-text">
                {parcelText(result.draft)}
                {!current ? <span className="ml-3 text-[color:var(--ds-status-warning-fg)]">{busy || ready ? '正在照新填的重算…' : '左边还没填好，下面仍是上一次的数'}</span> : null}
              </p>
              {comparison.misses.map((miss) => (
                <Miss key={miss.key} miss={miss} scope={scopeName(result.draft.scope)} products={result.draft.scope ? productsAskedFor(prices.cards, result.draft.scope, instantOf(result.draft.basisAt)).map((id) => names.serviceProducts.get(id) ?? id) : []} asked={!!result.draft.serviceProduct} onProduct={() => focusField('serviceProduct')} onRetry={ready ? () => void run() : null} onEach={(found) => (found.every((c) => cards.includes(c)) ? null : () => setCards([...new Set([...cards, ...found])]))} />
              ))}
              {comparison.clash.length ? (
                <p role="alert" className="rounded-lg border border-[color:var(--ds-status-warning-border)] px-4 py-3 type-body text-idpxyz-text">
                  <span className="font-semibold text-idpxyz-textBright">给客户的价</span>　{comparison.clash.map((key) => key.replace('@', ' ')).join('、')} 在同一个业务范围里都在用，管的产品也重着。下面能各算各的，真下单时选不出一张，新运单算不出价：只留一张，或者让它们各管各的产品。
                  <a className={linkClass + ' ml-1.5'} href={priceCardHash(comparison.clash[0].split('@')[0])}>
                    去价格表
                  </a>
                </p>
              ) : null}
              {comparison.columns.length ? (
                <div className={current ? '' : 'opacity-60'}>
                  <Comparison columns={comparison.columns} rows={comparison.rows} suppliersOf={suppliersOf} scopeName={scopeName} sellUnsure={comparison.sellUnsure} onDrop={(key) => setCards(cards.filter((c) => c !== key))} onField={focusField} />
                </div>
              ) : null}
            </div>
          ) : (
            <div className="flex h-full min-h-40 items-center justify-center">
              <p className="max-w-sm text-center type-body text-idpxyz-breadcrumb">{busy ? '正在算…' : '填好左边，按「试算」或回车。每张价卡一列，费用逐项对着看。'}</p>
            </div>
          )}
        </section>
      </div>
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-idpxyz-bg">
      <header className="flex shrink-0 items-center gap-3 border-b border-idpxyz-border px-6 py-3">
        <h1 className="type-title font-semibold leading-8 text-idpxyz-textBright">计价试算</h1>
      </header>
      {children}
    </div>
  );
}

function parcelText(d: EstimateDraft): string {
  const unit = (table: Record<string, string>, code: string) => table[code] ?? code;
  return [
    `${d.weightValue} ${unit(weightUnitLabels, d.weightUnit)}`,
    d.length ? `${d.length} × ${d.width} × ${d.height} ${unit(lengthUnitLabels, d.lengthUnit)}` : '',
    d.destination ? `${d.origin ? d.origin + ' 寄 ' : '寄 '}${d.destination}` : '',
    d.zone ? `分区 ${d.zone}` : '',
    d.addressNature ? labelOf(addressNatureLabels, d.addressNature) : '',
    d.settlementCurrency ? `按 ${d.settlementCurrency} 结算` : '',
    `按 ${d.basisAt.replace('T', ' ')} 计价`,
  ]
    .filter(Boolean)
    .join('，');
}

const money = (m: EstimateMoney) => decimalMoney(m.amount, m.currency, currencyMinorScale(m.currency));

function Comparison({
  columns,
  rows,
  suppliersOf,
  scopeName,
  sellUnsure,
  onDrop,
  onField,
}: {
  columns: readonly EstimateColumn[];
  rows: ReturnType<typeof comparisonOf>['rows'];
  suppliersOf: (planId: string) => string[];
  scopeName: (scope: string) => string;
  sellUnsure: boolean;
  onDrop: (key: string) => void;
  onField: (name: string) => void;
}) {
  const gaps = columns.map((c) => (sellUnsure ? null : gapToSell(columns, c)));
  const [how, setHow] = useState(false);
  const explained = columns.some((c) => c.evaluation?.explanation.length);
  const cell = 'border-b border-idpxyz-border px-3 py-2 align-top';
  const amount = cell + ' text-right tabular-nums text-idpxyz-text';
  // 价卡多了横着滚，费用名留在左边。
  const first = cell + ' sticky left-0 bg-idpxyz-bg text-left';
  return (
    <div className="overflow-x-auto rounded-lg border border-idpxyz-border">
      <table aria-label="各价卡收多少" className="min-w-full border-collapse type-body">
        <thead>
          <tr>
            <th scope="col" className={first + ' w-44 min-w-36 font-normal text-idpxyz-breadcrumb'}>
              费用
            </th>
            {columns.map((c) => {
              const who = c.direction === 'BUY' ? suppliersOf(c.id).join('、') : '';
              return (
                <th key={c.key} scope="col" className={cell + ' min-w-56 text-right font-normal'}>
                  <span className="flex items-center justify-end gap-1.5">
                    <a className="font-semibold text-idpxyz-textBright hover:underline" href={priceCardHash(c.id)} title="去价格表看这张">
                      {c.id} {c.version}
                    </a>
                    {c.named ? (
                      <button type="button" aria-label={`不比 ${c.id} ${c.version}`} className="text-idpxyz-breadcrumb hover:text-idpxyz-text" onClick={() => onDrop(c.key)}>
                        <X aria-hidden className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </span>
                  <span className="block text-idpxyz-breadcrumb">{directionWords[c.direction] ?? labelOf(directionLabels, c.direction)}</span>
                  {c.standing && c.standing !== 'IN_FORCE' ? <span className="block text-[color:var(--ds-status-warning-fg)]">{priceCardStatusLabel(c.standing).label}，这个时间不会用它</span> : null}
                  <span className="block text-idpxyz-breadcrumb">{who || (c.scope ? scopeName(c.scope) : '')}</span>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className={first + ' font-normal text-idpxyz-text'}>
                {row.label}
              </th>
              {columns.map((c) => {
                const m = row.cells.get(c.key);
                return (
                  <td key={c.key} className={amount}>
                    {m ? money(m) : c.evaluation?.total ? <span className="text-idpxyz-breadcrumb">不收</span> : ''}
                  </td>
                );
              })}
            </tr>
          ))}
          <tr>
            <th scope="row" className={first + ' font-semibold text-idpxyz-textBright'}>
              合计
            </th>
            {columns.map((c) => (
              <td key={c.key} className={amount}>
                {c.evaluation?.total ? (
                  <>
                    <span className="type-section font-semibold text-idpxyz-textBright">{money(c.evaluation.total)}</span>
                    {c.evaluation.issues.map((issue) => (
                      <span key={issue.code} className="block text-left text-[color:var(--ds-status-warning-fg)]">
                        {evaluationIssueText(issue)}
                      </span>
                    ))}
                  </>
                ) : (
                  <Unsettled column={c} onField={onField} />
                )}
              </td>
            ))}
          </tr>
          {gaps.some(Boolean) ? (
            <tr>
              <th scope="row" className={first + ' font-normal text-idpxyz-text'} title="税费、赔付与分摊都没算在里面">
                差价
                <span className="block type-caption text-idpxyz-breadcrumb">给客户的减供应商的</span>
              </th>
              {gaps.map((gap, i) => (
                <td key={columns[i].key} className={amount}>
                  {gap ? <span className={gap.amount.startsWith('-') ? 'text-idpxyz-danger' : ''}>{money(gap)}</span> : ''}
                </td>
              ))}
            </tr>
          ) : null}
          {explained ? (
            <tr>
              <th scope="row" className={first + ' border-b-0 font-normal'}>
                <button type="button" aria-expanded={how} className="flex items-center gap-1 text-idpxyz-text hover:text-idpxyz-textBright" onClick={() => setHow(!how)}>
                  <ChevronRight aria-hidden className={'h-3.5 w-3.5 text-idpxyz-breadcrumb transition-transform ' + (how ? 'rotate-90' : '')} />
                  怎么算的
                </button>
              </th>
              {columns.map((c) => (
                <td key={c.key} className={cell + ' border-b-0'}>
                  {how ? <How column={c} /> : null}
                </td>
              ))}
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/** 没有合计的那一格：缺哪几样、为什么没算完。不写 0，也不写一半的数。 */
function Unsettled({ column, onField }: { column: EstimateColumn; onField: (name: string) => void }) {
  return (
    <div className="space-y-1.5 text-left">
      {column.evaluation && !column.evaluation.issues.length ? <StatusPill code={column.evaluation.status} scope="pricing-evaluation" /> : null}
      {column.missing.map((code) => (
        <p key={code} className="text-idpxyz-text" title={estimateMissingLabels[code]}>
          还缺{lackOf[code]?.[0] ?? labelOf(estimateMissingLabels, code)}
          {lackOf[code] ? (
            <button type="button" className={linkClass + ' ml-1.5'} aria-label={`去填${lackOf[code][0]}`} onClick={() => onField(lackOf[code][1])}>
              去填
            </button>
          ) : null}
        </p>
      ))}
      {column.evaluation?.issues.map((issue) => (
        <p key={issue.code} className="text-idpxyz-text">
          {evaluationIssueText(issue)}
          {fixOf[issue.code] ? (
            <button type="button" className={linkClass + ' ml-1.5'} onClick={() => onField(fixOf[issue.code])}>
              去改
            </button>
          ) : null}
        </p>
      ))}
    </div>
  );
}

function How({ column }: { column: EstimateColumn }) {
  const rules = useRuleNames({ planId: column.id, planVersion: column.version, contentDigest: column.digest });
  const e = column.evaluation;
  if (!e) return null;
  const steps = plainSteps(e.explanation, rules);
  return (
    <div className="space-y-2 text-idpxyz-text">
      {steps.length ? (
        <ol className="list-decimal space-y-1 pl-4">
          {steps.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      ) : null}
      <TechnicalDetails
        rows={[
          { label: '计费编号', value: e.evaluationId },
          { label: '结果码', value: e.status },
          { label: '证据层级', value: `${e.evidence}（${labelOf(evidenceLevelLabels, e.evidence)}）` },
          ...e.chargeLines.map((line) => ({ label: line.description || line.code, value: line.code })),
          ...e.issues.filter((issue) => !evaluationIssueCodesShownAsWritten.has(issue.code)).map((issue) => ({ label: issue.code, value: issue.message })),
          ...e.manifest.map((entry) => ({ label: entry.kind, value: `${entry.id}@${entry.version}` })),
          ...e.explanation.map((line, i) => ({ label: `原句 ${i + 1}`, value: line })),
        ]}
      />
    </div>
  );
}

/** 没算成的一问：说清是没有价卡、旧版没让位，还是没答到。 */
function Miss({
  miss,
  scope,
  products,
  asked,
  onProduct,
  onRetry,
  onEach,
}: {
  miss: EstimateMiss;
  scope: string;
  /** 这个范围在用的售价卡写明的是哪几个产品。 */
  products: readonly string[];
  /** 指定过产品没有。 */
  asked: boolean;
  onProduct: () => void;
  /** 左边还没填好时是 null。 */
  onRetry: (() => void) | null;
  /** 把撞上的几张都指名出来分别算；已经在算的是 null。 */
  onEach: (cards: string[]) => (() => void) | null;
}) {
  const { answer, key } = miss;
  const what = directionWords[key] ?? key.replace('@', ' ');
  const again = onRetry ? (
    <button type="button" className={linkClass + ' ml-2'} onClick={onRetry}>
      再算一次
    </button>
  ) : null;
  const say = (children: ReactNode) => (
    <div role="alert" className="rounded-lg border border-[color:var(--ds-status-warning-border)] px-4 py-3 type-body text-idpxyz-text">
      <span className="font-semibold text-idpxyz-textBright">{what}</span>　{children}
    </div>
  );
  switch (answer.kind) {
    case 'outcome': {
      const { outcome, reason, conflict } = answer.body;
      if (outcome === 'PRICE_CARD_NOT_CONFIGURED')
        return say(
          key === 'SELL' && products.length ? (
            <>
              「{scope}」在用的价卡都写明了产品：{products.join('、')}。{asked ? '没有一张用得到选的这个产品。' : '先选服务产品。'}
              <button type="button" className={linkClass + ' ml-1.5'} onClick={onProduct}>
                {asked ? '换一个产品' : '去选'}
              </button>
            </>
          ) : directionWords[key] ? (
            <>
              「{scope}」在这个时间没有能用的价卡。
              <a className={linkClass} href="#/price-card-catalog">
                去价格表看看
              </a>
            </>
          ) : (
            '册上没有这一版，可能已经撤下。'
          ),
        );
      if (outcome === 'PRICE_CARD_APPLICABILITY_CONFLICT') {
        // 服务端把这个范围里适用的都列了来；撞上的只是同一张价卡的几版。
        const twice = conflict.filter((c) => conflict.filter((o) => o.id === c.id).length > 1);
        const each = onEach(conflict.map((c) => `${c.id}@${c.version}`));
        return say(
          <>
            {twice.map((c) => `${c.id} ${c.version}`).join('、')} 同时在用，算价时选不出一版，要先让旧版让位。{each ? '也可以逐张算出来看。' : '下面是逐张算的。'}
            {each ? (
              <button type="button" className={linkClass + ' ml-1.5'} onClick={each}>
                逐张算
              </button>
            ) : null}
            {twice[0] ? (
              <a className={linkClass + ' ml-3'} href={priceCardHash(twice[0].id)}>
                去让位
              </a>
            ) : null}
          </>,
        );
      }
      if (outcome === 'NOT_ACCEPTED') return say('包裹资料不全或格式不对，改好后再算。');
      return say(
        <>
          这次没算完{reason ? `：${labelOf(estimateReasonLabels, reason)}` : ''}。{again}
        </>,
      );
    }
    case 'unconfigured':
      return say('系统还没有配置访问通道，请联系管理员。');
    case 'loginRequired':
    case 'notGranted':
      return <OperatorRefusalNote kind={answer.kind} what="试算" className="type-body text-idpxyz-text" />;
    case 'transport':
      return say(<>没有连上服务，检查网络后再试一次。{again}</>);
    default:
      return say(
        <>
          {problemNote(answer.code)}
          {again}
        </>,
      );
  }
}
