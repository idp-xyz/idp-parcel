import { useRef, useState } from 'react';
import { Calculator, ReceiptText } from 'lucide-react';
import { goodsName, goodsNames } from '../exceptions/exception-words';
import { Small, useRows } from '../exceptions/parts';
import { Choice, FormFrame } from '../network/network-fields';
import type { TransportNames } from '../operations/use-transport-names';
import { noGoodsValue } from '../party/claim-compensation-terms';
import { Hint, Slot } from '../party/PublicationRun';
import { EnabledCurrencyPicker } from '../reference-data/EnabledCurrencyPicker';
import { currencyMinorScale } from '../refdata-names';
import { readClaimCompensation, type CompensationMoney } from '../settlement/claim-compensation-api';
import { compensationBlockTexts, compensationHoldText, compensationMethodLabels, compensationReasonAsk, deliveredBefore, lossRefusalText, offsetMethod, payoutMethod, referenceSteps } from '../settlement/claim-compensation-words';
import { formatMoney } from '../settlement/money';
import { readRecoveryAmount } from '../settlement/recovery-amount-api';
import { currencyRequiredHold, recoveryAmountHoldText, recoveryBlockTexts, recoveryLossRefusalText, supplierVoice } from '../settlement/recovery-amount-words';
import { Apart, Loading, Unseen, useTouched } from '../shipment-request/sheet-parts';
import { Note, Results, useShipmentWrite, Words, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useClaimWords } from '../visibility/use-claim-words';
import { useRefdataNames } from '../use-refdata-names';
import { AmountSlot, Spare } from './claim-fields';
import { need, wrongIn } from './claim-issues';
import { useLost, type ClaimFormProps } from './ClaimForms';
import { loadCompensable, loadValuable, type Compensable } from './claims-books';
import { compensationJobs, recoveryAmountJob } from './claims-run';
import { claimName, stagePill } from './claims-words';
import { CompensationSteps, StepRows } from './CompensationSteps';
import { majorInputOf, minorFromInput, unreadableLossText, useEnteredLoss, useRecompute, type EnteredLoss } from './entered-loss';

// 定两笔钱的表单：赔给客户多少、向责任方要多少。系统照规则算出一个数、连同每一步摆出来，人可以改，改了要写依据。

type OwnForm = SheetForm & { names: TransportNames };
const useJobs = (sheet: SheetForm, unsaved: boolean) => useShipmentWrite({ unsaved, unit: '项', domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });
const recomputingText = '正在重算…';
const notRecomputed = '这次没有重算出来，下面的金额还是照先前的货损算的。再算一次，算出来了才能核定。';
const recomputeText = '再算一次';

/** 照新的货损、币种再算一遍：只认最后一问；没答上来的，照旧的留着并说一声。 */
function useAsk<Body>(first: Body) {
  const [body, setBody] = useState(first);
  const [stale, setStale] = useState(false);
  const turn = useRef(0);
  const { recomputing, schedule } = useRecompute();
  const last = useRef<(() => Promise<{ kind: string; body?: Body }>) | null>(null);
  const ask = (load: () => Promise<{ kind: string; body?: Body }>) => {
    last.current = load;
    schedule(async () => {
      const mine = (turn.current += 1);
      const next = await load();
      if (mine !== turn.current) return;
      setStale(next.kind !== 'outcome');
      if (next.kind === 'outcome' && next.body) setBody(next.body);
    });
  };
  return { body, stale, recomputing, ask, askAgain: () => (last.current ? ask(last.current) : undefined) };
}
/** 货损：申报过货值的默认就是它、币种跟着它；没申报的照凭据填，币种自己选。 */
function LossField({ loss, declared, issue }: { loss: EnteredLoss; declared: CompensationMoney | undefined; issue?: string }) {
  return (
    <div className="space-y-2">
      <AmountSlot label={declared ? `货损（${declared.currency}）` : '货损'} value={loss.text} issue={issue} hint={declared ? `客户下单时申报的是 ${formatMoney(declared.amountMinor, declared.currency)}；只坏了一部分的，改成坏掉的那部分` : '照发票、采购单这类凭据填'} onChange={(text) => loss.change(text, loss.currency)} />
      {declared ? null : (
        <Slot label="货损用的币种" must as="div">
          <EnabledCurrencyPicker value={loss.currency} ariaLabel="货损用的币种" onChange={(currency) => loss.change(loss.text, currency)} />
        </Slot>
      )}
    </div>
  );
}
/** 必须写的是一格，可以不写的是另一格：照系统算的就不逼人写。 */
const Reason = ({ ask, spare, value, issue, onChange }: { ask: string | null; spare: string; value: string; issue?: string; onChange: (value: string) => void }) =>
  ask === null ? <Spare label="依据" hint={spare} value={value} onChange={onChange} /> : <Words label="依据" hint={ask} value={value} issue={issue} onChange={onChange} />;
const amountIssue = (minor: bigint | null, blank: string) => (minor === null ? blank : minor < 0n ? '不能是负数' : undefined);

// ── 赔给客户多少 ──

export function CompensateForm({ ids, onOne, ...sheet }: ClaimFormProps) {
  useRefdataNames();
  const { rows, wait } = useRows(ids, loadCompensable, '这几项索赔');
  const [first] = rows ?? [];
  return !first ? (
    <Loading icon={ReceiptText} title="核定赔付" onClose={sheet.onClose}>
      {wait}
    </Loading>
  ) : ids.length === 1 ? (
    <CompensateOne {...sheet} row={first} />
  ) : (
    <CompensateMany {...sheet} rows={rows ?? []} unseen={ids.length - (rows?.length ?? 0)} onOne={onOne} />
  );
}
const methods = [offsetMethod, payoutMethod].map((value) => ({ value, label: compensationMethodLabels[value] }));
const Method = ({ value, issue, onChange }: { value: string; issue?: string; onChange: (value: string) => void }) => (
  <Slot label="怎么给客户" must as="div" issue={issue}>
    <Choice label="怎么给客户" options={methods} value={value} wrong={!!issue} onChange={onChange} />
    <Hint>{value === offsetMethod ? '抵掉客户要付的运费' : '财务付款之后，到「收付款核销」核上'}</Hint>
  </Slot>
);

/** 为什么不能一起核定；空着就是能：系统算全了、照算的核定、头一次。 */
function apartWhy({ claim, standing }: Compensable): string {
  const { computation, decisions, hold } = standing;
  if (claim.stage !== 'AWAITING_COMPENSATION') return `现在是「${stagePill('claims', claim.stage).label}」，这一步办过了`;
  if (hold) return compensationHoldText(hold) ?? '没有要赔的';
  if (decisions.length) return '先前核定过，责任结论变了，要重新定';
  if (standing.claim.liability !== 'ESTABLISHED') return '责任不成立，单独核定为不赔';
  if (claim.conclusion === 'PARTIALLY_ESTABLISHED') return '责任只部分成立，要改成我方担的那一部分';
  if (!computation || computation.goodsMinor === null || computation.freightMinor === null) return '有一部分系统算不出来，要人来填';
  return BigInt(computation.goodsMinor) + BigInt(computation.freightMinor) > 0n ? '' : '照规则算下来是不赔，看过再定';
}
const totalOf = ({ standing: { computation } }: Compensable) => BigInt(computation?.goodsMinor ?? '0') + BigInt(computation?.freightMinor ?? '0');
function CompensateMany({ rows, unseen, onOne, ...sheet }: OwnForm & { rows: readonly Compensable[]; unseen: number; onOne: (id: string) => void }) {
  const { draft, touched, put } = useTouched(() => ({ method: offsetMethod }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const parcels = rows.map(({ claim }) => claim.target);
  const nameOf = goodsNames(parcels, useParcelNumbers(parcels));
  const plain = rows.filter((row) => !apartWhy(row));
  const moneyOf = (row: Compensable) => formatMoney(totalOf(row).toString(), row.standing.account?.currency ?? '');
  return (
    <FormFrame
      icon={ReceiptText}
      title={plain.length ? `核定 ${plain.length} 项赔付` : '核定赔付'}
      intro="照客户下单时适用的规则算的，一起核定"
      write={{ ...write, doing: write.doing || '正在核定…' }}
      submit={plain.length ? `照算的核定 ${plain.length} 项` : null}
      onSubmit={() =>
        void write.write(
          false,
          compensationJobs(
            plain.map(({ id, claim, standing }) => ({
              key: id,
              name: claimName(claim),
              payload: { claimBatch: standing.claim.batch, claimItem: standing.claim.item, conclusionVersion: standing.claim.conclusionVersion, priorDecisions: 0, loss: null, goodsMinor: standing.computation?.goodsMinor ?? '0', freightMinor: standing.computation?.freightMinor ?? '0', method: draft.method, reason: '' },
            })),
            lost,
          ),
        )
      }
      onClose={sheet.onClose}
    >
      <Unseen count={unseen} unit="项" />
      <Apart unit="项" rows={rows.flatMap((row) => (apartWhy(row) ? [{ key: row.id, name: claimName(row.claim), why: apartWhy(row), one: row.claim.stage === 'AWAITING_COMPENSATION' && !row.standing.hold ? () => onOne(row.id) : undefined }] : []))} />
      {plain.length ? (
        <>
          <ul aria-label="这次核定的" className="space-y-2">
            {plain.map((row) => (
              <li key={row.id} className="flex items-start justify-between gap-3 type-body text-idpxyz-text">
                <span className="min-w-0">
                  <span className="break-all font-mono text-idpxyz-textBright">{claimName(row.claim)}</span>
                  <Small>{`${nameOf(row.claim.target)} · ${sheet.names.customer(row.claim.customer)}`}</Small>
                </span>
                <span className="shrink-0 whitespace-nowrap font-mono text-idpxyz-textBright">{moneyOf(row)}</span>
              </li>
            ))}
          </ul>
          <Method value={draft.method} onChange={(method) => (write.edited(), put({ method }))} />
        </>
      ) : null}
      <Results results={write.results} />
    </FormFrame>
  );
}

function CompensateOne({ row, ...sheet }: OwnForm & { row: Compensable }) {
  const words = useClaimWords();
  const numberOf = useParcelNumbers([row.claim.target]);
  const { body, stale, recomputing, ask, askAgain } = useAsk<{ standing: Compensable['standing']; lossRefusal?: string }>({ standing: row.standing });
  const { standing, lossRefusal } = body;
  const { claim, computation, decisions, declaredValue, hold } = standing;
  const currency = standing.account?.currency ?? '';
  const established = claim.liability === 'ESTABLISHED';
  const basis = computation?.terms?.basis;
  const asksLoss = established && basis !== undefined && basis !== noGoodsValue;
  // 没动过的两格跟着系统算的走；动过的留着人填的，货损改了也不冲掉。
  const { draft, touched, put } = useTouched(() => ({ goods: null as string | null, freight: null as string | null, method: offsetMethod, reason: '' }));
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const loss = useEnteredLoss(declaredValue, computation?.terms?.currency ?? currency, (next) => {
    write.edited();
    put({});
    ask(() => readClaimCompensation(row.ref, next));
  });
  const goodsText = draft.goods ?? majorInputOf(computation?.goodsMinor, currency);
  const freightText = draft.freight ?? majorInputOf(computation?.freightMinor, currency);
  const goods = established ? minorFromInput(goodsText, currency) : 0n;
  const freight = established ? minorFromInput(freightText, currency) : 0n;
  const total = goods === null || freight === null ? null : goods + freight;
  const given = deliveredBefore(decisions);
  const entry = total === null ? null : total - given;
  const reasonAsk = established ? compensationReasonAsk(standing, goods, freight) : '先前核定的要撤掉，写明原因。';
  const show = (minor: bigint) => formatMoney(minor.toString(), currency);
  const held = hold ? (compensationHoldText(hold) ?? '责任不成立，先前也没有赔过，不用核定。') : '';
  const issues = {
    loss: !asksLoss ? undefined : loss.unreadable ? unreadableLossText : lossRefusal ? lossRefusalText(lossRefusal) : undefined,
    goods: amountIssue(goods, '填赔多少货值；不赔的填 0'),
    freight: amountIssue(freight, '填退多少运费；不退的填 0'),
    method: established && draft.method === payoutMethod && entry !== null && entry <= 0n ? '这次没有要再付给客户的，选「记进下一张对账单」' : undefined,
    reason: reasonAsk === null ? undefined : need(draft.reason, '写依据'),
    scale: currencyMinorScale(currency) === undefined ? '币种的小数位还没读到，过几秒再按' : undefined,
  };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const send = () => {
    if (stale && !recomputing) return askAgain();
    if (recomputing || goods === null || freight === null) return recomputing ? undefined : void write.write(true, []);
    const payload = { claimBatch: claim.batch, claimItem: claim.item, conclusionVersion: claim.conclusionVersion, priorDecisions: decisions.length, loss: (asksLoss ? loss.money : undefined) ?? null, goodsMinor: goods.toString(), freightMinor: freight.toString(), method: draft.method, reason: draft.reason.trim() };
    void write.write(wrongIn(issues), compensationJobs([{ key: row.id, name: claimName(row.claim), payload }], lost));
  };
  return (
    <FormFrame
      icon={ReceiptText}
      title={decisions.length ? '改定赔付' : '核定赔付'}
      intro={`${claimName(row.claim)}，${words.kind(row.claim.kind)}`}
      write={{ ...write, doing: '正在核定…' }}
      submit={held ? null : recomputing ? recomputingText : stale ? recomputeText : total === null ? '核定赔付' : total === 0n ? '核定为不赔' : `核定赔付 ${show(total)}`}
      onSubmit={send}
      onClose={sheet.onClose}
    >
      <p className="type-body text-idpxyz-text">{`${goodsName(row.claim.target, numberOf)} · ${sheet.names.customer(row.claim.customer)}`}</p>
      {held ? (
        <Note>{held}</Note>
      ) : (
        <>
          {established && computation ? <CompensationSteps computation={computation} /> : null}
          {established ? compensationBlockTexts(standing).map((text) => <Note key={text}>{text}</Note>) : null}
          {established && referenceSteps(standing).length ? <StepRows steps={referenceSteps(standing)} /> : null}
          {established && row.claim.conclusion === 'PARTIALLY_ESTABLISHED' ? <Note>{`责任只部分成立，系统没有替你打折：${asksLoss ? '把货损改成我方要担的那一部分' : '按我方要担的那一部分改下面的金额'}，写明依据。`}</Note> : null}
          {asksLoss ? <LossField loss={loss} declared={declaredValue} issue={issues.loss} /> : null}
          {stale ? <Note>{notRecomputed}</Note> : null}
          {established ? (
            <div className="grid grid-cols-2 gap-3">
              <AmountSlot label={`赔货值（${currency}）`} value={goodsText} issue={shown.goods} onChange={(goods) => edit({ goods })} />
              <AmountSlot label={`退运费（${currency}）`} value={freightText} issue={shown.freight} onChange={(freight) => edit({ freight })} />
            </div>
          ) : (
            <p className="type-body text-idpxyz-text">{`${claim.liability === 'UNDETERMINABLE' ? '责任认定不了' : '责任不成立'}，这一项核定为不赔。`}</p>
          )}
          {established ? <Method value={draft.method} issue={shown.method} onChange={(method) => edit({ method })} /> : null}
          {entry === null || given === 0n ? null : entry < 0n ? (
            <Note>{`先前已经给出去 ${show(given)}，改定之后少了：差的 ${show(-entry)} 会记进客户的下一张对账单，由客户付回来。`}</Note>
          ) : (
            <p className="type-body text-idpxyz-text">{`先前已经给出去 ${show(given)}，${entry === 0n ? '这次不再给也不收回。' : `这次再给 ${show(entry)}。`}`}</p>
          )}
          <Reason ask={reasonAsk} spare="照规则算的，可以不写" value={draft.reason} issue={shown.reason} onChange={(reason) => edit({ reason })} />
          {shown.scale ? <Note>{shown.scale}</Note> : null}
        </>
      )}
    </FormFrame>
  );
}

// ── 向责任方要多少 ──

export function ValueForm({ id, ...sheet }: OwnForm & { id: string }) {
  useRefdataNames();
  const { rows, wait } = useRows([id], ([one]) => loadValuable(one), '这一项追偿');
  return rows?.length ? (
    <ValueBody {...sheet} row={rows[0]} />
  ) : (
    <Loading icon={Calculator} title="核定应追偿金额" onClose={sheet.onClose}>
      {wait}
    </Loading>
  );
}
type Valuable = NonNullable<Extract<Awaited<ReturnType<typeof loadValuable>>, { kind: 'outcome' }>['body'][number]>;
function ValueBody({ row, ...sheet }: OwnForm & { row: Valuable }) {
  const { matter } = row;
  const words = useClaimWords();
  const numberOf = useParcelNumbers([matter.parcel]);
  const { body, stale, recomputing, ask, askAgain } = useAsk<{ standing: Valuable['standing']; lossRefusal?: string }>({ standing: row.standing });
  const { standing, lossRefusal } = body;
  const { computation, declaredValue, decisions, paidToCustomer, hold } = standing;
  const { draft, touched, put } = useTouched(() => ({ currency: row.standing.currency ?? '', goods: null as string | null, freight: null as string | null, reason: '' }));
  const { currency } = draft;
  const basis = computation?.terms?.basis;
  const asksLoss = basis !== undefined && basis !== noGoodsValue;
  const write = useJobs(sheet, touched.current);
  const lost = useLost();
  const loss = useEnteredLoss(declaredValue, computation?.terms?.currency ?? currency, (next) => {
    write.edited();
    put({});
    ask(() => readRecoveryAmount(matter.matterId, currency, next));
  });
  // 刚换了币种、还没重算回来：屏上那份算的还是旧币种，两格先空着。
  const current = standing.currency === currency ? computation : undefined;
  const goodsText = draft.goods ?? majorInputOf(current?.goodsMinor, currency);
  const freightText = draft.freight ?? majorInputOf(current?.freightMinor, currency);
  const goods = minorFromInput(goodsText, currency);
  const freight = minorFromInput(freightText, currency);
  const total = goods === null || freight === null ? null : goods + freight;
  const reasonAsk = compensationReasonAsk(standing, goods, freight);
  const references = [...referenceSteps(standing, supplierVoice), ...(paidToCustomer ? [{ label: '核定赔给客户的', value: formatMoney(paidToCustomer.amountMinor, paidToCustomer.currency), note: '只供参照' }] : [])];
  const held = hold && hold !== currencyRequiredHold ? recoveryAmountHoldText(hold) : '';
  const issues = {
    currency: currency ? (currencyMinorScale(currency) === undefined ? '币种的小数位还没读到，过几秒再按' : undefined) : '选向对方要哪种币',
    loss: !asksLoss ? undefined : loss.unreadable ? unreadableLossText : lossRefusal ? recoveryLossRefusalText(lossRefusal) : undefined,
    goods: amountIssue(goods, '填追多少货值；不追的填 0') ?? (total === 0n ? '两格都是 0，没有要追的。不追的，在这一项上按「不追了」' : undefined),
    freight: amountIssue(freight, '填追多少运费；不追的填 0'),
    reason: reasonAsk === null ? undefined : need(draft.reason, '写依据'),
  };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<typeof draft>) => (write.edited(), put(next));
  const pickCurrency = (next: string) => {
    if (next === currency) return;
    edit({ currency: next, goods: null, freight: null });
    if (next) ask(() => readRecoveryAmount(matter.matterId, next, loss.money));
  };
  const send = () => {
    if (stale && !recomputing) return askAgain();
    if (recomputing || goods === null || freight === null) return recomputing ? undefined : void write.write(true, []);
    void write.write(wrongIn(issues), [recoveryAmountJob({ matter: matter.matterId, priorDecisions: decisions.length, currency, loss: (asksLoss ? loss.money : undefined) ?? null, goodsMinor: goods.toString(), freightMinor: freight.toString(), reason: draft.reason.trim() }, lost)]);
  };
  const party = sheet.names.parties.get(matter.counterparty) ?? matter.counterparty;
  return (
    <FormFrame icon={Calculator} title={decisions.length ? '改定应追偿金额' : '核定应追偿金额'} intro={`向${party}要多少，索赔函上写这个数`} write={{ ...write, doing: '正在核定…' }} submit={held ? null : recomputing ? recomputingText : stale ? recomputeText : total ? `核定应追偿 ${formatMoney(total.toString(), currency)}` : '核定应追偿'} onSubmit={send} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">{`${goodsName(matter.parcel, numberOf)} · ${words.kind(matter.kind)}`}</p>
      {held ? (
        <Note>{held}</Note>
      ) : (
        <>
          <Slot label="向对方要哪种币" must as="div" issue={shown.currency}>
            <span className="block" data-wrong={shown.currency ? '' : undefined}>
              <EnabledCurrencyPicker value={currency} ariaLabel="向对方要哪种币" onChange={pickCurrency} />
            </span>
            <Hint>照协议、或它给我方开账的币种；选错了，对方认可的数就对不上</Hint>
          </Slot>
          {current ? <CompensationSteps computation={current} voice={supplierVoice} /> : null}
          {recoveryBlockTexts(standing).map((text) => (
            <Note key={text}>{text}</Note>
          ))}
          {references.length ? <StepRows steps={references} /> : null}
          {asksLoss ? <LossField loss={loss} declared={declaredValue} issue={issues.loss} /> : null}
          {stale ? <Note>{notRecomputed}</Note> : null}
          {currency ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <AmountSlot label={`追货值（${currency}）`} value={goodsText} issue={shown.goods} onChange={(goods) => edit({ goods })} />
                <AmountSlot label={`追运费（${currency}）`} value={freightText} issue={shown.freight} onChange={(freight) => edit({ freight })} />
              </div>
              <Reason ask={reasonAsk} spare="照协议算的，可以不写" value={draft.reason} issue={shown.reason} onChange={(reason) => edit({ reason })} />
            </>
          ) : null}
        </>
      )}
    </FormFrame>
  );
}
