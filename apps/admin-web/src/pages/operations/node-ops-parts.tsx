import type { ReactNode } from 'react';
import { Button } from '@idpxyz/ui-primitives';
import { StatusPill } from '../../components/StatusPill';
import { formatInstant } from '../moment';
import type { PickerOption } from '../party/PublicationFormFields';
import { SearchableSelect } from '../party/PublicationFormFields';
import { parcelNoOf } from '../shipment-request/ref-no';
import { waitedText } from '../shipment-request/shipment-tasks';
import { Numbered } from '../shipment-request/ShipmentTables';
import type { useParcelNumbers } from '../shipment-request/use-parcel-numbers';
import { headOf, markOf, type HandlingUnit, type Pill } from './handling-units';

// 网点作业页各张表与右栏共用的几格。

export const Standing = ({ pill, note }: { pill: Pill; note?: string }) => (
  <div className="min-w-[8rem] max-w-[18rem]">
    <StatusPill label={pill.label} tone={pill.tone} />
    {note ? (
      <span className="mt-0.5 line-clamp-2 break-words type-caption leading-4 text-idpxyz-breadcrumb" title={note}>
        {note}
      </span>
    ) : null}
  </div>
);
export const Moment = ({ at }: { at: string }) => (
  <time className="whitespace-nowrap font-mono text-idpxyz-breadcrumb" dateTime={at} title={at}>
    {formatInstant(at)}
  </time>
);
export const Since = ({ at, now }: { at: string; now: number }) => (
  <time className="whitespace-nowrap" dateTime={at} title={formatInstant(at)}>
    {waitedText(at, now)}
  </time>
);
export const Quiet = ({ children, title }: { children: ReactNode; title?: string }) => (
  <span className="text-idpxyz-breadcrumb" title={title}>
    {children}
  </span>
);
export const Act = ({ label, title, run }: { label: string; title: string; run: () => void }) => (
  <Button
    type="button"
    size="sm"
    variant="outline"
    className="whitespace-nowrap text-idpxyz-text"
    title={title}
    onClick={(event) => {
      event.stopPropagation();
      run();
    }}
  >
    {label}
  </Button>
);
export const TwoLines = ({ first, second, title }: { first: ReactNode; second?: ReactNode; title?: string }) => (
  <span className="block min-w-0" title={title}>
    <span className="block break-words">{first}</span>
    {second ? <span className="mt-0.5 block break-words type-caption leading-4 text-idpxyz-breadcrumb">{second}</span> : null}
  </span>
);

export type NumberOf = ReturnType<typeof useParcelNumbers>;
/** 一件货怎么叫：认出来的是运单号，没认出来的是货上的号，都没有就是内部标签。 */
export function unitName(unit: HandlingUnit, numberOf: NumberOf): string {
  if (unit.parcel) return numberOf(unit.parcel).documentNumber ?? parcelNoOf(unit.parcel);
  return markOf(headOf(unit)) || unit.unit;
}
export function UnitNumbered({ unit, numberOf }: { unit: HandlingUnit; numberOf: NumberOf }) {
  const mark = markOf(headOf(unit));
  if (unit.parcel) {
    const { documentNumber, note } = numberOf(unit.parcel);
    const own = parcelNoOf(unit.parcel);
    return <Numbered first={documentNumber ?? own} title={[unit.parcel, note].filter(Boolean).join('\n')} second={documentNumber ? <>包裹 <span className="font-mono">{own}</span></> : note || undefined} />;
  }
  return <Numbered first={mark || unit.unit} title={unit.unit} second={mark ? <>标签 <span className="font-mono">{unit.unit}</span></> : '内部标签'} />;
}

/** 哪个网点；空着是全部。 */
export const NodePick = ({ places, value, empty = '全部网点', label = '哪个网点', onChange }: { places: ReadonlyMap<string, string>; value: string; empty?: string; label?: string; onChange: (node: string) => void }) => (
  <SearchableSelect options={nodeOptions(places)} value={value} ariaLabel={label} emptyLabel={empty} onChange={onChange} />
);
const nodeOptions = (places: ReadonlyMap<string, string>): PickerOption[] => [...places].map(([value, name]) => ({ value, label: name === value ? value : `${name}（${value}）` })).sort((a, b) => a.label.localeCompare(b.label, 'zh'));
