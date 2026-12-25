import { useEffect, useState } from 'react';
import { BadgeCheck, Scale } from 'lucide-react';
import { AmountSlot } from '../claims/claim-fields';
import { need, wrongIn } from '../claims/claim-issues';
import { minorFromInput } from '../claims/entered-loss';
import { goodsNames } from '../exceptions/exception-words';
import { Small, useRows } from '../exceptions/parts';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import type { TransportNames } from '../operations/use-transport-names';
import { Hint, Slot } from '../party/PublicationRun';
import { currencyMinorScale, currentRefdataNames } from '../refdata-names';
import type { CustomerChargeRecord } from '../settlement/api';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { useOnce } from '../shipment-request/label-fields';
import { Apart, Known, Loading, PickOne, Unseen, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Results, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useRefdataNames } from '../use-refdata-names';
import { loadCharges, loadRepricings } from './charges-books';
import { adjustmentJob, confirmJobs, type AdjustmentPayload } from './charges-run';
import { amountIssue, awaitsDelivery, chargeName, correctedBy, endingOf, netAfter, netOf, originText, parcelsOf, partyOf, progressPill } from './charges-words';

// 客户费用页的两张表单：几笔一起确认，给确认过的一笔登调整。

export type ChargeFormProps = SheetForm & { names: TransportNames };
const useJobs = (sheet: SheetForm, unsaved: boolean) => useShipmentWrite({ unsaved, unit: '笔', domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });
/** 一笔费用是哪件货的：一票几件一起收的说第一件和一共几件。 */
const lotName = (row: CustomerChargeRecord, nameOf: (parcel: string) => string) => {
  const parcels = parcelsOf(row);
  return parcels.length ? `${nameOf(parcels[0])}${parcels.length > 1 ? ` 等 ${parcels.length} 件` : ''}` : originText(row);
};
const customerOf = (row: CustomerChargeRecord, names: TransportNames) => {
  const party = partyOf(row);
  return party ? (names.parties.get(party) ?? party) : '没有记下向谁收，确认不了';
};

// ── 确认 ──

/** 办成了的几笔随时告诉外面：有几笔没成时表单还开着，勾着的不能把办成了的还算在内。 */
type Landing = { onLanded: (charges: readonly string[]) => void };
export function ConfirmForm({ ids, ...sheet }: ChargeFormProps & Landing & { ids: readonly string[] }) {
  useRefdataNames();
  const { rows, wait } = useRows(ids, loadCharges, '这几笔费用');
  return rows?.length ? (
    <ConfirmBody {...sheet} rows={rows} unseen={ids.length - rows.length} />
  ) : (
    <Loading icon={BadgeCheck} title="确认费用" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function ConfirmBody({ rows, unseen, ...sheet }: ChargeFormProps & Landing & { rows: readonly CustomerChargeRecord[]; unseen: number }) {
  const write = useJobs(sheet, false);
  const parcels = rows.flatMap((row) => parcelsOf(row).slice(0, 1));
  const nameOf = goodsNames(parcels, useParcelNumbers(parcels));
  const ready = rows.filter(({ progress }) => progress === 'READY');
  const totals = new Map<string, bigint>();
  for (const { settlementCurrency, settlementAmount } of ready) totals.set(settlementCurrency, (totals.get(settlementCurrency) ?? 0n) + BigInt(settlementAmount));
  const undelivered = ready.filter((row) => endingOf(row) && awaitsDelivery(row)).length;
  // 不等签收的费用，货没签收就结束了：登过比例的系统照样另记，没登过的收全额，这里分不出是哪一种。
  const unsure = ready.filter((row) => endingOf(row) && !awaitsDelivery(row)).length;
  useEffect(() => {
    const landed = write.results.flatMap(({ key, done }) => (done ? [key] : []));
    if (landed.length) sheet.onLanded(landed);
  }, [write.results]);
  return (
    <FormFrame
      icon={BadgeCheck}
      title={ready.length > 1 ? `确认 ${ready.length} 笔费用` : '确认费用'}
      intro="确认了就定下来向谁收、收多少，出对账单时带走"
      write={{ ...write, doing: write.doing || '正在确认…' }}
      submit={ready.length ? (ready.length > 1 ? `确认 ${ready.length} 笔` : '确认') : null}
      onSubmit={() => void write.write(false, confirmJobs(ready.map((row) => ({ charge: row.charge, name: `${lotName(row, nameOf)}，${chargeName(row)}` }))))}
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="笔" />
      <Apart unit="笔" rows={rows.flatMap((row) => (row.progress === 'READY' ? [] : [{ key: row.charge, name: chargeName(row), why: `现在是「${progressPill(row).label}」，不用在这里确认` }]))} />
      {ready.length ? (
        <>
          <ul aria-label="这次确认的" className="space-y-2">
            {ready.map((row) => (
              <li key={row.charge} className="flex items-start justify-between gap-3 type-body text-idpxyz-text">
                <span className="min-w-0">
                  <span className="break-all font-mono text-idpxyz-textBright">{lotName(row, nameOf)}</span>
                  <Small>{`${feeItemLabel(row.feeItem)} · ${customerOf(row, sheet.names)}`}</Small>
                </span>
                <span className="shrink-0 whitespace-nowrap font-mono text-idpxyz-textBright">{formatMoney(row.settlementAmount, row.settlementCurrency)}</span>
              </li>
            ))}
          </ul>
          {ready.length > 1 ? <p className="type-body text-idpxyz-text">{`合计 ${[...totals].map(([currency, minor]) => formatMoney(minor.toString(), currency)).join('、')}`}</p> : null}
          {unsure ? <Note>{`${ready.length > 1 ? `其中 ${unsure} 笔的货` : '货'}没有签收就结束了：这个费用项目登过收费比例的，确认以后系统照比例另记一笔调整；没登过的照全额收。`}</Note> : null}
          {undelivered ? <Note>{ready.length > 1 ? `其中 ${undelivered} 笔的货没有签收就结束了：确认以后，系统照登好的比例另记一笔调整。` : '货没有签收就结束了：确认以后，系统照登好的比例另记一笔调整。'}</Note> : null}
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

// ── 调整 ──

const whys = [
  { value: 'PRICING_CORRECTION', label: '价算错了' },
  { value: 'COMMERCIAL_CONCESSION', label: '给客户让利' },
] as const;
const ways = [
  { value: 'CREDIT', label: '减收' },
  { value: 'DEBIT', label: '加收' },
] as const;

export function AdjustForm({ id, ...sheet }: ChargeFormProps & { id: string }) {
  useRefdataNames();
  const { rows, wait } = useRows([id], loadCharges, '这笔费用');
  return rows?.length ? (
    <AdjustBody {...sheet} row={rows[0]} />
  ) : (
    <Loading icon={Scale} title="登记调整" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
function AdjustBody({ row, ...sheet }: ChargeFormProps & { row: CustomerChargeRecord }) {
  const { settlementCurrency: currency, originalCurrency: original } = row;
  const [adjustment] = useState(() => `ADJ-${crypto.randomUUID()}`);
  const parcels = parcelsOf(row);
  const numberOf = useParcelNumbers(parcels.slice(0, 1));
  const repricings = useOnce(() => loadRepricings(row, parcels)).body ?? [];
  const { draft, touched, put } = useTouched(() => ({ kind: '' as AdjustmentPayload['kind'] | '', direction: '' as AdjustmentPayload['direction'] | '', amount: '', evaluation: '', authorization: '', inOriginal: false, foreign: original === currency ? '' : original, originalAmount: '', conversion: row.conversionStep ?? '' }));
  const write = useJobs(sheet, touched.current);
  const { kind, direction } = draft;
  const minor = minorFromInput(draft.amount, currency);
  const originalMinor = draft.foreign ? minorFromInput(draft.originalAmount, draft.foreign) : null;
  const corrected = correctedBy(row);
  const fresh = repricings.filter(({ evaluationId }) => !corrected.has(evaluationId));
  const again = kind === 'PRICING_CORRECTION' ? corrected.get(draft.evaluation.trim()) : undefined;
  // 纠错差多少，跟打折、让利以前的价比。
  const priced = netOf({ ...row, adjustments: row.adjustments.filter((each) => each.kind === 'PRICING_CORRECTION') });
  // 纠错改的是计收基数：照结局计收的那几笔随后由系统照新的重算，不算在此刻的数里。
  const rated = row.adjustments.some((each) => each.kind === 'FINAL_OUTCOME_RATE');
  const standing = kind === 'PRICING_CORRECTION' ? netOf({ ...row, adjustments: row.adjustments.filter((each) => each.kind !== 'FINAL_OUTCOME_RATE') }) : netOf(row);
  const change = minor === null || !direction ? null : direction === 'CREDIT' ? -minor : minor;
  const after = change === null || standing + change < 0n ? null : netAfter(row, kind, change);
  const show = (value: bigint) => formatMoney(value.toString(), currency);
  const positive = (value: bigint | null, code: string) => (value === null || value <= 0n ? amountIssue(code) : undefined);
  const issues = {
    kind: kind ? undefined : '选为什么调整',
    direction: direction ? undefined : '选加收还是减收',
    amount: currencyMinorScale(currency) === undefined ? '币种的小数位还没读到，过几秒再按' : (positive(minor, currency) ?? (change !== null && standing + change < 0n ? `最多减 ${show(standing)}，再减就成负数了` : undefined)),
    evaluation: kind === 'PRICING_CORRECTION' ? need(draft.evaluation, '写是哪一次重新计价') : undefined,
    authorization: kind === 'COMMERCIAL_CONCESSION' ? need(draft.authorization, '写凭哪份批准') : undefined,
    foreign: draft.inOriginal && !draft.foreign ? '选是哪种币' : undefined,
    originalAmount: draft.inOriginal ? positive(originalMinor, draft.foreign || currency) : undefined,
    conversion: draft.inOriginal ? need(draft.conversion, '写照哪个汇率换的') : undefined,
  };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const send = () => {
    if (!kind || !direction || minor === null || (draft.inOriginal && originalMinor === null)) return void write.write(true, []);
    const payload: AdjustmentPayload = {
      adjustment,
      charge: row.charge,
      kind,
      direction,
      ...(kind === 'PRICING_CORRECTION' ? { evaluation: draft.evaluation.trim() } : { authorization: draft.authorization.trim() }),
      originalCurrency: draft.inOriginal ? draft.foreign : currency,
      originalMinor: (draft.inOriginal ? originalMinor : minor)?.toString() ?? '',
      settlementCurrency: currency,
      settlementMinor: minor.toString(),
      ...(draft.inOriginal ? { conversion: draft.conversion.trim() } : {}),
    };
    void write.write(wrongIn(issues), [adjustmentJob(payload)]);
  };
  const pricedAs = (evaluation: string) => {
    const found = repricings.find(({ evaluationId }) => evaluationId === evaluation);
    return found ? `${formatInstant(found.recordedAt, { precision: 'minute' })} 算的${found.facts?.total ? `，各项合计 ${found.facts.total.amount} ${found.facts.total.currency}` : ''}` : evaluation;
  };
  return (
    <FormFrame
      icon={Scale}
      title="登记调整"
      intro="加在这笔费用上，原来的金额和发出去的对账单都不改"
      write={write}
      submit={minor && direction ? `登记${direction === 'CREDIT' ? '减收' : '加收'} ${show(minor)}` : '登记调整'}
      onSubmit={send}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">
        <span className="text-idpxyz-textBright">{chargeName(row)}</span>
        <Small>{`${lotName(row, goodsNames(parcels, numberOf))} · ${customerOf(row, sheet.names)}${row.adjustments.length ? ` · 调整过 ${row.adjustments.length} 次，现在一共收 ${show(netOf(row))}` : ''}`}</Small>
      </p>
      <Slot label="为什么调整" must as="div" issue={shown.kind}>
        <Choice label="为什么调整" options={whys} value={kind} wrong={!!shown.kind} onChange={(next) => edit({ kind: next, ...(next === 'COMMERCIAL_CONCESSION' && !direction ? { direction: 'CREDIT' } : {}) })} />
      </Slot>
      {kind === 'PRICING_CORRECTION' ? (
        <Known label="照哪次重新计价" value={draft.evaluation} known={fresh.map(({ evaluationId }) => evaluationId)} nameOf={pricedAs} placeholder={fresh.length ? '点开挑一次，或写计费编号' : undefined} issue={shown.evaluation} hint={fresh.length ? `后来重新算过、还没调过的都在里头；差多少，照那一次和现在的价 ${show(priced)} 比` : corrected.size ? '后来重新算过的都已经调过差额；要照别的一次，写计费编号' : '写计费编号，在「计费记录」里查得到'} onChange={(evaluation) => edit({ evaluation })} />
      ) : kind === 'COMMERCIAL_CONCESSION' ? (
        <Line label="凭哪份批准" value={draft.authorization} issue={shown.authorization} placeholder="审批单号、授权书编号" onChange={(authorization) => edit({ authorization })} />
      ) : null}
      {again ? <Note>{`照这一次已经调过：${again}。再登一笔就是又调一遍。`}</Note> : null}
      <Slot label="加收还是减收" must as="div" issue={shown.direction}>
        <Choice label="加收还是减收" options={ways} value={direction} wrong={!!shown.direction} onChange={(next) => edit({ direction: next })} />
      </Slot>
      <AmountSlot label={`${direction === 'DEBIT' ? '加收' : direction === 'CREDIT' ? '减收' : '调整'}多少（${currency}）`} value={draft.amount} issue={shown.amount} onChange={(amount) => edit({ amount })} />
      <Slot label="批准或重新计价写的是哪种币" as="div">
        <Choice label="批准或重新计价写的是哪种币" options={[{ value: 'settlement', label: currency }, { value: 'original', label: `${original === currency ? '别的币种' : original}，再换成 ${currency}` }]} value={draft.inOriginal ? 'original' : 'settlement'} onChange={(next) => edit({ inOriginal: next === 'original' })} />
        {original === currency ? null : <Hint>{`这笔费用原来按 ${original} 计价，按 ${currency} 收`}</Hint>}
      </Slot>
      {draft.inOriginal ? (
        <>
          {original === currency ? <PickOne label="哪种币" options={[...currentRefdataNames().currencies].flatMap(([value, name]) => (value === currency ? [] : [{ value, label: `${value} ${name}` }]))} value={draft.foreign} empty="选一种币" issue={shown.foreign} onChange={(foreign) => edit({ foreign })} /> : null}
          <AmountSlot label={`原币多少${draft.foreign ? `（${draft.foreign}）` : ''}`} value={draft.originalAmount} issue={shown.originalAmount} onChange={(originalAmount) => edit({ originalAmount })} />
          <Line label="照哪个汇率换的" value={draft.conversion} issue={shown.conversion} hint={original === currency ? '例如哪一天、哪里的牌价' : '默认是这笔费用原来用的那一个'} onChange={(conversion) => edit({ conversion })} />
        </>
      ) : null}
      {after !== null ? <p className="type-body text-idpxyz-text">{`调整后一共收 ${show(after)}。`}</p> : null}
      {kind === 'PRICING_CORRECTION' && rated ? <Note>{`这笔照货的结局打过折：登上以后，系统会照新的金额把那一份重算${after === null ? '' : '，上面这个数已经算进去了'}。`}</Note> : null}
    </FormFrame>
  );
}
