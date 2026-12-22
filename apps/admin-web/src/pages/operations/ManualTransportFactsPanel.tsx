import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Input } from '@idpxyz/ui-primitives';
import { MultiRegistrationPanel } from '../../components/registration';
import type { GuidedFormSeed, GuidedFormValues } from '../../components/guided-form/guided-forms';
import type { EntryLinkState } from '../../templates/use-entry-link';
import { listReferenceConfigurations } from '../party/api';
import { useLoaded } from '../party/PublicationFormFields';
import { deliveryMethodDirectory, latestReferenceOptionsIn } from '../party/reference-titles';
import { manualTransportFactProblemNote, manualTransportFactTargets, manualTransportFactTargetsWith } from './manual-transport-facts';
import {
  deliveredChoiceLabel,
  deliveredChoicesOf,
  deliveryAttemptPrefillOf,
  deliveryPrefillOf,
  deliveryRevocationPrefillOf,
  manualFactSeedOf,
  openDeliveryTaskOptionLabel,
  revocableDeliveriesOf,
  revocableDeliveryLabel,
  type DeliveredChoice,
} from './manual-entry-pickers';
import {
  listTransportFulfillmentRecords,
  transportFulfillmentConditions,
  type EffectiveDeliveryRecord,
  type OpenDeliveryTaskRecord,
} from './records-api';
import { HandoverGoodsTools } from './HandoverGoodsTools';
import { usePickerRows, type PickerRows } from './use-picker-rows';

const selectClass =
  'w-full rounded border border-idpxyz-border bg-idpxyz-inputBg px-2 py-1.5 type-value text-idpxyz-text focus:outline-none focus:border-idpxyz-accent';

function readOpenDeliveryTasks(q: string): Promise<OpenDeliveryTaskRecord[] | null> {
  return listTransportFulfillmentRecords(transportFulfillmentConditions('open-delivery-task', q === '' ? { pageSize: 50 } : { q, pageSize: 50 })).then(
    (answer) => (answer.kind === 'outcome' ? answer.body.tasks : null),
  );
}

function readDeliveredChoices(q: string): Promise<DeliveredChoice[] | null> {
  return listTransportFulfillmentRecords(transportFulfillmentConditions('delivered-attempt', q === '' ? { pageSize: 50 } : { q, pageSize: 50 })).then(
    (answer) => (answer.kind === 'outcome' ? deliveredChoicesOf(answer.body.attempts) : null),
  );
}

function readRevocableDeliveries(q: string): Promise<EffectiveDeliveryRecord[] | null> {
  return listTransportFulfillmentRecords(transportFulfillmentConditions('effective-delivery', q === '' ? { pageSize: 50 } : { q, pageSize: 50 })).then(
    (answer) => (answer.kind === 'outcome' ? revocableDeliveriesOf(answer.body.deliveries) : null),
  );
}

function PickerFrame({
  label,
  keyword,
  onKeyword,
  placeholder = '按任务或货物找',
  children,
}: {
  label: string;
  keyword: string;
  onKeyword: (next: string) => void;
  placeholder?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 px-4 pt-3">
      <span className="type-body text-idpxyz-textMuted">{label}</span>
      <div className="flex flex-wrap gap-2">
        <Input className="w-56" value={keyword} placeholder={placeholder} onChange={(event) => onKeyword(event.target.value)} />
        <div className="min-w-0 flex-[1_1_320px]">{children}</div>
      </div>
    </div>
  );
}

function placeholderOf<Row>(state: PickerRows<Row>, empty: string): string {
  if (state.kind === 'loading') return '读取中…';
  if (state.kind === 'unavailable') return '读不到，照单据手填';
  return state.rows.length === 0 ? empty : '请选择…';
}

function OpenDeliveryTaskPicker({ onPick }: { onPick: (task: OpenDeliveryTaskRecord) => void }) {
  const [keyword, setKeyword] = useState('');
  const state = usePickerRows(readOpenDeliveryTasks, keyword);
  const rows = state.kind === 'rows' ? state.rows : [];
  return (
    <PickerFrame label="从开着的末端派送任务里挑一项：任务、地点、窗口与货一起带进表单" keyword={keyword} onKeyword={setKeyword}>
      <select
        aria-label="开着的派送任务"
        className={selectClass}
        value=""
        onChange={(event) => {
          const task = rows.find((row) => row.task === event.target.value);
          if (task) onPick(task);
        }}
      >
        <option value="">{placeholderOf(state, '没有开着的末端派送任务')}</option>
        {rows.map((task) => (
          <option key={task.task} value={task.task}>
            {openDeliveryTaskOptionLabel(task)}
          </option>
        ))}
      </select>
    </PickerFrame>
  );
}

function DeliveredAttemptPicker({ onPick }: { onPick: (choice: DeliveredChoice) => void }) {
  const [keyword, setKeyword] = useState('');
  const state = usePickerRows(readDeliveredChoices, keyword);
  const rows = state.kind === 'rows' ? state.rows : [];
  return (
    <PickerFrame label="从登过妥投的派送尝试里挑一件货：派送尝试与货一起带进表单" keyword={keyword} onKeyword={setKeyword}>
      <select
        aria-label="妥投了的货"
        className={selectClass}
        value=""
        onChange={(event) => {
          const choice = rows[Number(event.target.value)];
          if (event.target.value !== '' && choice) onPick(choice);
        }}
      >
        <option value="">{placeholderOf(state, '还没有登过妥投的派送尝试')}</option>
        {rows.map((choice, index) => (
          <option key={`${choice.attempt.attempt}:${choice.object}`} value={String(index)}>
            {deliveredChoiceLabel(choice)}
          </option>
        ))}
      </select>
    </PickerFrame>
  );
}

function RevocableDeliveryPicker({ onPick }: { onPick: (delivery: EffectiveDeliveryRecord) => void }) {
  const [keyword, setKeyword] = useState('');
  const state = usePickerRows(readRevocableDeliveries, keyword);
  const rows = state.kind === 'rows' ? state.rows : [];
  return (
    <PickerFrame label="从签收记录里挑登错的那一条：货、派送尝试与签收版本一起带进表单" keyword={keyword} onKeyword={setKeyword} placeholder="按货物、签收人或凭证找">
      <select
        aria-label="还算数的签收"
        className={selectClass}
        value=""
        onChange={(event) => {
          const delivery = rows[Number(event.target.value)];
          if (event.target.value !== '' && delivery) onPick(delivery);
        }}
      >
        <option value="">{placeholderOf(state, '没有能撤销的签收')}</option>
        {rows.map((delivery, index) => (
          <option key={`${delivery.attempt}:${delivery.object}`} value={String(index)}>
            {revocableDeliveryLabel(delivery)}
          </option>
        ))}
      </select>
    </PickerFrame>
  );
}

/**
 * 运输班次页的手工登记签。带进表单的有两路：别的页送来的表单链接（运单详情的「手工建派送任务」），与签上两个挑选框；
 * 哪一路都按「切到那一口、只改带出的那几格」办，人已经填的别的格不动。
 */
export function ManualTransportFactsPanel({ entry }: { entry: EntryLinkState }) {
  const [seed, setSeed] = useState<GuidedFormSeed | null>(() => {
    const linked = manualFactSeedOf(manualTransportFactTargets, entry.link);
    return linked ? { ...linked, nonce: 0 } : null;
  });
  const linkNonce = useRef(entry.nonce);
  const references = useLoaded(listReferenceConfigurations);
  const released = references?.kind === 'outcome' ? references.body : null;
  const targets = useMemo(
    () =>
      manualTransportFactTargetsWith(released ? latestReferenceOptionsIn(released, deliveryMethodDirectory) : null).map((target) =>
        target.id === 'handover'
          ? {
              ...target,
              fieldCompanion: (path: string, value: unknown, onChange: (next: unknown) => void) =>
                path === 'objects' ? <HandoverGoodsTools value={value} onChange={onChange} /> : null,
            }
          : target,
      ),
    [released],
  );
  const pick = (targetId: string, values: GuidedFormValues) =>
    setSeed((current) => ({ targetId, values, nonce: (current?.nonce ?? 0) + 1 }));
  useEffect(() => {
    if (entry.nonce === linkNonce.current) return;
    linkNonce.current = entry.nonce;
    const linked = manualFactSeedOf(manualTransportFactTargets, entry.link);
    if (linked) pick(linked.targetId, linked.values);
  }, [entry.nonce]);

  return (
    <MultiRegistrationPanel
      moduleId="transport-fulfillment-review"
      targets={targets}
      problemNote={manualTransportFactProblemNote}
      seedTargetId={seed?.targetId}
      prefillByTarget={seed ? { [seed.targetId]: seed.values } : undefined}
      pickNonce={seed?.nonce ?? 0}
      aboveForm={(targetId) =>
        targetId === 'delivery-attempt' ? (
          <OpenDeliveryTaskPicker onPick={(task) => pick('delivery-attempt', deliveryAttemptPrefillOf(task))} />
        ) : targetId === 'delivery' ? (
          <DeliveredAttemptPicker onPick={(choice) => pick('delivery', deliveryPrefillOf(choice))} />
        ) : targetId === 'delivery-revocation' ? (
          <RevocableDeliveryPicker onPick={(delivery) => pick('delivery-revocation', deliveryRevocationPrefillOf(delivery))} />
        ) : null
      }
    />
  );
}
