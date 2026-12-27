import type { ReactNode } from 'react';
import { inputClass } from '../party/party-workspace-parts';
import { Hint, Slot } from '../party/PublicationRun';
import { useZoneOptions } from '../network/network-fields';
import { card, PickOne } from '../shipment-request/sheet-parts';
import type { Settled } from '../shipment-request/shipment-draft';
import { Line, Sent, useShipmentWrite, type SheetForm } from '../shipment-request/shipment-fields';
import type { CustomerDraft, CustomerIssues } from './settlement-parameters-draft';

// 结算参数各张表单共用的几格。

export const useParameterWrite = (sheet: SheetForm, unsaved: boolean) => useShipmentWrite({ unsaved, unit: '样', domain: 'settlement', onDirty: sheet.onDirty, onDone: sheet.onDone });

/** 可定可不定的一段：勾上才填。`by` 是已经送出去的那一笔，送出去的不再给改。 */
export function Section({ title, note, on, by, said, onToggle, children }: { title: string; note?: string; on: boolean; by?: Settled; /** 送出去的是什么。 */ said: string; onToggle: (on: boolean) => void; children?: ReactNode }) {
  if (by) return <Sent label={title} value={said} by={by} />;
  return (
    <section className={card} aria-label={title}>
      <label className="flex cursor-pointer items-start gap-2 type-body">
        <input type="checkbox" className="mt-1" checked={on} onChange={() => onToggle(!on)} />
        <span className="min-w-0">
          <span className="block text-idpxyz-textBright">{title}</span>
          {note ? <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{note}</span> : null}
        </span>
      </label>
      {on ? children : null}
    </section>
  );
}

/** 几点截单、按哪里的时间。 */
export function CutoffFields({ draft, issues, hint, onChange }: { draft: Pick<CustomerDraft, 'clock' | 'zone'>; issues: CustomerIssues; hint: string; onChange: (next: Partial<CustomerDraft>) => void }) {
  const zones = useZoneOptions();
  return (
    <>
      <Line label="几点截单" value={draft.clock} placeholder="如 18:00" issue={issues.clock} hint={hint} onChange={(clock) => onChange({ clock })} />
      <PickOne label="按哪里的时间" empty="选一个时区" options={zones} value={draft.zone} issue={issues.zone} onChange={(zone) => onChange({ zone })} />
    </>
  );
}
/** 可以空着的一格。 */
export const Optional = ({ label, value, issue, hint, placeholder, onChange }: { label: string; value: string; issue?: string; hint?: ReactNode; placeholder?: string; onChange: (value: string) => void }) => (
  <Slot label={label} issue={issue}>
    <input className={inputClass} placeholder={placeholder} value={value} data-wrong={issue ? '' : undefined} onChange={(e) => onChange(e.target.value)} />
    {hint ? <Hint>{hint}</Hint> : null}
  </Slot>
);
