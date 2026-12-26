import { useId, useRef, useState, type ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { KnownInput } from '../customs/customs-fields';
import { FormFrame } from '../network/network-fields';
import { inputClass, linkClass } from '../party/party-workspace-parts';
import { SearchableSelect } from '../party/PublicationFormFields';
import { Hint, Slot } from '../party/PublicationRun';
import { Note } from './shipment-fields';

// 右栏里几张表单共用的几格：照先例挑或手填、几选一、几样一起办时要单独办的、还没读到时的那一屏。

export const area = inputClass.replace('h-8 ', 'py-1.5 leading-5 ');
export const card = 'space-y-3 rounded-lg border border-idpxyz-border px-3 py-2.5';
/** 改过才算没存。 */
export function useTouched<Draft>(first: () => Draft) {
  const [draft, setDraft] = useState<Draft>(first);
  const touched = useRef(false);
  return {
    draft,
    touched,
    put: (next: Partial<Draft>) => {
      touched.current = true;
      setDraft((now) => ({ ...now, ...next }));
    },
  };
}
export const Reading = () => <p className="type-body text-idpxyz-breadcrumb">正在读…</p>;
export const Known = ({ label, value, known, nameOf, issue, hint, must = true, placeholder, onChange, onLeave }: { label: string; value: string; known: readonly string[]; nameOf?: (text: string) => string; issue?: string; hint?: string; must?: boolean; placeholder?: string; onChange: (value: string) => void; /** 离开这一格时：把写的规整过来。 */ onLeave?: () => void }) => {
  const id = useId();
  return (
    <Slot label={label} must={must} issue={issue}>
      <KnownInput id={id} label={label} value={value} known={known} nameOf={nameOf} wrong={!!issue} placeholder={placeholder} onChange={onChange} onLeave={onLeave} />
      {hint ? <Hint>{hint}</Hint> : null}
    </Slot>
  );
};
export const PickOne = ({ label, options, value, issue, hint, empty, must = true, onChange }: { label: string; options: readonly { value: string; label: string }[]; value: string; issue?: string; hint?: ReactNode; empty: string; must?: boolean; onChange: (value: string) => void }) => (
  <Slot label={label} must={must} as="div" issue={issue}>
    <span className="block" data-wrong={issue ? '' : undefined}>
      <SearchableSelect options={[...options]} value={value} ariaLabel={label} emptyLabel={empty} onChange={onChange} />
    </span>
    {hint ? <Hint>{hint}</Hint> : null}
  </Slot>
);
/** 不和别的一起办的几张：各说各的缘故，点开单独办。 */
export function Apart({ rows, unit = '张' }: { unit?: string; rows: readonly { key: string; name: string; why: string; one?: () => void }[] }) {
  if (!rows.length) return null;
  return (
    <div role="status" className={card}>
      <p className="type-body text-idpxyz-text">{`这 ${rows.length} ${unit}要单独办，这次不带它们：`}</p>
      <ul aria-label="要单独办的" className="space-y-1.5">
        {rows.map(({ key, name, why, one }) => (
          <li key={key} className="flex items-start justify-between gap-3 type-body">
            <span className="min-w-0 break-words">
              <span className="font-mono text-idpxyz-textBright">{name}</span>
              <span className="block type-caption leading-5 text-idpxyz-breadcrumb">{why}</span>
            </span>
            {one ? (
              <button type="button" className={linkClass + ' shrink-0'} onClick={one}>
                单独办
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
/** 要办的还没读到时的那一屏。 */
export const Loading = ({ icon, title, onClose, children }: { icon: LucideIcon; title: string; onClose: () => void; children: ReactNode }) => (
  <FormFrame icon={icon} title={title} intro="" write={{ form: { current: null }, busy: false, alarm: '' }} submit={null} onSubmit={() => undefined} onClose={onClose}>
    {children}
  </FormFrame>
);
/** 点了名的几张没全读回来：说一声，不当成都办了。 */
export const Unseen = ({ count, unit = '张' }: { count: number; unit?: string }) => (count > 0 ? <Note>{`有 ${count} ${unit}没读到，这次不带它们：不在你能看到的范围里。`}</Note> : null);
