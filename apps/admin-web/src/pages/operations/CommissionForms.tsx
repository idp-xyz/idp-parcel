import { useEffect, useMemo, useState } from 'react';
import { CircleSlash, ClipboardList, FileStack, MessageSquareReply, RotateCcw } from 'lucide-react';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { everyPage } from '../customs/every-page';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import { listSupplierAgreements, type SupplierAgreementRecord } from '../party/api';
import { chargeConditionsText } from '../party/charge-conditions';
import { inputClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Slot } from '../party/PublicationRun';
import { MomentField, momentIssue, ReadAgain, useOnce } from '../shipment-request/label-fields';
import { Line, Note, Pick, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { goodsNumberReaders } from './handover-goods';
import { HandoverGoodsTools } from './HandoverGoodsTools';
import type { BookingRequestRecord } from './records-api';
import { currentAgreementVersion, type WorkbenchCommission, type WorkbenchOccurrence } from './transport-commissions';
import { agreementValue, answerIssues, answerJob, commissionIssues, commissionJob, reviseJob, recostJob, voidCostJob, type AnswerDraft, type CommissionDraft, type RevisionDraft } from './transport-draft';
import { agreementText, amountText, bookingAnswers, commissionNo } from './transport-queues';
import { bookingNo } from './TransportTables';
import type { TransportNames } from './use-transport-names';

// 委托与订舱的几张表单：登委托、换协议版本、一笔成本作废或重算、登承运商对订舱的答复。

type OwnForm = SheetForm & { names: TransportNames };
const newId = () => generateReadableId('').slice(1);
const loadAgreements = () =>
  everyPage(
    (after) => listSupplierAgreements({ pageSize: 200 }, after),
    (body) => body.agreements,
  );
/** 此刻可用的供应商协议：正文登齐了、没被后一版顶掉、生效着的。 */
const usable = (agreement: SupplierAgreementRecord) => agreement.contentRegistered && !agreement.successorVersion && agreement.status === 'EFFECTIVE';
const agreementOption = (agreement: SupplierAgreementRecord) => ({ value: agreementValue(agreement.objectId, agreement.version), first: `${agreement.objectId} ${agreement.version}`, second: chargeConditionsText(agreement.chargeConditions) });
const coversTransport = (agreement: SupplierAgreementRecord | undefined) => !!agreement?.chargeConditions?.some(({ reason }) => reason === 'ACTUAL_FULFILLMENT');

/** 委托它做什么；领域不限定词，照行业里常说的几样，另外的自己写。 */
const roles = [
  { value: '干线或接驳', label: '干线或接驳' },
  { value: '末端派送', label: '末端派送' },
  { value: '上门揽收', label: '上门揽收' },
] as const;
const otherRole = '';

export type CommissionSeed = Partial<Pick<CommissionDraft, 'provider' | 'numbers' | 'role' | 'at'>> & { /** 是为哪一段补的：发出时间要早于它。 */ before?: string };
export function CommissionForm({ seed, names, ...sheet }: OwnForm & { seed: CommissionSeed }) {
  const { before, ...filled } = seed;
  const [draft, setDraft] = useState<CommissionDraft>(() => ({ id: newId(), provider: '', agreement: '', numbers: '', role: '', conditions: '', liability: '', at: '', ...filled }));
  const [other, setOther] = useState(false);
  const agreements = useOnce(loadAgreements);
  const write = useShipmentWrite({ unsaved: !!(draft.conditions || draft.liability || draft.role !== (filled.role ?? '') || draft.numbers !== (filled.numbers ?? '') || draft.provider !== (filled.provider ?? '')), domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const put = (next: Partial<CommissionDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...next }));
  };
  const offers = (agreements.body ?? []).filter(usable);
  const mine = offers.filter((agreement) => agreement.supplier === draft.provider);
  /** 只有一份协议的，定了承运商就带上。 */
  const onlyOf = (provider: string) => {
    const [only, ...more] = offers.filter((agreement) => agreement.supplier === provider);
    return only && !more.length ? agreementValue(only.objectId, only.version) : '';
  };
  // 承运商是带过来的：协议读回来以后补上，人已经选过的不动。
  useEffect(() => {
    if (agreements.body) setDraft((now) => (now.agreement ? now : { ...now, agreement: onlyOf(now.provider) }));
  }, [agreements.body]);
  const suppliers = useMemo(() => [...new Set(offers.flatMap(({ supplier }) => supplier ?? []))].map((value) => ({ value, label: names.who(value) })).sort((a, b) => a.label.localeCompare(b.label, 'zh')), [agreements.body, names]);
  const chosen = mine.find((agreement) => agreementValue(agreement.objectId, agreement.version) === draft.agreement);
  const issues = commissionIssues(draft);
  const shown = write.tried ? issues : {};
  const late = momentIssue(draft.at, Date.now()) ?? (before && Date.parse(draft.at || new Date().toISOString()) > Date.parse(before) ? `要早于货开始运的时间，${formatInstant(before)}` : undefined);
  return (
    <FormFrame
      icon={ClipboardList}
      title="登委托"
      intro="把货委托给承运商运"
      write={{ ...write, doing: write.doing || '正在登…' }}
      submit="登委托"
      onSubmit={() => void write.write(Object.keys(issues).length > 0 || !!late, [commissionJob(draft, goodsNumberReaders)])}
      onClose={sheet.onClose}
    >
      {agreements.failed ? <ReadAgain what="供应商协议" retry={agreements.retry} /> : null}
      <Slot label="委托给哪一家" must as="div" issue={shown.provider}>
        <span className="block" data-wrong={shown.provider ? '' : undefined}>
          <SearchableSelect options={suppliers} value={draft.provider} ariaLabel="委托给哪一家" emptyLabel="选承运商" onChange={(provider) => put({ provider, agreement: onlyOf(provider) })} />
        </span>
      </Slot>
      {agreements.body && !suppliers.length ? <Note>还没有生效的供应商协议。先到「供应商与采购」给承运商登协议、发布生效，再来登委托。</Note> : null}
      {draft.provider && agreements.body && !mine.length ? (
        <Note>{`和 ${names.who(draft.provider)} 还没有生效的供应商协议，先登协议再委托。`}</Note>
      ) : mine.length ? (
        <Pick label="照哪份协议" options={mine.map(agreementOption)} chosen={draft.agreement ? [draft.agreement] : []} issue={shown.agreement} onChange={([agreement]) => put({ agreement })} />
      ) : null}
      {chosen && !coversTransport(chosen) ? <Note>这一版协议没写运完怎么收费，照它运完了算不出供应商成本。</Note> : null}
      <Slot label="它做什么" must as="div" issue={shown.role}>
        <Choice label="它做什么" options={[...roles, { value: otherRole, label: '别的' }]} value={other ? otherRole : draft.role || 'unset'} wrong={!!shown.role} onChange={(role) => (setOther(role === otherRole), put({ role }))} />
        {other ? <input aria-label="写它做什么" className={inputClass + ' mt-2'} placeholder="写它做什么" value={draft.role} onChange={(event) => put({ role: event.target.value })} /> : null}
      </Slot>
      <Slot label="委托它运的货" must as="div" issue={shown.numbers}>
        <textarea
          rows={4}
          aria-label="委托它运的货"
          className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ') + ' font-mono'}
          placeholder="运单号、包裹号、客户件号或袋子编号，一行一个，也可以贴一串"
          value={draft.numbers}
          data-wrong={shown.numbers ? '' : undefined}
          onChange={(event) => put({ numbers: event.target.value })}
        />
        <HandoverGoodsTools value={draft.numbers} onChange={(numbers) => put({ numbers })} />
      </Slot>
      <Line label="运输条件" value={draft.conditions} placeholder="如：常温，不能压，三天内送到" issue={shown.conditions} onChange={(conditions) => put({ conditions })} />
      <Line label="货损怎么赔" value={draft.liability} placeholder="如：照协议第 8 条，丢失按申报价值" issue={shown.liability} onChange={(liability) => put({ liability })} />
      <MomentField label="发出委托的时间" value={draft.at} issue={late} hint={before ? `要早于货开始运的时间，${formatInstant(before)}` : '空着就按现在；货已经运了的，填当时发出的时间'} onChange={(at) => put({ at })} />
    </FormFrame>
  );
}

const Slip = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <Slot label="凭哪份单据">
    <input className={inputClass} placeholder="审批单、邮件或者纪要的编号，没有就空着" value={value} onChange={(event) => onChange(event.target.value)} />
  </Slot>
);
/** 委托换到同一份协议的另一版：价格改了、写漏了的，从某个时候起照新的一版算。 */
export function ReviseForm({ commission, names, ...sheet }: OwnForm & { commission: WorkbenchCommission }) {
  const [draft, setDraft] = useState<RevisionDraft>(() => ({ id: newId(), agreement: '', from: commission.submittedAt, slip: '' }));
  const agreements = useOnce(loadAgreements);
  const write = useShipmentWrite({ unsaved: !!draft.agreement, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const put = (next: Partial<RevisionDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...next }));
  };
  const now = currentAgreementVersion(commission);
  const versions = (agreements.body ?? []).filter((agreement) => agreement.contentRegistered && agreement.objectId === commission.agreementObject && agreement.version !== now && agreement.status === 'EFFECTIVE');
  const none = !!agreements.body && !versions.length;
  const chosen = versions.find((agreement) => agreementValue(agreement.objectId, agreement.version) === draft.agreement);
  const early = draft.from && Date.parse(draft.from) < Date.parse(commission.submittedAt) ? `不能早于委托发出的时间，${formatInstant(commission.submittedAt)}` : undefined;
  return (
    <FormFrame icon={FileStack} title="换协议版本" intro={`${commissionNo(commission)} · ${names.who(commission.provider)}`} write={{ ...write, doing: write.doing || '正在换…' }} submit={none ? null : '换到这一版'} onSubmit={() => void write.write(!draft.agreement || !!early, [reviseJob(commission.commission, draft)])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">{`现在照的是 ${agreementText(commission)}。`}</p>
      {agreements.failed ? <ReadAgain what="供应商协议" retry={agreements.retry} /> : null}
      {none ? (
        <Note>这份协议没有别的可用版本。先到「供应商与采购」给它出新的一版、发布生效，再来换。要换别的协议，另外登一份委托。</Note>
      ) : versions.length ? (
        <Pick label="换到哪一版" options={versions.map(agreementOption)} chosen={draft.agreement ? [draft.agreement] : []} issue={write.tried && !draft.agreement ? '选一版' : undefined} onChange={([agreement]) => put({ agreement })} />
      ) : null}
      {chosen && !coversTransport(chosen) ? <Note>这一版也没写运完怎么收费，换过去照样算不出供应商成本。</Note> : null}
      {none ? null : (
        <>
          <MomentField label="从什么时候起照新的一版" value={draft.from} issue={early} hint="货已经运了、要补算成本的，得早于货开始运的时间；先带的是委托发出的时间" onChange={(from) => put({ from })} />
          <Slip value={draft.slip} onChange={(slip) => put({ slip })} />
        </>
      )}
    </FormFrame>
  );
}

export function VoidCostForm({ segment: _segment, head, names: _names, ...sheet }: OwnForm & { segment: string; head: WorkbenchOccurrence }) {
  const [id] = useState(newId);
  const [slip, setSlip] = useState('');
  const write = useShipmentWrite({ unsaved: !!slip, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  return (
    <FormFrame icon={CircleSlash} title="作废这一笔成本" intro={`${head.objects.length} 件 · 照 ${head.agreement} 算的`} write={{ ...write, doing: write.doing || '正在作废…' }} submit="作废" onSubmit={() => void write.write(false, [voidCostJob(head, slip, id)])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">算错了的才作废。结算那边的供应商预期成本跟着冲掉；作废以后系统不会自己再算，要照现在的协议重算的，回来按“重算”。</p>
      <Slip value={slip} onChange={(value) => (write.edited(), setSlip(value))} />
    </FormFrame>
  );
}
export function RecostForm({ segment, head, names: _names, ...sheet }: OwnForm & { segment: string; head: WorkbenchOccurrence }) {
  const write = useShipmentWrite({ unsaved: false, domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  return (
    <FormFrame icon={RotateCcw} title="重算这一笔成本" intro={`${head.objects.length} 件`} write={{ ...write, doing: write.doing || '正在算…' }} submit="重算" onSubmit={() => void write.write(false, [recostJob(segment, head)])} onClose={sheet.onClose}>
      <p className="type-body text-idpxyz-text">照委托现在用的那一版协议，把这几件货再算一次供应商成本。协议有问题的，先给委托换一版再算。</p>
    </FormFrame>
  );
}

// ── 订舱 ──

export function AnswerForm({ row, names: _names, ...sheet }: OwnForm & { row: BookingRequestRecord }) {
  const [draft, setDraft] = useState<AnswerDraft>(() => ({ id: newId(), outcome: '', quantity: '', why: '', at: '', slip: '' }));
  const write = useShipmentWrite({ unsaved: !!(draft.outcome || draft.slip), domain: 'operations', onDirty: sheet.onDirty, onDone: sheet.onDone });
  const put = (next: Partial<AnswerDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...next }));
  };
  const issues = answerIssues(draft);
  const over = draft.outcome === 'ACCEPTED' && Number(draft.quantity) > row.quantity ? `不能多过订的 ${amountText(row.quantity, row.unit)}` : undefined;
  const shown = write.tried ? issues : {};
  const late = momentIssue(draft.at, Date.now()) ?? (draft.at && Date.parse(draft.at) < Date.parse(row.requestedAt) ? '不能早于订舱的时间' : undefined);
  return (
    <FormFrame icon={MessageSquareReply} title="登承运商的答复" intro={`${bookingNo(row)} · 订 ${amountText(row.quantity, row.unit)}`} write={{ ...write, doing: write.doing || '正在登…' }} submit="登答复" onSubmit={() => void write.write(Object.keys(issues).length > 0 || !!over || !!late, [answerJob(row.booking, draft)])} onClose={sheet.onClose}>
      <Slot label="承运商怎么答的" must as="div" issue={shown.outcome}>
        <Choice label="承运商怎么答的" options={bookingAnswers} value={draft.outcome as (typeof bookingAnswers)[number]['value']} wrong={!!shown.outcome} onChange={(outcome) => put({ outcome, ...(outcome === 'ACCEPTED' && !draft.quantity ? { quantity: String(row.quantity) } : {}) })} />
      </Slot>
      {draft.outcome === 'ACCEPTED' ? (
        <Line label="订到多少" value={draft.quantity} issue={over ?? shown.quantity} onChange={(quantity) => put({ quantity })} />
      ) : draft.outcome ? (
        <Line label="承运商怎么说的" value={draft.why} placeholder="如：这一班满了，候补第 3 位" issue={shown.why} onChange={(why) => put({ why })} />
      ) : null}
      <Line label="凭哪封邮件或者哪次通话" value={draft.slip} placeholder="如：7 月 3 日邮件，RE: BK2207" issue={shown.slip} hint="登的人不能再登这一笔的订舱费，要换一个人" onChange={(slip) => put({ slip })} />
      <MomentField label="答复的时间" value={draft.at} issue={late} onChange={(at) => put({ at })} />
    </FormFrame>
  );
}
