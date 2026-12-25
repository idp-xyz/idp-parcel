import { useMemo, useRef, useState, type ReactNode } from 'react';
import { ReceiptText } from 'lucide-react';
import { Button } from '@idpxyz/ui-primitives';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { instantNowText } from '../../components/guided-form/instant-input';
import { useAnswer } from '../../query/answers';
import { serverNow } from '../../query/server-clock';
import { need, wrongIn } from '../claims/claim-issues';
import { goodsNames } from '../exceptions/exception-words';
import { Do, Small } from '../exceptions/parts';
import { currentDisplayTimeZone, formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import type { TransportNames } from '../operations/use-transport-names';
import { useNameDirectory } from '../party/RefLink';
import { inputClass } from '../party/party-workspace-parts';
import { SearchableSelect, type PickerOption } from '../party/PublicationFormFields';
import { Hint, Slot, Wrong } from '../party/PublicationRun';
import { currencyMinorScale } from '../refdata-names';
import { readSupplierBillNumbering, type SupplierCostRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { newClaimId } from '../settlement/supplier-bill-audit';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { area, Loading, PickOne, Reading, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { CurrencyPick, feeItemsOf, SupplierPick, useCurrencies, useParameterRows } from './supplier-bill-fields';
import { costsOnGoods, goodsOfNumbers, loadEntry, type EntryInHand } from './supplier-bills-books';
import { basisOf, billedBefore, contentOf, entityOf, holdersOf, kindOf, looseRow, matchPasted, mergePasted, minorIn, offBy, offText, pastedLines, periodOf, rowFor, rowIssues, rowsFromBill, settledBy, wantsEye, type EntryRow, type Ground, type Numbered } from './supplier-bills-entry';
import { entryJob, type BillNumbering } from './supplier-bills-run';
import { billName, supplierName } from './SupplierBillsTables';
import { companyOptions, costName, lineTally } from './supplier-bills-words';

// 登一张供应商账单：挑供应商、写账单号，再把账单上各行和我们算好的成本对上。整张表贴进来能一次对完，零星几行也能一笔笔勾。

export interface EntryStart {
  supplier?: string;
  currency?: string;
  /** 更正的是哪一张。 */
  again?: string;
  /** 补收的是哪一张。 */
  adds?: string;
}
type EntryProps = SheetForm & { names: TransportNames; start: EntryStart; /** 填的号登过了：改成照那一张更正；`blank` 是各行都还没填，没有东西可丢。 */ onAgain: (start: EntryStart, blank: boolean) => void };
const titleOf = ({ again, adds }: EntryStart) => (again ? '登更正后的账单' : adds ? '登追加账单' : '登记账单');

export function EntryForm({ start, names, ...sheet }: EntryProps) {
  const [supplier, setSupplier] = useState(start.supplier ?? '');
  // 换了供应商，成本全换了；填好的号和时间接着用。
  const carried = useRef<Carried>({ number: '', receivedAt: instantNowText(serverNow()) });
  const fixed = !!(start.again || start.adds);
  const pick = <SupplierPick value={supplier} parties={names.parties} hint={supplier ? undefined : '选好以后，列出这家还没上账单的成本'} onChange={setSupplier} />;
  return supplier ? (
    <EntryLoad key={supplier} {...sheet} names={names} start={start} supplier={supplier} carried={carried.current} pick={fixed ? null : pick} />
  ) : (
    <Loading icon={ReceiptText} title={titleOf(start)} onClose={sheet.onClose}>
      {pick}
    </Loading>
  );
}
interface Carried {
  number: string;
  receivedAt: string;
}
type LoadedProps = EntryProps & { supplier: string; carried: Carried; pick: ReactNode };
function EntryLoad(props: LoadedProps) {
  const { supplier, start, pick, onClose } = props;
  const { body, gone, failed, retry } = useOnce(() => loadEntry(supplier, start));
  return body ? (
    <EntryBody {...props} inHand={body} />
  ) : (
    <Loading icon={ReceiptText} title={titleOf(start)} onClose={onClose}>
      {pick}
      {failed ? <ReadAgain what="这家的成本" retry={retry} /> : gone ? <p className="type-body text-idpxyz-text">没有找到原来那张账单。</p> : <Reading />}
    </Loading>
  );
}

/** 一次先摆这么多行，再要再往下摆。 */
const rowsAtOnce = 40;
interface Draft extends Carried {
  /** 没动过的照勾着的成本填。 */
  legalEntity?: string;
  period?: string;
  currency: string;
  supplements: string;
  rows: readonly EntryRow[];
}
function EntryBody({ inHand, supplier, carried, pick, names, start, onAgain, ...sheet }: LoadedProps & { inHand: EntryInHand }) {
  const { again, adds, recent, more } = inHand;
  const { legalEntities } = useNameDirectory();
  const parameters = useParameterRows();
  const used = useMemo(() => [...new Set(inHand.costs.map(({ currency }) => currency))], [inHand]);
  const ground = useMemo<Ground>(() => ({ before: inHand.again ? rowsFromBill(inHand.again.lines, new Map(inHand.costs.map((cost) => [cost.version, cost])), inHand.again.bill.currency) : [], past: inHand.past }), [inHand]);
  const { draft, touched, put } = useTouched<Draft>(() => {
    const currency = again?.bill.currency ?? adds?.bill.currency ?? start.currency ?? soleOf(used.length ? used : recent.map((bill) => bill.currency));
    return {
      ...carried,
      number: again?.bill.supplierBillNumber ?? carried.number,
      currency,
      supplements: again?.bill.supplementsClaim ?? adds?.bill.claim ?? '',
      rows: ground.before,
    };
  });
  /** 贴进来的号带出来的几笔：一次列不完的、别的账单上收过的。 */
  const [found, setFound] = useState<readonly SupplierCostRecord[]>([]);
  /** 贴完以后要看的排在前头；平时不动，正填着的那一行不会跳走。 */
  const [first, setFirst] = useState<readonly string[]>([]);
  const [word, setWord] = useState('');
  const [shownRows, setShownRows] = useState(rowsAtOnce);
  const serial = useRef(0);
  const held = useRef(new Map<string, BillNumbering>());
  const fresh = useRef('');
  if (!fresh.current) fresh.current = newClaimId(serverNow(), crypto.randomUUID());
  const write = useShipmentWrite({ unsaved: touched.current, unit: '张', domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const currencies = useCurrencies(used);
  const { currency, rows } = draft;
  const edit = (next: Partial<Draft>) => (write.edited(), put(next));
  const editRow = (key: string, next: Partial<EntryRow>) => edit({ rows: rows.map((row) => (row.key === key ? { ...row, ...next } : row)) });
  const drop = (keys: ReadonlySet<string>) => edit({ rows: rows.filter(({ key }) => !keys.has(key)) });

  // ── 成本 ──
  const claim = again?.bill.claim;
  const costs = useMemo(() => {
    const listed = [...inHand.costs, ...found].filter((cost) => cost.currency === currency).map((cost) => elsewhereOf(cost, claim));
    const at = new Map(first.map((version, index) => [version, index]));
    return first.length ? [...listed].sort((a, b) => (at.get(a.version) ?? first.length) - (at.get(b.version) ?? first.length)) : listed;
  }, [inHand, found, currency, first, claim]);
  const costOf = useMemo(() => new Map(costs.map((cost) => [cost.version, cost])), [costs]);
  const firsts = useMemo(() => [...new Set(costs.flatMap(({ parcels }) => parcels.slice(0, 1)))], [costs]);
  const numberOf = useParcelNumbers(firsts);
  const nameOf = useMemo(() => goodsNames(firsts, numberOf), [firsts, numberOf]);
  const rowOf = holdersOf(rows.filter(({ version }) => version && costOf.has(version)));
  /** 我们没有对应成本的，和同一笔成本上的第二行：没有自己的成本可挂，摆在最前头。 */
  const loose = rows.filter((row) => !row.version || rowOf.get(row.version) !== row);
  const costFor = (row: EntryRow) => (row.version ? costOf.get(row.version) : undefined);
  const chosen = rows.flatMap((row) => costFor(row) ?? []);
  const numbersOf = ({ parcels, declaration, original }: SupplierCostRecord): string[] => [...parcels.flatMap((parcel) => [parcelNoOf(parcel), parcel, numberOf(parcel).documentNumber ?? '']), declaration ?? '', original ?? ''].filter(Boolean);
  const term = word.trim().toLowerCase();
  const matching = term ? costs.filter((cost) => costName(cost, nameOf).toLowerCase().includes(term) || numbersOf(cost).some((number) => number.toLowerCase().includes(term))) : costs;

  // ── 整张 ──
  const number = useSettledKeyword(draft.number).trim();
  const numbering = useAnswer(['settlement', 'supplier-bill-numbering', supplier, number], () => readSupplierBillNumbering(supplier, number), { enabled: !again && number !== '' }).answer;
  const before = !again && number === draft.number.trim() && numbering?.kind === 'outcome' ? numbering.body : null;
  const legalEntity = draft.legalEntity ?? again?.bill.legalEntity ?? (entityOf(chosen) || adds?.bill.legalEntity || (legalEntities.size === 1 ? [...legalEntities.keys()][0] : (recent[0]?.legalEntity ?? '')));
  const period = draft.period ?? again?.bill.period ?? periodOf(chosen, currentDisplayTimeZone());
  const received = Date.parse(draft.receivedAt);
  const lineIssues = new Map(rows.map((row) => [row.key, rowIssues(row, costFor(row), currency)]));
  const bad = rows.filter(({ key }) => Object.keys(lineIssues.get(key) ?? {}).length);
  const issues = {
    number: need(draft.number, '照账单填账单号'),
    currency: currency ? undefined : '选账单是什么币种',
    legalEntity: legalEntity ? undefined : '选开给我方哪家公司',
    period: need(period, '照账单填账期'),
    receivedAt: Number.isNaN(received) ? '填收到账单的时间' : received > serverNow().getTime() + 60_000 ? '还没到这个时间' : undefined,
    rows: !rows.length ? '至少要有一行' : bad.length ? `有 ${bad.length} 行没填好` : undefined,
  };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const total = rows.reduce((sum, { amount }) => sum + (minorIn(amount, currency) ?? 0n), 0n);
  const odd = rows.filter((row) => wantsEye(row, costFor(row), currency)).length;

  // ── 贴 ──
  const [paste, setPaste] = useState({ text: '', said: '', busy: false });
  const compare = async () => {
    const scale = currencyMinorScale(currency);
    if (scale === undefined) return setPaste((now) => ({ ...now, said: currency ? '币种的小数位还没读到，等一下再对' : '先选账单是什么币种' }));
    const lines = pastedLines(paste.text, scale, currency);
    if (!lines.length) return setPaste((now) => ({ ...now, said: '没有认出行来：一行一票，先写号，再写金额' }));
    setPaste((now) => ({ ...now, busy: true, said: '' }));
    const goods = await goodsOfNumbers([...new Set(lines.map(({ number: each }) => each))]);
    const numberedBy = new Map<string, string[]>();
    for (const [each, parcels] of goods ?? []) for (const parcel of parcels) numberedBy.set(parcel, [...(numberedBy.get(parcel) ?? []), each]);
    const numbered = (cost: SupplierCostRecord): Numbered => ({ cost, numbers: [...numbersOf(cost), ...cost.parcels.flatMap((parcel) => numberedBy.get(parcel) ?? [])] });
    const billed = (cost: SupplierCostRecord) => !rowOf.has(cost.version) && billedBefore(cost, ground.past);
    // 列着的成本里金额正好一样的不用再查；别的都要把这几件货上的成本找全了再说，哪怕列着的里头有一笔——重复收的那笔不在等账单的里面。
    const { left } = matchPasted(lines, costs.map(numbered), { settled: settledBy(rows), billed, sure: false });
    const elsewhere = !goods ? null : left.length ? await costsOnGoods(left.flatMap(({ number: each }) => goods.get(each.toUpperCase()) ?? []), { supplier, currency }) : [];
    const others = (elsewhere ?? []).filter(({ version }) => !costOf.has(version)).map((cost) => elsewhereOf(cost, claim));
    const merged = mergePasted(lines, rows, [...costs, ...others].map(numbered), { currency, ground, sure: !!elsewhere, feeItem: soleFee(costs), keyOf: () => `loose/${(serial.current += 1)}` });
    const used = new Set(merged.rows.flatMap(({ version }) => version ?? []));
    setFound((now) => [...now, ...others.filter(({ version }) => used.has(version))]);
    setFirst([...new Set([...merged.eyed, ...used])]);
    edit({ rows: merged.rows });
    setPaste({ text: merged.stay.map(({ raw }) => raw).join('\n'), busy: false, said: merged.said });
  };

  // ── 送 ──
  const content = () => contentOf({ supplier, number: draft.number, legalEntity, period, currency, receivedAt: draft.receivedAt, supplements: draft.supplements }, rows, costOf, [...ground.past.lines.keys()]);
  const send = () => void write.write(wrongIn(issues), wrongIn(issues) ? [] : [entryJob(content(), { fresh: fresh.current, again: !!again, held: held.current, names: { supplier: (id) => supplierName(id, names), cost: (version) => (costOf.has(version) ? costName(costOf.get(version)!, nameOf) : '有一笔成本') } })]);
  const loaded = { currency, tried: write.tried, feeItems: loosenedFees(feeItemsOf(parameters), costs), onEdit: editRow };
  const visible = matching.filter((cost, index) => index < shownRows || (write.tried && bad.some(({ version }) => version === cost.version)));
  const billed = (cost: SupplierCostRecord) => billedBefore(cost, ground.past);
  const open = matching.filter((cost) => !rowOf.has(cost.version) && !billed(cost));
  const tick = (picked: readonly SupplierCostRecord[]) => edit({ rows: picked.reduce<readonly EntryRow[]>((now, cost) => [...now, rowFor(cost, currency, ground, now)], rows) });
  const wasOn = (row?: EntryRow) => (row?.ref ? ground.past.lines.get(row.ref) : undefined);
  const others = recent.filter(({ claim }) => claim !== again?.bill.claim);
  return (
    <FormFrame
      icon={ReceiptText}
      title={titleOf(start)}
      intro={again ? `${billName(again.bill)}，${supplierName(supplier, names)}；登成新的一版，审过的结果跟着各行走` : adds ? `${supplierName(supplier, names)}另开的一张，补收 ${billName(adds.bill)} 上没收的` : '照账单登；我们算好的成本已经列出来，对上哪些勾哪些'}
      write={write}
      submit={rows.length && currency ? `登记 ${rows.length} 行，${formatMoney(total.toString(), currency)}` : '登记账单'}
      onSubmit={send}
      onClose={sheet.onClose}
    >
      {pick}
      {again ? null : (
        <>
          <Line label="账单号" value={draft.number} issue={shown.number} placeholder="照账单上印的" onChange={(next) => ((carried.number = next), edit({ number: next }))} />
          {before?.claim ? (
            <Note>
              {`这家的这个号登过了，在用的是第 ${before.takenVersions[before.takenVersions.length - 1] ?? '1'} 版。供应商改了重发的，`}
              <Do label="照上一版改" run={() => onAgain({ supplier, again: before.claim }, !rows.length && !paste.text.trim())} />
              ；不是的话核一下号。
            </Note>
          ) : null}
        </>
      )}
      <PickOne label="开给我方哪家公司" options={companyOptions(legalEntities)} value={legalEntity} issue={shown.legalEntity} empty="选一家" onChange={(next) => edit({ legalEntity: next })} />
      {again ? null : <CurrencyPick value={currency} options={currencies.options} issue={shown.currency} hint={currencies.hint} onChange={(next) => edit({ currency: next, rows: rows.filter(({ version }) => !version) })} />}
      <Line label="账期" value={period} issue={shown.period} placeholder="例如 2026-12" onChange={(next) => edit({ period: next })} />
      <Slot label="几时收到的" must as="div" issue={shown.receivedAt}>
        <span role="group" aria-label="几时收到的" className="block" data-wrong={shown.receivedAt ? '' : undefined}>
          <InstantInput value={draft.receivedAt} onChange={(next) => ((carried.receivedAt = next), edit({ receivedAt: next }))} reportIncomplete />
        </span>
      </Slot>
      {others.length && !again ? (
        <PickOne
          label="是不是补收以前的账单"
          must={false}
          options={others.map((bill) => ({ value: bill.claim, label: `${billName(bill)}，账期 ${bill.period}，${formatMoney(bill.totalClaimedAmount, bill.currency)}` }))}
          value={draft.supplements}
          empty="不是"
          onChange={(next) => edit({ supplements: next })}
        />
      ) : null}

      <Slot label="账单上的各行" must as="div" issue={shown.rows}>
        {/* 对的那一会儿不收改动：对完照当时那几行合起来，中途改的会被盖掉。 */}
        <fieldset disabled={paste.busy} className="m-0 min-w-0 space-y-3 border-0 p-0" data-wrong={shown.rows && !rows.length ? '' : undefined}>
          <span className="block space-y-1.5">
            <textarea className={area + ' font-mono'} rows={3} aria-label="把账单各行贴进来" placeholder={'照账单贴：一行一票，先号后金额\n运单号、包裹号、承运商单号都认'} value={paste.text} onChange={(event) => setPaste((now) => ({ ...now, text: event.target.value }))} />
            <span className="flex items-start justify-between gap-3">
              <span role="status" className="min-w-0 type-body text-idpxyz-text">
                {paste.busy ? '正在对…' : paste.said}
              </span>
              <Button type="button" size="sm" variant="outline" className="shrink-0 whitespace-nowrap text-idpxyz-text" disabled={paste.busy || !paste.text.trim()} onClick={() => void compare()}>
                对一下
              </Button>
            </span>
          </span>
          {loose.length ? (
            <ul aria-label="没有对应成本的各行" className="block space-y-1.5">
              {loose.map((row) => (
                <LooseLine key={row.key} row={row} cost={costFor(row)} name={costFor(row) ? costName(costFor(row)!, nameOf) : (wasOn(row)?.basis ?? '')} issues={lineIssues.get(row.key) ?? {}} tally={lineTally(wasOn(row), currency)} onDrop={() => drop(new Set([row.key]))} {...loaded} />
              ))}
            </ul>
          ) : null}
          <span className="flex flex-wrap items-center justify-between gap-2 type-body text-idpxyz-text">
            <span>{rows.length ? `登 ${rows.length} 行，一共 ${currency ? formatMoney(total.toString(), currency) : ''}${odd ? `；${odd} 行对不上` : ''}` : costs.length ? `这家有 ${costs.length} 笔成本等账单` : currency ? '这家没有这个币种的成本在等账单' : '先选币种'}</span>
            <span className="flex items-center gap-3">
              <Do label="加一行没有对应成本的" run={() => edit({ rows: [...rows, looseRow(`loose/${(serial.current += 1)}`, { feeItem: soleFee(costs) })] })} />
              {open.length ? <Do label={term ? `找到的 ${open.length} 笔都勾上` : '都勾上'} run={() => tick(open)} /> : rowOf.size ? <Do label="都不勾" run={() => drop(new Set([...rowOf.values()].map(({ key }) => key)))} /> : null}
            </span>
          </span>
          {costs.length > 6 ? <input className={inputClass} aria-label="在成本里找" placeholder="在成本里找：运单号、包裹号、费用名称" value={word} onChange={(event) => (setWord(event.target.value), setShownRows(rowsAtOnce))} /> : null}
          <ul aria-label="等账单的成本" className="block space-y-1.5">
            {visible.map((cost) => {
              const row = rowOf.get(cost.version);
              return (
                <CostLine
                  key={cost.version}
                  cost={cost}
                  row={row}
                  name={costName(cost, nameOf)}
                  issues={(row && lineIssues.get(row.key)) ?? {}}
                  tally={row ? lineTally(wasOn(row), currency) : billed(cost) ? '别的账单上收过' : ''}
                  onTick={() => (row ? drop(new Set([row.key])) : tick([cost]))}
                  {...loaded}
                />
              );
            })}
          </ul>
          {matching.length > visible.length ? <Do label={`还有 ${matching.length - visible.length} 笔`} run={() => setShownRows((now) => now + 100)} /> : null}
          {term && !matching.length ? <span className="block type-body text-idpxyz-breadcrumb">没有找到，换个号试试。</span> : null}
          {more ? <Hint>{`这家等账单的成本很多，只列了最早的 ${inHand.costs.length} 笔；后面的把号贴进来也认得出。`}</Hint> : null}
        </fieldset>
      </Slot>
    </FormFrame>
  );
}
/** 都是同一种的就是它；几种都有，或者一种都没有，要人选。 */
const soleOf = (values: readonly string[]) => (new Set(values).size === 1 ? values[0] : '');
/** 只看别的账单：更正的那一张自己不算「在别的账单上收过」。 */
const elsewhereOf = (cost: SupplierCostRecord, claim: string | undefined): SupplierCostRecord => ({ ...cost, bills: cost.bills.filter((bill) => bill.claim !== claim) });
/** 这家的成本都是同一项费用的，没有对应成本的那几行多半也是。 */
const soleFee = (costs: readonly SupplierCostRecord[]) => soleOf(costs.map(({ feeItem }) => feeItem));
/** 目录没读到的，至少能挑这家用着的几项。 */
const loosenedFees = (listed: PickerOption[], costs: readonly SupplierCostRecord[]): PickerOption[] => {
  const known = new Set(listed.map(({ value }) => value));
  return [...listed, ...[...new Set(costs.map(({ feeItem }) => feeItem))].filter((item) => !known.has(item)).map((value) => ({ value, label: feeItemLabel(value) }))];
};

// ── 一行 ──

interface LineProps {
  currency: string;
  tried: boolean;
  issues: ReturnType<typeof rowIssues>;
  /** 早先几版上审成了什么；没勾着的，在不在别的账单上。 */
  tally: string;
  feeItems: readonly PickerOption[];
  onEdit: (key: string, next: Partial<EntryRow>) => void;
}
const frame = (on: boolean) => `block rounded-lg border px-3 py-2 type-body ${on ? 'border-[color:var(--ds-status-info-border)] bg-[color:var(--ds-status-info-bg-subtle)]' : 'border-idpxyz-border'}`;
const AmountInput = ({ row, name, issue, onEdit }: { row: EntryRow; name: string; issue?: string; onEdit: LineProps['onEdit'] }) => (
  <input className={inputClass.replace('w-full', 'w-28') + ' text-right font-mono'} inputMode="decimal" aria-label={`${name}：账单上收多少`} value={row.amount} data-wrong={issue ? '' : undefined} onChange={(event) => onEdit(row.key, { amount: event.target.value })} />
);
const BasisInput = ({ row, name, cost, currency, issue, onEdit }: { row: EntryRow; name: string; cost?: SupplierCostRecord; currency: string; issue?: string; onEdit: LineProps['onEdit'] }) => (
  <>
    <input className={inputClass} aria-label={`${name}：说明`} placeholder={cost || row.number ? `说明，不写就记「${basisOf({ ...row, basis: '' }, cost, currency)}」` : '账单上这一行写的是什么'} value={row.basis} data-wrong={issue ? '' : undefined} onChange={(event) => onEdit(row.key, { basis: event.target.value })} />
    {issue ? <Wrong>{issue}</Wrong> : null}
  </>
);
const offReasons = [
  { value: 'QUANTITY_VARIANCE', label: '数量不符' },
  { value: 'PRICE_VARIANCE', label: '价格不符' },
] as const;

function CostLine({ cost, row, name, currency, tried, issues, tally, onEdit, onTick }: LineProps & { cost: SupplierCostRecord; row?: EntryRow; name: string; onTick: () => void }) {
  const off = row ? offBy(row, cost, currency) : null;
  const twice = row?.why === 'DUPLICATE_BILLING';
  const wrong = tried ? issues : {};
  return (
    <li className={frame(!!row)}>
      <span className="flex items-start justify-between gap-3">
        <label className="flex min-w-0 cursor-pointer items-start gap-2">
          <input type="checkbox" className="mt-1" checked={!!row} onChange={onTick} />
          <span className="min-w-0">
            <span className="block break-words text-idpxyz-text">{name}</span>
            <Small>{[row ? `按我们算的 ${formatMoney(cost.amount, currency)}` : '', formatInstant(cost.occurredAt, { precision: 'day' }), cost.manual ? '人工登的' : '', tally].filter(Boolean).join(' · ')}</Small>
          </span>
        </label>
        {row ? <AmountInput row={row} name={name} issue={wrong.amount} onEdit={onEdit} /> : <span className="shrink-0 whitespace-nowrap font-mono text-idpxyz-textBright">{formatMoney(cost.amount, currency)}</span>}
      </span>
      {wrong.amount ? <Wrong>{wrong.amount}</Wrong> : null}
      {row && (off !== null || twice) ? (
        <span className="mt-2 block space-y-1.5 pl-6">
          {twice ? (
            <span className="block break-words">{basisOf({ ...row, basis: '' }, cost, currency)}，算重复收费</span>
          ) : (
            <span className="flex flex-wrap items-center gap-2">
              <span>{`${offText(off!, currency)}，差在`}</span>
              <Choice label={`${name}：差在哪`} options={offReasons} value={row.why === 'QUANTITY_VARIANCE' || row.why === 'PRICE_VARIANCE' ? row.why : ''} wrong={!!wrong.why} onChange={(why) => onEdit(row.key, { why })} />
              {wrong.why ? <Wrong>{wrong.why}</Wrong> : null}
            </span>
          )}
          <BasisInput row={row} name={name} cost={cost} currency={currency} onEdit={onEdit} />
        </span>
      ) : null}
    </li>
  );
}
/** 我们没有对应成本的一行，或者同一笔成本上的第二行：照实登进去，审的时候只能争议或拒绝。 */
function LooseLine({ row, cost, name, currency, tried, issues, tally, feeItems, onEdit, onDrop }: LineProps & { row: EntryRow; cost?: SupplierCostRecord; name: string; onDrop: () => void }) {
  const wrong = tried ? issues : {};
  const said = name || (row.number ? `账单上的 ${row.number}` : '没有对应成本的一行');
  return (
    <li className={frame(true)}>
      <span className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block break-words text-idpxyz-text">{said}</span>
          <Small>{[kindOf(row, cost, currency) === 'NO_MATCHING_OCCURRENCE' ? '我们没有对应的成本' : '同一笔成本收了两次', tally].filter(Boolean).join(' · ')}</Small>
        </span>
        <span className="flex shrink-0 items-center gap-3">
          <AmountInput row={row} name={said} issue={wrong.amount} onEdit={onEdit} />
          <Do label="去掉" run={onDrop} />
        </span>
      </span>
      {wrong.amount ? <Wrong>{wrong.amount}</Wrong> : null}
      <span className="mt-2 block space-y-1.5">
        {cost ? null : (
          <span className="block" data-wrong={wrong.feeItem ? '' : undefined}>
            <SearchableSelect options={[...feeItems]} value={row.feeItem} ariaLabel={`${said}：算哪一项费用`} emptyLabel="算哪一项费用" onChange={(feeItem) => onEdit(row.key, { feeItem })} />
            {wrong.feeItem ? <Wrong>{wrong.feeItem}</Wrong> : null}
          </span>
        )}
        <BasisInput row={row} name={said} cost={cost} currency={currency} issue={wrong.basis} onEdit={onEdit} />
      </span>
    </li>
  );
}
