import { useState } from 'react';
import { Handshake } from 'lucide-react';
import { generateReadableId } from '../../components/guided-form/guided-forms';
import { useAnswer } from '../../query/answers';
import { formatInstant } from '../moment';
import { Choice, FormFrame } from '../network/network-fields';
import { inputClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { MomentField, momentIssue } from '../shipment-request/label-fields';
import { Line, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import { goodsNumberReaders } from './handover-goods';
import { HandoverGoodsTools } from './HandoverGoodsTools';
import { NodePick } from './node-ops-parts';
import { listSegmentRecords, segmentConditions } from './segment-records';
import { handoverIssues, handoverJob, isNode, sideId, usualRule, type HandoverDraft, type Verdict } from './transport-draft';
import { carrierOf, serviceWord } from './transport-queues';
import type { TransportNames } from './use-transport-names';

// 照一张交接单登一次交接。

const verdicts: readonly { value: Verdict; label: string }[] = [
  { value: 'HANDED_OVER', label: '都交接了' },
  { value: 'REFUSED', label: '对方拒收' },
  { value: 'PENDING_CONFIRMATION', label: '对不上' },
];
/** 交给承运商做什么；揽收走上门揽收那一口，这里只在揽收的单位再转给别家时用。 */
export const segmentActions = [
  { value: 'LINEHAUL', label: '干线或接驳' },
  { value: 'FINAL_DELIVERY', label: '末端派送' },
  { value: 'OFFSITE_PICKUP', label: '上门揽收' },
] as const;

export type HandoverSeed = Partial<Pick<HandoverDraft, 'numbers' | 'from' | 'to' | 'onward' | 'action'>>;
export function HandoverForm({ seed, names, ...sheet }: SheetForm & { seed: HandoverSeed; names: TransportNames }) {
  const [draft, setDraft] = useState<HandoverDraft>(() => ({ id: generateReadableId('').slice(1), numbers: '', from: '', to: '', onward: '', verdict: 'HANDED_OVER', basis: '', slip: '', at: '', action: '', segment: '', planned: '', rule: '', ...seed }));
  const write = useShipmentWrite({ unsaved: !!(draft.numbers || draft.slip || draft.basis || draft.to), domain: 'operations', onDirty: sheet.onDirty, onDone: (said) => sheet.onDone(said, []) });
  const put = (next: Partial<HandoverDraft>) => {
    write.edited();
    setDraft((now) => ({ ...now, ...next }));
  };
  const issues = handoverIssues(draft);
  const late = momentIssue(draft.at, Date.now());
  const shown = write.tried ? issues : {};
  const carried = draft.verdict === 'HANDED_OVER' && !!draft.to && !isNode(draft.to);
  const carrier = carried ? sideId(draft.to) : '';
  // 同一家还有货在路上的几段：一车没装完、分几张单交的，接着上一段算。
  const going = useAnswer(['operations', 'segments-going', carrier], () => listSegmentRecords(segmentConditions('actual-fulfillment-segment', { q: carrier, filters: { standing: ['IN_CONTROL'] }, pageSize: 200 })), { enabled: carried });
  const segments = going.answer?.kind === 'outcome' ? going.answer.body.segments.filter((row) => carrierOf(row) === carrier || row.adoption?.provider === carrier) : [];
  return (
    <FormFrame
      icon={Handshake}
      title="登交接单"
      intro="照双方签过字的交接单登"
      write={{ ...write, doing: write.doing || '正在登…' }}
      submit="登交接单"
      onSubmit={() => void write.write(Object.keys(issues).length > 0 || !!late, [handoverJob(draft, goodsNumberReaders)])}
      onClose={sheet.onClose}
    >
      <Slot label="单上的货" must as="div" issue={shown.numbers}>
        <textarea
          rows={4}
          aria-label="单上的货"
          className={inputClass.replace('h-8 ', 'py-1.5 leading-5 ') + ' font-mono'}
          placeholder="运单号、包裹号、客户件号或袋子编号，一行一个，也可以贴一串"
          value={draft.numbers}
          data-wrong={shown.numbers ? '' : undefined}
          onChange={(event) => put({ numbers: event.target.value })}
        />
        <HandoverGoodsTools value={draft.numbers} onChange={(numbers) => put({ numbers })} />
      </Slot>
      <Slot label="谁交的" must as="div" issue={shown.from}>
        <span className="block" data-wrong={shown.from ? '' : undefined}>
          <SearchableSelect options={names.sides} value={draft.from} ariaLabel="谁交的" emptyLabel="选网点或者单位" onChange={(from) => put({ from })} />
        </span>
      </Slot>
      <Slot label="交给谁" must as="div" issue={shown.to}>
        <span className="block" data-wrong={shown.to ? '' : undefined}>
          <SearchableSelect options={names.sides} value={draft.to} ariaLabel="交给谁" emptyLabel="选承运商或者网点" onChange={(to) => put({ to, segment: '' })} />
        </span>
      </Slot>
      <Slot label="交接成了没有" must as="div">
        <Choice label="交接成了没有" options={verdicts} value={draft.verdict} onChange={(verdict) => put({ verdict })} />
        <Hint>一张单上有几件交成了、有几件没成的，分两次登。</Hint>
      </Slot>
      {draft.verdict === 'HANDED_OVER' ? null : <Line label={draft.verdict === 'REFUSED' ? '为什么不收' : '哪里对不上'} value={draft.basis} placeholder={draft.verdict === 'REFUSED' ? '如：外箱破了' : '如：单上 12 件，点到 11 件'} issue={shown.basis} onChange={(basis) => put({ basis })} />}
      {carried ? (
        <Slot label="交给它做什么" must as="div" issue={shown.action}>
          <Choice label="交给它做什么" options={segmentActions} value={(segments.find((row) => row.segment === draft.segment)?.serviceAction ?? draft.action) as (typeof segmentActions)[number]['value']} wrong={!!shown.action} onChange={(action) => put({ action, segment: '' })} />
          {segments.length ? (
            <label className="mt-2 block">
              <select aria-label="算哪一段运输" className={inputClass} value={draft.segment} onChange={(event) => put({ segment: event.target.value, action: event.target.value ? '' : draft.action })}>
                <option value="">从这一次起另算一段</option>
                {segments.map((row) => (
                  <option key={row.segment} value={row.segment}>
                    {`接着 ${formatInstant(row.establishedAt)} 交的那一段（${serviceWord(row.serviceAction)}，${row.objectCount} 件）`}
                  </option>
                ))}
              </select>
              <Hint>同一车货分几张单交的，接着上一段；另外发的一车，另算一段。</Hint>
            </label>
          ) : null}
        </Slot>
      ) : null}
      {draft.to && !isNode(draft.to) ? (
        <Slot label="接着送到哪个网点" as="div">
          <NodePick places={names.places} value={draft.onward} empty="直接送到收件人，或者不知道" label="接着送到哪个网点" onChange={(onward) => put({ onward })} />
          <Hint>要过海关的填上，系统照它看放行了没有。</Hint>
        </Slot>
      ) : null}
      <Line label="交接单号" value={draft.slip} placeholder="交接单上印的编号" issue={shown.slip} onChange={(slip) => put({ slip })} />
      <MomentField label="交接时间" value={draft.at} issue={late} hint="空着就按现在" onChange={(at) => put({ at })} />
      <details className="type-body text-idpxyz-text">
        <summary className="cursor-pointer text-idpxyz-breadcrumb">更多</summary>
        <div className="mt-3 space-y-5">
          <Slot label="凭什么算交接成立">
            <input className={inputClass} placeholder={usualRule} value={draft.rule} onChange={(event) => put({ rule: event.target.value })} />
            <Hint>和承运商另有约定的写上，空着按“{usualRule}”。</Hint>
          </Slot>
          {carried ? (
            <Slot label="照路线走的是哪一段">
              <input className={inputClass + ' font-mono'} value={draft.planned} onChange={(event) => put({ planned: event.target.value })} />
              <Hint>到「路线规划」点开这件货，从最下面的技术详情里抄「第几段引用」；填了，运单上看得出是照计划走的。</Hint>
            </Slot>
          ) : null}
        </div>
      </details>
    </FormFrame>
  );
}
