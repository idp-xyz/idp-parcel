import { useRef, useState } from 'react';
import { Coins, Undo2 } from 'lucide-react';
import { InstantInput } from '../../components/guided-form/InstantInput';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { useAnswer } from '../../query/answers';
import { serverNow } from '../../query/server-clock';
import { AmountSlot, Spare } from '../claims/claim-fields';
import { need, wrongIn } from '../claims/claim-issues';
import { listCustomsCases } from '../customs/api';
import { useBrokerAgreements } from '../customs/use-broker-agreements';
import { goodsNames } from '../exceptions/exception-words';
import { feeItemHash } from '../fee-items/fee-items-address';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import type { TransportNames } from '../operations/use-transport-names';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { currencyMinorScale } from '../refdata-names';
import { formatMoney } from '../settlement/money';
import { feeItemLabel } from '../settlement/ops-refs';
import { rowsOfRegister } from '../settlement/parameters';
import {
  adjustmentDraftProblems,
  adjustmentKinds,
  adjustmentPayloadOf,
  CUSTOMS_FEE,
  customsFeeItemOf,
  draftTotalText,
  emptyAdjustmentDraft,
  isCarrierAdjustment,
  kindChanged,
  MEASUREMENT_CORRECTION,
  parcelsIn,
  SERVICE_FEE,
  sharedWithoutRule,
  SURCHARGE,
  type CostScope,
  type SupplierCostAdjustmentDraft,
} from '../settlement/supplier-cost-adjustments';
import { ReadAgain, useOnce } from '../shipment-request/label-fields';
import { area, Known, Loading, PickOne, Reading, useTouched } from '../shipment-request/sheet-parts';
import { Line, Note, Pick, useShipmentWrite, Words, type SheetForm } from '../shipment-request/shipment-fields';
import { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { useSettledKeyword } from '../use-catalogue-cursor';
import { CurrencyPick, feeItemsOf, SupplierPick, useCurrencies, useParameterRows } from './supplier-bill-fields';
import { goodsOfNumbers, loadCost } from './supplier-bills-books';
import { manualJob, withdrawJob } from './supplier-bills-run';
import { supplierName } from './SupplierBillsTables';
import { costName, costReason } from './supplier-bills-words';

// 人工登记一笔供应商成本、把登错的撤下。系统照协议算不出来、却真要付的钱在这里登，收到账单时才对得上。

type ManualProps = SheetForm & { names: TransportNames };

const howSaid: Readonly<Record<string, string>> = { [SERVICE_FEE]: '例如：11 月仓租，照合同包月', [CUSTOMS_FEE]: '例如：一票一次，照报关行账单', [SURCHARGE]: '例如：住宅附加费，照承运商费率表', [MEASUREMENT_CORRECTION]: '例如：复称 1.8 kg，按 2 kg 档计' };
const scopes: readonly { value: CostScope; label: string }[] = [
  { value: 'PARCELS', label: '指定的几件货' },
  { value: 'DECLARATION', label: '一个报关批次' },
  { value: 'NONE', label: '不分到货上' },
];
const scopeHints: Readonly<Record<CostScope, string>> = { PARCELS: '算进这几件货的毛利', DECLARATION: '由这一批的各件分摊', NONE: '整月仓租这类，只供核对账单' };

/** 写的几个号各是哪件货；一个运单号带出这一票的各件。 */
function useGoodsOf(text: string) {
  const term = useSettledKeyword(text).trim();
  const numbers = parcelsIn(term);
  const { answer, retry } = useAnswer(
    ['shipment-request', 'goods-of-numbers', term],
    async () => {
      const goods = await goodsOfNumbers(numbers);
      return goods ? { kind: 'outcome' as const, status: 200, body: goods } : { kind: 'noAnswer' as const, status: 503, code: '' };
    },
    { enabled: numbers.length > 0 },
  );
  const current = text.trim() === term ? answer : null;
  const goods = current?.kind === 'outcome' ? current.body : null;
  return {
    reading: text.trim() !== '' && !current,
    failed: !!current && current.kind !== 'outcome',
    retry,
    parcels: [...new Set(numbers.flatMap((number) => goods?.get(number.toUpperCase()) ?? []))],
    unknown: goods ? numbers.filter((number) => !goods.has(number.toUpperCase())) : [],
  };
}

export function ManualCostForm({ declaration, names, ...sheet }: ManualProps & { /** 从报关批次指过来时带着的那一批。 */ declaration: string }) {
  const parameters = useParameterRows();
  const currencies = useCurrencies();
  const agreements = useBrokerAgreements();
  const cases = useAnswer(['customs', 'cases', 'recent-units'], () => listCustomsCases({ pageSize: 200 })).answer;
  const units = cases?.kind === 'outcome' ? cases.body.cases.flatMap((each) => each.units) : [];
  const { draft: typed, touched, put } = useTouched<SupplierCostAdjustmentDraft>(() => {
    const blank = emptyAdjustmentDraft(generateReadableId('COST', serverNow()));
    return declaration ? { ...blank, kind: CUSTOMS_FEE, scope: 'DECLARATION', declaration } : blank;
  });
  const write = useShipmentWrite({ unsaved: touched.current, unit: '笔', domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const goods = useGoodsOf(typed.scope === 'PARCELS' ? typed.parcels : '');
  const unit = units.find((each) => each.unit === typed.declaration.trim());
  // 报关费付给写着替这一批报关的那家，记在报关那一项费用上；人另选的照人选的。
  const customs = typed.kind === CUSTOMS_FEE;
  const broker = unit?.handling?.agreement ? agreements?.find(({ agreement }) => agreement === unit.handling?.agreement)?.supplierId : undefined;
  const draft: SupplierCostAdjustmentDraft = {
    ...typed,
    supplier: typed.supplier || (customs ? (broker ?? '') : ''),
    feeItem: typed.feeItem || (customs ? customsFeeItemOf(parameters ?? []) : ''),
    currency: typed.currency || (currencies.options.length === 1 ? currencies.options[0].value : ''),
    parcels: goods.parcels.join(' '),
  };
  const carrier = isCarrierAdjustment(draft.kind);
  const scale = currencyMinorScale(draft.currency);
  const problems = adjustmentDraftProblems(draft, scale, serverNow());
  const found = goods.parcels.length;
  const parcelsIssue =
    draft.scope !== 'PARCELS' ? undefined : !typed.parcels.trim() ? '写运单号或包裹号' : goods.reading ? '正在认号，等一下' : goods.failed ? '号这次没有认成' : goods.unknown.length ? `这几个号没认出来：${goods.unknown.slice(0, 5).join('、')}` : carrier && found > 1 ? `这一票有 ${found} 件，写这一件的包裹号` : problems.parcels;
  const issues = { ...problems, parcels: parcelsIssue, ...(problems.unitPrice?.includes('直接填金额') ? { unitPrice: '乘出来不是整分，改成直接填金额' } : {}) };
  const shown = write.tried ? issues : ({} as Partial<typeof issues>);
  const edit = (next: Partial<SupplierCostAdjustmentDraft>) => (write.edited(), put(next));
  const members = draft.scope === 'PARCELS' ? found : draft.scope === 'DECLARATION' ? (unit?.members.length ?? 0) : 0;
  const ruled = parameters ? new Set(rowsOfRegister([...parameters], 'allocation-fee-item-rule').map(({ fields }) => fields.fee_item ?? '')) : null;
  const total = draftTotalText(draft, scale);
  const feeItems = feeItemsOf(parameters);
  const send = () => void write.write(wrongIn(issues), wrongIn(issues) || scale === undefined ? [] : [manualJob(adjustmentPayloadOf(draft, scale))]);
  return (
    <FormFrame icon={Coins} title="登记一笔成本" intro="系统照协议算不出来、又真要付给供应商的钱" write={write} submit="登记" onSubmit={send} onClose={sheet.onClose}>
      <Pick label="是哪一种" options={adjustmentKinds.map(({ value, label, hint }) => ({ value, first: label, second: hint }))} chosen={[draft.kind]} onChange={([kind]) => edit(kindChanged(typed, kind))} />
      {draft.kind === SERVICE_FEE ? (
        <Slot label="算在哪里" must as="div">
          <Choice label="算在哪里" options={scopes} value={draft.scope} onChange={(scope) => edit({ scope })} />
          <Hint>{scopeHints[draft.scope]}</Hint>
        </Slot>
      ) : null}
      {draft.scope === 'PARCELS' ? (
        <>
          <Slot label={carrier ? '哪件货' : '哪几件货'} must issue={shown.parcels}>
            {carrier ? (
              <input className={inputClass + ' font-mono'} placeholder="运单号、包裹号或承运商单号" value={typed.parcels} data-wrong={shown.parcels ? '' : undefined} onChange={(event) => edit({ parcels: event.target.value })} />
            ) : (
              <textarea rows={3} className={area + ' font-mono'} placeholder="运单号或包裹号，一行一个，或者用逗号隔开" value={typed.parcels} data-wrong={shown.parcels ? '' : undefined} onChange={(event) => edit({ parcels: event.target.value })} />
            )}
            <Hint>{goods.reading ? '正在认这几个号…' : goods.unknown.length ? `认出 ${found} 件；没认出来的：${goods.unknown.slice(0, 5).join('、')}${goods.unknown.length > 5 ? ' 等' : ''}` : found ? `认出 ${found} 件` : carrier ? '一票有几件的，写那一件的包裹号' : '写运单号的，这一票的各件都算上'}</Hint>
          </Slot>
          {goods.failed ? <ReadAgain what="这几个号是哪几件货" retry={goods.retry} /> : null}
        </>
      ) : null}
      {draft.scope === 'DECLARATION' ? (
        <Known
          label="报关批次"
          value={typed.declaration}
          known={units.map(({ unit: each }) => each)}
          nameOf={(each) => {
            const one = units.find(({ unit: name }) => name === each);
            return one ? `${one.members.length} 件，${formatInstant(one.formedAt, { precision: 'minute' })}` : each;
          }}
          issue={shown.declaration}
          hint={unit ? `这一批 ${unit.members.length} 件` : typed.declaration.trim() ? '最近的批次里没有这个号，登的时候会核对它在不在' : undefined}
          onChange={(next) => edit({ declaration: next })}
        />
      ) : null}
      <SupplierPick value={draft.supplier} parties={names.parties} issue={shown.supplier} hint={customs && broker && draft.supplier === broker ? '这一批写的是由这家报关' : undefined} onChange={(supplier) => edit({ supplier })} />
      <PickOne label="费用项目" options={feeItems} value={draft.feeItem} issue={shown.feeItem} empty="选一项" hint={parameters && !feeItems.length ? '还没有费用项目，先到「费用项目」里登' : undefined} onChange={(feeItem) => edit({ feeItem })} />
      {sharedWithoutRule(members, draft.feeItem, ruled) ? (
        <Note>
          {`这一笔由 ${members} 件分摊，「${feeItemLabel(draft.feeItem)}」还没定怎么分到各件：照样登得上，这几件的毛利要等定了`}
          <a className={linkClass} href={feeItemHash(draft.feeItem)}>
            去定怎么分
          </a>
          才算得出来。
        </Note>
      ) : null}
      {carrier ? null : (
        <Slot label="几时发生的" must as="div" issue={shown.incurredAt}>
          <span role="group" aria-label="几时发生的" className="block" data-wrong={shown.incurredAt ? '' : undefined}>
            <InstantInput value={typed.incurredAt} onChange={(incurredAt) => edit({ incurredAt })} reportIncomplete />
          </span>
          {draft.scope === 'NONE' ? <Hint>整月的费用填那个月的最后一天</Hint> : null}
        </Slot>
      )}
      <CurrencyPick value={draft.currency} options={currencies.options} issue={shown.currency} hint={currencies.hint} onChange={(currency) => edit({ currency })} />
      {carrier ? null : (
        <Slot label="怎么算" must as="div">
          <Choice
            label="怎么算"
            options={[
              { value: 'AMOUNT', label: '直接填金额' },
              { value: 'UNIT_PRICE', label: '数量乘单价' },
            ]}
            value={draft.pricing}
            onChange={(pricing) => edit({ pricing })}
          />
        </Slot>
      )}
      {draft.pricing === 'AMOUNT' ? (
        <>
          <AmountSlot label="多少钱" value={typed.amount} issue={shown.amount} onChange={(amount) => edit({ amount })} />
          <Line label={carrier ? '承运商给的理由' : '怎么算出来的'} value={typed.note} issue={shown.note} placeholder={howSaid[draft.kind]} onChange={(note) => edit({ note })} />
        </>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2.5">
            <AmountSlot label="数量" value={typed.quantity} issue={shown.quantity} onChange={(quantity) => edit({ quantity })} />
            <Line label="单位" value={typed.unit} issue={shown.unit} placeholder="板、小时、票" onChange={(next) => edit({ unit: next })} />
            <AmountSlot label="单价" value={typed.unitPrice} issue={shown.unitPrice} onChange={(unitPrice) => edit({ unitPrice })} />
          </div>
          {total ? <p className="type-body text-idpxyz-textBright">{total}</p> : null}
          <Spare label="补充说明" value={typed.note} onChange={(note) => edit({ note })} />
        </>
      )}
      <Line label="凭哪份单据" value={typed.original} issue={shown.original} hint="账单号、作业单号、通知编号，或者原件放在哪" onChange={(original) => edit({ original })} />
    </FormFrame>
  );
}

export function WithdrawCostForm({ version, names, ...sheet }: ManualProps & { version: string }) {
  const { body: cost, gone, failed, retry } = useOnce(() => loadCost(version));
  const [reason, setReason] = useState('');
  const changed = useRef(false);
  const write = useShipmentWrite({ unsaved: changed.current, unit: '笔', domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const parcels = cost?.parcels.slice(0, 1) ?? [];
  const nameOf = goodsNames(parcels, useParcelNumbers(parcels));
  if (!cost)
    return (
      <Loading icon={Undo2} title="撤下成本" onClose={sheet.onClose}>
        {failed ? <ReadAgain what="这笔成本" retry={retry} /> : gone ? <p className="type-body text-idpxyz-text">没有这笔成本。</p> : <Reading />}
      </Loading>
    );
  const issue = need(reason, '写为什么撤下');
  const billed = cost.progress === 'ON_BILL';
  return (
    <FormFrame icon={Undo2} title="撤下成本" intro="登错了，或者供应商不收了；记录留着，要改就撤下再登一笔" write={{ ...write, doing: '正在撤下…' }} submit="撤下" onSubmit={() => void write.write(!!issue, [withdrawJob(version, reason)])} onClose={sheet.onClose}>
      <p className="break-words type-body text-idpxyz-text">{`${supplierName(cost.supplier, names)}，${costName(cost, nameOf)}，${costReason(cost)} ${formatMoney(cost.amount, cost.currency)}`}</p>
      {billed ? <Note>{`它已经在账单 ${cost.bills.map(({ supplierBillNumber, claim }) => supplierBillNumber ?? claim).join('、')} 上：撤下以后，那一行不能再通过。`}</Note> : null}
      <Words
        label="为什么撤下"
        value={reason}
        issue={write.tried ? issue : undefined}
        placeholder="例如：登重了"
        onChange={(next) => {
          changed.current = true;
          write.edited();
          setReason(next);
        }}
      />
    </FormFrame>
  );
}
